# NGS 运行卡片（Codex）实现拆解与 dsh-science 复刻方案

> 结论先说：截图里的卡片**不是** Codex 内置的生信 UI，也不是 `ngs-analysis` 技能（v1.0.3，纯技能、无 UI）渲染的；
> 它来自另一个 App 型插件 **NGS Analysis Workbench**（`openai-curated-remote`，v0.2.18）：
> 一个 **MCP App（inline view）**，挂在该插件 `execute_plan` 工具的调用卡片上，HTML 由 MCP Server 以
> `text/html;profile=mcp-app` 资源提供，Codex 用 **sandbox iframe + MCP Apps 桥**把它渲染进对话；
> 卡片内的“运行中”状态由前端每 **2.5s** 调 `observe_ngs_run` 轮询刷新。
>
> DSH 目前**没有** MCP Apps 宿主（web 端不存在 `text/html;profile=mcp-app` / `ext-apps` / `resourceUri`
> 这些标识），所以这张 HTML 卡片不能原样搬进来；但 DSH 有等价的、且更原生的扩展点：
> **`tool.call.toolview` 按工具名注册的 React 卡片槽** + **宿主 `webServer` REST 路由** + **原生
> `approval` 服务**。用这套组合在 dsh-science 里复刻出了行为与视觉都接近的卡片，且不需要 iframe。
>
> **状态：已实现（2026-11-02）。** 工具、卡片、路由、测试与打包接线均已落地，见 §0。

---

## 0. 实现状态（2026-11-02）

### 0.1 生态搜索结论：没有现成实现

先把 DSH 插件生态扫了一遍，结论是**没有**「NGS 流程运行卡片」这个功能的现成插件：

| 来源 | 方法 | 结果 |
| --- | --- | --- |
| 社区插件目录（8107 条，npm `dsh-plugin-catalog`） | 对 `name + en/zh description` 做严格关键词匹配：`snakemake` / `nextflow` / `\bngs\b` / `fastq` / `测序` / `生信` / `单细胞` 等 | `snakemake` / `nextflow` / `\bngs\b` 命中 0；最接近的是 `dsh-omicos`（持久 Python 内核跑 OmicVerse 分析）、`@dsh-bio/dsh-bio-genie`（94 个生信工具）、`BioDSH`（17 个生信 skill）、`dsh-molbio-tools`（分子生物学工具），都**没有**「计划 → 审批 → 运行监控」卡片 |
| npm registry search | `dsh ngs` / `dsh snakemake` / `dsh bioinformatics` / `dsh sequencing` / `dsh 生信` / `dsh pipeline` | 无相关插件；`dsh-sequencing` 只是占位名（"first release in development"） |
| GitHub | `topic:dsh-plugin` 仓库、`gh search code "snakemake dsh"` / `"tool.call.toolview" snakemake` | 无命中 |
| 本机已装插件 | `~/.dsh/profiles/web/node_modules`（8 个） | 只有本仓库 dsh-science 涉及生信 |
| 泛「运行监控」类 | 插件目录关键词 `execution monitor` / `run monitor` / `工作流监控` | 只有 `dsh-subagent-monitor`（子代理监控）、`dsh-task-console`（任务看板）、`dsh-a2ui-studio`（通用 app 卡片），都不是 NGS/工作流执行卡片 |

因此按「独立开发、作为 dsh-science 的一部分」处理。

