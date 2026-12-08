# dsh-science 集成面图谱（integration-surface map）

> 目的：为「superagent 式主动层」（Sources → Trigger → Gate/Assessment → Ticket → Executor Session → Channel/Report → Panel attention queue）
> 找出本仓库**现成的挂点、契约与约束**。只读调研，未改动任何源文件。
> 采集时点：本仓库工作分支 `feat/sci-workbench`，`package.json` version `0.3.1`，
> 全局 DSH `0.2.0-rc.2`（`~/.nvm/.../@deepseek-ai/dsh`）。工作树有未提交的新子系统（见 §8）。
> 标注「推测」的条目是推断，未在运行时验证。

## 0. 阅读范围

- `README.zh.md`（250 行全读）、`docs/topology.md`、`docs/development.md`、`docs/dsh-0.2-compatibility.md`、
  `docs/hub-application.md`、`docs/branching.md`、`docs/workspace-isolation.md`、`docs/workbench.md`、
  `docs/remote-compute.md`、`docs/ngs-run-card.md`（未跟踪）、`docs/sidebar.md`/`docs/roadmap.md`/`docs/aside.md`（目录级略读）。
- `engines/core.mjs`（406 行全读）、`engines/scientific-reviewer.mjs`（415 行全读）、
  `engines/workbench.mjs`（前 160 行）、`engines/research-loop.mjs`（尾部 + 导出 + 锁/评审门禁）、
  `engines/artifact-registry.mjs`、`engines/remote-compute.mjs`、`engines/roadmap*.mjs`、
  `engines/aside.mjs`、`engines/*-ui.mjs`、`engines/http-guard.mjs`（全读）、
  `engines/ngs-*.mjs`（未跟踪，头部）、`packages/dsh-model-tier/engines/model-tier*.mjs`（挂点段）。
- `preset/agent.cordis.yml`（362 行全读）、`preset/cordis.patch.yml`（前 120 行，生成物）、
  `preset-biomni/agent.cordis.yml`（前 180 行）、根 `cordis.patch.yml`（200 行全读）、`package.json`、`scripts/*`、
  `test/*`、`.github/workflows/*.yml`、`.science.log`、`.biomni/`。
- 参考（非同仓）：`.research/superagent-prototype/`（目标架构的文档与 TS 原型，15 954 行）。

## 1. 能力清单（capability inventory）

### 1.1 平面区分（最重要的一条）

| 平面 | 载体 | 能放什么 | 证据 |
| --- | --- | --- | --- |
| **Profile bundle / HOST 平面** | `package.json` `dsh.bundle.patch` → 根 `cordis.patch.yml` | 注册**服务**的行（`webServer` 前缀路由、`llm.registerAdapter`、`agent/request` 监听）、profile 级工具、两个 preset 的注册补丁 | `package.json` L~86-96；`cordis.patch.yml`；`preset/agent.cordis.yml` L140-144 |
| **Agent preset 平面** | `preset/agent.cordis.yml` → `preset/cordis.patch.yml`（生成）；`preset-biomni/*` | 只放**工具行/人格/标准工具层**（无服务），按 agent 隔离 | `preset/agent.cordis.yml` L10-18、L140-144 |
| 规则 | 会注册进程级服务（虚拟 provider、webServer 路由）的行**装不进 preset**（`dsh-agent-presets` 拒绝无 isolate 的服务行） | — | `packages/dsh-model-tier/README.zh.md`「为什么是 HOST 平面」 |

引擎源在 `engines/`，preset 侧是**镜像副本** `preset/engines/` + `preset-biomni/engines/`，
由 `scripts/sync-engines.sh` 强制 SHA-256 一致（**新增引擎必须同时改该脚本的 SCI_FILES/BIO_FILES 列表**）。

### 1.2 引擎清单

| 引擎 | `name` / `inject` | 工具（数量） | 状态文件 | HOST 路由 | UI |
| --- | --- | --- | --- | --- | --- |
| `engines/research-loop.mjs` | `science-research-loop` / `["tools"]` | `research_init/state/hypothesis/experiment/findings/phase/review/report`（8） | `research-manifest.json`（schema 2，加载时迁移）+ `.science.log`（NDJSON 审计） | 无 | 工具卡片 |
| `engines/artifact-registry.mjs` | `science-artifact-registry` / `["tools"]` | `artifact_save/list/show/reproduce/diff/verify/deprecate`（7） | `artifacts/<name>/v<N>/artifact.json` + `provenance.md` + `artifacts.json` 索引 | 无 | 工具卡片 |
| `engines/remote-compute.mjs` | `science-remote-compute` / `["tools"]` | 主机 6 + 白名单 3 + `remote_exec` + 作业 6 = **16** | `$DSH_HOME/remotes/hosts.json`；`<root>/.dsh/remotes/{jobs,allowlist}.json` | 无（另有 ui 引擎） | 工具卡片 + 设置页 |
| `engines/workbench.mjs` | `science-research-workbench` / `["tools"]` | `research_workbench`、`research_project_{list,show,register,classify}`（5） | `<工作台根>/.dsh/workbench.json` | 无 | 设置页「科研工作台」 |
| `engines/roadmap.mjs` | `science-roadmap` / `["tools"]` | `roadmap_init/show/node_add/node_update/node_history/node_revert/link/apply/layout/render`（10） | `<root>/.dsh/roadmap.json`（节点版本 append-only） | 无 | 画布面板 + AI 生成 |
| `engines/scientific-reviewer.mjs` | `science-scientific-reviewer` / `["llm"]` | **0**（纯 HOST 钩子） | `<root>/.reviewer/state.json`（快照+lastReviewAt）、`.reviewer/gate` 标记 | 无 | 通过 `research_*` 尾巴提示 |
| `engines/aside.mjs` | `science-aside` / `["webServer"]` | **0**（8 个 POST 方法） | `$DSH_HOME/dsh-science/aside/<sessionId>.json`（schema 1，threads/rounds/anchor） | `/dsh-science/aside` | 右栏 tab + Turn 便签 + 左栏树 |
| `engines/remote-hosts-ui.mjs` | `science-remote-hosts-ui` / `["webServer"]` | 0（REST） | 复用 remote-compute 的 hosts/allowlist/jobs | `/dsh-science/remote-hosts` | 设置页「远程主机」 |
| `engines/workbench-ui.mjs` | `science-workbench-ui` / `["webServer"]` | 0（`config/overview/list/classify/register/remove`） | 复用 workbench 注册表 | `/dsh-science/workbench` | 设置页「科研工作台」 |
| `engines/roadmap-ui.mjs` | `science-roadmap-ui` / `["webServer"]` | 0（画布 CRUD + 版本 + layout + **宿主侧 LLM 生成**） | 复用 roadmap | `/dsh-science/roadmap` | 画布面板 |
| `engines/sidebar-ui.mjs` | `science-sidebar-ui` / `["webServer"]` | 0（`config/pins/pin/unpin/reveal/open`） | `$DSH_HOME/dsh-science/sidebar.json`（schema 1） | `/dsh-science/sidebar` | 侧栏三段式 |
| `engines/biomni-{registry,retriever,plan,reflect}.mjs` | `biomni-*` / `["tools"]` | 资源 4 + 检索 1 + 计划 3 + 反思 2 = **10** | `.biomni/{registry.json,plan.json,reflect.jsonl}` | 无 | 工具卡片 |
| `packages/dsh-model-tier/engines/model-tier.mjs` | `dsh-model-tier` / `["llm"]` | 0（虚拟 provider `model-tier`） | `$DSH_HOME/model-tier.json` | — | — |
| `packages/dsh-model-tier/engines/model-tier-ui.mjs` | `dsh-model-tier-ui` / `["llm"]` | 0 | 复用 | `/dsh-model-tier` | 设置页「智能分档」 |
| `engines/ngs-run.mjs` + `ngs-observation.mjs` + `ngs-run-ui.mjs` | `science-ngs-run` / `science-ngs-run-ui`（**集成进行中**，见 §8） | `ngs_plan/run/observe/cancel/list`（5） | `<root>/.dsh/ngs/{plans/<id>.json,runs.json}` | `/dsh-science/ngs`（GET `run`/`list`） | `tool.call.toolview` 卡片 |

