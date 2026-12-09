// dsh-science 「题外话」左栏展开 —— Session 行即开关，展开后直接列出题外话主题
//
// 设计（v1.3，替代「题外话 (N)」二级标题树）：
//   - 有题外话的 Session 行出现一个小 caret（原生行走官方 sidebar.session.row.leading
//     seat；侧栏增强注入的置顶/最近行走 DOM 注入）；
//   - 点 caret 展开/收起，展开后直接在 Session 行下列出每个题外话主题（一行一条）；
//   - 点主题：必要时先 openSession 导航，再 loadThrough(seq) 定位到对应 turn 并高亮便签。
//
// 数据：宿主 /dsh-science/aside/summary + list，与 Turn 便签共享同一 store。

const ASIDE_TREE_OPEN_PREFIX = "dsh-science.aside.tree.";
const ASIDE_THREAD_LIST_CLASS = "dsa-thread-list";

function asTreeKey(sessionId) {
  return ASIDE_TREE_OPEN_PREFIX + sessionId;
}
function asTreeOpen(sessionId) {
  try {
    return localStorage.getItem(asTreeKey(sessionId)) === "1";
  } catch {
    return false;
  }
}
function asTreeSetOpen(sessionId, open) {
  try {
    if (open) localStorage.setItem(asTreeKey(sessionId), "1");
    else localStorage.removeItem(asTreeKey(sessionId));
  } catch {
    /* 忽略 */
  }
}

function asEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

// 可见的 Session 行：原生行（data-row-key="session:<id>"）+ 侧栏增强注入的置顶/最近行。
function asSessionOccurrences() {
  const out = [];
  const seen = new Set();
  const push = (row, sessionId) => {
    if (!row || !sessionId || seen.has(row)) return;
    const visible =
      typeof row.getClientRects === "function"
        ? row.getClientRects().length > 0
        : row.offsetParent !== undefined && row.offsetParent !== null;
    if (!visible) return;
    seen.add(row);
    out.push({ row, sessionId });
  };
  try {
    for (const row of document.querySelectorAll('[data-row-key^="session:"]')) {
      const key = String(row.getAttribute("data-row-key") || "");
      push(row, key.slice("session:".length));
    }
    for (const row of document.querySelectorAll("[data-dshsci-session]")) {
      if (!row.classList) continue;
      if (!row.classList.contains("dshsci-pinned-session") && !row.classList.contains("dshsci-recent-row")) continue;
      push(row, String(row.getAttribute("data-dshsci-session") || ""));
    }
  } catch {
    return out;
  }
  return out;
}

function debugLocate(entry) {
  try {
    if (typeof window === "undefined") return;
    window.__dshAsideDebug = window.__dshAsideDebug || {};
    window.__dshAsideDebug.lastLocate = { at: new Date().toISOString(), ...entry };
  } catch {
    /* 忽略 */
  }
}

