// dsh-science「找到项目」—— 左侧栏「更多」下方的一行动作（DOM 注入）
//
// 场景：左侧栏很长时，当前会话可能被滚到视野之外；用户想「找回」它。
// 点击按钮后由 sidebar.js 的 sbFindSessionApi 在侧栏定位当前会话的出现位置：
//
//   最近 → 置顶（项目已置顶且会话可见时）→ 工作区
//
// 每次点击前进一栏（自动展开置顶 section / 祖先与所属工作区分组 / 收起为 rail 的侧栏 /
// 清掉搜索 query），把目标行滚到侧栏中段中央并播放高亮脉冲；连续点击即在三栏之间轮转。
//
// 位置：DSH 侧栏的 panelList（插件 / 自动化任务 / 更多）不是 slot，且「更多」之后没有可
// 注册的挂载点，所以用 DOM 注入把这一行**追加到 panelList 末尾**（即「更多」正下方、工作区
// 列表上方），并复用该区域原生的行高/内边距/rail 收起样式。定位逻辑与高亮样式在 sidebar.js。

const FIND_NAV_CSS = `
.dshsci-find-nav{box-sizing:border-box;display:flex;align-items:center;gap:8px;min-height:36px;margin:0 2px;padding:7px 8px;border:0;border-radius:var(--dsw-radius-md,8px);background:0 0;color:var(--dsw-alias-label-primary);font:inherit;line-height:22px;text-align:left;cursor:pointer;-webkit-appearance:none;appearance:none}
.dshsci-find-nav:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshsci-find-nav:active{color:var(--dsw-alias-label-primary)}
.dshsci-find-nav:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))}
.dshsci-find-nav[aria-busy="true"]{opacity:.55;pointer-events:none}
.dshsci-find-nav-glyph{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px;color:var(--dsw-alias-label-secondary)}
.dshsci-find-nav-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-find-nav-spinner{display:none;flex:none;width:12px;height:12px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-top-color:var(--dsw-alias-label-secondary);animation:dshsci-find-spin .8s linear infinite}
.dshsci-find-nav[aria-busy="true"] .dshsci-find-nav-spinner{display:inline-block}
@keyframes dshsci-find-spin{to{transform:rotate(360deg)}}
/* 侧栏收起成 rail（根元素带 *_collapsed）时，与原生面板行一致：只留 36px 图标按钮。 */
[class*="_collapsed"] .dshsci-find-nav{width:36px;height:36px;min-height:36px;justify-content:center;margin:0;padding:0}
[class*="_collapsed"] .dshsci-find-nav-title,[class*="_collapsed"] .dshsci-find-nav-spinner{display:none!important}
@media (prefers-reduced-motion:reduce){.dshsci-find-nav-spinner{animation:none}}
`

// panelList 不是 slot：定位「插件/自动化任务/更多」所在的容器，把行追加到其末尾。
const FIND_NAV_LIST_SEL = '[class*="_panelList"]'
const FIND_NAV_CLASS = "dshsci-find-nav"
const FIND_NAV_LABEL = "找到项目"
const FIND_NAV_HINT = "在左侧栏定位当前会话：最近 → 置顶 → 工作区（连续点击轮转）"

// 注入后的行与状态：模块级持有，插件卸载时移除（client-modules 也会随 effect 清理）。
let findNavEl = null
let findNavCtx = null
let findNavBusy = false
let findNavObserver = null
let findNavTimer = 0

function findNavInjectCss() {
  if (typeof document === "undefined") return
  const tagId = "dsh-science/find-session.css"
  if (document.querySelector('style[data-plugin-css="' + tagId + '"]') !== null) return
  const tag = document.createElement("style")
  tag.dataset.plugin = "dsh-science"
  tag.dataset.pluginCss = tagId
  tag.textContent = FIND_NAV_CSS
  document.head.appendChild(tag)
}

/** 从候选 id 里按优先级挑第一个非空值（纯函数，供单测）：主对话 reference → 对话 DOM → 侧栏选中行。 */
function fsPickSessionId(sources) {
  const list = [sources && sources.mainReference, sources && sources.conversation, sources && sources.selectedRow]
  for (const id of list) {
    if (id !== undefined && id !== null && String(id) !== "") return String(id)
  }
  return ""
}