工具注册总量（挂载现状）：research 8 + artifact 7 + remote 16 + workbench 5 + roadmap 10 +
biomni 10 = **56 个 agent 工具**；外加 model-tier 虚拟 provider。NGS 再 +5（`ngs_plan/run/observe/cancel/list`，
已在 `cordis.patch.yml`/preset 挂载，集成进行中，见 §8）→ 落地后 **61 个**。

### 1.3 「运行中的子系统」——五种研究本体并列

1. 科学模式（research_* 循环 + artifact_* + roadmap_* + reviewer）。
2. Biomni 模式（资源宇宙 → 检索 → 计划 → 反思）。
3. 科研工作台（多项目分类与状态聚合）。
4. 远程计算（SSH/SLURM 长任务）。
5. NGS 运行卡片（计划校验和 + 原生审批 + 观测 + 对话内卡片；集成进行中，见 §8）。

### 1.4 preset 内容

`preset/agent.cordis.yml`（362 行，可编辑源）：

- `persona`（`@deepseek-ai/dsh-persona`，**只有 `config.prefix`**，`suffix` 空）：研究人格 + 会话开始协议
  （`research_state`→`research_init`→`todo_write`/`create_goal`）+ ReAct 循环 + 技术路线图 + 工件溯源 +
  remote compute + 评审职责 + 文献/并行 + 边界 + **工作区隔离（强制）**。L35-131。
- 6 个本地引擎行（相对路径 `./engines/*.mjs`）：research-loop L147、artifact L151、remote-compute L160
  （`requireApproval: true` / `requireHostAccess: true`）、**NGS L166-171（集成中，`science-ngs-run` + `requireApproval: true`）**、
  workbench L173、roadmap L184（行号为本次调研时，NGS 插入后下方行下移）。
- 标准工具层（从 stock `standard` preset 克隆）：`tool-bash`/`tool-pwsh`（`!!js` 平台表达式）、`tool-fs`、
  `tool-fs-search`、`tool-jobs`、`skill-filesystem`+`tool-skill`、`command-goal`+`tool-goal`、
  `planning` group（`isolate: planMode`，长 `section`）、`compaction` group（`isolate: compaction/toolResultPruner`）、
  `delegation` group（`subagent`/`subagent_fork` continuable、`workflow-ptc`、`tool-ralph` maxRounds 64）、
  `tool-ask-user`、`tool-todo`（allowParallelInProgress）、`tool-web`（**`fetch: false`，产品决定**）、`present`。
- `preset/cordis.patch.yml` 由 `scripts/build-preset-bundles.mjs` 生成：`id: preset-science`、
  `name: 科学模式`、`order: 20`、`config.plugins` = 上述行，且 `./engines/` 被改写为
  `dsh-science/engines/`（子路径导出，0.2.0-rc.2 的 preset 注册方式）。
- `preset-biomni/agent.cordis.yml`：Biomni persona（Retrieve→Plan→Execute→Reflect→Solution）+ 4 个 biomni 引擎，
  其余标准行与科学模式一致；生成补丁 `id: preset-biomni`、`order: 21`。

根 `cordis.patch.yml`（200 行）按顺序 insert 15 行：research-loop、artifact-registry、remote-compute（带审批配置）、
remote-hosts-ui（**行名必须是包根 `dsh-science`**，否则 `dsh.client` 解析不到、客户端 bundle 被静默跳过，L26-29）、
workbench、workbench-ui、roadmap、roadmap-ui（`ai.model`＝zai-coding-cn/glm-5.3/effort high）、sidebar-ui、
biomni×4、scientific-reviewer（`config.model` 同上 + triggers + `gate: false`）、model-tier、model-tier-ui、aside
（`maxThreadsPerSession: 50`、`maxConcurrent: 3`）。人格行默认注释（profile 级人格会影响全部 agent）。

### 1.5 技能（14 个，`skills/<name>/SKILL.md`，frontmatter `name/description/whenToUse`）

`artifact-provenance`（工件归档与溯源时机）、`bioinformatics-habits`（INTAKE→ROUTE→GATE→RUN→EVIDENCE 五段 + 12 条习惯）、
`bioinformatics-toolkit`（比对/变异/组装/系统发育工具链）、`biomni-agent`（Biomni 协议）、
`conda-environments`（环境固定/导出）、`data-inventory`（数据清单+授权边界）、`literature-connector`（lit/ + references.bib）、
`manuscript-writing`（手稿流水线）、`ngs-analysis-workbench`（受控 NGS 流水线策略）、`parallel-delegation`（subagent 轨道）、
`remote-compute`（SSH 长任务协议）、`research-loop`（ReAct 协议）、`science-project-setup`（脚手架）、
`scientific-reviewer`（评审处置 + 引擎缺席兜底）。