function asLocateThread(ctx, sessionId, thread) {
  const store = asStoreFor(sessionId);
  if (store) store.setFocus(thread.id);
  const turn = String((thread.anchor && thread.anchor.turn) || "");
  if (!turn) return;
  const seq = thread.anchor && Number.isSafeInteger(thread.anchor.seq) ? thread.anchor.seq : undefined;

  const flashNote = (remaining) => {
    const root = asSessionRoot(sessionId);
    const note =
      (root && root.querySelector('[data-aside-turn="' + asCssEscape(turn) + '"]')) ||
      document.querySelector(
        '[data-aside-turn="' + asCssEscape(turn) + '"][data-session="' + asCssEscape(sessionId) + '"]',
      );
    if (note) {
      note.classList.add("dsa-flash");
      setTimeout(() => note.classList.remove("dsa-flash"), 1300);
      return;
    }
    if (remaining > 0) setTimeout(() => flashNote(remaining - 1), 120);
  };

  const tryScroll = () => {
    const root = asSessionRoot(sessionId);
    // 便签本身优先：它就是用户要看的题外话位置（且不受轮次 DOM 是否虚拟挂载影响）
    const note =
      (root && root.querySelector('[data-aside-turn="' + asCssEscape(turn) + '"]')) ||
      document.querySelector(
        '[data-aside-turn="' + asCssEscape(turn) + '"][data-session="' + asCssEscape(sessionId) + '"]',
      );
    if (note) {
      try {
        note.scrollIntoView({ block: "center", behavior: "smooth" });
      } catch {
        try {
          note.scrollIntoView();
        } catch {
          /* 忽略 */
        }
      }
      flashNote(2);
      debugLocate({ sessionId, turn, seq, navigated, via: "note", ok: true });
      return true;
    }
    if (!root) {
      debugLocate({ sessionId, turn, seq, navigated, via: "root-missing", ok: false });
      return false;
    }
    const el = root.querySelector('[data-chat-turn="' + asCssEscape(turn) + '"]');
    if (!el) return false;
    try {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {
      try {
        el.scrollIntoView();
      } catch {
        /* 忽略 */
      }
    }
    flashNote(6);
    debugLocate({ sessionId, turn, seq, navigated, via: "turn", ok: true });
    return true;
  };

  let navigated = false;
  try {
    const currentRoot = asSessionRoot(sessionId);
    const rootVisible = Boolean(currentRoot && typeof currentRoot.getClientRects === "function" && currentRoot.getClientRects().length > 0);
    if (asCurrentSessionId() !== String(sessionId) || !rootVisible) {
      const workspace = ctx.get("uiWorkspace");
      if (workspace && typeof workspace.openSession === "function") {
        // openSession 会同时把主面板切回 Conversation（其内部 selectPanel(null)）。
        workspace.openSession(sessionId);
        navigated = true;
      }
    }
  } catch {
    /* 导航失败则留在原地 */
  }

  let attempts = 0;
  let requestedHistory = false;
  const tick = () => {
    attempts += 1;
    if (tryScroll()) return;
    if (!requestedHistory && seq !== undefined && attempts >= 2) {
      try {
        const binding = ctx.get("sessions")?.binding?.(sessionId);
        if (binding && binding.session && typeof binding.session.loadThrough === "function") {
          requestedHistory = true;
          binding.session.loadThrough(seq).catch(() => {});
        }
      } catch {
        /* 继续重试：该轮可能已在当前窗口内 */
      }
    }
    if (attempts < 40) setTimeout(tick, navigated && attempts < 4 ? 250 : 160);
    else debugLocate({ sessionId, turn, seq, navigated, via: "timeout", ok: false, root: Boolean(asSessionRoot(sessionId)) });
  };
  setTimeout(tick, navigated ? 320 : 0);
}

// 展开后的主题列表：一行一个题外话（第 N 轮 · 最新问题/引用预览）
function asBuildThreadList(ctx, sessionId, threads) {
  const list = asEl("div", ASIDE_THREAD_LIST_CLASS);
  list.setAttribute("data-plugin", "dsh-science");
  list.setAttribute("data-session", sessionId);
  for (const thread of threads) {
    const latest = asLatestRound(thread);
    const turn = String((thread.anchor && thread.anchor.turn) || "");
    const question = (latest && latest.question) || (thread.quote && thread.quote.text) || "题外话";
    const item = asEl("button", "dsa-thread-item");
    item.type = "button";
    item.title = "第 " + turn + " 轮 · " + question;
    item.appendChild(asEl("span", "dsa-thread-turn", turn ? "第" + turn + "轮" : "题外话"));
    item.appendChild(asEl("span", "dsa-thread-q", asPreview(question, 44)));
    item.setAttribute("data-session", sessionId);
    item.setAttribute("data-turn", turn);
    item.setAttribute("data-thread", thread.id);
    item.__dsaLocate = () => asLocateThread(ctx, sessionId, thread);
    item.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      item.__dsaLocate();
    });
    list.appendChild(item);
  }
  return list;
}

