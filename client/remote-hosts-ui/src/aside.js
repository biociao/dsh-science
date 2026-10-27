// dsh-science 「题外话」（Aside）客户端 —— 选区浮标 + Turn 便签 + 追问
//
// 与 docs/aside.md 对应：
//   U1：通过 conversation.chat.turnTail 在每轮收尾处渲染「便签」，锚定该 turn；
//   入口：选中文字浮标 / 输入框 dock「题外话」按钮；
//   数据：宿主 /dsh-science/aside/*（engines/aside.mjs），sidecar 持久化，可删除。
//
// 本文件被 scripts/build-client-bundle.mjs 拼接进 lib/client.js，与 sidebar.js /
// workbench.js / roadmap.js 共享同一 factory 作用域（React / h 由构建包装注入）。

const ASIDE_ROUTE = "/dsh-science/aside";
const ASIDE_MAX_SELECTION = 1200;
const ASIDE_MAX_CONTEXT = 2000;
const ASIDE_DEFAULT_QUESTION = "解释这段内容";

// ── 小工具 ────────────────────────────────────────────────────────────────

function asErrMessage(error) {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  if (error.message) return String(error.message);
  if (error.error) return asErrMessage(error.error);
  return JSON.stringify(error).slice(0, 400);
}

function asApi(method, body) {
  return fetch(ASIDE_ROUTE + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }).then(async (response) => {
    let data;
    try {
      data = await response.json();
    } catch {
      if (response.status === 405 || response.status === 404) {
        throw new Error(
          "题外话宿主引擎未加载（HTTP " + response.status + "）：请完全退出并重开 DeepSeek Harness。" +
            "仅刷新页面只会重载客户端 bundle，不会加载新的 cordis.patch.yml 行。",
        );
      }
      throw new Error("HTTP " + response.status);
    }
    if (!data || data.ok !== true) throw new Error(asErrMessage(data && data.error) + (data && data.error && data.error.code ? "（" + data.error.code + "）" : ""));
    return data.value;
  });
}

