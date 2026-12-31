# 千问语音插件（funasr-asr）开发报告（已按确认意见修订）

> 适用宿主：Xime 3.7（`versionName = 3.7.0`，`versionCode = 20261218`）
> 插件目录：`plugins/funasr-asr/`
> 当前官方插件版本：`3.1.1`，当前官方 ID：`com.kingzcheung.xime.plugin.funasr_asr`
> 自制插件版本：`1.1.0`，新 ID：`com.haiseaman.xime.plugin.funasr_asr_custom`
> 实施状态：已完成 v1.0.1（千问 3.1）与 v1.1.0（新增千问 4.0 流式模型、专属地址校验、润色等级/提示词、实时说话人分离、互斥防护及状态机 Bug 修复），`tsc` / `xipm build` / `xipm check` / `xipm test`（28 个用例）/ `xipm pack` 均已通过。

## 一、已确认的决策摘要

1. **使用独立新 ID**：`com.haiseaman.xime.plugin.funasr_asr_custom`，与原版插件并存，官方插件更新不会影响自制插件。显示名称计划改为「阿里百炼 FunAsr（增强版）」便于区分。
2. **模型只保留千问 3.1**：`qwen-audio-3.1-asr-flash-streaming` 与 `qwen-audio-3.1-asr-flash-message`；移除 3.0 预设与自定义模型入口。
3. **剪贴板功能删除**：不显示“结果总留一份到剪贴板”（Xime 3.7 插件 API 无写剪贴板能力）。
4. **自动添加标点不做界面项**：千问默认固定加标点，官方没有关闭参数，按默认开启处理，只保留模型自带行为。
5. **两个 3.1 模型的所有官方可调参数都做进插件**；某参数只对其中一个模型生效时，插件按当前模型决定发不发，切换模型后无需重启即可按新模型生效（“置灰”受宿主限制，见第七节）。
6. **停顿断句下拉选项按第三张截图全部加入**，千问与豆包两个插件都加。
7. **个人词库放在设置页最底部**，作为即时热词提交给千问，受“热词增强”开关控制。

## 二、目标与约束

1. 只修改 `plugins/funasr-asr/`，不修改 Xime 主程序、Kotlin/Java/C++/Gradle 和 APK。
2. 不重构原有通信架构：保留现有 WebSocket 连接、音频预缓冲、停止顺序、错误上报和结果解析逻辑；本插件仍然只扩展 `run-task` 的 `parameters` / `input`，**不需要更换 WebSocket 协议**。
3. 所有参数以阿里云官方文档为准，不猜测参数名和取值。
4. UI 只用 Xime 3.7 宿主已支持的声明式控件：`text / textarea / secret / select / multi_select / switch / number`（不修改宿主 UI）。
5. API Key 等配置全部走 `host.config` 保存，不写死源码。
6. 不做图形界面自动化测试；只做 `xipm test` 逻辑单测 + TypeScript 类型检查 + 真机人工语音测试。

## 三、当前插件基线（未改动前）

| 文件 | 说明 |
|---|---|
| `plugins/funasr-asr/main.ts` | 连接、run-task / finish-task、结果解析、音频预缓冲、设置 schema |
| `plugins/funasr-asr/manifest.json` | 当前 `id = com.kingzcheung.xime.plugin.funasr_asr`、`version = 3.1.1`、`type = speech`、`activation = single`、网络白名单 `dashscope.aliyuncs.com`、`minHostVersion = 3.0.0` |
| `plugins/funasr-asr/main.test.ts` | 现有 5 个测试（模型选择与 schema） |
| `plugins/funasr-asr/tsconfig.json` | 单插件类型检查配置 |

现有行为：
- 地址：`wss://dashscope.aliyuncs.com/api-ws/v1/inference/`（官方文档说明旧域名仍然可用）
- 请求头：`Authorization: Bearer <API Key>`
- `run-task` 当前只传 `parameters.format = "pcm"`、`parameters.sample_rate = 16000`
- `task-started` 前缓存最多 300 帧音频，就绪后按顺序补发；`stop()` 支持 `stopPending`
- `result-generated` 中按 `payload.output.sentence.sentence_end` 决定 `emitFinal` / `emitPartial`，心跳句忽略
- `task-finished` 关闭连接；`task-failed` 上报 `error_code/error_message`；`cancel()` 清空状态

## 四、按截图需要保留的界面项

截图（千问）里除已确认删除的两项外，其余项目与本次映射：

| 顺序 | 界面项 | 图片状态/文案 | 配置 key（拟定） | 官方参数/实现 | 适用模型 |
|---|---|---|---|---|---|
| 1 | 实时输入 | 开；边说边打字，识别被修正时自动回退重打；关闭则只在松手后一次性输入 | `realtimeInput` | 插件侧行为；Message 模型联动 `intermediate_result_enabled` | 两个模型均生效 |
| 2 | 口语顺滑 | 开；仅最终结果生效：过滤「嗯、啊」等语气词与重复表述 | `smoothSpeech` | `disfluency_removal_enabled` | 仅 Message（`qwen-audio-3.1-asr-flash-message`） |
| 3 | 热词增强 | 开；把个人词库作为即时热词传给服务商；关闭后词库不生效 | `hotwordsEnabled` | `vocabulary` | 两个模型均支持 |
| 4 | 分组标题 | 以下为当前服务商专属设置，只影响当前选中的服务商： | 无 | `section` | — |
| 5 | 停顿断句 | 下拉：2000 毫秒（长停顿） | `silenceOption` | `max_sentence_silence` | 两个模型均支持 |
| 6 | 拾音模式 | 下拉：近场（near_meeting_16k） | `pickupMode` | `vad_model` | 两个模型均支持（见 4.2） |
| 7 | 保留方言说法 | 开；方言按原话输出；关闭则转成普通话（仅千问 3.1 支持） | `keepDialect` | `keep_dialect` | 两个 3.1 模型均支持（Message 仅最终结果生效） |

