// funasr-asr 插件测试：3.1 与 4.0 模型、全部官方参数、个人词库、实时输入与 4.0 互斥/地址校验。
//
// 插件经 host.ws 发 run-task，测试用 __ximeMock 收集 sentWs / asrEvents；
// 每个用例开始先重置配置与插件状态（mock 不跨用例自动隔离）。

const plugin = (globalThis as any).plugin as Record<string, any>;
const testHost = (globalThis as any).host as any;

const WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference/';
const V4_WS_URL = 'wss://llm-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference';
const MODEL_STREAMING = 'qwen-audio-3.1-asr-flash-streaming';
const MODEL_MESSAGE = 'qwen-audio-3.1-asr-flash-message';
const MODEL_V4_STREAMING = 'qwen-audio-4-asr-streaming';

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

function parseRunTask(): any {
  const texts = sentTexts().filter((t) => t.indexOf('"action":"run-task"') >= 0);
  assert.ok(texts.length > 0, '应已发送 run-task');
  return JSON.parse(texts[texts.length - 1]);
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

async function startSession(config?: Record<string, string>, wsUrl: string = WS_URL): Promise<any> {
  if (config) {
    for (const key of Object.keys(config)) __ximeMock.setConfig(key, config[key]);
  }
  __ximeMock.addWs(wsUrl);
  assert.ok(await plugin.speech.start(), 'start 应成功');
  await plugin.ws.onOpen();
  return parseRunTask();
}

async function sendServer(event: Record<string, any>): Promise<void> {
  await plugin.ws.onMessage(JSON.stringify(event));
}

function taskStarted(): Record<string, any> {
  return { header: { event: 'task-started' } };
}

function taskFinished(): Record<string, any> {
  return { header: { event: 'task-finished' } };
}

function resultEvent(text: string, sentenceEnd: boolean, heartbeat?: boolean): Record<string, any> {
  return {
    header: { event: 'result-generated' },
    payload: {
      output: {
        sentence: { text: text, sentence_end: sentenceEnd, heartbeat: heartbeat === true },
      },
    },
  };
}

test('默认使用 3.1 流式模型并按界面默认值发送参数', async () => {
  await fresh();
  const req = await startSession();
  assert.equal(req.payload.model, MODEL_STREAMING);
  const p = req.payload.parameters;
  assert.equal(p.format, 'pcm');
  assert.equal(p.sample_rate, 16000);
  assert.equal(p.vad_model, 'near_meeting_16k');
  assert.equal(p.max_sentence_silence, 2000);
  assert.equal(p.keep_dialect, true);
  assert.equal(p.multi_threshold_mode_enabled, false);
  assert.equal(p.heartbeat, false);
  assert.equal('disfluency_removal_enabled' in p, false);
  assert.equal('intermediate_result_enabled' in p, false);
  assert.equal('special_word_filter' in p, false);
  assert.equal('vocabulary' in p, false);
  assert.equal('vocabulary_id' in p, false);
  assert.equal('speech_noise_threshold' in p, false);
  assert.equal('language_hints' in p, false);
  assert.deepEqual(req.payload.input, {});
});

test('可切换到 3.1 消息式模型并发送消息式专属参数', async () => {
  await fresh();
  const req = await startSession({ model: MODEL_MESSAGE });
  assert.equal(req.payload.model, MODEL_MESSAGE);
  const p = req.payload.parameters;
  assert.equal(p.disfluency_removal_enabled, true);
  assert.equal(p.intermediate_result_enabled, true);
  assert.equal('multi_threshold_mode_enabled' in p, false);
  assert.equal('special_word_filter' in p, false);
});

test('3.0 或未知模型值回退流式 3.1', async () => {
  await fresh();
  let req = await startSession({ model: 'qwen-audio-3.0-asr-flash-streaming' });
  assert.equal(req.payload.model, MODEL_STREAMING);
  await fresh();
  req = await startSession({ model: 'unknown-model' });
  assert.equal(req.payload.model, MODEL_STREAMING);
});

test('schema 包含全部字段、顺序正确且移除自定义模型', async () => {
  await fresh();
  const schema = plugin.settings.schema() as any[];
  const keys = schema.map((f) => f.key);
  assert.deepEqual(keys, [
    'apiKey',
    'model',
    'v4WsUrl',
    'realtimeInput',
    'smoothSpeech',
    'smoothLevel',
    'smoothPrompt',
    'speakerDiarization',
    'hotwordsEnabled',
    'silenceOption',
    'pickupMode',
    'keepDialect',
    'multiThreshold',
    'speechNoiseThreshold',
    'vocabularyId',
    'languageHints',
    'heartbeat',
    'sensitiveUseSystem',
    'sensitiveSignedWords',
    'sensitiveEmptyWords',
    'contextUserText',
    'contextAssistantText',
    'personalVocabulary',
  ]);
  const byKey = (key: string): any => schema.filter((f) => f.key === key)[0];
  assert.equal(byKey('apiKey').required, true);
  assert.deepEqual(byKey('model').options, [MODEL_STREAMING, MODEL_MESSAGE, MODEL_V4_STREAMING]);
  assert.equal(byKey('v4WsUrl').type, 'text');
  assert.equal(byKey('v4WsUrl').defaultValue, '');
  assert.deepEqual(byKey('smoothLevel').options, ['默认（不传等级）', '1', '2', '3', '4']);
  assert.equal(byKey('smoothLevel').defaultValue, '默认（不传等级）');
  assert.equal(byKey('smoothPrompt').type, 'text');
  assert.equal(byKey('speakerDiarization').type, 'switch');
  assert.equal(byKey('speakerDiarization').defaultValue, 'false');
  assert.deepEqual(byKey('silenceOption').options, [
    '官方默认（800 毫秒）',
    '500 毫秒（更快）',
    '800 毫秒',
    '1000 毫秒（更完整）',
    '1500 毫秒（最完整）',
    '2000 毫秒（长停顿）',
  ]);
  assert.deepEqual(byKey('pickupMode').options, [
    '近场（near_meeting_16k）',
    '远场（far_field_meeting_16k）',
  ]);
  assert.equal(byKey('languageHints').type, 'multi_select');
  assert.equal(byKey('realtimeInput').defaultValue, 'true');
  assert.equal(byKey('smoothSpeech').defaultValue, 'true');
  assert.equal(byKey('hotwordsEnabled').defaultValue, 'true');
  assert.equal(byKey('silenceOption').defaultValue, '2000 毫秒（长停顿）');
  assert.equal(byKey('pickupMode').defaultValue, '近场（near_meeting_16k）');
  assert.equal(byKey('keepDialect').defaultValue, 'true');
  assert.equal(byKey('personalVocabulary').section, '个人词典（即时热词）');
  assert.equal(byKey('personalVocabulary').label, '即时热词');
  assert.equal(byKey('personalVocabulary').placeholder, '输入热词，按逗号或回车添加');
  assert.equal(
    byKey('personalVocabulary').helpText,
    '即时热词：用英文逗号隔开（人名、品牌、术语），识别时优先命中',
  );
  assert.equal(schema[schema.length - 1].key, 'personalVocabulary');
  assert.equal(keys.indexOf('customModel'), -1);
  assert.equal(keys.indexOf('keepClipboard'), -1);
  assert.equal(keys.indexOf('autoPunctuation'), -1);
});

test('未配置 API Key 时未就绪且 start 报错', async () => {
  await fresh();
  testHost.config.remove('apiKey');
  assert.equal(plugin.speech.isConfigured(), false);
  assert.equal(await plugin.speech.start(), false);
  assert.ok(errors().length > 0, '应上报未配置 API Key 错误');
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
    const p = req.payload.parameters;
    if (pair[1] === null) {
      assert.equal('max_sentence_silence' in p, false, pair[0] + ' 不应传 max_sentence_silence');
    } else {
      assert.equal(p.max_sentence_silence, pair[1], pair[0]);
    }
  }
  await fresh();
  const req = await startSession({ silenceOption: '未知选项' });
  assert.equal(req.payload.parameters.max_sentence_silence, 2000);
});