### 0.2 落地文件

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 宿主引擎 | [`engines/ngs-run.mjs`](../engines/ngs-run.mjs) | `ngs_plan` / `ngs_run` / `ngs_observe` / `ngs_cancel` / `ngs_list`；计划校验和、原生审批、本地 detached 进程 / SSH 启动、运行注册表、状态协调 |
| 日志解析 | [`engines/ngs-observation.mjs`](../engines/ngs-observation.mjs) | Snakemake 原生日志 → `ExecutionObservation`（schema_version=1，字段与 Codex 逐字一致） |
| REST 路由 | [`engines/ngs-run-ui.mjs`](../engines/ngs-run-ui.mjs) | `GET /dsh-science/ngs/run?cwd=…&id=…/plan=…`、`/dsh-science/ngs/list`；复用同一 `observeRunAt` |
| 卡片模型 | [`client/remote-hosts-ui/src/ngs-model.js`](../client/remote-hosts-ui/src/ngs-model.js) | 纯函数：工具 args/result → 视图模型、轮询合并、状态映射 |
| 卡片视图 | [`client/remote-hosts-ui/src/ngs-card.js`](../client/remote-hosts-ui/src/ngs-card.js) | `tool.call.toolview` 键控视图（`ngs_plan` / `ngs_run`），2.5s 轮询，终态停表 |
| 接线 | `cordis.patch.yml` / `preset/agent.cordis.yml` / `scripts/sync-engines.sh` / `scripts/build-client-bundle.mjs` / `package.json` | bundle 与「科学模式」preset 都挂载工具引擎；卡片随 client bundle 加载 |
| 测试 | [`test/ngs-run.test.mjs`](../test/ngs-run.test.mjs) | 53 条断言：解析器、计划/校验和、审批边界、真实短进程端到端、路由、构建产物接线 |

### 0.3 使用方式

```text
# 1) 模型创建不可变计划（只读，不执行）
ngs_plan(
  display_name="GI03 49样本宿主reads比对率重算 v1.0.0",
  target="c4g-gi03",                    # 或 "local"
  cwd="/CHAOSDVC/metadata/GI03/runs/mgwas_host_20261101_v1",
  snakemake={snakefile="workflow/Snakefile", configfile="run_inputs/config.json",
             directory="results", cores=60},
  timeout_minutes=1440)

# 2) 模型请求原生审批并按计划启动（唯一执行入口）
ngs_run(plan_id="ngsplan-…", plan_checksum="sha256:…")

# 3) 卡片自动出现并每 2.5s 轮询；模型也可主动观测
ngs_observe(run_id="ngsrun-…")
```

安装/生效：bundle 形态（`dsh plugin add dsh-science`）装好后**重启 profile + 刷新页面**；
卡片与路由都在 profile 层。preset-only 安装（Option B）有工具但无 REST 轮询路由，卡片仍可显示
`ngs_run` 返回的快照，只是不会自动刷新。配置项：`requireApproval`（默认 true）、`hostsDir`、
`maxTailBytes`、`markers`、`lock`。

### 0.4 与 Codex 的差异（实现后复核）

- 审批是 DSH 原生弹层（只吃 requester 文案），不是 Codex 那种「审批 + 卡片」同屏；但 Codex 的卡片本身也只读、不能授权，功能等价。
- 卡片是 DSH 原生 React（`h()` + `--dsw-alias-*` 主题变量），无 iframe/CSP；视觉 ~90%，行为 ~85%。
- 观测器目前只实现 Snakemake（用户当前场景）；Nextflow trace 解析器留作后续，接口已按 engine-neutral schema 预留。
- 超时目前写入 `timeout` 包装（GNU coreutils 可用时），但 daemon 级 timeout 兜底未实现。

---

## 1. 卡片到底是什么

以用户机器上的实际安装为准（可直接核对）：

| 事实 | 位置 |
| --- | --- |
| 插件根目录 | `~/.codex/plugins/cache/openai-curated-remote/ngs-analysis-workbench/0.2.18/` |
| 插件清单 | `.codex-plugin/plugin.json`（`mcpServers: "./.mcp.json"`，`interface.displayName: "NGS Analysis Workbench"`） |
| 三个 MCP Server | `.mcp.json`：`ngs-app`、`ngs-analysis-workbench`、`ngs-compute` |
| 触发卡片的工具 | `mcp/ngs_workbench_mcp/app.py:697` `execute_plan`，标题正是截图顶部的 **“Request approval to execute a reviewed NGS plan”** |
| 卡片 HTML 资源 | `mcp/ngs_workbench_mcp/ui.py`：`ui://ngs-analysis-workbench/run-status.html`（计划评审卡是 `plan-review.html`，同一份 HTML，前端按 payload 分支） |
| 卡片前端源码 | `src/inline/RunReviewApp.tsx`（`RunCard`，第 465 行起）、`src/components/ExecutionObservationPanel.tsx` |
| 数据来源 | `ngs_workbench_daemon` 的本地 SQLite run registry + `observe_ngs_run` 工具 |

