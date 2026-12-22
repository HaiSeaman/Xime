// volc-asr 插件测试：新版 Realtime JSON 协议、设置项、个人词库与实时输入行为。
//
// 插件经 host.ws 发 JSON 文本帧，测试用 __ximeMock 收集 sentWs / asrEvents；
// 每个用例开始先重置配置与插件状态（mock 不跨用例自动隔离）。

const plugin = (globalThis as any).plugin as Record<string, any>;
const testHost = (globalThis as any).host as any;

const WS_URL = 'wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime';

async function fresh(): Promise<void> {
  await plugin.speech.cancel();
  for (const key of testHost.config.keys()) testHost.config.remove(key);
  const events = __ximeMock.asrEvents as any[];
  events.length = 0;
  __ximeMock.setConfig('apiKey', 'sk-test');
}

function sentTexts(): string[] {
  const sent = __ximeMock.sentWs as Array<any>;
  return sent.filter((m) => m.type === 'text').map((m) => String(m.text || ''));
}

function sentJson(): any[] {
  return sentTexts().map((t) => JSON.parse(t));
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

function lastSessionCreate(): any {
  const texts = sentTexts().filter((t) => t.indexOf('"type":"session.create"') >= 0);
  assert.ok(texts.length > 0, '应已发送 session.create');
  return JSON.parse(texts[texts.length - 1]);
}

async function startSession(config?: Record<string, string>): Promise<any> {
  if (config) {
    for (const key of Object.keys(config)) __ximeMock.setConfig(key, config[key]);
  }
  __ximeMock.addWs(WS_URL);
  assert.ok(await plugin.speech.start(), 'start 应成功');
  await plugin.ws.onOpen();
  return lastSessionCreate();
}

async function sendServer(event: Record<string, any>): Promise<void> {
  await plugin.ws.onMessage(JSON.stringify(event));
}

function sessionCreated(): Record<string, any> {
  return { type: 'session.created', event_id: 'evt-created', session: { id: 'sess-1' } };
}

function partialEvent(text: string): Record<string, any> {
  return {
    type: 'conversation.item.input_audio_transcription.partial',
    event_id: 'evt-partial',
    item_id: 'item-1',
    content_index: 0,
    partial_transcript: text,
  };
}

function completedEvent(text: string): Record<string, any> {
  return {
    type: 'conversation.item.input_audio_transcription.completed',
    event_id: 'evt-completed',
    item_id: 'item-1',
    content_index: 0,
    transcript: text,
  };
}

function sessionClosed(): Record<string, any> {
  return { type: 'session.closed', event_id: 'evt-closed' };
}

test('默认发送新版 Realtime session.create 且 extension 位于顶层', async () => {
  await fresh();
  const req = await startSession();
  assert.equal(req.type, 'session.create');
  assert.ok(typeof req.event_id === 'string' && req.event_id.length > 0);
  assert.equal(req.session.type, 'transcription');
  const input = req.session.audio.input;
  assert.deepEqual(input.format, { type: 'pcm', rate: 16000 });
  assert.deepEqual(input.transcription, { model: 'seed-asr-realtime-2.0', delay: 'medium' });
  assert.equal('keywords' in input.transcription, false);
  assert.deepEqual(input.turn_detection, { type: 'server_vad', silence_duration_ms: 2000 });
  assert.equal('extension' in req.session, false, 'extension 不应放在 session 内');
  assert.deepEqual(req.extension.request, {
    enable_itn: true,
    enable_punc: true,
    enable_ddc: true,
    enable_accelerate_text: false,
    accelerate_score: 0,
  });
  assert.equal('output_zh_variant' in req.extension.request, false);
});

test('schema 只保留新版协议需要的设置项且个人词库在最后', async () => {
  await fresh();
  const schema = plugin.settings.schema() as any[];
  const keys = schema.map((f) => f.key);
  assert.deepEqual(keys, [
    'apiKey',
    'realtimeInput',
    'autoPunctuation',
    'smoothSpeech',
    'hotwordsEnabled',
    'delayMode',
    'itnEnabled',
    'silenceOption',
    'zhVariant',
    'firstCharAccel',
    'personalVocabulary',
  ]);
  const byKey = (key: string): any => schema.filter((f) => f.key === key)[0];
  assert.equal(byKey('apiKey').required, true);
  assert.deepEqual(byKey('delayMode').options, [
    '低延迟（low，响应更快）',
    '均衡（medium，兼顾延迟与准确率）',
    '高精度（high，准确率更高）',
  ]);
  assert.equal(byKey('delayMode').defaultValue, '均衡（medium，兼顾延迟与准确率）');
  assert.deepEqual(byKey('silenceOption').options, [
    '官方默认（800 毫秒）',
    '500 毫秒（更快）',
    '800 毫秒',
    '1000 毫秒（更完整）',
    '1500 毫秒（最完整）',
    '2000 毫秒（长停顿）',
  ]);
  assert.equal(byKey('silenceOption').defaultValue, '2000 毫秒（长停顿）');
  assert.deepEqual(byKey('zhVariant').options, ['简体', '繁体（大陆）', '繁体（台湾）', '繁体（香港）']);
  assert.equal(byKey('zhVariant').defaultValue, '简体');
  assert.equal(byKey('realtimeInput').defaultValue, 'true');
  assert.equal(byKey('autoPunctuation').defaultValue, 'true');
  assert.equal(byKey('smoothSpeech').defaultValue, 'true');
  assert.equal(byKey('hotwordsEnabled').defaultValue, 'true');
  assert.equal(byKey('itnEnabled').defaultValue, 'true');
  assert.equal(byKey('firstCharAccel').defaultValue, 'false');
  assert.equal(byKey('personalVocabulary').section, '个人词典（即时热词）');
  assert.equal(byKey('personalVocabulary').label, '即时热词');
  assert.equal(byKey('personalVocabulary').placeholder, '输入热词，按逗号或回车添加');
  assert.equal(
    byKey('personalVocabulary').helpText,
    '即时热词：用英文逗号隔开（人名、品牌、术语），识别时优先命中',
  );
  assert.equal(schema[schema.length - 1].key, 'personalVocabulary');
  assert.equal(keys.indexOf('appKey'), -1);
  assert.equal(keys.indexOf('accessKey'), -1);
  assert.equal(keys.indexOf('resourceId'), -1);
  assert.equal(keys.indexOf('keepClipboard'), -1);
});

test('未配置 API Key 时未就绪且 start 报错', async () => {
  await fresh();
  testHost.config.remove('apiKey');
  assert.equal(plugin.speech.isConfigured(), false);
  assert.equal(await plugin.speech.start(), false);
  assert.ok(errors().length > 0, '应上报未配置 API Key 错误');
});

test('延迟档位三个选项映射正确，未知值回退 medium', async () => {
  const cases: Array<[string, string]> = [
    ['低延迟（low，响应更快）', 'low'],
    ['均衡（medium，兼顾延迟与准确率）', 'medium'],
    ['高精度（high，准确率更高）', 'high'],
  ];
  for (const pair of cases) {
    await fresh();
    const req = await startSession({ delayMode: pair[0] });
    assert.equal(req.session.audio.input.transcription.delay, pair[1], pair[0]);
  }
  await fresh();
  const req = await startSession({ delayMode: '未知档位' });
  assert.equal(req.session.audio.input.transcription.delay, 'medium');
});

test('停顿断句 6 个选项映射正确', async () => {
  const cases: Array<[string, number | null]> = [
    ['官方默认（800 毫秒）', null],
    ['500 毫秒（更快）', 500],
    ['800 毫秒', 800],
    ['1000 毫秒（更完整）', 1000],
    ['1500 毫秒（最完整）', 1500],
    ['2000 毫秒（长停顿）', 2000],
  ];
  for (const pair of cases) {
    await fresh();
    const req = await startSession({ silenceOption: pair[0] });
    const turn = req.session.audio.input.turn_detection;
    assert.equal(turn.type, 'server_vad');
    if (pair[1] === null) {
      assert.equal('silence_duration_ms' in turn, false, pair[0] + ' 不应传 silence_duration_ms');
    } else {
      assert.equal(turn.silence_duration_ms, pair[1], pair[0]);
    }
  }
  await fresh();
  const req = await startSession({ silenceOption: '未知选项' });
  assert.equal(req.session.audio.input.turn_detection.silence_duration_ms, 2000);
});

test('输出繁体四个选项映射正确', async () => {
  const cases: Array<[string, string]> = [
    ['简体', ''],
    ['繁体（大陆）', 'traditional'],
    ['繁体（台湾）', 'tw'],
    ['繁体（香港）', 'hk'],
  ];
  for (const pair of cases) {
    await fresh();
    const req = await startSession({ zhVariant: pair[0] });
    const request = req.extension.request;
    if (pair[1] === '') {
      assert.equal('output_zh_variant' in request, false, pair[0] + ' 不应传 output_zh_variant');
    } else {
      assert.equal(request.output_zh_variant, pair[1], pair[0]);
    }
  }
  await fresh();
  const req = await startSession({ zhVariant: '未知' });
  assert.equal('output_zh_variant' in req.extension.request, false);
});

test('标点、口语顺滑、数字格式与首字加速开关映射正确', async () => {
  await fresh();
  let req = await startSession({
    autoPunctuation: 'false',
    smoothSpeech: 'false',
    itnEnabled: 'false',
    firstCharAccel: 'true',
  });
  let request = req.extension.request;
  assert.equal(request.enable_punc, false);
  assert.equal(request.enable_ddc, false);
  assert.equal(request.enable_itn, false);
  assert.equal(request.enable_accelerate_text, true);
  assert.equal(request.accelerate_score, 10);

  await fresh();
  req = await startSession({ firstCharAccel: 'false' });
  request = req.extension.request;
  assert.equal(request.enable_accelerate_text, false);
  assert.equal(request.accelerate_score, 0);
});

test('个人词库作为直传热词提交，受热词增强控制', async () => {
  await fresh();
  const req = await startSession({ personalVocabulary: ' 祺元, 洛柯，Kylin\n祺元' });
  assert.deepEqual(req.session.audio.input.transcription.keywords, ['祺元', '洛柯', 'Kylin']);

  await fresh();
  const req2 = await startSession({ hotwordsEnabled: 'false', personalVocabulary: '祺元' });
  assert.equal('keywords' in req2.session.audio.input.transcription, false);

  await fresh();
  const req3 = await startSession();
  assert.equal('keywords' in req3.session.audio.input.transcription, false);
});

test('个人词库最多取前 5000 条', async () => {
  await fresh();
  const words: string[] = [];
  for (let i = 0; i < 5005; i++) words.push('词' + i);
  const req = await startSession({ personalVocabulary: words.join('\n') });
  const keywords = req.session.audio.input.transcription.keywords as string[];
  assert.equal(keywords.length, 5000);
  assert.equal(keywords[0], '词0');
  assert.equal(keywords[4999], '词4999');
});

test('session.created 前不发音频，之后按录制顺序 Base64 补发', async () => {
  await fresh();
  __ximeMock.addWs(WS_URL);
  assert.ok(await plugin.speech.start());
  await plugin.ws.onOpen();
  assert.equal(sentJson().filter((m) => m.type === 'input_audio_buffer.append').length, 0);

  const pcmA = new Uint8Array([1, 2, 3]);
  const pcmB = new Uint8Array([4, 5, 6]);
  await plugin.speech.feed(pcmA);
  await plugin.speech.feed(pcmB);
  assert.equal(
    sentJson().filter((m) => m.type === 'input_audio_buffer.append').length,
    0,
    'session.created 前不应发送音频',
  );

  await sendServer(sessionCreated());
  let appends = sentJson().filter((m) => m.type === 'input_audio_buffer.append');
  assert.equal(appends.length, 2);
  assert.equal(appends[0].audio, testHost.crypto.base64(pcmA));
  assert.equal(appends[1].audio, testHost.crypto.base64(pcmB));
  assert.ok(typeof appends[0].event_id === 'string' && appends[0].event_id.length > 0);

  const pcmC = new Uint8Array([7, 8, 9]);
  await plugin.speech.feed(pcmC);
  appends = sentJson().filter((m) => m.type === 'input_audio_buffer.append');
  assert.equal(appends.length, 3);
  assert.equal(appends[2].audio, testHost.crypto.base64(pcmC));

  await plugin.speech.stop();
  assert.ok(sentJson().some((m) => m.type === 'session.close'), 'stop 应发送 session.close');
  await plugin.speech.stop();
  assert.equal(
    sentJson().filter((m) => m.type === 'session.close').length,
    1,
    '重复 stop 不应重复发送 session.close',
  );
});

test('session.created 前 stop 会延迟到补发音频之后再发 session.close', async () => {
  await fresh();
  __ximeMock.addWs(WS_URL);
  assert.ok(await plugin.speech.start());
  await plugin.ws.onOpen();
  const pcm = new Uint8Array([1, 2, 3]);
  await plugin.speech.feed(pcm);
  await plugin.speech.stop();
  assert.equal(
    sentJson().some((m) => m.type === 'session.close'),
    false,
    'session.created 前不应先发 session.close',
  );

  await sendServer(sessionCreated());
  const json = sentJson();
  const types = json.map((m) => m.type);
  const appendIdx = types.indexOf('input_audio_buffer.append');
  const closeIdx = types.indexOf('session.close');
  assert.ok(appendIdx >= 0, '应补发缓冲音频');
  assert.ok(closeIdx > appendIdx, '应先补发音频再发送 session.close');
  assert.equal(json[appendIdx].audio, testHost.crypto.base64(pcm));
});

test('实时输入开启时上报 partial/completed，忽略无关事件', async () => {
  await fresh();
  await startSession();
  await sendServer(sessionCreated());
  await sendServer(partialEvent('你好'));
  await sendServer({ type: 'input_audio_buffer.speech_started', item_id: 'item-1', audio_start_ms: 0 });
  await sendServer({ type: 'conversation.item.done', item_id: 'item-1' });
  assert.deepEqual(partials(), ['你好']);
  assert.deepEqual(finals(), []);
  await sendServer(completedEvent('你好。'));
  assert.deepEqual(finals(), ['你好。']);
});

test('实时输入关闭时忽略 partial，session.closed 一次性上报定稿', async () => {
  await fresh();
  await startSession({ realtimeInput: 'false' });
  await sendServer(sessionCreated());
  await sendServer(partialEvent('第一句'));
  await sendServer(completedEvent('第一句。'));
  await sendServer(completedEvent('第二句。'));
  assert.deepEqual(partials(), []);
  assert.deepEqual(finals(), []);

  await plugin.speech.stop();
  assert.ok(sentJson().some((m) => m.type === 'session.close'));
  await sendServer(sessionClosed());
  assert.deepEqual(finals(), ['第一句。第二句。']);
  assert.equal(testHost.ws.getState(), 3, 'session.closed 后应断开连接');
});

test('实时输入关闭时 cancel 丢弃缓存不上报', async () => {
  await fresh();
  await startSession({ realtimeInput: 'false' });
  await sendServer(sessionCreated());
  await sendServer(completedEvent('不要上报。'));
  await plugin.speech.cancel();
  await sendServer(sessionClosed());
  assert.deepEqual(finals(), []);
});

test('error 事件非致命，session.failed 与 ws 错误上报', async () => {
  await fresh();
  await startSession();
  await sendServer(sessionCreated());
  await sendServer({
    type: 'error',
    event_id: 'evt-err',
    error: { type: 'invalid_request_error', code: 'BadParam', message: 'bad', param: 'x', event_id: null },
  });
  assert.equal(errors().length, 0, 'error 事件不应作为致命错误上报');
  await sendServer(completedEvent('继续识别。'));
  assert.deepEqual(finals(), ['继续识别。']);

  await fresh();
  await startSession();
  await sendServer(sessionCreated());
  await sendServer({
    type: 'session.failed',
    event_id: 'evt-failed',
    error: { type: 'server_error', code: 'ServerDown', message: 'boom' },
  });
  let errs = errors();
  assert.equal(errs.length, 1);
  assert.ok(errs[0].indexOf('ServerDown') >= 0);
  assert.ok(errs[0].indexOf('boom') >= 0);

  await fresh();
  await startSession();
  plugin.ws.onError('网络异常');
  errs = errors();
  assert.equal(errs.length, 1);
  assert.equal(errs[0], '网络异常');
});