技能带**领域包**：`skills/bioinformatics-habits/packs/`（`index.json` + 每包 `registry.json`，5 个 hook），
由 `scripts/validate-skill-packs.mjs` 硬校验（schema_version `0.1.0`、maturity ∈ execution|planning、intake_fields 等）。

## 2. 工具 / 引擎编写契约

### 2.1 模块形状（零依赖 cordis 插件）

```js
export const name = "science-xxx";        // 引擎 id，与 cordis.patch.yml 的 id 独立
export const inject = ["tools"];          // 或 ["webServer"] / ["llm"]；服务未就绪不 apply
function apply(ctx, config = {}) { ... }
export { apply };
```
证据：`engines/workbench.mjs` L31-32；`scientific-reviewer.mjs` L26-29；`aside.mjs` L26-27。

- **config 归一化手写**（无 schemastery）：`DEFAULTS` 常量 + `normalizeConfig()` 逐字段 `typeof`/`Number.isFinite`
  兜底（`scientific-reviewer.mjs` L32-71 是范本；`remote-compute.mjs` L747 直接 `config.requireApproval !== false`）。
- 允许导出**纯函数/复用函数**给宿主 UI 或其它引擎：`research-loop.mjs` L384 `recordReview(root, input, lockOpts)`；
  `workbench.mjs` 导出 `loadRegistry/saveRegistry/discoverProjects/projectView/...`（L22-25 注明由 `workbench-ui.mjs` 复用）；
  `ngs-run.mjs` 导出 `observeRunAt/listRunsAt/createPlan`（供 `ngs-run-ui.mjs`）；`roadmap.mjs` L1989 批量导出。
  ——**这是「工具 + REST 同源」的既定做法**：UI 路由不复制业务逻辑，直接 import 引擎导出。

### 2.2 工具注册（`core.makeTool`）

`ctx.tools.register(core.makeTool({ name, description, parameters, execute, presentTitle, outputSchema, audit }))`
（`workbench.mjs` L554 等；`research-loop.mjs` L763 等）。`core.makeTool`（`core.mjs` L352-396）做四件事：

1. `compileParams(parameters)`：扁平参数表（`{k:{type,description,required}}`）→ object-rooted JSON Schema；
   已是 object-rooted 则透传（`core.mjs` L301-314）。原因：provider 要求顶层 `type:"object"`（注释 L270-276）。
2. `output.schema = outputSchema ?? {}`：**不声明结构化契约时必须给 `{}`**——旧的 `{type:"string"}` 会让返回对象的工具
   被判 `INVALID_TOOL_OUTPUT`（注释 L359-366，biomni 10 个工具曾全挂）。
3. `sanitizeJson`：深清洗 undefined/NaN/Infinity/函数/循环引用，保证 lossless JSON（L322-337）。
4. `audit` 钩子：成功/失败都 `appendAudit(<root>/.science.log, {tool, ok, code})`（L253-261、L371-388）。
   失败以 `throw sciErr(code,msg)` 抛出（宿主展示给模型），**不吞成字符串**。

工具渲染：字符串原样，其余 `JSON.stringify(…, null, 2)`（L346-350）。

### 2.3 状态读写原语（全部在 `core.mjs`）

| 原语 | 行为 | 位置 |
| --- | --- | --- |
| `sciErr(code, msg)` | Error 带 `.code`，错误码体系：`ERR_NOT_INIT/NOT_FOUND/VALIDATION/PATH/IO/QUOTA/LOCK_TIMEOUT/CONFLICT/REVIEW_GATE/HOST/SSH/ACCESS/LIMIT/APPROVAL/REMOTE`（另有各引擎私有码如 `ERR_TARGET`、`aside/*`） | L23-44 |
| `readJson(p, fallback)` | ENOENT→fallback；解析失败抛 `ERR_IO` | L122-135 |
| `writeFileAtomic` / `writeJsonAtomic` | tmp + rename（同目录原子），读方永不见半截 | L139-158 |
| `withFileLock(file, fn, {timeoutMs=10000, staleMs=30000})` | `O_EXCL` lockfile + mtime 陈旧回收 + 超时 `ERR_LOCK_TIMEOUT` | L164-207 |
| `sha256Stream(p)` | 流式哈希（大文件不爆内存） | L211-220 |
| `resolveCwd(exec)` | **只认 `exec.agent.session.header.cwd`**，回退 `process.cwd()` | L82-90 |
| `findProjectRoot(start, markers)` / `resolveRoot(args, exec, markers)` | 向上找 marker；**HOME 永不作为项目根** | L96-118 |
| `nextSeqId(items, prefix, pad)` | 最大编号+1（删除/并发不碰撞） | L241-249 |
| `appendAudit(root, entry)` | `.science.log` NDJSON，best-effort | L253-261 |

约定：**写方必须持锁**（`withFileLock` 包住读-改-写），读方不加锁（原子写保证）。范本：`ngs-run.mjs` `withRuns()` L227-239。
project root 探测的 marker 优先级：`research-manifest.json` → `.dsh` → `.git` → 会话 cwd（`docs/remote-compute.md` §注册表与项目根）。
**拿不到 cwd 时 fail-closed**（白名单/作业注册表绝不回退进程 cwd）。

### 2.4 HOST 侧 REST 引擎（`*-ui.mjs`）

固定四段式（`workbench-ui.mjs` L128-158、`aside.mjs` L747-770、`ngs-run-ui.mjs` L62-99）：

