// science-ngs-run —— NGS 分析运行卡片（NGS Analysis Workbench 风格）的宿主引擎。
//
// 对标 Codex NGS Analysis Workbench 的「计划 → 原生审批 → 运行监控」闭环，但完全跑在
// dsh-science 自己的零依赖栈上：
//
//   ngs_plan     创建不可变执行计划（JSON + sha256 校验和），只读，不执行
//   ngs_run      原生审批（ctx.approval）后按计划精确启动（本地 / SSH 目标）
//   ngs_observe  读取运行状态 + 执行观测（ExecutionObservation，schema_version=1）
//   ngs_cancel   终止一次运行（尽力而为）
//   ngs_list     列出本项目的运行记录
//
// 运行注册表：<项目根>/.dsh/ngs/runs.json
// 计划注册表：<项目根>/.dsh/ngs/plans/<plan_id>.json
// 运行目录（目标机侧）：<plan.run_dir>/<run_id>/（run.sh、controller.log、exit、done）
//
// 浏览器卡片通过 engines/ngs-run-ui.mjs 的 REST 路由轮询 ngs_observe 的同一份 payload；
// 卡片本身在 client/remote-hosts-ui/src/ngs-card.js。
//
// 安全边界：
//   - ngs_plan / ngs_observe / ngs_list 只读；
//   - 唯一执行入口 ngs_run 必须通过计划校验和 + 原生审批；
//   - 命令以 argv 数组保存并按 argv 启动（远程经 shQuote 转义），不把模型文本拼进 shell。

import { promises as fsp, constants as fsConstants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

import * as core from "./core.mjs";
import {
  OBSERVATION_SCHEMA_VERSION,
  emptyObservation,
  parseSnakemakeLog,
} from "./ngs-observation.mjs";

export const name = "science-ngs-run";
export const inject = ["tools"];

const SCHEMA = 1;
const DEFAULT_MARKERS = ["research-manifest.json", ".dsh", ".git"];
const ACTIVE_STATUSES = new Set(["starting", "running", "cancel_requested"]);
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled", "unknown"]);
const MAX_TAIL_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MINUTES = 1440;

// ── 通用工具 ────────────────────────────────────────────────────────────────

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** 稳定 JSON：对象键排序，数组保序；用于 plan 校验和。 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computePlanChecksum(plan) {
  const body = { ...plan };
  delete body.plan_checksum;
  return `sha256:${sha256Hex(canonicalJson(body))}`;
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function readTail(file, maxBytes = MAX_TAIL_BYTES) {
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const start = Math.max(0, stat.size - maxBytes);
  const length = stat.size - start;
  let fh;
  try {
    fh = await fsp.open(file, "r");
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, start);
    return buf.toString("utf8");
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function runProcess(command, args, opts = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...(opts.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ code: -1, signal: null, stdout: "", stderr: String(err?.message ?? err), error: err });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* 忽略 */
        }
      }, opts.timeoutMs);
    }
    child.stdout?.on("data", (d) => {
      stdout += d;
    });
    child.stderr?.on("data", (d) => {
      stderr += d;
    });
    child.on("error", (err) => finish({ code: -1, signal: null, stdout, stderr: `${stderr}${err?.message ?? err}`, error: err }));
    child.on("close", (code, signal) => finish({ code: code ?? (signal ? 124 : -1), signal, stdout, stderr }));
    if (child.stdin) child.stdin.end(opts.input ?? "");
  });
}

// ── 计算目标（主机注册表）──────────────────────────────────────────────────

function remotesDir(config) {
  return config.hostsDir || path.join(process.env.DSH_HOME || path.join(os.homedir(), ".dsh"), "remotes");
}

async function loadHosts(config) {
  const p = path.join(remotesDir(config), "hosts.json");
  const raw = await core.readJson(p, { schema: SCHEMA, hosts: [] });
  return Array.isArray(raw.hosts) ? raw.hosts : [];
}

async function resolveTarget(targetId, config) {
  const id = String(targetId || "local").trim() || "local";
  if (id === "local") {
    return { target_id: "local", provider: "local", host: null };
  }
  const hosts = await loadHosts(config);
  const host = hosts.find((h) => h.id === id);
  if (!host) {
    throw core.sciErr(
      "ERR_HOST",
      `计算目标 ${id} 未注册。用 remote_host_add 添加主机，或把 target 设为 "local"（remote_host_list 可查看现有主机）。`
    );
  }
  return { target_id: id, provider: "ssh", host };
}

function sshArgsFor(host, command) {
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ConnectTimeout=15",
  ];
  if (host.port) args.push("-p", String(host.port));
  if (host.identityFile) args.push("-i", String(host.identityFile));
  args.push(host.alias, command);
  return args;
}

