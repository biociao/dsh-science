# dsh-superagent 原型：实现机制笔记（源码级）

> 只读分析对象 `.research/superagent-prototype/`（单个 commit 6337fc8，2026-10-31）。所有 `path:line` 均相对该目录。推测项标注「推测」。

## 0. 元信息

- `dsh-superagent` v0.1.0，`type: module`；peer 依赖 DSH `^0.2.1-alpha.2` + `@deepseek-ai/cordis 4.0.5-alpha.1`；运行时依赖只有 `proper-lockfile@4.1.2` 与 `zod@4.4.3`（package.json:29-31,51-86）。
- 三个构建入口：`lib/index.js`（宿主插件）、`lib/client.js`（浏览器面板，CJS + `window.__ModuleLoader__` 包装）、`lib/github-watch.js` / `lib/feishu-watch.js`（独立 Source 插件）（tsdown.config.ts:11-14；package.json exports:6-14）。
- bundle 声明：`dsh.bundle.patch = ./cordis.patch.yml`；`dsh.client.platform = web` + `inject` 6 个 DSH client 包（package.json:17-30）。
- `src/` 共 15,205 行 TS/TSX。最大文件：client/locales.ts 770、executor/dsh.ts 673、app/migration.ts 616、sources/github.ts 459、core/tickets.ts 423、app/sessions.ts 352、core/model.ts 353、core/evals.ts 340。
- 文档 docs/000–008 + SETUP.md；`tests/docs.spec.ts` 强制 007 的模块表/测试表完整，`tests/bundle-patch.spec.ts` 校验 patch（docs/008-cookbook.md:353）。

## 1. 运行时主循环（问题 1）

### 1.1 谁唤醒 agent

- 唯一周期驱动是 `Passes`：`setInterval(..., 2000)`（app/passes.ts:28）。一次 pass = `effects.kick()` + `engine.evaluateDue()`（passes.ts:63-68）。
- 三个唤醒源：① 2s ticker；② effect 入队立即 `kick()`（微任务 dispatch，app/effects.ts:84-88）；③ DSH agent 事件（agent/status、inbox、session/event、agent/error，executor/dsh.ts:477-512）。
- 每条入库 Trigger 立刻 `passes.request()`（passes.ts:34-39）；HTTP 路由、工具、Settings 保存也会 `requestPass()`（app/runtime.ts:157,164；app/tools/main.ts:37）。
- pass 串行化：`pumping` promise + `pumpAgain` 链，把并发请求合并成一次后续 pass（passes.ts:56-62）；未 setup / closing 时直接 return（passes.ts:58）。
- `Engine.evaluateDue`（core/engine.ts:75-85）：① 对 `thread.evaluating` 检查超时；② `policy.paused` 则提前 return（暂停期间不判超时）；③ 复活「已结束但有人类消息未投递」的 ticket；④ 对 `pending && !evaluating` 的 thread 启动 Eval。每个 Eval / ticket 变更各用一次事务（注释 engine.ts:72-74）。

### 1.2 一条 Trigger 的完整流水线

1. Source 轮询 → 归一化成 `Trigger` → `ctx.receive(trigger)`（sources/host.ts:41；app/source-context.ts:46）。
2. `Runtime.receive` → `Passes.receive` → `Engine.receive`；返回 `stored` 时立刻请求 pass（app/runtime.ts:194；app/passes.ts:34）。
3. `Intake.receive`（core/intake.ts:19-62）：`isoTime` 规范化时间；已存 id → `duplicate`；`SourceScope.scope()` 拒绝 → 存 Trigger + `filtered` disposition 并返回 `filtered`（intake.ts:20-29）；否则存 Trigger、更新各 Thread 的 `lastAt`/`correlated`、向订阅 ticket 扇出 Input（intake.ts:31-52）；算 `{fanout, context, at}`（intake.ts:53-55）；`followupOwners(trigger)` 为空才 `queueForEval`（intake.ts:58）；对 reached ticket 逐个 `wake`（intake.ts:59）。
4. `Evals.start(threadKey)`（core/evals.ts:71-119）：剔除仍由 worker 拥有的人消息（只发 `trigger.followup`，evals.ts:74-85）；已产生过 accept 的 Trigger 单独 `ignore`（`startedTicket`，evals.ts:86-90）；对批内每条跑 `policy.gate()`，取最强（explicit 优先，同强度取更晚，evals.ts:94-101）；无 admissible → 整批 `ignore`（evals.ts:102-106）；建 `Evaluation{id: key('eval', threadKey, policyVersion, at, ...pending), deadline: at + policy.evalTimeoutMs}`，清空 pending，写 disposition.evalId，emit `eval.started`，`assessor.request(candidate)`（evals.ts:107-118）。
5. `MasterAssessor.request` → `assessment` effect（key = evalId）（app/assessment.ts:104）；handler 组卡后 `sessions.prompt(masterId, 'candidate:<evalId>', JSON, 'steer')`，投递成功才 `engine.candidateDelivered(evalId)`（assessment.ts:96-101）。**deadline 只从「卡片送进主 Session」起算**，`Evals.delivered` 把 deadline 设为 now+timeout（evals.ts:48-55）。
6. 主 Session（LLM）决策：显式请求走 `orchestrator_route`（accept/attach/ignore/stop）；主动候选走 `orchestrator_eval` → `orchestrator_eval_read` → `orchestrator_eval_decide`（app/tools/main.ts:125-222）。
7. `Evals.decide`（evals.ts:131-156）：校验 `outcome.evalId` 仍是当前 Eval（否则 `evalFinished`）；重复 accept 复用旧 Decision 防重复建单（evals.ts:137-146）；`leftToWorkers` 拦住夺权（evals.ts:148）；inferred accept 必须 `policy.admitsInferred(rules)`（evals.ts:152-154）；policy 版本不一致 → `reassess`（evals.ts:285-288）。
8. accept：`mandate = {strength, policyVersion, basis(+rules), actor, scope}`，`ticketId = key('ticket', evalId)`，先写 Decision 再 `Tickets.create`（evals.ts:306-316）。
9. `Tickets.create`（core/tickets.ts:37-56）：拼 ticket、`prepareTicket` 注入 `execution`、建第一条 Assignment、保存、订阅每个 trigger 的 thread、有 acknowledgement 则交 `Replies.acknowledgeAccepted` 发到原会话、`executor.start`（→ `launch` effect）、emit `ticket.created`。
10. `DshExecutor.launch`（executor/dsh.ts:424-470）：目录不存在才跑 `executor.prepare`（10 分钟超时，失败抛 `PrepareFailed` 且不自动重试，dsh.ts:247-262,280-283）；`sessions.ensure('worker-<ticketId>', workspace, title, 'worker')`；清 inbox 中可能重复的副本（dsh.ts:446-448）；发首条 assignment 消息（requestId `assignment:<ticketId>`，后续 assignment 用 `assignment:<ticketId>:<assignmentId>`，dsh.ts:451-466）；成功后 `engine.assignmentStarted`。

### 1.3 并发 / 锁 / 幂等键

