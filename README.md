# 先问后做 · Ask First（dsh-grilling-plugin）

把**内置的 grilling 技能**变成 DSH 的**常驻工作模式**：开启后，技能正文会注入每个新请求；在书面计划被批准之前，模型只能提问、查资料和写计划，不能写入文件、执行命令或改动工作区。

本插件是原「拷问模式」的 **4.0 版本**，融合了 [dsh-grill-deck](https://github.com/cyberfish2026/dsh-grill-deck) 的回看体验与 DSH 原生硬门禁。4.0 起技能随插件打包，不再依赖宿主技能市场，也不再提供技能切换。

## 安装

已发布到 npm：[dsh-grilling-plugin@4.0.0](https://www.npmjs.com/package/dsh-grilling-plugin)

### DSH CLI

```powershell
dsh plugin --profile web add dsh-grilling-plugin
```

把 `web` 换成你实际使用的 profile 名称；装好后按提示重载 DSH。

### DSH Desktop

打开「插件」→「添加插件」，搜索或输入包名 `dsh-grilling-plugin` 安装，然后重载。

> 内置的 `grilling` 技能随包发布，无需另外安装或切换技能；启动后可在「设置 → 先问后做」或左侧栏控制中心调整默认设置。

## 使用说明

- 入口：左下角头像 → 设置 → 先问后做；左侧栏火焰图标「先问后做」打开控制中心；右下角悬浮球可快速切换当前会话。
- 全局默认：在设置页或控制中心配置默认开关、选项语言、回答超时、提问前查重、总结确认和悬浮球显示，保存后新会话继承。
- 当前会话：用悬浮球或控制中心的开关只改当前会话；点「恢复跟随全局」清除本会话覆盖。
- 提问与回看：模型提问时弹出原生可点选卡片；作答后在对话中生成「已答」气泡，可展开查看并复制。
- 计划门禁：需要修改文件或执行命令时，先提交书面计划；在确认卡点批准后才执行，下一条消息重新上锁。

## 内置技能：强绑定，无需另装

- `skills/grilling/SKILL.md` 随 npm 包发布（`package.json` 的 `files` 已包含 `skills`），Host 启动时直接读取并注入。
- 不再调用 `ctx.skills`、`ctx.skills.register` 或 `ctx.skills.get`；任何 DSH 环境（哪怕没有安装 grilling 技能、没有技能 provider）都能直接使用。
- 技能固定为 `grilling`，**没有默认技能选择、没有会话技能下拉、没有 `/askfirst skill`、没有 `/grilling/api/skills`**。
- 技能文件缺失或损坏时插件仍能加载，但会明确提示「内置技能不可用」，并在该状态下拒绝开启模式；不会伪造正文。
- 若 DSH 原生拷问工具已占用 `grill_round`，插件自动注册回退工具 `grilling_round`（其次 `ask_first_round`），并把技能正文和门禁说明中的工具名同步替换为实际注册名。

## 核心行为

### 三层优先级

1. **全局默认值**（设置页 / 左侧栏控制中心管理）：`defaultEnabled`、`optionsLanguage`、`summaryConfirm`、`floatingBallEnabled`、`answerTimeoutSeconds`、`presearchEnabled`，原子写入 `state.json`，重启不丢。所有新会话默认继承。
2. **单会话覆盖**（右下角悬浮球面板 / 左侧栏控制中心管理）：只修改当前会话，通过 `/askfirst` 命令写入 session log：`override: on | off | follow`。不影响其他窗口，也不改全局默认值。
3. **Fork 继承与子代理隔离**：fork 出的新会话继承父会话当时的有效覆盖状态（父会话的 `on/off` 被继承；父会话 `follow` 则子会话继续跟随全局）；`subagent` 会话永远不继承任何模式、门禁或注入。

界面会显示当前是「跟随全局」还是「仅本会话临时覆盖」，并提供一键「恢复跟随全局」。

### 提问层：原生提问卡 + 回答超时

- 底层复用 DSH 原生 `userQuestions.ask`，工具 `grill_round`（或回退名）只是极薄的透传，不自绘提问表单。
- 设置页可配置**回答超时时间**（`answerTimeoutSeconds`，单位秒）：
  - 默认 `600` 秒（10 分钟），范围 `5`–`2147483` 秒；
  - 设为 `0` 表示**永不超时**（调用时不传 `timeoutMs`，交给原生卡默认行为）；
  - 提问卡 `grill_round` 与书面计划确认卡 `grilling_submit_plan` 都使用同一个超时值；
  - 非法值（负数、1–4、小数、非数字）由 Host 拒绝。
- 工具名优先 `grill_round`，被占用时回退 `grilling_round` / `ask_first_round`。

### 提问前独立查重（现成方案选项）

- 当一轮问题涉及具体想法、工具或方案时，模型调用 `grill_round` 并传入 `research_query`。
- 插件**在弹出提问卡之前**独立执行一次联网搜索（`ctx.get('web').search`，`maxResults: 5`，独立超时 20 秒），不阻塞其他问题、不修改原问题与原选项。
- 搜索完成后，把结果作为**卡片末尾的独立问题**（`id: presearch_existing_solutions`，冲突时自动加后缀）附上，包含：
  - 真实检索到的来源（标题、链接、摘要）与搜索摘要；
  - 选项：直接采用现成方案 / 基于现成方案改进 / 继续按原计划从零做。
- 结果状态如实标注：`ok`（找到方案）、`no_results`（搜完但没有相关结果）、`timeout`（搜索超时）、`unavailable`（无搜索服务或搜索失败）。后三种同样作为「已完成/不可用」的独立选项呈现，**绝不编造来源**。
- 工具返回值同时包含原生卡的全部答案与 `presearch` 字段；已答气泡只渲染原问题，自动忽略追加的查重答案。
- 可在设置中关闭（`presearchEnabled`，默认开启）。关闭或未传 `research_query` 时不搜索、不追加问题。

### 回看层：已答气泡

- 每轮提问作答完成后，前端将其收纳为一个可折叠的「已答」气泡。
- 点击展开可看每题详情：题干、选项、所选答案与自定义输入。
- 支持一键复制整轮问答。
- 选项语言可单独配置：跟随界面 / 中文 / English，不影响其他界面与功能。

### 总结确认

- 每轮问答结束后，模型先总结已达成的共识并请用户确认，再进入下一步；由 `summaryConfirm` 控制，**默认开启**。
- 关闭后，插件在系统提示中追加「总结确认已关闭」的明确提示；关闭前会弹出插件自己的警告弹窗，确认后才生效。

### 门禁层：书面计划确认卡

- `grilling_submit_plan` 接收 `title`、`plan`、可选 `files`，弹出原生确认卡（同样使用配置的回答超时）；批准后本会话解锁变更类工具。
- `tools/pre-execute` 硬门禁拦截写入、编辑、命令执行等变更类工具，直到计划被批准。
- 批准只对当前会话有效；用户发出下一条消息后重新上锁。
- 门禁仅在模式开启时生效（技能固定为内置 `grilling`）；子代理永远不受门禁影响。

## 界面

### 左侧栏入口

- 左侧功能列表末尾新增火焰图标入口「先问后做」（`order: 900`）。
- 点击后右侧主区域打开**独立控制中心**：上半部分管理当前会话（跟随全局 / 仅本会话临时覆盖、会话开关、内置技能状态、硬门禁状态、恢复跟随全局），下半部分复用设置页的全局默认值、选项语言、回答超时、提问前查重与总结确认等。

### 悬浮球与边缘耳朵

- 右下角留白处的悬浮球可自由拖动，位置与隐藏状态存入 `localStorage`。
- 点击悬浮球展开面板：当前状态、会话开关、硬门禁状态、「恢复跟随全局」、「打开设置」、「隐藏悬浮球」等。
- 点击「隐藏悬浮球」后收进窗口边缘变成小耳朵；点击耳朵即可重新出现并展开面板，不需要去设置页恢复。
- 设置页/控制中心另有「悬浮球」总开关（`floatingBallEnabled`，默认开启）；关闭后悬浮球与耳朵都不显示。

### 设置页

左侧导航「先问后做 · Ask First」包含：

- 全局默认开启（`defaultEnabled`）
- 选项语言（`optionsLanguage`）：跟随界面 / 中文 / English
- 回答超时（`answerTimeoutSeconds`）：数字输入，0 表示不超时
- 提问前查重（`presearchEnabled`）：默认开启
- 总结确认（`summaryConfirm`）：默认开启，关闭需弹窗确认
- 悬浮球（`floatingBallEnabled`）：默认开启
- 内置技能状态：固定显示 `grilling` 及是否可用，没有技能列表、没有切换控件

## HTTP API

同源接口，路径前缀 `/grilling/api`：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /grilling/api/state?sessionId=…` | 读取全局默认值、内置技能状态 `active` 与该会话有效状态（`source: global\|session`、`override`、`enabled`、`gateActive`、`approved`） |
| `POST /grilling/api/defaults` | 修改全局 `defaultEnabled` / `optionsLanguage` / `summaryConfirm` / `floatingBallEnabled` / `answerTimeoutSeconds` / `presearchEnabled`，落盘 `state.json` |
| `POST /grilling/api/session` | 修改单会话覆盖：`{sessionId, action: 'on'\|'off'\|'follow'}`，经 `/askfirst` 写入 session log |

`/grilling/api/skills` 与 `defaultSkill`、`gateScope`、`action:'skill'` 均已移除，传入会返回 `400`。写接口只接受同源请求，请求体限 2 KB。错误码：`400` 参数错误、`403` 跨源、`405` 方法不允许、`409` 子代理隔离/会话未激活/内置技能不可用、`500` 持久化失败。

会话级命令：`/askfirst on`、`/askfirst off`、`/askfirst follow`（`reset` 为 `follow` 的别名）。

## 状态与持久化

- 全局状态文件：`state.json`，形状为
  `{"version":5,"defaultEnabled":false,"optionsLanguage":"auto","summaryConfirm":true,"floatingBallEnabled":true,"answerTimeoutSeconds":600,"presearchEnabled":true,"updatedAt":"…"}`。
- 旧版 `version: 1/2/3/4` 的 `enabled` / `defaultEnabled` 等字段会自动迁移到 v5；旧的 `skill` / `defaultSkill` / `gateScope` 字段在迁移时被丢弃。
- 状态目录解析优先级：插件 `config.dataDir` → `%DSH_PROFILE_DIR%\.dsh-grilling` → `%DSH_HOME%\plugin-data\dsh-grilling` → `%USERPROFILE%\.dsh\plugin-data\dsh-grilling`。
- 会话覆盖与计划批准记录写入 DSH session log；fork 继承、子代理隔离由 Host 读取会话日志判定。

## 结构

```text
dsh-grilling-plugin/
├─ package.json          # DSH bundle + Web client 清单（files 含 skills）
├─ cordis.patch.yml      # 插入一行 Host 插件 dsh-grilling-plugin
├─ skills/grilling/SKILL.md  # 内置技能正文（随包发布）
├─ lib/
│  ├─ index.js           # Host：控制器、注入、门禁、会话覆盖、前置查重、HTTP API、工具注册
│  └─ client.js          # Web：左侧栏入口与主面板、悬浮球、设置页、已答气泡、计划确认卡
├─ assets/icon.svg
├─ locale/{zh,en}.json   # 插件管理页标题与描述
├─ docs/verification.md  # 验证记录
└─ test/plugin.test.mjs  # Node 内置测试
```

## 开发与测试

无需构建、无第三方依赖，Node 22+：

```powershell
node --check lib/index.js
node --check lib/client.js
node --test test/plugin.test.mjs
```

当前 **12 项测试全部通过**（pass 12 / fail 0），覆盖：

- 内置 `SKILL.md` 存在且可解析、仓库不依赖 `ctx.skills`；
- `grill_round` 名称被原生占用时回退 `grilling_round` 且正文同步替换；
- 旧状态迁移到 v5、默认值/超时/查重/悬浮球/总结确认持久化与非法值拒绝；
- 三层优先级、fork 继承、子代理与离线会话隔离、`/askfirst` 命令只接受 `on|off|follow`；
- 回答超时同时转发给提问卡与计划确认卡，`0` 时不传 `timeoutMs`；
- 提问前查重：搜索先于弹卡完成、结果作为独立问题追加且不改动原问题/选项、禁用或未传 query 不搜索、无结果/超时/不可用如实呈现；
- 硬门禁拒绝变更类工具、批准后解锁、下一条用户消息重新上锁、子代理绕过；
- 客户端注册左侧栏、设置页、悬浮球、计划卡、已答气泡，旧切换 UI 与 API 不再存在。

## 许可

插件代码以 [MIT](LICENSE) 发布。内置的 `skills/grilling/SKILL.md` 正文改编自 [dsh-grill-deck](https://github.com/oorzc/dsh-grill-deck)（MIT License）。