```js
const webServer = ctx.get("webServer");
if (!webServer) return;
const disposer = webServer.register({
  kind: "prefix", path: "/dsh-science/xxx",
  async handler(req, res) {
    if (req.method !== "POST") return send(res, 405, ...);        // 只 POST
    if (!isTrustedLocalRequest(req)) return send(res, 403, ...);  // http-guard
    const name = url.split("?")[0].replace(/^\/dsh-science\/xxx\/?/, "").split("/")[0];
    const body = await readBody(req);
    send(res, 200, await byName[name](body || {}));               // 业务错误也是 200 + {ok:false,error}
  },
});
ctx.on("dispose", disposer);
```
`http-guard.isTrustedLocalRequest`（`engines/http-guard.mjs` 全 81 行）：有 Origin 必须与 Host 同 authority；
无 Origin 只放行回环 Host（桌面壳 `dsh-app://` 转发会删 Origin）；`Sec-Fetch-Site: cross-site` 一律 403。
`ngs-run-ui.mjs` 用 GET（`?cwd=` 显式传会话工作目录）——因为它要 2.5s 轮询，且路由无 agent 上下文，
故 `resolveRootForCwd()` 构造等价 exec 形状（L47-52）。**这是「宿主侧拿不到 agent 上下文」的公开绕法**。

### 2.5 挂载与客户端打包

1. 引擎文件 → `cordis.patch.yml` 加 `- id: … / name: dsh-science/engines/x.mjs`（bundle 形态，**子路径导出**，
   相对路径会 `ERR_MODULE_NOT_FOUND`，`cordis.patch.yml` L4-8 + README FAQ）。
2. 要进科学模式 → `preset/agent.cordis.yml` 加 `- id / name: ./engines/x.mjs`，然后
   `node scripts/build-preset-bundles.mjs` 重新生成 `preset/cordis.patch.yml`（`--check` 是 CI 门禁）。
3. `bash scripts/sync-engines.sh` 把 `engines/x.mjs` 复制到 `preset/engines/`（脚本内 SCI_FILES 列表要显式加文件名，否则不镜像）。
4. 客户端：`client/remote-hosts-ui/src/*.js` 由 `scripts/build-client-bundle.mjs` **按数组顺序拼接**成
   `lib/client.js`（`__ModuleLoader__.load({ id:"dsh-science", factory })`，factory 注入 `React` + `h = React.createElement`）。
   新增 source 文件必须加入该脚本 `sources` 数组，并跑 `node scripts/build-client-bundle.mjs`；
   `--check` 比较 SHA-256，已列入 `npm test`。`package.json`：`exports["./client"]` +
   `dsh.client = { platform: "web", inject: ["@deepseek-ai/dsh-client-ui-settings"] }`。
   **一个包只能有一个 client bundle**（DSH 按包名只解析一个 `exports["./client"]`），因此多面板必须拼接。
   注意：NGS 集成同时给脚本加了 `stripExports()`——源文件现在可以写 `export`，构建时剥掉行首 `export `（同作用域共享顶层名）。
   新增面板的**顺序**要求：被引用者在前、`index.js` 最后；否则 `applyXxx is not defined`（运行时报错，`--check` 只查哈希 → 不报）。
5. 客户端可用 slot（从源码反推）：`settings.section`（id `remote-hosts` order 5、`workbench` order 4、`roadmap`、model-tier）、
   `tool.call.toolview`（key=`ngs_plan`/`ngs_run`）、`conversation.chat.turnTail`（aside 便签）、
   `conversation.chat.assistant-actions`、`sidebar.right.pane.tab`、`sidebar.workspaces.session.menu.item`；
   服务：`ctx.get("slots")`、`ctx.get("sidebarRight")`（`openTab`）、`ctx.get("sidebarRightTabs")`、
   `ctx.get("workspaces")`、`ctx.get("sessions")`。侧栏原生 `sidebar.workspaces` 是 **single slot**，插件无法再注册（`index.js` L230-231）。
   **slot 是最便宜的「新 UI 面」入口**：一个 `applyXxx(ctx)` 函数 + `slots.inject(...)` 即可，无需新 bundle、无需新包。

## 3. 事件 / 生命周期钩子现值（主动层可复用的确切扩展点）

| 扩展点 | 谁在用 | 用法与语义 | 位置 |
| --- | --- | --- | --- |
| `ctx.on("agent/request", async (payload, next) => …)` **waterfall** | scientific-reviewer；model-tier | `await next()` 之后（turn 边界）做观察；reviewer 用 `void (async()=>{…})()` **不阻塞请求链**，`inFlight` Set 防重入；payload 里取 `sessionId`，再用 `ctx.agents.get(sessionId)` 拿 agent/session（`session.meta.origin === "subagent"` 跳过） | `scientific-reviewer.mjs` L371-412；`model-tier.mjs` L679-700 |
| `ctx.llm.stream({provider, model, messages, maxTokens, temperature, reasoningEffort})` **独立调用**（不经会话、不经 model-tier） | scientific-reviewer（评审）、roadmap-ui（AI 生成）、aside（每轮旁支） | **`content` 必须是块数组** `[{type:"text",text}]`（注释明说是 model-tier 实测约束）；forEach `chunk.type === "text-delta"` 累加；`Promise.race` 加超时；`finally` 里 `iter.return?.()` | reviewer L326-349；roadmap-ui L223-260；aside L464-510 |
| `ctx.llm.registerAdapter([VIRTUAL_PROVIDER], adapter)` | model-tier | 进程级适配器注册表；`adapter.listModels/prepareCall/stream` 可改写 provider/model 后 `yield*` 派发真实适配器 | `model-tier.mjs` L535-660、L702 |
| `ctx.get("agentDefaultModel").currentSelection()` / `.saveSelection()` | reviewer（回落评审模型）、roadmap-ui、aside、model-tier | 全局默认模型读取/写回 | reviewer L297-311；roadmap-ui L211 |
| `ctx.get("approval").request({agent, toolName, callId, reason, signal})` → `"allowed-once"` | remote-compute（作业提交/授权）、ngs-run（ngs_run） | 服务不可用即 **fail-closed**（抛 `ERR_APPROVAL`）；`approve:false` 显式跳过，仅无人值守/测试 | `remote-compute.mjs` L514-530、L1361-1370；`ngs-run.mjs` L826-843 |
| `ctx.get("webServer").register({kind:"prefix", path, handler})` + `ctx.on("dispose", disposer)` | 6 个 `*-ui` 引擎 | 见 §2.4 | 同上 |
| `ctx.logger.info/warn` | 全部 | 前缀 `[engine-name]` | — |
| `ctx.on("dispose", fn)` | aside/model-tier/ui 引擎 | 清理在途流与定时器 | aside L769 |
| **未被本仓库使用的 DSH 0.2.0-rc.2 事件（推测可用）** | — | 从安装包 `dsh-agent-loop` / `dsh-agent` 反查：`session/event(session, event)`（含 `turn/start`、`turn/end`）、`tool/call`、`tool/result`、`agent/pre-step`、`agent/status`、`agent/inbox/{inserted,spliced,claimed,discarded}`、`llm/stream`、`approval/{asked,decided,policy}`、`goal/change`、`session/{created,disposed}`；另有 `dsh-schedule` 包（cron/at/every） | `~/.nvm/.../dsh-agent-loop/lib/index.js:319,943,1027`；types `Events` 段 |