function asPreview(text, max = 96) {
  const value = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").trim();
  if (!value) return "";
  return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

function asClamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function asEscapeHtml(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function asCssEscape(value) {
  const text = String(value === undefined || value === null ? "" : value);
  if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") return CSS.escape(text);
  return text.replace(/[^A-Za-z0-9_-]/g, (ch) => "\\" + ch);
}

function asTurnId(turn) {
  if (turn && typeof turn === "object") {
    if (turn.turn !== undefined && turn.turn !== null) return String(turn.turn);
    if (turn.id !== undefined && turn.id !== null) return String(turn.id);
  }
  return String(turn === undefined || turn === null ? "" : turn);
}

function asNormalizeThread(raw) {
  if (!raw || typeof raw !== "object") return null;
  const anchor = raw.anchor && typeof raw.anchor === "object" ? raw.anchor : {};
  const quote = raw.quote && typeof raw.quote === "object" ? raw.quote : {};
  const rounds = (Array.isArray(raw.rounds) ? raw.rounds : []).filter((r) => r && typeof r === "object");
  return {
    id: String(raw.id || ""),
    lifecycle: raw.lifecycle === "ephemeral" ? "ephemeral" : "kept",
    anchor: {
      turn: String(anchor.turn === undefined || anchor.turn === null ? "0" : anchor.turn),
      ...(Number.isSafeInteger(anchor.seq) ? { seq: anchor.seq } : {}),
      ...(anchor.turnPreview ? { turnPreview: String(anchor.turnPreview) } : {}),
      ...(anchor.nodeKey ? { nodeKey: String(anchor.nodeKey) } : {}),
    },
    quote: { text: String(quote.text || ""), context: String(quote.context || "") },
    rounds: rounds.map((r) => ({
      id: String(r.id || ""),
      question: String(r.question || ""),
      answer: String(r.answer || ""),
      state: ["thinking", "done", "error", "cancelled"].includes(r.state) ? r.state : "error",
      error: r.error ? String(r.error) : "",
      ...(r.model && typeof r.model === "object" && r.model.provider && r.model.model
        ? { model: { provider: String(r.model.provider), model: String(r.model.model) } }
        : {}),
      createdAt: String(r.createdAt || ""),
      updatedAt: String(r.updatedAt || ""),
    })),
    createdAt: String(raw.createdAt || ""),
    updatedAt: String(raw.updatedAt || ""),
  };
}

function asLatestRound(thread) {
  const rounds = thread && Array.isArray(thread.rounds) ? thread.rounds : [];
  return rounds[rounds.length - 1];
}

function asGroupByTurn(threads) {
  const map = new Map();
  for (const thread of threads || []) {
    const turn = String(thread && thread.anchor && thread.anchor.turn !== undefined ? thread.anchor.turn : "0");
    if (!map.has(turn)) map.set(turn, []);
    map.get(turn).push(thread);
  }
  return [...map.entries()]
    .map(([turn, list]) => ({ turn, threads: list }))
    .sort((a, b) => (Number(a.turn) || 0) - (Number(b.turn) || 0));
}

// 便签归属判定：turnTail 的 owner prop 是 TurnLocation（Turn 对象）或标量，
// 统一取出轮次号后再与 thread.anchor.turn 比较。独立成纯函数便于回归测试。
function asThreadsForTurn(threads, turn) {
  const turnId = asTurnId(turn);
  if (!turnId) return [];
  return (threads || []).filter(
    (thread) => thread && thread.anchor && String(thread.anchor.turn) === turnId,
  );
}

// ── 轻量 store（subscribe / getSnapshot → React.useSyncExternalStore）────

function asMakeStore(initial) {
  const store = Object.assign({ version: 0, listeners: new Set() }, initial);
  store.getSnapshot = () => store.version;
  store.subscribe = (fn) => {
    store.listeners.add(fn);
    return () => store.listeners.delete(fn);
  };
  store.emit = () => {
    store.version += 1;
    for (const fn of [...store.listeners]) {
      try {
        fn();
      } catch {
        /* 单个订阅者异常不影响其他 */
      }
    }
    asBusEmit();
  };
  store.set = (patch) => {
    Object.assign(store, patch);
    store.emit();
  };
  return store;
}

let asBusListeners = new Set();
function asBusEmit() {
  for (const fn of [...asBusListeners]) {
    try {
      fn();
    } catch {
      /* 忽略 */
    }
  }
}
function asSubscribeBus(fn) {
  asBusListeners.add(fn);
  return () => asBusListeners.delete(fn);
}

const useAsideVersion =
  typeof React.useSyncExternalStore === "function"
    ? (store) => React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    : (store) => {
        const [, force] = React.useState(0);
        React.useEffect(() => store.subscribe(() => force((n) => n + 1)), [store]);
        return store.version;
      };

// ── 左栏树用的 summary ────────────────────────────────────────────────────

const asSummary = asMakeStore({ sessions: [], phase: "idle", error: "" });

// summary 端点返回数组（历史契约）或 { sessions }，两者都接受。
function asSummaryRows(value) {
  const rows = Array.isArray(value) ? value : value && Array.isArray(value.sessions) ? value.sessions : [];
  return rows
    .map((row) => ({
      sessionId: String((row && row.sessionId) || ""),
      threads: Number(row && row.threads) || 0,
      updatedAt: String((row && row.updatedAt) || ""),
    }))
    .filter((row) => row.sessionId !== "");
}

// 宿主引擎是否已加载（用于把「未重启」这种 405 变成可读的禁用态/提示）
const asBackend = asMakeStore({ state: "unknown" });
function asProbeBackend() {
  asApi("config", {})
    .then(() => asBackend.set({ state: "ready" }))
    .catch(() => asBackend.set({ state: "unavailable" }));
}

function asRefreshSummary() {
  if (asSummary.phase === "loading") return;
  asSummary.set({ phase: "loading" });
  asApi("summary", {})
    .then((value) => {
      const sessions = asSummaryRows(value);
      asSummary.set({ sessions, phase: "ready", error: "" });
    })
    .catch((error) => {
      asSummary.set({ phase: "error", error: asErrMessage(error) });
    });
}

// ── 每会话一个 aside store ────────────────────────────────────────────────

const asStores = new Map();

function asOpenKey(threadId) {
  return "dsh-science.aside.open." + threadId;
}
function asLoadOpen(threadId) {
  try {
    return localStorage.getItem(asOpenKey(threadId)) === "1";
  } catch {
    return false;
  }
}
function asSaveOpen(threadId, open) {
  try {
    if (open) localStorage.setItem(asOpenKey(threadId), "1");
    else localStorage.removeItem(asOpenKey(threadId));
  } catch {
    /* 忽略 */
  }
}

function asStoreFor(sessionId) {
  const key = String(sessionId || "");
  if (!key) return null;
  let store = asStores.get(key);
  if (store) return store;
  store = asMakeStore({
    sessionId: key,
    phase: "idle",
    error: "",
    threads: [],
    focusedThreadId: null,
    loading: null,
    pollers: new Map(),
    backfilled: new Set(),
  });
  store.ensureLoaded = () => {
    if (store.phase === "ready" || store.phase === "loading") return store.loading || Promise.resolve();
    store.set({ phase: "loading", error: "" });
    store.loading = asApi("list", { sessionId: key })
      .then((value) => {
        store.threads = (value && Array.isArray(value.threads) ? value.threads : []).map(asNormalizeThread).filter(Boolean);
        store.set({ phase: "ready", error: "", threads: store.threads.slice() });
        asResumePolling(store);
        return value;
      })
      .catch((error) => {
        store.set({ phase: "error", error: asErrMessage(error) });
      })
      .finally(() => {
        store.loading = null;
      });
    return store.loading;
  };
  store.refresh = () => {
    store.phase = "idle";
    return store.ensureLoaded();
  };
  store.upsertThread = (thread) => {
    const next = asNormalizeThread(thread);
    if (!next) return;
    const at = store.threads.findIndex((t) => t.id === next.id);
    if (at >= 0) store.threads[at] = next;
    else store.threads.push(next);
    store.set({ threads: store.threads.slice() });
  };
  store.patchRound = (threadId, roundId, patch) => {
    store.threads = store.threads.map((thread) => {
      if (thread.id !== threadId) return thread;
      return {
        ...thread,
        rounds: (thread.rounds || []).map((round) => (round.id === roundId ? { ...round, ...patch } : round)),
      };
    });
    store.set({ threads: store.threads.slice() });
  };
  store.create = async ({ anchor, quote, question, keep }) => {
    const value = await asApi("create", { sessionId: key, anchor, quote, question, keep: keep === true });
    store.upsertThread(value.thread);
    store.set({ focusedThreadId: value.thread.id });
    asPollRound(store, value.roundId, value.thread.id);
    asRefreshSummary();
    return value;
  };
  store.ask = async (threadId, question) => {
    const value = await asApi("ask", { sessionId: key, threadId, question });
    store.upsertThread(value.thread);
    store.set({ focusedThreadId: threadId });
    asPollRound(store, value.roundId, threadId);
    return value;
  };
  store.remove = async (threadId) => {
    await asApi("delete", { sessionId: key, threadId });
    store.threads = store.threads.filter((thread) => thread.id !== threadId);
    store.set({ threads: store.threads.slice() });
    asRefreshSummary();
  };
  store.updateAnchor = (threadId, seq) => {
    if (!Number.isSafeInteger(seq) || store.backfilled.has(threadId)) return;
    store.backfilled.add(threadId);
    const thread = store.threads.find((t) => t.id === threadId);
    if (!thread || Number.isSafeInteger(thread.anchor.seq)) return;
    thread.anchor.seq = seq;
    store.set({ threads: store.threads.slice() });
    asApi("update", { sessionId: key, threadId, anchorSeq: seq }).catch(() => {});
  };
  store.keepThread = async (threadId) => {
    const value = await asApi("keep", { sessionId: key, threadId });
    store.upsertThread(value.thread);
    asRefreshSummary();
    return value.thread;
  };
  store.setFocus = (threadId) => store.set({ focusedThreadId: threadId });
  store.isOpen = (threadId) => asLoadOpen(threadId);
  store.setOpen = (threadId, open) => {
    asSaveOpen(threadId, open);
    store.emit();
  };
  asStores.set(key, store);
  return store;
}

function asPollRound(store, roundId, threadId) {
  if (!store || store.pollers.has(roundId)) return;
  let attempts = 0;
  let unknown = 0;
  const tick = async () => {
    attempts += 1;
    try {
      const value = await asApi("poll", { roundId });
      if (value.state === "unknown") {
        unknown += 1;
        if (unknown < 3) {
          store.pollers.set(roundId, setTimeout(tick, 500));
          return;
        }
        store.patchRound(threadId, roundId, { state: "error", error: "回答已中断（宿主可能已重启），请重试" });
        store.pollers.delete(roundId);
        return;
      }
      store.patchRound(threadId, roundId, {
        state: value.state,
        answer: typeof value.text === "string" ? value.text : "",
        error: value.error ? String(value.error) : "",
      });
      if (value.state === "thinking" && attempts < 900) {
        store.pollers.set(roundId, setTimeout(tick, 450));
        return;
      }
      store.pollers.delete(roundId);
      if (value.state !== "thinking") store.refresh();
    } catch (error) {
      store.patchRound(threadId, roundId, { state: "error", error: asErrMessage(error) });
      store.pollers.delete(roundId);
    }
  };
  store.pollers.set(roundId, setTimeout(tick, 350));
}

function asResumePolling(store) {
  for (const thread of store.threads) {
    const latest = asLatestRound(thread);
    if (latest && latest.state === "thinking") asPollRound(store, latest.id, thread.id);
  }
}

// ── DOM 读取（选区 / 当前会话 / turn 锚点）────────────────────────────────

function asCurrentSessionId() {
  try {
    // 注意：data-conversation-region="chat" 与 data-conversation-session 在同一个根元素上，
    // 必须用复合选择器（后代选择器会匹配不到 → 误判当前会话并触发不必要的 openSession）。
    const el =
      document.querySelector('[data-conversation-region="chat"][data-conversation-session]') ||
      document.querySelector("[data-conversation-session]");
    return el ? String(el.getAttribute("data-conversation-session") || "") : "";
  } catch {
    return "";
  }
}

function asSessionRoot(sessionId) {
  try {
    const id = String(sessionId);
    // 主对话根的 data-conversation-region="chat"；优先它，避免侧栏 chat 里的同名 session
    const chat = document.querySelector(
      '[data-conversation-region="chat"][data-conversation-session="' + asCssEscape(id) + '"]',
    );
    if (chat) return chat;
    return (
      [...document.querySelectorAll("[data-conversation-session]")].find(
        (el) => String(el.getAttribute("data-conversation-session") || "") === id,
      ) || null
    );
  } catch {
    return null;
  }
}

function asLastTurnElement(sessionId) {
  try {
    const root = asSessionRoot(sessionId);
    const scope = root || document;
    const turns = [...scope.querySelectorAll("[data-chat-turn]")];
    return turns[turns.length - 1] || null;
  } catch {
    return null;
  }
}

function asReadSelection() {
  try {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const text = String(selection.toString() || "").trim();
    if (!text || text.length > ASIDE_MAX_SELECTION) return null;
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    const anchor = selection.anchorNode;
    const element = anchor && (anchor.nodeType === 1 ? anchor : anchor.parentElement);
    if (!element) return null;
    if (element.closest("[data-dsa-ui]")) return null;
    if (element.closest('textarea,input,[contenteditable="true"],[contenteditable=""]')) return null;
    const turnEl = element.closest("[data-chat-turn]");
    if (!turnEl) return null;
    const sessionEl = element.closest("[data-conversation-session]");
    const block =
      element.closest("p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,td,th,figcaption,article") || element;
    return {
      text,
      context: String(block.innerText || block.textContent || "").trim().slice(0, ASIDE_MAX_CONTEXT),
      turn: String(turnEl.getAttribute("data-chat-turn") || ""),
      nodeKey: (() => {
        const node = element.closest("[data-chat-node-key]");
        return node ? String(node.getAttribute("data-chat-node-key") || "") : "";
      })(),
      sessionId:
        (sessionEl && String(sessionEl.getAttribute("data-conversation-session") || "")) ||
        asCurrentSessionId(),
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  } catch {
    return null;
  }
}

function asTurnText(turnEl) {
  try {
    const text = String((turnEl && turnEl.innerText) || "").trim();
    return text.slice(0, ASIDE_MAX_CONTEXT);
  } catch {
    return "";
  }
}

// ── 宿主操作（分支）──────────────────────────────────────────────────────

function asForkSession(ctx, sessionId) {
  try {
    const sessions = ctx.get("sessions");
    if (sessions && typeof sessions.fork === "function") {
      sessions
        .fork({ sessionId, increaseTitle: true })
        .then((childId) => {
          try {
            ctx.get("uiWorkspace")?.openSession?.(childId);
          } catch {
            /* 忽略 */
          }
        })
        .catch(() => {});
      return;
    }
    const workspace = ctx.get("uiWorkspace");
    if (workspace && typeof workspace.forkSession === "function") {
      workspace
        .forkSession(sessionId)
        .then((childId) => workspace.openSession?.(childId))
        .catch(() => {});
    }
  } catch {
    /* 分支失败不影响题外话 */
  }
}

// ── 样式 ──────────────────────────────────────────────────────────────────

const ASIDE_CSS = `
.dsa-turn{display:flex;flex-direction:column;gap:8px;margin-top:10px;max-width:560px;contain:layout style}
.dsa-note{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,#e6e6e1);border-left:3px solid var(--dsw-alias-brand-primary,#4d6bfe);border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-2,#faf9f5);box-shadow:var(--dsw-elevation-panel,0 1px 2px rgba(0,0,0,.06));padding:10px 12px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-note.dsa-flash{animation:dsaFlash 1.1s ease-out}
@keyframes dsaFlash{0%{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 35%,transparent)}100%{box-shadow:var(--dsw-elevation-panel,0 1px 2px rgba(0,0,0,.06))}}
.dsa-head{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none}
.dsa-pin{flex:none;font-size:13px;line-height:1}
.dsa-title{font-weight:600;font-size:12px;letter-spacing:.02em;color:var(--dsw-alias-label-secondary,#5b616b)}
.dsa-count{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099);background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,.04));border-radius:99px;padding:0 6px;line-height:16px}
.dsa-spacer{flex:1}
.dsa-caret{color:var(--dsw-alias-label-tertiary,#8a9099);font-size:11px}
.dsa-quote{margin-top:6px;padding:2px 8px;border-left:2px solid var(--dsw-alias-border-l3,#d0d0ca);color:var(--dsw-alias-label-secondary,#5b616b);font-size:12px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsa-line{margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#5b616b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsa-line strong{font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-actions{display:flex;align-items:center;gap:4px;margin-top:8px;flex-wrap:wrap}
.dsa-btn{box-sizing:border-box;height:24px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2,#e6e6e1);border-radius:12px;background:0 0;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:12px;line-height:20px;cursor:pointer}
.dsa-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}
.dsa-btn:disabled{opacity:.5;cursor:default}
.dsa-btn-danger{color:var(--dsw-alias-state-error-primary,#c0392b)}
.dsa-rounds{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2,#e6e6e1)}
.dsa-round{display:flex;flex-direction:column;gap:3px}
.dsa-q{font-weight:600;font-size:12px;line-height:18px}
.dsa-a{white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:19px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-a.dsa-muted{color:var(--dsw-alias-label-tertiary,#8a9099)}
.dsa-error{color:var(--dsw-alias-state-error-primary,#c0392b);font-size:12px;line-height:18px}
.dsa-input{box-sizing:border-box;width:100%;min-height:52px;resize:vertical;border:1px solid var(--dsw-alias-border-l2,#e6e6e1);border-radius:8px;padding:5px 8px;font:inherit;font-size:12px;line-height:18px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-chip{position:fixed;z-index:95;transform:translateX(-50%);display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border:0;border-radius:14px;background:var(--dsw-alias-button-floating-fill,#1f2328);color:var(--dsw-alias-label-primary-foreground,#fff);font:inherit;font-size:12px;line-height:18px;cursor:pointer;box-shadow:var(--dsw-elevation-panel,0 2px 8px rgba(0,0,0,.18))}
.dsa-pop{position:fixed;z-index:96;width:340px;max-width:calc(100vw - 24px);box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,#e6e6e1);border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328);box-shadow:var(--dsw-elevation-panel,0 8px 30px rgba(0,0,0,.18));padding:12px;font-size:12px;line-height:18px}
.dsa-pop-title{font-weight:600;font-size:13px;line-height:20px;margin-bottom:6px}
.dsa-pop-quote{max-height:64px;overflow:auto;margin-bottom:8px;padding:4px 8px;border-left:2px solid var(--dsw-alias-border-l3,#d0d0ca);color:var(--dsw-alias-label-secondary,#5b616b);white-space:pre-wrap;word-break:break-word}
.dsa-pop-actions{display:flex;justify-content:flex-end;gap:6px;margin-top:8px}
.dsa-action{box-sizing:border-box;position:relative;width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));padding:6px;border:0;border-radius:var(--dsw-radius-sm,6px);background:0 0;color:var(--dsw-alias-label-tertiary,#8a9099);display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.dsa-action svg{width:calc(15px + var(--dsh-content-font-delta,0px));height:calc(15px + var(--dsh-content-font-delta,0px))}
.dsa-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-secondary,#5b616b)}
.dsa-action-count{position:absolute;top:1px;right:1px;min-width:12px;height:12px;padding:0 3px;border-radius:99px;background:var(--dsw-alias-brand-primary,#4d6bfe);color:#fff;font-size:9px;line-height:12px;text-align:center}
.dsa-row-toggle{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;padding:0;border:0;border-radius:4px;background:0 0;color:var(--dsw-alias-label-tertiary,#8a9099);font:inherit;font-size:10px;line-height:14px;cursor:pointer}
.dsa-row-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-thread-list{display:flex;flex-direction:column;gap:1px;margin:1px 0 3px 26px;padding:0 0 1px}
.dsa-thread-item{display:flex;align-items:center;gap:6px;min-height:24px;padding:2px 6px;border:0;border-radius:6px;background:0 0;color:var(--dsw-alias-label-secondary,#5b616b);font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsa-thread-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-thread-turn{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a9099);background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,.04));border-radius:99px;padding:0 5px}
.dsa-thread-q{min-width:0;overflow:hidden;text-overflow:ellipsis}

.dsa-panel{display:flex;flex-direction:column;height:100%;min-height:0;font-size:13px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-panel-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l2,#e6e6e1);flex:none}
.dsa-panel-title{font-weight:600}
.dsa-panel-count{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dsa-panel-spacer{flex:1}
.dsa-panel-tabs{display:flex;gap:4px;padding:6px 10px;overflow:auto;flex:none;border-bottom:.5px solid var(--dsw-alias-border-l2,#e6e6e1)}
.dsa-panel-tab{display:inline-flex;align-items:center;gap:4px;max-width:170px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2,#e6e6e1);border-radius:12px;background:0 0;color:var(--dsw-alias-label-secondary,#5b616b);font:inherit;font-size:12px;cursor:pointer;flex:none}
.dsa-panel-tab.is-active{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#1f2328)}
.dsa-panel-tab-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsa-panel-life{font-size:10px;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dsa-panel-life.is-kept{color:var(--dsw-alias-state-success-primary,#2e7d32)}
.dsa-panel-msgs{flex:1;min-height:0;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:10px}
.dsa-panel-empty{color:var(--dsw-alias-label-tertiary,#8a9099);font-size:12px;line-height:20px;padding:8px 4px}
.dsa-panel-round{display:flex;flex-direction:column;gap:4px}
.dsa-panel-q{font-weight:600;font-size:12px;line-height:18px}
.dsa-panel-a{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:20px}
.dsa-panel-a.is-muted{color:var(--dsw-alias-label-tertiary,#8a9099)}
.dsa-panel-composer{flex:none;padding:8px 10px;border-top:.5px solid var(--dsw-alias-border-l2,#e6e6e1);display:flex;flex-direction:column;gap:6px}
.dsa-panel-actions{display:flex;align-items:center;gap:6px}
.dsa-panel-hint{font-size:10px;color:var(--dsw-alias-label-tertiary,#8a9099)}
.dsa-menu-item{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;border:0;border-radius:8px;background:0 0;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer}
.dsa-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}
`;

function asInjectCss() {
  if (typeof document === "undefined") return;
  const tagId = "dsh-science/aside.css";
  if (document.querySelector('style[data-plugin-css="' + tagId + '"]')) return;
  const tag = document.createElement("style");
  tag.dataset.plugin = "dsh-science";
  tag.dataset.pluginCss = tagId;
  tag.textContent = ASIDE_CSS;
  document.head.appendChild(tag);
}

// ── U1：Turn 便签 ────────────────────────────────────────────────────────

function AsideTurnNote(props) {
  const store = props && props.store;
  const sessionId = props && props.sessionId;
  // turnTail 的 owner prop 是 TurnLocation（Turn 对象），turn 号是 .turn
  const turn = asTurnId(props && props.turn);
  const seq = props && props.seq;
  const actions = (props && props.actions) || {};
  useAsideVersion(store || asSummary);
  React.useEffect(() => {
    if (store) store.ensureLoaded();
  }, [store]);
  const threads = store ? asThreadsForTurn(store.threads, turn) : [];
  const missingIds = threads
    .filter((thread) => !Number.isSafeInteger(thread.anchor && thread.anchor.seq))
    .map((thread) => thread.id);
  React.useEffect(() => {
    if (!store || !Number.isSafeInteger(seq)) return;
    for (const threadId of missingIds) store.updateAnchor(threadId, seq);
  }, [seq, store, missingIds.join(",")]);
  if (!store || threads.length === 0) return null;
  return h(
    "div",
    { className: "dsa-turn", "data-aside-turn": turn, "data-session": sessionId || "" },
    threads.map((thread) =>
      h(AsideNote, { key: thread.id, thread, store, sessionId, actions }),
    ),
  );
}

function AsideNote({ thread, store, sessionId, actions }) {
  useAsideVersion(store);
  const live = (store.threads || []).find((item) => item.id === thread.id) || thread;
  const rounds = Array.isArray(live.rounds) ? live.rounds : [];
  const latest = asLatestRound(live);
  const thinking = latest && latest.state === "thinking";
  const [expanded, setExpanded] = React.useState(() => store.isOpen(live.id));
  const [draft, setDraft] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (store.focusedThreadId === live.id) setExpanded(true);
  }, [store.focusedThreadId, live.id]);
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    store.setOpen(live.id, next);
  };
  const submit = async () => {
    const question = String(draft || "").trim();
    if (!question || busy || thinking) return;
    setBusy(true);
    setError("");
    try {
      await store.ask(live.id, question);
      setDraft("");
    } catch (failure) {
      setError(asErrMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("删除这条题外话？")) return;
    try {
      await store.remove(live.id);
    } catch (failure) {
      setError(asErrMessage(failure));
    }
  };
  const copy = async () => {
    const text = rounds
      .map((round) => "Q: " + round.question + "\nA: " + (round.answer || (round.error ? "（" + round.error + "）" : "")))
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(String(live.quote && live.quote.text ? live.quote.text + "\n\n" : "") + text);
    } catch {
      /* 忽略 */
    }
  };
  const previewText = asPreview(
    latest && latest.answer ? latest.answer : latest && latest.error ? latest.error : "正在思考…",
    120,
  );
  return h(
    "div",
    {
      className: "dsa-note" + (store.focusedThreadId === live.id ? " dsa-flash" : ""),
      "data-dsa-ui": "1",
      "data-thread": live.id,
    },
    h(
      "div",
      { className: "dsa-head", onClick: toggle, role: "button", tabIndex: 0, onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } } },
      h("span", { className: "dsa-pin" }, "📌"),
      h("span", { className: "dsa-title" }, "题外话"),
      h("span", { className: "dsa-count" }, rounds.length + " 轮"),
      h("span", { className: "dsa-spacer" }),
      h("span", { className: "dsa-caret" }, expanded ? "▾" : "▸"),
    ),
    h("div", { className: "dsa-quote", title: live.quote && live.quote.text }, asPreview((live.quote && live.quote.text) || (latest && latest.question) || "", 110)),
    expanded
      ? h(
          "div",
          { className: "dsa-rounds" },
          rounds.map((round) =>
            h(
              "div",
              { className: "dsa-round", key: round.id },
              h("div", { className: "dsa-q" }, "Q：" + round.question),
              h(
                "div",
                { className: "dsa-a" + (round.state === "thinking" ? " dsa-muted" : "") },
                round.state === "thinking"
                  ? "正在思考…"
                  : round.answer || (round.error ? "（" + round.error + "）" : "（无内容）"),
              ),
              round.state === "error" && round.error
                ? h("div", { className: "dsa-error" }, round.error)
                : null,
            ),
          ),
          h(
            "div",
            null,
            h("textarea", {
              className: "dsa-input",
              value: draft,
              placeholder: "继续追问…（⌘/Ctrl+Enter 发送）",
              onChange: (e) => setDraft(e.target.value),
              onKeyDown: (e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              },
            }),
            error ? h("div", { className: "dsa-error" }, error) : null,
            h(
              "div",
              { className: "dsa-actions" },
              h("button", { className: "dsa-btn", disabled: busy || thinking || !draft.trim(), onClick: submit }, thinking ? "回答中…" : busy ? "发送中…" : "追问"),
              h("span", { className: "dsa-spacer" }),
              h("button", { className: "dsa-btn", onClick: copy }, "复制"),
              h("button", { className: "dsa-btn", onClick: () => actions.openPanel && actions.openPanel(sessionId, live.id) }, "在旁支打开"),
              h("button", { className: "dsa-btn", onClick: () => actions.fork && actions.fork(sessionId) }, "升级为分支"),
              h("button", { className: "dsa-btn dsa-btn-danger", onClick: remove }, "删除"),
            ),
          ),
        )
      : h(
          "div",
          { className: "dsa-line", title: previewText },
          h("strong", null, "A："),
          previewText,
        ),
    !expanded
      ? h(
          "div",
          { className: "dsa-actions" },
          h("button", { className: "dsa-btn", onClick: toggle }, "展开"),
          h("button", { className: "dsa-btn", onClick: copy }, "复制"),
        )
      : null,
  );
}