async function sshRun(host, command, opts = {}) {
  if (host.transport === "local") return runProcess("/bin/sh", ["-lc", command], opts);
  return runProcess("ssh", sshArgsFor(host, command), opts);
}

// ── 计划 / 运行注册表 ───────────────────────────────────────────────────────

function ngsDir(root) {
  return path.join(root, ".dsh", "ngs");
}

export function plansDir(root) {
  return path.join(ngsDir(root), "plans");
}

export function runsFile(root) {
  return path.join(ngsDir(root), "runs.json");
}

export async function readRuns(root) {
  const data = await core.readJson(runsFile(root), { schema: SCHEMA, runs: [] });
  return Array.isArray(data.runs) ? data.runs : [];
}

async function writeRuns(root, runs) {
  await core.writeJsonAtomic(runsFile(root), { schema: SCHEMA, runs, updatedAt: core.nowISO() });
}

async function withRuns(root, lockOpts, fn) {
  return core.withFileLock(
    runsFile(root),
    async () => {
      const runs = await readRuns(root);
      const out = await fn(runs);
      await writeRuns(root, runs);
      return out;
    },
    lockOpts
  );
}

// ── 计划 ────────────────────────────────────────────────────────────────────

export function buildCommand(args) {
  const explicit = Array.isArray(args?.command) ? args.command.map((x) => String(x)) : null;
  if (explicit) {
    if (explicit.length === 0 || explicit.some((x) => x.trim() === "")) {
      throw core.sciErr("ERR_VALIDATION", "command 不能为空，也不能包含空参数");
    }
    return explicit;
  }
  const snake = args?.snakemake;
  if (snake && typeof snake === "object" && !Array.isArray(snake)) {
    const snakefile = String(snake.snakefile || "").trim();
    if (!snakefile) throw core.sciErr("ERR_VALIDATION", "snakemake.snakefile 必填");
    const argv = ["snakemake", "--snakefile", snakefile];
    if (snake.configfile) argv.push("--configfile", String(snake.configfile));
    if (snake.directory) argv.push("--directory", String(snake.directory));
    argv.push("--cores", String(snake.cores ?? 1));
    if (snake.printshellcmds !== false) argv.push("--printshellcmds");
    for (const extra of core.asList(snake.extra)) argv.push(extra);
    return argv;
  }
  throw core.sciErr("ERR_VALIDATION", "必须提供 command（argv 数组）或 snakemake（{snakefile, configfile, directory, cores}）之一");
}

function normalizeTargetPayload(target) {
  return {
    target_id: target.target_id,
    provider: target.provider,
    ...(target.host?.transport ? { transport: target.host.transport } : {}),
  };
}

function defaultObservation(args, cwd, engine) {
  if (engine === "snakemake") {
    return {
      engine: "snakemake",
      log_dir: `${String(cwd).replace(/\/+$/, "")}/results/.snakemake/log`,
      pattern: "*.snakemake.log",
    };
  }
  return { engine, log_dir: null, pattern: null };
}

async function validatePlan(args, target) {
  const blockers = [];
  const warnings = [];
  const cwd = String(args.cwd || "").trim();
  if (!cwd) blockers.push("cwd 必填（目标机上的工作目录）");
  if (cwd && !cwd.startsWith("/") && target.target_id !== "local") {
    blockers.push("远程目标的 cwd 必须是绝对路径");
  }
  if (cwd && target.target_id === "local") {
    try {
      const stat = await fsp.stat(cwd);
      if (!stat.isDirectory()) blockers.push(`本地工作目录不是目录：${cwd}`);
      else await fsp.access(cwd, fsConstants.W_OK);
    } catch (err) {
      blockers.push(`本地工作目录不可用：${cwd}（${err?.code ?? err?.message}）`);
    }
  }
  if (target.target_id !== "local") {
    warnings.push("远程工作目录与命令在 ngs_run 启动前校验（ngs_plan 不发起远程连接）");
  }
  const timeout = args.timeout_minutes === undefined ? DEFAULT_TIMEOUT_MINUTES : Number(args.timeout_minutes);
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > 10080) {
    blockers.push("timeout_minutes 必须是 1–10080 的整数");
  }
  return { blockers, warnings, timeout };
}

/**
 * 创建不可变计划。纯本地操作：不连接远程主机、不执行命令。
 * @returns {object} plan（含 plan_id / plan_checksum，已落盘）
 */