test('拾音模式与保留方言映射正确', async () => {
  await fresh();
  let req = await startSession({ pickupMode: '远场（far_field_meeting_16k）' });
  assert.equal(req.payload.parameters.vad_model, 'far_field_meeting_16k');
  assert.equal(req.payload.parameters.keep_dialect, true);

  await fresh();
  req = await startSession({ pickupMode: '未知', keepDialect: 'false' });
  assert.equal(req.payload.parameters.vad_model, 'near_meeting_16k');
  assert.equal(req.payload.parameters.keep_dialect, false);
});

test('口语顺滑仅消息式模型发送', async () => {
  await fresh();
  let req = await startSession({ smoothSpeech: 'false' });
  assert.equal('disfluency_removal_enabled' in req.payload.parameters, false);

  await fresh();
  req = await startSession({ model: MODEL_MESSAGE, smoothSpeech: 'false' });
  assert.equal(req.payload.parameters.disfluency_removal_enabled, false);

  await fresh();
  req = await startSession({ model: MODEL_MESSAGE, realtimeInput: 'false' });
  assert.equal('intermediate_result_enabled' in req.payload.parameters, false);
});

test('多阈值模式仅流式模型发送', async () => {
  await fresh();
  let req = await startSession({ multiThreshold: 'true' });
  assert.equal(req.payload.parameters.multi_threshold_mode_enabled, true);

  await fresh();
  req = await startSession({ model: MODEL_MESSAGE, multiThreshold: 'true' });
  assert.equal('multi_threshold_mode_enabled' in req.payload.parameters, false);
});