// 侧栏增强注入行（置顶/最近）的 caret：原生行由 sidebar.session.row.leading seat 渲染。
function asEnsureInjectedToggle(ctx, row, sessionId, count) {
  let toggle = row.querySelector('[data-dsa-row-toggle="1"]');
  if (!toggle) {
    toggle = asEl("button", "dsa-row-toggle");
    toggle.type = "button";
    toggle.setAttribute("data-dsa-row-toggle", "1");
    toggle.setAttribute("data-dsa-ui", "1");
    const slot = row.querySelector(".dshsci-session-slot");
    if (slot) {
      slot.appendChild(toggle);
    } else {
      const ico = row.querySelector(".dshsci-recent-ico");
      if (ico) row.insertBefore(toggle, ico);
      else row.insertBefore(toggle, row.firstChild);
    }
  }
  const open = asTreeOpen(sessionId);
  toggle.textContent = open ? "▾" : "▸";
  toggle.title = "题外话 (" + count + ")";
  toggle.setAttribute("aria-expanded", open ? "true" : "false");
  toggle.__dsaToggle = () => {
    asTreeSetOpen(sessionId, !asTreeOpen(sessionId));
    asTreeUi.set({});
    asTreeSchedule();
  };
  toggle.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggle.__dsaToggle();
  });
}

function asRemoveThreadListAfter(row) {
  const next = row.nextElementSibling;
  if (next && next.classList && next.classList.contains(ASIDE_THREAD_LIST_CLASS)) next.remove();
}

function asRenderTrees(ctx) {
  let occurrences;
  try {
    occurrences = asSessionOccurrences();
  } catch {
    return;
  }
  const summary = new Map((asSummary.sessions || []).map((item) => [item.sessionId, item]));
  const keptRows = new Set();
  for (const occurrence of occurrences || []) {
    const { row, sessionId } = occurrence;
    keptRows.add(row);
    const entry = summary.get(sessionId);
    const store = asStoreFor(sessionId);
    if (!entry) {
      asRemoveThreadListAfter(row);
      const injected = row.querySelector('[data-dsa-row-toggle="1"]');
      if (injected) injected.remove();
      continue;
    }
    if (store && store.phase === "idle") store.ensureLoaded();
    const threads = store && store.phase === "ready" ? store.threads || [] : [];
    const count = entry.threads;
    // 原生行的 caret 由 sidebar.session.row.leading seat 渲染；注入行（置顶/最近）走 DOM
    if (!row.getAttribute("data-row-key")) asEnsureInjectedToggle(ctx, row, sessionId, count);
    if (!asTreeOpen(sessionId)) {
      asRemoveThreadListAfter(row);
      continue;
    }
    const sig = [count, store ? store.version : 0, store ? store.phase : "idle"].join(":");
    let list = row.nextElementSibling;
    if (!list || !list.classList || !list.classList.contains(ASIDE_THREAD_LIST_CLASS) || list.getAttribute("data-session") !== sessionId) {
      asRemoveThreadListAfter(row);
      list = null;
    }
    if (list && list.getAttribute("data-sig") === sig) continue;
    if (threads.length === 0) {
      asRemoveThreadListAfter(row);
      continue;
    }
    const next = asBuildThreadList(ctx, sessionId, threads);
    next.setAttribute("data-sig", sig);
    if (list) list.replaceWith(next);
    else row.after(next);
  }
  // 清理：树/列表的前一个兄弟不再是当前可见行
  try {
    for (const list of document.querySelectorAll("." + ASIDE_THREAD_LIST_CLASS)) {
      const previous = list.previousElementSibling;
      if (!previous || !keptRows.has(previous)) list.remove();
    }
    // 旧版 v1.2 的 dsa-tree 残留
    for (const tree of document.querySelectorAll(".dsa-tree")) tree.remove();
  } catch {
    /* 忽略 */
  }
}