// ── 入口：选区浮标 / 输入框 dock ──────────────────────────────────────────

const asUi = asMakeStore({ popover: null, chip: null });
// 左栏展开状态（caret 点击后触发重渲染/列表刷新）
const asTreeUi = asMakeStore({});

function AsideSelectionOverlay() {
  useAsideVersion(asUi);
  const popover = asUi.popover;
  const [draft, setDraft] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    setDraft("");
    setError("");
    setBusy(false);
  }, [popover && popover.turn, popover && popover.mode]);
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const read = () => {
      window.setTimeout(() => {
        const info = asReadSelection();
        if (!info) {
          if (asUi.chip) asUi.set({ chip: null });
          return;
        }
        asUi.set({
          chip: {
            sessionId: info.sessionId,
            turn: info.turn,
            nodeKey: info.nodeKey,
            text: info.text,
            context: info.context,
            rect: info.rect,
          },
        });
      }, 0);
    };
    const onPointerDown = (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-dsa-ui]")) return;
      if (asUi.chip) asUi.set({ chip: null });
      if (asUi.popover) asUi.set({ popover: null });
    };
    const onScroll = () => {
      if (asUi.chip) asUi.set({ chip: null });
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") asUi.set({ chip: null, popover: null });
    };
    document.addEventListener("mouseup", read, true);
    document.addEventListener("keyup", read, true);
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mouseup", read, true);
      document.removeEventListener("keyup", read, true);
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
  const chip = asUi.chip;
  const submit = async () => {
    if (!popover || busy) return;
    const question = String(draft || "").trim() || (popover.mode === "composer" || popover.mode === "action" ? "解释这一轮的内容" : ASIDE_DEFAULT_QUESTION);
    const store = asStoreFor(popover.sessionId);
    if (!store) return;
    setBusy(true);
    setError("");
    try {
      await store.ensureLoaded();
      await store.create({
        anchor: {
          turn: popover.turn,
          ...(popover.nodeKey ? { nodeKey: popover.nodeKey } : {}),
          turnPreview: asPreview(popover.quote || popover.context || question, 80),
        },
        quote: { text: popover.quote || "", context: popover.context || "" },
        question,
      });
      asUi.set({ popover: null, chip: null });
    } catch (failure) {
      setError(asErrMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  const chipStyle = chip
    ? {
        left: asClamp(chip.rect.left + chip.rect.width / 2, 60, (window.innerWidth || 1200) - 60),
        top: Math.max(8, chip.rect.top - 34),
      }
    : undefined;
  const popStyle = popover
    ? popover.mode === "composer"
      ? { left: "50%", bottom: 190, transform: "translateX(-50%)" }
      : popover.mode === "action"
        ? {
            left: asClamp((popover.rect ? popover.rect.left : window.innerWidth / 2) - 150, 12, (window.innerWidth || 1200) - 352),
            top: asClamp((popover.rect ? popover.rect.top : 400) - 252, 12, (window.innerHeight || 800) - 300),
          }
        : {
          left: asClamp(popover.x !== undefined ? popover.x : (popover.rect ? popover.rect.left : window.innerWidth / 2), 12, (window.innerWidth || 1200) - 352),
          top: asClamp((popover.rect ? popover.rect.top : window.innerHeight / 2) - 230, 12, (window.innerHeight || 800) - 260),
        }
    : undefined;
  return h(
    "div",
    { "data-dsa-ui": "1" },
    chip
      ? h(
          "button",
          {
            className: "dsa-chip",
            style: chipStyle,
            onMouseDown: (e) => e.preventDefault(),
            onClick: () => {
              asUi.set({
                chip: null,
                popover: {
                  mode: "selection",
                  sessionId: chip.sessionId,
                  turn: chip.turn,
                  nodeKey: chip.nodeKey,
                  quote: chip.text,
                  context: chip.context,
                  turnPreview: asPreview(chip.text, 80),
                  rect: chip.rect,
                },
              });
            },
          },
          "💡 题外话",
        )
      : null,
    popover
      ? h(
          "div",
          { className: "dsa-pop", style: popStyle },
          h("div", { className: "dsa-pop-title" }, "题外话 · 不会写入主会话"),
          h(
            "div",
            { className: "dsa-pop-quote" },
            popover.quote ? "“" + asPreview(popover.quote, 160) + "”" : "将围绕当前这一轮对话回答。",
          ),
          h("textarea", {
            className: "dsa-input",
            value: draft,
            autoFocus: true,
            placeholder: "想弄懂什么？留空则默认「" + (popover.mode === "composer" || popover.mode === "action" ? "解释这一轮的内容" : ASIDE_DEFAULT_QUESTION) + "」",
            onChange: (e) => setDraft(e.target.value),
            onKeyDown: (e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            },
          }),
          error ? h("div", { className: "dsa-error" }, error) : null,
          h(
            "div",
            { className: "dsa-pop-actions" },
            h("button", { className: "dsa-btn", onClick: () => asUi.set({ popover: null }) }, "取消"),
            h("button", { className: "dsa-btn", disabled: busy, onClick: submit }, busy ? "提问中…" : "发送"),
          ),
        )
      : null,
  );
}

function AsideTurnAction(props) {
  const sessionId =
    (props && (props.sessionId || (props.session && props.session.sessionId))) || asCurrentSessionId();
  const store = props && props.store;
  const actions = (props && props.actions) || {};
  const ref = React.useRef(null);
  const [turn, setTurn] = React.useState("");
  useAsideVersion(store || asSummary);
  useAsideVersion(asBackend);
  const backendUnavailable = asBackend.state === "unavailable";
  React.useEffect(() => {
    const el = ref.current;
    const tail = el && el.closest ? el.closest("[data-turn-tail]") : null;
    if (tail) setTurn(String(tail.getAttribute("data-turn-tail") || ""));
    if (store) store.ensureLoaded();
  }, [store]);
  const threads = store && turn ? asThreadsForTurn(store.threads, turn) : [];
  const open = () => {
    const el = ref.current;
    const tail = el && el.closest ? el.closest("[data-turn-tail]") : null;
    const turnNow = tail ? String(tail.getAttribute("data-turn-tail") || "") : turn;
    if (!sessionId || !turnNow) return;
    if (store && threads.length > 0) {
      const first = threads[0];
      if (actions.locate) actions.locate(sessionId, first);
      else store.setFocus(first.id);
      return;
    }
    const selection = asReadSelection();
    const useSelection =
      selection && selection.sessionId === sessionId && String(selection.turn) === turnNow;
    const turnEl =
      tail ||
      document.querySelector(
        '[data-conversation-session="' + asCssEscape(sessionId) + '"] [data-chat-turn="' + asCssEscape(turnNow) + '"]',
      );
    asUi.set({
      chip: null,
      popover: {
        mode: "action",
        sessionId,
        turn: turnNow,
        nodeKey: useSelection ? selection.nodeKey : "",
        quote: useSelection ? selection.text : "",
        context: useSelection ? selection.context : asTurnText(turnEl),
        turnPreview: useSelection ? asPreview(selection.text, 80) : "",
        rect: el ? el.getBoundingClientRect() : undefined,
      },
    });
  };
  const label = backendUnavailable
    ? "题外话宿主引擎未加载：请完全退出并重开 DeepSeek Harness（仅刷新页面不会加载新路由）"
    : threads.length
      ? "题外话（本回合已有 " + threads.length + " 条，点击定位）"
      : "题外话：围绕这一轮提问（不写入主会话）";
  return h(
    "button",
    {
      ref,
      type: "button",
      className: "dsa-action",
      "data-dsa-ui": "1",
      title: label,
      "aria-label": "题外话",
      disabled: backendUnavailable,
      "aria-disabled": backendUnavailable || undefined,
      onClick: backendUnavailable ? undefined : open,
    },
    h(
      "svg",
      { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
      h("path", {
        d: "M8 2.1a3.5 3.5 0 0 0-2.05 6.33c.4.29.65.73.73 1.2l.07.37h2.5l.07-.37c.08-.47.33-.91.73-1.2A3.5 3.5 0 0 0 8 2.1Z",
        stroke: "currentColor",
        strokeWidth: 1.3,
        strokeLinejoin: "round",
      }),
      h("path", {
        d: "M6.6 12.1h2.8M7.1 13.8h1.8",
        stroke: "currentColor",
        strokeWidth: 1.3,
        strokeLinecap: "round",
      }),
    ),
    threads.length ? h("span", { className: "dsa-action-count" }, threads.length > 9 ? "9+" : String(threads.length)) : null,
  );
}

// 原生 Session 行 leading seat 的 caret：有题外话时出现，点击展开/收起主题列表。
function AsideSidebarToggle(props) {
  const sessionId = props && (props.sessionId || (props.session && props.session.sessionId));
  const store = sessionId ? asStoreFor(sessionId) : null;
  useAsideVersion(store || asSummary);
  useAsideVersion(asSummary);
  useAsideVersion(asTreeUi);
  if (!sessionId) return null;
  const entry = (asSummary.sessions || []).find((row) => row.sessionId === sessionId);
  const count = entry ? entry.threads : store ? (store.threads || []).length : 0;
  if (!count) return null;
  const open = asTreeOpen(sessionId);
  return h(
    "button",
    {
      type: "button",
      className: "dsa-row-toggle",
      "data-dsa-ui": "1",
      title: "题外话 (" + count + ")",
      "aria-label": "展开/收起题外话（" + count + "）",
      "aria-expanded": open ? "true" : "false",
      onClick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        asTreeSetOpen(sessionId, !open);
        asTreeUi.set({});
        asTreeSchedule();
      },
    },
    open ? "▾" : "▸",
  );
}

// ── 挂载 ──────────────────────────────────────────────────────────────────

function applyAside(ctx) {
  if (typeof document === "undefined") return;
  asInjectCss();
  asRefreshSummary();
  asProbeBackend();
  const slots = ctx.get("slots");
  if (!slots) return;
  const actions = {
    fork: (sessionId) => asForkSession(ctx, sessionId),
    locate: (sessionId, thread) => asLocateThread(ctx, sessionId, thread),
    openPanel: (sessionId, threadId) => asOpenAsidePanel(ctx, sessionId, threadId),
  };
  try {
    slots.inject("conversation.chat.turnTail", () =>
      slots.register(
        {
          name: "conversation.chat.turnTail",
          id: "science-aside-turn-note",
          order: 30,
          inject: (sessionId) => ({ sessionId, store: asStoreFor(sessionId), actions }),
        },
        AsideTurnNote,
      ),
    );
  } catch {
    /* 老版本 DSH 没有该 seat 时静默降级 */
  }
  try {
    slots.inject("shell.overlay", () =>
      slots.register({ name: "shell.overlay", id: "science-aside-overlay", order: 50 }, AsideSelectionOverlay),
    );
  } catch {
    /* 忽略 */
  }
  try {
    slots.inject("conversation.chat.assistant-actions", () =>
      slots.register(
        {
          name: "conversation.chat.assistant-actions",
          id: "science-aside-turn-action",
          order: 100,
          inject: (sessionId) => ({ sessionId, store: asStoreFor(sessionId), actions }),
        },
        AsideTurnAction,
      ),
    );
  } catch {
    /* 忽略 */
  }
  try {
    slots.inject("sidebar.session.row.leading", () =>
      slots.register({ name: "sidebar.session.row.leading", id: "science-aside-row-toggle", order: 20 }, AsideSidebarToggle),
    );
  } catch {
    /* 忽略 */
  }
}

// 供 test/sidebar-client.test.mjs / test/aside.test.mjs 复用的纯函数
const asTest = {
  ASIDE_ROUTE,
  asPreview,
  asClamp,
  asEscapeHtml,
  asCssEscape,
  asNormalizeThread,
  asGroupByTurn,
  asLatestRound,
  asTurnId,
  asThreadsForTurn,
  asSummaryRows,
  asStoreFor,
  asSummary,
  asUi,
};