test('语音/噪音判定阈值合法才发送', async () => {
  await fresh();
  let req = await startSession({ speechNoiseThreshold: ' -0.5 ' });
  assert.equal(req.payload.parameters.speech_noise_threshold, -0.5);

  await fresh();
  req = await startSession({ speechNoiseThreshold: '1' });
  assert.equal(req.payload.parameters.speech_noise_threshold, 1);

  for (const bad of ['abc', '1.5', '-2', '']) {
    await fresh();
    req = await startSession({ speechNoiseThreshold: bad });
    assert.equal('speech_noise_threshold' in req.payload.parameters, false, '非法值应忽略: ' + bad);
  }
});

test('预编译热词表 ID 与语种提示映射正确', async () => {
  await fresh();
  const req = await startSession({
    vocabularyId: ' vocab-1 ',
    languageHints: 'zh,en,zh,xx',
  });
  const p = req.payload.parameters;
  assert.equal(p.vocabulary_id, 'vocab-1');
  assert.deepEqual(p.language_hints, ['zh', 'en']);

  await fresh();
  const req2 = await startSession({ vocabularyId: '   ', languageHints: '' });
  assert.equal('vocabulary_id' in req2.payload.parameters, false);
  assert.equal('language_hints' in req2.payload.parameters, false);
});

test('个人词库作为即时热词提交，受热词增强开关控制', async () => {
  await fresh();
  const req = await startSession({ personalVocabulary: ' 祺元, 洛柯，Kylin\n\n祺元' });
  assert.deepEqual(req.payload.parameters.vocabulary, {
    '祺元': 5,
    '洛柯': 5,
    'Kylin': 5,
  });

  await fresh();
  const req2 = await startSession({ hotwordsEnabled: 'false', personalVocabulary: '祺元' });
  assert.equal('vocabulary' in req2.payload.parameters, false);
});

