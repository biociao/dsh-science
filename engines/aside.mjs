// science-aside —— 「题外话」（Aside）宿主侧（零第三方依赖，只用 node 内置模块）
//
// 设计要点（见 docs/aside.md）：
//   - 题外话不是 DSH session：不写主会话 session log、不发 session 事件、不碰模型上下文；
//   - 每个会话一条 sidecar：$DSH_HOME/dsh-science/aside/<sessionId>.json（schema 1）；
//   - 每轮回答走 ctx.llm.stream 独立调用（不挂 agent loop、不带 tools），轮询读取增量；
//   - 线程/轮次可删除——这是与「隐藏 session」方案的关键差别（后者没有公开删除 API）。
//
// 浏览器侧通过 POST /dsh-science/aside/<method> 调用（webServer 前缀路由）：
//   summary                     → { sessions:[{sessionId,threads,updatedAt}] }（左栏树用）
//   list      {sessionId}       → { threads }
//   create    {sessionId,anchor,quote,question} → { thread, roundId }
//   ask       {sessionId,threadId,question}     → { thread, roundId }
//   update    {sessionId,threadId,anchorSeq?}   → { thread }
//   poll      {roundId}         → { state, text, error }
//   delete    {sessionId,threadId}              → { ok:true }
//   clear     {sessionId}                        → { ok:true }
// 业务/校验错误统一 HTTP 200 + { ok:false, error:{code,message} }；客户端只看 ok。

import { promises as fsp } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { isTrustedLocalRequest } from "./http-guard.mjs";

export const name = "science-aside";
export const inject = ["webServer"];

const ROUTE_BASE = "/dsh-science/aside";
const MAX_BODY = 1 * 1024 * 1024;
const MAX_SESSION_ID = 200;
const MAX_THREAD_ID = 120;
const MAX_QUESTION = 4000;
const MAX_QUOTE = 4000;
const MAX_CONTEXT = 4000;
const MAX_ANCHOR_PREVIEW = 300;
const RECENT_TTL_MS = 10 * 60 * 1000;
const SUMMARY_TTL_MS = 1500;

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

function sciErr(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const num = (v, dflt, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, Math.floor(n)));
};

// ── DSH_HOME / 默认配置 ─────────────────────────────────────────────────────

function dshHome() {
  const env = String(process.env.DSH_HOME || "").trim();
  return env || path.join(os.homedir(), ".dsh");
}

function defaultStateDir() {
  return path.join(dshHome(), "dsh-science", "aside");
}

function resolveConfig(config = {}) {
  const c = config && typeof config === "object" ? config : {};
  return {
    stateDir: path.resolve(str(c.storageDir) || defaultStateDir()),
    maxThreads: num(c.maxThreadsPerSession, 50, 1, 500),
    maxRounds: num(c.maxRoundsPerThread, 10, 1, 100),
    // 思考与正文共用同一份 maxTokens（见 runRound 的 maxTokens 传参）。推理模型
    // 的思考动辄 3k+ token，旧默认 1600 会在思考阶段就被截断、正文为空。默认值按
    // 「轻量旁路问答」取 8000：仍是便签级回答，但不再被思考预算吃掉。
    maxAnswerTokens: num(c.maxAnswerTokens, 8000, 64, 32000),
    maxQuoteChars: num(c.maxQuoteChars, MAX_QUOTE, 100, MAX_QUOTE),
    maxContextChars: num(c.maxContextChars, MAX_CONTEXT, 0, MAX_CONTEXT),
    maxQuestionChars: num(c.maxQuestionChars, MAX_QUESTION, 1, MAX_QUESTION),
    maxConcurrent: num(c.maxConcurrent, 3, 1, 16),
    timeoutMs: num(c.timeoutMs, 120000, 5000, 600000),
    defaultLifecycle: c.defaultLifecycle === "kept" ? "kept" : "ephemeral",
    model: c.model && typeof c.model === "object" ? c.model : undefined,
  };
}

