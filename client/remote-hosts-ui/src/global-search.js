// dsh-science 全局搜索 —— ⌘⇧K 命令面板式浮层（shell.overlay）+ 侧栏「全局搜索」行
//
// 场景：项目 / 会话 / 题外话越来越多时，「刚才那个会话在哪」「那个项目叫什么」
// 靠肉眼在左侧栏里翻很慢。全局搜索提供一个随处可开的浮层，输入即筛：
//
//   项目（侧栏工作区，含置顶）  → 定位：左侧栏滚到该项目行并高亮
//   会话（标题 / 所属项目 / cwd）→ 打开该会话，并在左侧栏定位高亮
//   会话内容（宿主全文检索）    → 打开该会话（命中片段显示在结果副标题）
//   题外话主题（旁支线程）      → 打开所属会话、定位到对应轮次，并打开右侧旁支面板
//
// 入口：
//   · 快捷键 ⌘⇧K / Ctrl+Shift+K（ctx.get("shortcuts")；⌘K 已被原生「搜索会话」占用，
//     注册时若与其它命令的默认键位冲突会抛错，这里吞掉并降级为只有侧栏入口）；
//   · 左侧栏「更多」下方的「全局搜索」行（DOM 注入，复用「找到项目」行的样式，
//     经 find-session.js 的 findNavRegisterExtra 追加到同一处）。
//
// 数据全部来自浏览器侧已有的服务快照，不新增宿主路由（改完只需刷新页面）：
//   ctx.get("workspaces").list.getSnapshot()   项目（workspaceId / path / title / sessionIds）
//   ctx.get("sessions").list.getSnapshot()     会话（ids / byId: displayTitle / updatedAt / cwd …）
//   ctx.get("sessions").search(query, signal)  宿主侧会话内容检索（与原生「搜索会话」同一 RPC）
//   题外话：asSummary + asStoreFor(sessionId).ensureLoaded()（宿主 /dsh-science/aside/list）
//
// 浮层注册在 shell.overlay（框架级浮层槽，list 类型）：关闭时组件返回 null，
// 不占位、不拦点击；打开时根节点是遮罩（该槽的直接子节点自动 pointer-events:auto）。
// 定位 / 打开动作复用 sidebar.js 的 sbFindSessionApi（locateWorkspace / openSession /
// locateNext）与 aside-tree.js 的 asLocateThread、aside-panel.js 的 asOpenAsidePanel。

const GS_NS = "dsh-science.search"
const GS_OVERLAY_ID = "science-global-search"
const GS_SHORTCUT_ID = "science.search"
const GS_MODAL = "science-search"
const GS_CSS_ID = "dsh-science/global-search.css"
const GS_SCOPES = ["all", "project", "session", "topic"]
const GS_LIMIT = { project: 6, session: 8, content: 6, topic: 6 }
const GS_CONTENT_DEBOUNCE_MS = 220
const GS_TOPIC_CONCURRENCY = 4
// 默认键位只声明 5 个 profile，**故意不含 web:linux**：DSH 的快捷键注册会检查所有声明的
// profile，Web/Linux 的可编辑默认键位白名单里没有 ⌘⇧K（只放行 ⌘/ ⌘⇧, ⌘⇧.），
// 一旦声明 web:linux，register() 会在**所有平台**抛 "Unsupported Web shortcut"。
const GS_PROFILES = ["desktop:macos", "desktop:windows", "desktop:linux", "web:macos", "web:windows"]
const GS_NO_CONTENT = { status: "idle", key: "", items: [], hasMore: false }

// 文案走宿主 locale 服务（zh / en 两个基线语言），服务不可用时退回内置 zh。
const GS_DICT = {
  zh: {
    title: "全局搜索",
    nav: "全局搜索",
    navHint: "搜索项目、会话与题外话",
    placeholder: "搜索项目、会话、题外话…",
    "scope.all": "全部",
    "scope.project": "项目",
    "scope.session": "会话",
    "scope.topic": "题外话",
    "group.project": "项目",
    "group.session": "会话",
    "group.content": "会话内容",
    "group.topic": "题外话主题",
    empty: "没有匹配的结果",
    loading: "搜索中…",
    truncated: "结果较多，请细化关键词",
    contentUnavailable: "内容检索不可用",
    moreCount: "还有 {count} 项",
    pinned: "已置顶",
    running: "运行中",
    kept: "保留",
    ephemeral: "临时",
    sessions: "{count} 个会话",
    turn: "第 {turn} 轮",
    "hint.navigate": "↑↓ 选择",
    "hint.open": "Enter 打开",
    "hint.scope": "Tab 切换范围",
    "hint.close": "Esc 关闭",
    "toast.project": "已定位到项目「{title}」",
    "toast.notFound": "未在左侧栏找到该项目",
    "toast.unavailable": "侧栏增强未就绪，无法定位",
  },
  en: {
    title: "Global search",
    nav: "Global search",
    navHint: "Search projects, sessions and side topics",
    placeholder: "Search projects, sessions, side topics…",
    "scope.all": "All",
    "scope.project": "Projects",
    "scope.session": "Sessions",
    "scope.topic": "Side topics",
    "group.project": "Projects",
    "group.session": "Sessions",
    "group.content": "Session content",
    "group.topic": "Side topics",
    empty: "No matches",
    loading: "Searching…",
    truncated: "Many results; narrow the query",
    contentUnavailable: "Content search unavailable",
    moreCount: "{count} more",
    pinned: "Pinned",
    running: "Running",
    kept: "Kept",
    ephemeral: "Temporary",
    sessions: "{count} sessions",
    turn: "Turn {turn}",
    "hint.navigate": "↑↓ select",
    "hint.open": "Enter open",
    "hint.scope": "Tab switch scope",
    "hint.close": "Esc close",
    "toast.project": "Located project “{title}”",
    "toast.notFound": "Project not found in the sidebar",
    "toast.unavailable": "Sidebar enhancement is not ready",
  },
}

/** 模板占位替换（locale 服务与内置回退共用）。 */
function gsFormat(template, params) {
  const text = String(template === undefined || template === null ? "" : template)
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
}

/** 生成翻译函数：优先 locale.bind(GS_NS)，失败退回内置 zh 词典。 */
function gsMakeT(locale) {
  if (locale && typeof locale.bind === "function") {
    try {
      const bound = locale.bind(GS_NS)
      if (typeof bound === "function") {
        return (key, params) => {
          try {
            const value = bound(key, params)
            // 命名空间没注册 / 查不到时宿主会直接回显 key：把它当未命中，退回内置 zh。
            if (typeof value === "string" && value !== "" && value !== key) return value
          } catch {
            /* 落到内置词典 */
          }
          return gsFormat(GS_DICT.zh[key] || key, params)
        }
      }
    } catch {
      /* 落到内置词典 */
    }
  }
  return (key, params) => gsFormat(GS_DICT.zh[key] || key, params)
}