// MutationObserver 节流：侧栏/聊天流式渲染都会触发 DOM 变更，合并到一次渲染。
let asTreeTimer = 0;
function asTreeSchedule() {
  if (asTreeTimer) return;
  asTreeTimer = setTimeout(() => {
    asTreeTimer = 0;
    if (typeof document === "undefined") return;
    asRenderTrees(asTreeContext);
  }, 120);
}

let asTreeContext = null;
let asTreeApplied = false;

function applyAsideTree(ctx) {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  if (asTreeApplied) return;
  asTreeApplied = true;
  asTreeContext = ctx;
  try {
    if (typeof window !== "undefined") {
      window.__dshAsideDebug = window.__dshAsideDebug || {};
      window.__dshAsideDebug.tree = { appliedAt: new Date().toISOString() };
    }
  } catch {
    /* 忽略 */
  }
  const unsubBus = asSubscribeBus(asTreeSchedule);
  const unsubSummary = asSummary.subscribe(asTreeSchedule);
  const unsubTreeUi = asTreeUi.subscribe(asTreeSchedule);
  // dsh-science 侧栏增强在 document capture 阶段拦截了 [data-dshsci-session] 内的点击
  // （直接 openSession）。置顶/最近行的 caret 与主题项需要先于它处理，因此挂在 window
  // capture 上（window 比 document 更早），并 stopImmediatePropagation。
  const onWindowCaptureClick = (event) => {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    const toggle = target.closest('[data-dsa-row-toggle="1"]');
    if (toggle) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (typeof toggle.__dsaToggle === "function") toggle.__dsaToggle();
      return;
    }
    const item = target.closest(".dsa-thread-item");
    if (item) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const sid = String(item.getAttribute("data-session") || "");
      const tid = String(item.getAttribute("data-thread") || "");
      const store = sid ? asStoreFor(sid) : null;
      const thread = store && store.threads ? store.threads.find((entry) => entry.id === tid) : undefined;
      try {
        window.__dshAsideDebug = window.__dshAsideDebug || {};
        window.__dshAsideDebug.lastClick = {
          at: new Date().toISOString(),
          sessionId: sid,
          threadId: tid,
          dataturn: item.getAttribute("data-turn"),
          hasStore: Boolean(store),
          hasThread: Boolean(thread),
          phase: store ? store.phase : "no-store",
        };
      } catch {
        /* 忽略 */
      }
      if (thread && asTreeContext) asLocateThread(asTreeContext, sid, thread);
      else if (typeof item.__dsaLocate === "function") item.__dsaLocate();
    }
  };
  window.addEventListener("click", onWindowCaptureClick, true);

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target;
      if (!target || typeof target.closest !== "function") {
        asTreeSchedule();
        return;
      }
      if (target.closest("." + ASIDE_THREAD_LIST_CLASS)) continue;
      if (target.closest('[data-conversation-scroll],[data-conversation-region="chat"],[data-slot="shell.overlay"]')) continue;
      asTreeSchedule();
      return;
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  asRefreshSummary();
  asTreeSchedule();
  const cleanup = () => {
    observer.disconnect();
    window.removeEventListener("click", onWindowCaptureClick, true);
    unsubBus();
    unsubSummary();
    unsubTreeUi();
    try {
      for (const list of document.querySelectorAll("." + ASIDE_THREAD_LIST_CLASS)) list.remove();
      for (const toggle of document.querySelectorAll('[data-dsa-row-toggle="1"]')) toggle.remove();
    } catch {
      /* 忽略 */
    }
    asTreeApplied = false;
  };
  try {
    if (typeof ctx.effect === "function") ctx.effect(() => cleanup);
    else if (typeof window !== "undefined") window.addEventListener("beforeunload", cleanup, { once: true });
  } catch {
    /* 忽略 */
  }
}

// 供 test/aside.test.mjs 复用：可见 Session 行收集
asTest.asSessionOccurrences = asSessionOccurrences;