/** 读当前主对话的 sessionId：优先 uiWorkspace.mainReference，其次对话 DOM，最后侧栏选中行。 */
function findNavReadSessionId(ctx) {
  const sources = { mainReference: "", conversation: "", selectedRow: "" }
  try {
    const ui = typeof ctx.get === "function" ? ctx.get("uiWorkspace") : undefined
    const reference = ui && ui.mainReference
    if (reference && reference.sessionId) sources.mainReference = String(reference.sessionId)
  } catch { /* ignore */ }
  try {
    const el = document.querySelector('[data-conversation-region="chat"][data-conversation-session]')
      || document.querySelector("[data-conversation-session]")
    if (el !== null) sources.conversation = String(el.getAttribute("data-conversation-session") || "")
  } catch { /* ignore */ }
  try {
    const row = document.querySelector('[data-row-key^="session:"][aria-selected="true"]')
    if (row !== null) sources.selectedRow = String(row.getAttribute("data-row-key") || "").slice("session:".length)
  } catch { /* ignore */ }
  return fsPickSessionId(sources)
}

/** 团队子会话在侧栏里没有自己的行：解析父会话 id，让它按父会话定位。 */
function findNavParentSessionId(ctx, sessionId) {
  try {
    const sessions = typeof ctx.get === "function" ? ctx.get("sessions") : undefined
    if (!sessions || typeof sessions.binding !== "function") return ""
    const binding = sessions.binding(sessionId)
    const snapshot = binding && binding.session && typeof binding.session.getSnapshot === "function" ? binding.session.getSnapshot() : undefined
    const address = snapshot && snapshot.subagent && snapshot.subagent.address
    const parent = address && address.parentSessionId
    return parent ? String(parent) : ""
  } catch {
    return ""
  }
}

const findNavIcon = () => '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><circle cx="8" cy="8" r="4.6"/><path d="M8 1.4V3.3M8 12.7v1.9M1.4 8h1.9M12.7 8h1.9"/></svg>'

function findNavBuild() {
  const button = document.createElement("button")
  button.type = "button"
  button.className = FIND_NAV_CLASS
  button.setAttribute("data-dshsci-act", "find-session")
  button.setAttribute("aria-label", FIND_NAV_LABEL)
  button.setAttribute("title", FIND_NAV_HINT)
  button.innerHTML = '<span class="dshsci-find-nav-glyph">' + findNavIcon() + "</span>"
    + '<span class="dshsci-find-nav-title">' + FIND_NAV_LABEL + "</span>"
    + '<span class="dshsci-find-nav-spinner" aria-hidden="true"></span>'
  button.addEventListener("click", (event) => {
    event.preventDefault()
    event.stopPropagation()
    void findNavRun()
  })
  return button
}

const findNavSetBusy = (busy) => {
  if (!findNavEl) return
  if (busy) findNavEl.setAttribute("aria-busy", "true")
  else findNavEl.removeAttribute("aria-busy")
}

async function findNavRun() {
  if (findNavBusy || !findNavCtx) return
  const api = sbFindSessionApi
  if (!api || typeof api.locateNext !== "function") return
  const currentSessionId = findNavReadSessionId(findNavCtx)
  if (!currentSessionId) {
    api.notify("当前没有打开的会话，无法定位", true)
    return
  }
  const parentSessionId = findNavParentSessionId(findNavCtx, currentSessionId)
  const targetSessionId = parentSessionId || currentSessionId
  findNavBusy = true
  findNavSetBusy(true)
  try {
    const result = await api.locateNext(targetSessionId)
    if (result && result.ok) {
      const message = result.kind === "project"
        ? "已定位到" + result.label
        : "已定位到「" + result.label + "」"
      api.notify(parentSessionId ? message + "（团队子会话按父会话定位）" : message)
    } else {
      api.notify((result && result.error) || "未在左侧栏找到当前会话", true)
    }
  } catch (error) {
    api.notify("定位失败：" + String(error && error.message ? error.message : error), true)
  } finally {
    findNavBusy = false
    findNavSetBusy(false)
  }
}

// 「找到项目」下方追加的其它行动作（如「全局搜索」）：[{ id, build(): HTMLElement, el? }]。
// 由 findNavMount 与「找到项目」行一起挂到 panelList 末尾，顺序 = 注册顺序。
const findNavExtras = []

