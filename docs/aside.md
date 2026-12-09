# 「题外话」（Aside）调研与轻量化实现方案

> **一句话结论**：这个功能不需要从零发明。DSH 生态里已有至少 8 个开源实现（`dsh-quick-explain`、`@michengai/dsh-btw`、`dsh-side-chat-plus`、`dsh-sidenote`、`dsh-side-branch` 等），分为三种架构：
> ① **宿主内存旁路线程**（不建 session、最轻）；② **fork 子代理 + caller delivery + 无工具**（继承上下文且不进主会话）；③ **只读分支 session**（完整上下文，但会留下会话记录）。
> 对「学习者提问、术语解释、发散追问」这一诉求，**①最贴合**（代表：`dsh-quick-explain`，MIT，DSH 0.2.1-rc.2）；若要「基于当前对话完整上下文」，**②最贴合**（代表：`@michengai/dsh-btw`，Apache-2.0，0.2.1-rc.2）。
> 但**现有插件的 UI 都不满足本轮新增的两条要求**（Turn 下便签 + Session 下折叠树）：btw 的气泡固定在输入框上方，quick-explain 是右缘 sheet。要满足这两条，需要自建（方案 A + 两组 UI 扩展点），约 900–1,300 行、零 DSH core 改动；本文给出落点、数据模型、线框与骨架。

- 调研时间：2026-10-23
- 目标 DSH 版本：`@deepseek-ai/dsh@0.2.1-rc.2`（本机安装版本）
- 相关目录：`docs/`、`engines/`、`client/remote-hosts-ui/`

---

## 0. TL;DR：先选路线

| 你的目标 | 建议做法 | 代价 |
|---|---|---|
| 立刻想用「选中文字 → 解释 → 可追问 → 不污染主会话」 | 安装 **`dsh-quick-explain`**（MIT，DSH 0.2.1-rc.2） | 0 开发；上下文只有选区+邻段；答案是右缘 sheet，**不在 turn 下** |
| 想要「基于当前对话完整上下文」的旁问（一次性气泡） | 安装 **`@michengai/dsh-btw`**（Apache-2.0，`/btw` 命令） | 0 开发；一次性、无追问线程；气泡**固定在输入框上方**，不锚 turn |
| 想要「完整上下文 + 多轮追问 + 右侧面板」 | 安装 `dsh-side-chat-plus` / `@flyer103/dsh-side-chat`，或自建（方案 B） | 中；会留下（隐藏的）会话记录，且无公开删除 API |
| 想要 **Turn 下便签 + Session 下折叠树**（本轮新增要求） | 自建 `aside` 引擎 + 两组 UI 扩展点（方案 A+），约 1.5–2.5 天 | 900–1,300 行；现有插件都不满足这两条 UI，需要自研/二次开发 |
| 想把能力**做进 dsh-science**（模型、成本、UI、与科研流程联动可控） | 同上，且可复用 dsh-science 的 sidecar/主题/侧栏注入设施 | 同上；需接受「旁路调用不写 session log」的合规张力（见 §4.5） |
| 想把它做成 DSH 平台级能力（任意插件可复用、严格合规） | 给 `SessionHeader` 增加 `hidden`/`ephemeral` 语义 + 列表过滤（方案 C） | 大；session format 版本升级 + 6 个包联动，不建议首版 |

---

## 1. 问题定义与验收标准

### 1.1 场景

用户在长会话中遇到不熟悉的术语/概念/小疑问，希望：

1. **就地解释**：围绕当前会话里出现的词、句、代码片段发问（"这个 SNP 指什么？""为什么这里要做批次校正？"）；
2. **延伸与发散**：追问、举例、换角度解释；
3. **不污染主会话**：问答不进入主会话的 Session log、不进入模型上下文、不改变下一次请求 payload；
4. **不管理会话**：不为每个小问题产生一个可见的 session（"同类 session 太多"是核心痛点）。

### 1.2 验收标准（建议作为实现/选型的硬指标）

| # | 标准 | 验证方式 |
|---|---|---|
| 1 | 主会话 transcript 字节不变 | 提问前后对比主会话 log；模型请求 payload diff 为空 |
| 2 | 不打断主 agent | 主会话运行中也能提问；旁问不投递 steer/queue 到主会话 |
| 3 | 不新增可见会话 | 左侧栏/最近列表不出现 aside 条目（子代理会话天然不显示） |
| 4 | 可追问、可关闭、可丢弃 | 面板内多轮；关闭后资源释放；无"僵尸"条目 |
| 5 | 成本可控 | 小问题用轻模型/短上下文；有 token 上限与超时 |
| 6 | 不执行副作用 | 只读；不写文件、不跑命令（纯解释型） |

### 1.3 本轮新增的两条 UI 要求

| # | 要求 | 验收方式 |
|---|---|---|
| U1 | 题外话在**主 session 的对应 turn 下**呈现（悬浮话框 / 便签风格），而不是脱离对话的通用面板 | 在 turn 收尾正文后渲染便签；便签归属的 turn 与选区/提问位置一致；卷动、分页后位置正确 |
| U2 | 题外话可在 **session 下折叠成树**，快速回顾相关追问 | 左栏 session 行下出现「题外话 (N)」折叠树；按 turn 分组；点击可展开 Q/A 或定位回原 turn |

> 现有实现均不满足 U1+U2：`dsh-quick-explain` 是右缘 sheet，`@michengai/dsh-btw` 的独立气泡固定在输入框上方；`dsh-side-*` 系列有自己的侧栏面板/抽屉，也不做"turn 下便签 + session 下树"。因此这两条是自建的核心动机。

> 现有 DSH「分支到新会话」满足 1、2、4，但不满足 3（会新开可见 session，且继承完整 agent 能力与工具），也不满足 5（完整上下文 + 完整 agent 对小问题偏重）——这正是本需求的由来。

---

## 2. 已有开源实现（重点：DSH 生态）

### 2.1 DSH 生态（npm 实测，2026-10-23）

以下版本/许可证/兼容性均来自 `npm view` / 包内 `package.json` 与 README：

