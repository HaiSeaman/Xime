// 腾讯云混元 Hy ASR 3.0 实时语音识别（WebSocket，TypeScript 脚本插件）
//
// 协议参考腾讯云官方 Python SDK（tencentcloud-speech-sdk-python）的 RealtimeRecognizerV2：
//   wss://asr.cloud.tencent.com/asr/v2/<appid>?参数按字典序&signature=...
//   参数值参与 HMAC-SHA1 签名；音频以二进制 PCM 帧发送，结束发送 {"type":"end"}。
//   句子模式响应优先解析 sentences.sentence_list（sentence_type: 0 中间 / 1 最终），
//   同时兼容文档中的 result（slice_type / voice_text_str）格式。
//
// 宿主通用原语只使用千问/豆包已验证可用的 host.ws / host.asr / host.config / host.uuid；
// 签名所需的 HMAC-SHA1 / Base64 / UTF-8 全部在 libs/codec.ts 用纯 JS 实现。

import { utf8Encode, percentEncode, buildQuery, hmacSha1, base64Encode } from './libs/codec';

const WS_HOST_PATH = 'asr.cloud.tencent.com/asr/v2/';
const ENGINE_MODEL = 'Hy-ASR';
const ENGINE_LABEL = 'Hy-ASR（混元 Hy ASR 3.0）';

// 配置 key
const KEY_APP_ID = 'appId';
const KEY_SECRET_ID = 'secretId';
const KEY_SECRET_KEY = 'secretKey';
const KEY_ENGINE = 'engine';
const KEY_REALTIME_INPUT = 'realtimeInput';
const KEY_HOTWORDS_ENABLED = 'hotwordsEnabled';
const KEY_NEED_VAD = 'needVad';
const KEY_SENTENCE_STRATEGY = 'sentenceStrategy';
const KEY_FILTER_MODAL = 'filterModal';
const KEY_FILTER_DIRTY = 'filterDirty';
const KEY_FILTER_PUNC = 'filterPunc';
const KEY_CONVERT_NUM_MODE = 'convertNumMode';
const KEY_HOTWORD_ID = 'hotwordId';
const KEY_PERSONAL_VOCABULARY = 'personalVocabulary';

// 分句策略（sentence_strategy）
const SENTENCE_STRATEGY_OPTIONS = ['最小语义分句（0）', '段落分句（1）'];
const DEFAULT_SENTENCE_STRATEGY = '段落分句（1）';
const SENTENCE_STRATEGY_VALUES: Record<string, string> = {
  '最小语义分句（0）': '0',
  '段落分句（1）': '1',
};

// 语气词过滤（filter_modal）
const FILTER_MODAL_OPTIONS = ['不过滤（0）', '部分过滤（1）', '严格过滤（2）'];
const DEFAULT_FILTER_MODAL = '不过滤（0）';
const FILTER_MODAL_VALUES: Record<string, string> = {
  '不过滤（0）': '0',
  '部分过滤（1）': '1',
  '严格过滤（2）': '2',
};

// 脏词过滤（filter_dirty）
const FILTER_DIRTY_OPTIONS = ['不过滤（0）', '过滤脏词（1）', '替换为*（2）'];
const DEFAULT_FILTER_DIRTY = '不过滤（0）';
const FILTER_DIRTY_VALUES: Record<string, string> = {
  '不过滤（0）': '0',
  '过滤脏词（1）': '1',
  '替换为*（2）': '2',
};

// 数字转换（convert_num_mode）
const CONVERT_NUM_MODE_OPTIONS = ['不转换（0）', '智能转阿拉伯数字（1）', '数学数字转换（3）'];
const DEFAULT_CONVERT_NUM_MODE = '智能转阿拉伯数字（1）';
const CONVERT_NUM_MODE_VALUES: Record<string, string> = {
  '不转换（0）': '0',
  '智能转阿拉伯数字（1）': '1',
  '数学数字转换（3）': '3',
};