也就是说：截图里那行折叠标题是 **MCP 工具的标题**，展开后的整张“运行监控卡”是 **附着在该工具调用上的内嵌 App**。

### 截图字段与源码的逐一对应（`RunReviewApp.tsx` 的 `RunCard`）

| 截图 | 源码 |
| --- | --- |
| `Gi03 49样本宿主reads比对率重算 v1.0.0` | `run.displayName ?? run.workflow` |
| `Running` 徽标 | `humanize(run.status)` |
| `snakemake-gi03-...-8ea4ea44` | `run.runId` |
| `Compute target / c4g-gi03` | `<Fact label="Compute target" value={run.target.target_id} />` |
| `Latest / Select jobs to execute...` | `lastLogLine(run.logTail)` |
| `Observed progress 0 / 101` | `ExecutionObservation.progress.completed / total` |
| `Latest observed clean`、`Task attempts 8` | 最新一次 attempt 的 `process_label`、`counts.total` |
| `reference_receipt → clean` 过程节点 | `ExecutionObservation.structure.processes` 的 `ProcessRail` |
| `Process / Sample shard / Duration / Peak memory / Status` 表 | `ExecutionObservationPanel.tsx` 第 192–221 行的 `<table>`（列名逐字一致；Snakemake 日志不提供 duration/peak，故截图里显示 `—`） |

### 用户这台机器上的现场证据

对应的 Codex 会话是 `~/.codex/sessions/2026/11/01/rollout-2026-11-01T16-32-34-01a1963d-....jsonl`：
其中 `McpToolCall{server:"ngs-analysis-workbench", tool:"execute_plan"}` 的参数就是
`plan_name="GI03 49样本宿主reads比对率重算 v1.0.0"` 等；紧随其后是大量
`observe_ngs_run(registry_run_id="1375fbb8-...")` 的返回，内容含
`counts.total=8`、`progress.completed=0`、`progress.total=101`，与截图完全吻合。

---

## 2. 实现拆解：五层

```text
Codex 对话（Web/Desktop UI）
  │  McpToolCall item（工具标题 + 审批态）
  │  读取 tool._meta["ui/resourceUri"] / openai/outputTemplate
  ▼
MCP App 宿主（Codex 内建）
  │  用 iframe 载入 resource：text/html;profile=mcp-app
  │  通过 postMessage / @modelcontextprotocol/ext-apps 提供：
  │    ontoolinput / ontoolresult / callServerTool / getHostContext / openLink
  ▼
React 19 单文件 App（vite-plugin-singlefile → mcp/mcp-inline.html）
  │  RunReviewApp：解析 structuredContent → 计划评审 / 运行监控
  │  运行中每 2500ms callServerTool("observe_ngs_run")
  ▼
MCP Server（ngs_workbench_mcp，FastMCP）
  │  plan_* / execute_plan / observe_ngs_run / get_run_report …
  ▼
Daemon（ngs_workbench_daemon）
  │  SQLite run registry（run_id / revision / status / pid / returncode …）
  │  plan registry（不可变 plan + checksum）、单次执行 receipt
  │  本地进程 / SSH 进程 / Slurm、日志、取消、恢复
  ▼
执行侧证据：Snakemake 原生日志、Nextflow trace/timeline 等
  └─ ExecutionObservation（schema_version=1，engine 中立）
```

### 2.1 协议层：MCP App 是怎么挂上去的

`ui.py` 给工具声明（节选）：

```python
PLAN_REVIEW_RESOURCE_URI = "ui://ngs-analysis-workbench/plan-review.html"
RUN_STATUS_RESOURCE_URI  = "ui://ngs-analysis-workbench/run-status.html"

def run_tool_meta():
    return {
        "ui": {"resourceUri": RUN_STATUS_RESOURCE_URI, "visibility": ["model"]},
        "ui/resourceUri": RUN_STATUS_RESOURCE_URI,
        "openai/outputTemplate": RUN_STATUS_RESOURCE_URI,
        "openai/toolInvocation/invoking": "Revalidating the approved plan…",
        "openai/toolInvocation/invoked": "Approved plan request completed.",
    }
```