**关键判断**：本仓库现在只有一条真正的事件观察线（`agent/request`，且仅 turn 边界），
没有监听 `tool/call`、`tool/result`、`session/event`、`turn/end` —— 主动层若要「看到每一步动作」，
`session/event`/`tool/result` 是现成但**未被消费**的入口（推测，需在 0.2.1-rc.3 上复核）。

## 4. 现有「主动 / 异步」原语与缺口

### 4.1 已经「不需要用户下一步指令」就会跑的东西

1. **scientific-reviewer**：turn 边界观察 + 磁盘快照 diff（`takeSnapshot` L84-101 / `detectTriggers` L105-132）
   → 满足条件就**自己发 LLM 调用 → 落盘 reviews/R0n**。但触发源仍是「用户在某个会话里发了一次请求」，
   且 `minIntervalSec` 只是防抖（默认 180s），**没有定时器、没有跨会话驱动**。
2. **aside**：用户点开才调 `ctx.llm.stream`（旁支不写 session log、不发 session 事件）——「旁路上下文」范式已成立，
   但完全由浏览器请求驱动（`poll` 轮询增量）。
3. **NGS 卡片**（集成中）：浏览器 2.5s 轮询 `/dsh-science/ngs/run` 刷新运行态；状态推进（runs.json）由**路由请求侧**完成，
   等于「用浏览器当心跳」——这是本仓库第一次出现**持续观测循环**，但宿主侧仍无定时器。
4. **remote-compute**：`remote_status` 才推进 `running→succeeded/failed/killed`（一次性 ssh 探测 + 落盘），
   `remote_pull` 可由 `remote_status pull=true` 顺带触发。**没有后台轮询**（全仓无 `setInterval`，只有命令超时 `setTimeout`）。
5. **workbench**：只读聚合（读 manifest/artifacts/jobs），无主动推送。
6. **roadmap-ui AI 生成**：宿主侧按钮触发的一次 LLM 调用 + `applySpec` 原子落盘。

### 4.2 缺什么（相对 superagent 目标形态）

| 目标部件 | 本仓库现状 | 差距 |
| --- | --- | --- |
| **Sources（外部事件源）** | 无。所有事件来自「用户消息」或「浏览器请求」 | 缺 GitHub/IM/文件监听等 source 插件；`agent/request` 不是 source |
| **Trigger 持久化 + 去重** | reviewer 的 `.reviewer/state.json` 快照可视为最简 Trigger 记录；无 id/去重/主题化 | 缺 trigger 表、thread 概念、correlation |
| **Gate / Assessment** | reviewer 的 `detectTriggers` 是「规则闸门」；`gate: true` 写 `.reviewer/gate` 做**下游门禁**（`ERR_REVIEW_GATE`）；model-tier 有可选 LLM 分类器 | 无「接不接这个活」的决策对象（accept/stop/ignore/unavailable），无 Policy 版本 |
| **Ticket** | 无。最接近的是 manifest 的 hypothesis/experiment + roadmap 节点 + reviewer 待处理评审 | 缺工单聚合、状态机（open/pending/working/waiting/ended）、outcome |
| **Executor Session** | 有 `subagent`/`subagent_fork`（preset delegation group）、`workflow-ptc`、`tool-ralph`；model-tier 可按 `origin==="subagent"`/`delegationDepth` 分档 | 没有「程序化创建/驱动会话」的引擎（无 `ctx.agents.create` 用法、无 background 执行器） |
| **Channel / Report** | 只有「工具结果尾部提示」（`research_*` 附「待处理评审」）和设置页/面板 | 无 outbox、无主动发消息、无 inbox 投递（DSH 有 `agent/inbox/*` 服务但本仓库未用，推测） |
| **Panel attention queue** | 设置页（workbench/roadmap/remote-hosts/sidebar/aside）+ 对话内卡片 | 无「需要人」优先队列；workbench 的 `pendingReviews` 是最接近的信号（`workbench.mjs` L127） |

**结论（可直接写进方案）**：本仓库的「异步」全部是**请求驱动 + 磁盘状态**，
没有任何宿主侧后台循环；做主动层必须新增一个「宿主侧常驻调度器」（timer/effect）或引入 DSH 的 inbox/schedule 服务 ——
这是与现有全部引擎正交的新能力，也是最大的架构增量。

## 5. 约束（硬约束，违反即挂载失败或静默失效）

1. **DSH 版本**：`peerDependencies` `>=0.2.0-rc.2 <0.3.0`（`package.json`）；CI/发布钉 `0.2.0-rc.2`
   （`.github/workflows/ci.yml`、`docs/branching.md` §二）；文档另称已在 `0.2.1-rc.3` 修过 `{{cwd}}` 回归
   （`docs/development.md` §v0.3.1）。**任何新引擎都要在这两个版本上各跑一次真机**（推测：CI 只钉 rc.2）。
2. **提示词变量严格模式**：`{{name}}` 未注册 → 整段 system prompt 组装抛错（会话「能挂载、一说话就炸」）。
   只允许 `provider` / `model`；`{{cwd}}` 自 0.2.1-rc.3 移除，改写「runtime context 里的 Current working directory」。
   策略模块 `scripts/preset-prompt-variables.mjs`（`REGISTERED_PROMPT_VARIABLES`、`PROMPT_TEXT_FIELDS`），
   门禁 `scripts/validate-presets.mjs` 逐行 + `test/preset-prompt-variables.test.mjs`（离线可跑）。
3. **零第三方依赖**：引擎只 import `node:*` 内置模块（`core.mjs` 头注释、`preset/agent.cordis.yml` L16-18）。
   例外仅在 profile 层：`dependencies` 有 `react`（client bundle 需要）与 `dsh-model-tier`。