let gsT = gsMakeT(null)

// ── 纯函数（无 DOM / 无服务依赖；供 test/global-search.test.mjs 断言）──────────

/** 查询串 → 小写词数组（空白分隔）。 */
function gsTerms(query) {
  return String(query === undefined || query === null ? "" : query)
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => term !== "")
}

/**
 * 单个词对一段文本的匹配分：0 = 不匹配。
 * 前缀 100 > 词边界后的子串 80 > 普通子串 60 > 模糊子序列（按顺序命中所有字符）10~40。
 */
function gsScoreTerm(term, text) {
  const needle = String(term || "")
  const hay = String(text === undefined || text === null ? "" : text).toLowerCase()
  if (!needle || !hay) return 0
  const at = hay.indexOf(needle)
  if (at === 0) return 100
  if (at > 0) return /[\s/\-_.·、,，]/.test(hay[at - 1]) ? 80 : 60
  if (needle.length < 2) return 0
  let cursor = 0
  let last = -1
  let gaps = 0
  for (let i = 0; i < hay.length && cursor < needle.length; i += 1) {
    if (hay[i] !== needle[cursor]) continue
    if (last >= 0) gaps += i - last - 1
    last = i
    cursor += 1
  }
  if (cursor < needle.length) return 0
  return Math.max(10, 40 - Math.min(30, gaps))
}

/**
 * 多词匹配：每个词都要在某个字段里命中（AND），总分是各词最高分之和。
 * fields 元素可以是字符串或 [文本, 权重]。
 */
function gsScore(terms, fields) {
  if (!Array.isArray(terms) || terms.length === 0) return 0
  let total = 0
  for (const term of terms) {
    let best = 0
    for (const field of fields || []) {
      const text = Array.isArray(field) ? field[0] : field
      const weight = Array.isArray(field) ? Number(field[1]) || 1 : 1
      const score = gsScoreTerm(term, text) * weight
      if (score > best) best = score
    }
    if (best <= 0) return 0
    total += best
  }
  return total
}

/** 把文本按命中片段切成 [{text, hit}]（大小写不敏感；用于高亮渲染，不拼 HTML）。 */
function gsSplitHighlight(text, terms) {
  const value = String(text === undefined || text === null ? "" : text)
  const needles = (Array.isArray(terms) ? terms : []).filter((term) => typeof term === "string" && term !== "")
  if (value === "" || needles.length === 0) return [{ text: value, hit: false }]
  const lower = value.toLowerCase()
  const out = []
  let i = 0
  while (i < value.length) {
    let best = -1
    let bestLen = 0
    for (const needle of needles) {
      const at = lower.indexOf(needle, i)
      if (at < 0) continue
      if (best < 0 || at < best || (at === best && needle.length > bestLen)) {
        best = at
        bestLen = needle.length
      }
    }
    if (best < 0) {
      out.push({ text: value.slice(i), hit: false })
      break
    }
    if (best > i) out.push({ text: value.slice(i, best), hit: false })
    out.push({ text: value.slice(best, best + bestLen), hit: true })
    i = best + bestLen
  }
  return out
}

/** 键盘导航：把下标夹在 [0, length) 内。 */
function gsClampIndex(index, length) {
  const size = Number(length) || 0
  if (size <= 0) return 0
  const value = Number(index)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(size - 1, Math.floor(value)))
}

/** 键盘导航：在列表里前进 / 后退一步（循环）。 */
function gsStep(index, length, delta) {
  const size = Number(length) || 0
  if (size <= 0) return 0
  const current = gsClampIndex(index, size)
  return (((current + (Number(delta) || 0)) % size) + size) % size
}

/** 范围切换：Tab / Shift+Tab 在 GS_SCOPES 里循环。 */
function gsNextScope(scope, delta) {
  const at = GS_SCOPES.indexOf(scope)
  const start = at < 0 ? 0 : at
  return GS_SCOPES[(((start + (Number(delta) || 0)) % GS_SCOPES.length) + GS_SCOPES.length) % GS_SCOPES.length]
}

/** 宿主内容检索的最低长度（按码点计：中文 2 个字、英文 2 个字符起）。 */
function gsShouldSearchContent(query) {
  return Array.from(String(query === undefined || query === null ? "" : query).trim()).length >= 2
}

/** 简单并发池：最多 limit 个 worker 同时跑，返回全部结果（失败项为 undefined）。 */
function gsPool(items, limit, worker) {
  const list = Array.isArray(items) ? items.slice() : []
  const size = Math.max(1, Number(limit) || 1)
  const results = new Array(list.length)
  let cursor = 0
  const run = async () => {
    while (cursor < list.length) {
      const index = cursor
      cursor += 1
      try {
        results[index] = await worker(list[index], index)
      } catch {
        results[index] = undefined
      }
    }
  }
  const lanes = []
  for (let i = 0; i < Math.min(size, list.length); i += 1) lanes.push(run())
  return Promise.all(lanes).then(() => results)
}

/** 项目候选：侧栏工作区快照 → {id,title,path,pinned,count,running,lastActive}。 */
function gsBuildProjects(workspaces, sessionsById, pinnedIds) {
  const pins = new Set((Array.isArray(pinnedIds) ? pinnedIds : []).map((id) => String(id)))
  const out = []
  for (const ws of Array.isArray(workspaces) ? workspaces : []) {
    if (!ws || ws.workspaceId === undefined || ws.workspaceId === null || String(ws.workspaceId) === "") continue
    const stats = sbSessionStats(ws, sessionsById)
    out.push({
      id: String(ws.workspaceId),
      title: String(ws.title || ws.workspaceId),
      path: String(ws.path || ""),
      pinned: pins.has(String(ws.workspaceId)),
      count: stats.count,
      running: stats.running,
      lastActive: stats.lastActive,
    })
  }
  return out
}

/**
 * 会话候选：会话列表快照 + 工作区归属。
 * rows 排除空白草稿 / 子代理 / 已归档（与侧栏「最近」一致）；byId 保留全部非空白、非归档
 * 会话（含子代理），供内容检索命中时取标题。
 */
