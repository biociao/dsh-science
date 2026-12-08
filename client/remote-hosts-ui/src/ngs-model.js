// NGS 运行卡片的纯数据模型（无 React / 无 DOM）——
// 从工具调用的 args / 返回 JSON 归一化出卡片需要的视图模型，并负责
// 「工具返回 → 轮询合并」的幂等更新。与宿主侧 engines/ngs-observation.mjs
// 的 ExecutionObservation schema 对齐（schema_version=1）。
//
// 之所以拆成独立文件：Node 侧单测（test/ngs-run.test.mjs）可以直接 import 这些纯函数，
// 不需要构建 client bundle。

export const NGS_TERMINAL_STATUSES = ["succeeded", "failed", "cancelled", "unknown"];

const STATUS_LABELS = {
  ready: { label: "可执行", tone: "info" },
  blocked: { label: "已阻断", tone: "warning" },
  starting: { label: "启动中", tone: "info" },
  running: { label: "运行中", tone: "info" },
  succeeded: { label: "已完成", tone: "success" },
  failed: { label: "失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
  unknown: { label: "状态未知", tone: "warning" },
};

export function ngsParseJson(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function ngsIsTerminal(status) {
  return NGS_TERMINAL_STATUSES.includes(String(status || ""));
}

export function ngsStatusView(status) {
  const key = String(status || "").trim();
  const known = STATUS_LABELS[key];
  if (known) return { status: key, terminal: ngsIsTerminal(key), ...known };
  const label = key ? key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "未知";
  return { status: key || "unknown", label, tone: "neutral", terminal: ngsIsTerminal(key) };
}

/** 取日志尾部的最后一条非空行（对应 Codex 卡片的 Latest 一栏）。 */
export function ngsLastLogLine(text) {
  if (typeof text !== "string" || text === "") return "";
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line) return line.length > 200 ? `${line.slice(0, 200)}…` : line;
  }
  return "";
}

function attemptsTotal(execution) {
  const counts = execution?.counts;
  if (counts && Number.isFinite(counts.total)) return counts.total;
  return Array.isArray(execution?.attempts) ? execution.attempts.length : 0;
}

/** 把 ExecutionObservation 归一化成卡片直接可渲染的字段。 */
export function ngsExecutionModel(execution) {
  const available = Boolean(execution && execution.evidence && execution.evidence.available);
  const counts = execution?.counts ?? {};
  const progress = execution?.progress ?? {};
  const attempts = Array.isArray(execution?.attempts) ? execution.attempts : [];
  const processes = Array.isArray(execution?.structure?.processes) ? execution.structure.processes : [];
  const lastAttempt = attempts.length ? attempts[attempts.length - 1] : null;
  const finished =
    Number.isFinite(progress.finished_attempts)
      ? progress.finished_attempts
      : (counts.completed ?? 0) + (counts.cached ?? 0) + (counts.failed ?? 0) + (counts.aborted ?? 0);
  const total = Number.isFinite(progress.total) ? progress.total : null;
  const determinate = progress.determinate === true && total !== null;
  return {
    available,
    reason: execution?.evidence?.reason ?? null,
    coverage: execution?.evidence?.coverage ?? "",
    evidencePath: execution?.evidence?.path ?? null,
    recordCount: Number.isFinite(execution?.evidence?.record_count) ? execution.evidence.record_count : null,
    engine: execution?.engine ?? null,
    progressText: determinate ? `${progress.completed ?? 0} / ${total}` : `${finished} 已完成`,
    completed: Number.isFinite(progress.completed) ? progress.completed : 0,
    total,
    determinate,
    finished,
    latestProcess: lastAttempt?.process_label || lastAttempt?.process || "等待首个任务",
    attemptsTotal: attemptsTotal(execution),
    attemptsTruncated: execution?.attempts_truncated === true,
    processes: processes.map((process) => ({
      name: process.name,
      label: process.label,
      counts: process.counts ?? {},
    })),
    rows: attempts.map((attempt) => ({
      key: attempt.attempt_id || `${attempt.process}:${attempt.task_id}`,
      process: attempt.process_label || attempt.process,
      sampleOrShard: attempt.sample_or_shard || "—",
      duration: attempt.duration || attempt.realtime || "—",
      peakMemory: attempt.peak_rss || attempt.peak_vmem || "—",
      state: attempt.state || "unknown",
    })),
  };
}

