// 火山引擎豆包实时语音识别（新版 Realtime 协议，TypeScript 脚本插件）
//
// 职责划分：
//   JS    = 全部功能逻辑（连接时机、状态机、prebuffer、session.create/append/close 协议组装/解析、结果上报）
//   宿主  = 仅提供通用原语：
//     host.ws         通用 WebSocket 白名单（connect/sendText/close，事件走回调槽）
//     host.crypto     音频 PCM 的 Base64 编码
//     host.asr.emit*  结果回传桥（final/partial/error/state）
//     host.config / host.uuid；JSON 用 JS 原生 JSON
//   主 App 只把 PCM 数据通过 processAudioChunk 提交给 JS，由 JS 决定缓冲还是发送
//
// 协议约束：纯 JSON 文本帧；建连后先 session.create，收到 session.created 才能发音频；
// 音频经 input_audio_buffer.append（Base64）发送；结束发 session.close，收到 session.closed 再断开。
// 沙箱约束：无 URL/Intl；JSON.parse 非法输入抛异常，须 try/catch。

const WS_URL = 'wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime';
const API_MODEL = 'seed-asr-realtime-2.0';
const SAMPLE_RATE = 16000;

// 配置 key
const KEY_API_KEY = 'apiKey';
const KEY_REALTIME_INPUT = 'realtimeInput';
const KEY_AUTO_PUNCTUATION = 'autoPunctuation';
const KEY_SMOOTH_SPEECH = 'smoothSpeech';
const KEY_HOTWORDS_ENABLED = 'hotwordsEnabled';
const KEY_DELAY_MODE = 'delayMode';
const KEY_ITN_ENABLED = 'itnEnabled';
const KEY_SILENCE_OPTION = 'silenceOption';
const KEY_ZH_VARIANT = 'zhVariant';
const KEY_FIRST_CHAR_ACCEL = 'firstCharAccel';
const KEY_PERSONAL_VOCABULARY = 'personalVocabulary';

// 延迟档位（delay）
const DELAY_OPTIONS = [
  '低延迟（low，响应更快）',
  '均衡（medium，兼顾延迟与准确率）',
  '高精度（high，准确率更高）',
];
const DEFAULT_DELAY_OPTION = '均衡（medium，兼顾延迟与准确率）';
const DELAY_VALUES: Record<string, string> = {
  '低延迟（low，响应更快）': 'low',
  '均衡（medium，兼顾延迟与准确率）': 'medium',
  '高精度（high，准确率更高）': 'high',
};

// 停顿断句（silence_duration_ms）：官方默认（800ms）不传该字段，其余显式传毫秒
const SILENCE_OPTIONS = [
  '官方默认（800 毫秒）',
  '500 毫秒（更快）',
  '800 毫秒',
  '1000 毫秒（更完整）',
  '1500 毫秒（最完整）',
  '2000 毫秒（长停顿）',
];
const DEFAULT_SILENCE_OPTION = '2000 毫秒（长停顿）';
const SILENCE_MS: Record<string, number | null> = {
  '官方默认（800 毫秒）': null,
  '500 毫秒（更快）': 500,
  '800 毫秒': 800,
  '1000 毫秒（更完整）': 1000,
  '1500 毫秒（最完整）': 1500,
  '2000 毫秒（长停顿）': 2000,
};

// 输出繁体（output_zh_variant）
const ZH_VARIANT_OPTIONS = ['简体', '繁体（大陆）', '繁体（台湾）', '繁体（香港）'];
const DEFAULT_ZH_VARIANT = '简体';
const ZH_VARIANT_VALUES: Record<string, string> = {
  '简体': '',
  '繁体（大陆）': 'traditional',
  '繁体（台湾）': 'tw',
  '繁体（香港）': 'hk',
};

const MAX_KEYWORDS = 5000;
const ACCELERATE_SCORE = 10;

let taskId = '';
let audioReady = false;
let prebuffer: Uint8Array[] = [];
// session.created 前收到 stop：置位后补发缓存音频再发 session.close
let stopPending = false;
let stopSent = false;
// 关闭实时输入时，暂存各分句最终文本，session.closed 后一次性上报
let pendingFinalTexts: string[] = [];

