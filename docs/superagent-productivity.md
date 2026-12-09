# dsh-superagent 研究与 dsh-science 生产力方案

> **一句话**：dsh-superagent 的价值不在「多了一个能写 PR 的 agent」，而在它把**「谁可以让我开工、我凭什么做、做到哪算完、什么时候该打扰人」**写成了一套可执行的域模型 + 授权矩阵 + 持久副作用队列；dsh-science 已经具备这套模型的**全部原料**（结构化状态、工件溯源、评审结论、作业注册表），缺的是把它们接成「事件 → 工单 → 执行 → 收件箱」的一条主动层。
>
> **三条结论**
> 1. **最该抄的不是代码，是 5 个判断**：注意力是唯一记账货币；授权凭据（Mandate）与派工（Assignment）分离；`observe` 是自主性的 dry-run；先存储后执行；面板只显示「需要人」的。
> 2. **dsh-science 的主动层不需要新发明**：`scientific-reviewer` 已经验证了「HOST 引擎 + turn 边界观察 + 独立 LLM + 落盘 + 工具尾部回传」这条模板；`ngs-run`/`remote-compute` 已经给出结构化的作业状态机；只缺一个**宿主侧常驻调度器 + 统一收件箱 + 工单**。
> 3. **可行性已实测**：目标版本 DSH `0.2.0-rc.2` 自带 `sessionController`（`create`/`prompt`/`resolveAgent`）、`workspaceRegistry`、`agents` 注册表与 inbox、`dsh-schedule` 服务——「宿主侧引擎不能创建/驱动会话」不成立，superagent 在 `0.2.1-alpha.2` 上跑的正是同一套 API。

本文是**调研 + 方案**，不含已合入代码。建议按 §9 的 M0 → M3 分期落地；M0（收件箱 + 定时器）约 3–5 人日，风险最低、当天可见收益。

---

## 0. 方法与证据边界