已按要求从截图中删除、不再实现的项：
- ~~结果总留一份到剪贴板~~
- ~~自动添加标点~~（千问流式模型默认固定加标点，官方无关闭参数，保持默认开启即可）

### 4.1 实时输入

- 开：保持现有行为，持续把 `emitPartial` / `emitFinal` 上报给宿主，由宿主负责 composing 显示与修正回退。
- 关：不调用 `emitPartial`；把 `sentence_end === true` 的定稿文本按顺序缓存在插件内；收到 `stop()` 后发送 `finish-task`，等 `task-finished` 到达时把所有缓存文本拼成一段，只调用一次 `emitFinal`，实现“松手后一次性输入”。`cancel()` 丢弃缓存。
- Message 模型联动：官方 `intermediate_result_enabled`（boolean，默认 false，仅 Message 系列适用）控制是否返回流式中间结果，只有 `qwen-audio-3.1-asr-flash-message` 支持；因此：
  - Message + 实时输入开：`run-task.parameters` 追加 `intermediate_result_enabled: true`；
  - Message + 实时输入关：不传（或 false），且插件也忽略/不上报 partial；
  - Streaming：官方默认持续返回中间结果，不受 `intermediate_result_enabled` 影响；实时输入关时插件丢弃 partial，只缓存最终句。
- 风险提示：关闭实时输入后，宿主松手时因尚无部分文本会立即结束并启动 3.5 秒后端延迟释放窗口（`BACKEND_RELEASE_DELAY_MS = 3500`）；插件需在窗口内等 `task-finished` 并上报最终文本，真机重点验证尾句不丢。

### 4.2 停顿断句（第三张图下拉选项，千问、豆包一致）

- 官方参数：`parameters.max_sentence_silence`，整数毫秒，默认 800，取值范围 `[200, 6000]`。
- 下拉选项（按截图顺序，全部加入）：

| 下拉显示文案 | 实际发送值 | 说明 |
|---|---|---|
| 官方默认（800 毫秒） | 不传 `max_sentence_silence` | 走官方默认 800ms |
| 500 毫秒（更快） | `500` | |
| 800 毫秒 | `800` | 显式固定 800ms |
| 1000 毫秒（更完整） | `1000` | |
| 1500 毫秒（最完整） | `1500` | |
| 2000 毫秒（长停顿） | `2000` | 截图当前选中值，暂作默认 |

说明：截图里同时有“官方默认（800 毫秒）”和“800 毫秒”，前者不传参数，后者显式传 800，行为等价但参数策略不同，因此两项都保留。

### 4.3 拾音模式

- 官方参数：`parameters.vad_model`。
- 可选值：
  - `near_meeting_16k`：近场（手机手持/耳麦，贴合手机输入法场景）；
  - `far_field_meeting_16k`：远场（音箱/会议室/车载免提），官方默认值。
- 下拉文案：`近场（near_meeting_16k）`、`远场（far_field_meeting_16k）`；默认按图片选近场。
- 模型适用：Streaming 文档标注仅 `qwen-audio-3.1-asr-flash-streaming`；Message 客户端事件文档也列出 `vad_model`。当前仅支持这两个 3.1 模型，均发送该参数。

### 4.4 保留方言说法

- 官方参数：`parameters.keep_dialect`，布尔，默认 `false`。
- Streaming 3.1 适用；Message 3.1 也支持，但仅在最终结果（`sentence_end = true`）生效，中间结果不支持。
- 默认按图片设为开；界面文案：“方言按原话输出；关闭则转成普通话（仅千问 3.1 支持）”。

### 4.5 口语顺滑

- 官方参数：`parameters.disfluency_removal_enabled`，布尔，默认 `false`。
- 官方文档与 C# SDK 说明：**仅适用于 Qwen-Audio-ASR-Message 系列**；Streaming 系列没有该参数。
- 默认按图片设为开；插件仅在当前模型为 `qwen-audio-3.1-asr-flash-message` 时发送，当前为 streaming 时不发送该参数（不会导致接口报错）。

### 4.6 热词增强与个人词库

- 官方参数：`parameters.vocabulary`（即时热词），对象，键为热词文本，值为整数权重。
- 官方规则：
  - 权重普通 1～5，官方建议从 4 起调；超级热词 50（最多 50 个）；
  - Qwen-Audio-ASR-Message / Streaming 热词上限 2000 条；
  - 与预编译热词 `vocabulary_id` 同时配置时合并计算，超过 2000 条随机取 2000 条；
  - QwenCloud 文档说明即时/预编译热词仅在默认业务空间（北京/新加坡）可用；本插件继续使用旧 `dashscope.aliyuncs.com` 默认域名，属于默认业务空间。