4. **preset 平面装不下服务**：注册 `llm` 适配器 / `webServer` 路由的行必须留在 bundle；preset 行只能注册工具/人格/工具层。
5. **bundle 子路径导出**：`name` 必须是 `dsh-science/engines/x.mjs`（或包根 `dsh-science`，仅用于 client 声明行）。
   相对路径在 profile 里 `ERR_MODULE_NOT_FOUND`。
6. **客户端**：单包单 bundle；改源码后必须重建 `lib/client.js`，`--check` 在 `npm test` 里；新增 source 必须进
   `build-client-bundle.mjs` 的 `sources` 数组且**顺序敏感**（被引用者在前，`index.js` 最后）。
7. **重启语义**：preset 定义在 profile 启动时组装 → 改 preset 必须重启 DSH（桌面端退出重开），刷新页面无效；
   引擎代码可能留在进程缓存（`docs/dsh-0.2-compatibility.md` L68-77）。UI bundle 变更：`dsh web` 重启 + 刷新页面。
   HMR 只监视 profile/home 补丁与 profile manifest，**不监视单纯引擎代码变化**。
8. **工作区隔离**（产品+实现双重约束）：项目根探测向上找 marker 且 HOME 永不作为根（`core.mjs` L92-113）；
   白名单/作业注册表拿不到 cwd 时 **fail-closed**；workbench 项目路径必须落在工作台根内（`ERR_PATH`）；
   人格里明令禁止跨工作区、禁止用 Playwright/curl 驱动本机 GUI 建会话（`preset/agent.cordis.yml` L123-131）；
   `scripts/patch-session-isolation.mjs` 以幂等补丁形式去掉「最近工作区」隐式回落（`docs/workspace-isolation.md`）。
9. **审批策略管线**：`requireApproval`（每次作业/运行）+ `requireHostAccess`（首次使用主机，写本项目 allowlist）
   两层；缺省 true，CI/无人值守改 false；`ctx.get("approval")` 不可用或非 `allowed-once` 一律拒绝并抛 `ERR_APPROVAL`。
   `remote_host_allow` 显式授权本身也要审批（`docs/remote-compute.md` §5）。
10. **测试门禁**：`npm test` 是 15 个命令串联（`package.json` scripts.test），顺序含
    `preset-prompt-variables → smoke → biomni-smoke → model-tier → scientific-reviewer → roadmap → http-guard →
    sidebar-ui → sidebar-client → aside → build-client-bundle --check → build-preset-bundles --check →
    validate-presets → validate-presets.test → validate-skill-packs`；另有 `stability-test` 与
    `test/verify-bundle.sh`（真机）作为 CI 独立 job。**加新引擎时这些门禁不会自动覆盖它**（需自己加断言）。

## 6. 候选挂点（superagent 层最小摩擦位置）

按「离目标形态最近 / 改动面最小」排序。规模为粗估（人日）。

| # | 挂点 | 具体位置 | 做什么 | 优点 | 代价/风险 | 规模 |
| --- | --- | --- | --- | --- | --- | --- |
| **H1** | 新 HOST 引擎 `science-superagent.mjs`（`inject: ["webServer"]` 或 `["llm","webServer","tools"]`） | 新文件 + `cordis.patch.yml` 加 1 行 + 新 REST 前缀 `/dsh-science/superagent` + `ctx.on("agent/request")`/`session/event` 观察 | Sources→Trigger→Gate→Ticket 的主干全部收敛在一个引擎里；状态写 `<root>/.dsh/superagent/{sources,triggers,tickets}.json` | 与现有引擎完全正交，不碰 56 个工具；模式已被 reviewer/aside 验证（HOST 行 + REST + llm.stream） | 需要一个**定时器**（本仓从未有）：建议 `ctx.on("dispose")` + `setTimeout` 自调度（cordis `timer` 插件存在但未用，推测可直接 `ctx.get("timer")`）；跨会话执行仍需 DSH agent 创建 API | 6–10 |
| **H2** | reviewer 的 turn 边界钩子 | `scientific-reviewer.mjs` L371-412（`ctx.on("agent/request")`） | 把「观察」抽成通用 `observeTurn()`，主动层在同一钩子里做 Trigger 采集（复用 payload/sessionId/cwd/markers 解析） | 已有完整可复制骨架（skip subagent、inFlight、fire-and-forget、logger） | 与 reviewer 争同一事件；需防重入/防成本叠加；两个引擎各自 diff 快照会重复读盘 | 1–2 |
| **H3** | 工具结果尾部提醒机制 | `research-loop.mjs` 的 `pendingReviews()` L189 + `dashboard()` L173（每条 `research_*` 结果尾部拼提醒） | 改成通用「attention 队列摘要」插入点：任何工具结果都能带「N 条待处理」 | 零 UI 成本就能把 Ticket/attention 推到模型眼前；已验证有效（评审就是这么做回传的） | 只对 `research_*` 生效；要覆盖全部工具需包 `makeTool`/改 `render`（影响面大） | 1–2 |
| **H4** | 设置页面板（attention queue 的落点） | `client/remote-hosts-ui/src/{index,workbench}.js` 的 `slots.inject("settings.section")` + 新 `src/superagent.js`（加进 build 脚本 sources） | 左侧「需要你处理」列表、Ticket 详情、Trigger 历史 | 设置页 bundle 已承载 4 个面板，slot API 稳定；`http-guard` 可复用 | 单 bundle 单文件约束 → 必须重建 `lib/client.js`；设置页不是「常驻 attention 位」，真正的角标需要 `sidebar.right.pane.tab`（aside 已用）或新 slot（推测不易） | 3–5 |
| **H5** | 远程作业注册表 → 事件源 | `remote-compute.mjs` `remote_status` 的状态迁移 + `<root>/.dsh/remotes/jobs.json` | 后台轮询作业状态，迁移即产 Trigger（「作业失败」= 高优先 Ticket） | 数据结构现成（`{id,host,state,...}`），`docs/remote-compute.md` §4 已定义迁移表；NGS runs.json 同构 | 需要真 ssh 或 `transport:"local"`；轮询频率/成本/审批策略未定义；当前 `remote_status` 是工具同步调用，拆出后台循环要重构 | 2–4 |
| **H6** | NGS 观测路由（已有「持续观测」雏形） | `ngs-run-ui.mjs` `GET /dsh-science/ngs/run` + `ngs-run.mjs observeRunAt` | 把浏览器 2.5s 轮询换成/叠加宿主侧自轮询，状态迁移产 Trigger；卡片 `/dsh-science/ngs` 是最像「运行监控面板」的现成 UI | 已有 ExecutionObservation schema（`ngs-observation.mjs`，与 Codex 逐字对齐）；卡片已跑通 `tool.call.toolview`；集成进行中（§8） | 集成未提交即改动会撞车；`runs.json` 无 attempt/告警字段；状态推进当前挂在路由请求上 | 2–4 |
| H7 | workbench 聚合作为「项目健康」Assessment | `workbench.mjs projectStatus()` L111-160（pendingReviews/jobs/phase/lastActive）+ `workbench-ui` overview | 定时聚合 → 产出「需要人」建议（停滞项目、失败作业、待评审堆积） | 只读、零副作用、已结构化；`research_project_classify` 可写回处置状态 | 只是评估输入，不是 Trigger；无缓存层，全量扫描成本随项目数增长 | 1–3 |
| H8 | aside 旁路会话作为 Report 通道 | `aside.mjs` 8 个 POST 方法 + `$DSH_HOME/dsh-science/aside/<sid>.json` | 把「执行报告」写成 aside thread（不污染主 session，不占上下文） | 旁路写消息的语义已实现（独立 llm.stream、可删除、锚定 turn） | 目前只能承载「用户提问→模型答」；要当通知通道得加 `push` 方法 + 未读标记 | 2–3 |
| H9 | model-tier 作为 Executor 分档策略 | `model-tier.mjs decideTier`（`purpose`/`origin`/`delegationDepth`） | 主动层后台执行统一走 light 档，评审/决策走 strong 档 | 现成机制、按会话 opt-in、不全局污染 | 只对「选中智能分档」的会话生效（按会话 opt-in 是设计约束） | 0.5–1 |
| H10 | 复用 `subagent`/`workflow` 作为执行器 | preset `delegation` group（`subagent` continuable / `workflow-ptc` / `tool-ralph`） | 不做新执行器，主动层只生成「派发参数」 | 零新代码；`backgroundMode: "continuable"` 已支持后续 steer | 只能由**当前会话的模型**发起（工具调用），宿主侧引擎无法直接调工具 —— **这是主动层最硬的结构性缺口**（推测：需 `ctx.agents` 创建会话或 DSH inbox API） | 1–3（若 API 可用） |