- 域写全同步、单事务：Engine 每个命令 `repo.atomic(...)`（core/engine.ts:48,55,64,77…239）。`Store.atomic` 用嵌套 SAVEPOINT `orchestrator_atomic_<depth>`（app/store.ts:140-153）；`afterCommit` 只在最外层提交后执行，回滚则丢弃（store.ts:159-162），用于「回滚了就不要取消 worker turn」这类内存动作（executor/dsh.ts:357-370）。
- 进程级锁：打开 DB 前 `lockSync(stateDir, {stale: 30_000, onCompromised})`（app/runtime.ts:91-94）；被抢占 → health=error 且 abort lifetime 信号（runtime.ts:92）。目录 0700、DB 文件 0600（runtime.ts:91；store.ts:59,63）；SQLite `journal_mode=WAL; synchronous=FULL`（store.ts:64）。
- worker 并发：`executor.maxWorkers` 默认 3（policy.ts:93；范围 1–16，limits.ts:6）。`WorkerSlots` 同步预留槽位后再 await，避免两个 start 抢最后一槽（dsh.ts:171-199）；人消息（`by:'person'`）可多用 1 槽，且 `launches()` 把 wake 预留算作占用（dsh.ts:182-195）；无槽抛 `Later`（app/effects.ts:5），effect 不计失败、在 `retry[0]` 后重排（effects.ts:138-140）。
- 每 Thread 至多 1 个 Eval（`thread.evaluating`，core/model.ts:174），批内 Trigger 合并评估（天然 debounce）。Eval 超时连续重排 `REQUEUES = 2` 次，第 3 次记 `unavailable`（core/evals.ts:19,60-69）。
- 幂等键统一为 `key(...) = sha256(JSON.stringify(args)).slice(0,32)`（core/ids.ts:3-5）：
  - Trigger：Source 侧生成（GitHub 评论 `key('github-comment', url, id, updatedAt)`，sources/github-trigger.ts:68；Issue `key('github-issue', number)`，github-trigger.ts:84）。
  - Ticket `key('ticket', evalId)`；Input `key('input', ticketId, kind, ...)`（tickets.ts:130-143,399）；Decision `key('decision', evalId)`（evals.ts:329）。
  - effect 主键 `(kind,key)`，upsert 时 `generation+1`、`attempts=0`（effects.ts:62-64；表定义 store.ts:80-82）。
  - outbox 消息 id 语义化（`ack:<trigger>`、`reply:<...>`、`attention-reply:<attention>`）+ `INSERT OR IGNORE`（store.ts:266-269）。
  - 发给 DSH 的消息 `MessageId('dsh-superagent:' + key(requestId))`（app/delivery.ts:16），跨重启靠扫 `sessionPersistence` 历史 + inbox 去重（delivery.ts:40-64）。
- 出站顺序：同一 `ticketId + channel.thread` 的后续消息被前序 pending 消息 head-of-line 阻塞，直到失败 3 次（`FAILURES_BEFORE_ERROR=3`，effects.ts:7；store.ts:259-261；app/outbox.ts:44-45）。

### 1.4 崩溃恢复 / 重启

- 启动顺序：`Runtime.initialize`（runtime.ts:201-218）→ `registerHttp` → `setup.run` → `sessions.install` / `executor.install` → `sessions.ensure(masterId,...)` → policy sync → `executor.resume()` → `passes.start()` → `effects.start()`。
- `DshExecutor.resume`（dsh.ts:524-537）：按 ticket 创建时间升序遍历 open ticket；有 running assignment → `agent.cancel({keepInbox:true})` + `stopWork` + `engine.assignmentInterrupted`；否则 latest pending 且非 `waitsForPerson` → 重新 `start`。
- `Assignments.interrupted`（core/assignments.ts:83-92）：最新 report ∈ waiting/ready/blocked/failed 且 report 之后无新投递（`deliveredAt >= report.at` 视为 busy）→ 保留 Session 只补投；否则 `Tickets.restart` 并插入 `RECOVERY_NOTE`（assignments.ts:21，要求先看 worktree/git/GitHub 再继续）。
- Effects 行持久在 SQLite；`drain()` 停止取新行但保留行（effects.ts:99-102）；`stopped` 时运行中的失败也不回写（effects.ts:136-137）。重启后 `start()` 继续。
- 崩溃前已投递未消费的消息：`launch` 会 `agent.inbox.remove(promptedId(id))`（dsh.ts:446-448）；`Tickets.requeueUntaken` 把 `readAt===null && deliveredTo===<旧 assignment>` 的 Input 放回 `undelivered` 队首（tickets.ts:333-337）。
- 迁移失败不改库：单事务 + 失败关句柄（store.ts:69-100；app/migration.ts:20-36）。

## 2. 授权链：admission → eval → decision → mandate → execution

- 强度只有 `explicit | inferred`（core/model.ts:96）。Gate 在 policy.ts:191-211：
  - 非 human（bot/CI）→ `machineGate`（policy.ts:171-188）：只放行 bot 名单（inferred）或无 actor id 的系统事件；`mode==='off'` 全拒。
  - human + 名单内 + `addressed` → 直接 explicit（`via:'addressed'`）。
  - 其余按「接收范围 × 是否点名」的 3 格 admission 表：`listedUnaddressed | unlistedAddressed | unlistedUnaddressed`，默认 `inferred|ignore|ignore`（src/admission.ts:9-13）。未点名格子只在 scope `observed=true` 时可用（policy.ts:199-201）。
  - 表未命中时，若 Thread 上已有参与 ticket 且（sender 在名单 或 mode!=='off'）→ `via:'followup'`（policy.ts:206-208），但「DM 且不在名单」被排除。
- `Mandate`（model.ts:126-133）不可变，`basis` 记录 `via` + `scope` + `row` + `sender` + `rules` + `observation{mode}`，供 `revalidate`（policy.ts:213-239）：名单移除、规则禁用、接收范围关闭、accept mode 离开 auto 都会让 Mandate 失效（ticket 复活被拒 / 记录 `requesterAllowed:false`）。
- `policyVersion = key('mandate-v3', {rules, mode, sources})`（policy.ts:111,116）——模型、并发、暂停状态变化**不**使既有 Decision 失效（注释 policy.ts:113-115）。
- 保存设置时 `policyEffects(tickets, old, new, scope)` 逐 ticket 算出影响（policy.ts:144-165），落成 `policy-changed` Input 喂给 worker（tickets.ts:200-208；渲染文本 dsh.ts:138-148）。
- 「一条人消息归谁」是核心不变式：`followupOwners`（model.ts:75-88）。只要仍有活着的（或非人停、待复活的）ticket 决定它，主 Session 只能 stop，不能 attach/ignore/requeue（core/part.ts:32-34；core/evals.ts:148；app/tools/main.ts:194-196）。

## 3. DSH 集成（问题 2）