- 实现策略：热词增强开关默认开；开且个人词库非空时，按行解析、去空行、去重、保持顺序，构造 `{ "词": 5 }`（普通热词最高权重 5，体现优先调用个人词库）；最多取前 2000 条；暂不使用权重 50 的超级热词；关闭开关不发送 `vocabulary`。
- 插件读不到 Xime 自带的 Rime 用户词库（`PersonalDictManager` 未暴露给插件 API），因此个人词库是插件自己的 `host.config` 配置。

## 五、两个 3.1 模型的全部官方参数与界面规划

### 5.1 支持矩阵（依据官方客户端事件文档与 C# SDK）

| 官方参数 | 位置 | qwen-audio-3.1-asr-flash-streaming | qwen-audio-3.1-asr-flash-message | 说明 |
|---|---|---|---|---|
| `format` | `parameters.format` | 支持 | 支持 | 固定 `pcm`，不开放 UI |
| `sample_rate` | `parameters.sample_rate` | 支持（任意采样率） | 仅支持 `16000` | 固定 `16000`（宿主就是 16k），不开放 UI |
| `keep_dialect` | `parameters.keep_dialect` | 支持 | 支持（仅最终结果） | 默认 false；界面开关 |
| `vad_model` | `parameters.vad_model` | 支持（文档标注仅 3.1 流式） | 支持（文档列出） | near/far，默认 far；界面下拉 |
| `max_sentence_silence` | `parameters.max_sentence_silence` | 支持 | 支持 | 200–6000ms 默认 800；界面下拉 |
| `multi_threshold_mode_enabled` | `parameters.multi_threshold_mode_enabled` | 支持 | **不支持（文档无此参数）** | 默认 false；仅流式发送 |
| `speech_noise_threshold` | `parameters.speech_noise_threshold` | 支持 | 支持 | -1.0～1.0，高级参数，步长建议 0.1 |
| `vocabulary_id` | `parameters.vocabulary_id` | 支持 | 支持 | 预编译热词表 ID，文本输入 |
| `vocabulary` | `parameters.vocabulary` | 支持 | 支持 | 个人词库即时热词 |
| `language_hints` | `parameters.language_hints` | 支持 | 支持 | 语种数组，不设自动识别 |
| `heartbeat` | `parameters.heartbeat` | 支持 | 支持 | 静音保活，默认 false |
| `special_word_filter` | `parameters.special_word_filter` | 支持 | **不支持（文档无此参数）** | 字符串形式 JSON；仅流式发送 |
| `disfluency_removal_enabled` | `parameters.disfluency_removal_enabled` | **不支持（文档无此参数）** | 支持 | 默认 false；仅 Message 发送 |
| `intermediate_result_enabled` | `parameters.intermediate_result_enabled` | **不支持（流式默认返回中间结果）** | 支持 | 默认 false；由“实时输入”开关联动 |
| `input.context` | `payload.input.context` | 支持（可用 continue-task 更新） | 支持（run-task 时传入） | 对话/领域上下文 |
| `continue-task` | 事件 | 支持（仅 3.1 流式） | 不支持 | 用于运行中更新上下文；本插件使用启动时静态上下文，不单独做 UI |

### 5.2 新增的“更多官方参数”设置项

放在“服务商专属设置”之后、新增一个分组「更多官方参数」：

| 界面项 | 配置 key | 控件类型 | 对应官方参数 | 默认值 | 备注 |
|---|---|---|---|---|---|
| 多阈值模式 | `multiThreshold` | switch | `multi_threshold_mode_enabled` | 关（官方默认 false） | 仅 `qwen-audio-3.1-asr-flash-streaming` 生效；Message 下插件不发送 |
| 语音/噪音判定阈值 | `speechNoiseThreshold` | text | `speech_noise_threshold` | 空（不设置） | 留空不传；输入 -1.0～1.0 小数，插件解析校验；手机数字键盘不便输入负数，故用普通文本 |
| 预编译热词表 ID | `vocabularyId` | text | `vocabulary_id` | 空 | 需先在百炼控制台创建热词表；与个人词库热词可同时使用（官方自动合并） |
| 语种提示 | `languageHints` | multi_select | `language_hints` | 空（自动识别） | 选项为官方支持语言代码：`zh,en,ja,ko,vi,th,id,ms,tl,hi,ar,fr,de,es,pt,ru,it,nl,sv,da,fi,no,el,pl,cs,hu,ro,bg,hr,sk`；插件按逗号拆成数组发送 |
| 心跳保活 | `heartbeat` | switch | `heartbeat` | 关 | 持续静音时保持连接；官方默认 false |
| 系统预置敏感词 | `sensitiveUseSystem` | switch | `special_word_filter.system_reserved_filter` | 关 | 仅有流式模型支持；Markdown/JSON 结构见下 |
| 替换为星号的敏感词 | `sensitiveSignedWords` | textarea | `special_word_filter.filter_with_signed.word_list` | 空 | 每行一个词；仅流式发送 |
| 替换为空的敏感词 | `sensitiveEmptyWords` | textarea | `special_word_filter.filter_with_empty.word_list` | 空 | 每行一个词；仅流式发送 |
| 用户上下文 | `contextUserText` | textarea | `payload.input.context`（`role=user`，`content[].type=input_text`） | 空 | 每行一条；最多取前 5 行；每轮总长官方限制 400 字符 |
| 助手上下文 | `contextAssistantText` | textarea | `payload.input.context`（`role=assistant`，`content[].type=text`） | 空 | 每行一条；最多取前 5 行 |