**推荐正交切法**：H1（主干状态机 + REST + 定时器）+ H2（复用 turn 观察采 Trigger）+ H4/H6（面板与运行卡）+
H10 或 DSH inbox（执行器）。H5+H7 作为第一批 Source（失败作业、项目健康）最省事且立刻有价值。

## 7. 仓库健康（对「加新子系统」的影响）

- **版本/分支**：`0.3.1`；分支模型 main（发布）/ dev（集成）/ `feat/*`（`docs/branching.md`）；当前在 `feat/sci-workbench`，
  **NGS 子系统的集成正在同一工作树里进行**（见 §8，调研期间文件持续被改）。tag `v*` 触发 `release.yml`
  （测试 → `pnpm pack` → npm publish → GitHub Release，tag 与 package.json 版本不一致即拒绝）。
- **测试覆盖**（可量化）：
  - `scripts/smoke-test.mjs`：**207 条 `ok("…")` 断言 / 217 处 `ok(`**，14 段（0 项目根探测 → 1 静态包 → 2 插件契约 →
    3 错误码 → 4 端到端循环 → 5 schema 迁移 → 6 远程计算 local 端到端 → 7 白名单+审批桩 → 8 project 隔离 →
    9 远程主机 UI → 10 model-tier → 11 工作台 → 12 路线图 → 13 侧栏）。用**假 exec + webServer stub**，不起真会话。
  - `scripts/biomni-smoke-test.mjs` 39 条、`scripts/stability-test.mjs` 27 条（并发/原子性/soak/20 轮压力）。
  - `test/*.test.mjs` 12 个文件（含新增 `test/ngs-run.test.mjs` 17 KB）：aside 495 行、roadmap 1021 行、
    scientific-reviewer 269、sidebar-ui 286、sidebar-client 213、preset-prompt-variables 190、http-guard 64、
    validate-presets 48 等；另有 `runtime-probe.mjs`（真机：preset 挂载、工具执行、workflow、model-tier 路由、HTTP 路由）。
  - `test/verify-bundle.sh` 7 段：包结构 → `pnpm pack` → 本地 git 仓库 → 隔离 profile 安装 → `--dump-config` 行检查 →
    **真实 dsh schema** 校验 preset → 真机 preset 挂载/工具/workflow/HTTP 路由。
  - **门禁不自动覆盖新引擎**：新引擎若要被测试，必须显式加进 smoke/runtime-probe/verify-bundle 的引擎清单
    （`verify-bundle.sh` L24 是硬编码列表）；NGS 的做法是「新 test 文件 + 插入 `npm test` 首位附近 + 加进 verify-bundle 清单」，
    这是本仓库的既定套路，可照抄。
- **文档惯例**：中文为主 + 英文标识符，`docs/*.md` 采用「一句话摘要 + 表格 + Mermaid/ASCII + 实测记录」结构，
  结尾常见「局限/边界/测试」；`README.zh.md` 与 `README.md` 双语同步（后者为社区面）。
  新子系统按惯例需要：`docs/<name>.md` 使用说明 + README 结构段 + `cordis.patch.yml` 行注释（本仓库注释密度极高，
  注释里直接写**为什么**与踩坑记录，如 `cordis.patch.yml` L26-29、L46-62）。
- **发布/校验风险点**：`sync-engines.sh` 列表、`build-preset-bundles --check`、`build-client-bundle --check`、
  `validate-presets`（逐行 config schema + 提示词变量 + `dsh.client.inject` 存在性）、`validate-skill-packs`。
  这五道门禁任何一个漏更新都会在 CI 或用户机器上失败/静默失效。
- **未纳入自动化**：真实商业模型调用、真实 SSH/SLURM、浏览器交互（`docs/dsh-0.2-compatibility.md` L103-112）。
  主动层若依赖这些，验收只能手动。

## 8. 工作树现状（重要：NGS 子系统**正在同一工作树里集成**）

