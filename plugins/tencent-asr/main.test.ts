// tencent-asr 插件测试：Hy-ASR WebSocket 协议签名、参数映射、个人词典热词与实时输入行为。
//
// 动态连接 URL 由测试包装 host.ws.connect 捕获并注册到 __ximeMock，
// 这样既校验签名与参数，也能用 mock 的 sentWs / asrEvents 断言协议行为。

const plugin = (globalThis as any).plugin as Record<string, any>;
const testHost = (globalThis as any).host as any;

const ENGINE_MODEL = 'Hy-ASR';
const ENGINE_LABEL = 'Hy-ASR（混元 Hy ASR 3.0）';
let lastConnectUrl = '';

const originalWsConnect = testHost.ws.connect;
testHost.ws.connect = async function (url: string, headers?: Record<string, string>): Promise<any> {
  lastConnectUrl = url;
  __ximeMock.addWs(url);
  return originalWsConnect.call(testHost.ws, url, headers);
};

async function fresh(): Promise<void> {
  await plugin.speech.cancel();
  for (const key of testHost.config.keys()) testHost.config.remove(key);
  const events = __ximeMock.asrEvents as any[];
  events.length = 0;
  lastConnectUrl = '';
  __ximeMock.setConfig('appId', '1302405161');
  __ximeMock.setConfig('secretId', 'AKIDtest');
  __ximeMock.setConfig('secretKey', 'secret-test');
}

function sentWs(): any[] {
  return __ximeMock.sentWs as any[];
}

function sentTexts(): string[] {
  return sentWs().filter((m) => m.type === 'text').map((m) => String(m.text || ''));
}

function sentBinaries(): number[][] {
  return sentWs()
    .filter((m) => m.type === 'binary')
    .map((m) => Array.from(m.data as Uint8Array));
}

function asrEvents(): any[] {
  return __ximeMock.asrEvents as any[];
}

function finals(): string[] {
  return asrEvents().filter((e) => e.type === 'final').map((e) => e.text);
}

function partials(): string[] {
  return asrEvents().filter((e) => e.type === 'partial').map((e) => e.text);
}

function errors(): string[] {
  return asrEvents().filter((e) => e.type === 'error').map((e) => e.message);
}