敏感词过滤拼装说明：
- 官方字段 `special_word_filter` 是一个 **JSON 字符串**，内部结构：
  `{"filter_with_signed":{"word_list":["项目"]},"filter_with_empty":{"word_list":["报告"]},"system_reserved_filter":false}`
- 插件从上面三个设置项读取：两个 textarea 按行拆分去重；三者都为空/关时不传；否则用 `JSON.stringify` 生成该字符串放入 `parameters.special_word_filter`。
- 官方限制最多可设置 32 个敏感词；插件侧可将两个列表按顺序截到 32 个以内，避免超限。
- 仅 `qwen-audio-3.1-asr-flash-streaming` 发送；Message 模型不发送。

上下文增强拼装说明：
- 官方 `input.context` 数组格式：`{"role":"user","content":[{"type":"input_text","text":"..."}]}`、`{"role":"assistant","content":[{"type":"text","text":"..."}]}`。
- 插件把“用户上下文”每行作为一条 user 消息、“助手上下文”每行作为一条 assistant 消息，按轮次交替排列（user 在前，assistant 在后），各最多 5 条；两者都为空时 `input: {}`。
- 官方说明：消息顺序按轮次，每轮 user 必须在 assistant 前；每轮两段文本合计不超过 400 字符，超出由服务端从末尾截断。
- 两个 3.1 模型均支持；流式模型运行中更新上下文用的 `continue-task` 事件本次不需要，启动时通过 `run-task.payload.input.context` 设置即可。

## 六、个人词库（最底部，1.0.1 按图片提示词调整）

- Xime 3.7 宿主设置页没有免费的 Tag Input / Chip 控件，插件也无法自绘设置控件；按确认采用插件内折中方案：保留多行输入框，视觉上不能显示可删除 Chip，但提示词和分词行为按图片实现。
- 位置：schema 最后一个分组 `section: "个人词典（即时热词）"`（宿主按字段顺序渲染分组，因此位于最底部）。
- 控件：`type: "textarea"`，`key: "personalVocabulary"`，`label: "即时热词"`，`placeholder: "输入热词，按逗号或回车添加"`，`helpText: "即时热词：用英文逗号隔开（人名、品牌、术语），识别时优先命中"`。
- 解析：按英文逗号 `,`、中文逗号 `，` 和换行（回车）分词；忽略空词和首尾空格；重复词去重（保留首次出现顺序）；最多取前 2000 条。
- 生效条件：仅“热词增强”开启且词库非空时生成 `parameters.vocabulary`；关闭开关不发送。

## 七、关于“某模型无法使用就变灰”的宿主限制与替代方案

已核查 Xime 3.7 宿主设置实现：

- 插件设置节点类型 `UiNode` 只有 `type/key/label/value/defaultValue/options/placeholder/helpText/unit/style/section/required`，**没有 `disabled`/`enabled` 字段**；
- 宿主 `PluginConfigFormScreen` 的 `switch` 始终可点击，也不支持依据另一下拉框的值动态刷新控件状态/外观；
- 插件只能提供 schema 数据，无法控制 Compose 控件是否置灰。

因此“纯插件 + 不改宿主”无法做到真正的灰色禁用态。替代方案：
1. 所有适用参数都显示在设置页，字段 `helpText` 明确标注适用模型（如“仅消息式模型生效”“仅流式模型生效”）；
2. 插件在 `run-task` 拼装时严格按当前模型过滤：不支持的模型**不发送对应参数**，切换模型立即按新模型生效，不会出现把不支持参数发给服务端导致报错；
3. 如果你必须看到灰色禁用效果，只能修改 Xime 宿主设置控件（违反当前“不改主程序”约束），或等官方宿主后续支持 disabled 控件；
4. 可选优化：用户在设置页切换模型后，下次重新进入插件设置页时由 `settings.schema()` 按当前模型动态隐藏/保留字段（但：宿主切换模型不会实时刷新当前页面，需要退出重进，体验不如方案 1 稳定；本次默认采用方案 1）。

## 八、请求协议与示例（千问不改协议）

- 地址、鉴权、事件流程均保持不变，只扩展 `payload.parameters` 与 `payload.input`。
- Streaming 请求示例（流式模型）：

```json
{
  "header": {
    "action": "run-task",
    "task_id": "uuid",
    "streaming": "duplex"
  },
  "payload": {
    "task_group": "audio",
    "task": "asr",
    "function": "recognition",
    "model": "qwen-audio-3.1-asr-flash-streaming",
    "parameters": {
      "format": "pcm",
      "sample_rate": 16000,
      "vad_model": "near_meeting_16k",
      "max_sentence_silence": 2000,
      "keep_dialect": true,
      "multi_threshold_mode_enabled": false,
      "speech_noise_threshold": -0.5,
      "vocabulary_id": "vocab-xxx",
      "vocabulary": {
        "祺元": 5,
        "洛柯": 5
      },
      "language_hints": ["zh", "en"],
      "heartbeat": false,
      "special_word_filter": "{\"filter_with_signed\":{\"word_list\":[\"项目\"]},\"filter_with_empty\":{\"word_list\":[\"报告\"]},\"system_reserved_filter\":false}"
    },
    "input": {
      "context": [
        {
          "role": "user",
          "content": [{"type": "input_text", "text": "我在祺元项目工作，负责璇枢系统。"}]
        }
      ]
    }
  }
}
```