export async function createPlan(args, exec, config = {}) {
  const root = await core.resolveRoot(args, exec, config.markers ?? DEFAULT_MARKERS);
  const target = await resolveTarget(args.target, config);
  const displayName = core.requireStr(args, "display_name");
  const command = buildCommand(args);
  const cwd = core.requireStr(args, "cwd");
  const engine = String(args.engine || (args.snakemake ? "snakemake" : "custom"));
  const { blockers, warnings, timeout } = await validatePlan(args, target);
  const planId = `ngsplan-${randomBytes(4).toString("hex")}`;
  const runDir = String(args.run_dir || path.join(cwd, ".dsh_ngs"));
  const plan = {
    schema: SCHEMA,
    plan_id: planId,
    display_name: displayName,
    binding: engine,
    target: normalizeTargetPayload(target),
    cwd,
    run_dir: runDir,
    engine,
    command,
    inputs: core.asList(args.inputs),
    observation: args.observation && typeof args.observation === "object" ? args.observation : defaultObservation(args, cwd, engine),
    effects: {
      run_dir: runDir,
      output_dir: path.join(cwd, "results"),
      controller_log: path.join(runDir, "<run_id>", "controller.log"),
      writes: [runDir, path.join(cwd, "results")],
    },
    readiness: { ok: blockers.length === 0, blockers, warnings },
    timeout_minutes: timeout,
    created_at: core.nowISO(),
  };
  plan.plan_checksum = computePlanChecksum(plan);

  const file = path.join(plansDir(root), `${planId}.json`);
  await core.writeJsonAtomic(file, { schema: SCHEMA, plan, file });
  return plan;
}

export async function loadPlan(root, planId) {
  const id = String(planId || "").trim();
  if (!/^ngsplan-[a-z0-9]+$/.test(id)) {
    throw core.sciErr("ERR_VALIDATION", `plan_id 格式非法：${planId}`);
  }
  const p = path.join(plansDir(root), `${id}.json`);
  const data = await core.readJson(p, null);
  if (!data || typeof data !== "object" || !data.plan) {
    throw core.sciErr("ERR_NOT_FOUND", `计划不存在：${id}（${p}）`);
  }
  return data.plan;
}

// ── 启动 ────────────────────────────────────────────────────────────────────

function runScript(plan, runDir) {
  const exitFile = path.join(runDir, "exit");
  const doneFile = path.join(runDir, "done");
  const logFile = path.join(runDir, "controller.log");
  const cmd = plan.command.map(shQuote).join(" ");
  const timeout = Math.max(1, Math.floor(plan.timeout_minutes || DEFAULT_TIMEOUT_MINUTES));
  return [
    "#!/bin/sh",
    `cd ${shQuote(plan.cwd)} || { echo 127 > ${shQuote(exitFile)}; echo done > ${shQuote(doneFile)}; exit 127; }`,
    "if command -v timeout >/dev/null 2>&1; then",
    `  timeout ${timeout}m ${cmd} > ${shQuote(logFile)} 2>&1`,
    "else",
    `  ${cmd} > ${shQuote(logFile)} 2>&1`,
    "fi",
    "rc=$?",
    `echo "$rc" > ${shQuote(exitFile)}`,
    `echo done > ${shQuote(doneFile)}`,
    "",
  ].join("\n");
}

function checkLocalDir(p) {
  return fsp.stat(p).then((s) => s.isDirectory()).catch(() => false);
}