function gsBuildSessions(snapshot, workspaces) {
  const byId = (snapshot && snapshot.sessionsById) || {}
  const ids = (snapshot && snapshot.sessionIds) || []
  const archived = new Set((snapshot && snapshot.archivedSessionIds) || [])
  const owner = new Map()
  for (const ws of Array.isArray(workspaces) ? workspaces : []) {
    for (const id of (ws && Array.isArray(ws.sessionIds) ? ws.sessionIds : [])) if (!owner.has(id)) owner.set(id, ws)
  }
  const rows = []
  const all = new Map()
  for (const id of ids) {
    const summary = byId[id]
    if (!summary || summary.blank || archived.has(id)) continue
    const ws = owner.get(id)
    const row = {
      id: String(id),
      title: String(summary.displayTitle || summary.title || id),
      project: ws ? String(ws.title || "") : "",
      cwd: String(summary.cwd || ""),
      updatedAt: Number(summary.updatedAt) || 0,
      running: Boolean(summary.running),
      subagent: summary.origin === "subagent",
    }
    all.set(row.id, row)
    if (!row.subagent) rows.push(row)
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt || (a.title < b.title ? -1 : 1))
  return { rows, byId: all }
}

/** 题外话候选：summary 行 → 每会话 store 的线程 → {sessionId, threadId, thread, question, haystack…}。 */
function gsBuildTopics(rows) {
  const out = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const sessionId = String((row && row.sessionId) || "")
    if (!sessionId) continue
    const store = asStoreFor(sessionId)
    if (!store || store.phase !== "ready") continue
    for (const thread of store.threads || []) {
      const rounds = Array.isArray(thread.rounds) ? thread.rounds : []
      const latest = asLatestRound(thread)
      const quote = (thread.quote && thread.quote.text) || ""
      const question = (latest && latest.question) || quote || "题外话"
      const anchorTurn = String((thread.anchor && thread.anchor.turn) || "")
      out.push({
        sessionId,
        threadId: String(thread.id || ""),
        thread,
        // anchor.turn 缺省时宿主会写成 "0"：那不是真实轮次，别在界面上显示「第 0 轮」。
        turn: anchorTurn === "0" ? "" : anchorTurn,
        question: String(question),
        haystack: rounds.map((round) => (round.question || "") + " " + (round.answer || "")).join(" ") + " " + quote,
        lifecycle: thread.lifecycle === "kept" ? "kept" : "ephemeral",
        updatedAt: Date.parse(thread.updatedAt || thread.createdAt || "") || 0,
      })
    }
  }
  return out
}

function gsProjectItem(project, score) {
  return {
    kind: "project",
    id: project.id,
    title: project.title,
    path: project.path,
    pinned: project.pinned,
    count: project.count,
    running: project.running,
    lastActive: project.lastActive,
    score: score || 0,
  }
}

function gsSessionItem(row, score, snippet, contentOnly) {
  return {
    kind: contentOnly ? "content" : "session",
    id: row.id,
    title: row.title,
    project: row.project,
    cwd: row.cwd,
    updatedAt: row.updatedAt,
    running: row.running,
    snippet: snippet || "",
    score: score || 0,
  }
}

/** 项目排序：空查询 = 置顶优先 + 最近活跃（快速切换）；有查询 = 相关度 → 置顶 → 最近活跃。 */
function gsRankProjects(terms, projects, limit) {
  const list = Array.isArray(projects) ? projects : []
  const size = Number(limit) || GS_LIMIT.project
  if (!Array.isArray(terms) || terms.length === 0) {
    return list
      .slice()
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActive - a.lastActive || (a.title < b.title ? -1 : 1))
      .slice(0, size)
      .map((project) => gsProjectItem(project, 0))
  }
  const scored = []
  for (const project of list) {
    const score = gsScore(terms, [[project.title, 1], [project.path, 0.6]])
    if (score > 0) scored.push({ project, score })
  }
  scored.sort((a, b) => b.score - a.score || Number(b.project.pinned) - Number(a.project.pinned)
    || b.project.lastActive - a.project.lastActive || (a.project.title < b.project.title ? -1 : 1))
  return scored.slice(0, size).map((entry) => gsProjectItem(entry.project, entry.score))
}

/** 会话排序：空查询 = 最近活跃；有查询 = 相关度（标题 > 所属项目 > cwd）→ 最近活跃。 */
function gsRankSessions(terms, sessions, limit) {
  const list = Array.isArray(sessions) ? sessions : []
  const size = Number(limit) || GS_LIMIT.session
  if (!Array.isArray(terms) || terms.length === 0) return list.slice(0, size).map((row) => gsSessionItem(row, 0))
  const scored = []
  for (const row of list) {
    const score = gsScore(terms, [[row.title, 1], [row.project, 0.5], [row.cwd, 0.4]])
    if (score > 0) scored.push({ row, score })
  }
  scored.sort((a, b) => b.score - a.score || b.row.updatedAt - a.row.updatedAt || (a.row.title < b.row.title ? -1 : 1))
  return scored.slice(0, size).map((entry) => gsSessionItem(entry.row, entry.score))
}

/** 题外话排序：空查询 = 最近更新；有查询 = 相关度（问题 > 回答/引用 > 所属会话标题）→ 最近更新。 */
function gsRankTopics(terms, topics, limit, sessionTitleOf) {
  const list = Array.isArray(topics) ? topics : []
  const size = Number(limit) || GS_LIMIT.topic
  const titleOf = typeof sessionTitleOf === "function" ? sessionTitleOf : () => ""
  const item = (topic, score) => ({
    kind: "topic",
    id: topic.threadId,
    sessionId: topic.sessionId,
    thread: topic.thread,
    title: topic.question,
    sessionTitle: String(titleOf(topic.sessionId) || ""),
    turn: topic.turn,
    lifecycle: topic.lifecycle,
    updatedAt: topic.updatedAt,
    score: score || 0,
  })
  if (!Array.isArray(terms) || terms.length === 0) {
    return list.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, size).map((topic) => item(topic, 0))
  }
  const scored = []
  for (const topic of list) {
    const score = gsScore(terms, [[topic.question, 1], [topic.haystack, 0.6], [titleOf(topic.sessionId), 0.5]])
    if (score > 0) scored.push({ topic, score })
  }
  scored.sort((a, b) => b.score - a.score || b.topic.updatedAt - a.topic.updatedAt)
  return scored.slice(0, size).map((entry) => item(entry.topic, entry.score))
}

/**
 * 把候选数据按范围（scope）拼成结果分组：
 *   project / session（标题命中，可带内容片段）/ content（只在内容里命中）/ topic。
 * content 只有在检索结果与当前查询一致时才合并，避免上一个查询的慢结果串进来。
 */
