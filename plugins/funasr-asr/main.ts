// 阿里百炼 Qwen 3.1 / 4.0 实时语音识别（TypeScript 脚本插件）
//
// 职责划分：
//   JS    = 全部功能逻辑（连接时机、状态机、prebuffer、dashscope 协议组装/解析、结果上报）
//   宿主  = 仅提供通用原语：
//     host.ws         通用 WebSocket 白名单（connect/sendText/sendBinary/close，事件走回调槽）
//     host.asr.emit*  结果回传桥（final/partial/error/state）
//     host.config / host.uuid；JSON 用 JS 原生 JSON
//   主 App 只把 PCM 数据通过 processAudioChunk 提交给 JS，由 JS 决定缓冲还是发送
//
// 沙箱约束：无 URL/Intl；JSON.parse 非法输入抛异常，须 try/catch。
// TS 范式：host.ws 为 async 服务（await；失败 throw XimeError，try/catch 后 emitError 上报）。

const WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference/';
const SAMPLE_RATE = 16000;
const FORMAT = 'pcm';

// 配置 key
const KEY_API_KEY = 'apiKey';
const KEY_MODEL = 'model';
const KEY_V4_WS_URL = 'v4WsUrl';
const KEY_REALTIME_INPUT = 'realtimeInput';
const KEY_SMOOTH_SPEECH = 'smoothSpeech';
const KEY_SMOOTH_LEVEL = 'smoothLevel';
const KEY_SMOOTH_PROMPT = 'smoothPrompt';
const KEY_SPEAKER_DIARIZATION = 'speakerDiarization';
const KEY_HOTWORDS_ENABLED = 'hotwordsEnabled';
const KEY_SILENCE_OPTION = 'silenceOption';
const KEY_PICKUP_MODE = 'pickupMode';
const KEY_KEEP_DIALECT = 'keepDialect';
const KEY_MULTI_THRESHOLD = 'multiThreshold';
const KEY_SPEECH_NOISE_THRESHOLD = 'speechNoiseThreshold';
const KEY_VOCABULARY_ID = 'vocabularyId';
const KEY_LANGUAGE_HINTS = 'languageHints';
const KEY_HEARTBEAT = 'heartbeat';
const KEY_SENSITIVE_USE_SYSTEM = 'sensitiveUseSystem';
const KEY_SENSITIVE_SIGNED_WORDS = 'sensitiveSignedWords';
const KEY_SENSITIVE_EMPTY_WORDS = 'sensitiveEmptyWords';
const KEY_CONTEXT_USER_TEXT = 'contextUserText';
const KEY_CONTEXT_ASSISTANT_TEXT = 'contextAssistantText';
const KEY_PERSONAL_VOCABULARY = 'personalVocabulary';

// 千问 3.1 与 4.0 模型
const MODEL_STREAMING = 'qwen-audio-3.1-asr-flash-streaming';
const MODEL_MESSAGE = 'qwen-audio-3.1-asr-flash-message';
const MODEL_V4_STREAMING = 'qwen-audio-4-asr-streaming';
const MODEL_PRESETS = [MODEL_STREAMING, MODEL_MESSAGE, MODEL_V4_STREAMING];
const DEFAULT_MODEL = MODEL_STREAMING;

// 4.0 润色等级（smooth_level）：官方仅接受整数 1～4，默认不传走官方默认润色
const DEFAULT_SMOOTH_LEVEL = '默认（不传等级）';
const SMOOTH_LEVEL_OPTIONS = [DEFAULT_SMOOTH_LEVEL, '1', '2', '3', '4'];
const SMOOTH_LEVEL_VALUES: Record<string, number | null> = {
  [DEFAULT_SMOOTH_LEVEL]: null,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
};

// 停顿断句（max_sentence_silence）：官方默认（800ms）不传参数，其余显式传毫秒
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

