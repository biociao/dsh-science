// NGS 运行卡片 —— 「计划评审 + 运行监控」的对话内卡片（tool.call.toolview 键控视图）。
//
// 视觉/信息结构对齐 Codex NGS Analysis Workbench 的 inline App：
//   标题 + 状态徽标 → 计划/运行事实（Compute target、Latest）→ Process activity
//   （Observed progress / Latest observed / Task attempts + 过程节点 + attempts 表）→ 明细折叠区。
// 差别：这里是 DSH 原生 React 卡片（不是 MCP App iframe），样式全部吃 --dsw-alias-* 主题变量；
// 运行中每 2.5s fetch 宿主 REST 路由（engines/ngs-run-ui.mjs），与 ngs_observe 同一份 payload。
//
// 注册：apply() 里把 wire tool 名 "ngs_plan" / "ngs_run" 注入 tool.call.toolview。
// 数据模型（纯函数）在 ngs-model.js。

const NGS_CSS = `
.ngs-card{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;font-size:13px;color:var(--dsw-alias-label-primary);max-width:100%}
.ngs-head{display:flex;align-items:center;gap:8px;min-width:0}
.ngs-title{font-size:14px;font-weight:500;line-height:22px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngs-chip{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px;font-size:11px;line-height:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:1px 8px;color:var(--dsw-alias-label-secondary)}
.ngs-chip[data-tone=success]{color:var(--dsw-alias-state-success-primary);border-color:currentColor}
.ngs-chip[data-tone=danger]{color:var(--dsw-alias-state-error-primary);border-color:currentColor}
.ngs-chip[data-tone=warning]{color:var(--dsw-alias-state-warn-primary);border-color:currentColor}
.ngs-chip[data-tone=info]{color:var(--dsw-alias-brand-primary);border-color:currentColor}
.ngs-dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.ngs-card[data-running=true] .ngs-dot{animation:ngs-pulse 1.2s ease-in-out infinite}
@keyframes ngs-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.ngs-sub{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.ngs-sub code{font-family:ui-monospace,Menlo,monospace;font-size:11px}
.ngs-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 18px}
.ngs-fact{display:flex;flex-direction:column;gap:2px;min-width:0}
.ngs-fact-k{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ngs-fact-v{font-size:12px;color:var(--dsw-alias-label-primary);line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngs-fact-v code{font-family:ui-monospace,Menlo,monospace;font-size:11px}
.ngs-panel{border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px;display:flex;flex-direction:column;gap:8px}
.ngs-panel-head{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.ngs-dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 18px;margin:0}
.ngs-dl>div{display:flex;flex-direction:column;gap:2px;min-width:0}
.ngs-dl dt{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:0}
.ngs-dl dd{font-size:13px;line-height:20px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngs-rail{list-style:none;display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:0}
.ngs-rail li{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 9px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.ngs-rail li[data-state=running] .ngs-dot{color:var(--dsw-alias-brand-primary)}
.ngs-rail li[data-state=completed] .ngs-dot{color:var(--dsw-alias-state-success-primary)}
.ngs-rail li[data-state=failed] .ngs-dot{color:var(--dsw-alias-state-error-primary)}
.ngs-table-wrap{overflow-x:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
.ngs-table{width:100%;border-collapse:collapse;font-size:12px}
.ngs-table th,.ngs-table td{text-align:left;padding:5px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);white-space:nowrap}
.ngs-table thead th{font-weight:500;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-module-platform)}
.ngs-table tbody tr:last-child th,.ngs-table tbody tr:last-child td{border-bottom:0}
.ngs-table tbody th{font-weight:400;color:var(--dsw-alias-label-secondary)}
.ngs-state{display:inline-flex;align-items:center;gap:5px;font-size:11px}
.ngs-state[data-state=completed],.ngs-state[data-state=succeeded]{color:var(--dsw-alias-state-success-primary)}
.ngs-state[data-state=failed]{color:var(--dsw-alias-state-error-primary)}
.ngs-state[data-state=running]{color:var(--dsw-alias-brand-primary)}
.ngs-state[data-state=cached]{color:var(--dsw-alias-label-tertiary)}
.ngs-state[data-state=aborted],.ngs-state[data-state=unknown]{color:var(--dsw-alias-state-warn-primary)}
.ngs-empty{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.ngs-warn{font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary)}
.ngs-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.ngs-pre{font-family:ui-monospace,Menlo,monospace;font-size:11px;line-height:1.5;background:var(--dsw-alias-bg-module-platform);border-radius:8px;padding:8px 10px;margin:0;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto}
.ngs-details summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);outline:none}
.ngs-details[open] summary{margin-bottom:6px}
.ngs-footer{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px}
.ngs-blockers{margin:0;padding-left:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary)}
`;