// 临时热词（hotword_list）官方限制：最多 128 个、单个不超过 30 字符 / 10 个汉字、不能含空格
const HOTWORD_WEIGHT = 10;
const MAX_HOTWORDS = 128;
const MAX_HOTWORD_CHARS = 30;
const MAX_HOTWORD_HAN = 10;

let taskId = '';
let handshakeOk = false;
let audioReady = false;
let prebuffer: Uint8Array[] = [];
let stopPending = false;
let stopSent = false;
// 会话已正常结束或已处理服务端错误：服务端随后直接断 TCP 触发的 ws onError 不再重复上报
let terminalReached = false;
// 关闭实时输入时暂存各稳态句最终文本，final=1 时一次性上报
let pendingFinalTexts: string[] = [];
// 句子模式快照是累计全量，记录已上报过的句子 id 防止重复
let finalizedSentenceIds: Record<string, boolean> = Object.create(null);
let currentPartialText = '';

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

function optionValue(
  key: string,
  values: Record<string, string>,
  defaultLabel: string,
): string {
  const selected = host.config.get(key);
  const label = selected === null || selected === undefined || selected === ''
    ? defaultLabel
    : selected;
  if (Object.prototype.hasOwnProperty.call(values, label)) return values[label];
  return values[defaultLabel];
}