- 主入口 `src/index.ts`：`inject = ['agents','sessionController','sessionPersistence','workspaceRegistry','permissionPresets','tools','systemPrompt','skills','webServer','llm','subprocess']`（index.ts:8）；`ctx.settings.configure({auto:false})` 关掉 DSH 自动设置页（index.ts:13）；`ctx.effect(() => async () => runtime.stop())`（index.ts:22）；`restart = ctx.fiber.restart().then(() => ctx.get('settings')?.describe())`（index.ts:18-20）。
- Runtime 以 Cordis `Service` 注册为 **`orchestrator`**：`declare module '@deepseek-ai/cordis' { interface Context { orchestrator: SourceHost } }`（runtime.ts:51）+ `super(ctx,'orchestrator')`（runtime.ts:88）。Source 插件只见 `SourceHost`（registry + `context(kind)`，sources/host.ts:23-27）。
- Session 创建（app/sessions.ts:138-155）：`sessionController.resolveAgent(id)` → 不存在则 `workspaceRegistry.create(cwd)` + `sessionController.create({sessionId, workspaceId, agentPreset})` → `initializeRoleModel` → `decorate` → `permissionPresets.set(session,'danger-full-access')` → `sessionController.rename`。主 Session id = `orchestrator-<key(stateDir)>` 持久于 kv（runtime.ts:104-105），worker id = `worker-<ticketId>`（executor/dsh.ts:24）。
- 角色模型：`llm.resolveCallConfig({provider,model,reasoningEffort})` 校验，然后 `session.append('model/selection', ...)`，并用 `system-prompt/assemble`（prepend）与 `agent/request`（prepend）只对**首请求**固定该模型，避免污染全局默认（app/role-models.ts:8-43）。
- preset 常量 `WORKER_PRESET='dsh-superagent-worker'`、`ROUTER_PRESET='dsh-superagent-router'`（sessions.ts:48），由 `cordis.patch.yml` 定义：
  - 两个 `@deepseek-ai/dsh-agent-preset` 条目（id 见上，order 90/91），worker 含 persona + agent-instructions(65536B) + time-context + shell 组（bash-sandbox `timeoutMs/maxTimeoutMs: 5000`）+ tool-fs(+search) + tool-jobs(wait 5000) + skill-filesystem + tool-skill + compaction 组 + delegation（`subagent` 的 `agentPreset: standard`）+ tool-todo + tool-web（`fetch:false`）。
  - router preset 去掉 persona/subagent/todo/web，`tool-fs` 设 `write:false, edit:false`。
  - 5 秒 shell 的目的：前台命令超时即转后台 job，worker 能在下一步收到人的新消息（cordis.patch.yml 注释；docs/003）。
- patch 的 `insert` 含 4 个插件 id：`dsh-superagent`、`dsh-superagent-github`、`dsh-superagent-feishu`（`disabled: true`）、两个 preset（cordis.patch.yml:5-11,34-38,130-135）。profile 侧提供 `stateDir`（examples/profile.cordis.patch.yml:7-9），缺 `stateDir` 插件拒绝启动（cordis.patch.yml:1-4）。
- 系统提示注入：`agent.ctx.systemPrompt.section({name:'dsh-superagent-policy', order:9999, interpolate:false, text: ctx => ...}, ...(master ? {complete:true} : {}))`（sessions.ts:244-249）。文本 = `[dsh-superagent prompt revision N]\n` + `prompts.compose(config, role, environment)` + ticket 时追加 `mandateInstructions(mandate)`（dsh.ts:91-95：inferred 工作附带「只做小改、越界就 dropped」条款）。`interpolate:false` 用于保留团队 prompt 里字面 `${{…}}`（sessions.ts:243）。
- Prompt 合成顺序（app/prompts.ts:102-116）：`runtime/shared` → `runtime/<role>` → 3 个团队段 → `subscriptions`/`replies`/(`dispatch`|`work`) → `admission`（仅主）→ `handoff/<role>` → 生成段 `environment` → 生成段 `policy`（仅主，永远最后）。14 个可覆盖 part key（prompts.ts:24-26），覆盖必须保留模板占位符（`{variables}` / `{version}{mode}{rules}`），并记录 `base` = 内建文本哈希，升级时 `defaultChanged` 提示内建文本已变（prompts.ts:164-194）。
- Skills：`ctx.inject(['skills'])` 拿 scope，`scope.skills.register({name:'dsh-superagent-'+name, description, content, source:'runtime', resourceBase?})`（sessions.ts:251-257,314-327）。内置 `github`/`feishu` 两个 skill 的正文来自 `prompts/`+`skills/*/SKILL.md` 描述（prompts.ts:68-69）。
- Tools：`agent.ctx.tools.register({name, description, parameters: z.toJSONSchema(schema), output:{schema, render}})`（sessions.ts:206-216）；`render` 把结果 JSON 化，若含 `image` 则追加 `{type:'image', attachment}`（sessions.ts:209-213；附件来自 `agent.ctx.get('attachments').saveImage`，sources/feishu-image.ts:25-49）。
- 工具限制：主 Session `tools.restrict({allow:['skill','bash','read','read_image','job_output','job_list','job_kill']})` + `tools.guard(noWait)`（sessions.ts:263-264；noWait 拒绝含 `sleep` 或 `timeoutMs>30000` 的 bash、`job_output wait>5s`，sessions.ts:69-86）。worker：`WORK_TOOLS` 18 项（sessions.ts:61-62）∩ 自身注册工具 + guard「ticket 结束则拒」（sessions.ts:289-297）。worker 的子 agent 也被同样限制（向上找 8 层 parent，sessions.ts:303-312）。
- 消息投递（app/delivery.ts:66-85）：`queue`→`agent.followup`、`steer`→`agent.steer`、`{inject}`→`agent.inject` 不唤醒；source 标 `{kind:'dsh-superagent', form:'relay'|'notice'}` 以便与真人输入区分（delivery.ts:18-24,76-78）。
- 订阅的 DSH 事件：`agent/created`（装饰）、`agent/disposed`、`agent/status`（turn 结束→waiting/占槽）、`agent/inbox/claimed`（人直接打字）、`session/event` 的 `user/message`（判断 Input 是否真被读进 step）、`agent/error`（transient 重试 vs failed）、`agent-preset/selected`（Web UI 打开 session 时把 preset 拨回，sessions.ts:124-132）。
- subprocess：`ctx.subprocess.spawn({argv, cwd, graceMs:2000, signal, stdio:{maxBytes}})`（infra/environment.ts:128-135）用于 prepare 命令与 git 自检；gh/lark-cli 走 `execFile`（infra/commands.ts:68-74，90s 超时，16MB buffer）。
- webserver：`ctx.webServer.register({kind:'prefix', path:'/orchestrator', handler})`，硬性要求 `ctx.webServer.host === '127.0.0.1'`（app/http.ts:231-234）；同源校验要求 host 为 `127.0.0.1:<port>`/`localhost:<port>` 且 header `x-orchestrator-request: 1`（http.ts:75-79）。
- client UI：`ctx.slots.register` 三个 slot —— `main`（key `dsh-superagent`）、`sidebar.panellist`（order 10）、`plugins.row.config`（client/index.tsx:50-58）；`ctx.locale.register(NS,{zh,en})`（client/index.tsx:51）。注意 `locale/*.json` 只有包的 meta（title/description），全部词条在 `src/client/locales.ts`（770 行）。

## 4. 数据模型与持久化（问题 3）