调研开始（08:26）时 `git status` 只有 5 项：`.research/`、`docs/ngs-run-card.md`、`engines/ngs-{run,observation,run-ui}.mjs`。
调研过程中（08:28–08:40）同一工作树出现了完整的接线改动，说明**另一个协作者/agent 正在并行施工**，
本文件中的「已挂载」判断以**最后复查时点**的 `git status` 为准：

```
 M README.md  README.zh.md  client/remote-hosts-ui/lib/client.js  client/remote-hosts-ui/src/index.js
 M cordis.patch.yml  package.json  preset/agent.cordis.yml  preset/cordis.patch.yml
 M scripts/build-client-bundle.mjs  scripts/sync-engines.sh
?? .research/  client/remote-hosts-ui/src/{ngs-card,ngs-model}.js  docs/ngs-run-card.md
?? engines/ngs-{run,observation,run-ui}.mjs  preset/engines/ngs-{run,observation}.mjs  test/ngs-run.test.mjs
```

已完成接线（可直接作为「加新子系统」的**完整样板**，按顺序）：

| 步骤 | 改动 |
| --- | --- |
| 引擎 | `engines/ngs-run.mjs`（956 行，`ngs_plan/run/observe/cancel/list`）、`engines/ngs-observation.mjs`（344 行，纯函数）、`engines/ngs-run-ui.mjs`（GET 路由） |
| bundle 挂载 | `cordis.patch.yml` 新增 `science-ngs-run`（`config.requireApproval: true`）+ `science-ngs-run-ui` 两行（插在 biomni 与 reviewer 之间） |
| preset 挂载 | `preset/agent.cordis.yml` 新增 `science-ngs-run`（只挂工具引擎，**不含 ui**）+ 重新生成 `preset/cordis.patch.yml`（+10 行） |
| 镜像 | `scripts/sync-engines.sh` 的 `SCI_FILES` 加 `ngs-run.mjs ngs-observation.mjs`；`preset/engines/` 已出现两份副本 |
| 客户端 | `src/ngs-model.js`（纯数据模型）+ `src/ngs-card.js`（`tool.call.toolview` key=`ngs_plan`/`ngs_run`）加入 build `sources`；`index.js` 调 `applyNgsCard(ctx)`；`build-client-bundle.mjs` 新增 `stripExports()` |
| 测试 | 新增 `test/ngs-run.test.mjs` 并插入 `npm test` 第 2 项（`preset-prompt-variables` 之后）；`test/runtime-probe.mjs`、`test/verify-bundle.sh` 的引擎/路由清单已同步改（收尾时仍在变）；`scripts/smoke-test.mjs` 的静态包断言与 `skills/ngs-analysis-workbench/SKILL.md` 也在改 |
| 文档/元数据 | `docs/ngs-run-card.md`（455 行逆向 + 复刻方案）、`package.json` description/keywords、`README*.md` |

技术要点（对主动层有直接参考价值）：

- **计划不可变**：`ngs_plan` 产出 `plan_id` + `plan_checksum`（canonical JSON 排序键 + sha256），`ngs_run` 重算校验和，
  不匹配即拒绝 —— 「先冻结意图、后执行」的可作为 Trigger→Ticket 的授权模板。
- **审批消费一次**：`ctx.get("approval").request(...)` 必须回 `allowed-once`；`approve=false` 仅供无人值守/测试。
- **卡片轮询**：`GET /dsh-science/ngs/run?id=…` 2.5s 一次；路由侧调用 `observeRunAt` 时顺带推进状态并落盘
  —— 即「**浏览器当心跳**」；宿主侧仍无定时器。主动层若要真后台观测，需要把这段推进逻辑搬到自调度器。
- **观测契约**：`ExecutionObservation{schema_version:1}`，`attempt_id = "<jobid>:<attempt>"`，日志没报分母时
  `total=null, determinate=false`（不编造百分比）—— 这是本仓库最新的「诚实状态上报」范式，值得复用到 Ticket 进度。

含义（对主动层的排期）：

1. 若主动层也要挂「作业/运行监控」Source，**文件冲突面已经很大**（`cordis.patch.yml`、preset、sync-engines、
   build-client-bundle、index.js、`npm test` 全被改过）；建议**等 NGS 集成落地（提交）后再开分支**，
   或直接复用 `ngs-run`/`runs.json` 作为 Source，而不是另建一套。
2. NGS 的接线顺序即「新引擎 checklist」，可作为主动层引擎的落地清单（§2.5 四步 + 测试 + 文档 + 元数据）。
3. 调研期间不要基于过期 `git status` 做判断：该工作树是**多方共享**的，`git status`/`ls` 结果有时效性。

## 9. 给主动层的结论（可直接引用）

1. **唯一「免用户指令」的既有先例**是 scientific-reviewer：turn 边界 + 磁盘 diff + 独立 LLM 调用 + 落盘 + 工具尾部回传。
   积极层应把它的四段（observe / diff-trigger / llm-call / 回传）当作**模板**，而不是新发明。
2. **本仓库没有任何宿主侧后台循环**（全仓无 `setInterval`）。主动层的第一块新地基是「HOST 引擎里的定时器 +
   持锁状态文件」，这一点无现成代码可抄，但 `ctx.on("dispose")` 的清理范式已有。
3. **门槛最低的三个 Source**：远程作业状态迁移（jobs.json）、NGS run 观测（runs.json）、workbench 项目健康聚合。
   三者都是**已有结构化状态 + 只读可推**，不需要外部网络 API。
4. **最硬的结构性缺口**：宿主侧引擎不能直接调用 agent 工具，也不能创建/驱动一个新会话（本仓库无 `ctx.agents.create` 用法）。
   要做「Executor Session」必须解决这一点：DSH 0.2.0-rc.2 里 `agent/inbox/*` 事件与 `dsh-schedule` 服务存在（推测可用），
   或退回「由主会话模型代劳」的 H10 方案。
5. **UI 落点顺序**：`settings.section`（易）→ `sidebar.right.pane.tab`（常驻，aside 已验证）→
   `tool.call.toolview`（对话内卡片，NGS 已验证）→ 侧栏角标/新 single slot（难，`sidebar.workspaces` 已被占）。
6. **不要碰的边界**：preset 平面（服务装不进去）、`sidebar.workspaces` single slot、跨工作区操作、
   `{{cwd}}` 等未注册提示词变量、单包多 client bundle。
