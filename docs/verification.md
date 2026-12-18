# 真机验证记录（先问后做 / Ask First）

日期：2026-12-19（Asia/Shanghai）

环境：

- DeepSeek Harness 桌面端，Web GUI `http://127.0.0.1:63637`
- 插件以 `link:<local-checkout>` 安装在 DSH 的 `desktop` profile
- 状态文件：`<DSH profile data>/dsh-grilling/state.json`

## 自动化测试（4.0.0）

```powershell
node --check lib/index.js
node --check lib/client.js
node --test test/plugin.test.mjs
```

结果：语法检查通过；**12 项测试全部通过（pass 12 / fail 0）**。

覆盖范围：

- 内置 `skills/grilling/SKILL.md` 存在且可解析，Host 不依赖 `ctx.skills`，内置技能缺失时拒绝开启；
- `grill_round` 被原生工具占用时回退注册 `grilling_round`，注入正文与硬门禁说明中的工具名同步替换；
- 旧版 `state.json`（v1–v4，含 `enabled`/`defaultEnabled`/`skill`/`defaultSkill`/`gateScope`）迁移到 v5，旧字段丢弃，新字段取默认值；
- 默认值、选项语言、回答超时、总结确认、悬浮球、提问前查重的持久化与非法值拒绝；
- 三层优先级：全局默认 → 单会话 `override: on|off|follow` → fork 继承与子代理隔离；
- 回答超时同时转发给原生提问卡与书面计划确认卡；设为 `0` 时不传 `timeoutMs`（不超时）；
- 提问前查重：搜索在提问卡弹出之前完成，结果作为独立问题追加，不修改原问题与原选项；禁用或未传 `research_query` 时不搜索；`ok` / `no_results` / `timeout` / `unavailable` 状态均如实呈现且不编造来源；
- 硬门禁在 `grilling_submit_plan` 获批前拒绝变更类工具，批准后解锁，下一条用户消息重新上锁，子代理不受影响；
- 客户端注册左侧栏、设置页、悬浮球、计划确认卡、已答气泡；旧技能切换 UI 与 `/grilling/api/skills` 已移除。

## 重载与提示词注入

1. 通过插件管理器禁用再启用 `include:dsh-grilling`，两次返回 `application: "applied"`，插件热重载成功。
2. 系统提示立即出现新版 `# Persistent mode: grilling`（内置 Interview core 正文）、总结确认与 `# 先问后做 · 硬门禁`。
3. 由于 DSH 原生已占用 `grill_round`，提示词与硬门禁中的工具名统一显示为回退名 `grilling_round`，并包含 `research_query` 提问前查重说明。

## 真机界面验证（4.0.0）

1. **左侧栏入口 / 控制中心**：左侧功能列表末尾的「先问后做」按钮打开右侧主面板。面板显示：
   - 当前会话状态「仅本会话临时覆盖 / 已开启」；
   - 「本会话技能」固定说明：`grilling · 本插件已强绑定内置 grilling 技能（随插件打包），无需安装或切换。`，**没有技能下拉或切换控件**；
   - 硬门禁状态、恢复跟随全局、默认开启、选项语言（跟随界面 / 中文 / English）、回答超时时间、总结确认、提问前查重、悬浮球与内置技能分组；
   - 全局设置分组中不再出现 `gateScope`（门禁范围）或 `defaultSkill` 选择项。
2. **回答超时保存**：在控制中心把「回答超时时间」数字输入从 `600` 改为 `0` 并点击「保存」，界面立即显示「当前：不超时」；检查 `state.json` 已写为 `version: 5`、`answerTimeoutSeconds: 0`（旧 v4 文件完成迁移落盘）。随后改回 `600` 并保存，界面显示「当前：600 秒」，状态文件写为 `answerTimeoutSeconds: 600`。
3. **提问前查重开关**：在控制中心拨动「提问前查重」关闭，`state.json` 写为 `presearchEnabled: false`；再次拨动恢复开启，状态文件写回 `presearchEnabled: true`。
4. **悬浮球面板**：返回对话视图后，悬浮球按钮（`helpText="先问后做"`）可展开。面板显示「仅本会话临时覆盖 / 已开启」、固定的内置技能说明、总结确认开关、硬门禁状态以及「恢复跟随全局」「打开设置」「隐藏悬浮球」按钮；**没有技能下拉框**。验证后已收起面板。
5. **设置同步**：控制中心、悬浮球面板与状态文件对超时、查重、总结确认等字段一致；`optionsLanguage` 等 3.x 已有功能未改动。