function gsBuildGroups(terms, scope, base, topics, content) {
  const groups = []
  const data = base || { projects: [], sessions: [], byId: new Map() }
  // 鸭子类型而不是 instanceof：base 可能来自别的 realm（iframe / 测试沙箱）。
  const byId = data.byId && typeof data.byId.get === "function" ? data.byId : new Map()
  const want = (kind) => scope === "all" || scope === kind
  const searching = Array.isArray(terms) && terms.length > 0
  const key = searching ? terms.join(" ") : ""
  if (want("project")) {
    const all = gsRankProjects(terms, data.projects, Number.POSITIVE_INFINITY)
    const items = all.slice(0, GS_LIMIT.project)
    if (items.length) groups.push({ kind: "project", items, total: all.length })
  }
  if (want("session")) {
    const all = gsRankSessions(terms, data.sessions, Number.POSITIVE_INFINITY)
    const items = all.slice(0, GS_LIMIT.session)
    const known = new Map(items.map((item) => [item.id, item]))
    const extra = []
    if (searching && content && content.status === "ready" && content.key === key) {
      for (const hit of Array.isArray(content.items) ? content.items : []) {
        const row = byId.get(String((hit && hit.sessionId) || ""))
        if (!row) continue
        // 宿主片段已按命中位置截好（≤240 码点），不要再用本地预览二次截断，避免切掉命中词。
        const snippet = String((hit && hit.snippet) || "")
        const item = known.get(row.id)
        if (item) {
          if (!item.snippet) item.snippet = snippet
          continue
        }
        extra.push(gsSessionItem(row, 0, snippet, true))
      }
    }
    if (items.length) groups.push({ kind: "session", items, total: all.length })
    if (extra.length) groups.push({ kind: "content", items: extra.slice(0, GS_LIMIT.content), total: extra.length })
  }
  if (want("topic")) {
    const all = gsRankTopics(terms, topics, Number.POSITIVE_INFINITY, (sessionId) => {
      const row = byId.get(String(sessionId))
      return row ? row.title : ""
    })
    const items = all.slice(0, GS_LIMIT.topic)
    if (items.length) groups.push({ kind: "topic", items, total: all.length })
  }
  return groups
}

/** 分组 → 扁平候选列表（键盘 ↑↓ 在这份列表里移动）。 */
function gsFlatten(groups) {
  const out = []
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const item of (group && Array.isArray(group.items) ? group.items : [])) out.push(item)
  }
  return out
}

// ── 状态与数据源 ────────────────────────────────────────────────────────────

// open / seq：浮层开合与打开序号（快捷键、侧栏行、组件三方共享）。
const gsUi = asMakeStore({ open: false, seq: 0 })
// rev：候选数据（题外话线程）变化时自增，驱动组件重算。
const gsDataStore = asMakeStore({ rev: 0 })
const gsData = { topics: [] }
// 快捷键是否真的注册成功（Web/Linux 白名单与默认键位冲突都会让 register() 抛错）：
// 侧栏行只在成功时显示键位提示，避免「广告一个按不出来的键」。
const gsShortcutState = { registered: false, label: "" }
let gsCtx = null
let gsTopicsLoading = false
let gsTopicsDirty = false
const GS_EMPTY_BASE = { projects: [], sessions: [], byId: new Map() }

function gsOpen() {
  // 已经打开时不重置（seq 变化会让组件清空查询）。
  if (gsUi.open) return
  gsUi.set({ open: true, seq: (gsUi.seq || 0) + 1 })
}

function gsClose() {
  if (gsUi.open) gsUi.set({ open: false })
}

function gsToggle() {
  if (gsUi.open) gsClose()
  else gsOpen()
}

/** 读取工作区 / 会话列表快照（形状与侧栏增强 readData 一致；服务缺失时返回空）。 */
function gsReadSnapshots(ctx) {
  const out = { workspaces: [], sessionsById: {}, sessionIds: [], archivedSessionIds: [] }
  if (!ctx || typeof ctx.get !== "function") return out
  try {
    const ws = ctx.get("workspaces")
    const snapshot = ws && ws.list && typeof ws.list.getSnapshot === "function" ? ws.list.getSnapshot() : null
    if (snapshot && Array.isArray(snapshot.items)) out.workspaces = snapshot.items
    if (snapshot && Array.isArray(snapshot.archivedSessionIds)) out.archivedSessionIds = snapshot.archivedSessionIds
  } catch {
    /* 服务形状不同则退化为空列表 */
  }
  try {
    const ss = ctx.get("sessions")
    const snapshot = ss && ss.list && typeof ss.list.getSnapshot === "function" ? ss.list.getSnapshot() : null
    if (snapshot && snapshot.byId && typeof snapshot.byId === "object") {
      out.sessionsById = snapshot.byId
      out.sessionIds = Array.isArray(snapshot.ids) ? snapshot.ids : Object.keys(snapshot.byId)
    }
  } catch {
    /* 同上 */
  }
  return out
}

function gsPinnedIds() {
  const api = sbFindSessionApi
  if (!api || typeof api.pinnedIds !== "function") return []
  try {
    const ids = api.pinnedIds()
    return Array.isArray(ids) ? ids : []
  } catch {
    return []
  }
}

/** 每次渲染现读快照：项目 / 会话候选永远是最新的。 */
function gsCollect() {
  const snapshot = gsReadSnapshots(gsCtx)
  const sessions = gsBuildSessions(snapshot, snapshot.workspaces)
  return {
    projects: gsBuildProjects(snapshot.workspaces, snapshot.sessionsById, gsPinnedIds()),
    sessions: sessions.rows,
    byId: sessions.byId,
  }
}

/** 载入有题外话的会话的线程（并发受限；store 自带缓存，重复打开不会重复请求）。 */
function gsLoadTopics() {
  if (gsTopicsLoading) {
    // 载入期间 summary 又变了（例如刚刷新完）：结束后再补一轮，最多一轮，不会自激。
    gsTopicsDirty = true
    return
  }
  const rows = (asSummary.sessions || []).filter((row) => row && row.threads > 0)
  const stores = rows.map((row) => asStoreFor(row.sessionId)).filter(Boolean)
  gsTopicsLoading = true
  gsPool(stores, GS_TOPIC_CONCURRENCY, (store) => Promise.resolve().then(() => store.ensureLoaded()))
    .then(() => {
      gsData.topics = gsBuildTopics(rows)
      gsDataStore.set({ rev: gsDataStore.rev + 1 })
    })
    .catch(() => {})
    .finally(() => {
      gsTopicsLoading = false
      if (gsTopicsDirty) {
        gsTopicsDirty = false
        gsLoadTopics()
      }
    })
}

