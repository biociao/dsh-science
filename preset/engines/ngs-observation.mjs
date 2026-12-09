// science-ngs-observation —— 从工作流引擎的原生日志解析出「执行观测」。
//
// 对标 Codex NGS Analysis Workbench 的 ExecutionObservation（schema_version=1）：
// 同一套字段在服务端（工具返回值）和浏览器卡片里使用，因此这里保持字段逐字一致，
// 方便将来与 Codex 的实现对照、迁移或复刻。
//
// 设计要点（与 Codex 的实现一致）：
//   - 只读引擎自己写的 append-only 日志（Snakemake 的 .snakemake/log/*.snakemake.log），
//     不猜测 DAG、不把运行时发现的 process 说成「科学阶段」（semantic_stages: false）。
//   - 一次运行可能重试同一个 job（Snakemake 的 jobid 复用），所以每次尝试是一条
//     TaskAttempt（attempt_id = "<jobid>:<attempt_number>"），计数按 attempt 而不是按 job。
//   - 进度分母用日志里 "Job stats: total N" / "N of M steps done" 报告的计划任务数；
//     日志还没报出分母时 total=null、determinate=false，绝不编造百分比。
//
// 零依赖，纯函数；可被宿主引擎与单测直接 import。

export const OBSERVATION_SCHEMA_VERSION = 1;

/** Snakemake 的终态（这些状态计入「已结束尝试」）。 */
const TERMINAL_STATES = new Set(["completed", "failed", "cached", "aborted"]);

/** 工作流已到终态时，日志里未收尾的尝试一律标为 aborted（与 Codex 一致）。 */
const TERMINAL_WORKFLOW_STATUSES = new Set([
  "succeeded",
  "completed",
  "failed",
  "cancelled",
  "canceled",
  "orphaned",
  "killed",
]);

const RE = {
  timestamp: /^\[(?<value>.+)\]$/,
  ruleStart: /^(?:localrule|rule) (?<name>[^:]+):$/,
  finished: /^Finished jobid: (?<jobId>\S+) \(Rule: (?<name>[^)]+)\)$/,
  error: /^Error in rule (?<name>[^:]+):$/,
  jobId: /^\s+jobid:\s*(?<jobId>\S+)\s*$/,
  wildcards: /^\s+wildcards:\s*(?<value>.+?)\s*$/,
  progress: /^(?<completed>\d+) of (?<total>\d+) steps(?: \(\d+%\))? done$/,
  jobStatsTotal: /^total\s+(?<total>\d+)\s*$/,
};

/** 空观测：日志不可用/尚未产生时返回它，card 会显示 reason 而不是「假进度」。 */
export function emptyObservation({ engine = "snakemake", evidenceKind = "snakemake_native_log", evidencePath = null, reason = null } = {}) {
  return {
    schema_version: OBSERVATION_SCHEMA_VERSION,
    engine,
    evidence: {
      kind: evidenceKind,
      path: evidencePath,
      available: false,
      append_only: true,
      coverage: "native Snakemake execution log",
      reason,
      record_count: null,
      ignored_record_count: 0,
    },
    counts: countAttempts([]),
    count_unit: "task_attempts",
    progress: {
      completed: 0,
      finished_attempts: 0,
      total: null,
      determinate: false,
      reason: reason ?? "execution evidence is not available yet",
    },
    structure: {
      kind: "discovered_processes",
      semantic_stages: false,
      ordering: "first_runtime_observation",
      processes: [],
    },
    attempts_truncated: false,
    attempts: [],
  };
}

/** 按 state 统计尝试数。 */
export function countAttempts(attempts) {
  const counts = {
    total: attempts.length,
    queued: 0,
    running: 0,
    completed: 0,
    cached: 0,
    failed: 0,
    aborted: 0,
    unknown: 0,
  };
  for (const attempt of attempts) {
    if (Object.prototype.hasOwnProperty.call(counts, attempt.state)) counts[attempt.state] += 1;
    else counts.unknown += 1;
  }
  return counts;
}

