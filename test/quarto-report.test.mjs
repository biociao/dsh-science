// science-quarto-report 单元测试 —— Quarto 项目报告引擎
//   1. 插件契约 / 工具清单 / object-rooted schema / 结构化输出
//   2. report_plan：只读预演（不写文件）、数据源计数、条件页面
//   3. report_build(render=false)：生成 _quarto.yml / styles.css / 多页 qmd / report.json
//   4. 内容正确性：HTML 转义、命令不被改写、图片画廊资产、废弃工件排除
//   5. 幂等与持久化：narrative.md 不被覆盖、summary 持久化、buildId 变化
//   6. 过期检测：源数据变更后 report_status.stale
//   7. 校验与边界：未初始化 / 越界 outDir / 图片大小上限
//   8. 真实 Quarto 渲染（本机有 quarto 时）：多页 HTML + 链接完整 + 命令原文
//   9. 并发构建：文件锁下两次 report_build 不产生半截 report.json
// 全部 headless。用法：node test/quarto-report.test.mjs

import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { promises as fsp, existsSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, "..");
const rm = await import(path.join(pkg, "engines", "quarto-report.mjs"));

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

const work = await fsp.mkdtemp(path.join(os.tmpdir(), "dsh-quarto-report-"));
const root = path.join(work, "amr");
const exec = { agent: { session: { id: "report-test", header: { cwd: root } } } };

const write = async (rel, data) => {
  const abs = path.join(root, rel);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, data, "utf8");
};
const writeJson = async (rel, obj) => write(rel, JSON.stringify(obj, null, 2) + "\n");

// ── 测试夹具：一个迷你但真实的科研项目 ──────────────────────────────────────

const now = "2026-11-20T08:00:00.000Z";
await writeJson("research-manifest.json", {
  schema: 2,
  project: {
    id: "amr",
    title: "AMR <耐药基因> 监测 & 复核",
    domain: "genomics",
    status: "active",
    created: "2026-10-01T02:00:00.000Z",
  },
  question: { text: "blaKPC 阳性率是否上升？", updatedAt: "2026-11-18T02:00:00.000Z" },
  hypotheses: [
    { id: "H1", text: "2025 年 blaKPC 阳性率更高", status: "supported", created: now, updatedAt: now, experiments: ["E01"], reviews: ["R02"] },
    { id: "H2", text: "blaKPC/blaNDM 共存 >5%", status: "testing", created: now, updatedAt: now, experiments: ["E02"], reviews: ["R01"] },
  ],
  loop: {
    phase: "analysis",
    iteration: 2,
    history: [
      { at: "2026-10-01T03:00:00.000Z", iteration: 0, phase: "literature", action: "init", detail: "建立项目" },
      { at: "2026-10-20T02:00:00.000Z", iteration: 1, phase: "analysis", action: "findings", detail: "E01：阳性率上升；下一轮问题：是否共存？" },
    ],
  },
  experiments: [
    { id: "E01", title: "年度筛查", hypothesis: "H1", status: "concluded", created: now, updatedAt: now, concludedAt: now, reviews: ["R02"] },
    { id: "E02", title: "共存分析", hypothesis: "H2", status: "running", created: now, updatedAt: now, reviews: ["R01"] },
  ],
  artifacts: [],
  reviews: [
    { id: "R01", target: "E02 统计方法", verdict: "needs-work", created: now },
    { id: "R02", target: "H1 比较", verdict: "supported", created: now },
  ],
  updatedAt: now,
});

await write("experiments/E01/design.md", "# 实验 E01\n\n- 目的：比较 2023 与 2025 阳性率\n\n## 设计\n1. 纳入全部分离株\n");
await write("experiments/E01/log.md", "# 日志\n\n## 2026-10-20\n\n2025 年 38.2%，2023 年 21.4%。\n");
await write("experiments/E01/results/summary.tsv", "year\trate\n2023\t0.214\n2025\t0.382\n");
await write("experiments/E02/design.md", "# 实验 E02\n\n- 目的：共存率估计\n");
await write("experiments/E02/log.md", "# 日志\n\n待补充样本。\n");