/** 打开浮层时刷新：重读 summary（拿到最新会话 → 线程数）并补载线程。 */
function gsRefresh() {
  gsDataStore.set({ rev: gsDataStore.rev + 1 })
  try {
    if (asSummary.phase !== "loading") asRefreshSummary()
  } catch {
    /* 题外话宿主未加载时忽略 */
  }
  gsLoadTopics()
}

// ── 动作 ────────────────────────────────────────────────────────────────────

function gsNotify(message, isError) {
  const api = sbFindSessionApi
  if (api && typeof api.notify === "function") api.notify(message, isError)
}

/** 选中一条结果：关闭浮层，然后定位 / 打开。 */
function gsActivate(item) {
  const ctx = gsCtx
  gsClose()
  if (!ctx || !item) return
  const api = sbFindSessionApi
  if (item.kind === "project") {
    if (!api || typeof api.locateWorkspace !== "function") {
      gsNotify(gsT("toast.unavailable"), true)
      return
    }
    Promise.resolve()
      .then(() => api.locateWorkspace(item.id))
      // 上一次定位还在进行（findBusy）时不报错：稍等重试一次。
      .then((result) => (result && result.busy
        ? new Promise((resolve) => setTimeout(resolve, 400)).then(() => api.locateWorkspace(item.id))
        : result))
      .then((result) => {
        if (result && result.ok) api.notify(gsT("toast.project", { title: item.title }))
        else if (!(result && result.busy)) api.notify((result && result.error) || gsT("toast.notFound"), true)
      })
      .catch((error) => api.notify(String((error && error.message) || error), true))
    return
  }
  if (item.kind === "session" || item.kind === "content") {
    let opened = false
    if (api && typeof api.openSession === "function") {
      try {
        api.openSession(item.id)
        opened = true
      } catch {
        opened = false
      }
    }
    if (!opened) {
      try {
        const ui = ctx.get("uiWorkspace")
        if (ui && typeof ui.openSession === "function") ui.openSession(item.id)
      } catch {
        /* 导航失败则留在原地 */
      }
    }
    // 标题命中的会话顺带在侧栏定位（失败不打扰：会话已经打开了）。
    if (item.kind === "session" && api && typeof api.locateNext === "function") {
      Promise.resolve()
        .then(() => api.locateNext(item.id))
        .catch(() => {})
    }
    return
  }
  if (item.kind === "topic") {
    try {
      asLocateThread(ctx, item.sessionId, item.thread)
    } catch {
      /* 定位失败仍尝试打开旁支面板 */
    }
    gsOpenAsideAfterNavigate(ctx, item)
  }
}

/**
 * 题外话：定位会先 openSession 导航，而右侧旁支面板绑定的是「当前会话」——
 * 立即 openTab 可能把面板挂到上一个会话上（params.threadId 在新会话里不存在）。
 * 等当前会话切到目标会话（最多 ~1s）再打开。
 */
function gsOpenAsideAfterNavigate(ctx, item) {
  let tries = 0
  const attempt = () => {
    let current = ""
    try {
      current = String(asCurrentSessionId() || "")
    } catch {
      current = ""
    }
    if (current === String(item.sessionId) || tries >= 8) {
      try {
        asOpenAsidePanel(ctx, item.sessionId, item.thread.id)
      } catch {
        /* 右侧栏不可用时静默失败 */
      }
      return
    }
    tries += 1
    setTimeout(attempt, 120)
  }
  setTimeout(attempt, 0)
}

// ── 样式（全部走 shell 的 --dsw-alias-* 变量，亮/暗色自动适配）──────────────

const GS_CSS = `
.dshsci-gs-mask{position:absolute;inset:0;display:flex;align-items:flex-start;justify-content:center;padding:min(12vh,96px) 16px 24px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.34));pointer-events:auto}
.dshsci-gs-panel{box-sizing:border-box;width:min(680px,100%);max-height:min(72vh,600px);display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 24px 64px rgba(0,0,0,.28);font-size:13px;line-height:20px;overflow:hidden}
.dshsci-gs-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dshsci-gs-head-ico{display:inline-flex;flex:none;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-input{flex:1;min-width:0;height:30px;padding:0;border:0;outline:none;background:0 0;color:inherit;font:inherit;font-size:14px;line-height:22px}
.dshsci-gs-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-kbd{flex:none;padding:1px 6px;border:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-radius:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace}
.dshsci-gs-scopes{display:flex;gap:6px;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dshsci-gs-scope{height:24px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:16px;cursor:pointer}
.dshsci-gs-scope:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshsci-gs-scope.is-active{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsci-gs-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px}
.dshsci-gs-group+.dshsci-gs-group{margin-top:4px}
.dshsci-gs-group-title{display:flex;align-items:baseline;gap:6px;padding:4px 8px 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-group-more{color:var(--dsw-alias-label-tertiary);opacity:.85}
.dshsci-gs-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer}
.dshsci-gs-item.is-active{background:var(--dsw-alias-interactive-bg-hover)}
.dshsci-gs-ico{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.dshsci-gs-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-gs-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-hit{background:0 0;color:var(--dsw-alias-brand-primary);font-weight:600}
.dshsci-gs-meta{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dshsci-gs-badge{padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:99px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dshsci-gs-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary)}
.dshsci-gs-empty{padding:18px 12px;text-align:center;color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-foot{display:flex;align-items:center;gap:12px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsci-gs-foot-note{margin-inline-start:auto}
.dshsci-gs-nav-kbd{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace}
[class*="_collapsed"] .dshsci-gs-nav-kbd{display:none!important}
`

function gsInjectCss() {
  if (typeof document === "undefined") return
  if (document.querySelector('style[data-plugin-css="' + GS_CSS_ID + '"]') !== null) return
  const tag = document.createElement("style")
  tag.dataset.plugin = "dsh-science"
  tag.dataset.pluginCss = GS_CSS_ID
  tag.textContent = GS_CSS
  document.head.appendChild(tag)
}