/** 按 process 分组的运行时观测（不是静态 DAG）。 */
export function discoverProcesses(attempts) {
  const groups = new Map();
  for (const attempt of attempts) {
    let group = groups.get(attempt.process);
    if (!group) {
      group = { name: attempt.process, label: attempt.process_label, attempts: [] };
      groups.set(attempt.process, group);
    }
    group.attempts.push(attempt);
  }
  return [...groups.values()].map((group) => ({
    name: group.name,
    label: group.label,
    counts: countAttempts(group.attempts),
  }));
}

/** 只返回最近 max 条尝试（聚合统计仍保留全量）。 */
export function limitAttempts(attempts, max = 200) {
  const safeMax = Number.isFinite(max) && max > 0 ? Math.floor(max) : 200;
  const truncated = attempts.length > safeMax;
  return { attempts: truncated ? attempts.slice(-safeMax) : attempts.slice(), truncated };
}

class ParsedLog {
  constructor() {
    this.attempts = [];
    this.attemptsByJob = new Map();
    this.lineCount = 0;
    this.ignoredRecordCount = 0;
    this.plannedTotal = null;
    this.progressCompleted = null;
    this.progressTotal = null;
    this.lastObservedAt = null;
  }

  start(jobId, process, timestamp) {
    const jobAttempts = this.attemptsByJob.get(jobId) ?? [];
    this.attemptsByJob.set(jobId, jobAttempts);
    const last = jobAttempts[jobAttempts.length - 1];
    if (last && (last.state === "queued" || last.state === "running")) return last;
    const attemptNumber = jobAttempts.length + 1;
    const attempt = {
      attempt_id: `${jobId}:${attemptNumber}`,
      attempt_number: attemptNumber,
      task_id: jobId,
      task_hash: null,
      native_id: null,
      process,
      process_label: process.split(":").pop(),
      sample_or_shard: null,
      state: "running",
      exit_code: null,
      submitted_at: null,
      started_at: timestamp,
      completed_at: null,
      duration: null,
      realtime: null,
      cpu: null,
      peak_rss: null,
      peak_vmem: null,
      workdir: null,
      container: null,
    };
    jobAttempts.push(attempt);
    this.attempts.push(attempt);
    return attempt;
  }

  finish(jobId, process, timestamp, state) {
    const jobAttempts = this.attemptsByJob.get(jobId) ?? [];
    let attempt = null;
    for (let i = jobAttempts.length - 1; i >= 0; i -= 1) {
      const candidate = jobAttempts[i];
      if (candidate.state === "queued" || candidate.state === "running") {
        attempt = candidate;
        break;
      }
    }
    if (!attempt) attempt = this.start(jobId, process, timestamp);
    attempt.state = state;
    attempt.completed_at = timestamp;
  }

  abortUnfinished() {
    for (const attempt of this.attempts) {
      if (attempt.state === "queued" || attempt.state === "running") {
        attempt.state = "aborted";
        attempt.completed_at = this.lastObservedAt;
      }
    }
  }
}

/**
 * 解析 Snakemake 原生日志。
 *
 * @param {Iterable<string>} lines 日志行（可跨多个日志文件交错，顺序保持 append-only）
 * @param {{ evidencePath?: string|null, maxAttempts?: number, workflowStatus?: string, reasonWhenEmpty?: string }} [options]
 * @returns {object} ExecutionObservation（schema_version=1）
 */
