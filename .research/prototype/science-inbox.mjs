// science-inbox 可行性 spike（未合入；M0 的纯函数原型）
// 目标：证明 P0-1「研究收件箱」可以用零依赖 Node 从既有状态文件推导出来，
// 不需要新概念、不需要模型调用、不需要后台服务。
//
// 输入（全部只读，均已在 dsh-science 中存在）：
//   <root>/research-manifest.json          hypotheses[].status / reviews[].verdict / loop.updatedAt
//   <root>/.dsh/remotes/jobs.json          { schema, jobs: [{ id, state, title, host, localOutDir }] }
//   <root>/.dsh/ngs/runs.json              { schema, runs: [{ run_id, status, plan_id, target }] }
//   <root>/.reviewer/gate                  评审门禁标记（存在即启用）
//
// 输出：{ generatedAt, root, counts, items[] }，items 按「必须人 → 可推进 → 仅记录」排序。
// 用法：node science-inbox.mjs <项目根>
import { promises as fsp } from "node:fs";
import path from "node:path";

const DAY = 86_400_000;
const REVIEW_PENDING = ["needs-work", "refuted"]; // 与 engines/research-loop.mjs 保持一致
const TERMINAL_JOB = ["failed", "killed", "unknown"];
const TERMINAL_RUN = ["failed", "cancelled"];

async function readJson(p, fallback) {
  try {
    return JSON.parse(await fsp.readFile(p, "utf8"));
  } catch {
    return fallback;
  }
}
const exists = async (p) => {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
};

/** 稳定 id：同一信号重复扫描得到同一 id（幂等去重的基础）。 */
function itemId(kind, ref) {
  return `${kind}:${ref}`;
}

/**
 * 收集收件箱。纯读：不写任何文件，不调模型。
 * @param {string} root 项目根
 * @param {{now?: number, staleHypothesisDays?: number, stalledProjectDays?: number}} [opts]
 */
export async function collectInbox(root, opts = {}) {
  const now = opts.now ?? Date.now();
  const staleHypothesisDays = opts.staleHypothesisDays ?? 14;
  const stalledProjectDays = opts.stalledProjectDays ?? 30;
  const items = [];
  const add = (item) => items.push(item);

  // ── 1. 待处理评审（manifest.reviews，与 dashboard 的 pendingReviews 同源）──
  const manifest = await readJson(path.join(root, "research-manifest.json"), null);
  if (manifest) {
    for (const r of manifest.reviews ?? []) {
      if (!REVIEW_PENDING.includes(r.verdict)) continue;
      add({
        id: itemId("review-pending", r.id),
        kind: "review-pending",
        priority: "person",
        title: `评审 ${r.id} 待处置：${r.verdict}`,
        detail: `对象 ${r.target}；读 reviews/${r.id}/report.md，补分析或改措辞后复审`,
        refs: { review: r.id, report: `reviews/${r.id}/report.md`, verdict: r.verdict },
        action: "处置评审",
      });
    }

    // ── 2. 假设停在 testing 太久（没有实验推进/没有结论）──
    for (const h of manifest.hypotheses ?? []) {
      if (h.status !== "testing") continue;
      const at = Date.parse(h.updatedAt ?? "");
      if (!Number.isFinite(at) || now - at < staleHypothesisDays * DAY) continue;
      add({
        id: itemId("hypothesis-stale", h.id),
        kind: "hypothesis-stale",
        priority: "later",
        title: `假设 ${h.id} 停在 testing ${Math.floor((now - at) / DAY)} 天`,
        detail: h.text ?? "",
        refs: { hypothesis: h.id },
        action: "登记发现或结论",
      });
    }

    // ── 3. 评审门禁开启（有未处置评审时禁止下结论）──
    if (await exists(path.join(root, ".reviewer", "gate"))) {
      add({
        id: itemId("review-gate", "open"),
        kind: "review-gate",
        priority: "later",
        title: "评审门禁已启用",
        detail: "最新评审为待处理状态的假设不能下结论；处置后复审会自动覆盖",
        refs: { gate: ".reviewer/gate" },
        action: "确认门禁",
      });
    }

    // ── 4. 项目停滞（loop 最后更新太久）──
    const loopAt = Date.parse(manifest.loop?.updatedAt ?? manifest.updatedAt ?? "");
    if (Number.isFinite(loopAt) && now - loopAt >= stalledProjectDays * DAY) {
      add({
        id: itemId("project-stalled", "loop"),
        kind: "project-stalled",
        priority: "record",
        title: `项目 ${Math.floor((now - loopAt) / DAY)} 天无更新`,
        detail: `阶段 ${manifest.loop?.phase ?? "?"}，迭代 ${manifest.loop?.iteration ?? 0}`,
        refs: { phase: manifest.loop?.phase ?? null },
        action: "决定继续/归档",
      });
    }
  }

  // ── 5. 远程作业：失败/未知 = 必须人；成功未拉取 = 可推进 ──
  const jobs = (await readJson(path.join(root, ".dsh", "remotes", "jobs.json"), { jobs: [] })).jobs ?? [];
  for (const j of jobs) {
    if (TERMINAL_JOB.includes(j.state)) {
      add({
        id: itemId("job-failed", j.id),
        kind: "job-failed",
        priority: "person",
        title: `远程作业 ${j.id} ${j.state}：${j.title ?? ""}`,
        detail: `${j.host ?? "?"}；看 remote_logs，修脚本后重提交`,
        refs: { job: j.id, host: j.host ?? null, state: j.state },
        action: "查日志/重提交",
      });
    } else if (j.state === "succeeded" && !j.localOutDir) {
      add({
        id: itemId("job-unpulled", j.id),
        kind: "job-unpulled",
        priority: "later",
        title: `远程作业 ${j.id} 成功但未拉取输出`,
        detail: `${j.host ?? "?"}；remote_pull 后 artifact_save 归档`,
        refs: { job: j.id },
        action: "拉取并归档",
      });
    }
  }

  // ── 6. NGS 运行：失败/取消 = 必须人 ──
  const runs = (await readJson(path.join(root, ".dsh", "ngs", "runs.json"), { runs: [] })).runs ?? [];
  for (const r of runs) {
    if (!TERMINAL_RUN.includes(r.status)) continue;
    add({
      id: itemId("ngs-run-failed", r.run_id ?? r.runId),
      kind: "ngs-run-failed",
      priority: "person",
      title: `NGS 运行 ${r.run_id ?? r.runId} ${r.status}`,
      detail: `计划 ${r.plan_id ?? "?"}；看 controller.log 与 exit，修正后重跑`,
      refs: { run: r.run_id ?? r.runId, plan: r.plan_id ?? null, status: r.status },
      action: "查日志/重跑",
    });
  }

  // ── 排序：person → later → record；同优先级按 kind+id 稳定排序 ──
  const rank = { person: 0, later: 1, record: 2 };
  items.sort((a, b) => rank[a.priority] - rank[b.priority] || a.id.localeCompare(b.id));

  const counts = { total: items.length, person: 0, later: 0, record: 0 };
  for (const it of items) counts[it.priority] += 1;
  return { generatedAt: new Date(now).toISOString(), root, counts, items };
}

// ── CLI：node science-inbox.mjs <root> ─────────────────────────────────────
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const root = path.resolve(process.argv[2] ?? process.cwd());
  const inbox = await collectInbox(root);
  console.log(JSON.stringify(inbox, null, 2));
}