| # | 包 | 许可 | 最新版 | 形态 | 上下文 | 是否写主会话 | 追问 | 流式 | DSH 兼容 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | [`dsh-quick-explain`](https://www.npmjs.com/package/dsh-quick-explain) | MIT | 1.0.9（10-21） | 选中文字 → 💡 Explain 浮标 → 右缘 sheet；宿主内存线程，350ms 轮询 | 选区 + 所在段落（≤2k） | **否**（零 session 事件、零 log） | 是（线程内，≤12 条） | 轮询渐进显示 | **0.2.1-rc.2** ✅ |
| 2 | [`@michengai/dsh-btw`](https://www.npmjs.com/package/@michengai/dsh-btw) | Apache-2.0 | 1.0.4（10-22） | `/btw 问题` → 输入框上方独立气泡；fork 子代理 + `delivery:'caller'` + 无工具 | 主会话**已完成**轮次全量 | 否（答案不进主 transcript） | 否（每条独立气泡） | 否（整段返回后渲染） | 0.2.0-rc.1 ~ 0.2.1-rc.2 ✅（有 host 版本门禁） |
| 3 | [`dsh-side-chat-plus`](https://www.npmjs.com/package/dsh-side-chat-plus) | MIT | 0.5.0（10-17） | 每 session 一个右侧面板；**隐藏的普通 session**，继承模型/effort/权限，可切 lookup | 完整上下文（fork） | 否（答案不回主会话） | 是 | 是 | ≥0.2.1-rc.1 ✅ |
| 4 | [`@flyer103/dsh-side-chat`](https://www.npmjs.com/package/@flyer103/dsh-side-chat) | MIT | 0.6.0（10-21） | 侧边对话，**可真的改文件**，不污染主 transcript | 完整上下文 | 否 | 是 | 是 | 未声明 peer，需自测 |
| 5 | [`dsh-sidenote`](https://www.npmjs.com/package/dsh-sidenote) | MIT | 0.6.4（10-22） | 划选注释、侧边追问，**可把结论带回主任务** | 完整上下文 | 默认否；回灌时显式写入 | 是 | 是 | `=0.2.1-rc.2` ✅ |
| 6 | [`dsh-side-branch`](https://www.npmjs.com/package/dsh-side-branch) | MIT | 0.2.0（09-26） | 右侧栏只读**分支 session**；每轮从主会话最新已结算前缀重建 + 重放自身问答 | 完整（含工具调用结果） | 否（不写回父会话） | 是 | 是（含 reasoning） | 标称 0.1.5/0.1.7，**0.2.1 需自测** ⚠️ |
| 7 | [`@lukeknow0/dsh-side-chat`](https://www.npmjs.com/package/@lukeknow0/dsh-side-chat) | MIT | 0.4.0（08-22） | 隐藏只读子 agent + 抽屉；Typert remote + 220/700ms 轮询 | 最新 completed `turn/end` 前缀 | 否 | 是 | 轮询 | `<0.2.0`，**不兼容当前版本** ❌ |
| 8 | [`dsh-side-chat`](https://www.npmjs.com/package/dsh-side-chat) | MIT | 0.1.2（08-15） | 并行侧边 agent 会话，**摘要带回主对话** | 完整 | 是（摘要回主） | 是 | 是 | 老版本，需自测 |
| 9 | [`dsh-side-chat-plus-plus`](https://www.npmjs.com/package/dsh-side-chat-plus-plus) | MIT | 0.1.4（08-29） | 上面 #3 的客户端重写 fork | 完整 | 否 | 是 | 是 | 需自测 |

> 注：`dsh-side-branch` 的 README 自述"调研过 DSH 生态里 14 个 side-chat/bubble 插件"，说明这是一个已经"卷"过的细分方向；上表只列可核实、有独立机制文档的。

### 2.2 DSH 之外的直接先例

| 特性 | 项目 | 机制 | 主上下文污染 | 可借鉴点 |
|---|---|---|---|---|
| **Side chats**（`/side`、选中后可"Ask in Side Chat"、快捷键） | Cursor（专有） | 父会话历史作为**隐藏参考上下文**注入子线程；子线程有独立可见记录；`@` 提及可把子线程内容拉回主线；关闭=归档 | 否 | 入口三件套；隐藏父上下文；显式回灌；关闭≠删除 |
| `/side` + 侧栏 tab | [pi-side](https://www.npmjs.com/package/@luan.sh/pi-side)（MIT） | 子 `pi` 进程，启动时**复制**父会话模型可见历史 + 一条隐藏边界消息 | 否 | 子进程隔离；边界提示（"以下历史仅供参考"） |
| `/aside` 新 pane fork | herdr-aside（MIT） | 新 pane 里 `pi --fork`，创建时继承、之后独立 | 否 | pane 级隔离 |
| 子代理 / subagents | Claude Code、Gemini CLI、Roo Code、opencode | 独立 context window；但**最终报告/摘要回到父** | **是（部分）** | 说明"子代理"解决的是省 token，不是"题外话" |
| `/ask` 模式 | aider | 只是换 AskCoder prompt，历史**双向继承** | **是** | 反例：看起来像旁问，实际污染 |
| Fork conversation / 分支 | LibreChat、LobeChat | 复制消息为**新会话** | 否（但新增会话） | 与 DSH「分支」同类 |
| Temporary chat | ChatGPT、Open WebUI | 整个会话临时化，不落历史 | 是（同会话内仍是主上下文） | 只解决"不留痕"，不解决"旁路" |

### 2.3 三种架构范式（关键结论）

| 维度 | A. 宿主内存旁路线程 | B. fork 子代理（caller delivery + 无工具） | C. 只读分支 session |
|---|---|---|---|
| 代表 | `dsh-quick-explain`、`dsh-btw`(部分) | `dsh-btw` | `dsh-side-branch`、`dsh-side-chat`、`dsh-side-chat-plus` |
| 上下文保真 | 低（选区+邻段/最近 N 轮） | 高（主会话已完成轮次全量） | 高（完整前缀，可含工具结果） |
| 成本/延迟 | 最低 | 中（继承上下文的输入 token；前缀缓存可命中） | 高（每轮重建/重 fork 或复用分支） |
| 主会话写入 | 无 | 无（`delivery:'caller'` 不发 completion notice） | 无（不写回父会话） |
| 会话残留 | **零**（内存/自有存储） | 子会话（`origin:'subagent'`，侧栏不显示；受"无删除 API"限制） | 分支 session（需归档隐藏；新版本归档会被 `ArchivedSessionGate` 挡住运行） |
| 代码量 | ~400–800 行 | ~600–1200 行（guard/生命周期复杂） | 2000+ 行（重建、重放、缓存、归档 hack） |
| 合规性 | 有张力（旁路请求不在 session log，见 §4.5） | 天然合规（子会话自己的 log 即重建依据） | 天然合规 |
| 适合 | 术语解释、学习型提问 | 需要"基于完整对话"的一次性旁问 | 深聊、要看工具结果、要跑只读工具 |

**结论**：用户描述的"学习者掌握概念、发散追问、不污染主会话、不想要 session 管理"——**A 是语义最贴的形态**；如果答案质量依赖完整对话上下文，则用 **B**；C 适合"深度旁支"，但不是"轻量题外话"。

---

## 3. DSH 实现能力盘点（0.2.1-rc.2）

### 3.1 做 A/B 两档都需要的 API

| 能力 | API / 包 | 说明 |
|---|---|---|
| 旁路模型调用 | `ctx.llm.stream({ provider, model, system, messages, maxTokens, reasoningEffort, sessionId, signal })`（`@deepseek-ai/dsh-llm`） | 与 agent loop 同一条官方通路；chunk 含 `text-delta`，末尾 `finish`（**必须检查 `finish.reason`**，失败只在这里报）。`sessionId` 决定 provider 的会话头：pi-ai 只在它存在时写 `x-opencode-session`，opencode-go 缺这个头直接 `HTTP 400 MissingSessionID` |
| 组装/重放消息 | `BlockAssembler`、`createUserMessage`、`createAssistantMessage`（`@deepseek-ai/dsh-llm`） | 保留 reasoning block 与 `replayState`，否则带 thinking 的路由追问会空回复 |
| 默认模型 | `ctx.agentDefaultModel.currentSelection()` | 返回 `{ provider, model, reasoningEffort? }`；也可在插件 Config 显式指定轻模型 |
| 浏览器精确路由 | `ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch })` | 挂在共享 `/api` 上，自动带浏览器认证；`dsh-quick-explain` 的 `/api/quick-explain` 即此 |
| 或 webServer 前缀路由 | `ctx.webServer.register({ kind: 'prefix', path, handler })` | 本仓库 `engines/sidebar-ui.mjs` 已有同款用法；SSE 需自己做 Origin 校验（`engines/http-guard.mjs`） |
| 客户端模块 | `window.__ModuleLoader__.load({ id, factory })` + `ctx.slots.inject(...)` | 纯 JS 即可，无构建也能跑；React 来自模块表 |
| 浮层/面板 | 客户端 slot `shell.overlay`（`dsh-quick-explain` 用它画右缘 sheet） | 任意 React 内容；主题 token 自动跟随明暗 |
| 回合操作行入口 | `conversation.chat.assistant-actions`（list，session 作用域；`inject: (sessionId)=>...`） | 与「在新对话中分支」同排的图标位；`messageId` prop + `closest('[data-turn-tail]')` 拿 turn |
| 侧栏 tab | `ctx.sidebarRightTabs.register({ id, kind, patterns?, priority?, title, guide?, keepMounted? })`；body 注册 `sidebar.right.pane.tab`，`inject: (sessionId) => ...` | 想要"Dock 到右栏"而非浮层时用；body 可直接拿当前 `sessionId` |
| 斜杠命令 | `ctx.commands.register({ name, description, input, handler, recordInput: false })` | `dsh-btw` 的 `/btw` 即此；`recordInput:false` 避免把输入写进主会话 |
| 模型调用归属 | `GenerateOptions.purpose` 是封闭联合 `'compaction' \| 'session-title'` | **插件自定义调用没有 purpose 可填**，计量/`model-tier` 按普通调用计；只能在 Config 里锁轻模型 |

### 3.2 做 B（fork 子代理）额外需要

| 能力 | API | 说明 |
|---|---|---|
| 创建隔离子会话 | `ctx.subagents.startActivation({ provider: 'fork', label, childId, request: { parent, prompt }, delivery: 'caller', signal })` | `fork` provider 用父会话**最后一个 `turn/end`** 之前的事件做种子；`delivery:'caller'` 不向父会话发 completion notice；返回 `{ childId, result, dispose }` |
| 子 agent 收口 | 监听 `agent/created` → `agent.ctx.tools.restrict({ allow: [] })` + `agent.ctx.systemPrompt.section({...})` + `ctx.tools.guard(...)` 兜底 | `dsh-btw` 的完整做法：工具从 prompt 里也去掉 + 执行层 deny-by-default |
| 读取子会话文本 | 子会话事件 / `agent.session.deriveMessages()` | 用于面板展示与追问；也可直接轮询 child 的 session projection |

### 3.3 做 C（分支）会踩的约束

- `ctx.sessions.fork({ sessionId, atSeq?, increaseTitle?, onCreated? })` 会：复制 0..boundary 的精确前缀 + `session/end-seed` + 为未闭合 step/turn 补 `forked` 收尾；`ctx.agents.create` 创建子 agent（发布前取写句柄 ⇒ **一定持久化**）；`workspace.attachSession(childId)` ⇒ **会出现在左侧栏/项目下**，且是带 preset/工具的完整 agent。
- `SessionHeader` 只有 `origin?: 'subagent'` 这一种"隐藏"语义；**没有 hidden/ephemeral 字段**，且 header 字段是白名单校验的（多传会被丢弃）。`session.list` 会把 live session 也列出来；侧栏只是**客户端过滤** `origin === 'subagent'` 和归档集合。
- DSH ≥0.1.7 的 `ArchivedSessionGate` 会拒绝 archived session 的 `agent/pre-step`，所以"fork 后立刻 archive 来隐藏"会让分支**每轮都被 blocked**（`dsh-side-branch` 因此不得不在每轮前 un-archive、结束后再 archive）。
- **没有公开的 session 删除 API**（`dsh-side-chat`/`dsh-side-branch` 的 README 都明确写了这一点），所以 C 的"临时"只能做到"不显示"，不能做到"物理删除"。

---

## 4. 推荐方案（在 dsh-science 内落地）

### 4.1 选型

- **Phase 0（参考，不足以直接满足 U1/U2）**：可先装现成插件感受两种上下文策略：
  - 学习型/术语解释：`dsh-quick-explain`（选区→解释→追问，零 session 残留，MIT，0.2.1-rc.2）——但答案是右缘 sheet，不在 turn 下。
  - 需要完整对话上下文：`@michengai/dsh-btw`（`/btw`，fork 子代理 + 无工具，Apache-2.0）——但气泡固定在输入框上方，不锚 turn，也没有 session 下树。
  - 结论：它们验证了"不污染主会话"可行，但 **U1/U2 必须自建**（或在它们之上二次开发）。
- **Phase 1（推荐，做进 dsh-science）**：自建 `aside` 引擎，采用**方案 A（宿主 sidecar 旁路线程）+ 两组 UI 扩展点**。实现上可参考 MIT 的 `dsh-quick-explain` 的宿主/选区代码（保留 LICENSE 与版权声明；`@michengai/dsh-btw` 为 Apache-2.0，复用需保留 NOTICE），但 UI 必须新写：
  - U1：注册 `conversation.chat.turnTail`，在每轮收尾渲染便签；
  - U2：在 `sidebar.js` 的注入框架上，为 `[data-row-key="session:<id>"]` 行添加折叠树。
  - 理由：dsh-science 的用户是"科研/学习者"，问题以解释与发散为主；A 的延迟/成本最低，零 session 残留（sidecar 可物理删除），UI 与模型完全可控，还能接入 `dsh-model-tier` 的轻档模型与科研上下文（当前项目、假设、术语表）。
  - 若后续出现"必须基于完整对话"的需求，再给同一 UI 加一个"带上下文"开关，内部切到 B（fork 子代理），UI 不变。
- **不建议**：首版就做 C（平台级 hidden session）——需要 `SESSION_FORMAT_VERSION` 升级与 6+ 包联动；也不建议用"分支 + 归档"模拟，会被 `ArchivedSessionGate` 挡住。

### 4.2 方案 A 架构

```
浏览器（DSH Web / 桌面壳）                        宿主（Node / dsh 进程）
┌────────────────────────────────┐              ┌────────────────────────────────────┐
│ 会话 UI（Chat）                │              │ dsh-science/engines/aside.mjs      │
│  ├ 选区浮标「题外话」          │  POST /api/  │  ├ 线程表（进程内 + sidecar）       │
│  ├ 回合操作行「题外话」        │  dsh-science │  ├ ctx.llm.stream（轻模型，无工具） │
│  ├ Turn 下便签（turnTail seat）│  /aside      │  ├ 上下文打包（选区+邻段+可选近轮） │
│  └ 左栏 Session 下折叠树       │ ◄─────────── │  ├ 线程/轮次 CRUD（可物理删除）     │
│ client/…/src/aside.js + tree   │              │  └ $DSH_HOME/…/aside/<session>.json │
└────────────────────────────────┘              └────────────────────────────────────┘
                                                          │
                                                          ▼
                                              主会话 Session log：完全不写
```

- **不创建 session**：旁路线程不建 session；为支持"树状回顾"，线程写入 sidecar（`$DSH_HOME/dsh-science/aside/`），可整线程/整会话删除——这是与"隐藏 session"方案的关键差别（后者无公开删除 API）。
- **不执行工具**：`ctx.llm.stream` 请求里不带 tools；只做解释/追问。
- **不改主会话**：不 append 任何 session 事件、不调用 `agent.followup`、不投递 steer/queue。
- **UI 三面共用一份数据**：Turn 便签、左栏树、可选的右栏面板都读同一个 `asideStore`（按 session 缓存），互不重复请求。

### 4.3 UI 形态（对应新增的两条要求）

两条要求都落在 DSH 既有扩展点上，不需要改 core：

| 要求 | 落点 | 依据 |
|---|---|---|
| 对话在主 session 中、悬浮于对应 turn 下 / 便签风格 | **`conversation.chat.turnTail`**（list seat，session 作用域；props `{ turn, seq }`；`inject: (sessionId) => ...`） | ui-chat 在每轮收尾渲染该 seat；`dsh-client-ui-schedule` 已用它渲染 turn 卡片 |
| 折叠在 session 下的树状回顾 | 左栏 session 行 DOM 锚 **`[data-row-key="session:<id>"]`**（本仓库 `sidebar.js` 已有 MutationObserver 注入设施）；官方兜底 `sidebar.session.row.hover` seat | ui-workspace 的 session 行自带 `data-row-key`；本仓库侧栏增强已用同款语义锚 |
| 选区 → 定位到所属 turn | Chat 节点 DOM **`data-chat-turn`**（`closest('[data-chat-turn]')`） | ui-chat 渲染每个 flow 行时写入 |

#### 4.3.1 Turn 锚定的「便签」

```
┌─ 第 N 轮 assistant 回答 ─────────────────────────────────┐
│ ...正文...                                                │
│                                                           │
│   ╭─ 📌 题外话 · 3 条追问 ─────────────────  ⌄   ⋯  ╮    │
│   │ 引用：“batch effect” 是什么？                        │    │
│   │ “批次效应是不同批次引入的系统性偏差……”（最新回答）  │    │
│   │ [ 继续追问… ]                          [展开]        │    │
│   ╰───────────────────────────────────────────────────────╯    │
└───────────────────────────────────────────────────────────┘
```

- **渲染位置**：`conversation.chat.turnTail` 在每轮收尾的 assistant 文本之后、工具调用组之外渲染；便签紧跟该轮正文，左侧与正文对齐，宽度 `min(100%, 520px)`。turn 未完成时 `turnTail` 不出现，因此便签天然不会挂到进行中的轮次上。
- **便签视觉**：左侧 3px 强调色条 + `--dsw-alias-bg-layer-2` 底 + `--dsw-radius-lg` + 轻投影 + 📌/引号图形（纯 CSS/SVG，不旋转，避免虚拟滚动时抖动）。支持"便签 / 极简气泡"两种皮肤（Config 开关）。
- **折叠态**（默认）：引用首行（省略号）+ 最新一轮问题 + 最新回答首行（生成中显示 shimmer「正在思考…」）+ 追问计数徽标 + 时间。
- **展开态**：线程内 Q/A 列表（每轮可独立折叠，问题一行、回答轻量 Markdown）；底部追问输入框（⌘/Ctrl+Enter 发送）；操作：复制、删除、`在侧栏打开`、`升级为分支`（`ctx.sessions.fork`）。
- **一个 turn 多张便签**：竖向堆叠，最多显示 3 张，其余收进「还有 N 张」；同一 turn 的便签按创建时间排序。
- **交互细节**：点击便签展开/收起（状态按 thread 存 `localStorage`）；`⋯` 菜单含删除、复制引用、定位到选区原文；流式期间禁止重复发送。

**创建入口（v1 已实现两个；斜杠命令留作可选）**：

1. **回合操作行（主入口）**：注册 `conversation.chat.assistant-actions`，在每轮操作行（复制 / 👍 / 👎 / **在新对话中分支** 同排）放一个 💡 图标——点击直接锚定**该轮**；若该轮已有题外话，再点则聚焦/定位第一张便签（不重复创建）。有选区时自动引用选区。
2. **选区浮标（次要入口）**：选中 1–1200 字 → 浮标「💡 题外话」→ 点击后通过 `closest('[data-chat-turn]')` 锚定到选区所属 turn，自动带「选区 + 所在段落」；便签立刻出现并开始首轮回答。
3. **斜杠命令（可选，未实现）**：`/aside 问题`（`ctx.commands.register`，`recordInput:false`），同上。

#### 4.3.2 Session 行展开（v1.3：不再有独立「题外话 (N)」标题）

```
左侧栏
├─ 项目 A
│  ├─ ▸ 会话：单细胞分析（今天）        ← caret 由该行 leading 位渲染
│  │    │  ├─ 第4轮   batch effect 是什么？          → 导航 / 定位 便签
│  │    │  └─ 第9轮   FDR 和 Bonferroni 的区别？      → 导航 / 定位 便签
│  │    └─ ▸ 会话：另一个任务（今天）
│  └─ ▸ 子代理 (2)
```

- **展开开关就在 Session 行**：有题外话的 session 行 leading 位出现 `▸/▾` caret（原生行用官方 `sidebar.session.row.leading` seat；dsh-science 注入的置顶/最近行走 DOM 注入），不再单独渲染一行「题外话 (N)」标题。
- **展开即主题列表**：点 caret 后，session 行下直接列出每个题外话主题（`第N轮` 徽标 + 最新问题/引用预览），一行一条；再点收起。没有 Turn 分组标题/线程嵌套的额外层级。
- **挂载点**：每个**可见的** Session 行（原生工作区行、置顶行、最近行）都独立可展开；同一 session 出现在多处时每处都有 caret，与侧栏自身的重复展示一致；不可见（折叠/隐藏）的行跳过。
- **点击主题**：
  - 目标 session 不是当前主对话时，先 `ctx.get('uiWorkspace').openSession(sessionId)` 导航过去；
  - 优先定位 `[data-chat-turn="<turn>"]` → `scrollIntoView({ block:'center' })` 并展开/高亮对应便签；
  - 该轮未加载（历史分页）时，借主视图绑定的 `session.loadThrough(anchor.seq)` 加载后重试；
  - 定位失败时留在原地，不阻塞。
- **数据**：展开列表与 Turn 便签共用同一个 `asideStore`（来自 `/aside/list`，变更后刷新）；生成中的回答也会更新对应主题。
- **状态**：展开状态按 session 存 `localStorage`（`dsh-science.aside.tree.<sessionId>`）；题外话删空后 caret 与列表自动消失。
- **兼容**：`sidebar.session.row.leading` 只在行主状态 idle 时渲染（running 时该格显示状态点），此时 caret 暂时隐藏但已展开的列表保留；行 caret 失效时仍可通过回合操作行 💡 入口使用功能。
- **与侧栏增强共存**：沿用 `client/remote-hosts-ui/src/sidebar.js` 的 MutationObserver 恢复机制；原生行只借用官方 leading seat，不改行结构；注入行只插入一个 14px caret。

#### 4.3.3 数据模型（在 §4.6 基础上补充）

```json
{
  "schema": 1,
  "sessionId": "session-…",
  "threads": [{
    "id": "aside-…",
    "anchor": {
      "turn": "4",
      "seq": 128,
      "turnPreview": "batch effect 是什么？",
      "nodeKey": "assistant-…"
    },
    "quote": { "text": "batch effect", "context": "……选区所在段落……" },
    "rounds": [
      { "id": "r1", "question": "batch effect 是什么？", "answer": "…", "state": "done",
        "model": { "provider": "…", "model": "…" }, "createdAt": 0, "updatedAt": 0 },
      { "id": "r2", "question": "那 ComBat 怎么选参数？", "state": "thinking" }
    ],
    "createdAt": 0, "updatedAt": 0
  }]
}
```

- `anchor.seq` 可能创建时缺失（客户端拿不到 turn 的 seq），由便签组件首渲染时用 `turnTail` 的 `seq` prop 回填（`POST update`，幂等）。
- `anchor.turnPreview` 用于树的分组标题；创建时取选区所在段落首行或该 turn 的 prompt 预览（`turnOutline` 投影可用时优先）。
- 上限与回收：每 session ≤ 50 线程、每线程 ≤ 10 轮；线程/整会话可手动删除（自有 JSON 文件，可真正物理删除，这一点优于隐藏 session 方案）。
- 存储：`$DSH_HOME/dsh-science/aside/<sessionId>.json`，原子写 + 进程内互斥 + 损坏备份（复用 `engines/sidebar-ui.mjs` 的成熟模式）。

### 4.4 上下文打包策略（成本与质量的旋钮）

按"便宜→贵"三档，默认第 1 档，面板里可切换：

| 档位 | 内容 | 典型 token | 适用 |
|---|---|---|---|
| L1（默认） | 选区（≤1200 字）+ 所在段落/代码块（≤2000 字）+ 本轮追问 | 1–2k | 术语、报错、代码片段 |
| L2 | L1 + 最近 N（2–4）轮主会话消息文本（客户端从 chat store 读取后随请求上传） | 3–8k | "我们刚才说的 X 指什么" |
| L3（可选） | 宿主侧读主会话 `deriveMessages()` 或走 B 档 fork 子代理 | 10k+ | 深度旁支 |

**硬上限**：`maxQuoteChars=4000`、`maxContextChars=4000`、`maxHistoryTurns=12`、`maxAnswerTokens≈8000`、`timeout≈60s`；超限**拒绝**而不是静默截断（对齐 dsh-science 的 provenance 习惯：让用户知道发生了什么）。

> `maxAnswerTokens` 是**思考 + 正文共用**的输出预算（一次 `maxTokens` 传参）。推理模型默认 `reasoningEffort` 偏高时，思考会先吃掉预算：预算过小（旧默认 1600）会出现「思考没想完、正文为空、报 max-tokens 截断」。因此默认提高到 8000；若把 `model` 固定为轻档/非推理模型，可安全调回 1600~2000 以省成本。

### 4.5 合规性说明（重要，必须写进 PR/README）

DSH 有一条设计不变量：**model-visible ⟺ logged**（`dsh-llm` README："callers must keep every provider request's model-visible input reconstructable from the session log"）。title/compaction/web-search/translator 这些 loop 外调用，都会把**精确请求**写进 session log（如 `session/title-llm-request`、`plugin:translator/*`）。

方案 A 的旁路线程默认不在主 session log 里，**字面上与该不变量有张力**（运行时不做强制校验，但上游 review 会指出）。三种处理方式：

1. **插件自有存储记录精确请求**（推荐用于 dsh-science 插件形态）：每轮把 `{system, messages, model, caps, response}` 写进 `ctx.storageDomain` 或 `$DSH_HOME/dsh-science/aside/*.json`（可删、可审计），并在 README 声明"题外话不进入主会话日志，其请求记录在独立 sidecar"。这是社区插件 `dsh-quick-explain` 的事实做法（它连 sidecar 都没有，纯内存）。
2. **改用方案 B（fork 子代理）**：子会话自己的 log 就是重建依据，天然合规；代价是留下隐藏会话记录。
3. **明确接受并声明**：仅把 UI-only 展示内容留在客户端，任何喂给模型的文本仍走 sidecar 记录。

另注意：`GenerateOptions.purpose` 目前只有 `'compaction' | 'session-title'`，**插件调用没有 purpose 归属**，`dsh-model-tier` 这类按 purpose 路由的机制无法自动识别"这是题外话"。落地时在 Config 里显式锁轻模型（或后续给 core 增加 `purpose` 枚举，属小改动）。

### 4.6 最小实现骨架（方案 A）

Host（`engines/aside.mjs`，~250–350 行）：

```js
export const name = 'science-aside'
export const inject = ['llm', 'connection']            // connection.fetch 提供 /api 精确路由

const ROUTE = '/api/dsh-science/aside'
const threads = new Map()          // 运行期缓存：sessionId -> threads（权威副本在 sidecar JSON）
const inflight = new Map()         // roundId -> AbortController（只用于中止生成，不负责持久化）

function systemPrompt(locale) {
  return [
    'You are a private side-explainer inside a scientific AI assistant.',
    'The user highlighted a fragment of an ongoing session and opened a temporary side chat only to understand it.',
    'Explain what it means here, why it appears, and what it implies. Answer in the language of the fragment/question.',
    'Never continue the main task, never ask to resume it, never claim to have changed any project state.',
  ].join('\n')
}

export function apply(ctx, config = {}) {
  const model = () => config.model?.provider && config.model?.model
    ? config.model
    : ctx.get('agentDefaultModel')?.currentSelection?.()

  async function run(thread) {                         // 一轮：ctx.llm.stream + BlockAssembler
    thread.controller = new AbortController()
    thread.state = 'thinking'; thread.text = ''
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      ...model(), system: systemPrompt(), messages: thread.messages,
      maxTokens: config.maxTokens ?? 8000, signal: thread.controller.signal,
    })) {
      assembler.push(chunk)
      if (chunk.type === 'text-delta') thread.text += chunk.text
    }
    thread.messages.push(createAssistantMessage({
      content: assembler.blocks(),
      source: { ...model(), ...(assembler.replayState ? { replayState: assembler.replayState } : {}) },
    }))
    thread.state = 'done'
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE, methods: ['POST'], requestBody: 'buffered',
    fetch: async (req) => {
      const { endpoint, payload } = await req.json()
      // list(sessionId) / create({sessionId, anchor, quote, question})
      // ask({threadId, question}) / update({threadId, anchorSeq})
      // poll({roundId}) / delete({threadId}) / clear({sessionId})
      // 返回 { ok:true, value } / { ok:false, error }，错误一律 200
    },
  }), 'science-aside: route')

  ctx.effect(() => { const t = setInterval(sweep, 60_000); return () => { clearInterval(t); sweep(true) } }, 'science-aside: inflight')
}
```

Client（`client/remote-hosts-ui/src/aside.js` + `aside-tree.js`，合计 ~500–700 行）：

- **Turn 便签**（新要求 1）：注册 `conversation.chat.turnTail` 的 list 条目，从 `asideStore` 取当前 session 中 `anchor.turn === String(props.turn)` 的线程：

  ```js
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail',
    id: 'science-aside-turn-note',
    order: 30,
    locale: NS,
    inject: (sessionId) => ({ store: asideStore(ctx, sessionId) }),
  }, AsideTurnNote))
  // AsideTurnNote({ turn, seq }) → 折叠便签 / 展开线程 / 追问输入框
  // 首次渲染时把 seq 回填到 anchor（POST update，幂等）
  ```

- **选区浮标**：`window.getSelection()` + `getBoundingClientRect()`；`anchorNode.closest('[data-chat-turn]')` 得到目标 turn，`closest('[data-chat-node-key]')` 得到原文锚点；提交 `start { sessionId, anchor, quote, question }` → 轮询 `poll` 渐进渲染。
- **回合操作行**：`conversation.chat.assistant-actions` 注册 💡 图标（与「在新对话中分支」同排）；`closest('[data-turn-tail]')` 取该轮 turn，已有便签则定位、否则打开提问浮层。
- **左栏折叠树**（新要求 2）：`aside-tree.js` 沿用 `sidebar.js` 的 MutationObserver 注入框架，锚 `[data-row-key="session:<id>"]`，渲染 Session → Turn → Thread → Round 三层；点击"定位"用 `[data-chat-turn]` 命中/未命中时 `loadThrough(seq)`。
- i18n 走 `ctx.locale.register('aside', { zh, en })`；样式全部用 `--dsw-alias-*` 主题 token；不 import 任何 Harness client 包（见 `cordis-plugin-development` 的 practices）。
- "升级为分支"：`ctx.sessions.fork({ sessionId, increaseTitle: true }).then(id => ctx.uiWorkspace.openSession(id))`（复用现有分支能力，作为"深聊"逃生口）。

### 4.7 工作量与文件清单

| 文件 | 内容 | 预估 |
|---|---|---|
| `engines/aside.mjs` | 路由（list/create/ask/poll/close/update/delete/clear）、线程表 + sidecar、`ctx.llm.stream`、上下文裁剪、上限、错误码 | 300–400 行 |
| `client/remote-hosts-ui/src/aside.js` | `asideStore`、选区浮标、Turn 便签（turnTail）、追问输入、轮询、i18n、主题 | 400–550 行 |
| `client/remote-hosts-ui/src/aside-tree.js` | 左栏 session 行注入、三层折叠树、定位/loadThrough、折叠状态 | 200–300 行 |
| `scripts/build-client-bundle.mjs` | 把 `aside.js` / `aside-tree.js` 拼进现有 client bundle（改入口顺序） | 小 |
| `cordis.patch.yml` | 新增 `science-aside` 行（Config：model、caps、存储路径、皮肤） | 小 |
| `test/aside.test.mjs` | 宿主逻辑单测：fake `ctx.llm`、路由契约、上限/超时/删除；客户端纯函数（分组/锚点/树结构） | 中 |
| `docs/aside.md` | 本文件 + 用户文档（含合规声明） | 小 |

**合计约 900–1,300 行新代码 + 测试**，无 DSH core 改动；主要风险在左栏 DOM 注入的升级兼容性与 turn 定位（`loadThrough`/虚拟列表），模型侧仍是"一个轻模型 + 短上下文"。

### 4.8 备选方案 B（fork 子代理，完整上下文）

若确定要"基于完整对话"，用 B 替换 A 的宿主侧，UI 完全复用：

```js
const { childId } = await ctx.subagents.startActivation({
  provider: 'fork',
  label: 'aside',
  childId: randomUUID(),                       // 预留 id，便于挂 agent/created
  delivery: 'caller',                          // 不发 completion notice 给父会话
  signal,
  request: { parent: liveAgent, prompt: [{ type: 'text', text: question }] },
})
// agent/created 里：child.ctx.tools.restrict({ allow: [] }); child.ctx.tools.guard(denyAll);
//                  child.ctx.systemPrompt.section(persona)
// 面板：从子会话读取消息；关闭/TTL 时 activation.dispose()
```

要点：
- `fork` provider 只种入**最后一个 `turn/end` 之前**的内容；主会话正在跑的 turn 不可见（可配合选区手动引用）。
- 子会话 `origin:'subagent'` 不在侧栏显示，但**会持久化**（本机无公开删除 API），需要在文档中声明"隐藏但会留记录"。
- 需要"能跑只读工具"时，不能全禁工具；参考 `dsh-side-branch` 的做法：保留 prompt 中工具声明（保前缀缓存）+ `ctx.tools.guard` 执行层只放行 `read/glob/grep/web_search/web_fetch/lsp`；这会把代码量推到 1000+ 行。

---

## 5. 风险与开放问题

| 风险 | 说明 | 缓解 |
|---|---|---|
| 旁路调用与 `model-visible⟺logged` 的张力 | 方案 A 的请求不在 session log | 写 sidecar 精确记录；或改用方案 B；README 声明 |
| 子会话记录堆积（方案 B） | 无公开 session 删除 API；只能隐藏/归档 | 限制每 session 线程数 + TTL dispose；文档声明 |
| 完整上下文成本（方案 B/C） | fork 前缀可能几万 token；前缀缓存可用但并非免费 | 默认 A 档；B 档显式切换；显示 token 估算 |
| 流式传输 | `/api` 精确路由（quick-explain）用轮询；SSE 在桌面壳 `forwardWebRequest` 下是否逐块转发未验证 | MVP 用轮询；SSE 作为后续，先在桌面端实测 |
| Markdown 渲染 | 不允许 import Harness client 包；社区插件自己实现轻量渲染 | 只支持 bold/code/列表；或用纯文本 + 代码块 |
| 模型归因 | `purpose` 封闭，无法标成 `aside` | Config 显式轻模型；后续给 core 加 `purpose` 值（小改动） |
| 社区插件安全 | 这些插件以宿主权限运行（可读文件、调模型） | 安装前读源码/锁版本；优先 MIT/Apache-2.0 且近期维护的 |
| 交互误触 | 选区浮标在拖选/滚动时出现 | 参考 quick-explain：`mouseup`+`keyup`、滚动/Esc 收起、输入框内不触发 |
| Turn 定位 | 虚拟列表只挂载可见 turn；历史 turn 的便签/树定位需先 `loadThrough(seq)`；`seq` 可能创建时缺失 | 便签首渲染回填 `seq`；树定位失败时退化为树内只读展开；不阻塞主流程 |
| 便签影响滚动/分页 | 便签改变 turn 高度，可能影响 Chat 的滚动锚定与"跟随尾部" | 折叠态固定最大高度 + `contain: layout`；展开时暂停跟随；在 DSH 0.2.1 上验证滚动/分页 |
| 左栏 DOM 注入兼容 | `[data-row-key="session:<id>"]` 等语义锚随 DSH 升级可能变化 | 锚点常量集中、失效时静默降级为"官方 hover seat + 右栏树"；不阻塞原生侧栏 |
| 多窗口/多标签一致性 | 两个窗口同时编辑同一 session 的线程 | sidecar 写入用文件锁 + 版本号；客户端轮询/重连后刷新；冲突时后写覆盖并提示 |
| sidecar 与 session 生命周期 | 会话被归档/删除后，aside 文件成为孤儿 | 归档时保留（可回顾）；提供"清空本题外话"；启动时扫描孤儿文件但只报告不自动删 |
| 树性能 | 长会话 + 大量线程时 DOM 节点多 | 默认只渲染最近 20 条，展开更多；树按 session 懒构建；MutationObserver 合并刷新 |
| 选区跨 turn | 跨 turn 拖选时锚点不确定 | 以 `getRangeAt(0).commonAncestorContainer` 最近的 `[data-chat-turn]` 为准；跨 turn 时提示"将锚定到起始 turn" |

---

## 6. 结论与建议下一步

1. **不要从零设计**：DSH 生态已有 8+ 个实现，`dsh-quick-explain`（零 session 旁路线程）与 `@michengai/dsh-btw`（fork 子代理 + 无工具）分别覆盖"轻"与"全上下文"两端，且都与 0.2.1-rc.2 兼容；它们的宿主/上下文实现可以直接借鉴。
2. **但 U1/U2 没有现成实现**：btw 的气泡在输入框上方，quick-explain 是右缘 sheet，side-* 系列是独立面板/抽屉——"turn 下便签 + session 下树"需要自建。好消息是落点都是官方扩展点（`turnTail` seat、`[data-chat-turn]`、session 行语义锚），不需要改 DSH core。
3. **若做进 dsh-science**：方案 A + 两组 UI，约 900–1,300 行；数据模型 = Session → Turn → Thread → Round，sidecar 持久化（可物理删除）；上下文分 L1/L2/L3 三档；"升级为分支"复用 `ctx.sessions.fork`；旁路请求写 sidecar 以保证可审计。
4. **不建议首版做平台级 hidden session**（方案 C）：需要 session format 版本升级 + 多包过滤谓词联动，收益主要是"完整 agent 的隐藏旁支"，不符合"轻量题外话"的定位。

### 后续两步

- [ ] Phase 0（0.5 天）：装 `dsh-quick-explain` / `@michengai/dsh-btw` 体验上下文策略；同时在本机验证两个 UI 落点（`turnTail` 注入、`[data-row-key="session:*"]` 注入）在 0.2.1-rc.2 上可复现。
- [ ] Phase 1（1.5–2 天）：先做 `engines/aside.mjs` + 路由/数据契约测试；再接 U1（turnTail 便签）→ U2（左栏树）→ 入口（回合操作行 / 选区浮标）；用 `dsh-model-tier` 的轻档模型跑成本对比。

---

## 7. 本仓库落地状态（实现记录）

> 更新时间：2026-10-24。代码已落地并通过 headless 测试；**尚未在运行中的 GUI 做视觉验收**（客户端 bundle 与 `cordis.patch.yml` 变更需重启 DSH 宿主、刷新页面后生效）。

### 7.1 新增/修改文件

| 文件 | 角色 |
|---|---|
| `engines/aside.mjs` | 宿主引擎：`/dsh-science/aside/*` 前缀路由、sidecar 读写、`ctx.llm.stream` 独立调用、轮询状态、上限/超时/来源校验 |
| `client/remote-hosts-ui/src/aside.js` | 客户端：每会话 store、选区浮标、Turn 便签（`conversation.chat.turnTail`）、追问输入、回合操作行 💡 入口（`conversation.chat.assistant-actions`） |
| `client/remote-hosts-ui/src/aside-tree.js` | 客户端：左栏 session 行下的折叠树（Session → Turn → Thread → Round）、定位/`loadThrough` |
| `client/remote-hosts-ui/src/index.js` | 挂载 `applyAside` / `applyAsideTree`，导出 `_asideTest` |
| `client/remote-hosts-ui/lib/client.js` | 由 `scripts/build-client-bundle.mjs` 重新生成的 bundle |
| `scripts/build-client-bundle.mjs` | 拼接顺序加入 `aside.js` / `aside-tree.js` |
| `cordis.patch.yml` | 新增 bundle-only 行 `science-aside`（含上限配置） |
| `test/aside.test.mjs` | 41 项 headless 测试（宿主 + bundle + seat 注册） |
| `package.json` / `test/verify-bundle.sh` | 测试门禁与真实 DSH 组合检查行 |

### 7.2 已验证（headless）

- `npm test`：**全绿（EXIT 0）**；其中 `node test/aside.test.mjs` 60 项通过（create/poll/list/ask/update/delete/clear、锚点回填、上限、损坏备份、405/403/404、dispose 中止、bundle 与 seat 注册）。
- `node scripts/smoke-test.mjs`：239 项通过（含既有引擎/侧栏/路线图回归）。
- `node scripts/build-client-bundle.mjs --check`、`node scripts/build-preset-bundles.mjs --check`：bundle 与源码哈希一致。
- `node test/sidebar-client.test.mjs`、`node test/sidebar-ui.test.mjs`：既有客户端/侧栏回归通过。

### 7.3 启用方式

该行是 **bundle-only**（不进 agent preset）：重启 DSH 宿主（让 `cordis.patch.yml` 生效）→ 刷新页面（让新 client bundle 生效）。本机 `~/.dsh/profiles/desktop/node_modules/dsh-science` 是指向本仓库的 symlink，因此重启桌面端即可加载本次改动，无需重新安装。建议在 patch 的 `science-aside` 行显式指定轻档模型（留空回落全局默认）：

```yaml
- id: science-aside
  name: dsh-science/engines/aside.mjs
  config:
    model: { provider: zai-coding-cn, model: glm-5.3 }
    maxThreadsPerSession: 50
    maxRoundsPerThread: 10
    maxAnswerTokens: 8000
    maxConcurrent: 3
```

> 桌面 profile 的 `cordis.patch.yml` 也可以只覆盖其中一项（同一 id 定向覆盖），但 loader patch 的 `config` 是**整体替换、不深合并**：只写 `config: { maxAnswerTokens: 8000 }` 时，其余项回落到引擎默认值（50 / 10 / 3 / 4000 / 4000 / 120s，与 bundle 行一致，不会退化）。

想省成本可同时把模型钉在低思考档（`reasoningEffort` 只在目标模型声明支持时才转发）：

```yaml
- id: science-aside
  config:
    maxAnswerTokens: 8000
    model: { provider: deepseek-account, model: deepseek-flash, reasoningEffort: low }
```

### 7.4 GUI 验收清单（待人工）

- [ ] 选中消息文本 → 出现「💡 题外话」→ 便签出现在**该选区所属 turn** 的收尾正文下方；
- [ ] 折叠/展开便签、追问、复制、删除、升级为分支；
- [ ] 每轮操作行（复制 / 👍 / 👎 / 分支 同排）的 💡 入口：无选区时围绕该轮提问；该轮已有题外话时点击定位；
- [ ] 左栏 session 行下出现「题外话 (N)」；展开按 turn 分组；点击线程定位到便签（历史 turn 触发 `loadThrough`）；
- [ ] 刷新页面后线程仍在（sidecar）；删除/清空后树与便签消失；
- [ ] 主会话 Session log 无新增事件、下一次模型请求 payload 不变。

### 7.5 常见问题：发送时报「HTTP 405 / 题外话宿主引擎未加载」

这是**宿主进程没有重启**的典型症状，不是接口写错：

- 运行中的宿主在启动时读取 `cordis.patch.yml`；只刷新页面会重载 client bundle（所以新按钮/浮层会出现），但**不会**加载新增的 `science-aside` 行；
- 未注册路由时，POST `/dsh-science/aside/*` 落到 SPA fallback，返回非 JSON 的 **405**（GET 为 404），客户端于是只看到 `HTTP 405`；
- 验证：`curl -i -X POST http://127.0.0.1:<port>/dsh-science/aside/config` 应返回 `200` + JSON；若 405 则是宿主未加载；
- 解决：**完全退出并重开 DeepSeek Harness**（不是刷新页面），再刷新页面。本机 profile 的 `node_modules/dsh-science` 已指向本仓库，无需重装。

v1.1 起客户端会先探测 `/dsh-science/aside/config`：未加载时回合操作行的 💡 按钮显示为禁用态，tooltip 直接提示重开宿主；发送失败也会给出同样可操作的错误文案。

### 7.6 常见问题：左栏 session 行下没有「题外话」树

v1 首个版本有两个原因，均已修复：

- **summary 返回形状**：宿主 `/aside/summary` 返回数组 `[{sessionId,threads,updatedAt}]`，客户端曾按 `{sessions:[...]}` 解析 → 永远拿到空列表。现在 `asSummaryRows()` 同时接受数组与对象。
- **行锚点**：除原生 `[data-row-key="session:<id>"]` 外，也支持 dsh-science 侧栏增强注入的**置顶/最近行**（`[data-dshsci-session]`）；v1.3 起每个可见 Session 行都有展开 caret 与主题列表，不再有独立「题外话 (N)」标题。
- 若目标 session 只存在于未展开/被折叠的区域（且不在最近 20 条），树不会显示；展开对应工作区或把它放进最近即可。

### 7.7 v1 已知限制

- 流式展示用 450ms 轮询（未接 SSE；桌面壳转发行为待验证）；
- 回答按纯文本渲染（不解释 Markdown 标题/列表，只保留换行与行内代码）；
- 左栏树是 DOM 注入，DSH 升级可能使锚点失效（失效时树静默消失，不影响便签与问答）；
- `summary` 扫描 sidecar 目录最多 200 个会话文件；
- 没有独立的右侧栏全屏面板（便签内展开已覆盖追问）；
- 锚定依赖选区所在的 `[data-chat-turn]`；跨 turn 拖选以起始 turn 为准。
- **turnTail 的 owner prop `turn` 是 `TurnLocation`（Turn 对象），轮次号在 `turn.turn`**；直接用 `String(props.turn)` 会得到 `[object Object]`，导致便签被过滤掉（图标有计数、下方无内容）。客户端已封装 `asTurnId()` / `asThreadsForTurn()`，并有 `test/aside.test.mjs` 的 TurnLocation 回归用例。

### 7.8 下一步

- 人工 GUI 验收（§7.4）；
- 视需要把轮询换成 SSE（先验证桌面端 `forwardWebRequest` 是否逐块转发）；
- 若要「基于完整对话」再增加"带上下文"开关（内部切方案 B 的 fork 子代理，UI 不变）。

---

### 7.9 常见问题：题外话回复「模型没有返回内容」

v1.4 之前，只要默认模型是 opencode-go 路由，题外话**每一轮**都会在约 1 秒后显示
「（模型没有返回内容）」。两个缺陷叠加：

1. **请求缺网关会话头。** opencode-go 网关强制要求 `x-opencode-session`；pi-ai 只把
   `options.sessionId` 写进这个头（`@earendil-works/pi-ai/dist/providers/opencode-headers.js`），
   而题外话的旁路调用没有 agent loop 的 session，于是没带 `sessionId` → 网关回
   `HTTP 400 {"type":"MissingSessionID"}`。主对话有 session，所以只有题外话坏。
   （`deepseek-account` 等路由不需要这个头，所以早期会话里的题外话看起来是好的。）
2. **失败终态被丢弃。** 这类错误不会抛异常，而是以 `{ type:"finish", reason:{ kind:"error", failure } }`
   结束流；旧实现只累加 `text-delta`，把 `finish` 整个忽略，于是空文本被报成
   「模型没有返回内容」，真正的 provider 原因（400 / 鉴权 / 上下文超限…）全丢。

现行实现（`engines/aside.mjs`）：

- 每轮带**线程级伪 sessionId**（`aside:<threadId>`）：满足网关，且同一条题外话的追问
  共享亲和路由 / prompt cache；它不对应任何 DSH session，`llm/stream` 监听器查不到
  session 就直通，不会写主会话；
- 检查 `finish.reason`：`kind:"error"` 时把 `failure.code/message` 作为轮次错误返回
  （如「模型调用失败（PROVIDER_HTTP_400）：…MissingSessionID…」）；`kind:"max-tokens"`
  且正文为空时提示提高 `maxAnswerTokens`，并说明思考占了多少字符；
- `reasoningEffort` 只在目标模型声明支持时才转发（与 model-tier 同策略），避免
  「模型选择器留着 high、当前是轻档模型」导致 `UNSUPPORTED_REASONING_EFFORT` 硬失败。

排查手法：把同一句话直接用 curl 打到网关，带上/不带 `x-opencode-session` 各试一次，
即可区分「网关拒绝」与「模型真空回复」。修复后旧线程的 error 轮次不会自动重跑，点
「继续追问」再问一次即可。

### 7.10 常见问题：追问轮报「模型调用失败（UNKNOWN）：…reading 'replayState'」

**症状**：同一线程首轮正常，点「继续追问」后第二轮立即失败，错误文本是
`模型调用失败（UNKNOWN）：Cannot read properties of undefined (reading 'replayState')`。

**原因**：`dsh-llm` 的 `LlmRuntime.forAdapter()` 对每条 `role:"assistant"` 的请求消息
**直接**读 `message.source.replayState`（不做空值保护），因为 `AssistantMessage.source`
在类型上是必填的。题外话早期实现把历史回答拼成裸对象
`{role:"assistant", content:[{type:"text",text}]}`，没有 `source`，于是第二轮——
恰好是第一次把 assistant 历史发给模型的那轮——抛出 TypeError，又被 `finish.reason.kind="error"`
包成 `UNKNOWN`。首轮没有 assistant 历史，所以看起来「只有追问坏」。

**现行实现**：`buildMessages()` 给每条历史 assistant 消息补
`source: { kind:"model", provider, model }`，provider/model 取该轮 sidecar 里记录的
`round.model`（拿不到就退回本轮路由）。**不要**伪造 `replayState`：没有它表示
「不需要 provider 原生重放」，`validateReplay()` 见 `replayState === undefined` 即返回
`undefined`，适配器退化为纯文本投影，行为正确。回归用例见 `test/aside.test.mjs` §3
（按 `forAdapter` 的读法回放一轮追问）。

修复后同样**需要重启宿主**；旧线程里已失败的那轮不会自动重跑，点「继续追问」重发即可。

## 8. v2 演进：对照 Codex Side chat（P0 已落地）

| 能力 | Codex Side chat | 我们 v2 |
|---|---|---|
| 载体 | 右侧独立面板 + 独立 composer | **右侧栏「题外话」tab + composer**（P0） |
| 入口 | 会话菜单 New side chat、⌘⇧S | 会话行菜单「题外话 / 旁支」、⌘⇧S、便签「在旁支打开」（P0） |
| 粒度 | 会话级子线程 | 会话级线程，保留 turn 锚点/便签（P0） |
| 生命周期 | 临时，关闭即丢 | **默认 ephemeral（宿主内存，退出即弃）；「保留」写 sidecar**（P0） |
| 上下文 | 子线程 | 选区+邻段；L2/L3 与折叠摘要待做（P1） |
| 模型/effort | composer 可选 | 默认 config/全局；per-thread 选择待做（P1） |
| 流式 | 是 | 轮询 450ms；SSE + 停止待做（P1） |
| 多旁支 | 新开/切换 | tab 内线程 chips 切换（P0）；多 tab/未读状态待做（P1） |
| 管理/找回 | 关闭不可找回（社区 issue） | 左栏树 + 「保留」避免静默丢失（P0） |

**P0 已实现**：`engines/aside.mjs` 增加 `ephemeral/kept` 生命周期与 `keep` 端点、summary 合并内存线程；客户端新增 `aside-panel.js`（右栏 tab body、会话菜单项、⌘⇧S、线程切换/临时-保留标签），便签增加「在旁支打开」。

**P1/P2 待做**：上下文档位（最近 N 轮/折叠摘要）、模型/effort chip、SSE 流式与停止、composer parity（引用/文件）、升级为分支/插入主会话、SSE 桌面端验证。

---

## 附：参考

**DSH 包/文档**
- `@deepseek-ai/dsh-llm` — `ctx.llm.stream`、`BlockAssembler`、model-visible⟺logged 约定
- `@deepseek-ai/dsh-subagent` / `dsh-subagent-fork-in-process` — `startActivation`、fork 种子、`delivery: 'caller'`
- `@deepseek-ai/dsh-api-session-controller` — 客户端 `ctx.sessions.fork`、`session/list`、`origin: 'subagent'`
- `@deepseek-ai/dsh-client-ui-sidebar-right` — `ctx.sidebarRightTabs` / `sidebar.right.pane.tab`
- `@deepseek-ai/dsh-client-connection` — `ctx.connection.fetch` 精确 `/api` 路由
- `@deepseek-ai/dsh-session` / `dsh-session-persistence` — header 字段、fork、持久化边界
- `@deepseek-ai/dsh-client-ui-chat` / `dsh-client-ui-subagent` — 在右栏渲染任意 session 的 chat

**开源实现（npm / GitHub）**
- [dsh-quick-explain](https://github.com/JujiuYey/dsh-quick-explain) — MIT，选区→解释→追问，宿主内存线程
- [@michengai/dsh-btw](https://github.com/MichengAI/dsh-btw) — Apache-2.0，`/btw` + fork 子代理 + 无工具
- [dsh-side-branch](https://github.com/wucl12/dsh-side-branch) — MIT，只读分支会话，重建+前缀缓存
- [@lukeknow0/dsh-side-chat](https://github.com/Lukeknow0/dsh-side-chat) — MIT，隐藏只读子 agent + 抽屉
- [dsh-side-chat-plus](https://github.com/heartmove/dsh-side-chat) — MIT，隐藏普通 session + 侧栏面板
- [dsh-sidenote](https://github.com/g-yixuan/dsh-sidenote) — MIT，注释/旁问/结论回灌
- [@flyer103/dsh-side-chat](https://github.com/flyer103/dsh-side-chat) — MIT，可改文件的临时侧边对话
- [@luan.sh/pi-side](https://www.npmjs.com/package/@luan.sh/pi-side) — MIT，Pi 生态的 `/side`

**外部先例**
- Cursor Side chats：<https://cursor.com/help/ai-features/side-chats>
- aider `/ask`（反例，历史双向继承）：<https://aider.chat/docs/usage/commands.html>
- Roo Code `new_task`：<https://docs.roocode.com/advanced-usage/available-tools/new-task>
- Claude Code subagents：<https://docs.anthropic.com/en/docs/claude-code/sub-agents>