await writeJson("artifacts/amr-gene-table/artifact.json", {
  name: "amr-gene-table",
  created: now,
  updatedAt: now,
  versions: [
    {
      version: 1,
      created: now,
      author: "sess-test",
      provenance: {
        command: "amrfinder -n data/2025.fna --plus -o results/amr.tsv",
        inputs: ["data/2025.fna"],
        inputHashes: [{ path: "data/2025.fna", sha256: "a".repeat(64) }],
        envFile: { path: "envs/amr.yaml", sha256: "b".repeat(64) },
        notes: "AMRFinderPlus 3.12.8",
        environment: "test / node",
      },
      files: [
        { path: "amr.tsv", sha256: "c".repeat(64), size: 2048 },
        { path: "plot.svg", sha256: "d".repeat(64), size: 512 },
      ],
    },
  ],
});
await write("artifacts/amr-gene-table/v1/amr.tsv", "gene\tcount\nblaKPC\t79\n");
await write(
  "artifacts/amr-gene-table/v1/plot.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#eef"/><text x="10" y="40" font-size="16">prevalence</text></svg>`
);
await write("artifacts/amr-gene-table/provenance.md", "## v1\n\n命令：`amrfinder --plus`\n");
await writeJson("artifacts/artifacts.json", {
  artifacts: [
    { name: "amr-gene-table", latestVersion: 1, created: now, updatedAt: now, description: "耐药基因注释汇总", tags: ["amr"] },
  ],
});

// 已废弃工件：不应进入画廊
await writeJson("artifacts/old-table/artifact.json", {
  name: "old-table",
  created: now,
  updatedAt: now,
  deprecated: { at: now, reason: "被 amr-gene-table 替代" },
  versions: [
    {
      version: 1,
      created: now,
      author: "sess-test",
      provenance: { command: "old", inputs: [], inputHashes: [], envFile: null, notes: "", environment: "test" },
      files: [
        { path: "old.tsv", sha256: "e".repeat(64), size: 10 },
        { path: "old.svg", sha256: "f".repeat(64), size: 256 },
      ],
    },
  ],
});
await write("artifacts/old-table/v1/old.tsv", "x\n");
await write("artifacts/old-table/v1/old.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>`);
await writeJson("artifacts/artifacts.json", {
  artifacts: [
    { name: "amr-gene-table", latestVersion: 1, created: now, updatedAt: now, description: "耐药基因注释汇总", tags: ["amr"] },
    { name: "old-table", latestVersion: 1, created: now, updatedAt: now, description: "旧表", tags: [], deprecated: { at: now, reason: "被替代" } },
  ],
});

await write("reviews/R01/report.md", "# 评审 R01\n\n- 结论：needs-work\n\n## 摘要\n置信区间过宽。\n\n## 问题清单\n1. 样本量不足\n");
await write("reviews/R02/report.md", "# 评审 R02\n\n- 结论：supported\n\n## 摘要\n差异显著。\n");
await writeJson(".dsh/roadmap.json", {
  schema: 1,
  title: "AMR 路线图",
  description: "从质控到论文",
  rev: 2,
  viewport: { x: 0, y: 0, k: 1 },
  nodes: [
    { id: "n1", title: "质控", kind: "step", status: "done", track: "数据", progress: { done: 10, total: 10 } },
    { id: "n2", title: "共存估计", kind: "step", status: "running", track: "分析", tool: "R", progress: { done: 48, total: 120 } },
  ],
  edges: [{ id: "e1", type: "serial", from: "n1", to: "n2", label: "质控通过" }],
});
await writeJson(".dsh/ngs/runs.json", {
  schema: 1,
  runs: [
    {
      run_id: "ngsrun-abc123",
      plan_id: "ngsplan-1",
      display_name: "AMR 比对",
      binding: "snakemake",
      engine: "snakemake",
      status: "failed",
      target: { target_id: "local" },
      started_at: now,
      completed_at: now,
      returncode: 1,
      command: ["snakemake", "--cores", "4"],
      cwd: root,
      failure_summary: "missing input: data/2025.fna",
      warnings: ["disk 90%"],
    },
  ],
});
await write("envs/amr.yaml", "name: amr\ndependencies:\n  - amrfinderplus=3.12.8\n");
await write("manuscript/draft.md", "# 草稿\n");
await write("data/2025.fna", ">c1\nACGT\n");

// 注册工具（与 dsh 的 ctx.tools.register 形状一致）
const tools = {};
await rm.apply({ tools: { register: (d) => (tools[d.name] = d) } }, { outDir: "reports" });

