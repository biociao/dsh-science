// dsh-science 「题外话」左栏树 —— 在 session 行下折叠展示该会话的题外话
//
// 对应 docs/aside.md U2：
//   Session → Turn 分组 → Thread（引用/最新问题）→ Round（点开后在 Chat 内定位到 turn 便签）
//
// 实现方式：DSH 的左侧栏 session 行带 `data-row-key="session:<id>"` 语义锚，
// 与 sidebar.js 一样用 DOM 注入 + MutationObserver 恢复；不修改原生行本身。
// 数据来自宿主 /dsh-science/aside/summary + list（与 Turn 便签共享同一 store）。

const ASIDE_TREE_OPEN_PREFIX = "dsh-science.aside.tree.";
const ASIDE_TREE_CLASS = "dsa-tree";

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

function asFindSessionTree(sessionId) {
  try {
    return document.querySelector("." + ASIDE_TREE_CLASS + '[data-session="' + asCssEscape(sessionId) + '"]');
  } catch {
    return null;
  }
}

function asLocateThread(ctx, sessionId, thread) {
  const store = asStoreFor(sessionId);
  if (store) store.setFocus(thread.id);
  const turn = String((thread.anchor && thread.anchor.turn) || "");
  if (!turn) return;
  const rootOf = () => asSessionRoot(sessionId) || document;
  const findTurn = () => {
    try {
      return rootOf().querySelector('[data-chat-turn="' + asCssEscape(turn) + '"]');
    } catch {
      return null;
    }
  };
  const tryScroll = () => {
    const el = findTurn();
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
    const note = document.querySelector('[data-aside-turn="' + asCssEscape(turn) + '"]');
    if (note) {
      note.classList.add("dsa-flash");
      setTimeout(() => note.classList.remove("dsa-flash"), 1300);
    }
    return true;
  };
  if (tryScroll()) return;
  const seq = thread.anchor && thread.anchor.seq;
  if (Number.isSafeInteger(seq)) {
    try {
      const sessions = ctx.get("sessions");
      const binding = sessions && typeof sessions.binding === "function" ? sessions.binding(sessionId) : undefined;
      const session = binding && binding.session;
      if (session && typeof session.loadThrough === "function") session.loadThrough(seq);
    } catch {
      /* 历史加载失败时留在树内回看 */
    }
  }
  let attempts = 0;
  const retry = () => {
    attempts += 1;
    if (tryScroll()) return;
    if (attempts < 6) setTimeout(retry, 350);
  };
  setTimeout(retry, 250);
}

function asBuildTree(ctx, row, sessionId, entry) {
  const store = asStoreFor(sessionId);
  if (store && store.phase === "idle") store.ensureLoaded();
  const open = asTreeOpen(sessionId);
  const tree = asEl("div", ASIDE_TREE_CLASS);
  tree.setAttribute("data-plugin", "dsh-science");
  tree.setAttribute("data-session", sessionId);
  tree.setAttribute("data-sig", [entry.threads, store ? store.version : 0, open ? 1 : 0, store ? store.phase : "idle"].join(":"));

  const head = asEl("button", "dsa-tree-head", (open ? "▾ " : "▸ ") + "题外话 (" + entry.threads + ")");
  head.type = "button";
  head.setAttribute("aria-expanded", open ? "true" : "false");
  head.addEventListener("click", () => {
    asTreeSetOpen(sessionId, !open);
    asTreeSchedule();
  });
  tree.appendChild(head);

  if (!open) return tree;

  const body = asEl("div", "dsa-tree-body");
  tree.appendChild(body);
  if (!store || store.phase === "error") {
    body.appendChild(asEl("div", "dsa-tree-empty", "加载失败"));
    return tree;
  }
  if (store.phase !== "ready") {
    body.appendChild(asEl("div", "dsa-tree-empty", "加载中…"));
    return tree;
  }
  const groups = asGroupByTurn(store.threads);
  if (groups.length === 0) {
    body.appendChild(asEl("div", "dsa-tree-empty", "暂无题外话"));
    return tree;
  }
  for (const group of groups) {
    const first = group.threads[0];
    const turnHint =
      asPreview(
        (first && first.anchor && first.anchor.turnPreview) ||
          (first && first.rounds && first.rounds[0] && first.rounds[0].question) ||
          "",
        44,
      ) || "题外话";
    const turnHead = asEl("button", "dsa-turn-head", "第 " + group.turn + " 轮 · " + turnHint);
    turnHead.type = "button";
    turnHead.title = "定位到第 " + group.turn + " 轮";
    turnHead.addEventListener("click", () => {
      if (group.threads[0]) asLocateThread(ctx, sessionId, group.threads[0]);
    });
    body.appendChild(turnHead);
    for (const thread of group.threads) {
      const latest = asLatestRound(thread);
      const label =
        asPreview((latest && latest.question) || (thread.quote && thread.quote.text) || "", 46) || "题外话";
      const rowBtn = asEl("button", "dsa-thread", "Q：" + label);
      rowBtn.type = "button";
      rowBtn.title =
        (thread.quote && thread.quote.text ? "引用：" + asPreview(thread.quote.text, 80) + "\n" : "") +
        (latest && latest.question ? "问题：" + latest.question : "");
      rowBtn.addEventListener("click", () => asLocateThread(ctx, sessionId, thread));
      body.appendChild(rowBtn);
    }
  }
  return tree;
}