资源本身用 `mcp.resource(..., mime_type="text/html;profile=mcp-app", meta=resource_meta(...))` 注册，
`resource_meta` 里带 CSP（默认全空，即不连任何外部源）与 `prefersBorder`、`supportsFullscreen`。
`execute_plan` 用 `meta=ui.run_tool_meta()`；两个 `plan_*` 工具用 `meta=ui.plan_tool_meta()`。

### 2.2 审批层：原生暂停，不是卡片内按钮

`.mcp.json`：

```json
"ngs-analysis-workbench": {
  "command": "./start_server",
  "tools": { "execute_plan": { "approval_mode": "prompt" } }
}
```

所以流程是：

1. 模型调用 `execute_plan(plan_name, plan_id, plan_checksum)`；
2. **Codex 宿主**弹出原生审批（卡片本身只读，源码页脚写着
   “Read-only · This view cannot authorize or start execution.”）；
3. 只有审批回调里，`approved_execution.py` 才写一个短命的 authorization 文件
   （`_native_authorization`，token_urlsafe(32)，用完即删），daemon 校验并**单次消费**；
4. 之后 `execute_plan` 返回 run 的 `structuredContent`，卡片切到运行监控。

### 2.3 数据层：卡片吃的 JSON

`observe_ngs_run` 返回（节选，来自真实会话）：

```json
{
  "ok": true,
  "registry_run_id": "1375fbb8-93f4-4a43-b42b-43e148ad084c",
  "revision": 2,
  "status": "running",
  "pid": 1437768,
  "returncode": null,
  "failure_summary": null,
  "log_tail": "...localrule clean: ... wildcards: sample=XZ.BIO.BL.SD ...",
  "execution": {
    "schema_version": 1,
    "engine": "snakemake",
    "evidence": { "kind": "snakemake_native_log", "available": true, "coverage": "native Snakemake execution log", "record_count": 121 },
    "counts": { "total": 8, "queued": 0, "running": 8, "completed": 0, "cached": 0, "failed": 0, "aborted": 0, "unknown": 0 },
    "count_unit": "task_attempts",
    "progress": { "completed": 0, "finished_attempts": 0, "total": 101, "determinate": true, "reason": null },
    "structure": {
      "kind": "discovered_processes",
      "semantic_stages": false,
      "ordering": "first_runtime_observation",
      "processes": [ { "name": "clean", "label": "clean", "counts": { ... } } ]
    },
    "attempts": [
      { "attempt_id": "36:1", "attempt_number": 1, "task_id": "36", "process": "clean",
        "process_label": "clean", "sample_or_shard": "XZ.BIO.BL.SD", "state": "running",
        "duration": null, "peak_rss": null }
    ]
  }
}
```

`execution` 由 `ngs_workbench_execution_monitoring` 生产：Snakemake 用 `snakemake_log.py`
解析 `results/.snakemake/log/*.snakemake.log`（`rule`/`localrule` 开始、`Finished jobid`、
`Error in rule`、`N of M steps done`、`Job stats: total`、`wildcards:`），Nextflow 用
`nextflow_trace.py` 解析 `trace.txt`（因此 Duration / Peak memory 在 Nextflow 卡里才有值）。

### 2.4 渲染层：为什么能长得像“原生卡片”

- React 19 + `vite-plugin-singlefile` 打成**单个 HTML**（`mcp/mcp-inline.html`），无外部请求；
- `@modelcontextprotocol/ext-apps` 的 `App` 负责：`ontoolinput` / `ontoolresult`、
  `callServerTool`（卡片里轮询 `observe_ngs_run`）、`getHostContext`（主题/字体/样式变量）、
  `openLink`、`autoResize`；
- `resource_meta` 的 CSP 全空 + `prefersBorder`，Codex 侧就是一个带边框的 inline iframe；
- 文案/布局全部在插件代码里（`src/inline/*`、`src/components/*`、`src/design-system/*`），
  不依赖 Codex 的组件库，所以视觉上能和 Codex 对话“无缝”。

### 2.5 刷新层

`RunReviewApp.tsx`：

```ts
const STATUS_POLL_INTERVAL_MS = 2500;
useEffect(() => {
  if (!run || isTerminalRunStatus(run.status)) return;
  const timer = setInterval(() => void refreshRun(false), STATUS_POLL_INTERVAL_MS);
  return () => clearInterval(timer);
}, [run?.registryRunId, run?.status]);
```