- 单 SQLite 文件 `<stateDir>/orchestrator.sqlite`（runtime.ts:98）。表：`kv`、`trigger`、`disposition`、`thread`、`ticket`、`decision`、`outbox`、`trigger_thread`、`effect`（store.ts:71-87），索引 `trigger_at`、`trigger_thread_at`、`decision_thread`、`effect_due`。
- 每行基本是 `id/key` + `value`(JSON) + 少量索引列，**不做字段级 schema**，靠 TS 类型 + `SettingsSchema.parse` 兜底（store.ts:186）。
- 生成列 + 部分索引加速「活跃集」：`ticket.open`、`ticket.active`（`undelivered>0` 或最后一个 assignment pending/running）、`thread.active`、`thread.subscribed`、`outbox.pending`、`outbox.dropped`（store.ts:30-44,103-120）；旧库缺列自动 `ALTER TABLE ADD COLUMN`，定义变了先 DROP 再建。
- 版本化：`Versions` = 编号快照 + kv 指针（app/versions.ts:14-40）；settings（`settings-revision` + `settings-version:<n>` + `settings-block-revision:<block>`）与 prompts（`prompt-revision`、`prompt-version:<n>`、`prompt-built-in:<hash>`）各一套（src/kv.ts:25-31）。`blockRevision` 是每块独立乐观锁，保存前 `stale()` 校验，冲突抛 `SettingsConflict` → HTTP 409（app/settings.ts save；http.ts:89）。
- 迁移：`SCHEMA_VERSION=11`、`OLDEST_SCHEMA=10`（migration.ts:20-22）。打开时 version<11 就在**单事务**里 `migrateTo11`：settings 记录改形、prompt 版本、ticket 的 `inputs/follows/execution`、decision/thread 的 `basis`、`task/` → `ticket/` kv 前缀、清死键、旧内存队列导入 effect 表、outbox 文案 reason → code（migration.ts:36-80）。失败则报「库仍停在 schema N」并关句柄（store.ts:92-100）。
- Source 读位置全走 `SourceContext.state`（= kv）：
  - GitHub：`github-since`、`github-cursor:<n>`（每 thread）、`github-stream:<id>`（`{since, started, etag}`）、`github-ci:<n>`（fingerprint+revision）、`github-branch-ci`、`github-retry`（kv.ts:46-50）。
  - Feishu：`feishu-chats`、`feishu-history:<chat>`、`feishu-history-threads:<chat>`、`thread-seen:<thread>`、`thread-initialized:<thread>`（kv.ts:55-57）。
  - 游标策略：先 `receive` 完全部条目再推进；时间游标用 `cursorAt()` 回退 5 秒兜迟到（sources/poll.ts:16）；仓库级 stream 用 ETag + `If-None-Match` 换 304 省配额，且只有 since 未动时才带（sources/github.ts readStream）；`polled()` 保留「有活 ticket 或最近 14 天活跃」的 thread（poll.ts:6-14）。
- 文件系统布局（`stateDir`）：`orchestrator.sqlite`、`worker-bin/`（gh / lark-cli / blocked-command shim，带 `# Written by dsh-superagent` 头，临时文件 + rename 原子写，拒绝覆盖外部文件，infra/environment.ts:14-105）、`worker-gitconfig`（隔离 git 身份 + GitHub credential helper，environment.ts:106-115）、`work/<name>-<ticket12>/`（ticket 目录，executor/dsh.ts:57,110）。执行根可配 `executor.directory`，默认 `<stateDir>/work`（app/execution-environment.ts:18）。
- 进程环境被全局改写：`applyEnvironment` 把 worker-bin 前置 PATH 并清 `GH_TOKEN/GITHUB_TOKEN/GIT_*` 等（environment.ts:45-58,119-125），shutdown 时 `setup.restore()` 还原（runtime.ts:246）。

## 5. 工具面与结构化契约（问题 4）

主 Session 14 个（app/tools/main.ts:155-300）：

| 工具 | 用途 |
| --- | --- |
| `orchestrator_read` | 分页读 resources.ts 中的资源（tickets/threads/decisions/ticket/<id>/…/settings/prompts/models/github/…） |
| `orchestrator_route` | 一次最多 20 项路由决策（accept/attach/ignore/stop），逐项独立成功或拒绝 |
| `orchestrator_ticket_retry` / `_request_status` / `_note` | 重试；只对 `waiting` 的 worker 要状态（tickets.ts:150-155）；给 worker 一条「无语义」note |
| `orchestrator_trigger_requeue` | 重排到新 Eval（worker 仍拥有则拒） |
| `orchestrator_eval` / `_eval_read` / `_eval_decide` | 拉候选窗口；分页读消息/图片/线程/仓库文件；提交评估结论 |
| `orchestrator_reply` | `answer` / `result` / `attention` 三类出站（拒绝 progress） |
| `orchestrator_thread_unsubscribe` | 丢弃某 thread 全部订阅 |
| `orchestrator_settings_save` | 按 block + revision 保存（origin='tool'，禁改执行环境/账号） |
| `orchestrator_policy_sync` | 从 Source 外部名册同步 allowed |
| `orchestrator_prompts_save` | 保存/预览 prompt 配置（带 baseRevision） |

worker Session 6 个（app/tools/executor.ts:23-104）：`orchestrator_read`（仅本 ticket 资源）、`orchestrator_ack`、`orchestrator_thread_unrelated`、`orchestrator_thread_follow`、`orchestrator_trigger_handback`、`orchestrator_report`。

- 结构化输出契约（这是它区别于普通 coding agent 的核心）：
  - `orchestrator_report` 的 `state ∈ progress|ready|blocked|failed|dropped`（core/model.ts:216；`waiting` 由 Executor 自动产生，不由 worker 指定，dsh.ts:665）。
  - 可选 `human_action`（问题 → `attention`）、`question_for_trigger_id`、`reply_to_trigger_id`（答案）、`pr_number`（会 `claimPull` 把 PR 绑到 ticket，拒绝则整笔事务回滚）（app/tools/executor.ts:85-102）。
  - 禁止「问题 + ready/答案」并存；`askedBy`/`answers` 必须指向真人且确实到达过该 ticket（core/assignments.ts:102-109）。
  - `Attention = {id, question, triggerId?}` 是 ticket 一等字段；替换或清除会撤回未发送的 attention 回复（assignments.ts:114-121；replies.ts:47）。
  - 出站消息按 purpose 各自准入（replies.ts:36-92）：`result` 仅 ready/completed/merged/dropped；`attention` 必须匹配当前问题原文；`answer` 必须是真人问题。
  - IM 长度硬限 100 词（infra/text.ts:3）、routing note 30 词（text.ts:4），由 zod refine 在工具层拦截。
  - 主 Session 侧：候选卡是 `{kind:'candidate', ...}` JSON（app/assessment.ts:99）；中继是 `{kind:'worker_report'|'worker_attention'|'follow_up', ...}`（app/notices.ts:104,125,86-96）。
- 资源面：`RESOURCES` 约 26 条，标注 `executor:true` 的才是 worker 可读（app/resources.ts:26-52）；分页统一 `next_offset`/`next_resource`，默认 4000 字符/20 项，上限 8000/50（tools/tool.ts:29-32）。

## 6. Source 插件接口（问题 5，关键扩展契约）

`SourceKind<C>`（src/sources/kind.ts:85-113），全部字段：

```ts
interface SourceKind<C> {
  kind: string; title: Localized; description: Localized        // 稳定 id + 面板文案
  facts?(deployment): Record<string, Localized|string>          // setup 派生的只读状态
  schema: z.ZodType<C>                                           // 存储配置校验 + 默认值
  fields: FieldSpec[]                                            // 自动生成设置表单（switch/select/number/text/rows/fact）
  health: string[]                                               // 独占的 health 条目名
  scope?({meta}, config): ScopeResult                            // {listened, observed, row?}
  channel?: { allowed?(address, config): boolean; send(host, message): Promise<'sent'|'gone'>; link(address, links): ChannelLink }
  threadContext?: { messageId(trigger): string; read(commands, trigger, 'thread'|'root'|'parent', cursor, config): Promise<ContextPart>; images?(text): string[]; image?(agent, commands, trigger, message, key, stateDir, signal) }
  find?(query): { threads: string[]; terms: string[] }
  repliesTo?(trigger): string | undefined
  policy?: { schema; fields; explicit: Localized; unnamed?; rows?(config): AdmissionRowView[]; sync?: {label, ready(part), run(host, part, signal)} }
  refreshLabels?(host, signal): Promise<Record<string,string>>
  environment?: { variables: VariableSpec[]; values({deployment, config, trigger}): Record<string,string> }
}
```