- Message 请求示例（消息式模型）：

```json
{
  "header": {
    "action": "run-task",
    "task_id": "uuid",
    "streaming": "duplex"
  },
  "payload": {
    "task_group": "audio",
    "task": "asr",
    "function": "recognition",
    "model": "qwen-audio-3.1-asr-flash-message",
    "parameters": {
      "format": "pcm",
      "sample_rate": 16000,
      "vad_model": "near_meeting_16k",
      "max_sentence_silence": 2000,
      "keep_dialect": true,
      "disfluency_removal_enabled": true,
      "intermediate_result_enabled": true,
      "speech_noise_threshold": -0.5,
      "vocabulary": {
        "祺元": 5
      },
      "language_hints": ["zh"],
      "heartbeat": false
    },
    "input": {}
  }
}
```

说明：
- “官方默认（800 毫秒）”不传 `max_sentence_silence`；空值/非法参数不发送。
- `multi_threshold_mode_enabled`、`special_word_filter` 仅流式模型发送。
- `disfluency_removal_enabled`、`intermediate_result_enabled` 仅 Message 模型发送；`intermediate_result_enabled` 跟“实时输入”开关走。
- `vocabulary` 仅在热词增强开启且个人词库非空时发送；`vocabulary_id` 非空即发送。
- `input.context` 无内容时为 `{}`。

## 九、状态机与实时输入处理

- `start()` / 连接 / `task-started` 前 prebuffer / `stopPending` / `task-finished` / `task-failed` / `cancel()` 保持不变。
- 新增状态：`pendingFinalTexts: string[]`（实时输入关时缓存定稿句文本）。
- `realtimeInput` 开：
  - Streaming：沿用现有 `sentence_end` 判断发 `emitPartial` / `emitFinal`；
  - Message：`intermediate_result_enabled: true` 时，收到 `sentence_end=false` 文本发 `emitPartial`，`true` 发 `emitFinal`。
- `realtimeInput` 关：
  - 不调用 `emitPartial`；
  - 收到 `sentence_end=true` 的文本只追加到 `pendingFinalTexts`；
  - `task-finished` 到达时把所有文本拼接后调用一次 `emitFinal(拼接文本)`，再关闭连接、清状态；
  - `cancel()`/`onWsClose()` 清空缓存。
- 异常仍走 `emitError`，并清空缓存。

## 十、代码改造清单

### 1. `plugins/funasr-asr/main.ts`

- 配置 key 常量：
  - `apiKey`（保留）、`model`（保留，选项改为两个 3.1 模型；移除 `customModel` 相关逻辑与字段）
  - 新增：`realtimeInput`、`smoothSpeech`、`hotwordsEnabled`、`silenceOption`、`pickupMode`、`keepDialect`、`multiThreshold`、`speechNoiseThreshold`、`vocabularyId`、`languageHints`、`heartbeat`、`sensitiveUseSystem`、`sensitiveSignedWords`、`sensitiveEmptyWords`、`contextUserText`、`contextAssistantText`、`personalVocabulary`
- 模型逻辑：
  - `MODEL_PRESETS = ['qwen-audio-3.1-asr-flash-streaming', 'qwen-audio-3.1-asr-flash-message']`，默认 streaming；
  - `isMessageModel(model)`、`currentModel()`（仅这两个，未知值回退默认 streaming）。
- 配置读取辅助：
  - `boolConfig(key, default)`：处理 `"true"/"false"` 与缺省值；
  - `parseSilenceOption()`：6 个下拉文案 -> 不传或数字；
  - `parsePickupMode()`：文案 -> `near_meeting_16k` / `far_field_meeting_16k`；
  - `parsePersonalVocabulary()`：按行拆分/去空/去重/最多 2000；返回 `{词: 5}` 对象；
  - `parseLanguageHints()`：逗号拆分数组；校验非空；
  - `parseSpeechNoiseThreshold()`：解析浮点并限制 [-1.0, 1.0]，非法/空返回 null；
  - `buildSpecialWordFilter()`：仅流式模型、按开关/两个列表构造 JSON 字符串（最多 32 词）；
  - `buildContext()`：按行配对 user/assistant，最多各 5 条，构造 `input.context`。
- `getSettingsSchema()`：按第四/五节顺序组装（基础 API Key + 模型；实时输入/口语顺滑/热词增强；服务商专属设置；更多官方参数；最底部个人词库）；每个字段 `helpText` 标明模型适用范围。
- `sendRunTask()`：按当前模型和配置组装 `parameters` 与 `input`；保持原有默认行为（未配置项不发送）。
- `onWsMessage()` / `stop()`：实现实时输入关闭时的定稿缓存与 `task-finished` 一次性上报。

### 2. `plugins/funasr-asr/main.test.ts`