// 收集 Session 行：原生行（data-row-key="session:<id>"）+ dsh-science 侧栏增强注入的
// 置顶/最近行（data-dshsci-session="<id>"）。同一 Session 可能同时出现在多处，
// 取「可见 + 原生优先」的那一行挂树，避免 Workspaces 折叠时树跟着隐藏。
function asSessionRows() {
  const chosen = new Map();
  const candidates = [];
  try {
    candidates.push(
      ...document.querySelectorAll('[data-row-key^="session:"]'),
      ...[...document.querySelectorAll("[data-dshsci-session]")].filter(
        (row) => row.classList && (row.classList.contains("dshsci-pinned-session") || row.classList.contains("dshsci-recent-row")),
      ),
    );
  } catch {
    return chosen;
  }
  for (const row of candidates) {
    const key = String(row.getAttribute("data-row-key") || "");
    const native = key.startsWith("session:");
    const sessionId = native ? key.slice("session:".length) : String(row.getAttribute("data-dshsci-session") || "");
    if (!sessionId) continue;
    const visible =
      typeof row.getClientRects === "function"
        ? row.getClientRects().length > 0
        : row.offsetParent !== undefined && row.offsetParent !== null;
    const rank = (visible ? 0 : 10) + (native ? 0 : 1);
    const current = chosen.get(sessionId);
    if (!current || rank < current.rank) chosen.set(sessionId, { row, rank });
  }
  return chosen;
}

function asRenderTrees(ctx) {
  let chosen;
  try {
    chosen = asSessionRows();
  } catch {
    return;
  }
  if (!chosen || chosen.size === 0) return;
  const summary = new Map((asSummary.sessions || []).map((item) => [item.sessionId, item]));
  const seen = new Set();
  for (const [sessionId, selection] of chosen) {
    const row = selection.row;
    if (!summary.has(sessionId)) continue;
    seen.add(sessionId);
    const entry = summary.get(sessionId);
    let tree = asFindSessionTree(sessionId);
    if (!entry) {
      if (tree) tree.remove();
      continue;
    }
    if (!tree) {
      tree = asBuildTree(ctx, row, sessionId, entry);
      row.after(tree);
      continue;
    }
    if (tree.previousElementSibling !== row) row.after(tree);
    const store = asStoreFor(sessionId);
    if (store && store.phase === "idle") store.ensureLoaded();
    const open = asTreeOpen(sessionId);
    const sig = [entry.threads, store ? store.version : 0, open ? 1 : 0, store ? store.phase : "idle"].join(":");
    if (tree.getAttribute("data-sig") === sig) continue;
    const replacement = asBuildTree(ctx, row, sessionId, entry);
    tree.replaceWith(replacement);
  }
  // 清理已从侧栏移除的 session 对应的孤儿树
  try {
    for (const tree of document.querySelectorAll("." + ASIDE_TREE_CLASS + "[data-session]")) {
      if (!seen.has(tree.getAttribute("data-session"))) tree.remove();
    }
  } catch {
    /* 忽略 */
  }
}

// MutationObserver 的节流：聊天流式渲染会持续触发 DOM 变更，合并到一次渲染；
// 只关心侧栏区域的变更，聊天/overlay 的变更直接忽略。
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
  const unsubBus = asSubscribeBus(asTreeSchedule);
  const unsubSummary = asSummary.subscribe(asTreeSchedule);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target;
      if (!target || typeof target.closest !== "function") {
        asTreeSchedule();
        return;
      }
      if (target.closest("." + ASIDE_TREE_CLASS)) continue;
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
    unsubBus();
    unsubSummary();
    try {
      for (const tree of document.querySelectorAll("." + ASIDE_TREE_CLASS)) tree.remove();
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

// 供 test/aside.test.mjs 复用（DOM 行收集的纯逻辑：可见行优先 + 原生行优先）
asTest.asSessionRows = asSessionRows;