// ── HTTP 辅助（与 sidebar-ui 同一约定）────────────────────────────────────

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let buf = "";
    req.on("data", (chunk) => {
      buf += chunk;
      if (buf.length > limit) {
        reject(new Error("body too large"));
        req.destroy?.();
      }
    });
    req.on("end", () => {
      try {
        resolve(buf ? JSON.parse(buf) : {});
      } catch (error) {
        reject(new Error(`请求体不是合法 JSON：${error.message}`));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

const fail = (error) => {
  const message = String((error && error.message) || error || "未知错误").slice(0, 600);
  return { ok: false, error: { code: str(error && error.code) || "aside/error", message } };
};

function methodOf(url) {
  const pathname = String(url || "").split("?")[0].split("#")[0];
  const prefix = `${ROUTE_BASE}/`;
  if (!pathname.startsWith(prefix)) return "";
  return pathname.slice(prefix.length).split("/")[0];
}

// ── 存储：会话 → 线程/轮次 ────────────────────────────────────────────────

function requireSessionId(value) {
  const id = str(value);
  if (!id) throw sciErr("aside/session-required", "缺少 sessionId");
  if (id.length > MAX_SESSION_ID || !SESSION_ID_RE.test(id)) {
    throw sciErr("aside/session-invalid", `sessionId 不合法（最多 ${MAX_SESSION_ID} 字符）`);
  }
  return id;
}

function requireThreadId(value) {
  const id = str(value);
  if (!id) throw sciErr("aside/thread-required", "缺少 threadId");
  if (id.length > MAX_THREAD_ID || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) {
    throw sciErr("aside/thread-invalid", "threadId 不合法");
  }
  return id;
}

function requireQuestion(value, cfg) {
  const q = str(value);
  if (!q) throw sciErr("aside/question-required", "问题不能为空");
  if (q.length > cfg.maxQuestionChars) {
    throw sciErr("aside/question-too-long", `问题过长（最多 ${cfg.maxQuestionChars} 字符）`);
  }
  return q;
}

function emptyDoc(sessionId) {
  return { schema: 1, sessionId, threads: [], updatedAt: new Date().toISOString() };
}

function normalizeRound(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id);
  const question = str(raw.question);
  if (!id || !question) return null;
  const rawState = ["thinking", "done", "error", "cancelled"].includes(raw.state) ? raw.state : "error";
  const answer = typeof raw.answer === "string" ? raw.answer : "";
  const createdAt = str(raw.createdAt) || new Date().toISOString();
  const updatedAt = str(raw.updatedAt) || createdAt;
  const age = Date.now() - (Date.parse(updatedAt) || 0);
  // 进程重启后残留的 thinking：超过 15 分钟视为中断；仍在生成中的则保留 thinking。
  const state = rawState === "thinking" && age > 15 * 60 * 1000 ? "error" : rawState;
  const round = { id, question, answer, state, createdAt, updatedAt };
  if (round.state === "error") round.error = str(raw.error) || "回答中断";
  if (raw.model && typeof raw.model === "object" && str(raw.model.provider) && str(raw.model.model)) {
    round.model = { provider: str(raw.model.provider), model: str(raw.model.model) };
  }
  return round;
}

function normalizeThread(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id);
  if (!id) return null;
  const anchorRaw = raw.anchor && typeof raw.anchor === "object" ? raw.anchor : {};
  const quoteRaw = raw.quote && typeof raw.quote === "object" ? raw.quote : {};
  const rounds = Array.isArray(raw.rounds) ? raw.rounds.map(normalizeRound).filter(Boolean) : [];
  if (rounds.length === 0) return null;
  const anchor = { turn: str(anchorRaw.turn) || "0" };
  if (Number.isSafeInteger(anchorRaw.seq) && anchorRaw.seq >= 0) anchor.seq = anchorRaw.seq;
  if (str(anchorRaw.turnPreview)) anchor.turnPreview = str(anchorRaw.turnPreview).slice(0, MAX_ANCHOR_PREVIEW);
  if (str(anchorRaw.nodeKey)) anchor.nodeKey = str(anchorRaw.nodeKey).slice(0, MAX_ANCHOR_PREVIEW);
  return {
    id,
    lifecycle: raw.lifecycle === "ephemeral" ? "ephemeral" : "kept",
    anchor,
    quote: {
      text: str(quoteRaw.text).slice(0, MAX_QUOTE),
      context: str(quoteRaw.context).slice(0, MAX_CONTEXT),
    },
    rounds,
    createdAt: str(raw.createdAt) || new Date().toISOString(),
    updatedAt: str(raw.updatedAt) || new Date().toISOString(),
  };
}

function normalizeDoc(raw, sessionId) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.threads)) {
    return { doc: emptyDoc(sessionId), corrupt: true };
  }
  const threads = raw.threads.map(normalizeThread).filter(Boolean);
  return {
    doc: {
      schema: 1,
      sessionId,
      threads,
      updatedAt: str(raw.updatedAt) || new Date().toISOString(),
    },
    corrupt: false,
  };
}