// ── 1. 插件契约 ─────────────────────────────────────────────────────
console.log("== 1. 插件契约与工具注册 ==");
ok("契约 name/inject/apply", rm.name === "science-quarto-report" && rm.inject?.includes("tools") && typeof rm.apply === "function");
const EXPECT = ["report_plan", "report_build", "report_status"];
const missing = EXPECT.filter((n) => !tools[n]);
ok("注册 3 个工具", missing.length === 0, missing.length ? `缺：${missing}` : "");
{
  const bad = Object.entries(tools)
    .filter(([, t]) => !(t.parameters?.type === "object" && t.parameters?.properties && typeof t.parameters.properties === "object"))
    .map(([n]) => n);
  ok("工具 parameters 均为 object-rooted schema", bad.length === 0, bad.length ? "bad=" + bad.join(",") : "");
}
ok("工具全部结构化 JSON 输出", EXPECT.every((n) => tools[n]?.output?.schema?.type === "object"));
ok("阶段常量导出完整", Array.isArray(rm.PHASES) && rm.PHASES.length === 6 && rm.PHASE_LABEL.analysis === "数据分析");

// ── 2. report_plan ─────────────────────────────────────────────────
console.log("\n== 2. report_plan：只读预演 ==");
{
  const plan = await tools.report_plan.execute({ root }, exec);
  const files = plan.pages.map((p) => p.file);
  ok("返回 9 页（含路线图/运行）", files.length === 9, files.join(", "));
  ok(
    "必备页面齐全",
    ["index.qmd", "question.qmd", "hypotheses.qmd", "experiments.qmd", "artifacts.qmd", "reviews.qmd", "reproducibility.qmd", "roadmap.qmd", "runs.qmd"].every(
      (f) => files.includes(f)
    )
  );
  ok("数据源计数正确", plan.sources.hypotheses === 2 && plan.sources.experiments === 2 && plan.sources.artifacts === 2 && plan.sources.reviews === 2);
  ok("待处理评审去重（R01 只计一次）", plan.sources.pendingReviews === 1, `got ${plan.sources.pendingReviews}`);
  ok("只读：未创建报告目录", !existsSync(path.join(root, "reports")));
  ok("图片资产计划排除废弃工件", plan.assets.planned === 1, `planned=${plan.assets.planned}`);
  ok("计划不臆造摘要（auto）", plan.sources.summarySource === "auto");
}

// ── 3. report_build(render=false) ──────────────────────────────────
console.log("\n== 3. report_build(render=false)：qmd 项目 ==");
let build1;
{
  build1 = await tools.report_build.execute({ root, render: false, summary: "手写摘要：阳性率上升。" }, exec);
  ok("构建成功（仅 qmd）", build1.ok === true && build1.rendered === false);
  const qmdDir = path.join(root, "reports");
  ok("生成 _quarto.yml / styles.css", existsSync(path.join(qmdDir, "_quarto.yml")) && existsSync(path.join(qmdDir, "styles.css")));
  ok("生成 9 个 qmd 页面", build1.pages.length === 9 && build1.pages.every((p) => existsSync(path.join(qmdDir, p.file))));
  ok("report.json 落盘", existsSync(path.join(qmdDir, "report.json")));
  ok("站点未渲染", existsSync(path.join(qmdDir, "_site", "index.html")) === false);
  ok("图片资产已复制（仅活跃工件）", existsSync(path.join(qmdDir, "assets", "artifacts", "amr-gene-table", "v1", "plot.svg")));
  ok("废弃工件图片未复制", !existsSync(path.join(qmdDir, "assets", "artifacts", "old-table")));
  const index = await fsp.readFile(path.join(qmdDir, "index.qmd"), "utf8");
  ok("标题 HTML 转义", index.includes("AMR &lt;耐药基因&gt; 监测 &amp; 复核") && !index.includes("<耐药基因>"));
  ok("手写摘要进入首页", index.includes("手写摘要：阳性率上升。"));
  const artifactQmd = await fsp.readFile(path.join(qmdDir, "artifacts.qmd"), "utf8");
  ok("命令中的 -- 未被改写为字符实体输出以外的形式", artifactQmd.includes("&#45;&#45;plus"));
  ok(
    "图片画廊引用站点资产并统一编号",
    artifactQmd.includes('src="assets/artifacts/amr-gene-table/v1/plot.svg"') && artifactQmd.includes("图 1 · plot.svg")
  );
  ok("废弃工件有废弃提示", artifactQmd.includes("已废弃") && artifactQmd.includes("被 amr-gene-table 替代"));
  const meta = JSON.parse(await fsp.readFile(path.join(qmdDir, "report.json"), "utf8"));
  ok("report.json 记录页面/资产/源指纹", meta.pages.length === 9 && meta.assets.copied === 1 && Array.isArray(meta.sources));
  ok("report.json 记录手写摘要", meta.sections.summary.includes("阳性率上升") && meta.narrative === "sections");
}

