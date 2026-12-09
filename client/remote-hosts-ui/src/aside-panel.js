// dsh-science 「题外话」右侧栏面板 —— 会话级旁支对话（Codex Side chat 式）
//
// - 入口：回合便签「在旁支打开」、会话行菜单「题外话 / 旁支」、快捷键 ⌘⇧S；
// - 右侧栏按会话一个 tab，内部可切换多个线程，独立 composer；
// - 生命周期：默认 ephemeral（宿主内存，关闭/退出即弃）；「保留」才写 sidecar。

const ASIDE_PANEL_ID = "science-aside-panel";
const ASIDE_PANEL_KIND = "aside";
let asPanelContext = null;

function asOpenAsidePanel(ctx, sessionId, threadId) {
  try {
    const sidebarRight = ctx.get("sidebarRight");
    if (sidebarRight && typeof sidebarRight.openTab === "function") {
      const options = threadId ? { params: { threadId } } : {};
      sidebarRight.openTab(ASIDE_PANEL_KIND, options);
      return true;
    }
  } catch {
    /* 右侧栏不可用时静默失败 */
  }
  return false;
}

function asPanelTurn(sessionId) {
  const el = asLastTurnElement(sessionId);
  return el ? String(el.getAttribute("data-chat-turn") || "0") : "0";
}

function AsidePanel(props) {
  const { sessionId, store, useTabInfo } = props;
  useAsideVersion(store || asSummary);
  const tab = useTabInfo ? useTabInfo().tab : undefined;
  const params = (tab && tab.navigation && tab.navigation.params) || {};
  const [selectedId, setSelectedId] = React.useState(params.threadId || "");
  const [draft, setDraft] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (store) store.ensureLoaded();
  }, [store]);
  React.useEffect(() => {
    if (params.threadId) setSelectedId(String(params.threadId));
  }, [params.threadId]);
  if (!store) return null;
  const threads = store.threads || [];
  // 指定了 threadId 却找不到（线程被删 / 面板还挂在旧会话上）时不要退回到 threads[0]：
  // 那会把「别的线程」当成选中项展示。只有完全没指定线程时才默认选第一条。
  const selected = selectedId ? threads.find((thread) => thread.id === selectedId) : threads[0];
  const activeId = selected ? selected.id : "";
  const latest = selected ? asLatestRound(selected) : undefined;
  const thinking = Boolean(latest && latest.state === "thinking");
  const send = async () => {
    const question = String(draft || "").trim();
    if (!question || busy || thinking) return;
    setBusy(true);
    setError("");
    try {
      if (selected) {
        await store.ask(selected.id, question);
      } else {
        const turnEl = asLastTurnElement(sessionId);
        await store.create({
          anchor: { turn: asPanelTurn(sessionId), ...(turnEl ? { turnPreview: asPreview(question, 80) } : {}) },
          quote: { text: "", context: turnEl ? asTurnText(turnEl) : "" },
          question,
          keep: false,
        });
      }
      setDraft("");
    } catch (failure) {
      setError(asErrMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  const newThread = () => {
    setSelectedId("");
    setDraft("");
    setError("");
  };
  const keepThread = async () => {
    if (!selected) return;
    try {
      await store.keepThread(selected.id);
    } catch (failure) {
      setError(asErrMessage(failure));
    }
  };
  const removeThread = async () => {
    if (!selected) return;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("删除这条题外话？")) return;
    try {
      await store.remove(selected.id);
      setSelectedId("");
    } catch (failure) {
      setError(asErrMessage(failure));
    }
  };
  const threadBtns = threads.map((thread) => {
    const q = (thread.rounds && thread.rounds[0] && thread.rounds[0].question) || "题外话";
    return h(
      "button",
      {
        key: thread.id,
        type: "button",
        className: "dsa-panel-tab" + (thread.id === activeId ? " is-active" : ""),
        title: q,
        onClick: () => setSelectedId(thread.id),
      },
      h("span", { className: "dsa-panel-tab-text" }, asPreview(q, 18)),
      h("span", { className: "dsa-panel-life" + (thread.lifecycle === "kept" ? " is-kept" : "") }, thread.lifecycle === "kept" ? "保留" : "临时"),
    );
  });
  return h(
    "div",
    { className: "dsa-panel", "data-dsa-ui": "1" },
    h(
      "div",
      { className: "dsa-panel-head" },
      h("span", { className: "dsa-panel-title" }, "题外话"),
      h("span", { className: "dsa-panel-count" }, threads.length ? threads.length + " 条" : "临时对话"),
      h("span", { className: "dsa-panel-spacer" }),
      h("button", { type: "button", className: "dsa-btn", onClick: newThread }, "新建"),
    ),
    threads.length > 0 ? h("div", { className: "dsa-panel-tabs" }, threadBtns) : null,
    h(
      "div",
      { className: "dsa-panel-msgs" },
      !selected
        ? h("div", { className: "dsa-panel-empty" }, "新题外话：问一个不写入主会话的问题。默认临时，关闭应用即弃；需要时再「保留」。")
        : (selected.rounds || []).map((round) =>
            h(
              "div",
              { className: "dsa-panel-round", key: round.id },
              h("div", { className: "dsa-panel-q" }, round.question),
              h(
                "div",
                { className: "dsa-panel-a" + (round.state === "thinking" ? " is-muted" : "") },
                round.state === "thinking" ? "正在思考…" : round.answer || (round.error ? "（" + round.error + "）" : ""),
              ),
            ),
          ),
      error ? h("div", { className: "dsa-error" }, error) : null,
    ),
    h(
      "div",
      { className: "dsa-panel-composer" },
      h("textarea", {
        className: "dsa-input",
        value: draft,
        placeholder: selected ? "在这个旁支里继续追问…（⌘/Ctrl+Enter 发送）" : "问一个不写入主会话的问题…",
        onChange: (event) => setDraft(event.target.value),
        onKeyDown: (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            send();
          }
        },
      }),
      h(
        "div",
        { className: "dsa-panel-actions" },
        h("button", { type: "button", className: "dsa-btn", disabled: busy || thinking || !draft.trim(), onClick: send }, thinking ? "回答中…" : busy ? "发送中…" : "发送"),
        selected && selected.lifecycle !== "kept"
          ? h("button", { type: "button", className: "dsa-btn", onClick: keepThread }, "保留")
          : null,
        selected ? h("button", { type: "button", className: "dsa-btn dsa-btn-danger", onClick: removeThread }, "删除") : null,
        h("span", { className: "dsa-panel-spacer" }),
        h("span", { className: "dsa-panel-hint" }, selected ? (selected.lifecycle === "kept" ? "已保留到 sidecar" : "临时：关闭应用即弃") : "临时"),
      ),
    ),
  );
}