test('个人词库最多取前 2000 条', async () => {
  await fresh();
  const lines: string[] = [];
  for (let i = 0; i < 2005; i++) lines.push('词' + i);
  const req = await startSession({ personalVocabulary: lines.join('\n') });
  const vocab = req.payload.parameters.vocabulary;
  assert.equal(Object.keys(vocab).length, 2000);
  assert.equal(vocab['词0'], 5);
  assert.equal(vocab['词1999'], 5);
  assert.equal('词2000' in vocab, false);
});

test('敏感词过滤仅流式模型发送并限制 32 个', async () => {
  await fresh();
  const req = await startSession({
    sensitiveUseSystem: 'true',
    sensitiveSignedWords: '项目\n报告\n项目',
    sensitiveEmptyWords: ' 报告 \n空词',
  });
  const raw = req.payload.parameters.special_word_filter;
  assert.equal(typeof raw, 'string');
  assert.deepEqual(JSON.parse(raw), {
    filter_with_signed: { word_list: ['项目', '报告'] },
    filter_with_empty: { word_list: ['报告', '空词'] },
    system_reserved_filter: true,
  });

  await fresh();
  const signed: string[] = [];
  const empty: string[] = [];
  for (let i = 0; i < 20; i++) {
    signed.push('A' + i);
    empty.push('B' + i);
  }
  const req2 = await startSession({
    sensitiveSignedWords: signed.join('\n'),
    sensitiveEmptyWords: empty.join('\n'),
  });
  const rule = JSON.parse(req2.payload.parameters.special_word_filter);
  assert.equal(rule.filter_with_signed.word_list.length, 20);
  assert.equal(rule.filter_with_empty.word_list.length, 12);

  await fresh();
  const req3 = await startSession();
  assert.equal('special_word_filter' in req3.payload.parameters, false);

  await fresh();
  const req4 = await startSession({
    model: MODEL_MESSAGE,
    sensitiveUseSystem: 'true',
    sensitiveSignedWords: '项目',
  });
  assert.equal('special_word_filter' in req4.payload.parameters, false);
});

test('上下文增强按轮次组装且各最多 5 条', async () => {
  await fresh();
  let req = await startSession({
    contextUserText: '用户一\n用户二\n',
    contextAssistantText: '助手一',
  });
  assert.deepEqual(req.payload.input, {
    context: [
      { role: 'user', content: [{ type: 'input_text', text: '用户一' }] },
      { role: 'assistant', content: [{ type: 'text', text: '助手一' }] },
      { role: 'user', content: [{ type: 'input_text', text: '用户二' }] },
    ],
  });

  await fresh();
  const users: string[] = [];
  const assistants: string[] = [];
  for (let i = 0; i < 6; i++) {
    users.push('U' + i);
    assistants.push('A' + i);
  }
  req = await startSession({
    contextUserText: users.join('\n'),
    contextAssistantText: assistants.join('\n'),
  });
  const context = req.payload.input.context as any[];
  assert.equal(context.length, 10);
  assert.equal(context[0].content[0].text, 'U0');
  assert.equal(context[1].content[0].text, 'A0');
  assert.equal(context[8].content[0].text, 'U4');
  assert.equal(context[9].content[0].text, 'A4');

  await fresh();
  req = await startSession({ contextAssistantText: '只有助手没有用户' });
  assert.deepEqual(req.payload.input, {});
});

test('实时输入开启按 sentence_end 上报 partial/final，心跳句忽略', async () => {
  await fresh();
  __ximeMock.addWs(WS_URL);
  assert.ok(await plugin.speech.start());
  await plugin.ws.onOpen();
  await sendServer(taskStarted());
  await sendServer(resultEvent('你好', false));
  await sendServer(resultEvent('你好', true, true));
  assert.deepEqual(partials(), ['你好']);
  assert.deepEqual(finals(), []);
  await sendServer(resultEvent('你好。', true));
  assert.deepEqual(finals(), ['你好。']);

  await plugin.speech.stop();
  assert.ok(
    sentTexts().some((t) => t.indexOf('"action":"finish-task"') >= 0),
    'stop 应发送 finish-task',
  );
});

