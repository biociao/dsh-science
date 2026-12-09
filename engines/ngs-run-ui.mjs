// science-ngs-run-ui —— NGS 运行卡片的宿主侧 REST 路由。
//
// 浏览器卡片（client/remote-hosts-ui/src/ngs-card.js）在运行中每 2.5s 调一次本路由；
// 路由复用 engines/ngs-run.mjs 的 observeRunAt：同一份运行注册表、同一套状态推进与
// Snakemake 日志解析，因此「卡片看到的」与「模型调 ngs_observe 看到的」完全一致。
//
// 路由：
//   GET /dsh-science/ngs/run?cwd=<会话工作目录>&id=<run_id>
//   GET /dsh-science/ngs/run?cwd=<会话工作目录>&plan=<plan_id>   （取该计划最新一次运行）
//   GET /dsh-science/ngs/list?cwd=<会话工作目录>
//
// 只读；写操作仍只能走 ngs_run / ngs_cancel 工具 + 原生审批。

import * as core from "./core.mjs";
import { isTrustedLocalRequest } from "./http-guard.mjs";
import { listRunsAt, observeRunAt } from "./ngs-run.mjs";

export const name = "science-ngs-run-ui";
export const inject = ["webServer"];

const PREFIX = "/dsh-science/ngs";
const DEFAULT_MARKERS = ["research-manifest.json", ".dsh", ".git"];

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(payload);
}

function fail(err) {
  return {
    ok: false,
    code: err?.code ?? "ERR_UNKNOWN",
    error: String(err?.message ?? err),
  };
}

/** 从会话工作目录解析项目根（route 没有 agent 上下文，构造等价的 exec 形状）。 */
export async function resolveRootForCwd(cwd, markers = DEFAULT_MARKERS) {
  const dir = String(cwd || "").trim();
  if (!dir) throw core.sciErr("ERR_VALIDATION", "缺少 cwd 参数（会话工作目录）");
  return core.resolveRoot({}, { agent: { session: { header: { cwd: dir } } } }, markers);
}

function readQuery(req) {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    return url.searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function actionOf(req) {
  const raw = String(req.url || "").split("?")[0].split("#")[0];
  return raw.replace(new RegExp(`^${PREFIX}/?`), "").split("/")[0] || "";
}

function apply(ctx, config = {}) {
  const webServer = ctx.get("webServer");
  if (!webServer) return;
  const markers = Array.isArray(config.markers) && config.markers.length ? config.markers : DEFAULT_MARKERS;
  const cfg = {
    markers,
    hostsDir: config.hostsDir,
    maxTailBytes: config.maxTailBytes,
    lock: config.lock,
  };

  const disposer = webServer.register({
    kind: "prefix",
    path: PREFIX,
    async handler(req, res) {
      if (req.method !== "GET") return send(res, 405, { ok: false, error: "仅支持 GET" });
      if (!isTrustedLocalRequest(req)) {
        return send(res, 403, { ok: false, error: "请求来源校验失败（Origin 与 Host 不一致，或 Host 不是本机回环地址）" });
      }
      const action = actionOf(req);
      const query = readQuery(req);
      try {
        const root = await resolveRootForCwd(query.get("cwd"), markers);
        if (action === "list") return send(res, 200, await listRunsAt(root));
        if (action === "run") {
          const runId = query.get("id");
          const planId = query.get("plan");
          if (!runId && !planId) return send(res, 400, { ok: false, error: "需要 id（run_id）或 plan（plan_id）参数" });
          return send(res, 200, await observeRunAt(root, { run_id: runId, plan_id: planId }, cfg));
        }
        return send(res, 404, { ok: false, error: `未知方法 ${action}` });
      } catch (err) {
        const status = err?.code === "ERR_NOT_FOUND" ? 404 : err?.code === "ERR_VALIDATION" ? 400 : 500;
        return send(res, status, fail(err));
      }
    },
  });
  ctx.on("dispose", disposer);
}

export { apply };