function AsideMenuEntry(props) {
  const sessionId = props && props.sessionId;
  return h(
    "button",
    {
      type: "button",
      className: "dsa-menu-item",
      onClick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (sessionId) asOpenAsidePanel(asPanelContext, sessionId);
      },
    },
    "题外话 / 旁支",
  );
}

function applyAsidePanel(ctx) {
  if (typeof document === "undefined") return;
  asPanelContext = ctx;
  const slots = ctx.get("slots");
  if (!slots) return;
  const registerTabs = (tabs) => {
    if (!tabs || typeof tabs.register !== "function") return;
    tabs.register({
      id: ASIDE_PANEL_ID,
      kind: ASIDE_PANEL_KIND,
      title: () => "题外话",
      guide: [{ id: "aside", order: 60, title: () => "题外话", description: () => "独立旁支对话（临时）" }],
    });
  };
  try {
    const tabs = ctx.get("sidebarRightTabs");
    if (tabs) registerTabs(tabs);
    else if (typeof ctx.inject === "function") ctx.inject(["sidebarRightTabs"], (scope) => registerTabs(scope.sidebarRightTabs));
  } catch {
    /* 侧栏不可用时仅保留便签 */
  }
  try {
    slots.inject("sidebar.right.pane.tab", () =>
      slots.register(
        {
          name: "sidebar.right.pane.tab",
          key: ASIDE_PANEL_ID,
          inject: (sessionId) => ({ sessionId, store: asStoreFor(sessionId) }),
        },
        AsidePanel,
      ),
    );
  } catch {
    /* 忽略 */
  }
  try {
    slots.inject("sidebar.workspaces.session.menu.item", () =>
      slots.register({ name: "sidebar.workspaces.session.menu.item", id: "science-aside-menu", order: 60 }, AsideMenuEntry),
    );
  } catch {
    /* 忽略 */
  }
  // ⌘⇧S / Ctrl+Shift+S：打开当前会话的题外话面板
  try {
    const shortcuts = ctx.get("shortcuts");
    if (shortcuts && typeof shortcuts.register === "function") {
      const defaults = {};
      // 不声明 web:linux：Web/Linux 的默认键位白名单不含 ⌘⇧S，声明它会让 register()
      // 在所有平台抛 "Unsupported Web shortcut"（旧版这里带了 web:linux，快捷键其实从未生效）。
      for (const profile of ["desktop:macos", "desktop:windows", "desktop:linux", "web:macos", "web:windows"]) {
        defaults[profile] = { code: "KeyS", modifiers: ["primary", "shift"] };
      }
      const disposer = shortcuts.register({
        id: "aside.open",
        label: () => "题外话 / 旁支",
        aliases: ["side chat", "aside", "题外话"],
        defaults,
        regions: ["page"],
        modals: [],
        resolve: () => {
          const sessionId = asCurrentSessionId();
          if (!sessionId) return { status: "blocked", reason: "没有打开的会话" };
          return { status: "handled", run: () => asOpenAsidePanel(ctx, sessionId) };
        },
      });
      if (typeof ctx.effect === "function" && typeof disposer === "function") ctx.effect(() => disposer);
    }
  } catch {
    /* 快捷键服务不可用时不影响功能 */
  }
}

asTest.asOpenAsidePanel = asOpenAsidePanel;