// 拾音模式（vad_model）
const PICKUP_NEAR = '近场（near_meeting_16k）';
const PICKUP_FAR = '远场（far_field_meeting_16k）';
const PICKUP_OPTIONS = [PICKUP_NEAR, PICKUP_FAR];
const DEFAULT_PICKUP = PICKUP_NEAR;
const PICKUP_MODEL_VALUES: Record<string, string> = {
  [PICKUP_NEAR]: 'near_meeting_16k',
  [PICKUP_FAR]: 'far_field_meeting_16k',
};

// 官方支持的语种代码（language_hints）
const LANGUAGE_CODES = [
  'zh', 'en', 'ja', 'ko', 'vi', 'th', 'id', 'ms', 'tl', 'hi',
  'ar', 'fr', 'de', 'es', 'pt', 'ru', 'it', 'nl', 'sv', 'da',
  'fi', 'no', 'el', 'pl', 'cs', 'hu', 'ro', 'bg', 'hr', 'sk',
];

const MAX_HOTWORDS = 2000;
const MAX_SENSITIVE_WORDS = 32;
const MAX_CONTEXT_MESSAGES = 5;

let taskId = '';
let audioReady = false;
let prebuffer: Uint8Array[] = [];
// task-started 到达前收到 stop：置位后由 onWsMessage 在补发缓存之后发 finish-task
let stopPending = false;
// 关闭实时输入时，暂存各分句最终文本，task-finished 后一次性上报
let pendingFinalTexts: string[] = [];
// 会话级快照：避免录音途中修改设置导致 run-task 与结果处理口径不一致
let sessionModel = DEFAULT_MODEL;
let sessionRealtime = true;
let sessionDiarization = false;

function resetSession(): void {
  taskId = '';
  audioReady = false;
  prebuffer = [];
  stopPending = false;
  pendingFinalTexts = [];
  sessionModel = DEFAULT_MODEL;
  sessionRealtime = true;
  sessionDiarization = false;
}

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

function currentModel(): string {
  const selected = host.config.get(KEY_MODEL) || '';
  return MODEL_PRESETS.indexOf(selected) >= 0 ? selected : DEFAULT_MODEL;
}

function resolveV4WsUrl(): { url: string | null; error: string | null } {
  const raw = textConfig(KEY_V4_WS_URL);
  if (raw === '') {
    return {
      url: null,
      error: '使用 4.0 模型前，请在插件设置中填写 4.0 模型 WebSocket 地址（以 wss:// 开头）',
    };
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith('ss://')) {
    return {
      url: null,
      error: '4.0 服务地址开头少打了字母 w，请把 ss:// 改为 wss://',
    };
  }
  if (lower.startsWith('ws://')) {
    return {
      url: null,
      error: '4.0 服务地址请使用加密的 wss:// 开头，不要用 ws://',
    };
  }
  if (!lower.startsWith('wss://') || /\s/.test(raw)) {
    return {
      url: null,
      error: '4.0 服务地址格式不正确，请填写完整的 wss://域名/api-ws/v1/inference 地址',
    };
  }
  const rest = raw.slice(6);
  const authority = rest.split('/')[0].split('?')[0].split('#')[0];
  const hostname = authority.split(':')[0];
  if (hostname === '') {
    return {
      url: null,
      error: '4.0 服务地址缺少域名，请填写完整的 wss://域名/api-ws/v1/inference 地址',
    };
  }
  return { url: 'wss://' + rest, error: null };
}

function selectedSmoothLevel(): number | null {
  const selected = host.config.get(KEY_SMOOTH_LEVEL);
  const key = selected === null || selected === undefined || selected === ''
    ? DEFAULT_SMOOTH_LEVEL
    : selected;
  if (Object.prototype.hasOwnProperty.call(SMOOTH_LEVEL_VALUES, key)) return SMOOTH_LEVEL_VALUES[key];
  return null;
}

function isConfigured(): boolean {
  if (textConfig(KEY_API_KEY) === '') return false;
  if (currentModel() === MODEL_V4_STREAMING) return resolveV4WsUrl().url !== null;
  return true;
}

