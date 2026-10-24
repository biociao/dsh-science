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
    if (!root) return false;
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
    return true;
  };

  // 目标 session 不是当前主对话：先导航过去（树可能来自置顶/最近/工作区任一行）
  let navigated = false;
  try {
    if (asCurrentSessionId() !== String(sessionId)) {
      const workspace = ctx.get("uiWorkspace");
      if (workspace && typeof workspace.openSession === "function") {
        workspace.openSession(sessionId);
        navigated = true;
      }
    }
  } catch {
    /* 导航失败则留在树内回看 */
  }

  let attempts = 0;
  let requestedHistory = false;
  const tick = () => {
    attempts += 1;
    if (tryScroll()) return;
    // 会话打开后借用主视图已持有的 binding 把历史加载到该轮（不额外 retain）
    if (!requestedHistory && seq !== undefined && attempts >= 2) {
      try {
        const binding = ctx.get("sessions")?.binding?.(sessionId);
        if (binding && binding.session && typeof binding.session.loadThrough === "function") {
          requestedHistory = true;
          binding.session.loadThrough(seq).catch(() => {});
        }
      } catch {
        /* 历史加载失败时继续重试定位（可能该轮已在窗口内） */
      }
    }
    if (attempts < 20) setTimeout(tick, navigated && attempts < 4 ? 250 : 150);
  };
  setTimeout(tick, navigated ? 320 : 0);
}

function asBuildTree(ctx, sessionId, entry) {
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

// 收集「可见的 Session 行」：原生行（data-row-key="session:<id>"）+ dsh-science
// 侧栏增强注入的置顶/最近行（data-dshsci-session="<id>"）。同一 Session 可能同时出现在
// 置顶 / 工作区 / 最近三处——每一处可见出现都挂一棵树，与侧栏自身的重复展示一致；
// 不可见的行（折叠/display:none）跳过，避免把树挂到隐藏节点。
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

function asRenderTrees(ctx) {
  let occurrences;
  try {
    occurrences = asSessionOccurrences();
  } catch {
    return;
  }
  if (!occurrences || occurrences.length === 0) return;
  const summary = new Map((asSummary.sessions || []).map((item) => [item.sessionId, item]));
  const rowSignature = new Set();
  for (const occurrence of occurrences) {
    const { row, sessionId } = occurrence;
    rowSignature.add(row);
    const entry = summary.get(sessionId);
    let tree = row.nextElementSibling;
    if (!tree || !tree.classList || !tree.classList.contains(ASIDE_TREE_CLASS) || tree.getAttribute("data-session") !== sessionId) {
      tree = null;
    }
    if (!entry) {
      if (tree) tree.remove();
      continue;
    }
    const store = asStoreFor(sessionId);
    if (store && store.phase === "idle") store.ensureLoaded();
    const open = asTreeOpen(sessionId);
    const sig = [entry.threads, store ? store.version : 0, open ? 1 : 0, store ? store.phase : "idle"].join(":");
    if (!tree) {
      tree = asBuildTree(ctx, sessionId, entry);
      row.after(tree);
      continue;
    }
    if (tree.getAttribute("data-sig") === sig) continue;
    const replacement = asBuildTree(ctx, sessionId, entry);
    tree.replaceWith(replacement);
  }
  // 清理：树的前一个兄弟不再是可见的对应 Session 行（或该 Session 没有 aside）
  try {
    for (const tree of document.querySelectorAll("." + ASIDE_TREE_CLASS + "[data-session]")) {
      const previous = tree.previousElementSibling;
      if (!previous || !rowSignature.has(previous)) tree.remove();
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
asTest.asSessionOccurrences = asSessionOccurrences;
