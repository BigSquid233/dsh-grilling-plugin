# 真机验证记录（先问后做 / Ask First）

日期：2026-12-19（Asia/Shanghai）

环境：

- DeepSeek Harness 桌面端，Web GUI `http://127.0.0.1:63637`
- 插件以 `link:D:/工作区2/dsh-grilling-plugin` 安装在 `C:\Users\Administrator\.dsh\profiles\desktop`
- 状态文件：`C:\Users\Administrator\.dsh\plugin-data\dsh-grilling\state.json`

## 自动化测试

```powershell
node --check lib/index.js
node --check lib/client.js
node --test test/plugin.test.mjs
```

结果：语法检查通过；12 项测试全部通过（pass 12 / fail 0）。

新增/更新的用例覆盖：

- 三层优先级：全局默认 → 单会话 `override: on|off|skill` → 子代理隔离；
- `gateScope=grilling`（默认）只对 `grilling` 生效，`gateScope=all` 对所有已启用模式生效，关闭模式后不启用门禁；
- 硬门禁在 `grilling_submit_plan` 批准前拒绝变更类工具，批准后解锁，下一条用户消息重新上锁；
- `optionsLanguage`（`auto` / `zh` / `en`）持久化与非法值拒绝；
- `summaryConfirm=false` 时在 `grilling` 模式提示词中追加「总结确认已关闭」覆盖提示，`floatingBallEnabled` 持久化且默认均为 `true`；
- 客户端脚本注册 `conversation.input.dock`、`settings.section`、`settings.section.icon` 插槽并注入样式。
- **纯插件约束（3.0.0）**：仓库不存在 `lib/skill` 及任何 `SKILL.md`，Host 不再解析或注册技能；没有任何技能 provider 时插件仍可加载、`/grilling/api/skills` 返回空列表且不伪造 `grilling` 条目，开启默认技能返回 `404 skill_not_found` / `409 skill_unavailable`；安装外部 `grilling` provider 后列表只显示真实来源，能正常注入正文并启用硬门禁。

## 纯插件改造与重载验证（3.0.0）

1. 删除 `lib/skill/SKILL.md` 与 `lib/skill/original/SKILL.md`，整个仓库不再包含任何 `SKILL.md`。
2. Host 的 `parseSkillDocument`、`SKILL_FILE`、`builtinDefinition`、`syncRuntimeSkill` 及 `ctx.skills.register()` 调用全部移除；`loadSkill` 统一走 `ctx.skills.get()`，`/grilling/api/skills` 只返回 `ctx.skills.list()` 的真实结果。
3. 默认技能名保留 `grilling`（向后兼容旧 `state.json`）。在装有外部 `grilling` 技能的环境里，通过插件管理器禁用再启用 `include:dsh-grilling` 重载成功，系统提示立即重新注入外部 `grilling` 的完整正文与硬门禁说明，证明技能来自宿主注册表而非插件自带文件。
4. `package.json` 版本升至 `3.0.0`，补齐 `repository` / `homepage` / `bugs` 指向 GitHub 仓库；README 与本文档同步更新。

## 真机界面验证

1. **设置页**：左下角头像 →「设置」→「先问后做 · Ask First」正常打开；全局默认值区域显示默认开启、默认技能 `grilling`、门禁范围「仅先问后做模式（默认）」、选项语言「跟随界面 / 中文 / English」与技能列表。
2. **选项语言**：点「English」后插件控件与提示切为英文；点回「跟随界面」恢复中文，其他界面未受影响。
3. **全局默认开关**：将默认开启拨为关；其他会话/面板同步显示已关闭。
4. **默认技能点选**：通过无障碍单选按钮选择 `computer-use` 成功，随后切回 `grilling`；不是键盘输入。
5. **单会话覆盖**：悬浮面板拨动「本会话开关」后，当前会话出现「仅本会话临时覆盖」与「已开启」徽章；Host 在下一请求注入所选技能与门禁说明。
6. **恢复跟随全局**：点击「恢复跟随全局」后面板显示「跟随全局 / 已关闭」，系统提示撤销持久模式。
7. **门禁范围修复**：会话覆盖 `skill computer-use` 时发现旧逻辑错误地对非 `grilling` 技能也启用门禁；改为 `enabled && (gateScope === 'all' || effectiveSkill === 'grilling')` 后重载，系统只注入 `computer-use` 持久模式、不再附带硬门禁。
8. **悬浮球**：默认位置可见；点击展开面板。拖动到新位置后重载插件，位置保持不变。
9. **隐藏与恢复**：点击「隐藏悬浮球」后面板关闭、球消失、窗口右边缘出现小耳朵；点击耳朵球重新出现并展开面板。隐藏后重载插件仍保持隐藏，直到点击耳朵恢复。
10. **打开设置**：面板内「打开设置」通过 DSH 注册的 `settings.open` 命令打开设置，并自动点击「先问后做 · Ask First」导航，直接进入插件分区。
11. **已答气泡**：通过 `grill_round` 提出一轮真实问题并作答后，对话流中出现可折叠的「Grill 问答 · 已答」气泡，展开可见题干、选项、所选答案与自定义输入，并提供「复制」。计划确认卡相关注册随客户端加载，未在界面单独触发。
12. **左侧栏入口**：左侧功能列表末尾（「MCP连接器」之后、「更多」之前）出现火焰图标入口「先问后做」；点击后右侧主区域打开独立控制中心，显示当前会话状态（仅本会话临时覆盖 / 已开启）、本会话开关、会话技能下拉（跟随全局 grilling）、硬门禁状态（已批准，可执行）、恢复跟随全局与刷新列表，下方显示全局默认值、门禁范围、选项语言与技能列表。选中行高亮，点击不离开当前会话上下文。
13. **总结确认开关与警告弹窗**：设置页、左侧栏控制中心、右下角悬浮球面板均出现「总结确认」开关。从控制中心关闭时弹出「关闭总结确认？」警告弹窗；点「取消」设置不变，再次关闭并点「确认关闭」后 `state.json` 写入 `summaryConfirm:false`，系统提示注入「先问后做 · 总结确认已关闭」；从悬浮球面板关闭同样弹窗、确认后注入。重新开启（原本关闭时无需弹窗）后 `state.json` 恢复 `summaryConfirm:true`，覆盖提示立即撤销。真实设置页内开关同样生效。
14. **悬浮球总开关**：真实设置页与左侧栏控制中心均出现「悬浮球」开关。关闭后 `state.json` 写入 `floatingBallEnabled:false`，返回对话视图悬浮球不再显示；重新开启后写入 `true`，返回对话视图悬浮球恢复显示（`helpText="先问后做"` 按钮可见）。该行为区别于面板内的「隐藏悬浮球」（后者仅收进边缘耳朵）。
15. **客户端状态同步**：验证中曾发现主面板/悬浮球开关不反映真实状态，原因是客户端 `applyStatePayload` 未拷贝 `summaryConfirm` 与 `floatingBallEnabled`；补齐后重载，三处界面开关状态一致。

## 验证后状态

- 全局默认：`defaultEnabled=false`、`defaultSkill=grilling`、`gateScope=grilling`、`optionsLanguage=auto`、`summaryConfirm=true`、`floatingBallEnabled=true`（`state.json` 为 `version: 4`）。
- 当前会话覆盖：已恢复「跟随全局」。
- 悬浮球：总开关开启、可见，位置已持久化，设置弹窗与面板均已关闭。
- 测试过程中产生的临时覆盖与门禁状态均已清理，未残留测试数据。