let ngsCssInjected = false;
function ngsInjectCss() {
  if (ngsCssInjected || typeof document === "undefined") return;
  const tagId = "dsh-science/ngs-card.css";
  if (!document.querySelector(`style[data-plugin-css="${tagId}"]`)) {
    const tag = document.createElement("style");
    tag.dataset.plugin = "dsh-science";
    tag.dataset.pluginCss = tagId;
    tag.textContent = NGS_CSS;
    document.head.appendChild(tag);
  }
  ngsCssInjected = true;
}

function ngsBlockArgs(phase, block) {
  const raw = phase === "result" ? block?.call?.argsRaw : block?.argsRaw;
  return ngsParseJson(raw);
}

function ngsBlockResult(phase, block) {
  if (phase !== "result" || !Array.isArray(block?.content)) return null;
  for (const item of block.content) {
    if (item && item.type === "text") {
      const parsed = ngsParseJson(item.text);
      if (parsed) return parsed;
    }
  }
  return null;
}

function ngsFormatCommand(command) {
  return command.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(" ");
}

function ngsFact(label, value, mono) {
  if (value === undefined || value === null || value === "") return null;
  return h("div", { className: "ngs-fact" },
    h("span", { className: "ngs-fact-k" }, label),
    h("span", { className: "ngs-fact-v", title: String(value) }, mono ? h("code", null, String(value)) : String(value)),
  );
}

function ngsStateCell(state) {
  const label = String(state || "unknown");
  return h("span", { className: "ngs-state", "data-state": label },
    h("span", { className: "ngs-dot" }),
    label,
  );
}

function NgsExecutionPanel(model) {
  const execution = model.execution;
  if (!execution.available) {
    return h("div", { className: "ngs-panel" },
      h("div", { className: "ngs-panel-head" }, "Process activity"),
      h("div", { className: "ngs-empty" }, execution.reason || "等待工作流运行时产生执行证据…"),
    );
  }
  return h("div", { className: "ngs-panel" },
    h("div", { className: "ngs-panel-head" }, "Process activity"),
    h("dl", { className: "ngs-dl" },
      h("div", null, h("dt", null, "Observed progress"), h("dd", null, execution.progressText)),
      h("div", null, h("dt", null, "Latest observed"), h("dd", { title: execution.latestProcess }, execution.latestProcess)),
      h("div", null, h("dt", null, "Task attempts"), h("dd", null, String(execution.attemptsTotal))),
    ),
    execution.processes.length
      ? h("ol", { className: "ngs-rail", "aria-label": "运行时发现的 process" },
          execution.processes.map((process) => {
            const counts = process.counts || {};
            const state = counts.running ? "running" : counts.failed ? "failed" : counts.completed || counts.cached ? "completed" : "queued";
            return h("li", { key: process.name, "data-state": state, title: process.name },
              h("span", { className: "ngs-dot" }),
              h("span", null, process.label || process.name),
            );
          }),
        )
      : null,
    execution.rows.length
      ? h("div", { className: "ngs-table-wrap" },
          h("table", { className: "ngs-table" },
            h("thead", null, h("tr", null,
              h("th", { scope: "col" }, "Process"),
              h("th", { scope: "col" }, "Sample / shard"),
              h("th", { scope: "col" }, "Duration"),
              h("th", { scope: "col" }, "Peak memory"),
              h("th", { scope: "col" }, "Status"),
            )),
            h("tbody", null, execution.rows.map((row) =>
              h("tr", { key: row.key },
                h("th", { scope: "row", title: row.process }, row.process),
                h("td", { title: row.sampleOrShard }, row.sampleOrShard),
                h("td", null, row.duration),
                h("td", null, row.peakMemory),
                h("td", null, ngsStateCell(row.state)),
              ))),
          ),
        )
      : h("div", { className: "ngs-empty" }, "执行证据已可读，但还没有完整任务记录（日志尚未 flush）。"),
    execution.recordCount
      ? h("details", { className: "ngs-details" },
          h("summary", null, "Execution evidence"),
          h("div", { className: "ngs-sub" }, `${execution.engine || "engine"} · ${execution.coverage || "native log"}`),
          execution.evidencePath ? h("div", { className: "ngs-sub" }, h("code", null, execution.evidencePath)) : null,
          h("div", { className: "ngs-sub" }, `records: ${execution.recordCount}${execution.attemptsTruncated ? "（attempts 已截断）" : ""}`),
        )
      : null,
  );
}