function queryParams(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  const idx = url.indexOf('?');
  if (idx < 0) return out;
  for (const part of url.slice(idx + 1).split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const k = eq >= 0 ? part.slice(0, eq) : part;
    const v = eq >= 0 ? part.slice(eq + 1) : '';
    out[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}

function appIdFromUrl(url: string): string {
  const prefix = 'wss://asr.cloud.tencent.com/asr/v2/';
  assert.ok(url.indexOf(prefix) === 0, '连接地址前缀应为腾讯云 ASR V2');
  const rest = url.slice(prefix.length);
  const idx = rest.indexOf('?');
  return decodeURIComponent(idx >= 0 ? rest.slice(0, idx) : rest);
}

function verifySignature(url: string, secretKey: string): void {
  const params = queryParams(url);
  const signature = params.signature;
  assert.ok(typeof signature === 'string' && signature.length > 0, 'URL 应带 signature');
  const copy: Record<string, string> = {};
  for (const k of Object.keys(params)) {
    if (k !== 'signature') copy[k] = params[k];
  }
  const keys = Object.keys(copy).sort();
  const rawQuery = keys.map((k) => k + '=' + copy[k]).join('&');
  const signStr = 'asr.cloud.tencent.com/asr/v2/' + appIdFromUrl(url) + '?' + rawQuery;
  const expected = testHost.crypto.base64(
    testHost.crypto.hmacSha1(
      new TextEncoder().encode(secretKey),
      new TextEncoder().encode(signStr),
    ),
  );
  assert.equal(signature, expected, 'HMAC-SHA1 签名应与待签名字符串一致');
}

async function startPlugin(config?: Record<string, string>): Promise<string> {
  if (config) {
    for (const key of Object.keys(config)) __ximeMock.setConfig(key, config[key]);
  }
  assert.ok(await plugin.speech.start(), 'start 应成功');
  await plugin.ws.onOpen();
  return lastConnectUrl;
}

async function sendServer(event: Record<string, any>): Promise<void> {
  await plugin.ws.onMessage(JSON.stringify(event));
}

function handshake(): Record<string, any> {
  return { code: 0, message: 'success', voice_id: 'voice-1' };
}

function sentenceItem(text: string, type: number, id: number): Record<string, any> {
  return {
    sentence: text,
    sentence_type: type,
    sentence_id: id,
    speaker_id: -1,
    start_time: 0,
    end_time: 1000,
  };
}

function sentenceSnapshot(list: any[]): Record<string, any> {
  return {
    code: 0,
    message: 'success',
    voice_id: 'voice-1',
    message_id: 'msg-1',
    sentences: { sentence_list: list },
  };
}

function finalEvent(): Record<string, any> {
  return { code: 0, message: 'success', voice_id: 'voice-1', message_id: 'msg-final', final: 1 };
}

test('默认连接 URL、参数与签名符合腾讯云实时识别 V2 协议', async () => {
  await fresh();
  const url = await startPlugin();
  assert.equal(appIdFromUrl(url), '1302405161');
  verifySignature(url, 'secret-test');

  const q = queryParams(url);
  assert.equal(q.secretid, 'AKIDtest');
  assert.equal(q.engine_model_type, ENGINE_MODEL);
  assert.equal(q.voice_format, '1');
  assert.equal('result_mod' in q, false, 'Hy-ASR 不支持 result_mod，传了会被服务端 4001 断开');
  // 说明：已用假凭据连接腾讯云实测，带 result_mod=1 返回 4001；移除后参数校验通过（进入鉴权 4002）
  assert.equal(q.needvad, '1');
  assert.equal(q.sentence_strategy, '1');
  assert.equal(q.filter_modal, '0');
  assert.equal(q.filter_dirty, '0');
  assert.equal(q.filter_punc, '0');
  assert.equal(q.convert_num_mode, '1');
  assert.ok(/^\d+$/.test(q.timestamp), 'timestamp 应为秒级数字');
  assert.equal(Number(q.expired), Number(q.timestamp) + 86400);
  assert.ok(/^\d+$/.test(q.nonce) && Number(q.nonce) > 0 && Number(q.nonce) <= 1000000000, 'nonce 应为正整数且不超过 10 位');
  assert.ok(typeof q.voice_id === 'string' && q.voice_id.length > 0);
  assert.equal('hotword_list' in q, false);
  assert.equal('hotword_id' in q, false);
});

test('schema 包含全部界面项、顺序与默认值正确', async () => {
  await fresh();
  const schema = plugin.settings.schema() as any[];
  const keys = schema.map((f) => f.key);
  assert.deepEqual(keys, [
    'appId',
    'secretId',
    'secretKey',
    'engine',
    'realtimeInput',
    'hotwordsEnabled',
    'needVad',
    'sentenceStrategy',
    'convertNumMode',
    'filterModal',
    'filterDirty',
    'filterPunc',
    'hotwordId',
    'personalVocabulary',
  ]);
  const byKey = (key: string): any => schema.filter((f) => f.key === key)[0];
  assert.equal(byKey('appId').type, 'text');
  assert.equal(byKey('appId').required, true);
  assert.equal(byKey('secretId').type, 'secret');
  assert.equal(byKey('secretId').required, true);
  assert.equal(byKey('secretKey').type, 'secret');
  assert.equal(byKey('secretKey').required, true);
  assert.equal(byKey('engine').type, 'select');
  assert.deepEqual(byKey('engine').options, [ENGINE_LABEL]);
  assert.equal(byKey('engine').defaultValue, ENGINE_LABEL);
  assert.equal(byKey('realtimeInput').defaultValue, 'true');
  assert.equal(byKey('hotwordsEnabled').defaultValue, 'true');
  assert.equal(byKey('needVad').defaultValue, 'true');
  assert.deepEqual(byKey('sentenceStrategy').options, ['最小语义分句（0）', '段落分句（1）']);
  assert.equal(byKey('sentenceStrategy').defaultValue, '段落分句（1）');
  assert.deepEqual(byKey('convertNumMode').options, ['不转换（0）', '智能转阿拉伯数字（1）', '数学数字转换（3）']);
  assert.equal(byKey('convertNumMode').defaultValue, '智能转阿拉伯数字（1）');
  assert.deepEqual(byKey('filterModal').options, ['不过滤（0）', '部分过滤（1）', '严格过滤（2）']);
  assert.equal(byKey('filterModal').defaultValue, '不过滤（0）');
  assert.deepEqual(byKey('filterDirty').options, ['不过滤（0）', '过滤脏词（1）', '替换为*（2）']);
  assert.equal(byKey('filterDirty').defaultValue, '不过滤（0）');
  assert.equal(byKey('filterPunc').defaultValue, 'false');
  assert.equal(byKey('hotwordId').type, 'text');
  assert.equal(byKey('personalVocabulary').section, '个人词典（即时热词）');
  assert.equal(byKey('personalVocabulary').label, '即时热词');
  assert.equal(byKey('personalVocabulary').placeholder, '输入热词，按逗号或回车添加');
  assert.equal(
    byKey('personalVocabulary').helpText,
    '即时热词：用英文逗号隔开（人名、品牌、术语），识别时优先命中',
  );
  assert.equal(schema[schema.length - 1].key, 'personalVocabulary');
  // 混元 Hy-ASR 官方不支持的能力不放进界面
  assert.equal(keys.indexOf('noiseThreshold'), -1);
  assert.equal(keys.indexOf('vadSilenceTime'), -1);
  assert.equal(keys.indexOf('replaceTextId'), -1);
  assert.equal(keys.indexOf('speakerDiarization'), -1);
});

test('未配置 AppID / SecretID / SecretKey 时未就绪且 start 报错', async () => {
  await fresh();
  testHost.config.remove('secretKey');
  assert.equal(plugin.speech.isConfigured(), false);
  assert.equal(await plugin.speech.start(), false);
  assert.ok(errors().length > 0, '应上报缺少凭据错误');

  await fresh();
  testHost.config.remove('appId');
  assert.equal(plugin.speech.isConfigured(), false);
});

test('AppID 非纯数字时 start 报错且不发起连接', async () => {
  await fresh();
  __ximeMock.setConfig('appId', 'abc 123');
  assert.equal(await plugin.speech.start(), false);
  assert.equal(lastConnectUrl, '', '非法 AppID 不应发起 WebSocket 连接');
  assert.ok(errors().length > 0 && errors()[0].indexOf('AppID') >= 0);
});

test('引擎固定为 Hy-ASR，不接受其他引擎配置', async () => {
  await fresh();
  const url = await startPlugin({ engine: '16k_zh' });
  assert.equal(queryParams(url).engine_model_type, ENGINE_MODEL);
});

test('分句策略、数字转换、过滤开关与 VAD 参数映射正确', async () => {
  await fresh();
  let url = await startPlugin({
    needVad: 'false',
    sentenceStrategy: '最小语义分句（0）',
    convertNumMode: '数学数字转换（3）',
    filterModal: '严格过滤（2）',
    filterDirty: '替换为*（2）',
    filterPunc: 'true',
  });
  let q = queryParams(url);
  assert.equal(q.needvad, '0');
  assert.equal(q.sentence_strategy, '0');
  assert.equal(q.convert_num_mode, '3');
  assert.equal(q.filter_modal, '2');
  assert.equal(q.filter_dirty, '2');
  assert.equal(q.filter_punc, '1');
  verifySignature(url, 'secret-test');

  await fresh();
  url = await startPlugin({
    sentenceStrategy: '未知',
    convertNumMode: '未知',
    filterModal: '未知',
    filterDirty: '未知',
  });
  q = queryParams(url);
  assert.equal(q.sentence_strategy, '1');
  assert.equal(q.convert_num_mode, '1');
  assert.equal(q.filter_modal, '0');
  assert.equal(q.filter_dirty, '0');
});

test('个人词典生成合法 hotword_list，过滤空格/超长/重复词', async () => {
  await fresh();
  const url = await startPlugin({
    personalVocabulary: ' 祺元, 洛柯，Kylin\n\n祺元\nNew York\n非常非常非常非常非常长的热词超过十个汉字\nabcdefghijklmnopqrstuvwxyz12345',
  });
  const q = queryParams(url);
  assert.equal(q.hotword_list, '祺元|10,洛柯|10,Kylin|10');
  verifySignature(url, 'secret-test');

  await fresh();
  const url2 = await startPlugin({ hotwordsEnabled: 'false', personalVocabulary: '祺元', hotwordId: 'vocab-1' });
  const q2 = queryParams(url2);
  assert.equal('hotword_list' in q2, false);
  assert.equal(q2.hotword_id, 'vocab-1');

  await fresh();
  const url3 = await startPlugin({ personalVocabulary: '祺元', hotwordId: 'vocab-1' });
  const q3 = queryParams(url3);
  assert.equal(q3.hotword_list, '祺元|10');
  assert.equal(q3.hotword_id, 'vocab-1');
});

test('个人词典最多生成 128 个热词', async () => {
  await fresh();
  const words: string[] = [];
  for (let i = 0; i < 130; i++) words.push('w' + i);
  const url = await startPlugin({ personalVocabulary: words.join('\n') });
  const list = queryParams(url).hotword_list.split(',');
  assert.equal(list.length, 128);
  assert.equal(list[0], 'w0|10');
  assert.equal(list[127], 'w127|10');
});

test('收到 code=0 握手后才开始发音频，stop 发送 end 且不重复', async () => {
  await fresh();
  await startPlugin();
  assert.equal(sentBinaries().length, 0, '握手前不应发送音频');
  await plugin.speech.feed(new Uint8Array([1, 2, 3]));
  await plugin.speech.feed(new Uint8Array([4, 5, 6]));
  assert.equal(sentBinaries().length, 0, '握手前音频应进入 prebuffer');

  await sendServer(handshake());
  assert.deepEqual(sentBinaries(), [[1, 2, 3], [4, 5, 6]]);
  await plugin.speech.feed(new Uint8Array([7, 8, 9]));
  assert.deepEqual(sentBinaries(), [[1, 2, 3], [4, 5, 6], [7, 8, 9]]);

  await plugin.speech.stop();
  assert.ok(sentTexts().some((t) => t === '{"type":"end"}'), 'stop 应发送 end');
  await plugin.speech.stop();
  assert.equal(sentTexts().filter((t) => t === '{"type":"end"}').length, 1);
});

test('握手完成前 stop 会延迟到补发音频后再发送 end', async () => {
  await fresh();
  await startPlugin();
  await plugin.speech.feed(new Uint8Array([1, 2, 3]));
  await plugin.speech.stop();
  assert.equal(sentTexts().some((t) => t === '{"type":"end"}'), false);

  await sendServer(handshake());
  const sent = sentWs();
  const binIdx = sent.map((m) => m.type).indexOf('binary');
  const endIdx = sent.map((m) => m.type === 'text' && m.text === '{"type":"end"}' ? 1 : 0).indexOf(1);
  assert.ok(binIdx >= 0, '应补发缓冲音频');
  assert.ok(endIdx > binIdx, '应先补发音频再发送 end');
  assert.deepEqual(Array.from(sent[binIdx].data as Uint8Array), [1, 2, 3]);
});

test('实时输入开启：全量快照中新增稳态句只上送一次，中间句持续上报', async () => {
  await fresh();
  await startPlugin();
  await sendServer(handshake());

  await sendServer(sentenceSnapshot([sentenceItem('你好', 0, 0)]));
  assert.deepEqual(partials(), ['你好']);
  assert.deepEqual(finals(), []);

  await sendServer(sentenceSnapshot([
    sentenceItem('你好。', 1, 0),
    sentenceItem('世界', 0, 1),
  ]));
  assert.deepEqual(finals(), ['你好。']);
  assert.deepEqual(partials(), ['你好', '世界']);

  await sendServer(sentenceSnapshot([
    sentenceItem('你好。', 1, 0),
    sentenceItem('世界。', 1, 1),
  ]));
  assert.deepEqual(finals(), ['你好。', '世界。']);
  assert.deepEqual(partials(), ['你好', '世界']);

  await sendServer(finalEvent());
  assert.deepEqual(finals(), ['你好。', '世界。']);
  assert.equal(testHost.ws.getState(), 3, 'final=1 后应关闭连接');
});

test('实时输入关闭：忽略中间结果，final=1 一次性上报所有稳态句', async () => {
  await fresh();
  await startPlugin({ realtimeInput: 'false' });
  await sendServer(handshake());
  await sendServer(sentenceSnapshot([sentenceItem('第一句', 0, 0)]));
  assert.deepEqual(partials(), []);
  await sendServer(sentenceSnapshot([
    sentenceItem('第一句。', 1, 0),
    sentenceItem('第二句', 0, 1),
  ]));
  await sendServer(sentenceSnapshot([
    sentenceItem('第一句。', 1, 0),
    sentenceItem('第二句。', 1, 1),
  ]));
  assert.deepEqual(finals(), []);
  assert.deepEqual(partials(), []);

  await plugin.speech.stop();
  assert.ok(sentTexts().some((t) => t === '{"type":"end"}'));
  await sendServer(finalEvent());
  assert.deepEqual(finals(), ['第一句。第二句。']);
});

test('实时输入关闭时 final 消息里的未定稿句也会并入一次性结果', async () => {
  await fresh();
  await startPlugin({ realtimeInput: 'false' });
  await sendServer(handshake());
  await sendServer(sentenceSnapshot([sentenceItem('确认', 1, 0)]));
  await sendServer(sentenceSnapshot([
    sentenceItem('确认', 1, 0),
    sentenceItem('尾句', 0, 1),
  ]));
  await sendServer(finalEvent());
  assert.deepEqual(finals(), ['确认尾句']);
});

test('兼容 sentences 为数组/单对象的返回格式', async () => {
  await fresh();
  await startPlugin();
  await sendServer(handshake());
  await sendServer({
    code: 0,
    voice_id: 'voice-1',
    sentences: [{ sentence: '实时语音', sentence_type: 0, sentence_id: 0 }],
  });
  assert.deepEqual(partials(), ['实时语音']);
  await sendServer({
    code: 0,
    voice_id: 'voice-1',
    sentences: [{ sentence: '实时语音识别。', sentence_type: 1, sentence_id: 0 }],
  });
  assert.deepEqual(finals(), ['实时语音识别。']);
});

test('兼容旧 result 格式（slice_type / voice_text_str）', async () => {
  await fresh();
  await startPlugin();
  await sendServer(handshake());
  await sendServer({ code: 0, message: 'success', result: { slice_type: 0, index: 0, voice_text_str: '' } });
  await sendServer({ code: 0, message: 'success', result: { slice_type: 1, index: 0, voice_text_str: 'ni' } });
  await sendServer({ code: 0, message: 'success', result: { slice_type: 2, index: 0, voice_text_str: '你好。' } });
  await sendServer({ code: 0, message: 'success', result: { slice_type: 2, index: 0, voice_text_str: '你好。' } });
  await sendServer(finalEvent());
  assert.deepEqual(partials(), ['ni']);
  assert.deepEqual(finals(), ['你好。']);
});

test('final=1 后服务端直接断 TCP 导致的 ws 错误不重复上报', async () => {
  await fresh();
  await startPlugin();
  await sendServer(handshake());
  await sendServer(finalEvent());
  plugin.ws.onError('连接失败');
  assert.deepEqual(errors(), [], '正常结束后迟到的 ws 断开错误不应再提示');
});

test('服务端非 0 code 上报错误并关闭；ws 错误照常上报', async () => {
  await fresh();
  await startPlugin();
  await sendServer({ code: 4002, message: '鉴权失败', voice_id: 'voice-1' });
  const errs = errors();
  assert.equal(errs.length, 1);
  assert.ok(errs[0].indexOf('4002') >= 0);
  assert.ok(errs[0].indexOf('鉴权失败') >= 0);
  assert.equal(testHost.ws.getState(), 3);

  await fresh();
  await startPlugin();
  plugin.ws.onError('网络异常');
  assert.deepEqual(errors(), ['网络异常']);
});

test('cancel 丢弃缓存且不上报文本', async () => {
  await fresh();
  await startPlugin({ realtimeInput: 'false' });
  await sendServer(handshake());
  await sendServer(sentenceSnapshot([sentenceItem('不要上报。', 1, 0)]));
  await plugin.speech.cancel();
  await sendServer(finalEvent());
  assert.deepEqual(finals(), []);
  assert.deepEqual(partials(), []);
});