test('实时输入关闭抑制 partial，task-finished 一次性上报定稿', async () => {
  await fresh();
  await startSession({ realtimeInput: 'false' });
  await sendServer(taskStarted());
  await sendServer(resultEvent('第一句', false));
  await sendServer(resultEvent('第一句。', true));
  await sendServer(resultEvent('第二句。', true));
  assert.deepEqual(partials(), []);
  assert.deepEqual(finals(), []);

  await plugin.speech.stop();
  assert.ok(
    sentTexts().some((t) => t.indexOf('"action":"finish-task"') >= 0),
    'stop 应发送 finish-task',
  );
  await sendServer(taskFinished());
  assert.deepEqual(finals(), ['第一句。第二句。']);
});

test('实时输入关闭时 cancel 丢弃缓存不上报', async () => {
  await fresh();
  await startSession({ realtimeInput: 'false' });
  await sendServer(taskStarted());
  await sendServer(resultEvent('不要上报。', true));
  await plugin.speech.cancel();
  await sendServer(taskFinished());
  assert.deepEqual(finals(), []);
});

test('未就绪时 stop 延迟到 task-started 补发音频后再发 finish-task', async () => {
  await fresh();
  __ximeMock.addWs(WS_URL);
  assert.ok(await plugin.speech.start());
  await plugin.ws.onOpen();
  await plugin.speech.feed(new Uint8Array([1, 2, 3]));
  await plugin.speech.stop();
  assert.equal(
    sentTexts().some((t) => t.indexOf('"action":"finish-task"') >= 0),
    false,
    '任务未就绪前不应先发 finish-task',
  );
  await sendServer(taskStarted());
  const sent = __ximeMock.sentWs as Array<any>;
  const binIdx = sent.map((m) => m.type).indexOf('binary');
  const finishIdx = sent.map((m) =>
    m.type === 'text' && String(m.text).indexOf('"action":"finish-task"') >= 0 ? 1 : 0
  ).indexOf(1);
  assert.ok(binIdx >= 0, '应补发缓冲音频');
  assert.ok(finishIdx > binIdx, '应先发音频再发 finish-task');
});

test('task-failed 与 ws 错误正确上报', async () => {
  await fresh();
  await startSession();
  await sendServer({
    header: {
      event: 'task-failed',
      error_code: 'InvalidParameter',
      error_message: 'bad model',
    },
  });
  let errs = errors();
  assert.ok(errs.length === 1, '应上报 1 条错误');
  assert.ok(errs[0].indexOf('InvalidParameter') >= 0);
  assert.ok(errs[0].indexOf('bad model') >= 0);
  plugin.ws.onError('网络异常');
  errs = errors();
  assert.ok(errs.length === 2 && errs[1] === '网络异常');
});

test('4.0 默认参数：使用专属地址、显式开启中间结果与口语顺滑，不传等级/提示词/说话人分离', async () => {
  await fresh();
  const req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: '  WSS://llm-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference  ',
  }, V4_WS_URL);
  assert.equal(req.payload.model, MODEL_V4_STREAMING);
  const p = req.payload.parameters;
  assert.equal(p.format, 'pcm');
  assert.equal(p.sample_rate, 16000);
  assert.equal(p.vad_model, 'near_meeting_16k');
  assert.equal(p.max_sentence_silence, 2000);
  assert.equal(p.keep_dialect, true);
  assert.equal(p.multi_threshold_mode_enabled, false);
  assert.equal(p.heartbeat, false);
  assert.equal(p.intermediate_result_enabled, true);
  assert.equal(p.disfluency_removal_enabled, true);
  assert.equal('smooth_level' in p, false);
  assert.equal('smooth_prompt' in p, false);
  assert.equal('speaker_diarization_enabled' in p, false);
});