| 项 | 值 |
| --- | --- |
| 研究对象 | [`deepseek-ai/dsh-superagent-prototype`](https://github.com/deepseek-ai/dsh-superagent-prototype)，clone 于 `6337fc8`（2026-10-31）；`src/` 15,205 行 TS/TSX，`docs/` 2,516 行（000–008 + SETUP + prompts） |
| 阅读方式 | docs 000–008 全文 + 15 个 prompt 文件 + `src/core`、`src/app`、`src/executor`、`src/sources` 关键模块；三人并行只读，笔记见 `.research/notes/{superagent-design,superagent-code,science-surface}.md`（368 / 306 / 394 行） |
| 宿主快照 | dsh-science `v0.3.1`（当时的开发版本号，即随后以 `v0.2.1` 发布的那批改动），分支 `feat/sci-workbench` @ `4ae252f`；工作树含未提交的 NGS 运行卡片 WIP（`engines/ngs-{run,observation,run-ui}.mjs` 等）。本文把它当「进行中」，不当既有能力 |
| 版本 | 原型 peer 依赖 DSH `^0.2.1-alpha.2`；dsh-science 目标 `>=0.2.0-rc.2 <0.3.0`；本机安装 `0.2.0-rc.2` |
| 标注 | 引用写 `文件:行`（原型相对仓库根）或 `docs/00x §节`；未验证的推断标「推测」 |

原型自述（README L3–5）：研究原型、非官方产品、部分工程由 coding agent 完成、与论文 *Exploring Super-agent Design* 所述实现**不完全相同**、论文里有些设计**并未实现**。下文所有「它特别在哪」都限定在这个原型的实际代码内。

---

## 1. 它是什么，不是什么

**一句话**：一个挂在 DSH 上的**主动型 coding agent**——监听一个 GitHub 仓库（可选 Feishu），在有人按规则请求工作时开一张工单，用**独立 Session + 独立目录**执行，把结果回到原对话（例如一个 PR），并用 Web 面板告诉人「现在需要你做什么」。

| 它**不是** | 证据 |
| --- | --- |
| 不是聊天式助手：用户不发消息它也会工作（在规则允许时） | `docs/002 §Accept mode`：`observe`/`auto` 模式下推断候选可被接单 |
| 不是单会话 agent：主 Session 只路由，执行在 `worker-<ticketId>` 的独立 Session | `docs/003 §The Executor` |
| 不是「有权限就随便干」：所有工作都要一个可复核的 Mandate | `docs/002 §Strength`、`§Policy version` |
| 不是生产级软件：单仓库、单实例、无安全隔离、数据无删除 | `docs/006 §Permissions`、`docs/007 §Persistence` |

与普通 coding agent 的差异（这张表是全文的骨架）：

| 维度 | 普通 coding agent | dsh-superagent |
| --- | --- | --- |
| 触发 | 人发一条消息 | Source 事件 + 规则 + 两层研判（gate + assessment） |
| 授权 | 会话权限（approve/sandbox） | 不可变 `Mandate`：强度 + 范围 + 规则 + Policy 版本 |
| 工作单元 | 一次会话 | `Ticket`：可被交接、复活、多次派工，自带状态机 |
| 执行 | 同一会话 | 每 Ticket 一个 Session + 一个目录，槽位并发，人优先 |
| 交付 | 回复文本 | 结构化 Report（progress/ready/blocked/failed/dropped）+ Channel |
| 打扰人 | 随时提问 | 只在「结果可用 / 必须决策 / 确实做不成」时说话，一次一问 |
| 可靠性 | 进程内 | 持久 effect 队列 + outbox 回执 + 幂等键 + 崩溃恢复 |

---

## 2. 它特别在哪：12 条设计洞察

每条给出**机制 → 为什么重要 → 对科研 agent 的启示**。

### 2.1 注意力是唯一记账货币

`docs/000` 的原则只有一句：**「take as little human attention as possible, and give as much value as possible」**。由此推出：一条消息、一个通知、一个设置项、一个面板元素、一段文档都要**赚回**它消耗的注意力，否则删掉。全文没有 token/美元核算——**人的注意力是一等成本，模型 token 是二等**（只用字数/体积上限间接约束：聊天 100 词、路由备注 30 词、ack 100 词、prompt `promptMaxChars`）。

> **启示**：dsh-science 当前是「结果越多越好」的形态（56 个工具、5 个子系统、14 个技能）。主动层若沿用这套评价函数，会立刻变成噪音源。必须先定义「什么值得打断人」：只有 **可评审的工件 / 必须 PI 决策 / 确定做不成** 三类。

### 2.2 域模型少而硬：11 个概念 + 12 条「拒绝的概念」

核心域只有 Source、Trigger、Thread、Correlation、Channel、Policy、Eval、Mandate、Ticket、Assignment、Subscription（`docs/001 §Concepts`）。更有信息量的是 **Rejected concepts 表**（`docs/001 §Rejected concepts`，12 条），例如：

- 不引入 Principal/Membership，不跨 Source 映射身份——**人是 Trigger 的元数据**；
- 不在 Subscription 上做准入检查——**上下文分发不产生授权**；
- 没有 waiting/revoked Eval 状态——**需要等待的东西本身就是一个 Source**；
- Ticket 状态不跟随 DSH Session——**Ticket 可被交接、复活、多次执行**；
- Policy 变更不取消正在跑的 Ticket——**只投递变更，最终一致**；
- 「在等人」必须来自结构化字段，**不从报告自由文本推断**。

> **启示**：新子系统最贵的不是加概念，是**拒绝概念**。科研侧建议先写自己的「拒绝清单」（例如：不做 Principal 表、不做实验调度器、不做跨项目身份映射），再写实现。

### 2.3 授权凭据与派工分离：Mandate 比 Assignment 长寿

`Mandate` 是「凭什么做、能做多远」的不可变凭据，记录 Policy 版本、范围、强度、命中的规则、发起人身份。**Ticket 结束不等于 Mandate 结束**：日后同一 Thread 上一句人话即可**零 Eval、零 Decision** 恢复同一授权（`docs/002 §Resume and stop`）。只有三个操作能改它：accept 创建、人的 stop 撤回、revalidation 失败撤销。

> **启示**：科研里「授权」天然长周期——一个课题批准后数周内多次续做、换人执行、补实验。把「课题/数据/经费授权」做成凭据、把「这次跑什么」做成派工，比每次重新审批更贴近真实工作流。

### 2.4 二维授权矩阵：strength × mode，`observe` 是自主性的 dry-run

- **强度**：`explicit`（名单内的人明确请求）/ `inferred`（推断候选，如 bot、未点名消息）；
- **模式**：`off` / `observe`（默认，正判定记为 "would accept"，**不执行**）/ `auto`。

两者构成 2×3 矩阵，而不是单一「允许/不允许」。新部署默认 `observe`，运维看过「它本来会做什么」之后再开 `auto`（`docs/002 §Accept mode`、`SETUP.md §Plan`）。

> **启示**：这是 dsh-science 最该抄的一条产品决策。科研 agent 的自主性应当是**可预览的**：先记录「我本可以开这个实验」，人确认模式无误后再放行。

### 2.5 两层 Eval：确定性 gate + 模型研判

`gate` 是纯规则（谁、在哪个范围、什么强度），`assessment` 才是模型判断（是否值得接、命中哪条规则）。**判定对象是「一批 Trigger + 该 Thread 上所有 Ticket（含已结束）」**，Eval 本身无状态（`docs/001 §Concepts`、`docs/002 §Two paths`）。模型的输出被 `assessmentOutcome` 再校验一次（必须对每条启用规则给出判断、必须有匹配规则），防止模型越权。

> **启示**：科研场景的 gate 可以更硬——因为「谁能发起什么」通常有制度（PI 批准课题、学生只能跑已批准实验、临床数据不外传）。不要把所有判断都交给模型。

### 2.6 Policy 版本化：变更投递 diff，不撤销

Policy 版本 = 规则 + 模式 + 各 Source 的授权部分。版本变化时：丢弃进行中的 Eval、重新入队 Trigger、给**受影响的**活 Ticket 投递 `policy-changed` Input（说明哪条规则变了/发起人不再有资格/主动工作不再被接受），但**不立即撤销** Mandate——恢复时再 revalidation（`docs/002 §Policy version`、`§Revalidation`）。

> **启示**：科研规则会变（数据合规、合作者进出、经费口径）。「不撤销、只通知 + 恢复时复核」避免了半成品工作，代价是最终一致——这正好适合长周期研究。

### 2.7 一 Ticket 一 Session 一目录；人恒有一个额外槽位

每个 Ticket 拿到 `worker-<ticketId>` Session 和独立目录（默认 `stateDir/work/<name>-<ticketId12>/`，prepare 命令常用 `git worktree`）。并发上限 `maxWorkers`（默认 3），但**人的消息或状态请求可以用额外一个槽**：「New work therefore cannot prevent a person from continuing an existing Ticket.」（`docs/003 §Concurrency`）worker 的前台 shell 命令 5 秒后转后台，好让它在下一步接收人的新消息。

> **启示**：科研执行器同样需要「人优先槽位」——PI 临时要看某个结果时，不能排在 5 个批处理后面。

### 2.8 结构化报告契约：state + human_action

worker 只能用 `orchestrator_report` 报告 `progress | ready | blocked | failed | dropped`（`waiting` 由执行器自动产生），问题必须走 `human_action` 结构化字段，出站消息按 purpose 各自准入（`result` 只允许在 ready/completed/merged/dropped 时发；`attention` 必须匹配当前问题原文）。禁止「问题 + ready」并存（`src/core/assignments.ts:102-109`、`src/core/replies.ts:36-92`）。

> **启示**：科研的「完成」定义不同（不是 PR merge，而是**可复现工件 + 评审通过 + 结论更新**）。但「结构化状态 + 结构化提问」的做法直接可用，而且能把 `research_findings` 的 `supported/refuted/inconclusive` 与 Ticket outcome 对齐。

### 2.9 先存储、后执行：durable effects + outbox + 幂等键

所有副作用（派工、投递、外发消息）先在事务里落 `effect` 表，提交后才执行；outbox 为每条出站消息存回执（幂等 id，`INSERT OR IGNORE`），同一 Ticket 同一会话的消息保序、失败退避（5s→300s）；幂等键统一为 `sha256(JSON)[0:32]`（`src/core/ids.ts:3-5`）。结果是 **crash、restart、pause 走同一套恢复路径**，而不是各自特判（`docs/003 §Failure and recovery`）。

> **启示**：dsh-science 已有 `core.mjs` 的 `withFileLock` + `writeJsonAtomic`，这是「先存储」的地基；缺的是**队列语义**（重试/退避/保序/幂等）。科研作业动辄数小时，崩溃恢复是一等需求。

### 2.10 提示词是配置对象：分层、版本、diff

8 步组装顺序（shared → role → 3 个团队段 → subscriptions/replies → dispatch|work → admission → handoff → 生成段 environment → **生成段 policy 永远最后**）；14 个可覆盖 part；覆盖记录 `base`（内建文本哈希），升级时标 **Default updated** 并给 diff，无覆盖的自动跟随新默认；每次 model request 读最新版（`docs/004 §Assembly and precedence`、`§Versions`）。

> **启示**：dsh-science 的 362 行 persona 单体是当前最大的「不可运营」点：改一句要动 yml → 重新生成 preset → 重启 DSH。拆 sections + 项目级覆盖（`<项目>/.dsh/prompts/*.md`）+ 版本 diff，是投入产出比最高的工程改造之一。

### 2.11 面板只显示「需要人」的：三问 + stage 表 + 健康即静默

打开面板按顺序回答三个问题：**现在需要我吗？系统健康吗？某件事的历史是什么？** Ticket 的 stage 由一张「首个匹配行生效」的表推导（person/delivery、person/answer、person/review、person/blocked|failed、working/queued、idle、working），标签说的是「在等谁、要什么」，不是内部状态码。健康态零空间，一次性网络错误不报警（`docs/005 §Principles`）。

> **启示**：dsh-science 的「科研工作台」是**项目状态总览**（静态聚合），不是**注意力队列**。二者不冲突，但主动层需要后者：一屏回答「我现在该做什么」。

### 2.12 文档与测试即设计约束

`tests/docs.spec.ts` 强制编号文档只链接更早文档、007 的模块表/测试表完整；`tests/model-surface.spec.ts` 用 size budget 检查「模型能看到的全部东西」（工具 schema、prompt、skill、input）；`tests/class-docs.spec.ts` 要求每个 class 有 JSDoc；`tests/cards.spec.ts` 逐文件检查「内置文本必须陈述的规则」。59 个 spec、约 921 个 `it`。

> **启示**：dsh-science 的 `smoke-test.mjs`（200+ 断言）已经是同类实践；主动层应照做——**新增引擎必须显式进 `smoke-test` / `runtime-probe` / `verify-bundle` 的清单**（`test/verify-bundle.sh` 是硬编码列表，不会被自动覆盖）。

### 补充三条（同样锋利）

- **控制反转**：follow-up 的归属权在 **worker**，主 Session 只能 stop，不能抢活（`followupOwners`，`src/core/model.ts:75-88`）。中心只做路由与授权，不做技术判断。
- **人不建模**：跨源身份是 prompt 文本；收益是核心域没有 Principal/Membership 表与身份同步问题。
- **示例只示格式**：prompt 里写「Examples describe format, not facts to claim without verification」——对抗 few-shot 被当成事实依据的经典失败模式（`prompts/team/communication.md`）。

---

## 3. 机制解剖

### 3.1 主流水线

```mermaid
flowchart LR
  S[Source<br/>GitHub / Feishu] -->|Trigger| T[Thread]
  T -->|batch| E[Eval<br/>gate + assessment]
  T -->|Subscription 扇出| K[Ticket]
  E -->|accept: Mandate| K
  E -->|ignore / unavailable| X[记录]
  P[Policy 变更] -->|policy-changed Input| K
  K -->|Assignment| W[Executor Session<br/>worker-ticket]
  W -->|Report: progress/ready/blocked/failed/dropped| K
  K -->|Channel| S
  K -->|attention| M[主 Session<br/>router]
  M -->|route: accept/attach/stop/ignore| K
```

驱动它的不是事件流，而是**每 2 秒一次的 pass**：`effects.kick()` + `engine.evaluateDue()`，pass 严格串行、并发请求合并（`src/app/passes.ts:28,56-68`）。「主动」= 轮询 + 持久 effect 队列，而不是 webhook 回调。

### 3.2 状态由存储事实推导

Ticket 的 stage 表（`docs/003 §Ticket stages`，首个匹配行生效）是整套系统「诚实状态」的核心：同一份存储事实只推导出一种标签，标签说「在等谁、要什么」。`person/*` = 不能继续，必须人；`idle` = 一轮结束但没有悬而未决的问题；`working` = 其余。

### 3.3 恢复语义（值得整段照搬的思路）

| 场景 | 处理 |
| --- | --- |
| 进程重启 | 运行中的 Assignment 以「host restarted」结束，新 Assignment 带 **recovery note**（先看目录/git/远端再决定是否重复外部动作）；已报告的不重跑 |
| 消息已投递未消费 | 启动时把 `readAt === null && deliveredTo === 旧 assignment` 的 Input 放回队首 |
| 评估超时 | 连续重排 2 次，第 3 次记 `unavailable`；`evals` health 报 1 小时内的未决项 |
| 暂停 | 停 dispatch/Eval/投递/回复，但 Source 继续记录、运行中的 turn 不打断；恢复后 deadline 顺延 |
| 出站失败 | 存回执、退避重试、同会话保序；只有「永久不可达」才 drop 并记原因 |

### 3.4 DSH 集成面

`src/index.ts:8` 注入 11 个服务：`agents`、`sessionController`、`sessionPersistence`、`workspaceRegistry`、`permissionPresets`、`tools`、`systemPrompt`、`skills`、`webServer`、`llm`、`subprocess`。关键用法：

- Session 创建：`sessionController.resolveAgent(id)` → 不存在则 `workspaceRegistry.create(cwd)` + `sessionController.create({sessionId, workspaceId, agentPreset})`（`src/app/sessions.ts:138-155`）；
- 提示词注入：`agent.ctx.systemPrompt.section({name, order: 9999, interpolate: false, text}, ...(master ? {complete:true} : {}))`（`sessions.ts:244-249`）；
- 工具注册/限制：`agent.ctx.tools.register({name, description, parameters: JSONSchema, output})`、`tools.restrict({allow})`、`tools.guard(noWait)`；
- 消息投递：`agent.steer` / `agent.followup` / `agent.inject`（不唤醒），用 `MessageId` 跨重启去重；
- 面板：`webServer.register({kind:'prefix', path:'/orchestrator/api'})`，只监听 `127.0.0.1` + 同源 header。

---

## 4. 原型的局限（哪些别抄）

| 局限 | 证据 | 对 dsh-science 的含义 |
| --- | --- | --- |
| **抽象泄漏**：通用模块硬编码 GitHub/Feishu（outbox 词数、links、resources、cards、pull 绑定、setup 字段） | `docs/007 §Source-specific dependencies` | 别急着做「万能 Source 插件协议」；先做 2–3 个结构化 Source（作业/评审/工件），再抽象 |
| **无删除**：trigger/decision/outbox/版本记录无界增长 | `docs/007 §Persistence` | 科研项目生命周期更长；从第一天就要有归档/清理策略 |
| **单仓库单部署**，不支持 GitHub Enterprise | `docs/006` | 科研团队多项目、多机；dsh-science 的工作台模型反而是优势 |
| **无安全隔离**：两个 preset 都是 `danger-full-access`，以操作者 OS 用户运行 | `docs/003`、`docs/006 §Permissions` | 科研涉临床/人类遗传数据，**不能**照搬；必须走沙箱 + 审批 + 数据授权 |
| **TS + zod + node:sqlite + 20 个 alpha peer 依赖** | `package.json` | 与 dsh-science「零依赖 mjs」冲突；只搬**模式**，不搬实现 |
| **面板重**（React 自定义 ModuleLoader、59 个 spec） | `src/client/`、`tsdown.config.ts` | 用 dsh-science 现成的 `settings.section` / `tool.call.toolview` 槽位即可 |
| **原型不等于论文**：部分设计未实现 | `README.md` L5 | 引用它时要区分「代码里有的」与「文章里说的」 |

---

## 5. dsh-science 现状与缺口

### 5.1 已有能力（可直接复用的原料）

| 能力 | 形态 | 为什么对主动层重要 |
| --- | --- | --- |
| `research-manifest.json` + `research_*` 8 工具 | 项目级状态机（阶段/假设/实验/发现/评审） | 天然的「工作项」来源与结论落点 |
| `artifact_*` 7 工具 | `artifacts/<name>/v<N>/` + SHA-256 + provenance + 索引 | 「结果可用」的**客观判据**（不是模型自称完成） |
| `scientific-reviewer` | HOST 引擎，turn 边界 + 磁盘 diff + 独立 LLM + `reviews/Rnn/` + gate | **免用户指令**的先例；主动层的模板 |
| `remote_*` 16 工具 | `$DSH_HOME/remotes/hosts.json`、`.dsh/remotes/jobs.json`，状态迁移表 | 长任务事件源（失败/完成/未拉取） |
| `ngs_*` 5 工具（WIP） | 计划校验和 + 原生审批 + `runs.json` + `Observation schema 1` + 卡片轮询 | 运行监控的现成状态机与 UI |
| `research_workbench` 5 工具 | 多项目聚合（阶段/假设/实验/工件/待评审/作业/最近活跃） | 「项目健康」Assessment 的现成输入 |
| `roadmap_*` 10 工具 | 节点版本 + 进度 + 泳道 + IO 契约 | 「计划」已有显式载体 |
| `core.mjs` | 文件锁 + 原子写 + 流式 sha256 + `makeTool` + 审计日志 | 「先存储后执行」的地基 |

### 5.2 缺口矩阵（对照 superagent 的 9 个部件）

| superagent 部件 | dsh-science 现状 | 差距 | 建议优先级 |
| --- | --- | --- | --- |
| Source（外部事件源） | 无；事件只来自用户消息或浏览器请求 | 缺作业/评审/工件/数据落地的事件化 | **P0** |
| Trigger（持久化 + 去重） | reviewer 的 `.reviewer/state.json` 快照是最简形态 | 无 id、无 thread、无 disposition | **P0**（轻量） |
| Gate / Assessment | reviewer 的 `detectTriggers` 是规则闸门；`gate: true` 是下游门禁 | 无「接不接这个活」的决策对象、无 Policy 版本 | P1 |
| Mandate | 无（只有主机白名单/审批） | 无「谁可发起什么」的凭据 | P1 |
| Ticket | 无；最接近的是 manifest 的 hypothesis/experiment + roadmap 节点 | 无工单状态机、无 outcome、无交接 | **P1** |
| Assignment / Executor | 只有 `subagent`（当前会话模型发起） | 宿主侧无程序化创建/驱动会话 | P1（API 已具备，见 §8） |
| Channel / Report | 只有「工具结果尾部待评审提醒」 | 无 outbox、无主动投递、无收件箱 | **P0**（收件箱） |
| Panel（attention queue） | 工作台是静态聚合；设置页 4 个面板 | 无「现在需要你」的优先队列 | **P0** |
| Effects / 恢复 | 无队列；锁 + 原子写已有 | 无重试/退避/保序/幂等 | P1 |

补充两个**结构性事实**（实测）：

1. **宿主引擎侧没有任何后台循环**：全仓 `setInterval` 只出现在浏览器客户端（`client/remote-hosts-ui/src/*.js`），`engines/` 里 0 个。`remote_status` 只在被调用时推进状态；NGS 卡片靠浏览器 2.5s 轮询「当心跳」。→ 主动层的第一块新地基是**宿主侧自调度定时器**。
2. **五道挂载/门禁互不覆盖**：`cordis.patch.yml` 行、`preset/agent.cordis.yml` + `build-preset-bundles --check`、`sync-engines.sh` 显式文件列表、`build-client-bundle --check`（单包单 bundle、顺序敏感）、`validate-presets`（逐行 schema + 提示词变量只允许 `provider`/`model`）。新引擎不会被既有测试自动覆盖（`test/verify-bundle.sh` 是硬编码清单）。

### 5.3 一个关键判断：科学事件源比 GitHub **更结构化**

superagent 的授权链复杂，很大程度是因为 GitHub 的事件（评论、CI、PR）语义模糊，必须靠模型研判 + 复杂 gate。**科研侧相反**：作业状态机（`running→succeeded/failed/killed`）、评审结论（`supported/refuted/inconclusive/needs-work`）、工件版本（`v1→v2` + SHA-256）、假设状态（`testing→supported`）都是**机器可判**的。

> 因此 dsh-science 的主动层可以做得**比 superagent 更硬、更省模型**：gate 用规则 + 状态机，只有「这件事值不值得开一个新工单」才交给模型（且可以先 `observe`）。这是本方案与「照搬 superagent」最大的不同。

---

## 6. 生产力机会

### 6.1 两类生产力，别混为一谈

| 类型 | 谁受益 | 具体表现 |
| --- | --- | --- |
| **科研生产力（P）** | 研究者 / PI / 团队 | 不用盯长任务；回来一屏知道先做什么；agent 能在夜间按规则推进；复现与审计成本下降；多人协作有授权边界 |
| **工程生产力（E）** | 插件维护者 | 提示词可分层/版本化；新增引擎有模板与门禁；状态可恢复；面板不必重写；测试即设计约束 |

下面按 **P0（1–2 周）/ P1（3–6 周）/ P2（长期）** 给出机会，每项含「场景 / 做法 / 改动面 / 工作量 / 验收」。

### 6.2 P0：三个低风险高收益切片

#### P0-1 研究收件箱 `science_inbox`（E+P，3–5 人日）

- **场景**：用户离开 3 小时，回来不知道先看什么。现在要逐个会话翻、去工作台页看数字、再点进项目。
- **做法**：新 HOST 引擎 `engines/science-inbox.mjs`（`inject: ["tools"]`，可选 `webServer`）。纯函数 `collectInbox(root)` 聚合 6 类信号，按「必须人 → 可推进 → 仅记录」排序：
  1. 待处理评审（`reviews/*/report.md` + `manifest.reviews`，verdict ∈ needs-work/refuted/inconclusive/pending）；
  2. 远程作业失败/取消/成功但未拉取（`.dsh/remotes/jobs.json`）；
  3. NGS 运行失败/成功未观测（`.dsh/ngs/runs.json`）；
  4. 假设停在 `testing` 超过 N 天无结论（`research-manifest.json`）；
  5. 项目停滞（`workbench.projectStatus` 的 `lastActive`）；
  6. 评审门禁开启且有未处置项（`.reviewer/gate`）。
- **落点**：`.dsh/inbox.json`（锁 + 原子写，复用 `core.mjs`）；工具 `science_inbox`（`list` / `refresh` / `ack`，结构化 JSON 输出）；工作台面板加「待我处理」区块（复用 `workbench-ui` 路由）。
- **改动面**：新引擎约 400 行 + `cordis.patch.yml` 1 行 + `smoke-test.mjs` 1 节 + `docs/science-inbox.md`。**不新增任何域概念**。
- **验收**：给定 fake 状态目录，`collectInbox` 返回稳定排序的 N 项；每项可点回源文件/工具；工作台数字与收件箱计数一致；无 `setInterval`（先纯工具调用，定时器放 P0-2）。
- **已做可行性 spike**（`.research/prototype/science-inbox.mjs`，约 170 行、零依赖）：对 fixture 跑出 6 项（3 person / 3 later），两次运行 id 序列完全一致；数据形状直接取自 `remote-compute.mjs` 的 `jobs.json`、`ngs-run.mjs` 的 `runs.json`、`research-loop.mjs` 的 `manifest.reviews`。结果见附录 C。

#### P0-2 长任务事件回流（P，3–5 人日）

- **场景**：`remote_run` 提交后，agent 只能等用户回来问，或自己 `remote_status`；集群跑 8 小时，中途失败无人知。
- **做法**：HOST 引擎内自调度定时器（60s，`ctx.on("dispose")` 清理；DSH 自带 `cordis-plugin-timer`，也可 `setTimeout` 自链）。只读扫描 `jobs.json` / `runs.json`，把状态迁移**抽成纯函数**（`ngs-run.mjs` 已导出 `observeRunAt`，`remote-compute.mjs` 需要同样导出 `observeJobsAt`），迁移时：
  1. 写收件箱项；
  2. 用 `agent.inject` 给**原会话**发一条不唤醒的通知（`inject` 不触发新 turn）；高风险项（失败）可选 `agent.steer` 唤醒；
  3. 幂等：靠 `job.state` + `lastSeenAt`，同一迁移只产一次。
- **改动面**：新引擎约 300 行 + `remote-compute.mjs` 导出重构（约 80 行）+ 1 节 smoke。
- **验收**：`transport: "local"` 假作业；失败/成功各产生一次且仅一次收件箱项；定时器在 `dispose` 后停止；不改变 `remote_status` 的既有语义。

#### P0-3 提示词分层与项目级覆盖（E，3–5 人日）

- **场景**：362 行 persona 单体；改一句要动 yml → 重新生成 preset → 重启 DSH；不同项目需要不同规则（临床数据禁外传、某课题必须用指定流程）。
- **做法**：把 persona 拆成 sections（role / session-start / loop / roadmap / artifacts / remote / review / boundaries），默认文本留在 `preset/prompts/*.md`；支持 `<项目根>/.dsh/prompts/<section>.md` 覆盖，覆盖记录 `base` 哈希；组装顺序照 superagent 的 8 步（**策略/项目规则永远最后**，稳定前缀利于缓存）；提供 `science_prompts_show` / `science_prompts_preview` 只读工具。
- **约束**：提示词变量严格模式——只能用 `{{provider}}` / `{{model}}`，`{{cwd}}` 已移除（`docs/dsh-0.2-compatibility.md`）；`validate-presets.mjs` 是门禁。
- **验收**：同输入两次组装字节一致；覆盖文件缺失回退默认；`validate-presets` + `test/preset-prompt-variables.test.mjs` 通过；文档给出「改哪段、何时重启」。

### 6.3 P1：把「工单 + 执行器」立起来

#### P1-1 科学工单 `science_ticket_*`（P+E，8–12 人日）

- **域**：`Ticket { id, title, origin{kind: hypothesis|experiment|analysis|review|job, refs}, mandate{strength, policyVersion, rules, requester}, stage, assignments[], latestReport, refs{hypothesis, experiment, artifact, review} }`。
- **stage 表（科学版，首个匹配行生效）**：

  | stage | 条件 | 面板文案 |
  | --- | --- | --- |
  | person/answer | 有未回答的 `human_action` | 等 PI 决策 |
  | person/review | 最新 report 为 `ready` | 结果待评审 |
  | person/blocked、person/failed | 最新 report 为 blocked/failed 且其后无人的消息 | 受阻 · 失败 |
  | working/queued | 无 assignment 或 pending | 排队 |
  | idle | 最新 report 为 `waiting`，或 assignment 结束 | 等新证据 |
  | working | 其余 | 执行中 |

- **outcome**：`concluded`（结论已写入 manifest）/ `dropped`（无需处理）/ `stopped`（人停）/ `merged` 之类不适用——科研的「完成」= 工件归档 + 评审通过 + 结论更新。
- **存储**：`.dsh/tickets/index.json` + `.dsh/tickets/<id>.json` + 追加式 `.dsh/tickets/events.ndjson`；全部经 `core.withFileLock` + `writeJsonAtomic`。
- **工具**：`science_ticket_create/list/show/claim/report/stop/retry/attach`（8 个）。
- **与 `research_*` 打通**：create 可带 `refs: {hypothesis:"H1", experiment:"E01"}`；`report ready` 时提示 `artifact_save` + `research_findings`；`research_review` 的 verdict 可自动推进 ticket 到 concluded。
- **验收**：stage 表逐行单测；并发 create/report 不丢更新（`stability-test.mjs` 风格）；ticket 与 manifest/artifacts 双向可跳。

#### P1-2 执行器 `science_dispatcher`（E，6–10 人日）

- **做法**：HOST 引擎，每 ticket 一个 DSH Session（`sessionController.create` + `workspaceRegistry.create`），或退化用 `subagent`（若 session 创建在 0.2.0-rc.2 上有形状差异）；`WorkerSlots`（默认 2–3 + 人优先 1）；投递用 `agent.steer`；worker 只拿 6 个工具（`science_report` / `science_ack` / `science_read` / `science_attach` / `science_handback` + 领域工具）；turn 结束 → waiting/ready；启动时 `resume()` + recovery note。
- **最大风险**：权限模型。superagent 用 `danger-full-access`；dsh-science 面向临床/人类遗传数据，**必须**保留沙箱 + 审批（`ctx.get("approval")`），执行器默认只读 + 显式审批写/远程。
- **验收**：一 ticket 一 session 一目录；崩溃重启后状态可恢复；人的消息优先于排队任务。

#### P1-3 注意力面板（P，4–6 人日）

- **落点**：优先 `sidebar.right.pane.tab`（常驻，aside 已验证）或 `settings.section`（最便宜）；三问结构：**待我处理 / 系统健康 / 某工单历史**；stage 列表 + 操作按钮（retry / stop / claim / 跳转会话）；健康即静默。
- **约束**：单包单 bundle → 必须重建 `lib/client.js` 并跑 `--check`；新 source 必须进 `build-client-bundle.mjs` 的 `sources` 数组（顺序敏感）。
- **验收**：面板计数 = 收件箱长度；每个按钮有对应工具（superagent 的「面板专属动作」教训：能工具化就工具化，否则明确写进文档）。

### 6.4 P2：产品化方向

| 方向 | 内容 | 前置 |
| --- | --- | --- |
| **P2-1 团队级科研 agent** | Source 扩到：分析代码仓库（GitHub PR/issue）、团队 IM（钉钉/飞书）、数据落地（`data/` 新文件）、文献（新 bib 条目）；Policy 定义「谁能发起什么」（PI/学生/合作者/自动规则）；默认 `observe` | P1 全量 |
| **P2-2 可复现性门禁** | Mandate 记录 policyVersion + 环境文件哈希 + 数据清单哈希；`report ready` 前强制 `artifact_verify` + 评审 gate；不可复现的结论不能进 manuscript | P1 + artifact 引擎 |
| **P2-3 成本与注意力预算** | model-tier 分档（已有）：后台执行走轻档、评审/决策走强档；消息预算（每天 N 条）；夜间批处理窗口 | P1 + model-tier |

### 6.5 优先级矩阵

```
价值
高 │  P0-2 作业回流      P1-2 执行器
   │  P0-1 收件箱        P1-1 工单
   │  P0-3 提示词分层    P1-3 面板
   │  P2-2 复现门禁      P2-1 团队 agent
低 │  P2-3 成本预算
   └────────────────────────────── 成本/风险
      低                        高
```

**建议顺序**：P0-1 → P0-2 → P0-3 → P1-1 → P1-2 → P1-3。理由：收件箱与作业回流**不改任何现有引擎语义**，当天可用；工单与执行器改变的是「谁在什么时候开工」，必须先有收件箱让人看懂 agent 在做什么。

---

## 7. 目标架构：科学工单层

### 7.1 平面与文件布局

```
HOST 平面（profile bundle）                          项目平面（<项目根>/）
├─ engines/science-inbox.mjs      收件箱（P0）        ├─ research-manifest.json
├─ engines/science-events.mjs     定时器 + Source 采集 ├─ artifacts/
├─ engines/science-tickets.mjs    工单状态机（P1）      ├─ reviews/
├─ engines/science-dispatcher.mjs 执行器（P1）         ├─ .dsh/tickets/{index.json,<id>.json,events.ndjson}
└─ engines/science-inbox-ui.mjs   REST（可选）         ├─ .dsh/inbox.json
                                                      ├─ .dsh/remotes/jobs.json
agent preset 平面（科学模式）                           ├─ .dsh/ngs/runs.json
└─ preset/agent.cordis.yml +1~2 行工具引擎              ├─ .dsh/prompts/*.md（P0-3）
                                                      └─ .reviewer/{state.json,gate}
```

**为什么分两个平面**：定时器/会话创建/REST 都是**进程级服务**，装不进 preset（`dsh-agent-presets` 拒绝无 isolate 的服务行）；工具引擎则两边都要（bundle 让所有 agent 可用，preset 让「科学模式」按 agent 隔离）。这跟现有 `scientific-reviewer`（HOST）与 `research-loop`（两边）的分工一致。

### 7.2 科学版域模型（与 superagent 对照）

| superagent | dsh-science 对应 | 差异（要改的地方） |
| --- | --- | --- |
| Source | 作业/运行注册表、评审结论、工件新版本、数据落地、GitHub/IM | 事件来自**文件状态迁移**，不是网络 API → 更简单、更硬 |
| Trigger | 一次状态迁移 / 一条评审结论 / 一个新工件 / 一条外部请求 | 幂等键用 `sha256(kind+ref+version)` |
| Thread | 项目 / 课题（同一 `research-manifest.json` 下的工作） | 项目即 thread，天然有 correlation |
| Eval / gate | 「谁可以发起」：PI / 学生 / 自动规则 / 数据授权 | 规则化，少用模型 |
| Assessment | 「值不值得开工」：重复实验？已有结论？数据够不够？ | 模型研判，默认 `observe` |
| Mandate | 课题授权 + 数据访问 + 经费/合规口径 + policyVersion | **长期有效**，resume 前 revalidation |
| Ticket | 科研工单（假设/实验/分析/评审/作业） | outcome 语义不同（见 P1-1） |
| Assignment | 一次执行（session / subagent） | 可多次，崩溃可恢复 |
| Executor | DSH Session + 项目目录（或 worktree） | 必须保留沙箱 + 审批 |
| Channel | 报告 / 评审 / 工件 / IM | 科研的「交付」是工件与结论，不是 PR |
| Subscription | 关注该工单的项目/会话 | 上下文扇出，不授权 |
| Panel | 收件箱 + 工单 + 健康 | 三问结构 |

### 7.3 工具面（目标，P1 完成时）

| 类别 | 工具 | 谁用 |
| --- | --- | --- |
| 收件箱 | `science_inbox` | 所有 agent + 面板 |
| 工单 | `science_ticket_create/list/show/claim/report/stop/retry/attach` | 主 agent；执行器只用 `report/ack/read/attach/handback` |
| 策略 | `science_policy_show`（只读）；写走面板/配置 | 运维 |
| 提示词 | `science_prompts_show/preview` | 主 agent（只读） |
| 既有 | `research_*` / `artifact_*` / `remote_*` / `roadmap_*` | 不变 |

### 7.4 调度与事件

```mermaid
flowchart TB
  T[宿主定时器 60s<br/>setTimeout 自链 + dispose 清理] --> A[collectSignals<br/>jobs / runs / reviews / manifest]
  A --> B{状态迁移?}
  B -- 否 --> T
  B -- 是 --> C[幂等去重<br/>kind+ref+version]
  C --> D[写 .dsh/inbox.json<br/>锁 + 原子写]
  D --> E{需要人?}
  E -- 是 --> F[agent.inject 通知原会话<br/>不唤醒]
  E -- 否 --> G[science_ticket_create<br/>+ 执行器派工]
  G --> H[Session / subagent 执行]
  H --> I[science_report]
  I --> D
```

### 7.5 面板（三问）

1. **现在需要我吗**：收件箱按「必须人 → 可推进 → 仅记录」排序，每条带动作（重跑 / 拉取 / 归档 / 处置评审 / 停止）。
2. **系统健康吗**：定时器存活、最近一次扫描时间、失败的 Source、排队工单数、执行器负载。
3. **某工单的历史**：Trigger → 决策 → Assignment → Report → 交付物（工件/评审/结论）。

### 7.6 与现有引擎的边界（重要）

- **不改** `research_*` 的语义：工单引用假设/实验，但不替代它们；结论仍写 manifest。
- **不改** `artifact_*`：工单只引用工件名与版本，不复制内容。
- **不改** `remote_*` / `ngs_*`：只**读**注册表；`observeJobsAt` 是新增导出，不改变工具行为。
- **不改** `scientific-reviewer`：收件箱只消费它的结论文件；两者可共用同一个 `agent/request` 钩子（注意防重入与成本叠加）。
- **不碰** 工作区隔离：所有路径解析走 `core.resolveCwd` / `findProjectRoot`，HOME 永不作为项目根，拿不到 cwd 时 fail-closed。

---

## 8. 可行性：DSH 0.2.0-rc.2 已具备什么

### 8.1 已确认的服务/API（本机安装包实测）

| 能力 | 证据 | 用途 |
| --- | --- | --- |
| `ctx.sessionController` | `node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/index.d.ts`：`create`(L93)、`rename`(L148)、`fork`(L156)、`prompt`(L163)、`cancel`(L181)、`resolveAgent` | 创建/唤醒执行器 Session |
| `ctx.workspaceRegistry` | `@deepseek-ai/dsh-workspace/lib/types/index.d.ts` L82 | 为 ticket 建独立工作目录 |
| `ctx.agents`（AgentRegistry） | `@deepseek-ai/dsh-agent/lib/types/index.d.ts` L20 | 取 agent、inbox |
| `agent/request` waterfall | `@deepseek-ai/dsh-agent-loop`（scientific-reviewer 已在用） | turn 边界观察 |
| `agent/status`、`session/event`、`agent/inbox/*` | `dsh-agent-loop` 事件表 | 判断 turn 结束、消息是否被读 |
| `dsh-schedule`（可选 bundle） | `@deepseek-ai/dsh-schedule`（cron/at/every，投递回原会话） | 「每天 8 点扫作业」的现成实现 |
| `cordis-plugin-timer` | `@deepseek-ai/dsh/node_modules/cordis-plugin-timer` | 宿主侧定时器 |
| `ctx.get("approval")` | 已在 `remote-compute.mjs` / `ngs-run.mjs` 使用 | 执行前审批 |
| `ctx.webServer.register` | 7 个 `*-ui` 引擎已用 | 面板 REST |

**结论**：superagent 在 `0.2.1-alpha.2` 上用的 `resolveAgent → workspaceRegistry.create → sessionController.create → agent.steer` 链路，在 dsh-science 的目标版本 `0.2.0-rc.2` 上**同名服务都在**。唯一要校准的是 `SessionCreateRequest` 的字段形状（`0.2.1-alpha.2` 与 `0.2.0-rc.2` 可能不同），以及 `agentPreset` 在 preset 平面注册后的可见性。

### 8.2 最小骨架（HOST 引擎，示意）

```js
// engines/science-events.mjs —— 定时器 + 收件箱（P0-2 骨架，未合入）
import * as core from "./core.mjs";
import { collectInbox } from "./science-inbox.mjs";

export const name = "science-events";
export const inject = ["tools"];           // 需要 webServer/llm 时再加

export function apply(ctx, config = {}) {
  const intervalMs = Number(config.intervalMs) || 60_000;
  let stopped = false, timer = null, running = false;

  const scan = async () => {
    if (stopped || running) return;        // 单飞，避免重入
    running = true;
    try {
      const root = core.findProjectRoot(process.cwd(), ["research-manifest.json", ".dsh", ".git"]);
      if (!root) return;                   // fail-closed：没有项目根就不猜
      const inbox = await collectInbox(root);   // 纯读：jobs/runs/reviews/manifest
      await core.withFileLock(`${root}/.dsh/inbox.json`, () =>
        core.writeJsonAtomic(`${root}/.dsh/inbox.json`, inbox));
      // P0-2 起：对新增的高优先项 agent.inject(原会话, 摘要)；P1 起：交给 science-tickets 派工
    } catch (err) {
      ctx.logger.warn("[science-events] scan failed: %s", String(err?.message || err));
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(scan, intervalMs);
    }
  };

  timer = setTimeout(scan, 5_000);         // 启动后 5s 首扫
  ctx.on("dispose", () => { stopped = true; if (timer) clearTimeout(timer); });
}
```

要点：`setTimeout` 自链（不重叠）、`dispose` 清理、单飞、fail-closed、锁 + 原子写、只读扫描。**不需要**新依赖。

### 8.3 落地前必须实测的三件事

1. `sessionController.create` 在 `0.2.0-rc.2` 上的 `SessionCreateRequest` 字段（`workspaceId` / `agentPreset` / `sessionId` 是否同名）——用 `test/runtime-probe.mjs` 加一条探针。
2. 由 HOST 引擎创建的 Session，能否在 Web 侧栏正常显示/被用户接管（`agent-preset/selected` 事件、`navigation` 行为）。
3. `agent.inject` 在「原会话已冷」时是否唤醒或静默丢弃——决定失败通知用 `inject` 还是 `steer`。

---

## 9. 落地路线与门禁

### 9.1 里程碑

| 里程碑 | 内容 | 交付物 | 验收 | 估时 |
| --- | --- | --- | --- | --- |
| **M0** | 收件箱 + 定时器 + REST | `engines/science-inbox.mjs`、`engines/science-events.mjs`、`docs/science-inbox.md` | `collectInbox` 单测；6 类信号；`dispose` 停定时器；smoke 新节 | 3–5 人日 |
| **M1** | 作业/运行事件回流 + 通知原会话 | `remote-compute.mjs` 导出 `observeJobsAt`；注入通知；幂等 | local 假作业；迁移只报一次；不改变既有工具语义 | 3–5 人日 |
| **M2** | 工单 + 执行器 + 策略（observe/auto） | `science-tickets.mjs`、`science-dispatcher.mjs`、`science-policy` 配置 | stage 表逐行；并发稳定；崩溃恢复；`observe` 只记录 | 15–22 人日 |
| **M3** | 面板 + 团队 Source + 复现门禁 | `science-inbox-ui.mjs` + client tab；GitHub/IM Source | 面板计数一致；`observe → auto` 切换演练 | 10–15 人日 |

### 9.2 必须同步修改的六道门禁（漏一个就静默失效）

| 门禁 | 文件 | 漏改后果 |
| --- | --- | --- |
| bundle 挂载 | `cordis.patch.yml`（子路径 `dsh-science/engines/x.mjs`） | `ERR_MODULE_NOT_FOUND` |
| preset 挂载 | `preset/agent.cordis.yml` → `node scripts/build-preset-bundles.mjs` | `--check` 失败 |
| 引擎镜像 | `scripts/sync-engines.sh` 的 `SCI_FILES`/`BIO_FILES` 列表 | preset 侧旧代码 |
| 客户端 bundle | `scripts/build-client-bundle.mjs` 的 `sources` 数组（顺序敏感） | `--check` 失败或面板缺块 |
| preset 校验 | `scripts/validate-presets.mjs`（逐行 schema + 提示词变量 + `dsh.client.inject`） | CI 拒绝 |
| 测试清单 | `scripts/smoke-test.mjs`、`test/runtime-probe.mjs`、`test/verify-bundle.sh`（硬编码引擎列表） | 新引擎**不被测试覆盖** |

### 9.3 风险表

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| DSH alpha API 漂移（0.2.0-rc.2 ↔ 0.2.1-rc.3） | 执行器/定时器不可用 | 服务探测 + 惰性 no-op（model-tier 已有范式）；CI 双版本 |
| 权限模型（沙箱 vs `danger-full-access`） | 数据合规事故 | 执行器默认只读 + 审批；不照搬 superagent |
| 成本（后台 LLM 调用 + 执行器会话） | 账单/配额 | model-tier 分档；`observe` 起步；定时器只读不调模型 |
| 注意力噪音（收件箱变成第二份待办） | 用户放弃使用 | 严格三分类 + 去重 + 健康即静默 + 每周复盘 |
| 重复工作（同一实验被两个工单跑） | 浪费算力 | 工单 create 时查重（假设/实验/工件 refs）；`idle` 不自动重开 |
| 与 NGS WIP 撞车 | 合并冲突 | 等 NGS 合入或同分支推进；优先复用 `runs.json` 作 Source |
| 工作区隔离 | 跨项目写 | 全部走 `core.resolveCwd` / `findProjectRoot`；HOME 永不作为根 |

---

## 10. 概念对照总表（速查）

| superagent | 一句话 | dsh-science 该不该要 | 备注 |
| --- | --- | --- | --- |
| 注意力经济 | 每条打扰都要赚回成本 | **要** | 先定三类可打断事件 |
| Source / Trigger | 外部事件 → 不可变事件 | **要（轻量）** | 文件状态迁移优先 |
| Thread / Subscription | 上下文扇出，不授权 | 要（项目即 thread） | |
| Gate（确定性） | 谁、什么强度 | **要** | 科研有制度，规则更硬 |
| Assessment（模型） | 值不值得接 | 要（默认 observe） | |
| Mandate | 授权凭据，比派工长寿 | **要** | 课题/数据/合规授权 |
| Ticket | 可交接、可复活的工作单元 | **要** | outcome 语义要重定义 |
| Assignment / Executor | 一 ticket 一 session 一目录 | 要（P1） | 保留沙箱 + 审批 |
| Channel / Outbox | 幂等、保序、退避的出站 | 要（P1） | 复用 core 锁/原子写 |
| Effects | 先存储后执行 | 要（P1） | 单进程可用 JSON + 内存 |
| Panel 三问 | 只显示需要人的 | **要** | 收件箱先行 |
| Prompt 分层/版本 | 提示词是配置对象 | **要（P0-3）** | 单体 persona 是当前痛点 |
| 单一写者 | 每类状态一个写者 | 要 | 与现有引擎风格一致 |
| `danger-full-access` | worker 无隔离 | **不要** | 科研数据合规不允许 |
| SQLite + zod + TS | 实现选型 | 不要 | 与零依赖冲突 |
| 单 repo 假设 | 一个仓库一个部署 | 不要 | 工作台是多项目 |

---

## 附录 A：引用索引

| 论点 | 出处（原型仓库） |
| --- | --- |
| 唯一原则 | `docs/000-philosophy.md` L5；README L9 |
| 11 概念 / 12 拒绝概念 | `docs/001-domain.md` §Concepts、§Rejected concepts |
| 双层 Eval、强度、admission 表 | `docs/002-authorization.md` §Two paths、§Strength、§Admission |
| off/observe/auto、Policy 版本、revalidation | `docs/002` §Accept mode、§Policy version、§Resume and stop |
| stage 表、一 ticket 一 session、5s/30min/10s | `docs/003-execution.md` §Ticket stages、§The Executor、§Background work |
| 恢复/暂停/出站失败 | `docs/003` §Failure and recovery |
| prompt 8 步组装、覆盖版本、100/30/100 词 | `docs/004-prompts.md` §Assembly、§Versions、§Principles |
| 面板三问/七原则 | `docs/005-panel.md` §Three questions、§Principles |
| 模块/单一写者/Effects/SourceKind | `docs/007-architecture.md` §Dependency rules、§Effects、§Sources |
| 无删除、抽象泄漏、Open questions | `docs/007` §Persistence、§Source-specific dependencies、§Open questions |
| 安全默认、部署/升级 | `docs/006-deployment.md` §Permissions、§Upgrade |
| 2s pass、幂等键、followupOwners | `src/app/passes.ts:28`、`src/core/ids.ts:3-5`、`src/core/model.ts:75-88` |
| 槽位并发、后台 30 分钟、恢复 | `src/executor/dsh.ts:171-199,524-537,601-672` |
| DSH 服务注入 | `src/index.ts:8`、`src/app/sessions.ts:138-155,244-249` |

| 论点 | 出处（dsh-science） |
| --- | --- |
| 平面区分 / 56 工具 / 7 REST 前缀 | `cordis.patch.yml`、`preset/agent.cordis.yml`、`engines/*.mjs` |
| reviewer 触发模板 | `engines/scientific-reviewer.mjs` L371-412、`detectTriggers` L105 |
| 作业注册表与状态迁移 | `engines/remote-compute.mjs`、`docs/remote-compute.md` §4 |
| NGS 观测 schema | `engines/ngs-observation.mjs`、`docs/ngs-run-card.md` |
| 工作台聚合 | `engines/workbench.mjs` `projectStatus` L111-160 |
| 锁/原子写/工具注册 | `engines/core.mjs` `withFileLock` L164、`makeTool` L352 |
| 提示词变量严格模式 | `docs/dsh-0.2-compatibility.md`、`scripts/validate-presets.mjs` |
| 门禁清单 | `package.json` scripts.test、`scripts/sync-engines.sh`、`test/verify-bundle.sh` L24 |

## 附录 B：本方案不采纳的清单（先写「拒绝」再写实现）

1. 不引入 Principal / Membership / 跨源身份映射——人是工单元数据，身份用 Source 侧 id + 授权规则。
2. 不做「实验调度器」——需要等待的条件本身就是一个 Source（对齐 superagent 的 rejected concept）。
3. 不复制 superagent 的 11 概念全量模型——先 4 个：Trigger / Ticket / Mandate / Report，够用再加。
4. 不引入 SQLite/zod/TS 运行时——零依赖 mjs + 手写 JSON Schema。
5. 不做 `danger-full-access` 执行器——默认沙箱 + 审批。
6. 不在第一阶段做外部网络 Source——先吃自己已经结构化的状态。
7. 不做「面板专属动作」——能工具化就工具化，否则写进文档。
8. 不让 `observe` 阶段的 agent 产生任何外部副作用（只写收件箱记录）。

---

## 附录 C：P0-1 可行性 spike 结果

原型：`.research/prototype/science-inbox.mjs`（零依赖、只读、约 170 行；未合入）。fixture 模拟一个真实项目：`research-manifest.json`（H1 testing 20 天 + R01 needs-work）、`.dsh/remotes/jobs.json`（J01 failed / J02 succeeded 未拉取 / J03 running）、`.dsh/ngs/runs.json`（run-8ea4ea44 failed）、`.reviewer/gate`。

```
counts: { total: 6, person: 3, later: 3, record: 0 }
order : person/job-failed -> person/ngs-run-failed -> person/review-pending
      -> later/hypothesis-stale -> later/job-unpulled -> later/review-gate
两次运行 id 序列一致：same ids: true
```

**证明的三件事**：① 6 类信号都能从既有文件推导，不需要新状态、不需要模型；② 排序稳定、id 稳定（`kind:ref` 可作幂等去重键）；③ 运行中/已支持的项（J03 running、H2 supported、R02 supported）被正确排除。**未证明**：定时器与 `dispose`（需要 DSH 宿主）、`agent.inject` 行为（需要会话）——这两项列在 §8.3 的「必须实测」。

---

> 下一步建议：先做 M0（收件箱 + 定时器），它不改变任何现有语义、当天可用，并且能把「dsh-science 里现在有什么在等人」第一次变成可数的数字。M0 落地后再决定 P1 的工单粒度——因为收件箱会直接告诉你哪些信号真的高频。