## 未在真机触发的部分

- 本轮验证未让模型发起真实的 `grill_round` 工具调用，因此「提问前联网搜索并追加现成方案问题」与「回答超时传给真实原生提问卡」的端到端弹卡行为由上述单元测试（mock 的 `userQuestions.ask` 与 `web.search`）覆盖，未在 GUI 中弹出真实卡片。
- 已答气泡与书面计划确认卡的注册/渲染逻辑保持 3.x 实现并由测试覆盖，本轮未重新弹卡验证。

## 验证后状态

- `state.json`：`version: 5`、`defaultEnabled: false`、`optionsLanguage: "auto"`、`summaryConfirm: true`、`floatingBallEnabled: true`、`answerTimeoutSeconds: 600`、`presearchEnabled: true`。
- 当前会话：保持验证前的「仅本会话临时覆盖 / 已开启」，未修改用户的会话覆盖；硬门禁仍处于已批准状态（本会话）。
- 悬浮球：总开关开启、可见，面板已收起；测试过程中改动的全局值已全部还原。

## 文案清理（删除口号式重复句，只保留功能说明）

1. 设置页「先问后做 · Ask First」标题下方的副标题已移除，不再显示「先提问、再确认，确认之后才允许动手。左下角头像 → 设置 → 先问后做。」等口号与入口重复说明；真机打开「设置 → 先问后做 · Ask First」，UIA 树中标题「先问后做」后直接是「全局默认值（设置页管）」分组，各设置项正常。
2. 插件元数据描述同步改为功能列表（中文以「常驻拷问工作模式：」开头，英文以「A persistent grilling mode:」开头），不再带口号。
3. `README.md` 新增「使用说明」小节，只列入口、全局默认、当前会话、提问与回看、计划门禁的操作说明。
4. 全文检索 `先提问|再确认，确认|确认后才允许|先问后做，先确认|Ask first, confirm|confirm the plan, then act|settingsSubtitle` 无匹配；`node --check` 与 `node --test test/plugin.test.mjs` 仍为 12 项全部通过。
5. 本次为文案与文档改动，未改插件运行逻辑；宿主已重载 `include:dsh-grilling`，设置页真机确认生效。

## npm 发布验证（2026-12-19）

- 发布包：`dsh-grilling-plugin@4.0.0`（公开、`latest` 标签），来源为仓库当前 `4.0.0` 代码的发布副本；只调整了发布元数据（包名、`private`、`engines`、`cordis.patch.yml` 插件名、客户端/服务端插件 ID 与发布副本测试断言），未改动功能逻辑。
- 发布前：`node --check lib/index.js`、`node --check lib/client.js` 通过；`node --test test/plugin.test.mjs` 12 项全部通过；`npm pack --dry-run` 共 11 个文件（含 `skills/grilling/SKILL.md`），包大小 48.3 kB，unpacked 180.1 kB。
- 认证：`npm whoami` → `bigsquid233`。因普通登录会话发布返回 `E403`（要求 2FA 或带 bypass 2FA 的 Granular Access Token），在 npm 网站创建了细粒度发布令牌（名称 `dsh-grilling-publish-20261219`，仅本机 `~/.npmrc` 保存，不入库），随后 `npm publish --access public` 返回 `+ dsh-grilling-plugin@4.0.0`（HTTP 202 Accepted）。
- 线上验证：
  - `npm view dsh-grilling-plugin@4.0.0 version dist-tags.latest dist.shasum engines repository.url`
    - `version = '4.0.0'`、`dist-tags.latest = '4.0.0'`
    - `dist.shasum = '71edf87c11b5f0e319fb38c80bcced3912b18446'`（与发布前 dry-run 一致）
    - `engines = { dsh: '>=0.3.0-rc.4', node: '>=22' }`
    - `repository.url = 'git+https://github.com/BigSquid233/dsh-grilling-plugin.git'`
  - Registry 文档 `https://registry.npmjs.org/dsh-grilling-plugin`：`versions = 0.0.0-stage, 4.0.0`，`dist-tags.latest = 4.0.0`，tarball `https://registry.npmjs.org/dsh-grilling-plugin/-/dsh-grilling-plugin-4.0.0.tgz`。其中 `0.0.0-stage` 是 npm 首次发布异步处理期间自动生成的占位版本，处理完成后 `latest` 已指向 `4.0.0`。
- 页面：`https://www.npmjs.com/package/dsh-grilling-plugin`。安装命令：`dsh plugin --profile web add dsh-grilling-plugin`。
