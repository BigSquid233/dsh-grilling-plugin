# 先问后做 · Ask First（@local/dsh-grilling）

把任意已安装的 Skill 变成 DSH 的**常驻工作模式**：开启后，该技能的正文会注入每个新请求；在书面计划被批准之前，模型只能提问、查资料和写计划，不能写入文件、执行命令或改动工作区。

本插件是原「拷问模式」的 3.0 版本，融合了 [dsh-grill-deck](https://github.com/cyberfish2026/dsh-grill-deck) 的回看体验与 DSH 原生硬门禁。包名与安装 ID 仍为 `@local/dsh-grilling`，显示名改为「先问后做 · Ask First」。

## 技能来源：纯插件

- **本仓库是纯插件，不包含任何 `SKILL.md`，也不会向 DSH 注册技能。** 插件用到的每个技能都通过宿主 `ctx.skills.get()` 从 DSH 已安装的技能中读取。
- 默认技能名仍为 `grilling`（向后兼容旧状态文件），但它只是一项默认选择：需要你的环境中已安装名为 `grilling` 的技能（例如 DSH 自带的 grilling，或你自行安装的任意同名 Skill）。
- 如果当前环境没有 `grilling`，插件仍会正常加载并显示「技能不可用」；开启模式会被拒绝并提示重选，你可以在设置页、左侧栏控制中心或悬浮球面板中鼠标点选任意其他已安装技能。安装好外部 `grilling` 后刷新列表即可使用。

## 核心行为

### 三层优先级

1. **全局默认值**（左下角头像 → 设置 →「先问后做」）：`defaultEnabled`、`defaultSkill`、`gateScope`、`optionsLanguage`、`summaryConfirm`、`floatingBallEnabled`，原子写入 `state.json`，重启不丢。
2. **单会话覆盖**（右下角悬浮球面板）：只修改当前会话，通过 `/askfirst` 命令写入 session log，例如 `override: on | off | skill`。不影响其他窗口，也不改全局默认值。
3. **Fork 继承与子代理隔离**：fork 出的新会话继承父会话当时有效的模式与门禁状态；`subagent` 会话永远不继承任何模式、门禁或注入。

没有会话覆盖时，界面显示「跟随全局」；有覆盖时显示「仅本会话临时覆盖」，并提供一键「恢复跟随全局」。

### 提问层：原生提问卡

- 底层透传 `userQuestions.ask`，使用 DSH 原生可点击提问卡，不自绘表单。
- 工具名优先为 `grill_round`；若该名字已被 DSH 原生拷问工具占用，则自动回退为 `grilling_round` 或 `ask_first_round`。
- 支持单选、多选、自定义输入与跳过；推荐项保持 DSH 原生的 `(Recommended)` / `（推荐）` 约定。

### 回看层：已答气泡

- 每轮提问作答完成后，前端把它收纳为一个可折叠的「已答」气泡。
- 点击展开可看每题详情：题干、选项、所选答案与自定义输入。
- 支持一键复制整轮问答。
- 选项语言可单独配置：跟随界面 / 中文 / English。

### 总结确认

- 每次问答全部结束后，模型先总结已达成的共识并请用户确认，再进入下一步；该行为由 `summaryConfirm` 控制，**默认开启**。
- 关闭后，模型在每轮问答结束时跳过总结确认，插件会在系统提示中追加一段明确的「总结确认已关闭」提示；重新开启后该提示立即撤销。
- 关闭前会弹出插件自己的警告弹窗，说明影响并要求点击「确认关闭」；点「取消」或按 Esc 不会改变设置。
- 设置页、左侧栏控制中心、右下角悬浮球面板都可以开关；三处状态实时同步。

### 门禁层：书面计划确认卡

- `grilling_submit_plan` 接收 `title`、`plan`、可选 `files`，弹出原生确认卡；批准后本会话解锁变更类工具。
- `tools/pre-execute` 硬门禁拦截写入、编辑、命令执行等变更类工具，直到计划被批准。
- 批准只对当前会话有效；用户发出下一条消息后重新上锁。
- `gateScope` 可选：
  - `grilling`（默认）：仅当有效技能为已安装的 `grilling` 时启用门禁；
  - `all`：只要模式开启且选了任意技能，都启用门禁。
- 模式关闭时永远不启用门禁；子代理永远不受门禁影响。

## 界面

### 左侧栏入口

- 左侧功能列表末尾新增火焰图标入口「先问后做」（`order: 900`，排在现有功能入口之后）。
- 点击后右侧主区域打开**独立控制中心**：上半部分管理当前会话（跟随全局 / 仅本会话临时覆盖、会话开关、会话 Skill 下拉、硬门禁状态、恢复跟随全局），下半部分复用设置页的全局默认值、选项语言与技能列表。
- 折叠左侧栏时只显示火焰图标，悬停 tooltip 仍为「先问后做」。

### 悬浮球与边缘耳朵

- 位置：右下角留白处的悬浮球（默认避开任务条与桌宠），可自由拖动；拖动位置存入 `localStorage`，重载后保持。
- 点击悬浮球展开面板：当前状态（跟随全局 / 仅本会话临时覆盖）、全局/会话开关、会话 Skill 下拉、硬门禁状态、总结确认开关、「恢复跟随全局」、「打开设置」、「隐藏悬浮球」。
- 点击「隐藏悬浮球」后收进窗口边缘变成小耳朵；点击边缘耳朵即可重新出现，不需要去设置页恢复。隐藏状态同样持久化。
- 与「隐藏」不同，「悬浮球」总开关关闭后悬浮球与边缘耳朵都不再显示，也不会出现在对话视图；可在设置页或左侧栏控制中心随时重新开启。该开关由 `floatingBallEnabled` 控制，默认开启。
- 「打开设置」会直接打开 DSH 设置并切到「先问后做」分区。
- Skill 选择为鼠标点击式下拉，无需键盘输入。

### 设置页

左侧导航「先问后做 · Ask First」包含：

- **全局默认值（设置页管）**：
  - 默认开启（`defaultEnabled`）：新会话默认继承；已有会话的临时覆盖不受影响。
  - 默认技能（`defaultSkill`）：新会话默认使用该 Skill；点击列表中的技能即可保存。
  - 门禁范围（`gateScope`）：仅先问后做模式（默认）/ 所有会话 / 所有模式。
  - 选项语言（`optionsLanguage`）：跟随界面 / 中文 / English；只影响插件控件、确认卡与提示文字，不改界面语言或其他功能。
  - 总结确认（`summaryConfirm`）：默认开启；关闭时弹出警告弹窗，确认后才生效。
  - 悬浮球（`floatingBallEnabled`）：默认开启；关闭后右下角悬浮球与边缘耳朵都不再显示。
- **技能列表**：只列出 DSH 当前实际安装的技能及其来源徽章，支持「刷新列表」；插件不会在列表中塞入自造条目。技能不可用时拒绝开启并提示重选。

## HTTP API

同源接口，路径前缀 `/grilling/api`：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /grilling/api/state?sessionId=…` | 读取全局默认值 + 该会话有效状态（`source: global\|session`、`override`、`enabled`、`effectiveSkill`、`gateActive`、`approved`） |
| `POST /grilling/api/defaults` | 修改全局 `defaultEnabled` / `defaultSkill` / `gateScope` / `optionsLanguage` / `summaryConfirm` / `floatingBallEnabled`，落盘 `state.json` |
| `POST /grilling/api/session` | 修改单会话覆盖：`{sessionId, action: 'on'\|'off'\|'follow'\|'skill', skill?}`，经 `/askfirst` 写入 session log |
| `GET /grilling/api/skills` | 列出 DSH 当前实际安装的技能（只读 `ctx.skills.list()`，不含插件自造条目） |

写接口只接受同源请求；请求体限 2 KB。错误响应含 `400` 参数错误、`403` 跨源、`404` 技能不存在、`405` 方法不允许、`409` 子代理隔离/会话未激活/技能不可用、`500` 持久化失败。

会话级命令：`/askfirst on`、`/askfirst off`、`/askfirst skill <name>`、`/askfirst follow`（`reset` 为 `follow` 的别名）。

## 状态与持久化

- 全局状态文件：`state.json`，形状为
  `{"version":4,"defaultEnabled":false,"defaultSkill":"grilling","gateScope":"grilling","optionsLanguage":"auto","summaryConfirm":true,"floatingBallEnabled":true,"updatedAt":"…"}`。
  旧版 `version: 1/2` 的 `enabled` / `skill` 字段会自动迁移；`version: 3` 会补齐 `summaryConfirm` 与 `floatingBallEnabled`（默认均为 `true`）。
- 状态目录解析优先级：插件 `config.dataDir` → `%DSH_PROFILE_DIR%\.dsh-grilling` → `%DSH_HOME%\plugin-data\dsh-grilling` → `%USERPROFILE%\.dsh\plugin-data\dsh-grilling`。
- 会话覆盖与计划批准记录写入 DSH session log；fork 继承、子代理隔离由 Host 读取会话日志判定。

## 结构

```text
dsh-grilling-plugin/
├─ package.json          # DSH bundle + Web client 清单
├─ cordis.patch.yml      # 插入一行 Host 插件 @local/dsh-grilling
├─ lib/
│  ├─ index.js           # Host：控制器、注入、门禁、会话覆盖、HTTP API、工具注册
│  └─ client.js          # Web：左侧栏入口与主面板、悬浮球、设置页、已答气泡、计划确认卡
├─ assets/icon.svg
├─ locale/{zh,en}.json   # 插件管理页标题与描述
├─ docs/verification.md  # 真机验证记录
└─ test/plugin.test.mjs  # Node 内置测试
```

## 开发与测试

无需构建、无第三方依赖，Node 22+：

```powershell
node --check lib/index.js
node --check lib/client.js
node --test test/plugin.test.mjs
```

当前 12 项测试全部通过，覆盖：纯插件约束（仓库无 `lib/skill` 与任何 `SKILL.md`、不调用 `ctx.skills.register`、无任何技能 provider 时仍可加载、未安装 `grilling` 时拒绝开启、安装外部 `grilling` 后可正常注入与启用硬门禁）、状态目录解析、全局状态迁移/原子落盘/并发写、HTTP API、三层优先级与子代理隔离、门禁范围（仅 grilling / 所有已启用模式）、硬门禁拒绝与批准后解锁、选项语言持久化、总结确认关闭提示与悬浮球总开关持久化，以及客户端插槽/样式注册（含 `sidebar.panellist:grilling`、`main:grilling`、总结确认警告弹窗与客户端状态同步）。

真机界面验证见 [docs/verification.md](docs/verification.md)。

## 许可

插件代码以 [MIT](LICENSE) 发布。仓库不再包含任何 Skill 文件；`grilling` 等技能由用户自行安装，其版权归各自作者所有。