/** 16px 线性图标（与侧栏增强同一套画法）。 */
function gsIcon(kind) {
  const svg = (children) => h("svg", {
    width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true",
    stroke: "currentColor", strokeWidth: 1.2, strokeLinecap: "round", strokeLinejoin: "round",
  }, children)
  const chat = "M2.8 4.2c0-.8.6-1.4 1.4-1.4h7.6c.8 0 1.4.6 1.4 1.4v5.2c0 .8-.6 1.4-1.4 1.4H7.4L4.4 13v-2.2H4.2c-.8 0-1.4-.6-1.4-1.4V4.2Z"
  if (kind === "project") return svg([h("path", { key: "a", d: "M2.4 5.2c0-.7.5-1.2 1.2-1.2h2.1l1.1 1.2h4.6c.7 0 1.2.5 1.2 1.2v4.4c0 .7-.5 1.2-1.2 1.2H3.6c-.7 0-1.2-.5-1.2-1.2V5.2Z" })])
  if (kind === "content") return svg([h("path", { key: "a", d: "M3.2 4.4h9.6M3.2 8h9.6M3.2 11.6h5.6" })])
  if (kind === "search") return svg([h("circle", { key: "a", cx: 7.2, cy: 7.2, r: 4.2 }), h("path", { key: "b", d: "m10.4 10.4 3 3" })])
  return svg([h("path", { key: "a", d: chat })])
}

/** 命中片段渲染成 <mark>，其余保持纯文本（不拼 HTML）。 */
function gsHighlightNodes(text, terms) {
  return gsSplitHighlight(text, terms).map((segment, index) => (
    segment.hit
      ? h("mark", { key: index, className: "dshsci-gs-hit" }, segment.text)
      : h("span", { key: index }, segment.text)
  ))
}

function gsRenderItem(item, index, active, terms, onActivate, onHover) {
  let subtitle = ""
  let meta = null
  if (item.kind === "project") {
    subtitle = item.path
    meta = h("span", { className: "dshsci-gs-meta" },
      item.pinned ? h("span", { className: "dshsci-gs-badge" }, gsT("pinned")) : null,
      h("span", null, gsT("sessions", { count: item.count })))
  } else if (item.kind === "session") {
    subtitle = [item.project, item.snippet].filter(Boolean).join(" · ")
    meta = h("span", { className: "dshsci-gs-meta" },
      item.running ? h("span", { className: "dshsci-gs-dot", title: gsT("running") }) : null,
      h("span", null, sbRelativeTime(item.updatedAt)))
  } else if (item.kind === "content") {
    subtitle = item.snippet
    meta = h("span", { className: "dshsci-gs-meta" }, h("span", null, sbRelativeTime(item.updatedAt)))
  } else {
    subtitle = [item.sessionTitle, item.turn ? gsT("turn", { turn: item.turn }) : ""].filter(Boolean).join(" · ")
    meta = h("span", { className: "dshsci-gs-meta" },
      h("span", { className: "dshsci-gs-badge" }, gsT(item.lifecycle === "kept" ? "kept" : "ephemeral")))
  }
  return h("div", {
    key: item.kind + ":" + item.id,
    id: "dshsci-gs-opt-" + index,
    className: "dshsci-gs-item" + (index === active ? " is-active" : ""),
    role: "option",
    "aria-selected": index === active ? "true" : "false",
    "data-gs-index": index,
    // 用 mousemove 而不是 mouseenter：↑↓ 滚动列表后，静止的光标可能被重新「进入」某个行，
    // mouseenter 会把键盘高亮抢回去。
    onMouseMove: () => onHover(index),
    onClick: () => onActivate(item),
  },
    h("span", { className: "dshsci-gs-ico" }, gsIcon(item.kind)),
    h("div", { className: "dshsci-gs-main" },
      h("div", { className: "dshsci-gs-title", title: item.title }, gsHighlightNodes(item.title, terms)),
      subtitle ? h("div", { className: "dshsci-gs-sub", title: subtitle }, gsHighlightNodes(subtitle, terms)) : null,
    ),
    meta,
  )
}