function NgsPlanView(model) {
  return h(React.Fragment, null,
    model.blockers.length
      ? h("ul", { className: "ngs-blockers" }, model.blockers.map((b, i) => h("li", { key: i }, b)))
      : h("div", { className: "ngs-facts" },
          ngsFact("Compute target", model.target, true),
          ngsFact("工作目录", model.cwd, true),
          ngsFact("引擎", model.engine || "snakemake"),
          ngsFact("超时", model.timeoutMinutes ? `${model.timeoutMinutes} 分钟` : null),
          ngsFact("Plan checksum", model.checksum, true),
        ),
    model.command.length
      ? h("details", { className: "ngs-details" },
          h("summary", null, "Exact command"),
          h("pre", { className: "ngs-pre" }, ngsFormatCommand(model.command)),
        )
      : null,
    h("div", { className: "ngs-footer" },
      model.blockers.length
        ? "计划已阻断：先让 agent 处理上面的 blocker，再创建新计划。"
        : "只读 · 本卡不能授权或启动执行；下一步让 agent 调用 ngs_run（原生审批）按此计划精确启动。",
    ),
  );
}

function NgsRunView(model) {
  const execution = model.execution;
  return h(React.Fragment, null,
    h("div", { className: "ngs-facts" },
      ngsFact("Compute target", model.target, true),
      ngsFact("Latest", model.latest || (model.logTail ? "" : "等待进程输出…")),
      model.returncode !== null ? ngsFact("Return code", String(model.returncode)) : null,
      model.runDir ? ngsFact("Run directory", model.runDir, true) : null,
    ),
    model.warnings.length
      ? h("div", { className: "ngs-warn" }, model.warnings.join("；"))
      : null,
    model.failureSummary ? h("div", { className: "ngs-error" }, `失败：${model.failureSummary}`) : null,
    NgsExecutionPanel(model),
    h("details", { className: "ngs-details" },
      h("summary", null, "Live execution record"),
      h("dl", { className: "ngs-dl" },
        h("div", null, h("dt", null, "Registry ID"), h("dd", null, h("code", null, model.runId || "—"))),
        h("div", null, h("dt", null, "PID"), h("dd", null, model.pid ? String(model.pid) : "未记录")),
        h("div", null, h("dt", null, "Started"), h("dd", null, model.startedAt || "—")),
      ),
      model.command.length
        ? h(React.Fragment, null,
            h("div", { className: "ngs-panel-head" }, "Approved command"),
            h("pre", { className: "ngs-pre" }, ngsFormatCommand(model.command)),
          )
        : null,
      model.logTail
        ? h(React.Fragment, null,
            h("div", { className: "ngs-panel-head" }, "Log tail"),
            h("pre", { className: "ngs-pre" }, model.logTail),
          )
        : null,
    ),
    h("div", { className: "ngs-footer" },
      execution.available ? "只读运行监控 · 每 2.5s 刷新；终态后停止轮询。" : "只读运行监控 · 等待执行证据。",
    ),
  );
}