- 生命周期（cookbook:252-270；参照实现 sources/github.ts:110-122）：插件导出 `name` / `inject=['orchestrator']` / `apply(ctx)`；第一个 `ctx.effect` 注册 kind 并返回注销函数；第二个 `ctx.effect` 起轮询循环（AbortController），dispose 时 `abort()` + `await running`，循环里逃逸的 rejection 必须转成 `source.report(kind, {state:'error'})`（否则 DSH 进程退出）。
- 事件归一化：`Trigger`（core/model.ts:23-39）字段 `{id, source, threads[], actor{source,id}, human, addressed?, at, text, channel?, url?, meta}`。规则（cookbook:120-123）：id 用 `key()` 且稳定（编辑要不要算新事件由 Source 决定，GitHub 用 `updated_at` 入 id）；`threads[0]` 是主线程、拥有 Eval；actor 用源侧 id；bot/CI `human:false`；只有真 @ 时才给 `addressed`；agent 自己的消息不产 Trigger；`meta` 归 Source 解释。
- Channel 写 API：`send` 返回 `'sent'|'gone'`（只在「永久不可达」如 410 时 gone，其他错误必须 throw 让 Outbox 重试 5s→300s，cookbook:177-179）；幂等靠 `message.id`（GitHub 用隐藏标记，Feishu 用 idempotency key）；`allowed(address, config)` 决定投递是否还有效；`link` 供面板显示。
- SourceContext（插件能用什么，sources/host.ts:31-66 / app/source-context.ts:33-72）：`deployment`、`commands`（gh/lark/git 网关，且 `api()` 被限制在配置仓库内，infra/commands.ts:94-98）、`ready`/`configured()`/`problem`、`config<C>(kind)`、`receive(trigger)`、`atomic`、`state{get,set,keys}`、`threads{get,subscribed,describe,patch}`、`tickets{get,open,bindThread,threadClosed}`、`triggers{get,latest}`、`notify(message)`、`report(entry, health)`（只能写自己声明的条目；注销后变 no-op，app/source-context.ts:67-70）。
- 注册契约（sources/registry.ts:20-35）：重名 kind 拒绝；`health` 里出现 `sync:` 前缀拒绝；health 名冲突拒绝（HealthBoard 单写者）；注册返回 disposer。配置解析失败 → 实例被禁用而不是崩溃（registry.ts:134-137）；插件没装而配置还在 → `listened:false, reason:'source_not_installed'`（registry.ts:128）。
- 可组合的通用辅助：`pollThreads()`/`polled()`/`cursorAt()`/`pause()`（src/sources/poll.ts）、`validItems()` 逐项容错（infra/commands.ts:44-48）、`KV.record/family` 供外部包声明自己的 key（src/kv.ts:15-19）。
- Cookbook 的 11 步（docs/008-cookbook.md:413-425）：域映射 → kind 定义 → Trigger 翻译 → scope → channel → threadContext → policy → environment → 插件入口与循环 → 构建/导出/patch 注册 → 测试（真 Store + SourceRegistry + HealthBoard + 假 Engine 端口的 `host()` 模式，cookbook:357-401）。
- 「不用写」的部分：设置表单、Policy 表单、admission 行、搜索骨架、`orchestrator_read trigger/<id>` 与 `thread/<key>` 自动可用（cookbook:125）。「必须自己写」的部分：id 映射、scope、channel、policy、environment、循环与游标、health 上报。
- 硬缺口：新 kind 不会自动获得内置 skill、原服务资源（`github/…`、`feishu/…`）和 PR 绑定——这些在 `resources.ts`、`executor tools`（`readPull`/`claimPull`）里对 GitHub/Feishu 硬编码（cookbook:125；docs/007「Source-specific dependencies」）。

## 7. 面板架构（问题 6）

- 服务端：25 条路由统一挂在 `/orchestrator/api/`，用 `"METHOD path/:param"` 字符串表 + `match()` 解析（app/api.ts:20-46；app/http.ts:214-228）。请求体上限 128KB，prompts 另给 `4×promptMaxChars+4096`（http.ts:62-71,154）。
- 错误映射（http.ts:81-91）：`ZodError`→400+issues、`SetupError`→400+setup、`RouteError`→404、`UserError`→ missing?404:400（带 `code`+`values` 供面板本地化）、`SettingsConflict`/`PromptConflict`→409、其他→500。
- 视图层 `app/views/*.ts` 是纯函数 `(ViewHost, ...) => JSON`：`overview`（问题清单/等人处理/worker 负载/24h 流量统计/策略版本）、`tickets`（列表/详情/stage/`executorLoad`）、`threads`（列表/详情/决策/搜索）、`sources`（health + setup 状态）、`settings`（设置块 + 源实例）、`records.ts`（snapshot/page/card 共享）、`text.ts`（HTML 剥离、JSON 可读化、预览）。
- 类型契约 `src/app/api.ts` 只做 `import type`，client 端 `caller()` 按 route 模板替换 `:param` 拼路径（client/api.ts:108-117）——server/client 无运行时耦合，面板只 import 类型 + 少数纯常量（`TICKET_FILTERS`/`THREAD_FILTERS`）。
- 客户端：`usePoll(load, deps, 5000)` 串行化请求、页面隐藏时 ×6 退避、值未变不 setState、丢弃过期响应（client/api.ts:67-98）；路由自管历史，存 sessionStorage，6 个 tab（overview/source/trigger/eval/execution/settings），settings 5 个分组（client/route.ts:7-9,49-67）。
- 动作往返：`PUT settings/:block`（带 revision→409 冲突）、`PUT prompts`、`POST prompts/preview`、`POST tickets/:id/{retry,stop}`、`POST decisions/:id/dismiss`、`POST threads/:key/unsubscribe`、`POST triggers/:id/requeue`、`POST executor/pause`、`POST policy-sync/:id`、`POST setup/check`、`POST sources/:id/labels`。多数返回 `context_delivery: 'injected'|'pending'`——告知「这次改动是否已注入主 Session」，面板据此提示而不是假装已生效（client/api.ts:17-18；app/prompts.ts:246）。
- 组件结构：`App`（header + 全局搜索 + 术语表 modal + tabs + 当前 route）→ `Pages` 分派 → 每页各自 `usePoll` + 局部状态；`provider.tsx` 提供 `call/navigate/openSession/notify`；打开 DSH Session 走 `navigation.ts:openKnownSession`（等 DSH 会话目录就绪，client/index.tsx:34-42）。
- 构建：面板单独 tsdown 构建为 **CJS**，外包 `window.__ModuleLoader__.load({ id:'dsh-superagent', factory })`（tsdown.config.ts:13-14），因此不共享宿主 ESM/React 实例，靠宿主 ModuleLoader 提供 `react`/`react-dom`。

## 8. 质量信号（问题 7）