// ── 4. 幂等、narrative 持久化 ──────────────────────────────────────
console.log("\n== 4. 幂等与持久化 ==");
{
  await write("reports/narrative.md", "NARRATIVE：这是人工摘要。\n");
  const build2 = await tools.report_build.execute({ root, render: false }, exec);
  ok("重新构建成功", build2.ok === true);
  const narrative = await fsp.readFile(path.join(root, "reports/narrative.md"), "utf8");
  ok("narrative.md 不被覆盖", narrative.includes("NARRATIVE：这是人工摘要。"));
  const index2 = await fsp.readFile(path.join(root, "reports", "index.qmd"), "utf8");
  ok("无 summary 参数时沿用上次手写摘要", index2.includes("手写摘要：阳性率上升。"));
  ok("buildId 每次不同", build2.buildId !== build1.buildId);
}

// ── 5. report_status 与过期检测 ────────────────────────────────────
console.log("\n== 5. report_status 与过期检测 ==");
{
  const st = await tools.report_status.execute({ root }, exec);
  ok("已构建状态", st.built === true && st.pages.length === 9 && st.site.exists === false);
  ok("构建后不 stale", st.stale === false, st.changedSources.join(","));
  await fsp.utimes(path.join(root, "research-manifest.json"), new Date(), new Date(Date.now() + 5000));
  const st2 = await tools.report_status.execute({ root }, exec);
  ok("研究清单变更后 stale", st2.stale === true && st2.changedSources.includes("research-manifest.json"), st2.changedSources.join(","));
  const emptyRoot = path.join(work, "empty");
  await fsp.mkdir(emptyRoot, { recursive: true });
  const st3 = await tools.report_status.execute({ root: emptyRoot }, exec);
  ok("未构建时温和返回", st3.built === false && /report_build/.test(st3.hint));
}

// ── 6. 校验与边界 ─────────────────────────────────────────────────
console.log("\n== 6. 校验与边界 ==");
{
  const emptyRoot = path.join(work, "empty");
  await expectThrow(() => tools.report_build.execute({ root: emptyRoot, render: false }, exec), "ERR_NOT_INIT", "未初始化项目拒绝构建");
  await expectThrow(() => tools.report_plan.execute({ root, outDir: "../outside" }, exec), "ERR_PATH", "越界 outDir 被拒");
  await expectThrow(() => tools.report_build.execute({ root, outDir: root, render: false }, exec), "ERR_PATH", "outDir 指向项目根被拒");
}

// 空项目 / 条件页面 / 自定义 outDir
console.log("\n== 6.5 空项目、条件页面与自定义 outDir ==");
{
  const bare = path.join(work, "bare");
  await fsp.mkdir(bare, { recursive: true });
  await fsp.writeFile(
    path.join(bare, "research-manifest.json"),
    JSON.stringify(
      {
        schema: 2,
        project: { title: "空项目", domain: "genomics", status: "active", created: now },
        question: { text: "", updatedAt: "" },
        hypotheses: [],
        experiments: [],
        reviews: [],
        artifacts: [],
        loop: { phase: "literature", iteration: 0, history: [] },
      },
      null,
      2
    )
  );
  const barePlan = await tools.report_plan.execute({ root: bare }, exec);
  ok("空项目只生成 7 个基础页", barePlan.pages.length === 7, barePlan.pages.map((p) => p.file).join(", "));
  const bareBuild = await tools.report_build.execute({ root: bare, render: false }, exec);
  ok("空项目构建成功 + 自动摘要", bareBuild.ok === true && (await fsp.readFile(path.join(bare, "reports", "index.qmd"), "utf8")).includes("自动生成"));
  ok("空项目给出空状态提示", (await fsp.readFile(path.join(bare, "reports", "hypotheses.qmd"), "utf8")).includes("尚未登记假设"));

  const partial = await tools.report_plan.execute({ root, includeRoadmap: false, includeNgs: false }, exec);
  ok("关闭条件页面后 7 页", partial.pages.length === 7);
  const custom = await tools.report_build.execute({ root, outDir: "docs/report", render: false }, exec);
  ok("自定义 outDir 生效", custom.outDir === "docs/report" && existsSync(path.join(root, "docs", "report", "index.qmd")));
  const customStatus = await tools.report_status.execute({ root, outDir: "docs/report" }, exec);
  ok("自定义 outDir 的 status 正常", customStatus.built === true && customStatus.outDir === "docs/report");
}

// 图片大小上限：超限图片跳过并给 warning
console.log("\n== 7. 图片大小上限 ==");
{
  await fsp.truncate(path.join(root, "artifacts", "amr-gene-table", "v1", "plot.svg"), 1024).catch(() => {});
  const big = await tools.report_build.execute({ root, render: false, maxFigureBytes: 64 }, exec);
  ok("超限图片未复制（本次计划 0 张）", big.assets.copied === 0);
  ok("给出资产跳过警告", big.warnings.some((w) => /图片未纳入站点/.test(w)), big.warnings.join(" | "));
  await tools.report_build.execute({ root, render: false, maxFigureBytes: 8 * 1024 * 1024 }, exec);
}