function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function numberValue(value) {
  return Number.isFinite(value) ? value : null;
}

/**
 * 由工具调用的参数与返回构造卡片模型。
 *
 * @param {object|null} args  工具参数（JSON）
 * @param {object|null} result 工具返回的 structured JSON（result 阶段才有）
 * @param {string} phase     "preparing" | "start" | "result"
 * @returns {object} 视图模型
 */
export function ngsBuildModel(args, result, phase = "result") {
  const input = args && typeof args === "object" ? args : {};
  const payload = result && typeof result === "object" ? result : null;
  const hasRun = Boolean(payload && (payload.registry_run_id || payload.run_id));
  const isPlan = Boolean(
    payload && !hasRun && (payload.plan_checksum || payload.readiness) && (payload.command || payload.command_argv)
  );
  const kind = isPlan ? "plan" : "run";
  const status = isPlan
    ? payload?.readiness?.ok === false
      ? "blocked"
      : "ready"
    : hasRun
      ? stringValue(payload?.status) || "running"
      : phase === "preparing"
        ? "preparing"
        : "starting";
  const statusView = ngsStatusView(status);
  const execution = ngsExecutionModel(payload?.execution);
  const title =
    stringValue(payload?.display_name) ||
    stringValue(input.display_name) ||
    (kind === "plan" ? "NGS 执行计划" : "NGS 运行");
  const id =
    stringValue(payload?.registry_run_id) ||
    stringValue(payload?.run_id) ||
    stringValue(payload?.plan_id) ||
    stringValue(input.plan_id) ||
    "";
  const model = {
    kind,
    phase,
    status,
    statusView,
    title,
    id,
    runId: stringValue(payload?.registry_run_id) || stringValue(payload?.run_id),
    planId: stringValue(payload?.plan_id) || stringValue(input.plan_id),
    checksum: stringValue(payload?.plan_checksum),
    engine: stringValue(payload?.engine) || stringValue(input.engine) || (kind === "plan" ? "snakemake" : ""),
    startedAt: stringValue(payload?.started_at),
    target: stringValue(payload?.target?.target_id) || stringValue(input.target) || "local",
    cwd: stringValue(payload?.cwd) || stringValue(input.cwd),
    runDir: stringValue(payload?.run_dir),
    command: Array.isArray(payload?.command_argv)
      ? payload.command_argv
      : Array.isArray(payload?.command)
        ? payload.command
        : Array.isArray(input.command)
          ? input.command
          : [],
    timeoutMinutes: numberValue(payload?.timeout_minutes) ?? numberValue(input.timeout_minutes),
    pid: numberValue(payload?.pid),
    returncode: numberValue(payload?.returncode),
    failureSummary: stringValue(payload?.failure_summary),
    warnings: Array.isArray(payload?.warnings) ? payload.warnings.map(String) : [],
    blockers: Array.isArray(payload?.readiness?.blockers) ? payload.readiness.blockers.map(String) : [],
    readinessOk: payload?.readiness?.ok !== false,
    logTail: typeof payload?.log_tail === "string" ? payload.log_tail : "",
    latest: ngsLastLogLine(payload?.log_tail),
    execution,
    revision: Number.isFinite(payload?.revision) ? payload.revision : null,
    canPoll: kind === "run" && !statusView.terminal && Boolean(id || input.plan_id),
  };
  return model;
}

/**
 * 合并一次轮询返回。服务端 payload 是权威的，但只覆盖它确实提供的字段；
 * revision 更旧的结果直接忽略（与 Codex 的 revision guard 一致）。
 */
export function ngsMergeRun(model, payload, args) {
  if (!payload || typeof payload !== "object") return model;
  if (payload.ok === false) return model;
  const next = { ...model };
  if (Number.isFinite(payload.revision) && Number.isFinite(model.revision) && payload.revision < model.revision) {
    return model;
  }
  const rebuilt = ngsBuildModel(args, payload, "result");
  rebuilt.revision = Number.isFinite(payload.revision) ? payload.revision : model.revision;
  return rebuilt;
}