- 测试：59 个 spec 文件、约 921 个 `it(`；覆盖 core-engine / policy / registry / queue / effects / http / store / views / migration / 每个面板页（panel-*.spec.tsx，jsdom）/ bundle-patch / class-docs / docs。`pnpm check` = typecheck + vitest + build（package.json:47-51）。
- 类型与运行时：TypeScript 6.0.3、`tsc --noEmit`；Node `^22.19 || >=24`——因为用了 `node:sqlite` 的 `DatabaseSync`（app/store.ts:2）与 `using` 声明（delivery.ts:46）。
- 错误处理分层：`UserError(code)` + 集中 `USER_ERRORS` 表（分 `missing`/`refused` 两类，core/errors.ts:2-61）；`SetupError(code, place)`；health 用 `HealthBoard` 强制单写者（重复 claim 抛错，infra/health.ts:17-37）；effect 连续失败 3 次才报 error（`quiet` 类型例外）；来源可配 `failuresBeforeError`。
- 已知限制：全局仅 1 处 TODO（src/index.ts:17，DSH settings 服务在插件重启后不重读 entry）；README 自述「研究原型、非官方、可能含 bug、风格不一致，且与论文所述实现不完全相同」；Feishu Source 默认 disabled 且依赖外部 `lark-cli`。
- 明确的 repo-specific 耦合清单（docs/007「Source-specific dependencies」）：Outbox 里的飞书词数限制、`app/links.ts` 的飞书链接解析、`resources.ts` 的 `github/`+`feishu/` 原资源、`cards.ts` 的 `pullOf`、Runtime 的 `pullEndNotices`、executor tools 的 PR 绑定、MasterAssessor 的 `readRepositoryPath`、Sessions/Prompts 只注册 GitHub/Feishu 内置 skill、Setup 只探这两个账号字段。
- 复杂度热点：`executor/dsh.ts`（673 行，槽位/后台任务/30 分钟限制/transient 重试/恢复挤在一个类）、`app/migration.ts`（616 行一次性迁移）、`client/locales.ts`（770 行双语词条）、`app/runtime.ts`（构造函数里顺序创建 13 个核心组件，循环依赖靠 `get engine()` 这类 getter 打补丁，runtime.ts:121-137）、`core/tickets.ts`（423 行，5 种 Input kind 交织）。
- 复用到另一个 DSH 插件的障碍：TS-only 且 `.ts` 后缀 import（必须构建，不能 Node 直跑源码）；依赖 zod v4 + `node:sqlite` + `proper-lockfile`；强依赖 20+ 个 `@deepseek-ai/dsh-*` alpha 包，peer 版本锁 `^0.2.1-alpha.2`（alpha 漂移风险）；面板需要 React + 自定义 ModuleLoader banner 的构建链；prompt/资源里硬编码 GitHub/Feishu 语义；默认 `danger-full-access` 权限假设；`stateDir` 单进程锁假设。

## 9. 复用地图（问题 8）

| 层 | 模块 | 判定 |
| --- | --- | --- |
| 域模型 | `core/model.ts`、`core/stage.ts`、`core/ports.ts`、`core/engine.ts`+5 个 part、`core/ids.ts`、`core/errors.ts`、`core/reasons.ts`（约 2.1k 行，除 `node:crypto` 外零依赖） | **高度通用**，可整段搬概念与代码 |
| 持久 effect 队列 | `app/effects.ts`（6 种 kind、limit/retry/ordered/quiet、generation 防覆盖） | **通用**，换成 JSON/文件实现即可 |
| 版本化存储 | `app/versions.ts` + `kv.ts` 的 typed key 模式 | **通用** |
| 插件注册面 | `sources/kind.ts`、`sources/registry.ts`、`sources/host.ts`、`app/source-context.ts` | **通用**（是本文最值得抄的扩展契约） |
| 轮询辅助 | `sources/poll.ts`（horizon / 5s 回溯 / 每 thread 失败记录） | **通用** |
| 读资源与分页 | `app/resources.ts` 的 grammar + `tools/tool.ts` 的 readTool | 模式通用，具体资源名是 repo 专属 |
| 授权模型 | `policy.ts` + `admission.ts`（strength、admission 表、mandate revalidate、policy version 哈希） | 模型通用，实现绑 zod |
| DSH Session 装饰 | `app/sessions.ts`（prompt section / skills / tools register+restrict+guard / preset / 角色模型） | 可作为同类 DSH 插件的模板，但绑 DSH alpha API |
| 幂等投递 | `app/delivery.ts`（MessageId + 历史扫描去重 + steer/followup/inject） | **通用** |
| 执行器模式 | `executor/dsh.ts`（一 ticket 一 session 一目录、WorkerSlots、后台任务与 30 分钟限制、transient 重试、恢复） | 模式最有价值，代码强耦合 DSH 事件与 prompt 文案 |
| 存储实现 | `app/store.ts`（node:sqlite、生成列、savepoint、afterCommit） | 需替换实现，语义（嵌套事务 + 提交后副作用）应保留 |
| 面板 | `app/http.ts` + `app/api.ts` + `views/*` + `client/*` | 架构成熟但重；字段是 GitHub/Feishu 语义 |
| Repo 专属 | `sources/github*.ts`、`sources/feishu*.ts`、`deployment.ts`/`setup.ts`/`infra/environment.ts`（gh/lark-cli/git 身份 shim）、`prompts/*`、`skills/*`、`app/links.ts`、`cards.ts` | **不可直接复用** |

对「mjs + 零依赖」插件（如 dsh-science）的现实可移植性：

- 可移植（照抄模式/逻辑，去掉 zod 与 TS）：Trigger/Thread/Ticket/Mandate 数据结构与不变式；`key()` 幂等 id（`node:crypto` 内置）；admission 表与 strength 判定；`followupOwners` / `waitsForPerson` / `settled` / `ticketStage` 这些谓词；effect 队列语义（单进程下用内存 + 落盘即可）；outbox receipt 幂等 + 同会话 head-of-line 顺序；WorkerSlots 并发上限 + 人消息多一槽；`orchestrator_report` 的 state 契约与 attention 语义；`orchestrator_read` 的 `next_offset` 分页约定。
- 需重写：持久层（`node:sqlite` → 自写 JSON/NDJSON 或外部 sqlite 命令）；校验层（zod → 手写 JSON Schema 校验，因为 DSH 工具 `parameters` 要 JSON Schema）；prompt 版本化（纯数据可保留）；面板（mjs 无构建链，**推测** 只能退化为服务端渲染 HTML 或静态页 + fetch）。
- DSH 集成部分可移植但需实测 API 形态：`systemPrompt.section(...)`、`tools.register(...)`（parameters 用 JSON Schema）、`tools.restrict/guard`、`skills.register`、`agent.steer/followup/inject`、`sessionPersistence.flush`、`webServer.register`；`slots` 面板需要构建产物，mjs 插件基本不可用。
- 不可移植：`danger-full-access` 假设下的 worker 权限模型（若目标插件走沙箱需重设计）、`proper-lockfile` 单进程锁（可用 mkdir 锁替代）、`@deepseek-ai/*` alpha peer 依赖树，以及 `stateDir` 单实例假设。

## 10. Worker turn 生命周期与后台任务（问题 1/3 补充）