function NgsCard(props) {
  const phase = props.phase;
  const block = props.block;
  const args = React.useMemo(() => ngsBlockArgs(phase, block), [phase, block]);
  const result = React.useMemo(() => ngsBlockResult(phase, block), [phase, block]);
  const base = React.useMemo(() => ngsBuildModel(args, result, phase), [args, result, phase]);
  const [polled, setPolled] = React.useState(null);
  const view = React.useMemo(() => (polled ? ngsMergeRun(base, polled, args) : base), [base, polled, args]);
  const cwd = props.cwd;

  React.useEffect(() => {
    if (!cwd) return undefined;
    if (view.kind !== "run") return undefined;
    if (view.statusView.terminal) return undefined;
    const runId = view.runId;
    const planId = view.planId;
    if (!runId && !planId) return undefined;
    let disposed = false;
    let timer = null;
    const query = runId
      ? `id=${encodeURIComponent(runId)}`
      : `plan=${encodeURIComponent(planId)}`;
    const url = `/dsh-science/ngs/run?cwd=${encodeURIComponent(cwd)}&${query}`;
    const tick = async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin" });
        if (!res.ok) return;
        const payload = await res.json();
        if (!disposed && payload && payload.ok !== false) setPolled(payload);
      } catch {
        /* 网络抖动：下一轮再试 */
      }
    };
    void tick();
    timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void tick();
    }, 2500);
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
    };
  }, [cwd, view.kind, view.runId, view.planId, view.statusView.terminal]);

  const tone = view.statusView.tone;
  const running = view.status === "running" || view.status === "starting";
  return h("div", {
    className: "ngs-card",
    "data-kind": view.kind,
    "data-tone": tone,
    "data-running": running ? "true" : "false",
    "data-tool": phase === "result" ? (block?.call?.name || "") : (block?.name || ""),
  },
    h("div", { className: "ngs-head" },
      h("span", { className: "ngs-title", title: view.title }, view.title),
      h("span", { className: "ngs-chip", "data-tone": tone },
        h("span", { className: "ngs-dot" }),
        view.statusView.label,
      ),
    ),
    h("div", { className: "ngs-sub" },
      view.id ? h("code", null, view.id) : (phase === "preparing" ? "准备中…" : null),
      view.kind === "run" && view.planId && view.planId !== view.id ? h("span", null, `计划 ${view.planId}`) : null,
    ),
    view.kind === "plan" ? NgsPlanView(view) : NgsRunView(view),
  );
}

/**
 * Client 插件入口：注册两张键控工具卡片（ngs_plan / ngs_run）。
 * @param {object} ctx dsh client root context
 */
function applyNgsCard(ctx) {
  const slots = ctx.get("slots");
  if (!slots) return;
  ngsInjectCss();
  const view = (props) => h(NgsCard, props);
  slots.inject("tool.call.toolview", () => {
    const disposers = [
      slots.register({ name: "tool.call.toolview", key: "ngs_plan" }, view),
      slots.register({ name: "tool.call.toolview", key: "ngs_run" }, view),
    ];
    return () => {
      for (const dispose of disposers) if (typeof dispose === "function") dispose();
    };
  });
}

// 供 test/ngs-run.test.mjs 在不构建 bundle 的情况下校验纯函数契约
const NGS_CARD_TEST_API = { NgsCard, ngsFormatCommand, ngsBlockArgs, ngsBlockResult, applyNgsCard };