`observe_ngs_run` 的 meta 是 `visibility: ["model", "app"]`（`ui.inline_read_tool_meta()`），
所以内嵌 App 有权限调它；`execute_plan` 是 `visibility: ["model"]`，App 不能反向执行。

---

## 3. DSH 能不能原样搬？

**不能原样搬**，因为 DSH 当前 Web 端没有 MCP Apps 宿主。核对方式（对 `ChatGPT.app` 无关，
而是对 DSH 的 `app.asar`）：

```bash
# 均无命中
grep -a "text/html;profile=mcp-app"  /Applications/DeepSeek\ Harness.app/Contents/Resources/app.asar
grep -a "ext-apps"                   /Applications/DeepSeek\ Harness.app/Contents/Resources/app.asar
grep -a "resourceUri"                /Applications/DeepSeek\ Harness.app/Contents/Resources/app.asar
```

DSH 有 MCP **工具**桥（`@deepseek-ai/dsh-mcp-client`）和 MCP **资源**读取
（`@deepseek-ai/dsh-mcp-resources`，本会话的 `relic` 就是），但没有“把 MCP 资源当 iframe
卡片渲染”的宿主层。因此 Codex 那份 `mcp-inline.html` 拿进来只会变成一段可读文本资源。

不过，DSH 有和它一一对应的**原生**扩展点：

| Codex 里的东西 | DSH 等价物 | 状态 |
| --- | --- | --- |
| MCP App inline view（HTML/iframe） | `tool.call.toolview` 按 wire tool 名注册的 React 组件（`ui-tool` 包） | ✅ 已具备 |
| 工具调用标题 / 生命周期 | `ToolCallOwnerProps`：`phase: preparing/start/result`、`block.args`、`block.content`、`callId`、`openFile`、`inspect` | ✅ 已具备 |
| 计划/运行卡挂哪 | 注册到 `tool.call.toolview` 的 key（如 `ngs_run`）；若要“整轮卡片”可用 `conversation.chat.turnTail`（本仓库 aside/plan 卡已用） | ✅ 已具备 |
| 原生审批暂停 | `ctx.get("approval").request({agent, toolName, callId, reason, signal})`，返回 `allowed-once` | ✅ 本仓库 `remote_run` 已在用 |
| `execute_plan` 的 checksum 绑定 | 计划 JSON + `parameter_sha256`（本仓库 `artifact_save`/provenance 思路），审批理由里带 plan id/checksum | ⚠️ 需新写（不难） |
| daemon + SQLite run registry | 零依赖的 `<project>/.dsh/ngs/runs.json` + 文件锁（本仓库 `core.mjs::withFileLock`） | ⚠️ 需新写 |
| `observe_ngs_run` 轮询 | 宿主 `webServer` 前缀路由（本仓库 `remote-hosts-ui.mjs` / `workbench-ui.mjs` 同款），卡片 `fetch` 轮询 | ✅ 模式已有 |
| Snakemake/Nextflow 证据解析 | `ngs_workbench_execution_monitoring` 的 Python 解析器可 1:1 移植为 JS（约 250 行） | ⚠️ 需移植 |
| 远程执行/SSH/Slurm | 本仓库 `remote-compute` 引擎（`remote_run`/`remote_status`/`remote_logs`） | ✅ 已具备，可复用 |

唯一“体验不如 Codex”的地方：DSH 的审批是**原生弹层**，只吃 requester 提供的文案
（`reason`），不能像 Codex 那样在审批旁边再放一张自定义计划卡；但 Codex 的卡本身也是
只读的、不能授权，所以这一点不算功能缺失——计划评审卡可以在工具调用卡里展示，审批走原生。

---

## 4. 复刻方案 A（已实现）：DSH 原生卡片

### 4.1 总体结构