- 一条 assignment 的状态机：`pending`（launch effect 入队）→ `running`（`assignmentStarted`）→ `ended`（ticket 结束 / retry / restart）。ticket 上的 `undelivered[]` 是「尚未交到 Session」的 Input 队列；`deliveredTo`/`deliveredAt`/`readAt`/`idleAt` 记录投递与消费（core/model.ts:218-233,235-257）。
- 投递循环 `deliverQueued`（executor/dsh.ts:290-328）：先等该 ticket 的「后台停止」结束（停止以 cancel 收尾，会吞掉同时投递的消息），然后逐条 `deliverInput` —— 每条前重读 ticket 状态（已结束/换 assignment 就停）、必要时重建被外部删掉的 Session、`sessions.prompt(worker, input.id, text, 'steer')`。首条唤醒前 `WorkerSlots.reserve`（人消息用 'person' 槽），循环结束释放（dsh.ts:303-309,327）。
- 投递与「读」分离：`inputsDelivered` 只表示消息进了 Session 的 inbox；真正确认「模型已看到」是 `session/event` 的 `user/message` 且 `source.kind === 'dsh-superagent'`，用 `promptedId(input.id)` 反查 message id 后调 `engine.inputsRead`（dsh.ts:495-504）。这一区分让 `readUntil`/`unfinished`/`readBefore` 能判断「结束时是否还有没被读到的人消息」（core/model.ts:341-344；core/tickets.ts:19-20,350-353）。
- turn 结束 `workerIdle`（dsh.ts:601-672）：
  1. `handedOff(stored)` = (report 是 ready 或 ticket 有 attention，且 report 之后没有新投递) 或 `waitsForPerson` → 调 `engine.turnEnded` + `handOff`（停子 agent；把 shell job「留给人」，只收集其结束不唤醒；dsh.ts:588-600）。
  2. 否则「后台静默」等待 `untilQuiet`，**期间继续占槽**，最长 `BACKGROUND_LIMIT_MS = 30 分钟`；completion 结果以 `inject` 方式进 Session，不额外唤醒。
  3. 超时：杀掉超限 job 并 inject 一条说明，子 agent 放行；然后自动报 `waiting`，summary 取最后一条 assistant 文本 + 被杀 job 列表（dsh.ts:643-671），并 relay 到主 Session。
- 因此「ticket 阶段 idle」= 一次 turn 收束且无未决问题（core/stage.ts:9-21；docs/003 表格）。
- 失败重试：`agent/error` → `transient(error)` 判定（HTTP 408/429/5xx 或 ECONNRESET/ETIMEDOUT 等，dsh.ts:44-55）→ 最多 3 次，退避 `15s × 2^(n-1)`，用 `retry:<assignmentId>:<tries>` 的 prompt 续跑；非 transient 直接 `report(failed)`（dsh.ts:505-511,548-576）。
- `stop` 用 `store.afterCommit`：回滚就不取消（dsh.ts:357-370）；若 worker 的最后一句话就是 `ready`/`dropped` 且之后无新投递（`ownTurn`），不 cancel（它已经自己结束），但仍停后台工作。
- 关机 `shutdown` 有界 10 秒（`SHUTDOWN_STOP_MS`，dsh.ts:34,391-402）：停后台、放弃 job 收集、cancel 非 idle 的 agent 并 `whenIdle`。

## 11. 安全与信任模型（阅读实现时必须知道的前提）

- 两个 preset 都跑在 `danger-full-access`（sessions.ts:152；docs/006「Permissions and isolation」）。文档明确：这不是安全边界——worker 能以绝对路径执行程序、读 operator 的 home；要隔离就用独立 OS 账号（docs/003 结尾、docs/006）。
- 账号隔离靠 CLI 包装脚本而非进程隔离：`gh-agent`（`GH_CONFIG_DIR`）、`lark-bot`（`LARKSUITE_CLI_CONFIG_DIR` + `strict-mode bot`），见 docs/006「Accounts」；`resolveFeishuBot` 会拒绝非 bot 身份的 CLI（deployment.ts:125-126），`resolveDeployment` 要求能 push 到配置仓库（deployment.ts:104）。
- shim 只做 PATH 层拦截：`blockedCommands` 生成的 shim 直接 `exit 1`，但 `gh/git/lark-cli` 不可被禁（infra/environment.ts:18；policy.ts:88-89）；shim 内部先剔除自身目录再 exec 真正二进制（environment.ts:93-98）。
- git 侧：`GIT_ASKPASS=''`、`GIT_TERMINAL_PROMPT=0`、`user.useConfigOnly=true`、强制 GitHub credential helper；`verifyDirectory` 拒绝仓库本地配置里的 `credential.*` / `http.*extraheader`（environment.ts:106-115,149-156）。
- 面板/工具分权：改执行环境与 Source 账号只能在 panel（`panelOnlyEnvironment`/`panelOnlyAccounts`，settings.ts:45,51），代码注释明说这是防 prompt 注入的护栏而非 OS 边界。
- 出站内容约束：IM 100 词硬限（text.ts:3-14，Outbox 对 feishu 再校验一次，outbox.ts:29）；acknowledgement 在 schema 层就限词（tools/tool.ts:16-17）。
- 管理面只监听 127.0.0.1 + 同源 header 校验（http.ts:75-79,231）。
- 文档反复声明「prompt 只改告诉 agent 什么，不改插件允许什么」（prompts.ts:200 的 `scope` 文案）——权限边界在 gate/tool restrict，不在 prompt。

## 12. Feishu Source 速写（对照 GitHub 的第二种形态）

- kind 定义 `src/sources/feishu.ts:31-127`；三条后台循环 `Promise.allSettled([watch, backfillLoop, chatNamesLoop])`（feishu-loops.ts:18-19）。
- 实时事件：`spawn(lark-cli, ['event','consume','im.message.receive_v1','--as','bot'])`，readline 逐行读 stdout JSON，45 秒未 ready 判失败，用串行 `chain` promise 保序；重连退避：跑满 1 分钟 → 1s，否则翻倍到 60s（feishu-loops.ts:71-107）。关闭 Source 时 5 秒内停掉 consumer（feishu-loops.ts:56-62）。
- 归一化：trigger id `key('feishu', messageId)`（feishu-trigger.ts:18）；thread id `<chatId>:<rootId ?? messageId>`（feishu-trigger.ts:16）；channel address `{chat, message, root?, direct}`（feishu-trigger.ts:8-13）；`direct`（私聊）会影响 gate 的 follow-up 例外（policy.ts:205-208）。
- 历史回填 + 订阅线程轮询：游标 `KV.feishu.history:<chat>`、活跃 topic 映射 `feishu-history-threads`、每 thread 的 `thread-seen`/`thread-initialized`（kv.ts:55-57；feishu-loops.ts:166-267）。
- 图片：消息文本里的 image key → `lark-cli` 下载到临时目录 → `attachments.saveImage`；先检查模型 `inputModalities` 是否支持 image（feishu-image.ts:22-51）。
- 特有错误处理：飞书 232011（bot 不在群）被改写成带修复建议的 `CliError`（infra/commands.ts:49-54）；出站走 `commands.lark()`（自动加 `--as bot --format json`，commands.ts:103-112）。
- 结论：Feishu 证明「一个 Source 可以同时用 实时事件 + 历史回填 + 轮询」三套 IO，而 domain 层完全不知道；这正是 `SourceKind` 抽象的价值点。

## 13. 面板页面地图（问题 6 补充）