async function launchLocal(plan, runDir, runId) {
  const ok = await checkLocalDir(plan.cwd);
  if (!ok) throw core.sciErr("ERR_TARGET", `本地工作目录不存在或不可读：${plan.cwd}`);
  await fsp.mkdir(runDir, { recursive: true });
  const scriptPath = path.join(runDir, "run.sh");
  await fsp.writeFile(scriptPath, runScript(plan, runDir), "utf8");
  const child = spawn("/bin/sh", [scriptPath], {
    cwd: plan.cwd,
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  return { pid: child.pid, runId };
}

async function launchRemote(host, plan, runDir, runId) {
  const scriptPath = path.join(runDir, "run.sh");
  const mk = await sshRun(host, `mkdir -p ${shQuote(runDir)}`, { timeoutMs: 30000 });
  if (mk.code !== 0) {
    throw core.sciErr("ERR_TARGET", `无法在 ${host.id} 上创建运行目录 ${runDir}：${(mk.stderr || mk.stdout).trim().slice(0, 400)}`);
  }
  const script = runScript(plan, runDir);
  const up = await sshRun(host, `cat > ${shQuote(scriptPath)}`, { input: script, timeoutMs: 60000 });
  if (up.code !== 0) {
    throw core.sciErr("ERR_TARGET", `无法上传运行脚本到 ${host.id}：${(up.stderr || up.stdout).trim().slice(0, 400)}`);
  }
  const launch = await sshRun(
    host,
    `chmod 700 ${shQuote(scriptPath)} && nohup sh ${shQuote(scriptPath)} >/dev/null 2>&1 < /dev/null & echo $!`,
    { timeoutMs: 60000 }
  );
  const pid = Number.parseInt((launch.stdout || "").trim().split(/\s+/).pop() ?? "", 10);
  if (launch.code !== 0 || !Number.isInteger(pid) || pid <= 0) {
    throw core.sciErr("ERR_TARGET", `无法在 ${host.id} 上启动运行：${(launch.stderr || launch.stdout).trim().slice(0, 400)}`);
  }
  return { pid, runId };
}

async function probeTargetDir(target, cwd) {
  if (target.target_id === "local") {
    const ok = await checkLocalDir(cwd);
    if (!ok) throw core.sciErr("ERR_TARGET", `本地工作目录不存在或不可读：${cwd}`);
    return;
  }
  const res = await sshRun(target.host, `test -d ${shQuote(cwd)} && echo ok`, { timeoutMs: 30000 });
  if (res.code !== 0 || !String(res.stdout).includes("ok")) {
    throw core.sciErr(
      "ERR_TARGET",
      `远程工作目录不可用：${target.host.id}:${cwd}（${(res.stderr || res.stdout).trim().slice(0, 300) || "ssh 或目录检查失败"}）`
    );
  }
}

// ── 观测 ────────────────────────────────────────────────────────────────────

async function readLocalExit(runDir) {
  const text = await fsp.readFile(path.join(runDir, "exit"), "utf8").catch(() => null);
  if (text === null) return null;
  const rc = Number.parseInt(text.trim(), 10);
  return Number.isFinite(rc) ? rc : null;
}

async function probeLocalRun(record) {
  const rc = await readLocalExit(record.run_dir);
  if (rc !== null) {
    return {
      status: rc === 0 ? "succeeded" : "failed",
      returncode: rc,
      completed_at: record.completed_at ?? core.nowISO(),
      failure_summary: rc === 0 ? null : `workflow controller exited with code ${rc}`,
    };
  }
  if (isPidAlive(record.pid)) return { status: record.status === "starting" ? "running" : record.status, returncode: null };
  return {
    status: "unknown",
    returncode: null,
    completed_at: core.nowISO(),
    failure_summary: "workflow controller disappeared before writing an exit record",
  };
}

async function probeRemoteRun(host, record) {
  const res = await sshRun(
    host,
    `if [ -f ${shQuote(path.join(record.run_dir, "exit"))} ]; then cat ${shQuote(path.join(record.run_dir, "exit"))}; else echo NONE; fi; ` +
      `if kill -0 ${Number(record.pid) || 0} 2>/dev/null; then echo ALIVE; else echo DEAD; fi`,
    { timeoutMs: 30000 }
  );
  const lines = String(res.stdout || "").trim().split(/\s+/);
  const first = lines[0] ?? "NONE";
  const alive = lines[1] === "ALIVE";
  if (first !== "NONE") {
    const rc = Number.parseInt(first, 10);
    return {
      status: rc === 0 ? "succeeded" : "failed",
      returncode: Number.isFinite(rc) ? rc : null,
      completed_at: record.completed_at ?? core.nowISO(),
      failure_summary: rc === 0 ? null : `workflow controller exited with code ${rc}`,
    };
  }
  if (alive) return { status: record.status === "starting" ? "running" : record.status, returncode: null };
  return {
    status: "unknown",
    returncode: null,
    completed_at: core.nowISO(),
    failure_summary: "workflow controller disappeared before writing an exit record",
  };
}

async function probeRun(record, config) {
  if (TERMINAL_STATUSES.has(record.status)) return record;
  try {
    const target = await resolveTarget(record.target?.target_id ?? "local", config);
    const probe = target.target_id === "local" ? await probeLocalRun(record) : await probeRemoteRun(target.host, record);
    return { ...record, ...probe };
  } catch {
    // 目标暂不可达（SSH 抖动 / 主机被移除）：不要因此把运行判死或让卡片 500，
    // 保留最后一次已知状态，下一轮轮询再协调。
    return record;
  }
}

async function newestLocalLog(observation) {
  const dir = observation?.log_dir;
  const pattern = observation?.pattern || "*.snakemake.log";
  if (!dir) return null;
  const entries = await fsp.readdir(dir).catch(() => null);
  if (!entries) return null;
  const suffix = pattern.replace(/^\*/, "");
  const candidates = [];
  for (const name of entries) {
    if (suffix && !name.endsWith(suffix)) continue;
    const full = path.join(dir, name);
    const stat = await fsp.stat(full).catch(() => null);
    if (stat?.isFile()) candidates.push({ full, mtime: stat.mtimeMs });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0].full;
}

async function newestRemoteLog(host, observation) {
  const dir = observation?.log_dir;
  const pattern = observation?.pattern || "*.snakemake.log";
  if (!dir) return null;
  const res = await sshRun(host, `ls -t ${shQuote(`${dir}/${pattern}`)} 2>/dev/null | head -1`, { timeoutMs: 30000 });
  const first = String(res.stdout || "").trim().split("\n")[0];
  return first || null;
}

async function executionFor(record, config) {
  const observation = record.observation;
  if (record.engine !== "snakemake" || !observation?.log_dir) {
    return emptyObservation({
      engine: record.engine || "custom",
      evidenceKind: "unsupported_engine",
      evidencePath: null,
      reason: "this engine has no execution-log observer yet",
    });
  }
  const target = await resolveTarget(record.target?.target_id ?? "local", config);
  const maxTail = config.maxTailBytes ?? MAX_TAIL_BYTES;
  if (target.target_id === "local") {
    const logPath = await newestLocalLog(observation);
    if (!logPath) {
      return emptyObservation({
        evidencePath: observation.log_dir,
        reason: "Snakemake has not produced a native execution log yet",
      });
    }
    const text = (await readTail(logPath, maxTail)) ?? "";
    return parseSnakemakeLog(text.split("\n"), {
      evidencePath: logPath,
      workflowStatus: record.status,
    });
  }
  const logPath = await newestRemoteLog(target.host, observation);
  if (!logPath) {
    return emptyObservation({
      evidencePath: observation.log_dir,
      reason: "Snakemake has not produced a native execution log yet",
    });
  }
  const res = await sshRun(target.host, `tail -c ${maxTail} ${shQuote(logPath)}`, { timeoutMs: 60000 });
  return parseSnakemakeLog(String(res.stdout || "").split("\n"), {
    evidencePath: logPath,
    workflowStatus: record.status,
  });
}

async function controllerLogTail(record, config) {
  const target = await resolveTarget(record.target?.target_id ?? "local", config);
  const maxTail = config.maxTailBytes ?? MAX_TAIL_BYTES;
  if (target.target_id === "local") {
    return readTail(path.join(record.run_dir, "controller.log"), maxTail);
  }
  const res = await sshRun(target.host, `tail -c ${maxTail} ${shQuote(path.join(record.run_dir, "controller.log"))}`, {
    timeoutMs: 60000,
  });
  if (res.code !== 0) return null;
  return String(res.stdout || "");
}

function runPayload(record, execution, logTail) {
  return {
    ok: true,
    registry_run_id: record.run_id,
    run_id: record.run_id,
    plan_id: record.plan_id,
    plan_checksum: record.plan_checksum,
    display_name: record.display_name,
    binding: record.binding,
    status: record.status,
    pid: record.pid,
    returncode: record.returncode,
    failure_summary: record.failure_summary ?? null,
    target: record.target,
    run_dir: record.run_dir,
    cwd: record.cwd,
    command_argv: record.command,
    warnings: record.warnings ?? [],
    log_tail: logTail,
    execution,
    revision: record.revision,
    started_at: record.started_at,
    completed_at: record.completed_at ?? null,
    schema_version: SCHEMA,
    observation_schema_version: OBSERVATION_SCHEMA_VERSION,
  };
}

/**
 * 读取（并推进）一次运行的状态与执行观测。浏览器卡片与 ngs_observe 工具共用。
 *
 * @param {string} root 项目根
 * @param {{run_id?: string, plan_id?: string}} query
 * @param {object} [config]
 * @returns {Promise<object>} run payload（ok:true）
 */
export async function observeRunAt(root, query, config = {}) {
  const wantedRun = String(query?.run_id || "").trim();
  const wantedPlan = String(query?.plan_id || "").trim();
  if (!wantedRun && !wantedPlan) throw core.sciErr("ERR_VALIDATION", "需要 run_id 或 plan_id");
  const lockOpts = config.lock ?? { timeoutMs: 10000, staleMs: 30000 };
  const update = await withRuns(root, lockOpts, async (runs) => {
    let record = null;
    if (wantedRun) record = runs.find((r) => r.run_id === wantedRun) ?? null;
    else {
      const candidates = runs.filter((r) => r.plan_id === wantedPlan);
      candidates.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
      record = candidates[0] ?? null;
    }
    if (!record) {
      throw core.sciErr("ERR_NOT_FOUND", wantedRun ? `运行不存在：${wantedRun}` : `该计划还没有运行记录：${wantedPlan}`);
    }
    if (!TERMINAL_STATUSES.has(record.status)) {
      const probed = await probeRun(record, config);
      if (probed.status !== record.status || probed.returncode !== record.returncode) {
        record.status = probed.status;
        record.returncode = probed.returncode;
        record.completed_at = probed.completed_at ?? record.completed_at;
        record.failure_summary = probed.failure_summary ?? record.failure_summary;
        record.revision = (record.revision ?? 1) + 1;
      }
    }
    record.last_observed_at = core.nowISO();
    return { ...record };
  });

  const execution = await executionFor(update, config).catch((err) =>
    emptyObservation({
      engine: update.engine || "snakemake",
      evidencePath: update.observation?.log_dir ?? null,
      reason: `execution evidence could not be read: ${err?.message ?? err}`,
    })
  );
  const logTail = await controllerLogTail(update, config).catch(() => null);
  return runPayload(update, execution, logTail);
}

/** 列出本项目的运行记录（卡片刷新/面板用）。 */
export async function listRunsAt(root) {
  const runs = await readRuns(root);
  runs.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
  return {
    ok: true,
    count: runs.length,
    runs: runs.map((r) => ({
      run_id: r.run_id,
      plan_id: r.plan_id,
      display_name: r.display_name,
      target: r.target,
      status: r.status,
      pid: r.pid,
      started_at: r.started_at,
      completed_at: r.completed_at ?? null,
      returncode: r.returncode ?? null,
    })),
  };
}

/** 按 (run_id | plan_id) 取消一次运行（尽力而为）。 */
export async function cancelRunAt(root, runId, config = {}) {
  const id = String(runId || "").trim();
  if (!id) throw core.sciErr("ERR_VALIDATION", "run_id 必填");
  const lockOpts = config.lock ?? { timeoutMs: 10000, staleMs: 30000 };
  return withRuns(root, lockOpts, async (runs) => {
    const record = runs.find((r) => r.run_id === id);
    if (!record) throw core.sciErr("ERR_NOT_FOUND", `运行不存在：${id}`);
    if (TERMINAL_STATUSES.has(record.status)) {
      return { ok: true, run_id: id, status: record.status, note: "运行已结束，无需取消" };
    }
    const target = await resolveTarget(record.target?.target_id ?? "local", config);
    if (target.target_id === "local") {
      try {
        process.kill(Number(record.pid), "SIGTERM");
      } catch {
        /* 进程可能已结束 */
      }
    } else {
      await sshRun(target.host, `kill ${Number(record.pid) || 0} 2>/dev/null || true`, { timeoutMs: 30000 });
    }
    record.status = "cancelled";
    record.completed_at = core.nowISO();
    record.cancel_requested_at = core.nowISO();
    record.revision = (record.revision ?? 1) + 1;
    return { ok: true, run_id: id, status: "cancelled" };
  });
}

// ── 工具 ────────────────────────────────────────────────────────────────────

function sciTool(ctx, config, { name: toolName, description, parameters, presentTitle, outputSchema, execute }) {
  const tool = core.makeTool({
    name: toolName,
    description,
    parameters,
    presentTitle,
    outputSchema,
    async execute(args, exec) {
      return execute(args, exec);
    },
  });
  ctx.tools.register(tool);
}

function requireRunConfig(config) {
  return {
    markers: Array.isArray(config.markers) && config.markers.length ? config.markers : DEFAULT_MARKERS,
    hostsDir: config.hostsDir,
    requireApproval: config.requireApproval !== false,
    maxTailBytes: config.maxTailBytes,
    lock: config.lock,
  };
}

function apply(ctx, config = {}) {
  const cfg = requireRunConfig(config);
  const lockOpts = cfg.lock ?? { timeoutMs: 10000, staleMs: 30000 };

  // ── ngs_plan ─────────────────────────────────────────────────────────────
  sciTool(ctx, cfg, {
    name: "ngs_plan",
    presentTitle: "NGS 执行计划",
    description:
      "为一条 NGS 分析创建不可变执行计划（只读，不执行、不连接远程主机）：把目标机、工作目录、精确命令（argv）、输入、超时和执行观测契约冻结成 plan.json，并返回 plan_id 与 sha256 校验和。之后只能由 ngs_run 按 (plan_id, plan_checksum) 请求原生审批并执行。工作流引擎目前支持 snakemake 日志观测；command 也可直接给任意 argv（engine=custom 时无执行观测）。",
    outputSchema: { type: "object" },
    parameters: {
      root: { type: "string", description: "项目根（默认自动探测）" },
      display_name: { type: "string", required: true, description: "计划显示名（卡片标题），如「GI03 49样本宿主reads比对率重算 v1.0.0」" },
      target: { type: "string", description: "计算目标 id（local 或 remote_host_list 中的主机 id；默认 local）" },
      cwd: { type: "string", required: true, description: "目标机上的工作目录（绝对路径）；Snakemake 原生日志默认从 <cwd>/results/.snakemake/log 读取" },
      command: { type: "array", items: { type: "string" }, description: "精确 argv 命令数组（与 snakemake 二选一）" },
      snakemake: {
        type: "object",
        description: "Snakemake 简写：{snakefile, configfile?, directory?, cores?, printshellcmds?, extra?}（与 command 二选一）",
        properties: {
          snakefile: { type: "string" },
          configfile: { type: "string" },
          directory: { type: "string" },
          cores: { type: "integer" },
          printshellcmds: { type: "boolean" },
          extra: { type: "array", items: { type: "string" } },
        },
      },
      engine: { type: "string", enum: ["snakemake", "nextflow", "custom"], description: "工作流引擎（默认 snakemake）" },
      inputs: { type: "array", items: { type: "string" }, description: "输入文件/目录（目标机路径，记录到计划里）" },
      run_dir: { type: "string", description: "目标机上的运行目录（默认 <cwd>/.dsh_ngs）" },
      timeout_minutes: { type: "integer", description: "超时分钟数（1–10080，默认 1440）" },
      observation: { type: "object", description: "执行观测契约覆盖：{engine, log_dir, pattern}" },
    },
    async execute(args, exec) {
      return createPlan(args, exec, cfg);
    },
  });

  // ── ngs_run ──────────────────────────────────────────────────────────────
  sciTool(ctx, cfg, {
    name: "ngs_run",
    presentTitle: "NGS 运行",
    description:
      "请求原生审批并执行一个已评审的 NGS 计划（唯一执行入口）：按 plan_id 重新载入计划、校验 plan_checksum，审批通过后按计划里的精确 argv 在目标机上启动（本地 detached 进程或 SSH），写运行注册表并返回可轮询的运行回执。卡片会以 2.5s 轮询 ngs_observe。重复执行同一计划默认拒绝（force=true 才允许重跑）。",
    outputSchema: { type: "object" },
    parameters: {
      root: { type: "string", description: "项目根（默认自动探测）" },
      plan_id: { type: "string", required: true, description: "ngs_plan 返回的计划 id" },
      plan_checksum: { type: "string", required: true, description: "ngs_plan 返回的 sha256 校验和（防止计划被篡改）" },
      approve: { type: "boolean", description: "是否要求原生审批（默认按配置 requireApproval=true；false 仅供无人值守/测试）" },
      force: { type: "boolean", description: "同一计划已有活动运行时是否强制重跑（默认 false）" },
    },
    async execute(args, exec) {
      const root = await core.resolveRoot(args, exec, cfg.markers);
      const plan = await loadPlan(root, core.requireStr(args, "plan_id"));
      const checksum = core.requireStr(args, "plan_checksum");
      if (plan.plan_checksum !== checksum) {
        throw core.sciErr(
          "ERR_VALIDATION",
          `计划校验和与注册表不一致（期望 ${plan.plan_checksum}，收到 ${checksum}）：计划可能已被修改，请重新 ngs_plan 并评审。`
        );
      }
      if (!plan.readiness?.ok) {
        throw core.sciErr(
          "ERR_VALIDATION",
          `计划不可执行：${(plan.readiness?.blockers ?? []).join("；") || "未通过计划校验"}`
        );
      }
      const runs = await readRuns(root);
      const active = runs.find((r) => r.plan_id === plan.plan_id && ACTIVE_STATUSES.has(r.status));
      if (active && args.force !== true) {
        throw core.sciErr(
          "ERR_LIMIT",
          `该计划已有活动运行 ${active.run_id}（${active.status}）。等它结束，或用 force=true 显式重跑。`
        );
      }

      const reason = [
        `NGS 计划：${plan.display_name}`,
        `目标：${plan.target.target_id} ｜ 工作目录：${plan.cwd}`,
        `引擎：${plan.engine} ｜ 超时：${plan.timeout_minutes} 分钟`,
        `计划 ID：${plan.plan_id}`,
        `校验和：${plan.plan_checksum}`,
        `命令：${plan.command.join(" ")}`,
      ].join("\n");
      if (cfg.requireApproval && args.approve !== false) {
        const approval = ctx?.get?.("approval");
        if (!approval || !exec?.agent) {
          throw core.sciErr(
            "ERR_APPROVAL",
            `无法请求审批（approval 服务或 agent 上下文不可用）。无人值守场景可显式传 approve=false，或在插件配置里设 requireApproval=false。\n审批内容：${reason}`
          );
        }
        const outcome = await approval.request({
          agent: exec.agent,
          toolName: exec.name || "ngs_run",
          callId: exec.callId,
          reason,
          signal: exec.signal,
        });
        if (outcome !== "allowed-once") {
          throw core.sciErr("ERR_APPROVAL", `运行未获批准（${outcome}）。计划：${plan.plan_id}`);
        }
      }

      // 审批期间计划文件可能被改动：批准后重新载入并按同一 checksum 复验（对应 Codex
      // 在 native approval 之后 revalidate registered plan 的语义）。
      const revalidated = await loadPlan(root, plan.plan_id);
      if (revalidated.plan_checksum !== checksum) {
        throw core.sciErr("ERR_VALIDATION", `审批后计划校验和已变化（${revalidated.plan_checksum}），拒绝执行；请重新 ngs_plan。`);
      }

      const target = await resolveTarget(plan.target?.target_id ?? "local", cfg);
      await probeTargetDir(target, plan.cwd);

      const runId = `ngsrun-${randomBytes(4).toString("hex")}`;
      const runDir = path.join(plan.run_dir, runId);
      let launched;
      try {
        launched = target.target_id === "local"
          ? await launchLocal(plan, runDir, runId)
          : await launchRemote(target.host, plan, runDir, runId);
      } catch (err) {
        throw err?.code ? err : core.sciErr("ERR_TARGET", `启动失败：${err?.message ?? err}`);
      }

      const record = {
        schema: SCHEMA,
        run_id: runId,
        plan_id: plan.plan_id,
        plan_checksum: plan.plan_checksum,
        display_name: plan.display_name,
        binding: plan.binding,
        engine: plan.engine,
        target: plan.target,
        cwd: plan.cwd,
        run_dir: runDir,
        command: plan.command,
        observation: plan.observation,
        timeout_minutes: plan.timeout_minutes,
        controller_log: path.join(runDir, "controller.log"),
        status: "running",
        pid: launched.pid,
        started_at: core.nowISO(),
        completed_at: null,
        returncode: null,
        failure_summary: null,
        warnings: plan.readiness?.warnings ?? [],
        revision: 1,
        last_observed_at: null,
      };
      await withRuns(root, lockOpts, async (list) => {
        list.push(record);
      });

      const execution = await executionFor(record, cfg).catch(() =>
        emptyObservation({ engine: record.engine, evidencePath: record.observation?.log_dir ?? null, reason: "waiting for execution evidence" })
      );
      const logTail = await controllerLogTail(record, cfg).catch(() => null);
      return runPayload(record, execution, logTail);
    },
  });

  // ── ngs_observe ──────────────────────────────────────────────────────────
  sciTool(ctx, cfg, {
    name: "ngs_observe",
    presentTitle: "NGS 运行观测",
    description:
      "读取一次 NGS 运行的生命周期与执行观测（ExecutionObservation）：协调控制器状态（本地 ps / 远程 kill -0 或 exit 记录），读取控制器日志尾部与工作流原生日志（Snakemake），返回进度、process 分组、task attempts 明细。传 run_id 或 plan_id（后者取该计划最新一次运行）。运行中可反复调用；卡片轮询的同一份 payload 由此产生。",
    outputSchema: { type: "object" },
    parameters: {
      root: { type: "string", description: "项目根（默认自动探测）" },
      run_id: { type: "string", description: "运行 id（ngsrun-…）" },
      plan_id: { type: "string", description: "计划 id；取其最新一次运行" },
    },
    async execute(args, exec) {
      const root = await core.resolveRoot(args, exec, cfg.markers);
      return observeRunAt(root, { run_id: args.run_id, plan_id: args.plan_id }, cfg);
    },
  });

  // ── ngs_cancel ───────────────────────────────────────────────────────────
  sciTool(ctx, cfg, {
    name: "ngs_cancel",
    presentTitle: "取消 NGS 运行",
    description:
      "取消一次 NGS 运行（尽力而为）：本地向控制器 PID 发 SIGTERM；远程 ssh kill。把运行标记为 cancelled 并写完成时间。不会清理已产生的文件。",
    outputSchema: { type: "object" },
    parameters: {
      root: { type: "string", description: "项目根（默认自动探测）" },
      run_id: { type: "string", required: true, description: "运行 id" },
    },
    async execute(args, exec) {
      const root = await core.resolveRoot(args, exec, cfg.markers);
      return cancelRunAt(root, core.requireStr(args, "run_id"), cfg);
    },
  });

  // ── ngs_list ─────────────────────────────────────────────────────────────
  sciTool(ctx, cfg, {
    name: "ngs_list",
    presentTitle: "NGS 运行列表",
    description: "列出本项目的 NGS 运行记录（run_id、计划、目标、状态、起止时间），用于 UI 或会话里回顾。",
    outputSchema: { type: "object" },
    parameters: {
      root: { type: "string", description: "项目根（默认自动探测）" },
    },
    async execute(args, exec) {
      const root = await core.resolveRoot(args, exec, cfg.markers);
      return listRunsAt(root);
    },
  });
}

export { apply, ACTIVE_STATUSES, TERMINAL_STATUSES };