/**
 * 追加一行到「找到项目」下方（同一处 panelList 注入，复用同一套行样式）。
 * @param {{id: string, build: () => HTMLElement}} extra
 * @returns {() => void} 移除该行的清理函数
 */
function findNavRegisterExtra(extra) {
  if (!extra || typeof extra.build !== "function") return () => {}
  // 同 id 重复注册（插件被重复 apply 而旧行未清理）时替换旧行，避免出现两行一样的入口。
  const existing = extra.id ? findNavExtras.findIndex((item) => item.id === extra.id) : -1
  if (existing >= 0) {
    const old = findNavExtras[existing]
    findNavExtras.splice(existing, 1)
    if (old.el) {
      old.el.remove()
      old.el = null
    }
  }
  findNavExtras.push(extra)
  findNavMount()
  return () => {
    const at = findNavExtras.indexOf(extra)
    if (at >= 0) findNavExtras.splice(at, 1)
    if (extra.el) {
      extra.el.remove()
      extra.el = null
    }
  }
}

/** 把按钮挂到 panelList 末尾（「更多」正下方），再按注册顺序挂追加行。找不到容器（侧栏未渲染）时返回 false。 */
function findNavMount() {
  if (typeof document === "undefined") return false
  const list = document.querySelector(FIND_NAV_LIST_SEL)
  if (list === null) return false
  if (findNavEl === null) findNavEl = findNavBuild()
  const extras = []
  for (const extra of findNavExtras) {
    try {
      extras.push(extra.el || (extra.el = extra.build()))
    } catch {
      /* 坏掉的追加行跳过，不能连带「找到项目」行挂不上 */
    }
  }
  // 期望的尾部顺序：…原生行 → 找到项目 → 追加行（按注册顺序）。先保证「找到项目」后面
  // 没有原生行插进来、且紧跟第一行追加行；再逐行校正追加行。位置都正确时不产生任何 DOM
  // 变更 —— 否则注入节点自己的变更会反复触发 MutationObserver（observer → mount → 变更 → …）。
  const tail = extras.length ? extras[extras.length - 1] : findNavEl
  const tailOk = findNavEl.nextElementSibling === (extras[0] || null) && list.lastElementChild === tail
  if (findNavEl.parentElement !== list || !tailOk) list.appendChild(findNavEl)
  let prev = findNavEl
  for (const el of extras) {
    if (el.parentElement !== list || el.previousElementSibling !== prev) list.insertBefore(el, prev.nextElementSibling)
    prev = el
  }
  return true
}

/**
 * 侧栏「更多」下方的一行动作：注入样式、挂载按钮，并在 React 重渲染掉注入节点后
 * 自动补回（MutationObserver + 1s 轮询兜底）。
 */
function applyFindSession(ctx) {
  if (!ctx) return
  if (typeof document === "undefined") return
  findNavCtx = ctx
  findNavInjectCss()
  findNavMount()

  try {
    findNavObserver = new MutationObserver(() => { findNavMount() })
    findNavObserver.observe(document.body, { childList: true, subtree: true })
  } catch { findNavObserver = null }
  findNavTimer = setInterval(() => { findNavMount() }, 1000)

  const cleanup = () => {
    if (findNavObserver) { findNavObserver.disconnect(); findNavObserver = null }
    if (findNavTimer) { clearInterval(findNavTimer); findNavTimer = 0 }
    if (findNavEl) { findNavEl.remove(); findNavEl = null }
    findNavCtx = null
    const tag = document.querySelector('style[data-plugin-css="dsh-science/find-session.css"]')
    if (tag) tag.remove()
  }
  try {
    if (typeof ctx.effect === "function") ctx.effect(() => cleanup)
    else if (typeof ctx.on === "function") ctx.on("dispose", cleanup)
  } catch { /* ignore */ }
}

// 供 test/sidebar-client.test.mjs 断言按钮位置 / 当前会话解析的纯数据。
const findSessionTest = {
  panelListSelector: FIND_NAV_LIST_SEL,
  navClass: FIND_NAV_CLASS,
  label: FIND_NAV_LABEL,
  hook: "find-session",
  pickSessionId: fsPickSessionId,
  // 追加行（「全局搜索」）的挂载契约：mount 必须幂等（位置正确时零 DOM 变更），
  // 否则注入节点自己的变更会反复触发 MutationObserver。
  findNavMount,
  findNavRegisterExtra,
}