function stateFileFor(cfg, sessionId) {
  return path.join(cfg.stateDir, encodeURIComponent(sessionId) + ".json");
}

function makeStorage(cfg) {
  // 进程内互斥：串行化同一会话的 read-modify-write；跨进程用 tmp+rename 兜底。
  const mutexes = new Map();
  // 会话级内存文档：ephemeral 线程只活在这里；kept 线程写 sidecar。
  const docs = new Map();
  function exclusive(key, fn) {
    const prev = mutexes.get(key) || Promise.resolve();
    const run = prev.then(() => fn(), () => fn());
    mutexes.set(key, run.then(() => {}, () => {}));
    return run;
  }

  async function readDisk(sessionId) {
    const file = stateFileFor(cfg, sessionId);
    let rawText;
    try {
      rawText = await fsp.readFile(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { doc: emptyDoc(sessionId), corrupt: false, file };
      throw sciErr("aside/io", `读取题外话文件失败：${error.message}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backup = `${file}.corrupt-${stamp}.json`;
      await fsp.rename(file, backup).catch(() => {});
      return { doc: emptyDoc(sessionId), corrupt: true, file, backup };
    }
    const { doc, corrupt } = normalizeDoc(parsed, sessionId);
    return { doc, corrupt, file };
  }

  async function load(sessionId) {
    if (docs.has(sessionId)) return { doc: docs.get(sessionId), corrupt: false, file: stateFileFor(cfg, sessionId) };
    const result = await readDisk(sessionId);
    docs.set(sessionId, result.doc);
    return result;
  }

  // 只把 lifecycle === "kept" 的线程写盘；ephemeral 永远留在内存。
  async function save(sessionId, doc) {
    const kept = (doc.threads || []).filter((thread) => thread.lifecycle === "kept");
    const file = stateFileFor(cfg, sessionId);
    if (kept.length === 0) {
      await fsp.rm(file, { force: true }).catch(() => {});
      return;
    }
    const dir = path.dirname(file);
    await fsp.mkdir(dir, { recursive: true });
    const payload = { schema: 1, sessionId, threads: kept, updatedAt: doc.updatedAt };
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fsp.writeFile(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
      await fsp.rename(tmp, file);
    } catch (error) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw sciErr("aside/io", `写入题外话文件失败：${error.message}`);
    }
  }

  async function mutate(sessionId, fn) {
    return exclusive(sessionId, async () => {
      const { doc } = await load(sessionId);
      const next = await fn(doc);
      doc.updatedAt = new Date().toISOString();
      await save(sessionId, doc);
      return next;
    });
  }

  async function removeFile(sessionId) {
    docs.delete(sessionId);
    await fsp.rm(stateFileFor(cfg, sessionId), { force: true }).catch(() => {});
  }

  async function summary(limit = 200) {
    const rows = new Map();
    for (const [sessionId, doc] of docs) {
      if (doc.threads.length > 0) rows.set(sessionId, { sessionId, threads: doc.threads.length, updatedAt: doc.updatedAt });
    }
    let entries;
    try {
      entries = await fsp.readdir(cfg.stateDir, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return [...rows.values()].slice(0, limit);
      throw sciErr("aside/io", `读取题外话目录失败：${error.message}`);
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.includes(".corrupt-")) continue;
      let sessionId;
      try {
        sessionId = decodeURIComponent(entry.name.slice(0, -".json".length));
      } catch {
        continue;
      }
      if (!SESSION_ID_RE.test(sessionId) || rows.has(sessionId)) continue;
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(cfg.stateDir, entry.name), "utf8"));
        const threads = Array.isArray(raw && raw.threads) ? raw.threads.filter(Boolean).length : 0;
        if (threads > 0) rows.set(sessionId, { sessionId, threads, updatedAt: str(raw.updatedAt) });
      } catch {
        /* 单个损坏文件不影响整体 */
      }
    }
    return [...rows.values()]
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
      .slice(0, limit);
  }

  return { load, save, mutate, removeFile, summary, exclusive };
}

// ── 模型调用 ──────────────────────────────────────────────────────────────

function resolveModel(ctx, cfg) {
  const m = cfg.model;
  if (m && str(m.provider) && str(m.model)) {
    const route = { provider: str(m.provider), model: str(m.model) };
    if (str(m.reasoningEffort)) route.reasoningEffort = str(m.reasoningEffort);
    return route;
  }
  try {
    const selection = ctx.get("agentDefaultModel")?.currentSelection?.();
    if (selection && str(selection.provider) && str(selection.model)) {
      const route = { provider: str(selection.provider), model: str(selection.model) };
      if (str(selection.reasoningEffort)) route.reasoningEffort = str(selection.reasoningEffort);
      return route;
    }
  } catch {
    /* 服务不可用则返回 undefined */
  }
  return undefined;
}

// 旁路调用没有 agent loop 的会话身份，但有些网关要求会话头才能路由：pi-ai 只在
// options.sessionId 存在时才写 x-opencode-session（opencode-go 缺这个头直接
// HTTP 400 MissingSessionID）。给每轮一个稳定的线程级伪 sessionId —— 既满足网关，
// 又让同一条题外话的追问共享亲和路由 / prompt cache。
// 注意：它不对应任何 DSH session，监听 llm/stream 的插件查不到 session 就直通。
function sideSessionId(threadId) {
  const id = str(threadId);
  return `aside:${id.startsWith("aside-") ? id.slice("aside-".length) : id}`;
}

/**
 * 只在目标模型确实声明支持该推理等级时才转发 reasoningEffort。
 * 宿主对不支持等级的选择会以 UNSUPPORTED_REASONING_EFFORT 硬失败（模型档位
 * 选择器里保留着高档位、但当前模型是轻档时就很容易踩到），失败又会被流吞成
 * 「模型没有返回内容」。判定失败时保守不转发，与 model-tier 的处理一致。
 * @param {object} ctx - 插件上下文。
 * @param {object} cfg - 解析后的配置。
 * @returns {Promise<{provider:string,model:string,reasoningEffort?:string}|undefined>}
 */
async function resolveStreamRoute(ctx, cfg) {
  const route = resolveModel(ctx, cfg);
  if (!route || !route.reasoningEffort) return route;
  try {
    const info = await ctx.get("llm")?.resolveModelInfo?.(route.provider, route.model);
    const efforts = info && info.reasoning && info.reasoning.efforts;
    const ids = Array.isArray(efforts) ? efforts.map((effort) => (effort && typeof effort === "object" ? effort.id : effort)) : [];
    if (ids.includes(route.reasoningEffort)) return route;
  } catch {
    /* 查询失败：保守不转发 */
  }
  const { reasoningEffort: _unsupported, ...rest } = route;
  return rest;
}

/**
 * 把流的终态 `finish` 块翻译成可展示的错误。provider 的真实失败（网关 400、
 * 鉴权、上下文超限…）只出现在这里，旧实现直接丢弃，用户只能看到
 * 「模型没有返回内容」而无法排查。
 * @param {object|undefined} chunk - 最后一个 finish 块。
 * @returns {string} 错误文本；无失败时为空串。
 */
function streamFailure(chunk) {
  if (!chunk || typeof chunk !== "object") return "";
  // 现行协议：{ type:"finish", reason:{ kind, failure } }；兼容旧形状 { kind, failure }。
  const reason = chunk.reason && typeof chunk.reason === "object" ? chunk.reason : chunk;
  if (reason.kind !== "error") return "";
  const failure = reason.failure && typeof reason.failure === "object" ? reason.failure : {};
  const message = (str(failure.message) || "模型调用失败").slice(0, 400);
  const code = str(failure.code);
  return code ? `模型调用失败（${code}）：${message}` : `模型调用失败：${message}`;
}

const SYSTEM_PROMPT = [
  "You are a private aside explainer inside a scientific AI assistant.",
  "The user opened a temporary side conversation to understand a fragment of their main conversation.",
  "Explain clearly and briefly: what it means here, why it appears, and what it implies.",
  "If the fragment is a term, define it; if it is code, say what it does; if it is a claim, explain the reasoning.",
  "Never continue the main task, never ask the user to resume it, and never claim to have changed any project state.",
  "Answer in the language of the user's question. Prefer short paragraphs; inline code in backticks is fine.",
].join("\n");

function firstTurnText(quote, context, question) {
  const lines = [];
  if (quote) {
    lines.push("I highlighted this fragment in our conversation:", '"""', quote, '"""');
    if (context) lines.push("", "The text around it is:", '"""', context, '"""');
  } else if (context) {
    lines.push("The user is asking about this part of the conversation:", '"""', context, '"""');
  }
  lines.push("", `Question: ${question}`);
  return lines.join("\n");
}

/**
 * 组装一轮请求消息。
 *
 * 历史里每轮的 assistant 回答都必须带 `source`（`{kind:"model", provider, model}`）：
 * `dsh-llm` 的 `LlmRuntime.forAdapter()` 对 assistant 消息**直接**读
 * `message.source.replayState`（不做空值保护），裸 `{role:"assistant", content}` 会在
 * 追问轮抛 `Cannot read properties of undefined (reading 'replayState')`，并被包成
 * 「模型调用失败（UNKNOWN）」。首轮没有历史 assistant 消息，所以只有追问轮会坏。
 * 这里不伪造 replayState：没有它就是「不需要 provider 原生重放」，适配器会退化成
 * 纯文本投影（`validateReplay` 见 replayState 为 undefined 时返回 undefined）。
 *
 * @param {object} thread - 线程（含历史 rounds）。
 * @param {object} round - 本轮。
 * @param {{provider?:string,model?:string}} [route] - 本轮解析到的模型路由，用于补 source。
 * @returns {Array<object>} 请求消息。
 */
function buildMessages(thread, round, route) {
  const messages = [];
  const index = thread.rounds.findIndex((r) => r.id === round.id);
  const before = index < 0 ? thread.rounds : thread.rounds.slice(0, index);
  for (const r of before) {
    if (r.state !== "done" || !r.answer) continue;
    messages.push({ role: "user", content: [{ type: "text", text: r.question }] });
    // 用该轮实际产生它的模型；拿不到（旧 sidecar / 路由变更）时退回本轮路由。
    const produced = r.model && str(r.model.provider) && str(r.model.model) ? r.model : route;
    messages.push({
      role: "assistant",
      content: [{ type: "text", text: r.answer }],
      source: {
        kind: "model",
        provider: str(produced && produced.provider) || "aside",
        model: str(produced && produced.model) || "aside",
      },
    });
  }
  const first = before.length === 0;
  const text = first ? firstTurnText(thread.quote.text, thread.quote.context, round.question) : round.question;
  messages.push({ role: "user", content: [{ type: "text", text }] });
  return messages;
}

// ── 极简并发闸门 ──────────────────────────────────────────────────────────

function makeSemaphore(max) {
  let active = 0;
  const waiters = [];
  return {
    async acquire(signal) {
      if (active < max) {
        active += 1;
        return;
      }
      await new Promise((resolve, reject) => {
        const waiter = () => {
          signal?.removeEventListener?.("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          const at = waiters.indexOf(waiter);
          if (at >= 0) waiters.splice(at, 1);
          reject(signal.reason || new Error("aborted"));
        };
        waiters.push(waiter);
        signal?.addEventListener?.("abort", onAbort, { once: true });
      });
      active += 1;
    },
    release() {
      active = Math.max(0, active - 1);
      const next = waiters.shift();
      if (next) next();
    },
  };
}

// ── 宿主插件 ──────────────────────────────────────────────────────────────

export function apply(ctx, config = {}) {
  const cfg = resolveConfig(config);
  const storage = makeStorage(cfg);
  const semaphore = makeSemaphore(cfg.maxConcurrent);
  const inflight = new Map(); // roundId -> { state, text, error, controller, startedAt }
  const recent = new Map(); // roundId -> { state, text, error, at }
  let summaryCache = { at: 0, value: [] };

  function invalidateSummary() {
    summaryCache = { at: 0, value: [] };
  }

  async function getSummary() {
    if (Date.now() - summaryCache.at < SUMMARY_TTL_MS) return summaryCache.value;
    const value = await storage.summary();
    summaryCache = { at: Date.now(), value };
    return value;
  }

  function modelLabel() {
    const route = resolveModel(ctx, cfg);
    return route ? { provider: route.provider, model: route.model } : undefined;
  }

  // 生成一轮回答：先登记 inflight，再流式调用，结束后落盘。
  async function runRound(sessionId, threadId, roundId, messages) {
    const controller = new AbortController();
    const state = { state: "thinking", text: "", error: undefined, controller, startedAt: Date.now(), sessionId, threadId, skipPersist: false };
    inflight.set(roundId, state);
    let route = resolveModel(ctx, cfg);
    const llm = ctx.get("llm");
    const finish = async (next) => {
      const finalState = next.state;
      const finalText = next.text ?? state.text;
      const finalError = next.error;
      // 先落盘再公开 done/error：客户端 poll 到终态时 list 必须已经能看到答案。
      if (!state.skipPersist) {
        try {
          await storage.mutate(sessionId, (doc) => {
            const thread = doc.threads.find((t) => t.id === threadId);
            const round = thread?.rounds.find((r) => r.id === roundId);
            if (!round) return;
            round.state = finalState;
            round.answer = finalText;
            round.updatedAt = new Date().toISOString();
            if (finalError) round.error = finalError;
            else delete round.error;
            if (route) round.model = { provider: route.provider, model: route.model };
          });
        } catch {
          /* 落盘失败仍公开本次结果；下次 list 会显示 thinking 中断 */
        }
      }
      state.state = finalState;
      state.text = finalText;
      state.error = finalError;
      inflight.delete(roundId);
      recent.set(roundId, { state: finalState, text: finalText, error: finalError, at: Date.now() });
      invalidateSummary();
    };

    let timedOut = false;
    let finishChunk;
    let reasoningChars = 0;
    try {
      if (!llm || typeof llm.stream !== "function") throw sciErr("aside/llm-unavailable", "LLM 服务不可用");
      route = await resolveStreamRoute(ctx, cfg);
      if (!route) throw sciErr("aside/model-unavailable", "没有可用模型：请在 science-aside 配置 model 或设置默认模型");
      await semaphore.acquire(controller.signal);
      try {
        let timer = null;
        const consume = (async () => {
          for await (const chunk of llm.stream({
            provider: route.provider,
            model: route.model,
            ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
            system: SYSTEM_PROMPT,
            messages,
            maxTokens: cfg.maxAnswerTokens,
            temperature: 0.3,
            // 网关侧会话身份（见 sideSessionId）：缺它时 opencode-go 直接 400。
            sessionId: sideSessionId(threadId),
            signal: controller.signal,
          })) {
            if (!chunk) continue;
            if (chunk.type === "text-delta" && typeof chunk.text === "string") state.text += chunk.text;
            else if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") reasoningChars += chunk.text.length;
            else if (chunk.type === "finish") finishChunk = chunk;
          }
        })();
        await Promise.race([
          consume,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              controller.abort();
              reject(sciErr("aside/timeout", `回答超时（${Math.round(cfg.timeoutMs / 1000)}s）`));
            }, cfg.timeoutMs);
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
      } finally {
        semaphore.release();
      }
      if (controller.signal.aborted) {
        await finish({ state: "cancelled", error: "已取消" });
        return;
      }
      const text = state.text.trim();
      const failure = streamFailure(finishChunk);
      if (failure) {
        // 有失败就把 provider 的真实原因交给用户；已流出的部分文本一并保留。
        await finish({ state: "error", text, error: failure });
        return;
      }
      if (!text) {
        const truncated = Boolean(finishChunk && finishChunk.reason && finishChunk.reason.kind === "max-tokens");
        const budget = reasoningChars > 0
          ? `；${reasoningChars} 字符思考已占满 ${cfg.maxAnswerTokens} token 预算（可提高 science-aside.maxAnswerTokens）`
          : "";
        await finish({
          state: "error",
          text: "",
          error: truncated ? `回答被 maxTokens=${cfg.maxAnswerTokens} 截断${budget}` : "模型没有返回内容",
        });
        return;
      }
      await finish({ state: "done", text });
    } catch (error) {
      const message = String((error && error.message) || error).slice(0, 500);
      await finish({ state: controller.signal.aborted && !timedOut ? "cancelled" : "error", error: message });
    }
  }

  function startRound(sessionId, thread, round) {
    // 带上本轮路由，让历史 assistant 消息拿到可用的 source（见 buildMessages）。
    void runRound(sessionId, thread.id, round.id, buildMessages(thread, round, resolveModel(ctx, cfg)));
  }

  // ── 方法实现 ────────────────────────────────────────────────────────────

  async function create(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    const anchorRaw = payload && payload.anchor && typeof payload.anchor === "object" ? payload.anchor : {};
    const turn = str(anchorRaw.turn);
    if (!turn) throw sciErr("aside/anchor-required", "缺少 turn 锚点（请先完成至少一轮对话）");
    const quoteRaw = payload && payload.quote && typeof payload.quote === "object" ? payload.quote : {};
    const quoteText = str(quoteRaw.text);
    const quoteContext = str(quoteRaw.context);
    if (quoteText.length > cfg.maxQuoteChars) {
      throw sciErr("aside/quote-too-long", `选中的文本过长（最多 ${cfg.maxQuoteChars} 字符）`);
    }
    if (quoteContext.length > cfg.maxContextChars) {
      throw sciErr("aside/context-too-long", `上下文过长（最多 ${cfg.maxContextChars} 字符）`);
    }
    const quote = { text: quoteText, context: quoteContext };
    const question = requireQuestion(payload && payload.question, cfg);
    const anchor = { turn: turn.slice(0, 60) };
    if (Number.isSafeInteger(anchorRaw.seq) && anchorRaw.seq >= 0) anchor.seq = anchorRaw.seq;
    if (str(anchorRaw.turnPreview)) anchor.turnPreview = str(anchorRaw.turnPreview).slice(0, MAX_ANCHOR_PREVIEW);
    if (str(anchorRaw.nodeKey)) anchor.nodeKey = str(anchorRaw.nodeKey).slice(0, MAX_ANCHOR_PREVIEW);
    const lifecycle =
      payload && (payload.keep === true || payload.lifecycle === "kept")
        ? "kept"
        : cfg.defaultLifecycle === "kept"
          ? "kept"
          : "ephemeral";

    let result;
    await storage.mutate(sessionId, (doc) => {
      if (doc.threads.length >= cfg.maxThreads) {
        throw sciErr("aside/limit", `本题会话的题外话已达上限（${cfg.maxThreads} 条），请先删除旧条目`);
      }
      const now = new Date().toISOString();
      const round = {
        id: `r-${randomUUID()}`,
        question,
        answer: "",
        state: "thinking",
        createdAt: now,
        updatedAt: now,
      };
      const thread = {
        id: `aside-${randomUUID()}`,
        lifecycle,
        anchor,
        quote,
        rounds: [round],
        createdAt: now,
        updatedAt: now,
      };
      doc.threads.push(thread);
      result = { thread, round };
    });
    startRound(sessionId, result.thread, result.round);
    invalidateSummary();
    return { thread: result.thread, roundId: result.round.id };
  }

  async function ask(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    const threadId = requireThreadId(payload && payload.threadId);
    const question = requireQuestion(payload && payload.question, cfg);
    let result;
    await storage.mutate(sessionId, (doc) => {
      const thread = doc.threads.find((t) => t.id === threadId);
      if (!thread) throw sciErr("aside/thread-not-found", "题外话线程不存在（可能已被删除）");
      if (thread.rounds.length >= cfg.maxRounds) {
        throw sciErr("aside/limit", `该题外话的追问已达上限（${cfg.maxRounds} 轮），请新开一条`);
      }
      const now = new Date().toISOString();
      const round = {
        id: `r-${randomUUID()}`,
        question,
        answer: "",
        state: "thinking",
        createdAt: now,
        updatedAt: now,
      };
      thread.rounds.push(round);
      thread.updatedAt = now;
      result = { thread, round };
    });
    startRound(sessionId, result.thread, result.round);
    return { thread: result.thread, roundId: result.round.id };
  }

  async function list(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    const { doc } = await storage.load(sessionId);
    return { threads: doc.threads };
  }

  async function update(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    const threadId = requireThreadId(payload && payload.threadId);
    const seq = payload && payload.anchorSeq;
    if (!Number.isSafeInteger(seq) || seq < 0) throw sciErr("aside/seq-invalid", "anchorSeq 必须是非负整数");
    let thread;
    await storage.mutate(sessionId, (doc) => {
      const target = doc.threads.find((t) => t.id === threadId);
      if (!target) throw sciErr("aside/thread-not-found", "题外话线程不存在");
      if (target.anchor.seq === undefined) target.anchor.seq = seq;
      thread = target;
    });
    return { thread };
  }

  async function keep(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    const threadId = requireThreadId(payload && payload.threadId);
    let thread;
    await storage.mutate(sessionId, (doc) => {
      const target = doc.threads.find((item) => item.id === threadId);
      if (!target) throw sciErr("aside/thread-not-found", "题外话线程不存在");
      target.lifecycle = "kept";
      target.updatedAt = new Date().toISOString();
      thread = target;
    });
    invalidateSummary();
    return { thread };
  }

  async function remove(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    const threadId = requireThreadId(payload && payload.threadId);
    for (const [roundId, state] of inflight) {
      if (state.threadId === threadId) {
        state.skipPersist = true;
        state.controller?.abort();
        inflight.delete(roundId);
      }
    }
    await storage.mutate(sessionId, (doc) => {
      const before = doc.threads.length;
      doc.threads = doc.threads.filter((t) => t.id !== threadId);
      if (doc.threads.length === before) throw sciErr("aside/thread-not-found", "题外话线程不存在");
    });
    invalidateSummary();
    return { ok: true };
  }

  async function clear(payload) {
    const sessionId = requireSessionId(payload && payload.sessionId);
    for (const [roundId, state] of inflight) {
      if (state.sessionId === sessionId) {
        state.skipPersist = true;
        state.controller?.abort();
        inflight.delete(roundId);
      }
    }
    await storage.removeFile(sessionId);
    invalidateSummary();
    return { ok: true };
  }

  function poll(payload) {
    const roundId = str(payload && payload.roundId);
    if (!roundId) throw sciErr("aside/round-required", "缺少 roundId");
    const live = inflight.get(roundId);
    if (live) return { state: live.state, text: live.text, error: live.error };
    const done = recent.get(roundId);
    if (done) return { state: done.state, text: done.text, error: done.error };
    return { state: "unknown", text: "", error: undefined };
  }

  function effectiveConfig() {
    return {
      stateDir: cfg.stateDir,
      model: modelLabel() ?? null,
      defaultLifecycle: cfg.defaultLifecycle,
      limits: {
        maxThreads: cfg.maxThreads,
        maxRounds: cfg.maxRounds,
        maxQuoteChars: cfg.maxQuoteChars,
        maxContextChars: cfg.maxContextChars,
        maxQuestionChars: cfg.maxQuestionChars,
        maxAnswerTokens: cfg.maxAnswerTokens,
      },
    };
  }

  const handlers = { summary: () => getSummary(), list, create, ask, update, poll, delete: remove, clear, keep, config: effectiveConfig };

  async function handle(req, res, method) {
    if (!handlers[method]) return send(res, 404, fail(sciErr("aside/not-found", `未知方法 ${method}`)));
    try {
      const payload = method === "summary" || method === "config" ? {} : await readBody(req);
      const value = await handlers[method](payload || {});
      send(res, 200, { ok: true, value });
    } catch (error) {
      send(res, 200, fail(error));
    }
  }

  const webServer = ctx.get("webServer");
  if (webServer) {
    const disposer = webServer.register({
      kind: "prefix",
      path: ROUTE_BASE,
      handler(req, res) {
        if (req.method !== "POST") return send(res, 405, fail(sciErr("aside/method", "仅支持 POST")));
        if (!isTrustedLocalRequest(req)) return send(res, 403, fail(sciErr("aside/forbidden", "请求来源校验失败")));
        const method = methodOf(req.url);
        if (!method) return send(res, 404, fail(sciErr("aside/not-found", "未知方法")));
        return handle(req, res, method);
      },
    });
    if (typeof ctx.on === "function") ctx.on("dispose", disposer);
  }

  // 清理：中止在途生成、释放定时器（无定时器，仅 abort）。
  const dispose = () => {
    for (const state of inflight.values()) state.controller?.abort();
    inflight.clear();
    recent.clear();
  };
  if (typeof ctx.on === "function") ctx.on("dispose", dispose);
  else if (typeof ctx.effect === "function") ctx.effect(() => dispose);

  return { handlers, config: cfg, dispose };
}

// 供单测使用的纯函数与常量
export const _test = {
  normalizeDoc,
  normalizeThread,
  normalizeRound,
  buildMessages,
  firstTurnText,
  resolveConfig,
  methodOf,
  sideSessionId,
  resolveStreamRoute,
  streamFailure,
  SYSTEM_PROMPT,
};