// ================= 配置读取 =================

function textConfig(key: string): string {
  const v = host.config.get(key);
  return v === null || v === undefined ? '' : String(v).trim();
}

function boolConfig(key: string, def: boolean): boolean {
  const v = host.config.get(key);
  if (v === null || v === undefined || v === '') return def;
  return v === 'true';
}

function isRealtimeInputEnabled(): boolean {
  return boolConfig(KEY_REALTIME_INPUT, true);
}

function delayValue(): string {
  const selected = host.config.get(KEY_DELAY_MODE);
  const key = selected === null || selected === undefined || selected === ''
    ? DEFAULT_DELAY_OPTION
    : selected;
  if (Object.prototype.hasOwnProperty.call(DELAY_VALUES, key)) return DELAY_VALUES[key];
  return DELAY_VALUES[DEFAULT_DELAY_OPTION];
}

function selectedSilenceMs(): number | null {
  const selected = host.config.get(KEY_SILENCE_OPTION);
  const key = selected === null || selected === undefined || selected === ''
    ? DEFAULT_SILENCE_OPTION
    : selected;
  if (Object.prototype.hasOwnProperty.call(SILENCE_MS, key)) return SILENCE_MS[key];
  return SILENCE_MS[DEFAULT_SILENCE_OPTION];
}

function zhVariantValue(): string {
  const selected = host.config.get(KEY_ZH_VARIANT);
  const key = selected === null || selected === undefined || selected === ''
    ? DEFAULT_ZH_VARIANT
    : selected;
  if (Object.prototype.hasOwnProperty.call(ZH_VARIANT_VALUES, key)) return ZH_VARIANT_VALUES[key];
  return '';
}

// 个人词典使用逗号/换行分词，兼容英文逗号、中文逗号和回车
function splitWords(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[\r\n,，]+/)) {
    const word = part.trim();
    if (word !== '') out.push(word);
  }
  return out;
}

function buildKeywords(): string[] {
  const lines = splitWords(host.config.get(KEY_PERSONAL_VOCABULARY) || '');
  const out: string[] = [];
  for (const word of lines) {
    if (out.indexOf(word) >= 0) continue;
    if (out.length >= MAX_KEYWORDS) break;
    out.push(word);
  }
  return out;
}

function isConfigured(): boolean {
  return textConfig(KEY_API_KEY) !== '';
}

// ================= 设置页 =================

function getSettingsSchema(): XimeUiNode[] {
  return [
    {
      key: KEY_API_KEY,
      label: 'API Key',
      type: 'secret',
      required: true,
      placeholder: '输入火山引擎语音识别 API Key',
      helpText: '在火山引擎控制台开通流式语音识别 2.0 并获取 API Key；模型固定为 seed-asr-realtime-2.0',
      section: '基础设置',
    },
    {
      key: KEY_REALTIME_INPUT,
      label: '实时输入',
      type: 'switch',
      defaultValue: 'true',
      helpText: '边说边打字，识别被修正时自动回退重打；关闭则只在松手后一次性输入',
      section: '语音输入',
    },
    {
      key: KEY_AUTO_PUNCTUATION,
      label: '自动添加标点',
      type: 'switch',
      defaultValue: 'true',
      helpText: '识别结果自动补全逗号、句号等标点',
      section: '语音输入',
    },
    {
      key: KEY_SMOOTH_SPEECH,
      label: '口语顺滑',
      type: 'switch',
      defaultValue: 'true',
      helpText: '仅最终结果生效：过滤「嗯、啊」等语气词与重复表述',
      section: '语音输入',
    },
    {
      key: KEY_HOTWORDS_ENABLED,
      label: '热词增强',
      type: 'switch',
      defaultValue: 'true',
      helpText: '把个人词库作为即时热词传给服务商；关闭后词库不生效',
      section: '语音输入',
    },
    {
      key: KEY_DELAY_MODE,
      label: '延迟档位',
      type: 'select',
      defaultValue: DEFAULT_DELAY_OPTION,
      options: DELAY_OPTIONS,
      helpText: '识别档位：低延迟响应更快、均衡兼顾延迟与准确率、高精度更准；低延迟档热词仅保留前 100 tokens',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_ITN_ENABLED,
      label: '数字转书面格式',
      type: 'switch',
      defaultValue: 'true',
      helpText: '把「一九七零年」这类口语数字写成 1970 年',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_SILENCE_OPTION,
      label: '停顿断句',
      type: 'select',
      defaultValue: DEFAULT_SILENCE_OPTION,
      options: SILENCE_OPTIONS,
      helpText: 'VAD 静音判停时长（silence_duration_ms），官方默认 800 毫秒',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_ZH_VARIANT,
      label: '输出繁体',
      type: 'select',
      defaultValue: DEFAULT_ZH_VARIANT,
      options: ZH_VARIANT_OPTIONS,
      helpText: '简体不额外转换；可选大陆繁体、台湾正体、香港繁体',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_FIRST_CHAR_ACCEL,
      label: '首字加速',
      type: 'switch',
      defaultValue: 'false',
      helpText: '首字更快上屏，代价是首字可能识别错（默认关）',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_PERSONAL_VOCABULARY,
      label: '即时热词',
      type: 'textarea',
      defaultValue: '',
      placeholder: '输入热词，按逗号或回车添加',
      helpText: '即时热词：用英文逗号隔开（人名、品牌、术语），识别时优先命中',
      section: '个人词典（即时热词）',
    },
  ];
}