/** shell.overlay 里的浮层组件：关闭时返回 null（不占位、不拦点击）。 */
function GlobalSearchOverlay() {
  useAsideVersion(gsUi)
  useAsideVersion(gsDataStore)
  const open = Boolean(gsUi.open)
  const [query, setQuery] = React.useState("")
  const [scope, setScope] = React.useState("all")
  const [active, setActive] = React.useState(0)
  const [content, setContent] = React.useState(GS_NO_CONTENT)
  const inputRef = React.useRef(null)
  const bodyRef = React.useRef(null)
  const searchRef = React.useRef({ controller: null, timer: 0 })
  const restoreRef = React.useRef(null)

  const terms = React.useMemo(() => gsTerms(query), [query])
  const base = React.useMemo(() => (open ? gsCollect() : GS_EMPTY_BASE), [open, query, gsDataStore.rev])
  const groups = React.useMemo(
    () => gsBuildGroups(terms, scope, base, gsData.topics, content),
    [terms, scope, base, gsDataStore.rev, content],
  )
  const flat = React.useMemo(() => gsFlatten(groups), [groups])
  const index = gsClampIndex(active, flat.length)
  // 内容检索的「进行中」判定：查询已变但结果还没回来（含防抖窗口），避免空态先闪一下
  // 「没有匹配的结果」。scope 只影响本地分组时不必显示内容检索状态。
  const searching = gsShouldSearchContent(query)
  const contentKey = terms.join(" ")
  const contentPending = open && searching && scope !== "project" && scope !== "topic" && content.key !== contentKey
  const contentLoading = content.status === "loading" || contentPending
  const listId = "dshsci-gs-listbox"
  const optionId = (at) => "dshsci-gs-opt-" + at

  // 打开：重置查询 / 范围 / 高亮，刷新候选，聚焦输入框；关闭：把焦点还给打开前的元素。
  React.useEffect(() => {
    if (!open) return undefined
    try {
      restoreRef.current = document.activeElement
    } catch {
      restoreRef.current = null
    }
    setQuery("")
    setScope("all")
    setActive(0)
    gsRefresh()
    const timer = setTimeout(() => {
      try {
        if (inputRef.current) inputRef.current.focus()
      } catch {
        /* 忽略 */
      }
    }, 0)
    return () => {
      clearTimeout(timer)
      const previous = restoreRef.current
      restoreRef.current = null
      try {
        if (previous && previous.isConnected && typeof previous.focus === "function") previous.focus()
      } catch {
        /* 忽略 */
      }
    }
  }, [open, gsUi.seq])

  // 宿主内容检索：防抖 + 可取消；只在会话相关范围里发起。
  React.useEffect(() => {
    const state = searchRef.current
    if (state.controller) {
      state.controller.abort()
      state.controller = null
    }
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = 0
    }
    const key = gsTerms(query).join(" ")
    // 宿主检索是「字面短语」：原样发送去空白后的查询（保留大小写与词间空格），
    // key 只用于判断结果是否属于当前查询（本地分词后的小写形式）。
    const raw = String(query === undefined || query === null ? "" : query).trim()
    const sessions = open && gsCtx && typeof gsCtx.get === "function" ? gsCtx.get("sessions") : undefined
    if (!open || scope === "project" || scope === "topic" || !gsShouldSearchContent(query)
      || !sessions || typeof sessions.search !== "function") {
      setContent(GS_NO_CONTENT)
      return undefined
    }
    const controller = new AbortController()
    state.controller = controller
    setContent({ status: "loading", key, items: [], hasMore: false })
    state.timer = setTimeout(() => {
      state.timer = 0
      Promise.resolve()
        .then(() => sessions.search(raw, controller.signal))
        .then((result) => {
          if (controller.signal.aborted) return
          if (result && result.ok && result.value) {
            setContent({
              status: "ready",
              key,
              items: Array.isArray(result.value.items) ? result.value.items : [],
              hasMore: Boolean(result.value.hasMore),
            })
          } else {
            setContent({ status: "error", key, items: [], hasMore: false })
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setContent({ status: "error", key, items: [], hasMore: false })
        })
    }, GS_CONTENT_DEBOUNCE_MS)
    return () => {
      if (state.timer) {
        clearTimeout(state.timer)
        state.timer = 0
      }
      controller.abort()
      if (state.controller === controller) state.controller = null
    }
  }, [open, query, scope])

  // 高亮项滚进可视区（只在结果列表内部滚动，不动整页）。
  React.useEffect(() => {
    if (!open || !bodyRef.current) return
    const node = bodyRef.current.querySelector('[data-gs-index="' + index + '"]')
    if (node && typeof node.scrollIntoView === "function") {
      try {
        node.scrollIntoView({ block: "nearest" })
      } catch {
        /* 忽略 */
      }
    }
  }, [open, index, flat.length])

  if (!open) return null

  const onKeyDown = (event) => {
    // 只处理来自输入框（或面板自身）的按键：范围 chip 上的 Enter / Space 交给按钮自己。
    if (event.target !== inputRef.current && event.target !== event.currentTarget) return
    const key = event.key
    if (key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      gsClose()
    } else if (key === "ArrowDown") {
      event.preventDefault()
      event.stopPropagation()
      setActive(gsStep(index, flat.length, 1))
    } else if (key === "ArrowUp") {
      event.preventDefault()
      event.stopPropagation()
      setActive(gsStep(index, flat.length, -1))
    } else if (key === "Enter") {
      event.preventDefault()
      event.stopPropagation()
      const item = flat[index]
      if (item) gsActivate(item)
    } else if (key === "Tab") {
      event.preventDefault()
      event.stopPropagation()
      setScope(gsNextScope(scope, event.shiftKey ? -1 : 1))
      setActive(0)
    }
  }

  let cursor = 0
  let body = null
  try {
    body = flat.length === 0
      ? h("div", { className: "dshsci-gs-empty", role: "status", "aria-live": "polite" },
        contentLoading ? gsT("loading") : gsT("empty"))
      : groups.map((group) => h("div", {
        className: "dshsci-gs-group",
        key: group.kind,
        role: "group",
        "aria-label": gsT("group." + group.kind),
      },
        h("div", { className: "dshsci-gs-group-title" },
          h("span", null, gsT("group." + group.kind)),
          group.total > group.items.length
            ? h("span", { className: "dshsci-gs-group-more" }, gsT("moreCount", { count: group.total - group.items.length }))
            : null,
        ),
        group.items.map((item) => {
          const at = cursor
          cursor += 1
          return gsRenderItem(item, at, index, terms, gsActivate, setActive)
        }),
      ))
  } catch (error) {
    body = h("div", { className: "dshsci-gs-empty" }, String((error && error.message) || error))
  }

  return h("div", {
    className: "dshsci-gs-mask",
    "data-dshsci-ui": "1",
    onMouseDown: (event) => {
      if (event.target === event.currentTarget) gsClose()
    },
  },
    h("div", {
      className: "dshsci-gs-panel",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": gsT("title"),
      "data-shortcut-modal": GS_MODAL,
      onKeyDown,
      onMouseDown: (event) => {
        event.stopPropagation()
        // 点在面板空白处时不要让输入框失焦（否则 Esc / ↑↓ / Enter 会丢）。
        const tag = event.target && event.target.tagName
        if (tag !== "BUTTON" && tag !== "INPUT") event.preventDefault()
      },
    },
      h("div", { className: "dshsci-gs-head" },
        h("span", { className: "dshsci-gs-head-ico" }, gsIcon("search")),
        h("input", {
          ref: inputRef,
          className: "dshsci-gs-input",
          type: "text",
          value: query,
          placeholder: gsT("placeholder"),
          "aria-label": gsT("title"),
          role: "combobox",
          "aria-expanded": "true",
          "aria-controls": listId,
          "aria-autocomplete": "list",
          "aria-activedescendant": flat.length > 0 ? optionId(index) : undefined,
          autoComplete: "off",
          spellCheck: false,
          onChange: (event) => {
            setQuery(event.target.value)
            setActive(0)
          },
        }),
        h("span", { className: "dshsci-gs-kbd" }, "Esc"),
      ),
      h("div", { className: "dshsci-gs-scopes" }, GS_SCOPES.map((name) => h("button", {
        key: name,
        type: "button",
        className: "dshsci-gs-scope" + (scope === name ? " is-active" : ""),
        "aria-pressed": scope === name ? "true" : "false",
        onClick: () => {
          setScope(name)
          setActive(0)
          try {
            if (inputRef.current) inputRef.current.focus()
          } catch {
            /* 忽略 */
          }
        },
      }, gsT("scope." + name)))),
      h("div", { className: "dshsci-gs-body", id: listId, ref: bodyRef, role: "listbox", "aria-label": gsT("title") }, body),
      h("div", { className: "dshsci-gs-foot" },
        h("span", null, gsT("hint.navigate")),
        h("span", null, gsT("hint.open")),
        h("span", null, gsT("hint.scope")),
        h("span", null, gsT("hint.close")),
        contentLoading
          ? h("span", { className: "dshsci-gs-foot-note" }, gsT("loading"))
          : content.status === "error"
            ? h("span", { className: "dshsci-gs-foot-note" }, gsT("contentUnavailable"))
            : (content.status === "ready" && content.hasMore
              ? h("span", { className: "dshsci-gs-foot-note" }, gsT("truncated"))
              : null),
      ),
    ),
  )
}