```text
Host（cordis 插件，profile 层）
  engines/ngs-workbench.mjs
    ├─ ngs_plan        (read-only)  生成不可变 plan（JSON + checksum），写 .dsh/ngs/plans/
    ├─ ngs_run         (approval)   approval.request → 复用 remote-compute 提交/启动
    ├─ ngs_run_observe (read-only)  供卡片轮询：读 runs.json，必要时 SSH 读日志 → 解析
    └─ webServer 路由 /dsh-science/ngs/run/<runId>（卡片 fetch，2.5s）
  engines/ngs-observation.mjs
    └─ Snakemake 日志解析（移植 snakemake_log.py）+ Nextflow trace 解析（可选）
  engines/ngs-registry.mjs
    └─ plans/ runs/ 的文件锁 + 原子写 + revision

Client（同一 dsh-science client bundle）
  client/remote-hosts-ui/src/ngs-card.js
    ├─ NgsPlanCard / NgsRunCard（纯 h() + CSS，不引第三方）
    ├─ 运行中每 2.5s fetch 宿主路由
    └─ apply() 里：slots.inject("tool.call.toolview", () =>
         slots.register({ name: "tool.call.toolview", key: "ngs_run" }, NgsRunCard))
```

### 4.2 宿主侧骨架

```js
// engines/ngs-workbench.mjs（节选）
export const name = "science-ngs-workbench";
export const inject = ["tools", "webServer"];

// 1) 计划：只读工具，返回结构化 JSON（客户端卡片解析 JSON 渲染）
makeTool({
  name: "ngs_plan",
  description: "为一条 NGS 分析创建不可变执行计划（不执行）。",
  parameters: { project: "string", workflow: "string", target: "string",
                runDir: "string", inputs: "object", params: "object" },
  outputSchema: { type: "object" },
  execute: async (args, exec) => {
    const root = await core.resolveRoot(args, exec);
    const plan = buildPlan(args);                 // 归一化 + 校验 + 声明 effects
    plan.plan_checksum = sha256(canonicalJson(plan));
    await savePlan(root, plan);                   // .dsh/ngs/plans/<id>.json（原子写 + 锁）
    return plan;                                  // 卡片据此渲染“计划评审”
  },
});

// 2) 执行：原生审批 + checksum 绑定
makeTool({
  name: "ngs_run",
  description: "请求批准并执行一个已评审的 NGS 计划（按 plan_id + checksum）。",
  parameters: { project: "string", plan_id: "string", plan_checksum: "string" },
  outputSchema: { type: "object" },
  execute: async (args, exec) => {
    const root = await core.resolveRoot(args, exec);
    const plan = await loadPlan(root, args.plan_id);
    if (plan.plan_checksum !== args.plan_checksum) throw core.sciErr("ERR_VALIDATION", "计划已被修改");
    const approval = ctx.get("approval");       // apply(ctx) 闭包捕获
    await approval.request({
      agent: exec.agent, toolName: exec.name, callId: exec.callId, signal: exec.signal,
      reason: `主机 ${plan.target} · 作业 ${plan.display_name}\n计划 ${plan.plan_id}\n校验和 ${plan.plan_checksum}\n命令：${plan.command.join(" ")}`,
    });
    const run = await launchRun(root, plan);      // 复用 remote-compute（remote_run 同款 adapter）
    return { ok: true, ...run };                  // 首次 structuredContent
  },
});
```

`observe` 路由（沿用本仓库 `remote-hosts-ui.mjs` 的注册方式与 `http-guard`）：

```js
webServer.register({
  method: "GET",
  path: "/dsh-science/ngs/run",
  handler: async (req, res) => {
    if (!isTrustedLocalRequest(req)) return send(res, 403, { ok: false });
    const runId = new URL(req.url, "http://x").searchParams.get("id");
    const state = await observeRun(root, runId);  // 读 registry；running 时 tail 远程 snakemake log 并解析
    send(res, 200, state);
  },
});
```

### 4.3 客户端卡片骨架

```js
// client/remote-hosts-ui/src/ngs-card.js（节选）
const ngsCss = `
.ngs-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;
  display:flex;flex-direction:column;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary)}
.ngs-head{display:flex;align-items:center;gap:8px}
.ngs-title{font-weight:500;font-size:14px}
.ngs-badge{margin-left:auto;font-size:11px;border:1px solid var(--dsw-alias-border-l2);
  border-radius:999px;padding:1px 8px;color:var(--dsw-alias-label-secondary)}
