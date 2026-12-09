#!/usr/bin/env node
// 在 examples/amr-report 上跑一遍项目报告引擎（report_plan → report_build），
// 产出 reports/*.qmd 与（本机有 Quarto 时的）reports/_site/*.html。
//
// 用法：node scripts/build-example-report.mjs
//       QUARTO_BIN=/path/to/quarto/bin/quarto node scripts/build-example-report.mjs
//
// 这是一个演示/冒烟脚本，不写入仓库其它位置；报告生成物在 examples/amr-report/reports/。

import path from "node:path";
import { fileURLToPath } from "node:url";
import { promises as fsp } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "examples", "amr-report");
const engine = await import(path.join(here, "..", "engines", "quarto-report.mjs"));

const tools = {};
await engine.apply({ tools: { register: (d) => (tools[d.name] = d) } }, { outDir: "reports" });
const exec = { agent: { session: { id: "example-report", header: { cwd: root } } } };

const plan = await tools.report_plan.execute({ root }, exec);
console.log("页面：");
for (const p of plan.pages) console.log(`  - ${p.file}  ${p.title}`);
console.log(`数据源：假设 ${plan.sources.hypotheses} · 实验 ${plan.sources.experiments} · 工件 ${plan.sources.artifacts} · 评审 ${plan.sources.reviews} · 待处理 ${plan.sources.pendingReviews}`);
console.log(`Quarto：${plan.quarto.found ? `${plan.quarto.version} (${plan.quarto.path})` : "未找到（仅生成 qmd）"}`);

const summary = [
  "本项目追踪某三甲医院 CRE 分离株的碳青霉烯耐药基因流行率。",
  "",
  "初步结果显示 blaKPC 阳性率从 2023 年的 21.4%（44/205）上升到 2025 年的 38.2%（79/207）；",
  "blaKPC/blaNDM 共存比例（6.25%，3/48）样本量仍不足，评审 R01 已指出置信区间过宽，需要扩大样本后再下结论。",
  "",
  "> 本段为演示用摘要，数值来自 `artifact amr-gene-table v1` 与 `experiments/E01/log.md`。",
].join("\n");

const build = await tools.report_build.execute(
  {
    root,
    summary,
    conclusion: "blaKPC 上升趋势目前证据较强；共存假设（H2）仍处于验证中，暂不作为结论。",
  },
  exec
);

console.log(`\n${build.ok ? "✔" : "⚠"} 构建${build.rendered ? "并渲染" : "（未渲染）"}完成：${build.outDir}/`);
console.log(`  qmd：${build.qmdDir} ｜ 页面 ${build.pages.length} ｜ 资产 ${build.assets.copied}`);
console.log(`  站点：${build.indexUrl ?? "（未渲染；安装 Quarto 后重跑）"}`);
if (build.renderError) console.error(`  渲染错误：${build.renderError.stderrTail.slice(0, 500)}`);
for (const w of build.warnings) console.log(`  ⚠ ${w}`);

const meta = JSON.parse(await fsp.readFile(path.join(root, "reports", "report.json"), "utf8"));
console.log(`  构建 ID：${meta.buildId} ｜ Quarto：${meta.quarto.version ?? "—"}（${meta.quarto.mode ?? "n/a"}）`);
process.exit(build.ok ? 0 : 1);