async function configure(): Promise<boolean> {
  return true;
}

// ================= 状态管理 =================

function resetState(): void {
  taskId = '';
  audioReady = false;
  prebuffer = [];
  stopPending = false;
  stopSent = false;
  pendingFinalTexts = [];
}

function emitAccumulatedFinal(): void {
  if (pendingFinalTexts.length === 0) return;
  const text = pendingFinalTexts.join('');
  pendingFinalTexts = [];
  if (text !== '') host.asr.emitFinal(text);
}

// ================= 启动 =================

async function start(): Promise<boolean> {
  const apiKey = textConfig(KEY_API_KEY);
  if (apiKey === '') {
    host.asr.emitError('未配置 API Key，请在插件设置中填写');
    return false;
  }
  resetState();
  taskId = host.uuid();
  try {
    await host.ws.connect(WS_URL, { 'X-Api-Key': apiKey });
  } catch (e) {
    host.asr.emitError((e as Error).message);
    resetState();
    return false;
  }
  return true;
}

// ================= WebSocket 事件（状态机） =================

async function onWsOpen(): Promise<void> {
  await sendSessionCreate();
}

function onWsMessage(text: string): void | Promise<void> {
  if (taskId === '') return;
  let msg: Record<string, any> | null = null;
  try {
    msg = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (msg === null || msg === undefined) return;
  const type = msg.type;
  if (type === 'session.created') {
    return handleSessionCreated();
  }
  if (type === 'conversation.item.input_audio_transcription.partial') {
    const transcript = typeof msg.partial_transcript === 'string' ? msg.partial_transcript : '';
    if (transcript !== '' && isRealtimeInputEnabled()) host.asr.emitPartial(transcript);
    return;
  }
  if (type === 'conversation.item.input_audio_transcription.completed') {
    const transcript = typeof msg.transcript === 'string' ? msg.transcript : '';
    if (transcript === '') return;
    if (isRealtimeInputEnabled()) {
      host.asr.emitFinal(transcript);
    } else {
      pendingFinalTexts.push(transcript);
    }
    return;
  }
  if (type === 'session.closed') {
    emitAccumulatedFinal();
    return closeAfterServerClosed();
  }
  if (type === 'session.failed') {
    const err = msg.error || {};
    const code = err.code || 'UNKNOWN';
    const message = err.message || 'Unknown error';
    host.asr.emitError('识别失败 [' + code + ']: ' + message);
    return closeAfterServerClosed();
  }
  if (type === 'error') {
    const err = msg.error || {};
    const code = err.code || 'UNKNOWN';
    const message = err.message || 'Unknown error';
    // 非致命：仅记录日志，会话继续
    host.logError('ASR 请求错误 [' + code + ']: ' + message);
  }
}

async function handleSessionCreated(): Promise<void> {
  if (stopSent) return;
  await flushPrebuffer();
  if (stopPending) {
    stopPending = false;
    stopSent = true;
    audioReady = false;
    await sendSessionClose();
  } else {
    audioReady = true;
  }
}

async function closeAfterServerClosed(): Promise<void> {
  try {
    await host.ws.close();
  } finally {
    resetState();
  }
}

function onWsError(msg: string): void {
  host.asr.emitError(msg);
}

function onWsClose(): void {
  resetState();
}

// ================= 音频数据（主 App 每帧提交，JS 决策） =================

async function sendAppend(pcm: Uint8Array): Promise<void> {
  try {
    const audio = host.crypto.base64(pcm);
    await host.ws.sendText(JSON.stringify({
      type: 'input_audio_buffer.append',
      event_id: host.uuid(),
      audio,
    }));
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

async function flushPrebuffer(): Promise<void> {
  // audioReady 直到 flush 完成后才置真：期间新到的帧继续进 prebuffer，按录制顺序补发
  while (prebuffer.length > 0) {
    const pending = prebuffer;
    prebuffer = [];
    for (const pcm of pending) {
      await sendAppend(pcm);
    }
  }
}

async function processAudioChunk(pcm: Uint8Array): Promise<void> {
  if (audioReady) {
    await sendAppend(pcm);
  } else {
    prebuffer.push(pcm);
    if (prebuffer.length > 300) prebuffer.shift();
  }
}

// ================= Realtime JSON 协议 =================

async function sendSessionCreate(): Promise<void> {
  if (taskId === '') return;
  const keywords = boolConfig(KEY_HOTWORDS_ENABLED, true) ? buildKeywords() : [];
  const transcription: Record<string, any> = {
    model: API_MODEL,
    delay: delayValue(),
  };
  if (keywords.length > 0) transcription.keywords = keywords;

  const turnDetection: Record<string, any> = { type: 'server_vad' };
  const silence = selectedSilenceMs();
  if (silence !== null) turnDetection.silence_duration_ms = silence;

  const firstCharAccel = boolConfig(KEY_FIRST_CHAR_ACCEL, false);
  const request: Record<string, any> = {
    enable_itn: boolConfig(KEY_ITN_ENABLED, true),
    enable_punc: boolConfig(KEY_AUTO_PUNCTUATION, true),
    enable_ddc: boolConfig(KEY_SMOOTH_SPEECH, true),
    enable_accelerate_text: firstCharAccel,
    accelerate_score: firstCharAccel ? ACCELERATE_SCORE : 0,
  };
  const zhVariant = zhVariantValue();
  if (zhVariant !== '') request.output_zh_variant = zhVariant;

  try {
    await host.ws.sendText(JSON.stringify({
      type: 'session.create',
      event_id: host.uuid(),
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'pcm', rate: SAMPLE_RATE },
            transcription,
            turn_detection: turnDetection,
          },
        },
      },
      extension: { request },
    }));
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

async function sendSessionClose(): Promise<void> {
  try {
    await host.ws.sendText(JSON.stringify({
      type: 'session.close',
      event_id: host.uuid(),
    }));
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

async function stop(): Promise<void> {
  if (taskId === '' || stopSent) return;
  if (!audioReady && host.ws.getState() !== 3) {
    // session.created 未到：此刻发 session.close 会排在缓冲音频之前，记为待发送
    stopPending = true;
    return;
  }
  stopSent = true;
  await flushPrebuffer();
  await sendSessionClose();
}

async function cancel(): Promise<void> {
  try {
    await host.ws.close();
  } finally {
    resetState();
  }
}

const plugin = definePlugin({
  speech: {
    isConfigured,
    configure,
    feed: processAudioChunk,
    start,
    stop,
    cancel,
  },

  settings: {
    schema: getSettingsSchema,
  },

  ws: {
    onOpen: onWsOpen,
    onMessage: onWsMessage,
    onError: onWsError,
    onClose: onWsClose,
  },
});

export default plugin;