| Tab | 视图 | 主要端点 | 关键内容 |
| --- | --- | --- | --- |
| overview | `views/overview.ts:38-79` | `GET overview` | `problems[]`（setup / no-source / no-allowed / source-error / executor-paused / runtime-error / eval-overdue / eval-unavailable / outgoing）、等人处理的 ticket、worker 负载、24h trigger 流水统计、当前 policyVersion |
| source | `views/sources.ts` | `GET sources`、`POST sources/:id/labels`、`POST policy-sync/:id` | 每个 Source 的 health、被丢弃的 reply、名册同步与标签刷新 |
| trigger | `views/threads.ts` | `GET threads`、`GET threads/:key`、`POST threads/:key/unsubscribe`、`POST triggers/:id/requeue` | 按 subscribed/evaluating/recent/all 过滤的 thread 列表；thread 时间线（可 around 某个 trigger）与决策历史 |
| eval | `views/threads.ts` + `client/eval.tsx` | `GET decisions`、`POST decisions/:id/dismiss` | 决策日志（work/stop/ignore/unavailable/all，可看 24h）；同页还是 Eval 设置组：规则编辑器、每 Source 的 admission 矩阵、模型、mode、超时 |
| execution | `views/tickets.ts` | `GET tickets`、`GET tickets/:id`、`POST tickets/:id/{retry,stop}`、`POST executor/pause` | 按 stage 过滤的 ticket 列表；详情含 assignment/Input/attention/执行环境变量；暂停开关 |
| settings | `views/settings.ts` + `client/settings.tsx` | `GET settings`、`PUT settings/:block`、`GET policy/history`、`PUT prompts`、`POST prompts/preview`、`POST setup/check`、`GET models` | 5 个分组 source/eval/execution/prompts/deployment；每块独立 revision 的乐观并发 + 版本对比 |
- 术语表 modal 由 `client/locales.ts` 的 `GLOSSARY`/`GLOSSARY_VALUES` 渲染（client/app.tsx:27-55），把域概念（Ticket/Mandate/Evaluation…）双语解释给操作者——这是「少概念」哲学在 UI 上的体现。
- 列表/详情全部服务端分页（`offset`/`limit` 由 zod `coerce` + `catch` 兜底，http.ts:138-146），客户端只做 `LoadMore` 叠加。

## 14. 文档声明的设计取舍（理解「为什么不这么做」）

docs/001-domain.md:45-58 的「Rejected concepts」表列出了 12 条明确拒绝的设计，其中对复刻最有参考价值的：

- 不引入 Principal/Membership 实体，也不跨 Source 映射身份（人是 Trigger 的元数据）。
- Eval 不调度自己的延迟 Trigger（需要等待的东西本身就是一个 Source）。
- 没有「waiting / revoked Eval」状态：超时就把 Trigger 重新入队或记 `unavailable`。
- 一个 Thread 可以有多张 ticket（不必一 Thread 一 ticket）。
- 没有「append 到 ticket」这类 Decision：追加 = Subscription fan-out，不需要 Eval。
- Subscription 上不做 admission 检查（Mandate 把授权与上下文分开）。
- Correlation 只加上下文，永不路由。
- Ticket 状态不跟随 DSH Session（可被交接、复活、多个 Executor）。
- Policy 变更不取消正在跑的 ticket，只记录并投递变更。
- worker `failed`/`blocked` 时**不**锁死它的全部工具（否则人无法直接在 Session 里继续），只暂停自动输入。
- 「在等人」必须来自结构化字段，不从报告的自由文本推断。

这些取舍在代码里都能找到对应实现点（例如第 4 条见 `followupOwners`，第 9 条见 `policyEffects`+`policy-changed` Input，第 10 条见 `Assignments.report` 的 `automatic()` 过滤，tickets.ts:14,238-239）。

## 15. 运维面与健康语义

- `scripts/dsh-superagent` 是一个 Python3 脚本，用 tmux 管一个 DSH profile（默认 `superagent`）：`status/start/restart/stop`，退出码语义 0 正常 / 1 停或重复或不可达 / 2 有组件（如 Source）报错 / 3 等待 setup，且注释明确「restart 修不了 2 和 3」（scripts/dsh-superagent:1-14）。
- 健康条目单一写者：`runtime`（Passes 回报）、`evals`（每次 pass 后）、`models`（Sessions/RetryHealth）、`worker`（DshExecutor）、6 个 effect kind、Source kind 自己的名字、`sync:<id>`（Settings）；`HealthBoard.claim` 重复即抛错（infra/health.ts:17-37；docs/007 表）。
- `RetryHealth` 从 session 事件流里识别「模型预算耗尽」（401/403/429 与 AUTH/RATE_LIMIT 不算；认 `budget_exceeded` / 「Budget has been exceeded」），聚合成 `models` health 与 ticket 卡片上的 `model_retry`（app/retry-health.ts:1-40；sessions.ts:218-227）。
- setup 失败不阻塞面板：`registerHttp` 在 `setup.run` 之前（runtime.ts:202-206）；`SetupProblem{code, place}` 决定面板把用户导到哪个设置页（client/route.ts:21-22）。setup 读取的账号字段变化会触发整插件重启（settings.ts；examples/profile.cordis.patch.yml 注释）。
- 升级/迁移策略：只支持 10→11 一跳，更老要求换 stateDir 重开（migration.ts:22-23）；schema 更新在单事务里完成，失败保持原版本（store.ts:92-100）。
- 一个 profile 一个实例：stateDir 锁 + 面板只绑 loopback（runtime.ts:91-94；http.ts:231），因此不需要多实例协调。

## 16. 速查索引

- 组合根 `src/app/runtime.ts:59-253`；插件入口 `src/index.ts:10-25`；bundle patch `cordis.patch.yml`。
- 域入口 `src/core/engine.ts:24-258`；part 基类 `src/core/part.ts:24-80`；不变式谓词 `src/core/model.ts:318-353`。
- 授权 `src/policy.ts:167-242`；admission 常量 `src/admission.ts:9-13`。
- 执行器关键常量：`PREPARE_TIMEOUT_MS 10min`、`TRANSIENT_TRIES 3`、`TRANSIENT_BACKOFF_MS 15s`、`BACKGROUND_LIMIT_MS 30min`、`SHUTDOWN_STOP_MS 10s`（executor/dsh.ts:28-36）。
- 扩展契约 `src/sources/kind.ts:9-114` + `src/sources/host.ts:23-66`；cookbook `docs/008-cookbook.md`。
- 持久层 `src/app/store.ts:30-120,140-162`；迁移 `src/app/migration.ts:20-80`；KV 注册表 `src/kv.ts:21-58`。
- 工具 `src/app/tools/main.ts`、`src/app/tools/executor.ts`、`src/app/resources.ts:26-52`。
- 面板 `src/app/http.ts`、`src/app/api.ts`、`src/app/views/*`、`src/client/{app,api,route,index}.tsx`。

## 17. 推测与未验证项（供复核）

- 「面板可以在 mjs 零依赖插件里复用」判定为**推测**：依据是 `slots.register` 接收 React 组件、client 构建成 CJS 并由宿主 `window.__ModuleLoader__` 装载（tsdown.config.ts:13-14；client/index.tsx:50-58），未在 DSH 源码中验证是否存在直接从 mjs 注册组件的路径。
- cookbook 提到的「hourly check 会通知 operator」（docs/008-cookbook.md:79）在本仓库内没有找到实现代码，**推测**在该仓库的运维脚本/外部 cron 中（scripts/dsh-superagent 只做 status/start/restart）。
- `Passes` 2 秒 tick 与 `evaluateDue` 的暂停语义（暂停期间 deadline 顺延）已按代码与注释确认（passes.ts:28；evals.ts:35-46），但「暂停恢复后 Eval 一定在下一 tick 重启」依赖 Sources/Settings 触发 `request()`，未逐路径穷举。
- 未读全的文件（不影响上面结论，但细节可能更多）：`src/app/cache.ts`、`app/effects` 之外的 `app/settings-history.ts`、`client/draft.tsx`/`settings-kit.tsx` 的表单草稿机制、`sources/github-pull.ts` 的 PR 认领细则、`sources/feishu-read.ts` 的 `around/root/parent` 分页。
- 行数统计来自 `wc -l`（src 15,205 行；59 个 spec；`it(`/`test(` 合计约 921 处），未做覆盖率分析。