- 更新原模型测试：默认 streaming；可切换 message；**3.0/自定义模型不再存在**。
- 新增：
  - 默认配置按界面默认值发送（含 `vad_model=near_meeting_16k`、`max_sentence_silence=2000`、`keep_dialect=true`、`heartbeat=false`、`multi_threshold_mode_enabled=false`）；未配置的可选项（热词/阈值/语种/上下文/敏感词）不发送；`input` 为 `{}`。
  - 每个开关/下拉/文本参数的映射与边界：`vad_model`、`keep_dialect`、`max_sentence_silence` 6 档（含官方默认不传）、`multi_threshold_mode_enabled`（仅流式）、`speech_noise_threshold` 范围/非法回退、`vocabulary_id`、`vocabulary`（热词增强开关/去重/空/2000 截断）、`language_hints` 拆分、`heartbeat`、`special_word_filter`（仅流式、JSON 转义、32 词截断）、`input.context`（user/assistant 顺序、各 5 条）。
  - 模型过滤：streaming 不发送 `disfluency_removal_enabled`、`intermediate_result_enabled`；message 不发送 `multi_threshold_mode_enabled`、`special_word_filter`。
  - 实时输入：开时按 `sentence_end` 发 partial/final；关时不发 partial，`task-finished` 时一次性 `emitFinal`（多个定稿句拼接）；`cancel()` 清空；Message + 实时输入开发送 `intermediate_result_enabled: true`，关不发送/false。
  - schema：包含所有新 key，移除 `customModel`，个人词库字段在最后，字段顺序与截图一致。
- 原有 `task-failed` / ws 错误行为不回归（可补基础用例）。

### 3. `plugins/funasr-asr/manifest.json`

- `id` 改为：`com.haiseaman.xime.plugin.funasr_asr_custom`
- `name` 改为：`阿里百炼 FunAsr（增强版）`（便于与原版区分；如想保留原名请告知）
- `version` 改为：`1.0.1`
- `description` 可补充“自用增强版，支持 3.1 模型与更多官方参数”
- 其余 `type/activation/entry/platforms/minHostVersion/network.hosts` 保持不变（网络域名仍需 `dashscope.aliyuncs.com`）。

### 4. `plugins/funasr-asr/tsconfig.json`

无需修改。

## 十一、测试与验证步骤（Windows PowerShell）

```powershell
# 1. 单插件类型检查
npx -p typescript tsc -p plugins\funasr-asr\tsconfig.json --noEmit

# 2. 编译到 build/plugin-js
tools\xime-plugin\target\release\xipm.exe build plugins\funasr-asr

# 3. 清单校验
tools\xime-plugin\target\release\xipm.exe check plugins\funasr-asr

# 4. 运行插件单元测试（QuickJS + mock host，不联网）
tools\xime-plugin\target\release\xipm.exe test plugins\funasr-asr

# 5. 打包独立 xipk
tools\xime-plugin\target\release\xipm.exe pack plugins\funasr-asr
```

产物：`build\plugin-release\funasr-asr-1.0.1.xipk`。

真机人工测试要点（不做自动 GUI 测试）：
- 首次安装后两个插件并存：新 ID 插件与官方原版同时显示，需在 设置→语音转文字 选择自制插件并重新填 API Key。
- Streaming / Message 两个模型切换：所有参数不报错；Message 的口语顺滑、中间结果生效；Streaming 的多阈值、敏感词生效。
- 实时输入开/关（重点验证松手后一次性上屏、Message 中间结果）。
- 8 个停顿断句选项（官方默认/500/800/1000/1500/2000）断句速度差异；拾音近场/远场；保留方言。
- 多阈值、灵敏度边界、预编译热词 ID、语种提示、心跳、敏感词过滤、上下文增强（可用官方示例句子如“祺元/洛柯/璇枢”验证上下文/热词效果）。
- 热词增强 + 个人词库：加入生僻人名/品牌名，验证识别改善；关闭热词增强对比无效果。
- 取消、断网、错误 Key、错误模型等异常路径无残留连接/崩溃。

## 十二、风险与注意事项

1. **宿主无法置灰**：见第七节；采用“控件显示 + helpText 标注 + 插件按模型过滤参数”的兼容方案。
2. **关闭实时输入尾句时序**：依赖宿主 3.5 秒延迟释放窗口，真机需确认。
3. **参数较多**：设置页较长；按“基础 / 语音输入 / 服务商专属 / 更多官方参数 / 个人词库”分组，保持可读。
4. **热词数量/上下文/敏感词限制**：插件侧做保守截断（2000 热词、32 敏感词、上下文各 5 条），最终仍以服务端校验为准。
5. **旧域名仍在用**：官方推荐迁移业务空间专属域名但说明旧域名仍可用；保持原域名，若真机不通再评估迁移。
6. **原有配置迁移**：新 ID 对应全新 `plugin_cfg_<新ID>` 存储，不会读取原官方插件的 API Key/设置，需要重新填一次；原官方插件配置与启用状态不受影响。

## 十三、官方参考资料