// ── 8. 真实 Quarto 渲染 ───────────────────────────────────────────
console.log("\n== 8. 真实 Quarto 多页 HTML 渲染 ==");
const quarto = await rm.findQuarto(root, rm.normalizeConfig({}), {});
if (!quarto.found) {
  console.log("  ↷ 跳过：未找到 quarto（设置 QUARTO_BIN 或安装 Quarto 后本组测试会真跑）");
} else {
  console.log(`  （使用 ${quarto.path} · ${quarto.version}）`);
  const rendered = await tools.report_build.execute({ root, timeoutMs: 240000 }, exec);
  ok("render 成功", rendered.ok === true && rendered.rendered === true, rendered.renderError?.stderrTail?.slice(0, 200) ?? "");
  const site = path.join(root, "reports", "_site");
  const htmls = (await fsp.readdir(site)).filter((f) => f.endsWith(".html"));
  ok("产出 9 个 HTML 页面", htmls.length === 9, htmls.join(", "));
  ok("index.html 存在且非空", existsSync(path.join(site, "index.html")) && (await fsp.stat(path.join(site, "index.html"))).size > 1000);
  ok("图片资产随站点发布", existsSync(path.join(site, "assets", "artifacts", "amr-gene-table", "v1", "plot.svg")));
  const indexHtml = await fsp.readFile(path.join(site, "index.html"), "utf8");
  ok("HTML 中命令原文保持 --", (await fsp.readFile(path.join(site, "artifacts.html"), "utf8")).includes("--plus"));
  ok("导航包含全部页面", ["概览", "研究问题", "假设", "实验", "工件", "评审", "方法", "路线图", "运行"].every((t) => indexHtml.includes(t)));

  // 站内本地链接完整性（跳过外部/锚点）
  const broken = [];
  for (const f of htmls) {
    const html = await fsp.readFile(path.join(site, f), "utf8");
    for (const m of html.matchAll(/(?:href|src)="([^"#]+)"/g)) {
      const u = m[1];
      if (/^(https?:|mailto:|javascript:|data:|#)/.test(u)) continue;
      const target = path.normalize(path.join(site, decodeURIComponent(u)));
      if (!existsSync(target)) broken.push(`${f} → ${u}`);
    }
  }
  ok("站内链接无死链", broken.length === 0, broken.slice(0, 5).join(" | "));
}

// ── 9. 并发构建 ───────────────────────────────────────────────────
console.log("\n== 9. 并发构建 ==");
{
  const [a, b] = await Promise.all([
    tools.report_build.execute({ root, render: false }, exec),
    tools.report_build.execute({ root, render: false }, exec),
  ]);
  ok("两次并发构建均成功", a.ok === true && b.ok === true);
  const meta = JSON.parse(await fsp.readFile(path.join(root, "reports", "report.json"), "utf8"));
  ok("report.json 完好（可解析且为其中一次构建）", (meta.pages ?? []).length === 9 && (meta.buildId === a.buildId || meta.buildId === b.buildId));
}

// ── 10. 条件页面消失后的清理 ─────────────────────────────────────
console.log("\n== 10. 条件页面与旧资产清理 ==");
{
  await fsp.rename(path.join(root, ".dsh", "ngs", "runs.json"), path.join(root, ".dsh", "ngs", "runs.json.bak"));
  const noRuns = await tools.report_build.execute({ root, render: false }, exec);
  ok("运行记录清空后 runs.qmd 被删除", !existsSync(path.join(root, "reports", "runs.qmd")) && noRuns.pages.length === 8);
  const meta = JSON.parse(await fsp.readFile(path.join(root, "reports", "report.json"), "utf8"));
  ok("report.json 页面清单同步收缩", meta.pages.length === 8);
  await fsp.rename(path.join(root, ".dsh", "ngs", "runs.json.bak"), path.join(root, ".dsh", "ngs", "runs.json"));
  const back = await tools.report_build.execute({ root, render: false }, exec);
  ok("运行记录恢复后 runs.qmd 重新生成", existsSync(path.join(root, "reports", "runs.qmd")) && back.pages.length === 9);
}

await fsp.rm(work, { recursive: true, force: true });

console.log(`\n${failures === 0 ? "✔ 全部通过" : "✗ 有失败"}：${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