// ── 侧栏入口行（追加到「找到项目」下方）────────────────────────────────────

const GS_SEARCH_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><circle cx="7.2" cy="7.2" r="4.2"/><path d="m10.4 10.4 3 3"/></svg>'

function gsShortcutLabel() {
  let mac = false
  try {
    // 桌面壳会在 <html data-platform> 上标出宿主系统；浏览器里退回 navigator。
    const root = typeof document !== "undefined" ? document.documentElement : null
    const marked = root && root.dataset ? String(root.dataset.platform || "") : ""
    if (marked) mac = /darwin|mac/i.test(marked)
    else mac = /darwin|mac|iphone|ipad/i.test(String((typeof navigator !== "undefined" && (navigator.userAgent || navigator.platform)) || ""))
  } catch {
    mac = false
  }
  return mac ? "⌘⇧K" : "Ctrl+Shift+K"
}

function gsBuildNavRow() {
  const button = document.createElement("button")
  button.type = "button"
  button.className = FIND_NAV_CLASS + " dshsci-gs-nav"
  button.setAttribute("data-dshsci-act", "global-search")
  button.setAttribute("aria-label", gsT("nav"))
  const keyLabel = gsShortcutState.registered ? gsShortcutState.label : ""
  button.title = keyLabel ? gsT("navHint") + "（" + keyLabel + "）" : gsT("navHint")
  button.innerHTML = '<span class="dshsci-find-nav-glyph">' + GS_SEARCH_SVG + "</span>"
    + '<span class="dshsci-find-nav-title">' + sbEscapeHtml(gsT("nav")) + "</span>"
    + (keyLabel ? '<span class="dshsci-gs-nav-kbd">' + sbEscapeHtml(keyLabel) + "</span>" : "")
  button.addEventListener("click", (event) => {
    event.preventDefault()
    event.stopPropagation()
    gsOpen()
  })
  return button
}

// ── 挂载 ────────────────────────────────────────────────────────────────────

/** 注册一个随插件生命周期自动清理的 effect（ctx.effect 不可用时退回 ctx.on("dispose")）。 */
function gsEffect(ctx, fn) {
  try {
    if (ctx && typeof ctx.effect === "function") return ctx.effect(fn)
  } catch {
    /* 落到下面的直接执行 */
  }
  let dispose
  try {
    dispose = fn()
  } catch {
    return undefined
  }
  try {
    if (ctx && typeof ctx.on === "function") {
      ctx.on("dispose", () => {
        try {
          if (typeof dispose === "function") dispose()
        } catch {
          /* 忽略 */
        }
      })
    }
  } catch {
    /* 忽略 */
  }
  return dispose
}

function applyGlobalSearch(ctx) {
  if (!ctx) return
  gsCtx = ctx
  try {
    const locale = typeof ctx.get === "function" ? ctx.get("locale") : undefined
    if (locale && typeof locale.register === "function") {
      gsEffect(ctx, () => {
        try {
          return locale.register(GS_NS, GS_DICT)
        } catch {
          return undefined
        }
      })
    }
    gsT = gsMakeT(locale)
  } catch {
    /* 文案退回内置 zh */
  }
  if (typeof document === "undefined") return
  gsInjectCss()
  // 浮层：shell.overlay 是框架级浮层槽（list），新 id 与宿主已有条目并存。
  try {
    const slots = ctx.get("slots")
    if (slots && typeof slots.inject === "function" && typeof slots.register === "function") {
      slots.inject("shell.overlay", () => slots.register(
        { name: "shell.overlay", id: GS_OVERLAY_ID, order: 40 },
        GlobalSearchOverlay,
      ))
    }
  } catch {
    /* 老版本 DSH 没有该槽时静默降级（仍可用侧栏行 + 快捷键） */
  }
  // 快捷键：⌘K 已被原生「搜索会话」占用，这里用 ⌘⇧K / Ctrl+Shift+K。
  try {
    const shortcuts = ctx.get("shortcuts")
    gsShortcutState.registered = false
    gsShortcutState.label = ""
    if (shortcuts && typeof shortcuts.register === "function") {
      const defaults = {}
      for (const profile of GS_PROFILES) defaults[profile] = { code: "KeyK", modifiers: ["primary", "shift"] }
      gsEffect(ctx, () => {
        const dispose = shortcuts.register({
          id: GS_SHORTCUT_ID,
          label: () => gsT("title"),
          aliases: ["global search", "search projects", "search sessions"],
          defaults,
          regions: ["page", "editable"],
          modals: [GS_MODAL],
          resolve: ({ modal }) => (modal !== null && modal !== GS_MODAL
            ? { status: "pass" }
            : { status: "handled", run: () => gsToggle() }),
        })
        gsShortcutState.registered = true
        gsShortcutState.label = gsShortcutLabel()
        return dispose
      })
    }
  } catch (error) {
    try {
      console.warn("[dsh-science] 全局搜索快捷键注册失败（键位冲突？），仍可从侧栏打开：", error)
    } catch {
      /* 忽略 */
    }
  }
  // 侧栏行：追加到「找到项目」下方（同一处 panelList 注入）。
  try {
    gsEffect(ctx, () => findNavRegisterExtra({ id: "global-search", build: gsBuildNavRow }))
  } catch {
    /* 侧栏未渲染时忽略 */
  }
  // 题外话 summary 变化（新建 / 删除线程）时补载线程。
  try {
    gsEffect(ctx, () => asSummary.subscribe(() => {
      if (gsUi.open) gsLoadTopics()
    }))
  } catch {
    /* 忽略 */
  }
  gsEffect(ctx, () => () => {
    gsClose()
    if (gsCtx === ctx) gsCtx = null
  })
}

// 供 test/global-search.test.mjs 复用的纯函数与契约。
const gsTest = {
  GS_NS,
  GS_OVERLAY_ID,
  GS_SHORTCUT_ID,
  GS_MODAL,
  GS_SCOPES,
  GS_LIMIT,
  GS_PROFILES,
  GS_DICT,
  apply: applyGlobalSearch,
  gsUi,
  gsFormat,
  gsTerms,
  gsScoreTerm,
  gsScore,
  gsSplitHighlight,
  gsClampIndex,
  gsStep,
  gsNextScope,
  gsShouldSearchContent,
  gsPool,
  gsBuildProjects,
  gsBuildSessions,
  gsBuildTopics,
  gsRankProjects,
  gsRankSessions,
  gsRankTopics,
  gsBuildGroups,
  gsFlatten,
}