test('4.0 地址校验：留空、ss:// 漏写 w、ws://、无域名或含空格均阻止启动', async () => {
  const cases: Array<[string, string]> = [
    ['', '填写 4.0 模型 WebSocket 地址'],
    ['ss://llm-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference', '少打了字母 w'],
    ['ws://llm-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference', '不要用 ws://'],
    ['https://llm-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference', '格式不正确'],
    ['wss://', '缺少域名'],
    ['wss://:443/api-ws/v1/inference', '缺少域名'],
    ['wss://llm-demo.cn-beijing.maas.aliyuncs.com/api ws', '格式不正确'],
  ];
  for (const pair of cases) {
    await fresh();
    __ximeMock.setConfig('model', MODEL_V4_STREAMING);
    if (pair[0] !== '') __ximeMock.setConfig('v4WsUrl', pair[0]);
    assert.equal(plugin.speech.isConfigured(), false, '非法地址应未就绪: ' + pair[0]);
    assert.equal(await plugin.speech.start(), false, '非法地址应拒绝 start: ' + pair[0]);
    const errs = errors();
    assert.ok(errs.length === 1 && errs[0].indexOf(pair[1]) >= 0, '错误信息应提示: ' + pair[1] + '，实际: ' + errs.join('|'));
  }

  // 3.1 模型不受 4.0 地址错误影响
  await fresh();
  __ximeMock.setConfig('v4WsUrl', 'ss://bad');
  assert.equal(plugin.speech.isConfigured(), true);
  const req31 = await startSession();
  assert.equal(req31.payload.model, MODEL_STREAMING);
});

test('4.0 润色等级为 JSON 整数且与润色提示词互斥', async () => {
  // 仅选等级
  await fresh();
  let req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    smoothLevel: '3',
    smoothPrompt: '   ',
  }, V4_WS_URL);
  assert.equal(req.payload.parameters.disfluency_removal_enabled, true);
  assert.equal(req.payload.parameters.smooth_level, 3);
  assert.equal(typeof req.payload.parameters.smooth_level, 'number');
  assert.equal('smooth_prompt' in req.payload.parameters, false);

  // 同时填等级与提示词：优先提示词，不发等级
  await fresh();
  req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    smoothLevel: '4',
    smoothPrompt: ' 去除重复表达，保留原话中的时间和数字 ',
  }, V4_WS_URL);
  assert.equal(req.payload.parameters.disfluency_removal_enabled, true);
  assert.equal(req.payload.parameters.smooth_prompt, '去除重复表达，保留原话中的时间和数字');
  assert.equal('smooth_level' in req.payload.parameters, false);

  // 关闭口语顺滑：等级和提示词都不发送
  await fresh();
  req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    smoothSpeech: 'false',
    smoothLevel: '2',
    smoothPrompt: '测试提示词',
  }, V4_WS_URL);
  assert.equal(req.payload.parameters.disfluency_removal_enabled, false);
  assert.equal('smooth_level' in req.payload.parameters, false);
  assert.equal('smooth_prompt' in req.payload.parameters, false);

  // 关闭实时输入：不传 intermediate_result_enabled
  await fresh();
  req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    realtimeInput: 'false',
  }, V4_WS_URL);
  assert.equal('intermediate_result_enabled' in req.payload.parameters, false);
});

test('4.0 说话人分离与口语顺滑互斥，并按 speaker_id 标注定稿', async () => {
  // 实时输入开启
  await fresh();
  let req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    speakerDiarization: 'true',
    smoothSpeech: 'true',
    smoothLevel: '4',
    smoothPrompt: '忽略我',
  }, V4_WS_URL);
  let p = req.payload.parameters;
  assert.equal(p.speaker_diarization_enabled, true);
  assert.equal('disfluency_removal_enabled' in p, false);
  assert.equal('smooth_level' in p, false);
  assert.equal('smooth_prompt' in p, false);

  await sendServer(taskStarted());
  await sendServer({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { text: '你好', sentence_end: false, speaker_id: '0' } } },
  });
  await sendServer({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { text: '你好。', sentence_end: true, speaker_id: '0' } } },
  });
  await sendServer({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { text: '无编号。', sentence_end: true } } },
  });
  assert.deepEqual(partials(), ['你好']);
  assert.deepEqual(finals(), ['[0] 你好。', '无编号。']);

  // 实时输入关闭：多说话人定稿按换行拼接
  await fresh();
  req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    speakerDiarization: 'true',
    realtimeInput: 'false',
  }, V4_WS_URL);
  await sendServer(taskStarted());
  await sendServer({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { text: '早安。', sentence_end: true, speaker_id: 'SPK0' } } },
  });
  await sendServer({
    header: { event: 'result-generated' },
    payload: { output: { sentence: { text: '早上好。', sentence_end: true, speaker_id: 'SPK1' } } },
  });
  await sendServer(taskFinished());
  assert.deepEqual(finals(), ['[SPK0] 早安。\n[SPK1] 早上好。']);
});