function isConfigured(): boolean {
  return textConfig(KEY_APP_ID) !== ''
    && textConfig(KEY_SECRET_ID) !== ''
    && textConfig(KEY_SECRET_KEY) !== '';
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

function buildHotwordList(): string {
  const words = splitWords(host.config.get(KEY_PERSONAL_VOCABULARY) || '');
  const seen: Record<string, boolean> = Object.create(null);
  const out: string[] = [];
  for (const word of words) {
    if (out.length >= MAX_HOTWORDS) break;
    if (seen[word]) continue;
    // 官方限制：不能含空格、不能破坏 "热词|权重" 分隔符、长度受限
    if (/\s/.test(word) || word.indexOf('|') >= 0) continue;
    if (word.length > MAX_HOTWORD_CHARS) continue;
    const han = word.match(/[\u4e00-\u9fff]/g);
    if (han !== null && han.length > MAX_HOTWORD_HAN) continue;
    seen[word] = true;
    out.push(word + '|' + HOTWORD_WEIGHT);
  }
  return out.join(',');
}

// ================= 设置页 =================

function getSettingsSchema(): XimeUiNode[] {
  return [
    {
      key: KEY_APP_ID,
      label: 'AppID',
      type: 'text',
      required: true,
      placeholder: '腾讯云账号 AppID',
      helpText: '在腾讯云控制台账号信息中查看 AppID',
      section: '基础设置',
    },
    {
      key: KEY_SECRET_ID,
      label: 'SecretID',
      type: 'secret',
      required: true,
      placeholder: '腾讯云 API 密钥 SecretID',
      helpText: '在访问管理中新建 API 密钥获取 SecretID',
      section: '基础设置',
    },
    {
      key: KEY_SECRET_KEY,
      label: 'SecretKey',
      type: 'secret',
      required: true,
      placeholder: '腾讯云 API 密钥 SecretKey',
      helpText: '与 SecretID 配对使用，用于生成 WebSocket 签名',
      section: '基础设置',
    },
    {
      key: KEY_ENGINE,
      label: '引擎',
      type: 'select',
      defaultValue: ENGINE_LABEL,
      options: [ENGINE_LABEL],
      helpText: '固定使用混元 Hy ASR 3.0 实时语音识别引擎（engine_model_type=Hy-ASR）',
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
      key: KEY_HOTWORDS_ENABLED,
      label: '热词增强',
      type: 'switch',
      defaultValue: 'true',
      helpText: '把个人词典作为临时热词（hotword_list）传给腾讯云；关闭后词典不生效',
      section: '语音输入',
    },
    {
      key: KEY_NEED_VAD,
      label: 'VAD 人声断句',
      type: 'switch',
      defaultValue: 'true',
      helpText: '开启人声检测切分（needvad=1），长语音识别更稳定；官方 SDK 默认开启',
      section: '语音输入',
    },
    {
      key: KEY_SENTENCE_STRATEGY,
      label: '分句策略',
      type: 'select',
      defaultValue: DEFAULT_SENTENCE_STRATEGY,
      options: SENTENCE_STRATEGY_OPTIONS,
      helpText: '句子模式分句策略（sentence_strategy）：0 最小语义分句，1 段落分句；官方 SDK 默认段落分句',
      section: '语音输入',
    },
    {
      key: KEY_CONVERT_NUM_MODE,
      label: '数字转换',
      type: 'select',
      defaultValue: DEFAULT_CONVERT_NUM_MODE,
      options: CONVERT_NUM_MODE_OPTIONS,
      helpText: '口语数字转换方式（convert_num_mode）：不转换 / 智能转阿拉伯数字 / 数学数字转换',
      section: '语音输入',
    },
    {
      key: KEY_FILTER_MODAL,
      label: '语气词过滤',
      type: 'select',
      defaultValue: DEFAULT_FILTER_MODAL,
      options: FILTER_MODAL_OPTIONS,
      helpText: '过滤识别结果中的语气词（filter_modal）；官方标注目前支持中文普通话引擎',
      section: '语音输入',
    },
    {
      key: KEY_FILTER_DIRTY,
      label: '脏词过滤',
      type: 'select',
      defaultValue: DEFAULT_FILTER_DIRTY,
      options: FILTER_DIRTY_OPTIONS,
      helpText: '过滤脏词或替换为 *（filter_dirty）；官方标注目前支持中文普通话引擎',
      section: '语音输入',
    },
    {
      key: KEY_FILTER_PUNC,
      label: '过滤句末句号',
      type: 'switch',
      defaultValue: 'false',
      helpText: '过滤识别结果句末的句号（filter_punc）；官方默认不过滤',
      section: '语音输入',
    },
    {
      key: KEY_HOTWORD_ID,
      label: '热词表 ID',
      type: 'text',
      defaultValue: '',
      placeholder: '留空不启用；需先在腾讯云控制台创建热词表',
      helpText: '对应 hotword_id；同时填写个人词典时，官方只生效个人词典（hotword_list 优先）',
      section: '更多官方参数',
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

// ================= 签名与连接 URL =================

// 随机正整数（最长 10 位）：取 uuid 前 8 个十六进制位取模，沙箱内无随机源
function randNonce(): number {
  const hex = host.uuid().replace(/-/g, '');
  const n = parseInt(hex.substring(0, 8), 16) || 0;
  return Math.floor(n % 1000000000) + 1;
}

function buildSignedUrl(voiceId: string, appId: string, secretId: string, secretKey: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const params: Record<string, string | number> = {
    secretid: secretId,
    timestamp: ts,
    expired: ts + 24 * 60 * 60,
    nonce: randNonce(),
    engine_model_type: ENGINE_MODEL,
    voice_id: voiceId,
    voice_format: 1,
    needvad: boolConfig(KEY_NEED_VAD, true) ? 1 : 0,
    // 注意：混元 Hy-ASR 不支持 V2 的 result_mod=1（服务端会回 4001 参数不合法并断开），不要传
    sentence_strategy: optionValue(KEY_SENTENCE_STRATEGY, SENTENCE_STRATEGY_VALUES, DEFAULT_SENTENCE_STRATEGY),
    filter_modal: optionValue(KEY_FILTER_MODAL, FILTER_MODAL_VALUES, DEFAULT_FILTER_MODAL),
    filter_dirty: optionValue(KEY_FILTER_DIRTY, FILTER_DIRTY_VALUES, DEFAULT_FILTER_DIRTY),
    filter_punc: boolConfig(KEY_FILTER_PUNC, false) ? 1 : 0,
    convert_num_mode: optionValue(KEY_CONVERT_NUM_MODE, CONVERT_NUM_MODE_VALUES, DEFAULT_CONVERT_NUM_MODE),
  };

  const hotwordId = textConfig(KEY_HOTWORD_ID);
  if (hotwordId !== '') params.hotword_id = hotwordId;
  if (boolConfig(KEY_HOTWORDS_ENABLED, true)) {
    const hotwordList = buildHotwordList();
    if (hotwordList !== '') params.hotword_list = hotwordList;
  }

  // 签名原文用原始值；URL 中值百分号编码（服务端按解码后参数重建原文校验）
  const signStr = WS_HOST_PATH + appId + '?' + buildQuery(params, false);
  const signature = base64Encode(hmacSha1(utf8Encode(secretKey), utf8Encode(signStr)));
  return 'wss://' + WS_HOST_PATH + appId + '?'
    + buildQuery(params, true) + '&signature=' + percentEncode(signature);
}

// ================= 状态管理 =================

function resetState(): void {
  taskId = '';
  handshakeOk = false;
  audioReady = false;
  prebuffer = [];
  stopPending = false;
  stopSent = false;
  terminalReached = false;
  pendingFinalTexts = [];
  finalizedSentenceIds = Object.create(null);
  currentPartialText = '';
}

function emitAccumulatedFinal(): void {
  if (pendingFinalTexts.length === 0) return;
  const text = pendingFinalTexts.join('');
  pendingFinalTexts = [];
  if (text !== '') host.asr.emitFinal(text);
}

// ================= 启动 =================

async function start(): Promise<boolean> {
  const appId = textConfig(KEY_APP_ID);
  const secretId = textConfig(KEY_SECRET_ID);
  const secretKey = textConfig(KEY_SECRET_KEY);
  if (appId === '' || secretId === '' || secretKey === '') {
    host.asr.emitError('请先在插件设置中填写 AppID、SecretID 和 SecretKey');
    return false;
  }
  if (!/^\d+$/.test(appId)) {
    host.asr.emitError('AppID 应为纯数字，请在插件设置中检查');
    return false;
  }
  resetState();
  taskId = host.uuid();
  try {
    const url = buildSignedUrl(taskId, appId, secretId, secretKey);
    await host.ws.connect(url, {});
  } catch (e) {
    host.asr.emitError((e as Error).message);
    resetState();
    return false;
  }
  return true;
}

// ================= WebSocket 事件（状态机） =================

function onWsOpen(): void {
  // 腾讯云握手结果由服务端主动下发（code=0 为成功），收到后再开始发送音频
}

async function handleSessionReady(): Promise<void> {
  if (stopSent) return;
  await flushPrebuffer();
  if (stopPending) {
    stopPending = false;
    stopSent = true;
    audioReady = false;
    await sendEnd();
  } else {
    audioReady = true;
  }
}

async function handleServerError(msg: Record<string, any>): Promise<void> {
  terminalReached = true;
  const code = msg.code !== undefined && msg.code !== null ? msg.code : 'UNKNOWN';
  const message = msg.message || 'Unknown error';
  host.asr.emitError('识别失败 [' + code + ']: ' + message);
  try {
    await host.ws.close();
  } finally {
    resetState();
  }
}

function processResultPayload(msg: Record<string, any>): void {
  const sentences = msg.sentences;
  let sentenceList: any[] | null = null;
  if (sentences && Array.isArray(sentences.sentence_list)) {
    sentenceList = sentences.sentence_list as any[];
  } else if (Array.isArray(sentences)) {
    sentenceList = sentences as any[];
  } else if (sentences && typeof sentences === 'object' && sentences.sentence !== undefined) {
    sentenceList = [sentences];
  }
  if (sentenceList !== null) {
    let partial = '';
    const list = sentenceList;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item === null || item === undefined || typeof item !== 'object') continue;
      const text = typeof item.sentence === 'string' ? item.sentence : '';
      if (text === '') continue;
      if (Number(item.sentence_type) === 1) {
        const rawId = item.sentence_id;
        const key = 's:' + (rawId !== undefined && rawId !== null ? String(rawId) : String(i));
        if (finalizedSentenceIds[key]) continue;
        finalizedSentenceIds[key] = true;
        if (isRealtimeInputEnabled()) {
          host.asr.emitFinal(text);
        } else {
          pendingFinalTexts.push(text);
        }
      } else if (Number(item.sentence_type) === 0) {
        partial += text;
      }
    }
    currentPartialText = partial;
    if (partial !== '' && isRealtimeInputEnabled()) host.asr.emitPartial(partial);
    return;
  }

  const result = msg.result;
  if (result && typeof result === 'object') {
    const sliceType = Number(result.slice_type);
    const text = typeof result.voice_text_str === 'string' ? result.voice_text_str : '';
    if (sliceType === 1) {
      if (text !== '') {
        currentPartialText = text;
        if (isRealtimeInputEnabled()) host.asr.emitPartial(text);
      }
    } else if (sliceType === 2) {
      currentPartialText = '';
      if (text === '') return;
      const rawIndex = result.index;
      const key = rawIndex !== undefined && rawIndex !== null ? 'r:' + String(rawIndex) : '';
      if (key !== '' && finalizedSentenceIds[key]) return;
      if (key !== '') finalizedSentenceIds[key] = true;
      if (isRealtimeInputEnabled()) {
        host.asr.emitFinal(text);
      } else {
        pendingFinalTexts.push(text);
      }
    }
  }
}

async function closeAfterFinal(): Promise<void> {
  try {
    await host.ws.close();
  } finally {
    resetState();
  }
}

async function onWsMessage(text: string): Promise<void> {
  if (taskId === '') return;
  let msg: Record<string, any> | null = null;
  try {
    msg = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (msg === null || msg === undefined || typeof msg !== 'object') return;

  if (msg.code !== undefined && msg.code !== null && Number(msg.code) !== 0) {
    await handleServerError(msg);
    return;
  }

  if (!handshakeOk) {
    handshakeOk = true;
    await handleSessionReady();
    return;
  }

  if (msg.final !== undefined && msg.final !== null && Number(msg.final) === 1) {
    terminalReached = true;
    processResultPayload(msg);
    if (currentPartialText !== '') {
      const tail = currentPartialText;
      currentPartialText = '';
      if (isRealtimeInputEnabled()) {
        host.asr.emitFinal(tail);
      } else {
        pendingFinalTexts.push(tail);
      }
    }
    emitAccumulatedFinal();
    await closeAfterFinal();
    return;
  }

  processResultPayload(msg);
}

function onWsBinary(_frame: Uint8Array): void {
  // 本接口识别结果为文本帧，二进制帧忽略
}

function onWsError(msg: string): void {
  if (taskId === '' || terminalReached) return;
  host.asr.emitError(msg);
}

function onWsClose(): void {
  resetState();
}

// ================= 音频数据（主 App 每帧提交，JS 决策） =================

async function sendPcm(pcm: Uint8Array): Promise<void> {
  try {
    await host.ws.sendBinary(pcm);
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

async function flushPrebuffer(): Promise<void> {
  // audioReady 直到冲刷完成后才置真：期间新到的帧继续进 prebuffer，按录制顺序保序发送
  while (prebuffer.length > 0) {
    const pending = prebuffer;
    prebuffer = [];
    for (const pcm of pending) {
      await sendPcm(pcm);
    }
  }
}

async function processAudioChunk(pcm: Uint8Array): Promise<void> {
  if (audioReady) {
    await sendPcm(pcm);
  } else {
    prebuffer.push(pcm);
    if (prebuffer.length > 300) prebuffer.shift();
  }
}

async function sendEnd(): Promise<void> {
  try {
    await host.ws.sendText(JSON.stringify({ type: 'end' }));
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

async function stop(): Promise<void> {
  if (taskId === '' || stopSent) return;
  if (!audioReady && host.ws.getState() !== 3) {
    // 握手未完成：此刻发 end 会排在缓冲音频之前，记为待发送
    stopPending = true;
    return;
  }
  stopSent = true;
  await flushPrebuffer();
  await sendEnd();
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
    onBinary: onWsBinary,
    onError: onWsError,
    onClose: onWsClose,
  },
});

export default plugin;