.ngs-facts{display:grid;grid-template-columns:1fr 1fr;gap:6px 16px;font-size:12px}
.ngs-k{color:var(--dsw-alias-label-tertiary)}
.ngs-table{width:100%;border-collapse:collapse;font-size:12px}
.ngs-table th,.ngs-table td{text-align:left;padding:4px 8px;border-bottom:1px solid var(--dsw-alias-border-l1)}
`;

function NgsRunCard(props) {
  const block = props.block;
  const args = parseArgs(block);                       // start: block.argsRaw；result: block.call.argsRaw
  const settled = "kind" in block;                   // 结果块带 kind；start 块没有
  const result = settled ? parseJsonFromContent(block.content) : null;
  const [state, setState] = React.useState(result);
  React.useEffect(() => {
    const runId = (result || {}).registry_run_id || args.plan_id;
    if (!runId) return;
    let alive = true;
    const tick = () => fetch("/dsh-science/ngs/run?id=" + encodeURIComponent(runId))
      .then((r) => r.json()).then((s) => { if (alive) setState(s) }).catch(() => {});
    tick();
    const timer = setInterval(() => {
      const status = (state || {}).status;
      if (status && ["succeeded", "failed", "killed", "cancelled"].includes(status)) return;
      tick();
    }, 2500);
    return () => { alive = false; clearInterval(timer); };
  }, [result && result.registry_run_id, args.plan_id]);
  return h("div", { className: "ngs-card" }, /* 标题/徽标/Facts/ExecutionObservation 表 */);
}

function apply(ctx) {
  const slots = ctx.get("slots");
  if (!slots) return;
  slots.inject("tool.call.toolview", () => slots.register(
    { name: "tool.call.toolview", key: "ngs_run" }, NgsRunCard));
}
```

要点：卡片必须把自己当“整行”渲染（`tool.call.toolview` 命中后**替换**通用行）；样式全部用
`--dsw-alias-*` 主题变量（本仓库其它 client 组件已这样做，暗/亮自动适配）。

### 4.4 数据契约（照抄 Codex 的 ExecutionObservation）

建议**逐字复用** `schema_version / engine / evidence / counts / count_unit / progress /
structure / attempts` 这套结构，理由：

- 与 Codex 的卡片在字段级兼容，将来想迁移/对照零成本；
- `counts` 把 queued/running/completed/cached/failed/aborted/unknown 分开，天然支持
  “Observed progress 0 / 101 + Task attempts 8”这种“总数来自计划、进度来自完成数”的表达；
- `structure.semantic_stages = false`：明确“流程节点是运行时发现的，不是我们编的 DAG”，
  避免把 `clean`、`reference_receipt` 说成科学阶段。

解析器移植（Snakemake）只需覆盖这些日志行：`rule/localrule NAME:`、`jobid:`、
`wildcards:`、`Finished jobid: N (Rule: NAME)`、`Error in rule NAME:`、
`N of M steps done`、`Job stats:` → `total`、`[timestamp]`。约 200–250 行 JS。

### 4.5 审批流对照

| 步骤 | Codex | dsh-science 复刻 |
| --- | --- | --- |
| 计划生成 | `plan_snakemake_workflow` → `plan-review.html` 卡 | `ngs_plan` → `ngs_plan` 卡（同一份渲染代码，按 payload 分支） |
| 评审 | 卡片只读，页脚提示“下一步调 execute_plan” | 卡片只读，底部提示“下一步调用 `ngs_run`” |
| 授权 | Codex 原生审批（`approval_mode: prompt`） | DSH 原生 `approval.request`；`reason` 带 plan id/checksum/命令 |
| 执行 | daemon 单次 receipt + 启动 controller | 同：审批通过后写 `.dsh/ngs/authorizations/<token>`，`ngs_run` 消费一次后删除 |
| 监控 | 卡片 2.5s 调 `observe_ngs_run` | 卡片 2.5s fetch `/dsh-science/ngs/run` |
| 产物 | `artifact_index.json` / `analysis_report` | 复用 `artifact_save` + `research_findings` |

---

## 5. 方案 B（备选）：给 DSH 加 MCP Apps 宿主层

如果想**原样复用** Codex 的 `mcp-inline.html`：

1. 在 Host 加一个 `webServer` 路由，把 MCP 资源（`text/html;profile=mcp-app`）代理成
   `GET /dsh-science/mcp-apps/<id>`；