- [Qwen-Audio-ASR-Streaming 客户端事件（中文，参数表）](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events)
- [Qwen-Audio-ASR-Streaming Client Events（英文，参数表）](https://www.alibabacloud.com/help/en/model-studio/qwen-audio-asr-streaming-client-events)
- [Qwen-Audio-ASR-Streaming 服务端事件（中文）](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-server-events)
- [Qwen-Audio-ASR-Streaming WebSocket 接入指南（业务空间专属域名）](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api)
- [Qwen-Audio-ASR-Streaming Python SDK（4.0 参数说明）](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-sdk-python)
- [Qwen-Audio-ASR-Message 客户端事件（中文，参数表）](https://help.aliyun.com/zh/model-studio/qwen-asr-message-client-events)
- [Qwen-Audio-ASR-Streaming C# SDK（参数适用系列说明）](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-sdk-csharp)
- [阿里云百炼：提升识别准确率（热词、权重、上下文）](https://help.aliyun.com/zh/model-studio/improve-asr-accuracy)
- [QwenCloud: Improve recognition accuracy（热词上限）](https://docs.qwencloud.com/developer-guides/speech/improve-recognition-accuracy)

## 十四、v1.0.1 实施记录（历史基线）

1. 已完成 `manifest.json` 独立 ID / 名称 / 版本（`1.0.1`）改造。
2. 已完成 `main.ts` 全部设置项、两个 3.1 模型的参数组装与模型过滤、个人词库、实时输入缓存逻辑；API Key 字段加 `required: true` 让宿主正确判定未配置状态。
3. 1.0.1 已按图片提示词调整个人词典（多行输入框折中方案，支持英文逗号、中文逗号和回车分词），`main.test.ts` 已补充对应断言。
4. `tsc` 类型检查通过，`xipm build / check / test`（20 个用例）通过，`xipm pack` 生成 `build/plugin-release/funasr-asr-1.0.1.xipk`。
5. 已知影响：宿主 `plugin-core` 里的旧 Kotlin 测试 `JsAsrPluginTest` 仍按旧插件 ID 载入；按约束未修改宿主代码，不影响独立 xipk 的生成与手机导入。

## 十五、v1.1.0 更新记录（千问 4.0 流式模型 + 宿主审查 + Bug 修复）

### 15.1 选型与宿主约束审查（方案 A：仅改插件，不改主程序）

1. **为什么不弹窗填地址**：经核查宿主 `PluginConfigFormScreen.kt` 与 `tools/xime-plugin/templates/xime-plugin.d.ts`，`UiNodeType.SELECT` 选中后仅保存值并收起菜单，无回调通知插件、无弹窗输入、无按条件隐藏/置灰字段能力。因此采用方案 A：在「识别模型」下拉框正下方新增「4.0 模型 WebSocket 地址」文本框，不改 Xime 主程序。
2. **域名白名单机制**：`manifest.json` 的 `network.hosts` 保持 `["dashscope.aliyuncs.com"]`（不写死个人业务空间 ID，避免源码泄露）。经核查 `NetworkPolicy.kt`、`ExtensionManager.kt` 和 `PluginConfigFormScreen.kt`，宿主 `extractHttpHost` 仅识别 `http://` 与 `https://`，不识别 `wss://`，故保存配置不会自动授权 `wss://` 自定义域名；首次连接新域名时由 `PluginNetworkAuthHelper.onNetworkDenied` 自动加入待授权列表并拉起授权页，用户点一次「允许」后由 `authorizedHosts` 规则放行。
3. **语音统计显示提示**：宿主 `SpeechStatsNaming.kt` 的 `QWEN_MODELS` 仍硬编码为两个 3.1 模型名；在不改宿主的前提下，不影响 4.0 识别本身，但语音统计插件可能仍把模型名回退显示为 `qwen-audio-3.1-asr-flash-streaming`。

### 15.2 新增功能（基于百炼官方中英文文档核实）

| 界面项 / 行为 | 配置 key | 对应官方参数 | 行为与约束 |
|---|---|---|---|
| 识别模型新增 4.0 | `model` | `qwen-audio-4-asr-streaming` | 默认仍为 3.1 流式，不破坏老配置；模型按 `3.1 流式 / 3.1 消息式 / 4.0 流式` 三分支精准组参 |
| 4.0 模型 WebSocket 地址 | `v4WsUrl` | 连接 URL | 仅 4.0 使用（3.1 忽略）；自动去首尾空格与规范大写 `WSS://`；拦截留空、`ss://` 漏写 `w`、`ws://`、非 `wss://`、缺域名、含空白字符；`isConfigured()` 在 4.0 模式下同步校验 |
| 4.0 中间结果联动 | `realtimeInput`（复用） | `intermediate_result_enabled` | 官方 4.0 默认 `false`；实时输入开启时显式传 `true`，关闭时不传并抑制 partial |
| 4.0 口语顺滑 | `smoothSpeech`（复用） | `disfluency_removal_enabled` | 3.1 消息式与 4.0 流式支持（3.1 流式不发送）；4.0 开启「实时说话人分离」时自动跳过 |
| 4.0 润色等级 | `smoothLevel` | `smooth_level` | 仅 4.0 流式且开启口语顺滑时生效；官方仅接受 JSON 整数 `1～4`（默认不传）；填写非空白提示词时自动跳过，避免报错 |
| 4.0 润色提示词 | `smoothPrompt` | `smooth_prompt` | 仅 4.0 流式且开启口语顺滑时生效；优先于 `smooth_level`；空白字符串不发送 |
| 4.0 实时说话人分离 | `speakerDiarization` | `speaker_diarization_enabled` | 仅 4.0 流式支持（百炼邀测中）；默认关；开启后与口语顺滑互斥（自动跳过润色相关参数）；定稿前按服务端 `sentence.speaker_id` 标注 `[编号] 文本`；关闭实时输入时多定稿按换行拼接 |

其他 4.0 文档核实说明：
- 官方北京地域 WebSocket 端点格式：`wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference`（另有新加坡 `ap-southeast-1`、德国法兰克福 `eu-central-1`），不写死个人域名，避免暴露业务空间 ID。
- 中英文官方文档差异记录：中文版客户端事件与 Python SDK 文档均注明 `vad_model` 适用于 `qwen-audio-4-asr-streaming` 与 `qwen-audio-3.1-asr-flash-streaming`，英文版客户端事件页目前仅注明 `qwen-audio-3.1-asr-flash-streaming`；插件当前按中文文档为 4.0 发送 `vad_model`，真机联调需留意服务端是否报错。
- 4.0 流式同样支持 `keep_dialect`、`max_sentence_silence`、`multi_threshold_mode_enabled`、`speech_noise_threshold`、`vocabulary_id`、`vocabulary`、`language_hints`、`heartbeat`、`special_word_filter`、`input.context`，均已复用并更新设置页 `helpText`。
- 4.0 流式运行期动态更新上下文的 `continue-task` 与服务端 `sentence.language` 返回字段当前未额外增加 UI，保持最小改动。

### 15.3 审查与修复的 Bug

1. **会话级配置快照**：新增 `sessionModel` / `sessionRealtime` / `sessionDiarization` 并在 `start()` 时锁定，避免录音途中修改设置导致 `run-task` 与 `result-generated` 处理口径不一致。
2. **统一状态复位 `resetSession()`**：在 `start()` 连接异常、`task-finished`、`task-failed`、`cancel()`、`onWsClose()` 均彻底清空 `taskId` 与缓存状态，避免连接失败或取消后后续 `stop()` 误发 `finish-task`。
3. **`flushPrebuffer` 异常与取消防护**：改为返回布尔值，发送报错或会话被取消（`taskId === ''`）立即中断循环，避免连环弹出最多 300 次错误，且 `stopPending` 仅在补发成功且会话仍有效时才发 `finish-task`。
4. **跨会话串扰与尾音缓冲防护**：`onWsMessage` 校验 `taskId === ''` 并忽略 `header.task_id` 不匹配的迟到事件；`processAudioChunk` 在 `taskId === ''` 时直接丢弃尾音帧，不再写入 `prebuffer`；`sendFinishTask` 入口增加 `taskId === ''` 守卫。
5. **变量遮蔽修复**：将 `resolveV4WsUrl()` 内局部变量 `host` 改名为 `hostname`，避免遮蔽全局 `host` API。

### 15.4 验证与产物（Windows PowerShell 5.1）

```powershell
npx -p typescript tsc -p plugins\funasr-asr\tsconfig.json --noEmit
tools\xime-plugin\target\release\xipm.exe build plugins\funasr-asr
tools\xime-plugin\target\release\xipm.exe check plugins\funasr-asr
tools\xime-plugin\target\release\xipm.exe test plugins\funasr-asr
tools\xime-plugin\target\release\xipm.exe pack plugins\funasr-asr
```

- `tsc --noEmit`：0 错误。
- `xipm build`：`com.haiseaman.xime.plugin.funasr_asr_custom (1.1.0)` 编译成功。
- `xipm check`：`type=speech entry=main.js` 通过。
- `xipm test`：**28 / 28** 用例全部通过（原有 20 个回归 + 新增 8 个覆盖 4.0 默认参数、地址校验、润色等级/提示词互斥、说话人分离互斥与 `speaker_id` 格式化、3.1 不误发 4.0 参数、4.0 敏感词与多阈值、异常清理与旧 `task_id` / 尾音过滤）。
- `xipm pack`：生成 `build/plugin-release/funasr-asr-1.1.0.xipk`（13,881 字节）。

### 15.5 v1.1.0 版本简介

- 新增阿里云百炼千问 4.0 流式识别模型（`qwen-audio-4-asr-streaming`），保留原有 3.1 流式/消息式模型与全部个人配置。
- 新增 4.0 专属 WebSocket 地址设置与防呆校验（自动去空白与修正大写 `WSS://`，拦截漏写 `w` 的 `ss://`、明文 `ws://`、空地址与缺域名等错误）。
- 完整支持 4.0 新能力：`intermediate_result_enabled` 实时中间结果联动、口语顺滑、润色等级（整数 1～4）、自定义润色提示词、实时说话人分离（邀测中）与说话人编号标注。
- 内置官方参数互斥防护：开启说话人分离时自动跳过润色参数；填写润色提示词时自动优先提示词而跳过润色等级。
- 修复会话状态残留、缓冲音频异常连环报错、跨会话迟到事件串扰与取消后尾音入缓冲等 5 处隐患，测试扩展至 28 项全通过。
- 已知待真机确认事项：首次使用 4.0 域名需在宿主弹窗点一次「允许」联网授权；`vad_model` 在百炼中英文文档说明存在差异需真机留意；宿主语音统计在不改主程序情况下可能仍显示 3.1 模型名。