test('3.1 模型不会误发 4.0 专属参数', async () => {
  for (const model of [MODEL_STREAMING, MODEL_MESSAGE]) {
    await fresh();
    const req = await startSession({
      model,
      smoothLevel: '3',
      smoothPrompt: '不要发',
      speakerDiarization: 'true',
    });
    const p = req.payload.parameters;
    assert.equal('smooth_level' in p, false, model + ' 不应传 smooth_level');
    assert.equal('smooth_prompt' in p, false, model + ' 不应传 smooth_prompt');
    assert.equal('speaker_diarization_enabled' in p, false, model + ' 不应传 speaker_diarization_enabled');
    if (model === MODEL_STREAMING) {
      assert.equal('intermediate_result_enabled' in p, false);
      assert.equal('disfluency_removal_enabled' in p, false);
    }
  }
});

test('4.0 支持敏感词过滤与多阈值模式', async () => {
  await fresh();
  const req = await startSession({
    model: MODEL_V4_STREAMING,
    v4WsUrl: V4_WS_URL,
    multiThreshold: 'true',
    sensitiveSignedWords: '秘密',
  }, V4_WS_URL);
  const p = req.payload.parameters;
  assert.equal(p.multi_threshold_mode_enabled, true);
  assert.deepEqual(JSON.parse(p.special_word_filter), {
    filter_with_signed: { word_list: ['秘密'] },
    filter_with_empty: { word_list: [] },
    system_reserved_filter: false,
  });
});

test('task-failed 或未 stub 域名连接失败后清理会话状态', async () => {
  await fresh();
  __ximeMock.setConfig('model', MODEL_V4_STREAMING);
  __ximeMock.setConfig('v4WsUrl', 'wss://not-stubbed.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');
  assert.equal(await plugin.speech.start(), false);
  assert.equal(errors().length, 1);
  // 若未清理 taskId，stop 会尝试发 finish-task 并再次报错
  await plugin.speech.stop();
  assert.equal(errors().length, 1);

  await fresh();
  await startSession();
  await sendServer({
    header: { event: 'task-failed', error_code: 'ERR', error_message: 'boom' },
  });
  assert.equal(errors().length, 1);
  await sendServer(resultEvent('晚到的结果', true));
  assert.deepEqual(finals(), []);
});

test('忽略非当前 task_id 的迟到事件，且会话结束后不再缓冲音频', async () => {
  await fresh();
  await startSession();
  await sendServer({
    header: { event: 'result-generated', task_id: 'old-task-id' },
    payload: { output: { sentence: { text: '旧会话内容', sentence_end: true } } },
  });
  assert.deepEqual(finals(), []);

  await plugin.speech.cancel();
  const sentBefore = (__ximeMock.sentWs as Array<any>).filter((m) => m.type === 'binary').length;
  await plugin.speech.feed(new Uint8Array([9, 8, 7]));
  await startSession();
  await sendServer(taskStarted());
  const sentAfter = (__ximeMock.sentWs as Array<any>).filter((m) => m.type === 'binary').length;
  assert.equal(sentAfter, sentBefore, '取消后的音频帧不应混入下一次会话');
});