2. 在 Client 注册一个通用 `tool.call.toolview`：读调用 args/result，从 webServer 取 HTML，
   用 `<iframe sandbox="allow-scripts">` + postMessage 桥（实现 `ext-apps` 的 App 协议子集：
   `tool-input`、`tool-result`、`call-tool`、`host-context`）；
3. 需要额外的 CSP/权限/尺寸/主题同步逻辑。

代价：约 +1 人日，且要维护一个 MCP Apps 协议子集；收益仅仅是“能直接用现成 HTML”。
但 DSH 的原生卡片本来就能用 React 直接写，样式还能吃 `--dsw-alias-*` 主题变量，
**不推荐**走这条路。

---

## 6. 工作量与风险

| 项 | 估时 | 风险 |
| --- | --- | --- |
| 计划/运行 registry（锁、原子写、checksum、revision） | 0.5 人日 | 低（`core.mjs` 已有 `withFileLock` / `writeJsonAtomic`） |
| Snakemake 日志解析 + 单测（对齐 Codex schema） | 0.5–1 人日 | 中：日志格式随 Snakemake 版本变；要靠 tests 锁 |
| 执行接线（本地 + SSH，复用 remote-compute） | 0.5 人日 | 中：审批后到启动之间的 receipt 语义要写对 |
| webServer 路由 + http-guard | 0.25 人日 | 低（已有同款） |
| 客户端卡片（Plan/Run 两态 + 2.5s 轮询 + 空态/失败态） | 1–1.5 人日 | 中：卡片在 Tool 行内的布局/宽度约束 |
| 打包 + profile 重启 + 端到端冒烟 | 0.25 人日 | 低（`build-client-bundle.mjs` 已有） |
| **合计** | **3–4 人日** | |

保真度：视觉 ~90%（配色/字体走 DSH 主题，不是同一套设计 token）；行为 ~85%
（审批是原生弹层而非卡片内嵌；卡片只读；轮询频率/终止条件一致）。

实际落地（2026-11-02）：引擎 ~900 行、解析器 ~330 行、路由 ~120 行、客户端卡片/模型 ~620 行、
测试 53 条断言；`npm test` 全绿（smoke 239 条 + ngs 53 条 + preset/构建/技能校验）。

---

## 7. 验收清单

- [ ] `ngs_plan` 返回的 plan 含 `plan_id` / `plan_checksum`，卡片能展示目标/命令/effects/阻塞项；
- [ ] 修改 plan 后 `ngs_run` 因 checksum 不匹配而拒绝；
- [ ] 未审批时不会创建 run、不会写文件、不会起进程；
- [ ] 审批通过后 run 卡片出现，2.5s 内开始更新；
- [ ] `Observed progress`、`Task attempts`、过程节点、attempts 表与 Snakemake 日志一致；
- [ ] 终态（succeeded/failed/killed）后停止轮询，显示 log tail / 失败原因；
- [ ] 产物经 `artifact_save` 归档，`research_findings` 写结论，`scientific-reviewer` 可评审；
- [ ] 不静默降级：日志缺失/解析失败时卡片显示 evidence.reason，而不是空白。

---

## 8. 参考

- Codex 插件源码（本机）：`~/.codex/plugins/cache/openai-curated-remote/ngs-analysis-workbench/0.2.18/`
  - `mcp/ngs_workbench_mcp/ui.py`、`app.py`、`approved_execution.py`
  - `mcp/ngs_workbench_execution_monitoring/{models,snakemake_log,nextflow_trace}.py`
  - `src/inline/RunReviewApp.tsx`、`src/inline/client.ts`、`src/components/ExecutionObservationPanel.tsx`
- DSH 客户端插件：`@deepseek-ai/dsh-client-ui-tool`（`tool.call.toolview` 键控槽）、
  `@deepseek-ai/dsh-client-ui-workflow-run`（Conversation Node 注册示例）、
  `@deepseek-ai/dsh-tools`（`presentCall/presentResult` 不由 Web Client 消费的说明）。
- 本仓库现有接线：`engines/remote-compute.mjs`（SSH/SLURM/审批）、
  `engines/remote-hosts-ui.mjs`（webServer 路由 + `http-guard`）、
  `client/remote-hosts-ui/src/index.js`（`slots.inject` 注册）、
  `scripts/build-client-bundle.mjs`（client bundle 构建）。