function selectedSilenceMs(): number | null {
  const selected = host.config.get(KEY_SILENCE_OPTION);
  const key = selected === null || selected === undefined || selected === ''
    ? DEFAULT_SILENCE_OPTION
    : selected;
  if (Object.prototype.hasOwnProperty.call(SILENCE_MS, key)) return SILENCE_MS[key];
  return SILENCE_MS[DEFAULT_SILENCE_OPTION];
}

function pickupModelValue(): string {
  const selected = host.config.get(KEY_PICKUP_MODE);
  const key = selected === null || selected === undefined || selected === ''
    ? DEFAULT_PICKUP
    : selected;
  if (Object.prototype.hasOwnProperty.call(PICKUP_MODEL_VALUES, key)) return PICKUP_MODEL_VALUES[key];
  return PICKUP_MODEL_VALUES[DEFAULT_PICKUP];
}

function parseSpeechNoiseThreshold(): number | null {
  const raw = textConfig(KEY_SPEECH_NOISE_THRESHOLD);
  if (raw === '') return null;
  const value = Number(raw);
  if (!isFinite(value) || value < -1 || value > 1) return null;
  return value;
}

function parseLanguageHints(): string[] {
  const raw = host.config.get(KEY_LANGUAGE_HINTS) || '';
  if (raw === '') return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const code = part.trim();
    if (code !== '' && LANGUAGE_CODES.indexOf(code) >= 0 && out.indexOf(code) < 0) {
      out.push(code);
    }
  }
  return out;
}

function splitLines(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/\r?\n/)) {
    const line = part.trim();
    if (line !== '') out.push(line);
  }
  return out;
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

function buildPersonalVocabulary(): Record<string, number> | null {
  const lines = splitWords(host.config.get(KEY_PERSONAL_VOCABULARY) || '');
  if (lines.length === 0) return null;
  const vocab: Record<string, number> = Object.create(null);
  let count = 0;
  for (const word of lines) {
    if (Object.prototype.hasOwnProperty.call(vocab, word)) continue;
    if (count >= MAX_HOTWORDS) break;
    vocab[word] = 5;
    count++;
  }
  return count > 0 ? vocab : null;
}

function buildSpecialWordFilter(): string | null {
  const systemReserved = boolConfig(KEY_SENSITIVE_USE_SYSTEM, false);
  const signedAll = splitLines(host.config.get(KEY_SENSITIVE_SIGNED_WORDS) || '');
  const emptyAll = splitLines(host.config.get(KEY_SENSITIVE_EMPTY_WORDS) || '');
  const signed: string[] = [];
  const empty: string[] = [];
  let remaining = MAX_SENSITIVE_WORDS;
  for (const word of signedAll) {
    if (remaining <= 0) break;
    if (signed.indexOf(word) >= 0) continue;
    signed.push(word);
    remaining--;
  }
  for (const word of emptyAll) {
    if (remaining <= 0) break;
    if (empty.indexOf(word) >= 0) continue;
    empty.push(word);
    remaining--;
  }
  if (!systemReserved && signed.length === 0 && empty.length === 0) return null;
  return JSON.stringify({
    filter_with_signed: { word_list: signed },
    filter_with_empty: { word_list: empty },
    system_reserved_filter: systemReserved,
  });
}

function buildContext(): Array<Record<string, any>> {
  const userLines = splitLines(host.config.get(KEY_CONTEXT_USER_TEXT) || '').slice(0, MAX_CONTEXT_MESSAGES);
  // 助手消息必须跟随对应轮次的用户消息；多出的助手行不发送
  const assistantLines = splitLines(host.config.get(KEY_CONTEXT_ASSISTANT_TEXT) || '')
    .slice(0, userLines.length);
  const context: Array<Record<string, any>> = [];
  const max = Math.max(userLines.length, assistantLines.length);
  for (let i = 0; i < max; i++) {
    if (i < userLines.length) {
      context.push({
        role: 'user',
        content: [{ type: 'input_text', text: userLines[i] }],
      });
    }
    if (i < assistantLines.length) {
      context.push({
        role: 'assistant',
        content: [{ type: 'text', text: assistantLines[i] }],
      });
    }
  }
  return context;
}