export function parseSnakemakeLog(lines, options = {}) {
  const evidencePath = options.evidencePath ?? null;
  const maxAttempts = options.maxAttempts ?? 200;
  const workflowStatus = options.workflowStatus ?? "running";
  const parsed = new ParsedLog();

  let timestamp = null;
  let pendingKind = null; // "start" | "error" | null
  let pendingProcess = null;
  let pendingAttempt = null;
  let inJobStats = false;

  for (const rawLine of lines) {
    parsed.lineCount += 1;
    const line = String(rawLine).replace(/\r?\n$/, "");

    let match = line.match(RE.timestamp);
    if (match) {
      if (pendingKind === "start" && pendingAttempt === null) parsed.ignoredRecordCount += 1;
      timestamp = match.groups.value;
      parsed.lastObservedAt = timestamp;
      pendingKind = null;
      pendingProcess = null;
      pendingAttempt = null;
      continue;
    }

    if (line === "Job stats:") {
      inJobStats = true;
      continue;
    }
    if (inJobStats) {
      match = line.match(RE.jobStatsTotal);
      if (match) {
        parsed.plannedTotal = Number(match.groups.total);
        inJobStats = false;
        continue;
      }
      if (line.startsWith("Select jobs") || line.startsWith("Execute ")) inJobStats = false;
    }

    match = line.match(RE.progress);
    if (match) {
      parsed.progressCompleted = Number(match.groups.completed);
      parsed.progressTotal = Number(match.groups.total);
      continue;
    }

    match = line.match(RE.finished);
    if (match) {
      parsed.finish(match.groups.jobId, match.groups.name, timestamp, "completed");
      continue;
    }

    match = line.match(RE.ruleStart);
    if (match) {
      pendingKind = "start";
      pendingProcess = match.groups.name;
      pendingAttempt = null;
      continue;
    }

    match = line.match(RE.error);
    if (match) {
      pendingKind = "error";
      pendingProcess = match.groups.name;
      pendingAttempt = null;
      continue;
    }

    match = line.match(RE.jobId);
    if (match) {
      const jobId = match.groups.jobId;
      if (pendingKind === "start" && pendingProcess !== null) {
        pendingAttempt = parsed.start(jobId, pendingProcess, timestamp);
      } else if (pendingKind === "error" && pendingProcess !== null) {
        parsed.finish(jobId, pendingProcess, timestamp, "failed");
      }
      continue;
    }

    match = line.match(RE.wildcards);
    if (match && pendingAttempt !== null) {
      pendingAttempt.sample_or_shard = match.groups.value;
    }
  }

  if (pendingKind === "start" && pendingAttempt === null) parsed.ignoredRecordCount += 1;
  if (TERMINAL_WORKFLOW_STATUSES.has(workflowStatus)) parsed.abortUnfinished();

  const counts = countAttempts(parsed.attempts);
  const finishedAttempts = [...TERMINAL_STATES].reduce((sum, state) => sum + counts[state], 0);
  const total = parsed.progressTotal ?? parsed.plannedTotal;
  let reason = null;
  if (total === null) reason = "the native log has not reported a planned step count yet";
  if (parsed.attempts.length === 0) {
    reason = options.reasonWhenEmpty ?? "the native log does not contain complete task records yet";
  }
  const limited = limitAttempts(parsed.attempts, maxAttempts);

  return {
    schema_version: OBSERVATION_SCHEMA_VERSION,
    engine: "snakemake",
    evidence: {
      kind: "snakemake_native_log",
      path: evidencePath,
      available: true,
      append_only: true,
      coverage: "native Snakemake execution log",
      reason: parsed.attempts.length === 0 ? reason : null,
      record_count: parsed.lineCount,
      ignored_record_count: parsed.ignoredRecordCount,
    },
    counts,
    count_unit: "task_attempts",
    progress: {
      completed: parsed.progressCompleted ?? counts.completed + counts.cached,
      finished_attempts: finishedAttempts,
      total: total ?? null,
      determinate: total !== null,
      reason,
    },
    structure: {
      kind: "discovered_processes",
      semantic_stages: false,
      ordering: "first_runtime_observation",
      processes: discoverProcesses(parsed.attempts),
    },
    attempts_truncated: limited.truncated,
    attempts: limited.attempts,
  };
}

/**
 * 便捷入口：直接解析一段日志文本。
 *
 * @param {string} text
 * @param {object} [options]
 * @returns {object} ExecutionObservation
 */
export function parseSnakemakeLogText(text, options = {}) {
  const lines = String(text ?? "").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return parseSnakemakeLog(lines, options);
}
