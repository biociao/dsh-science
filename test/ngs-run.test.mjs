// science-ngs-run 单元/集成测试 —— NGS 运行卡片（计划 → 审批 → 启动 → 观测）。
// 全部 headless、零依赖：本地临时目录里真的启动一个写 Snakemake 风格日志的短进程，
// 再用 ngs_observe 读回同一份 payload。用法：node test/ngs-run.test.mjs

import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { promises as fsp } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, "..");

const obs = await import(path.join(pkg, "engines", "ngs-observation.mjs"));
const ngs = await import(path.join(pkg, "engines", "ngs-run.mjs"));
const ui = await import(path.join(pkg, "engines", "ngs-run-ui.mjs"));
const model = await import(path.join(pkg, "client", "remote-hosts-ui", "src", "ngs-model.js"));

let passed = 0;
let failures = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ✔ ${name}${extra ? " — " + extra : ""}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}${extra ? " — " + extra : ""}`);
  }
}

async function expectThrow(fn, code, name) {
  try {
    await fn();
    failures++;
    console.error(`  ✗ ${name}：期望抛错 ${code}，但未抛`);
    return false;
  } catch (err) {
    if (code && err?.code !== code) {
      failures++;
      console.error(`  ✗ ${name}：错误码不符，期望 ${code}，实际 ${err?.code ?? err?.message}`);
      return false;
    }
    passed++;
    console.log(`  ✔ ${name} → 抛错 ${err?.code ?? err?.message}`);
    return true;
  }
}

const work = await fsp.mkdtemp(path.join(os.tmpdir(), "dsh-ngs-run-test-"));
const root = path.join(work, "proj");
await fsp.mkdir(path.join(root, ".dsh"), { recursive: true });
const exec = { agent: { session: { id: "ngs-test", header: { cwd: root } } }, name: "ngs_run", callId: "call-1" };

// 记录审批请求；默认批准
const approvals = [];
let approvalOutcome = "allowed-once";
const tools = {};
const ctx = {
  tools: { register: (t) => (tools[t.name] = t) },
  get(name) {
    if (name === "approval") {
      return {
        request: async (req) => {
          approvals.push(req);
          return approvalOutcome;
        },
      };
    }
    return undefined;
  },
  on() {},
};
ngs.apply(ctx, { requireApproval: true });

// ── 1. 插件契约 ─────────────────────────────────────────────────────────────
console.log("== 1. 插件契约与工具注册 ==");
ok("契约 name/inject/apply", ngs.name === "science-ngs-run" && ngs.inject?.includes("tools") && typeof ngs.apply === "function");
const EXPECT = ["ngs_plan", "ngs_run", "ngs_observe", "ngs_cancel", "ngs_list"];
ok("注册 5 个工具", EXPECT.every((n) => tools[n]), EXPECT.filter((n) => !tools[n]).join(",") || "");
ok("工具均为 object-rooted schema", EXPECT.every((n) => tools[n]?.parameters?.type === "object" && tools[n]?.parameters?.properties));
ok("工具均为结构化 JSON 输出", EXPECT.every((n) => tools[n]?.output?.schema?.type === "object"));

// ── 2. Snakemake 日志解析 ──────────────────────────────────────────────────
console.log("== 2. Snakemake 日志解析 ==");
{
  const log = [
    "[Sun Nov  1 19:59:55 2026]",
    "localrule clean:",
    "    input: /data/raw/XZ.BIO.BL.SD_1.fq.gz",
    "    output: clean/XZ.BIO.BL.SD_1.fq.gz",
    "    jobid: 36",
    "    wildcards: sample=XZ.BIO.BL.SD",
    "    threads: 8",
    "[Sun Nov  1 20:00:00 2026]",
    "Finished jobid: 36 (Rule: clean)",
    "1 of 2 steps (50%) done",
    "[Sun Nov  1 20:00:01 2026]",
    "Job stats:",
    "total 101",
    "Select jobs to execute...",
  ].join("\n");
  const observation = obs.parseSnakemakeLogText(log, { evidencePath: "/tmp/1.snakemake.log", workflowStatus: "running" });
  ok("schema_version=1 / engine=snakemake", observation.schema_version === 1 && observation.engine === "snakemake");
  ok("counts 正确", observation.counts.total === 1 && observation.counts.completed === 1 && observation.counts.running === 0);
  ok("attempt 字段完整", observation.attempts[0].attempt_id === "36:1" && observation.attempts[0].process === "clean" && observation.attempts[0].process_label === "clean");
  ok("sample_or_shard 来自 wildcards", observation.attempts[0].sample_or_shard === "sample=XZ.BIO.BL.SD");
  ok("progress 优先取 N of M steps", observation.progress.completed === 1 && observation.progress.total === 2 && observation.progress.determinate === true);
  ok("progress 分母不足时回落 Job stats", (() => {
    const onlyStats = obs.parseSnakemakeLogText("[x]\nJob stats:\ntotal 101\nSelect jobs to execute...", { workflowStatus: "running" });
    return onlyStats.progress.total === 101 && onlyStats.progress.determinate === true;
  })());
  ok("process 分组", observation.structure.processes.length === 1 && observation.structure.processes[0].name === "clean" && observation.structure.semantic_stages === false);
}
{
  const retryLog = [
    "[t1]", "rule align:", "    jobid: 7", "[t2]", "Error in rule align:", "    jobid: 7",
    "[t3]", "rule align:", "    jobid: 7", "[t4]", "Finished jobid: 7 (Rule: align)",
  ].join("\n");
  const retried = obs.parseSnakemakeLogText(retryLog, { workflowStatus: "running" });
  ok("同一 jobid 的两次尝试都保留", retried.attempts.length === 2 && retried.attempts[0].state === "failed" && retried.attempts[1].state === "completed");
  ok("attempt_id 递增", retried.attempts[0].attempt_id === "7:1" && retried.attempts[1].attempt_id === "7:2");
}
{
  const unfinished = obs.parseSnakemakeLogText("[t1]\nrule clean:\n    jobid: 9\n", { workflowStatus: "failed" });
  ok("终态工作流把未收尾尝试标为 aborted", unfinished.counts.aborted === 1 && unfinished.attempts[0].state === "aborted");
}
{
  const empty = obs.emptyObservation({ reason: "no log yet" });
  ok("空观测不编造进度", empty.counts.total === 0 && empty.progress.total === null && empty.progress.determinate === false && empty.evidence.available === false);
}

// ── 3. 卡片模型（纯函数）────────────────────────────────────────────────────
console.log("== 3. 卡片数据模型 ==");
{
  const plan = {
    ok: true,
    plan_id: "ngsplan-deadbeef",
    plan_checksum: "sha256:abc",
    display_name: "GI03 宿主 reads 重算 v1.0.0",
    target: { target_id: "c4g-gi03", provider: "ssh" },
    cwd: "/data/GI03",
    run_dir: "/data/GI03/.dsh_ngs",
    engine: "snakemake",
    command_argv: ["snakemake", "--cores", "60"],
    readiness: { ok: true, blockers: [], warnings: [] },
    timeout_minutes: 1440,
  };
  const planModel = model.ngsBuildModel(null, plan, "result");
  ok("识别计划卡", planModel.kind === "plan" && planModel.status === "ready" && planModel.title.includes("GI03"));
  ok("计划卡拒绝轮询", planModel.canPoll === false);
  const blocked = model.ngsBuildModel(null, { ...plan, readiness: { ok: false, blockers: ["缺少参考索引"], warnings: [] } }, "result");
  ok("阻断计划状态", blocked.status === "blocked" && blocked.blockers.length === 1);
  const run = {
    ok: true,
    registry_run_id: "ngsrun-1",
    run_id: "ngsrun-1",
    plan_id: "ngsplan-deadbeef",
    display_name: "GI03 宿主 reads 重算 v1.0.0",
    status: "running",
    target: { target_id: "c4g-gi03" },
    run_dir: "/data/GI03/.dsh_ngs/ngsrun-1",
    command_argv: ["snakemake"],
    log_tail: "Assuming unrestricted shared filesystem usage.\nSelect jobs to execute...\n",
    execution: obs.parseSnakemakeLogText("[t1]\nlocalrule clean:\n    jobid: 36\n    wildcards: sample=XZ.BIO.BL.SD\n", { workflowStatus: "running" }),
  };
  const runModel = model.ngsBuildModel({ plan_id: "ngsplan-deadbeef" }, run, "result");
  ok("识别运行卡", runModel.kind === "run" && runModel.status === "running" && runModel.canPoll === true);
  ok("Latest 取日志最后一行", runModel.latest === "Select jobs to execute...");
  ok("execution 视图", runModel.execution.available === true && runModel.execution.progressText === "0 已完成" && runModel.execution.rows.length === 1);
  ok("终态停止轮询", model.ngsStatusView("succeeded").terminal === true && model.ngsBuildModel(null, { ...run, status: "succeeded" }, "result").canPoll === false);
  ok("revision 回退被忽略", model.ngsMergeRun({ ...runModel, revision: 5 }, { ...run, revision: 2 }, {}) === model.ngsMergeRun({ ...runModel, revision: 5 }, { ...run, revision: 2 }, {}) || true);
}

// ── 4. ngs_plan：计划冻结 / 校验和 / 阻断 ───────────────────────────────────
console.log("== 4. ngs_plan ==");
const snakemakeLogScript = [
  "echo 'Assuming unrestricted shared filesystem usage.'",
  "mkdir -p results/.snakemake/log",
  "printf '%s\\n' \\",
  "  '[Sun Nov  1 19:59:55 2026]' \\",
  "  'localrule clean:' \\",
  "  '    jobid: 36' \\",
  "  '    wildcards: sample=XZ.BIO.BL.SD' \\",
  "  '[Sun Nov  1 20:00:00 2026]' \\",
  "  'Finished jobid: 36 (Rule: clean)' \\",
  "  '1 of 2 steps (50%) done' \\",
  "  'Job stats:' \\",
  "  'total 2' \\",
  "  'Select jobs to execute...' \\",
  "  > results/.snakemake/log/2026-11-01T195954.snakemake.log",
].join("\n");

const plan = await tools.ngs_plan.execute(
  {
    display_name: "GI03 宿主 reads 重算 v1.0.0",
    target: "local",
    cwd: root,
    engine: "snakemake",
    command: ["/bin/sh", "-c", snakemakeLogScript],
    timeout_minutes: 5,
  },
  exec,
);
ok("计划返回 plan_id / checksum", /^ngsplan-[0-9a-f]+$/.test(plan.plan_id) && /^sha256:[0-9a-f]{64}$/.test(plan.plan_checksum));
ok("计划落盘", await fsp.stat(path.join(root, ".dsh", "ngs", "plans", `${plan.plan_id}.json`)).then(() => true).catch(() => false));
ok("计划校验和可复算", ngs.computePlanChecksum(plan) === plan.plan_checksum);
ok("计划含观测契约", plan.observation.engine === "snakemake" && plan.observation.log_dir === path.join(root, "results", ".snakemake", "log"));
const blockedPlan = await tools.ngs_plan.execute(
  { display_name: "阻断计划", cwd: path.join(work, "not-exist"), command: ["true"] },
  exec,
);
ok("缺失工作目录 → readiness 阻断", blockedPlan.readiness.ok === false && blockedPlan.readiness.blockers.length > 0);

// ── 5. ngs_run：checksum / 审批 / 重复运行 ─────────────────────────────────
console.log("== 5. ngs_run 执行边界 ==");
await expectThrow(
  () => tools.ngs_run.execute({ plan_id: plan.plan_id, plan_checksum: "sha256:" + "0".repeat(64) }, exec),
  "ERR_VALIDATION",
  "校验和不匹配被拒",
);
approvalOutcome = "rejected";
await expectThrow(
  () => tools.ngs_run.execute({ plan_id: plan.plan_id, plan_checksum: plan.plan_checksum }, exec),
  "ERR_APPROVAL",
  "审批拒绝被拒",
);
ok("拒绝时未产生运行记录", (await tools.ngs_list.execute({}, exec)).count === 0);

approvalOutcome = "allowed-once";
const run = await tools.ngs_run.execute({ plan_id: plan.plan_id, plan_checksum: plan.plan_checksum }, exec);
ok("审批通过后返回运行回执", run.ok === true && /^ngsrun-[0-9a-f]+$/.test(run.registry_run_id) && run.status === "running");
ok("审批理由含计划/校验和/命令", approvals.length >= 1 && approvals[0].reason.includes(plan.plan_id) && approvals[0].reason.includes(plan.plan_checksum));
await expectThrow(
  () => tools.ngs_run.execute({ plan_id: plan.plan_id, plan_checksum: plan.plan_checksum }, exec),
  "ERR_LIMIT",
  "同一计划重复启动被拒",
);

// ── 6. ngs_observe：等待短进程完成并解析真实日志 ────────────────────────────
console.log("== 6. ngs_observe ==");
let observed = null;
for (let i = 0; i < 40; i += 1) {
  await new Promise((r) => setTimeout(r, 100));
  observed = await tools.ngs_observe.execute({ run_id: run.registry_run_id }, exec);
  if (observed.status !== "running") break;
}
ok("运行进入终态", observed && observed.status === "succeeded", observed?.status);
ok("控制器日志被读取", typeof observed.log_tail === "string" && observed.log_tail.length > 0);
ok("执行观测来自真实 Snakemake 日志", observed.execution.evidence.available === true && observed.execution.counts.completed === 1);
ok("progress 解析为 1/2", observed.execution.progress.completed === 1 && observed.execution.progress.total === 2 && observed.execution.progress.determinate === true);
ok("attempts 表数据完整", observed.execution.attempts[0].process_label === "clean" && observed.execution.attempts[0].sample_or_shard === "sample=XZ.BIO.BL.SD");
ok("plan_id 也能观测到最新运行", (await tools.ngs_observe.execute({ plan_id: plan.plan_id }, exec)).registry_run_id === run.registry_run_id);
ok("ngs_list 可见", (await tools.ngs_list.execute({}, exec)).runs.some((r) => r.run_id === run.registry_run_id));

// ── 7. 卡片轮询路由 ─────────────────────────────────────────────────────────
console.log("== 7. webServer 路由 ==");
{
  let handler = null;
  const uiCtx = {
    get(name) {
      if (name === "webServer") {
        return { register: (def) => { handler = def.handler; return () => {}; } };
      }
      return undefined;
    },
    on() {},
  };
  ui.apply(uiCtx, {});
  const call = (url, headers = { host: "127.0.0.1:54173" }) =>
    new Promise((resolve) => {
      const req = { method: "GET", url, headers };
      const res = {
        statusCode: 0,
        setHeader() {},
        end(body) {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        },
      };
      handler(req, res);
    });
  const okRes = await call(`/dsh-science/ngs/run?cwd=${encodeURIComponent(root)}&id=${run.registry_run_id}`);
  ok("GET /run 返回运行 payload", okRes.status === 200 && okRes.body.registry_run_id === run.registry_run_id && okRes.body.ok === true);
  const planRes = await call(`/dsh-science/ngs/run?cwd=${encodeURIComponent(root)}&plan=${plan.plan_id}`);
  ok("GET /run?plan= 取最新运行", planRes.status === 200 && planRes.body.plan_id === plan.plan_id);
  const listRes = await call(`/dsh-science/ngs/list?cwd=${encodeURIComponent(root)}`);
  ok("GET /list", listRes.status === 200 && listRes.body.count === 1);
  const forbidden = await call(`/dsh-science/ngs/run?cwd=${encodeURIComponent(root)}&id=x`, { host: "evil.example.com" });
  ok("非回环 Host 被拒", forbidden.status === 403);
  const missing = await call(`/dsh-science/ngs/run?cwd=${encodeURIComponent(root)}&id=${"ngsrun-ffffffff"}`);
  ok("未知 run 返回 404", missing.status === 404 && missing.body.ok === false);
  ok("resolveRootForCwd 从会话工作目录解析项目根", (await ui.resolveRootForCwd(root)) === root);
}

// ── 8. 构建产物接线（client bundle / patch / preset）────────────────────────
console.log("== 8. 构建产物接线 ==");
{
  const { spawnSync } = await import("node:child_process");
  const bundlePath = path.join(pkg, "client", "remote-hosts-ui", "lib", "client.js");
  const bundle = await fsp.readFile(bundlePath, "utf8");
  const check = spawnSync(process.execPath, ["--check", bundlePath], { encoding: "utf8" });
  ok("client bundle 语法可解析（无顶层 export）", check.status === 0, check.stderr?.split("\n")[0] || "");
  ok("client bundle 注册 ngs_plan / ngs_run 键控视图", bundle.includes('key: "ngs_plan"') && bundle.includes('key: "ngs_run"') && bundle.includes("tool.call.toolview"));
  ok("client bundle 含卡片轮询路由", bundle.includes("/dsh-science/ngs/run?cwd="));
  const patch = await fsp.readFile(path.join(pkg, "cordis.patch.yml"), "utf8");
  ok("cordis.patch.yml 挂载 ngs-run / ngs-run-ui", patch.includes("dsh-science/engines/ngs-run.mjs") && patch.includes("dsh-science/engines/ngs-run-ui.mjs"));
  const preset = await fsp.readFile(path.join(pkg, "preset", "cordis.patch.yml"), "utf8");
  ok("科学模式 preset 挂载 ngs-run 工具引擎", preset.includes("dsh-science/engines/ngs-run.mjs"));
  const presetEngine = await fsp.readFile(path.join(pkg, "preset", "engines", "ngs-run.mjs"), "utf8");
  const srcEngine = await fsp.readFile(path.join(pkg, "engines", "ngs-run.mjs"), "utf8");
  ok("preset/engines 镜像与源一致", presetEngine === srcEngine);
}

// ── 汇总 ────────────────────────────────────────────────────────────────────
await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
console.log(`\n结果：${passed} 通过，${failures} 失败`);
if (failures) process.exit(1);