// ================= 设置页 =================

function getSettingsSchema(): XimeUiNode[] {
  return [
    {
      key: KEY_API_KEY,
      label: 'API Key',
      type: 'secret',
      required: true,
      placeholder: '输入阿里百炼 API Key',
      helpText: '访问阿里云百炼平台获取 API Key',
      section: '基础设置',
    },
    {
      key: KEY_MODEL,
      label: '识别模型',
      type: 'select',
      defaultValue: DEFAULT_MODEL,
      options: MODEL_PRESETS,
      helpText: '3.1 流式 / 3.1 消息式使用默认公共地址；4.0 流式（qwen-audio-4-asr-streaming）须在下方填写专属 WebSocket 地址',
      section: '基础设置',
    },
    {
      key: KEY_V4_WS_URL,
      label: '4.0 模型 WebSocket 地址',
      type: 'text',
      defaultValue: '',
      placeholder: 'wss://<业务空间ID>.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference',
      helpText: '仅选择 qwen-audio-4-asr-streaming 时生效（须以 wss:// 开头，不要漏掉 w；3.1 模型忽略此项）。首次连接新域名时宿主会弹窗请求联网授权，点「允许」即可',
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
      key: KEY_SMOOTH_SPEECH,
      label: '口语顺滑',
      type: 'switch',
      defaultValue: 'true',
      helpText: '仅最终结果生效：过滤「嗯、啊」等语气词与重复表述（3.1 消息式与 4.0 流式支持；4.0 开启「实时说话人分离」时自动关闭避免官方报错）',
      section: '语音输入',
    },
    {
      key: KEY_SMOOTH_LEVEL,
      label: '4.0 润色等级',
      type: 'select',
      defaultValue: DEFAULT_SMOOTH_LEVEL,
      options: SMOOTH_LEVEL_OPTIONS,
      helpText: '仅 4.0 流式模型且开启「口语顺滑」时生效，支持整数 1～4（默认不传）。下方若填写了「4.0 润色提示词」，将优先使用提示词而不传等级，避免官方报错',
      section: '语音输入',
    },
    {
      key: KEY_SMOOTH_PROMPT,
      label: '4.0 润色提示词',
      type: 'text',
      defaultValue: '',
      placeholder: '例如：去除重复表达，保留原话中的时间和数字',
      helpText: '仅 4.0 流式模型且开启「口语顺滑」时生效；用一句话描述润色要求。留空则按上方润色等级或默认方式润色',
      section: '语音输入',
    },
    {
      key: KEY_SPEAKER_DIARIZATION,
      label: '4.0 实时说话人分离',
      type: 'switch',
      defaultValue: 'false',
      helpText: '仅 4.0 流式模型支持（百炼邀测中）；在定稿前标注说话人编号。官方限制不能与「口语顺滑」同时开启，开启后插件会自动跳过口语顺滑',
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
      key: KEY_SILENCE_OPTION,
      label: '停顿断句',
      type: 'select',
      defaultValue: DEFAULT_SILENCE_OPTION,
      options: SILENCE_OPTIONS,
      helpText: 'VAD 静音判停时长（max_sentence_silence），官方默认 800 毫秒',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_PICKUP_MODE,
      label: '拾音模式',
      type: 'select',
      defaultValue: DEFAULT_PICKUP,
      options: PICKUP_OPTIONS,
      helpText: '近场适合手机手持；远场适合会议、音箱、车载（vad_model）',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_KEEP_DIALECT,
      label: '保留方言说法',
      type: 'switch',
      defaultValue: 'true',
      helpText: '方言按原话输出；关闭则转成普通话（3.1 与 4.0 均支持，3.1 消息式仅最终结果生效）',
      section: '以下为当前服务商专属设置，只影响当前选中的服务商',
    },
    {
      key: KEY_MULTI_THRESHOLD,
      label: '多阈值模式',
      type: 'switch',
      defaultValue: 'false',
      helpText: '防止 VAD 断句切得过长（仅 3.1 / 4.0 流式模型支持）',
      section: '更多官方参数',
    },
    {
      key: KEY_SPEECH_NOISE_THRESHOLD,
      label: '语音/噪音判定阈值',
      type: 'text',
      defaultValue: '',
      placeholder: '例如 -0.5（留空不设置）',
      helpText: '语音与噪音判定阈值，范围 -1.0 到 1.0，数值越大越严格；高级参数建议每次调整 0.1',
      section: '更多官方参数',
    },
    {
      key: KEY_VOCABULARY_ID,
      label: '预编译热词表 ID',
      type: 'text',
      defaultValue: '',
      placeholder: '留空不启用；需在百炼控制台创建热词表',
      helpText: '对应 vocabulary_id；可与个人词库同时使用（官方自动合并）',
      section: '更多官方参数',
    },
    {
      key: KEY_LANGUAGE_HINTS,
      label: '语种提示',
      type: 'multi_select',
      defaultValue: '',
      options: LANGUAGE_CODES,
      helpText: '对应当前待识别音频语种；不选则自动识别语言',
      section: '更多官方参数',
    },
    {
      key: KEY_HEARTBEAT,
      label: '心跳保活',
      type: 'switch',
      defaultValue: 'false',
      helpText: '持续发送静音音频时保持连接不中断；官方默认关闭',
      section: '更多官方参数',
    },
    {
      key: KEY_SENSITIVE_USE_SYSTEM,
      label: '系统预置敏感词',
      type: 'switch',
      defaultValue: 'false',
      helpText: '启用系统内置敏感词库（匹配词替换为 *）；仅 3.1 / 4.0 流式模型支持',
      section: '更多官方参数',
    },
    {
      key: KEY_SENSITIVE_SIGNED_WORDS,
      label: '替换为星号的敏感词',
      type: 'textarea',
      defaultValue: '',
      placeholder: '每行一个词',
      helpText: '匹配词替换为等长星号；最多 32 个敏感词；仅 3.1 / 4.0 流式模型支持',
      section: '更多官方参数',
    },
    {
      key: KEY_SENSITIVE_EMPTY_WORDS,
      label: '替换为空的敏感词',
      type: 'textarea',
      defaultValue: '',
      placeholder: '每行一个词',
      helpText: '匹配词从识别结果中移除；与上一项合计最多 32 个；仅 3.1 / 4.0 流式模型支持',
      section: '更多官方参数',
    },
    {
      key: KEY_CONTEXT_USER_TEXT,
      label: '用户上下文',
      type: 'textarea',
      defaultValue: '',
      placeholder: '每行一条用户语境，例如：我在祺元项目工作，负责璇枢系统。',
      helpText: '作为上下文 user 消息发送（最多 5 条）；用于提升专有名词识别',
      section: '更多官方参数',
    },
    {
      key: KEY_CONTEXT_ASSISTANT_TEXT,
      label: '助手上下文',
      type: 'textarea',
      defaultValue: '',
      placeholder: '每行一条助手回复',
      helpText: '作为上下文 assistant 消息发送（最多 5 条）；按轮次与用户上下文配对',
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

// ================= 启动 =================

async function start(): Promise<boolean> {
  const apiKey = textConfig(KEY_API_KEY);
  if (apiKey === '') {
    host.asr.emitError('未配置 API Key，请在插件设置中填写');
    return false;
  }
  const model = currentModel();
  let wsUrl = WS_URL;
  if (model === MODEL_V4_STREAMING) {
    const resolved = resolveV4WsUrl();
    if (resolved.url === null) {
      host.asr.emitError(resolved.error || '4.0 服务地址无效');
      return false;
    }
    wsUrl = resolved.url;
  }
  resetSession();
  taskId = host.uuid();
  sessionModel = model;
  sessionRealtime = isRealtimeInputEnabled();
  sessionDiarization = model === MODEL_V4_STREAMING && boolConfig(KEY_SPEAKER_DIARIZATION, false);
  try {
    await host.ws.connect(wsUrl, { Authorization: 'Bearer ' + apiKey });
  } catch (e) {
    resetSession();
    host.asr.emitError((e as Error).message);
    return false;
  }
  return true;
}

// ================= WebSocket 事件（状态机） =================

async function onWsOpen(): Promise<void> {
  await sendRunTask();
}

function formatFinalText(sentence: Record<string, any>, resultText: string): string {
  if (
    sessionDiarization &&
    sentence.speaker_id !== null &&
    sentence.speaker_id !== undefined
  ) {
    const sid = String(sentence.speaker_id).trim();
    if (sid !== '') return '[' + sid + '] ' + resultText;
  }
  return resultText;
}

function emitAccumulatedFinal(): void {
  if (pendingFinalTexts.length === 0) return;
  const text = pendingFinalTexts.join(sessionDiarization ? '\n' : '');
  pendingFinalTexts = [];
  if (text !== '') host.asr.emitFinal(text);
}

async function onWsMessage(text: string): Promise<void> {
  if (taskId === '') return;
  let msg: Record<string, any> | null = null;
  try {
    msg = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (msg === null || msg === undefined || msg.header === null || msg.header === undefined) return;
  const header = msg.header;
  // 忽略上一个已结束任务的迟到事件，防止跨会话串扰
  if (header.task_id && header.task_id !== taskId) return;
  const event = header.event;

  if (event === 'task-started') {
    // 任务就绪：开始直发音频，并冲刷连接建立前缓冲的音频
    audioReady = true;
    const flushed = await flushPrebuffer();
    if (stopPending) {
      // 任务就绪前已收到 stop：先补发开头音频再发 finish-task，否则结束指令会排在音频前面
      stopPending = false;
      if (flushed && taskId !== '') await sendFinishTask();
    }
  } else if (event === 'result-generated') {
    const output = msg.payload ? msg.payload.output : null;
    if (output === null || output === undefined) return;
    const sentence = output.sentence;
    if (sentence === null || sentence === undefined || sentence.heartbeat) return;
    const resultText = sentence.text || '';
    if (resultText === '') return;
    if (sentence.sentence_end) {
      const finalText = formatFinalText(sentence, resultText);
      if (sessionRealtime) {
        host.asr.emitFinal(finalText);
      } else {
        pendingFinalTexts.push(finalText);
      }
    } else if (sessionRealtime) {
      host.asr.emitPartial(resultText);
    }
  } else if (event === 'task-finished') {
    emitAccumulatedFinal();
    resetSession();
    await host.ws.close();
  } else if (event === 'task-failed') {
    resetSession();
    const code = header.error_code || 'UNKNOWN';
    const reason = header.error_message || 'Unknown error';
    host.asr.emitError('识别失败 [' + code + ']: ' + reason);
    await host.ws.close();
  }
}

function onWsError(msg: string): void {
  host.asr.emitError(msg);
}

function onWsClose(): void {
  resetSession();
}

// ================= 音频数据（主 App 每帧提交，JS 决策） =================

async function processAudioChunk(pcm: Uint8Array): Promise<void> {
  if (taskId === '') return;
  if (audioReady) {
    try {
      await host.ws.sendBinary(pcm);
    } catch (e) {
      host.asr.emitError((e as Error).message);
    }
  } else {
    prebuffer.push(pcm);
    if (prebuffer.length > 300) prebuffer.shift();
  }
}

async function flushPrebuffer(): Promise<boolean> {
  const frames = prebuffer;
  prebuffer = [];
  for (const frame of frames) {
    if (taskId === '') return false;
    try {
      await host.ws.sendBinary(frame);
    } catch (e) {
      host.asr.emitError((e as Error).message);
      return false;
    }
  }
  return true;
}

// ================= dashscope 协议 =================

function buildRunTaskParameters(model: string): Record<string, any> {
  const isMessage = model === MODEL_MESSAGE;
  const isV4 = model === MODEL_V4_STREAMING;
  const parameters: Record<string, any> = {
    format: FORMAT,
    sample_rate: SAMPLE_RATE,
    vad_model: pickupModelValue(),
    keep_dialect: boolConfig(KEY_KEEP_DIALECT, true),
    heartbeat: boolConfig(KEY_HEARTBEAT, false),
  };

  const silence = selectedSilenceMs();
  if (silence !== null) parameters.max_sentence_silence = silence;

  if (isMessage) {
    parameters.disfluency_removal_enabled = boolConfig(KEY_SMOOTH_SPEECH, true);
    if (sessionRealtime) parameters.intermediate_result_enabled = true;
  } else if (isV4) {
    parameters.multi_threshold_mode_enabled = boolConfig(KEY_MULTI_THRESHOLD, false);
    if (sessionRealtime) parameters.intermediate_result_enabled = true;
    // 官方限制：说话人分离与口语顺滑互斥，开启分离时跳过润色参数避免报错
    if (sessionDiarization) {
      parameters.speaker_diarization_enabled = true;
    } else {
      const smoothEnabled = boolConfig(KEY_SMOOTH_SPEECH, true);
      parameters.disfluency_removal_enabled = smoothEnabled;
      if (smoothEnabled) {
        // 官方限制：smooth_level 与非空白 smooth_prompt 不能同时传入
        const smoothPrompt = textConfig(KEY_SMOOTH_PROMPT);
        if (smoothPrompt !== '') {
          parameters.smooth_prompt = smoothPrompt;
        } else {
          const smoothLevel = selectedSmoothLevel();
          if (smoothLevel !== null) parameters.smooth_level = smoothLevel;
        }
      }
    }
  } else {
    parameters.multi_threshold_mode_enabled = boolConfig(KEY_MULTI_THRESHOLD, false);
  }

  const noiseThreshold = parseSpeechNoiseThreshold();
  if (noiseThreshold !== null) parameters.speech_noise_threshold = noiseThreshold;

  const vocabularyId = textConfig(KEY_VOCABULARY_ID);
  if (vocabularyId !== '') parameters.vocabulary_id = vocabularyId;

  if (boolConfig(KEY_HOTWORDS_ENABLED, true)) {
    const vocabulary = buildPersonalVocabulary();
    if (vocabulary !== null) parameters.vocabulary = vocabulary;
  }

  const hints = parseLanguageHints();
  if (hints.length > 0) parameters.language_hints = hints;

  if (!isMessage) {
    const filter = buildSpecialWordFilter();
    if (filter !== null) parameters.special_word_filter = filter;
  }

  return parameters;
}

async function sendRunTask(): Promise<void> {
  if (taskId === '') return;
  const model = sessionModel;
  const context = buildContext();
  try {
    await host.ws.sendText(JSON.stringify({
      header: {
        action: 'run-task',
        task_id: taskId,
        streaming: 'duplex',
      },
      payload: {
        task_group: 'audio',
        task: 'asr',
        'function': 'recognition',
        model,
        parameters: buildRunTaskParameters(model),
        input: context.length > 0 ? { context } : {},
      },
    }));
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

/** 结束任务：服务端回 task-finished 后断开。 */
async function sendFinishTask(): Promise<void> {
  if (taskId === '') return;
  try {
    await host.ws.sendText(JSON.stringify({
      header: {
        action: 'finish-task',
        task_id: taskId,
        streaming: 'duplex',
      },
      payload: { input: {} },
    }));
  } catch (e) {
    host.asr.emitError((e as Error).message);
  }
}

async function stop(): Promise<void> {
  if (taskId === '') return;
  if (!audioReady && host.ws.getState() !== 3) {
    // task-started 未到：此刻发 finish-task 会排在缓冲音频之前（服务端已收尾，音频被丢弃），
    // 记为待发送，由 onWsMessage 补发缓存后再发；连接已关闭时照常发送以暴露错误
    stopPending = true;
    return;
  }
  await sendFinishTask();
}

async function cancel(): Promise<void> {
  resetSession();
  await host.ws.close();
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
