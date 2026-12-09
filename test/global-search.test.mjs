// dsh-science 全局搜索（client bundle）单元测试 —— 纯函数 + 挂载契约 + bundle 护栏：
//   1. bundle 形状：可被 Node VM 加载，导出 _globalSearchTest
//   2. 纯函数：分词 / 匹配打分 / 高亮切分 / 键盘下标 / 范围轮转 / 并发池 /
//      候选构建（项目 / 会话 / 题外话）/ 排序 / 结果分组
//   3. 挂载契约：shell.overlay 浮层、⌘⇧K 快捷键（默认键位、modal 放行）、locale 词典、
//      侧栏「全局搜索」行（panelList 追加 + mount 幂等）、注册失败时降级
//   4. 静态护栏：bundle 含全局搜索锚点，且没有占用原生 ⌘K
// 全部 headless、零依赖。用法：node test/global-search.test.mjs

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, "..");

let passed = 0;
let failures = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    passed += 1;
    console.log(`  ✔ ${name}${extra ? " — " + extra : ""}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${name}${extra ? " — " + extra : ""}`);
  }
}

const bundlePath = path.join(pkg, "client", "remote-hosts-ui", "lib", "client.js");
const bundle = readFileSync(bundlePath, "utf8");

// ── 1. 在 Node VM 中加载 bundle（模拟浏览器 module loader）──────────────
console.log("\n== 1. client bundle 加载 ==");
let loaded = null;
const sandbox = {
  window: { __ModuleLoader__: { load: (mod) => { loaded = mod } } },
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  fetch: async () => ({ status: 200, json: async () => ({ ok: true }) }),
  navigator: { platform: "darwin" },
};
vm.createContext(sandbox);
let loadError = null;
try {
  vm.runInContext(bundle, sandbox, { filename: "dsh-science-client.js" });
} catch (error) {
  loadError = error;
}
ok("bundle 可执行且注册 ModuleLoader 模块", loadError === null && loaded !== null && typeof loaded.factory === "function", loadError ? String(loadError) : "");

const reactStub = {
  createElement: () => ({}),
  useState: () => [],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
  useRef: () => ({ current: null }),
};
const plugin = loaded.factory((name) => (name === "react" ? reactStub : undefined));
ok("factory 返回插件对象", plugin?.name === "remote-hosts-ui" && typeof plugin?.apply === "function");
ok("插件导出全局搜索纯函数表", Boolean(plugin?._globalSearchTest) && typeof plugin._globalSearchTest.gsScore === "function");

// ── 2. apply 的降级契约（无 DOM 的 Node 环境）──────────────────────────
console.log("\n== 2. apply 降级 ==");
let applyError = null;
try {
  plugin.apply({ get: () => undefined, effect: undefined, on: () => {} });
} catch (error) {
  applyError = error;
}
ok("无 DOM / 无 slots / 无 shortcuts 时 apply 静默返回", applyError === null, applyError ? String(applyError) : "");

const g = plugin._globalSearchTest;
const asTest = plugin._asideTest;

// ── 3. 纯函数 ─────────────────────────────────────────────────────────
console.log("\n== 3. 纯函数 ==");

ok("gsTerms 空白分词 + 小写", JSON.stringify(g.gsTerms("  AMR  Gene ")) === JSON.stringify(["amr", "gene"]));
ok("gsTerms 空值 → []", g.gsTerms("").length === 0 && g.gsTerms(null).length === 0 && g.gsTerms(undefined).length === 0);

ok("gsScoreTerm 前缀命中 100（大小写不敏感）", g.gsScoreTerm("amr", "AMR project") === 100);
ok("gsScoreTerm 词边界子串 80", g.gsScoreTerm("project", "AMR project") === 80);
ok("gsScoreTerm 普通子串 60", g.gsScoreTerm("roj", "AMR project") === 60);
ok("gsScoreTerm 模糊子序列（跳字扣分）", g.gsScoreTerm("apj", "AMR project") === 35, String(g.gsScoreTerm("apj", "AMR project")));
ok("gsScoreTerm 不匹配 → 0", g.gsScoreTerm("xyz", "AMR project") === 0);
ok("gsScoreTerm 单字符不做模糊（避免噪声）", g.gsScoreTerm("z", "amr") === 0 && g.gsScoreTerm("a", "amr") === 100);
ok("gsScoreTerm 空值安全", g.gsScoreTerm("", "x") === 0 && g.gsScoreTerm("x", "") === 0 && g.gsScoreTerm("x", null) === 0);

ok("gsScore 多词 AND + 累加（前缀 100 + 词边界 80）", g.gsScore(["amr", "gene"], [["AMR gene table", 1]]) === 180, String(g.gsScore(["amr", "gene"], [["AMR gene table", 1]])));
ok("gsScore 任一词不命中 → 0", g.gsScore(["amr", "zzz"], [["AMR"]]) === 0);
ok("gsScore 字段权重生效", g.gsScore(["amr"], [["x", 1], ["amr", 0.5]]) === 50);
ok("gsScore 空查询 → 0", g.gsScore([], [["amr"]]) === 0 && g.gsScore(null, null) === 0);

const hl = g.gsSplitHighlight("AMR gene", ["amr"]);
ok("gsSplitHighlight 命中片段标记", JSON.stringify(hl) === JSON.stringify([{ text: "AMR", hit: true }, { text: " gene", hit: false }]), JSON.stringify(hl));
const hl2 = g.gsSplitHighlight("gene AMR gene", ["gene", "amr"]);
ok("gsSplitHighlight 多词按最早出现切分", JSON.stringify(hl2) === JSON.stringify([{ text: "gene", hit: true }, { text: " ", hit: false }, { text: "AMR", hit: true }, { text: " ", hit: false }, { text: "gene", hit: true }]), JSON.stringify(hl2));
ok("gsSplitHighlight 无词 / 空文本", JSON.stringify(g.gsSplitHighlight("abc", [])) === JSON.stringify([{ text: "abc", hit: false }])
  && JSON.stringify(g.gsSplitHighlight(null, ["a"])) === JSON.stringify([{ text: "", hit: false }]));

ok("gsClampIndex 夹取", g.gsClampIndex(-1, 5) === 0 && g.gsClampIndex(9, 5) === 4 && g.gsClampIndex(2, 0) === 0 && g.gsClampIndex(NaN, 3) === 0);
ok("gsStep 循环前进 / 后退", g.gsStep(0, 3, 1) === 1 && g.gsStep(2, 3, 1) === 0 && g.gsStep(0, 3, -1) === 2 && g.gsStep(0, 0, 1) === 0);
ok("gsNextScope 范围轮转", g.gsNextScope("all", 1) === "project" && g.gsNextScope("all", -1) === "topic"
  && g.gsNextScope("topic", 1) === "all" && g.gsNextScope("bogus", 1) === "project");
ok("gsShouldSearchContent 至少 2 个字符", g.gsShouldSearchContent("a") === false && g.gsShouldSearchContent("ab") === true
  && g.gsShouldSearchContent("  ") === false && g.gsShouldSearchContent("基因") === true && g.gsShouldSearchContent("基") === false);
ok("gsFormat 占位替换", g.gsFormat("已定位到「{title}」", { title: "A" }) === "已定位到「A」" && g.gsFormat("x", null) === "x"
  && g.gsFormat("{a}{b}", { a: 1 }) === "1{b}");

// 并发池：顺序保持、最多 limit 个同时在跑、失败项为 undefined
{
  let active = 0;
  let peak = 0;
  const order = [];
  const worker = async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, item === "boom" ? 1 : 4));
    active -= 1;
    if (item === "boom") throw new Error("boom");
    order.push(item);
    return item.toUpperCase();
  };
  const results = await g.gsPool(["a", "boom", "b", "c", "d"], 2, worker);
  ok("gsPool 保持顺序且失败项为 undefined", JSON.stringify(results) === JSON.stringify(["A", null, "B", "C", "D"]), JSON.stringify(results));
  ok("gsPool 并发不超过上限", peak <= 2 && peak >= 2, `peak=${peak}`);
  ok("gsPool 空输入", (await g.gsPool([], 4, worker)).length === 0 && (await g.gsPool(null, 4, worker)).length === 0);
}

// ── 3b. 候选构建 ─────────────────────────────────────────────────────
console.log("\n== 3b. 候选构建 ==");

const now = Date.parse("2026-12-05T00:00:00Z");
const workspaces = [
  { workspaceId: "w1", path: "/repo/amr", title: "AMR 耐药组", sessionIds: ["s1", "s4"] },
  { workspaceId: "w2", path: "/repo/dsh-science", title: "dsh-science", sessionIds: ["s2"] },
  { workspaceId: "", path: "/bad", title: "坏条目", sessionIds: [] },
];
const sessionsById = {
  s1: { id: "s1", displayTitle: "AMR 基因表格", updatedAt: now - 3000, running: false, blank: false, cwd: "/repo/amr" },
  s2: { id: "s2", displayTitle: "侧栏增强", updatedAt: now - 1000, running: true, blank: false, cwd: "/repo/dsh-science" },
  s3: { id: "s3", displayTitle: "子代理", updatedAt: now - 9000, running: false, blank: false, origin: "subagent" },
  s4: { id: "s4", displayTitle: "空白草稿", updatedAt: now, running: false, blank: true },
  s5: { id: "s5", displayTitle: "已归档会话", updatedAt: now - 5000, running: false, blank: false },
};

const projects = g.gsBuildProjects(workspaces, sessionsById, ["w1"]);
ok("gsBuildProjects 映射项目并标记置顶", projects.length === 2 && projects[0].id === "w1" && projects[0].pinned === true
  && projects[0].path === "/repo/amr" && projects[1].pinned === false, JSON.stringify(projects));
ok("gsBuildProjects 会话数只算非空白", projects[0].count === 1 && projects[1].count === 1 && projects[1].running === 1, JSON.stringify(projects));
ok("gsBuildProjects 缺省安全", g.gsBuildProjects(null, null, null).length === 0);

const sessionSnapshot = { sessionIds: ["s1", "s2", "s3", "s4", "s5", "missing"], sessionsById, archivedSessionIds: ["s5"] };
const built = g.gsBuildSessions(sessionSnapshot, workspaces);
ok("gsBuildSessions rows 排除空白 / 子代理 / 已归档", built.rows.map((row) => row.id).join(",") === "s2,s1", built.rows.map((row) => row.id).join(","));
ok("gsBuildSessions byId 保留子代理（供内容命中取标题）", built.byId.has("s3") && built.byId.has("s4") === false && built.byId.has("s5") === false);
ok("gsBuildSessions 归属项目与 cwd", built.rows[1].project === "AMR 耐药组" && built.rows[0].cwd === "/repo/dsh-science" && built.rows[0].running === true);
ok("gsBuildSessions 缺省安全", g.gsBuildSessions(null, null).rows.length === 0 && g.gsBuildSessions({}, null).byId.size === 0);

// 题外话候选：直接往 aside store 里塞线程（asStoreFor 是 bundle 内真实实现）
const asideStore = asTest.asStoreFor("s1");
asideStore.phase = "ready";
asideStore.threads = [
  {
    id: "t1", lifecycle: "kept", anchor: { turn: "3" }, quote: { text: "ROC 曲线" },
    rounds: [{ id: "r1", question: "这个阈值怎么定的？", answer: "用 ROC 曲线取 Youden 指数" }],
    updatedAt: "2026-12-01T00:00:00Z", createdAt: "2026-12-01T00:00:00Z",
  },
  {
    id: "t2", lifecycle: "ephemeral", anchor: { turn: "5" }, quote: { text: "" },
    rounds: [{ id: "r2", question: "AMR 注释用的什么库？", answer: "AMRFinderPlus" }],
    updatedAt: "2026-12-02T00:00:00Z",
  },
];
const topics = g.gsBuildTopics([{ sessionId: "s1", threads: 2 }, { sessionId: "s2", threads: 0 }, { sessionId: "", threads: 1 }]);
ok("gsBuildTopics 每个线程一条候选", topics.length === 2 && topics[0].threadId === "t1" && topics[1].threadId === "t2", JSON.stringify(topics.map((t) => t.threadId)));
ok("gsBuildTopics 保留轮次 / 生命周期 / 更新时间", topics[0].turn === "3" && topics[0].lifecycle === "kept" && topics[1].lifecycle === "ephemeral"
  && topics[0].updatedAt === Date.parse("2026-12-01T00:00:00Z") && topics[1].updatedAt > topics[0].updatedAt);
ok("gsBuildTopics 命中文本含问题 + 回答 + 引用", topics[0].question === "这个阈值怎么定的？" && topics[0].haystack.includes("Youden") && topics[0].haystack.includes("ROC 曲线"));
ok("gsBuildTopics 未加载的会话跳过", g.gsBuildTopics([{ sessionId: "s2", threads: 1 }]).length === 0 && g.gsBuildTopics(null).length === 0);

// 缺省锚点（anchor.turn = "0"）不是真实轮次：界面上不该出现「第 0 轮」。
const noAnchorStore = asTest.asStoreFor("s9");
noAnchorStore.phase = "ready";
noAnchorStore.threads = [{
  id: "t9", lifecycle: "ephemeral", anchor: { turn: "0" }, quote: { text: "" },
  rounds: [{ id: "r9", question: "没有轮次锚点" }],
}];
const noAnchorTopics = g.gsBuildTopics([{ sessionId: "s9", threads: 1 }]);
ok("缺省 turn=0 不显示为「第 0 轮」", noAnchorTopics.length === 1 && noAnchorTopics[0].turn === "", JSON.stringify(noAnchorTopics.map((t) => t.turn)));

// ── 3c. 排序 ─────────────────────────────────────────────────────────
console.log("\n== 3c. 排序 ==");

const quick = g.gsRankProjects([], projects, 6);
ok("gsRankProjects 空查询 = 置顶优先 → 最近活跃", quick.map((item) => item.id).join(",") === "w1,w2" && quick[0].kind === "project");
ok("gsRankProjects 查询命中标题", g.gsRankProjects(["dsh"], projects, 6).map((item) => item.id).join(",") === "w2");
ok("gsRankProjects 同分时置顶在前", g.gsRankProjects(["repo"], projects, 6).map((item) => item.id).join(",") === "w1,w2");
ok("gsRankProjects 遵守 limit", g.gsRankProjects(["repo"], projects, 1).length === 1 && g.gsRankProjects([], projects, 1).length === 1);
ok("gsRankProjects 不匹配 → 空", g.gsRankProjects(["zzz"], projects, 6).length === 0);

const recent = g.gsRankSessions([], built.rows, 8);
ok("gsRankSessions 空查询 = 最近活跃", recent.map((item) => item.id).join(",") === "s2,s1" && recent[0].kind === "session");
ok("gsRankSessions 标题命中", g.gsRankSessions(["amr"], built.rows, 8).map((item) => item.id).join(",") === "s1");
ok("gsRankSessions 所属项目 / cwd 命中（权重更低）", g.gsRankSessions(["dsh-science"], built.rows, 8).map((item) => item.id).join(",") === "s2");
ok("gsRankSessions limit / 不匹配", g.gsRankSessions([], built.rows, 1).length === 1 && g.gsRankSessions(["zzz"], built.rows, 8).length === 0);

const titleOf = (sessionId) => (built.byId.get(String(sessionId)) || {}).title || "";
const rankedTopics = g.gsRankTopics(["amr"], topics, 6, titleOf);
ok("gsRankTopics 问题命中排前（所属会话标题命中排后）", rankedTopics.map((item) => item.id).join(",") === "t2,t1" && rankedTopics[0].kind === "topic"
  && rankedTopics[0].sessionId === "s1" && rankedTopics[0].sessionTitle === "AMR 基因表格", JSON.stringify(rankedTopics.map((item) => item.id)));
ok("gsRankTopics 回答命中（权重更低）", g.gsRankTopics(["youden"], topics, 6, titleOf).map((item) => item.id).join(",") === "t1");
ok("gsRankTopics 所属会话标题命中（同分按最近更新）", g.gsRankTopics(["基因表格"], topics, 6, titleOf).map((item) => item.id).join(",") === "t2,t1");
ok("gsRankTopics 空查询 = 最近更新", g.gsRankTopics([], topics, 6, titleOf).map((item) => item.id).join(",") === "t2,t1");
ok("gsRankTopics 缺省安全", g.gsRankTopics(["x"], null, 6).length === 0 && g.gsRankTopics([], null, 6).length === 0);

// ── 3d. 结果分组 ─────────────────────────────────────────────────────
console.log("\n== 3d. 结果分组 ==");

const base = { projects, sessions: built.rows, byId: built.byId };
const content = {
  status: "ready",
  key: "amr",
  hasMore: true,
  items: [
    { sessionId: "s2", snippet: "这里提到了 AMR 的检出率" },
    { sessionId: "s3", snippet: "amr 子代理会话" },
    { sessionId: "s9", snippet: "未知 / 已归档会话" },
  ],
};
const allGroups = g.gsBuildGroups(["amr"], "all", base, topics, content);
ok("分组顺序 = 项目 → 会话 → 会话内容 → 题外话", allGroups.map((group) => group.kind).join(",") === "project,session,content,topic", allGroups.map((group) => group.kind).join(","));
ok("标题命中的会话带内容片段", allGroups[1].items[0].id === "s1");
ok("只在内容里命中的会话进「会话内容」", allGroups[2].items.map((item) => item.id).join(",") === "s2,s3"
  && allGroups[2].items[0].kind === "content" && allGroups[2].items[0].snippet.includes("AMR"));
ok("未知 / 已归档会话不进入结果", !g.gsFlatten(allGroups).some((item) => item.id === "s9"));
ok("内容片段附到标题命中的行上", g.gsBuildGroups(["amr", "表格"], "session", base, topics, { ...content, key: "amr 表格", items: [{ sessionId: "s1", snippet: "AMR 表格片段" }] })[0].items[0].snippet === "AMR 表格片段");
ok("范围过滤：项目", g.gsBuildGroups(["amr"], "project", base, topics, content).map((group) => group.kind).join(",") === "project");
ok("范围过滤：会话（含内容）", g.gsBuildGroups(["amr"], "session", base, topics, content).map((group) => group.kind).join(",") === "session,content");
ok("范围过滤：题外话", g.gsBuildGroups(["amr"], "topic", base, topics, content).map((group) => group.kind).join(",") === "topic");
ok("过期的内容检索结果不合并", g.gsBuildGroups(["amr"], "all", base, topics, { ...content, key: "old" }).map((group) => group.kind).join(",") === "project,session,topic");
ok("未完成 / 失败的内容检索不合并", g.gsBuildGroups(["amr"], "all", base, topics, { status: "loading", key: "amr", items: content.items })
  .map((group) => group.kind).join(",") === "project,session,topic"
  && g.gsBuildGroups(["amr"], "all", base, topics, null).map((group) => group.kind).join(",") === "project,session,topic");
ok("空查询只给快速切换（项目 / 会话 / 题外话）", g.gsBuildGroups([], "all", base, topics, content).map((group) => group.kind).join(",") === "project,session,topic");
ok("内容分组遵守 limit", (() => {
  const many = new Map();
  const hits = [];
  for (let i = 0; i < 10; i += 1) {
    many.set("m" + i, { id: "m" + i, title: "m" + i, project: "", cwd: "", updatedAt: i, running: false, subagent: false });
    hits.push({ sessionId: "m" + i, snippet: "x" });
  }
  const groups = g.gsBuildGroups(["x"], "session", { projects: [], sessions: [], byId: many }, [], { status: "ready", key: "x", hasMore: true, items: hits });
  const contentGroup = groups.find((group) => group.kind === "content");
  return Boolean(contentGroup) && contentGroup.items.length === g.GS_LIMIT.content;
})());
ok("分组带总数（超出上限时可提示「还有 N 项」）", (() => {
  const manyProjects = Array.from({ length: 10 }, (_, i) => ({ id: "p" + i, title: "proj " + i, path: "/x/" + i, pinned: false, count: 0, running: 0, lastActive: i }));
  const groups = g.gsBuildGroups(["proj"], "project", { projects: manyProjects, sessions: [], byId: new Map() }, [], null);
  const group = groups.find((entry) => entry.kind === "project");
  return Boolean(group) && group.items.length === g.GS_LIMIT.project && group.total === 10;
})());
ok("gsFlatten 扁平化 / 缺省安全", g.gsFlatten(allGroups).length === allGroups.reduce((sum, group) => sum + group.items.length, 0) && g.gsFlatten(null).length === 0);

// ── 4. 挂载契约（假 DOM）─────────────────────────────────────────────
console.log("\n== 4. 挂载契约 ==");

// 最小 DOM 替身：只实现注入逻辑用到的 appendChild / insertBefore / 兄弟指针。
let mutations = 0;
class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || "div");
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attrs = {};
    this.listeners = {};
    this.className = "";
    this._html = "";
  }
  get nextElementSibling() {
    const parent = this.parentElement;
    if (!parent) return null;
    const at = parent.children.indexOf(this);
    return at >= 0 && at < parent.children.length - 1 ? parent.children[at + 1] : null;
  }
  get previousElementSibling() {
    const parent = this.parentElement;
    if (!parent) return null;
    const at = parent.children.indexOf(this);
    return at > 0 ? parent.children[at - 1] : null;
  }
  get lastElementChild() {
    return this.children[this.children.length - 1] || null;
  }
  get innerHTML() { return this._html; }
  set innerHTML(value) { this._html = String(value); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] === undefined ? null : this.attrs[key]; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} }); }
  remove() {
    const parent = this.parentElement;
    if (!parent) return;
    const at = parent.children.indexOf(this);
    if (at >= 0) parent.children.splice(at, 1);
    this.parentElement = null;
  }
  appendChild(el) {
    mutations += 1;
    if (el.parentElement) el.remove();
    el.parentElement = this;
    this.children.push(el);
    return el;
  }
  insertBefore(el, ref) {
    mutations += 1;
    if (el.parentElement) el.remove();
    el.parentElement = this;
    const at = ref ? this.children.indexOf(ref) : -1;
    if (at < 0) this.children.push(el);
    else this.children.splice(at, 0, el);
    return el;
  }
}
const panelList = new FakeEl("div");
const moreRow = new FakeEl("div");
panelList.appendChild(moreRow);
const fakeDocument = {
  head: new FakeEl("head"),
  body: new FakeEl("body"),
  activeElement: null,
  createElement: (tag) => new FakeEl(tag),
  querySelector: (selector) => {
    if (selector === '[class*="_panelList"]') return panelList;
    return null;
  },
};
sandbox.document = fakeDocument;

const injected = [];
const registered = [];
const slotsStub = {
  inject: (name, factory) => {
    injected.push(name);
    const dispose = factory();
    return typeof dispose === "function" ? dispose : () => {};
  },
  register: (options, component) => {
    registered.push({ options, component });
    return () => {};
  },
};
const shortcutCalls = [];
const shortcutsStub = {
  register: (command) => {
    shortcutCalls.push(command);
    return () => { command.disposed = true; };
  },
};
const localeCalls = [];
const localeStub = {
  register: (ns, dicts) => {
    localeCalls.push({ ns, dicts, disposed: false });
    return () => { localeCalls[localeCalls.length - 1].disposed = true; };
  },
  bind: () => (key) => (g.GS_DICT.en[key] === undefined ? key : g.GS_DICT.en[key]),
};
const effects = [];
const ctx = {
  get: (name) => ({ slots: slotsStub, shortcuts: shortcutsStub, locale: localeStub }[name]),
  effect: (fn) => {
    const dispose = fn();
    effects.push(dispose);
    return dispose;
  },
  on: () => {},
};

let mountError = null;
try {
  g.apply(ctx);
} catch (error) {
  mountError = error;
}
ok("applyGlobalSearch 在假 DOM 下不抛错", mountError === null, mountError ? String(mountError) : "");

const overlay = registered.find((entry) => entry.options?.id === g.GS_OVERLAY_ID);
ok("浮层注入 shell.overlay", injected.includes("shell.overlay") && Boolean(overlay) && overlay.options.name === "shell.overlay" && typeof overlay.component === "function");
ok("样式注入到 head（data-plugin 标记）", fakeDocument.head.children.some((el) => el.tagName === "style" && el.dataset.pluginCss === "dsh-science/global-search.css"));

const command = shortcutCalls[0];
ok("注册快捷键 science.search", shortcutCalls.length === 1 && command?.id === g.GS_SHORTCUT_ID && typeof command.label === "function" && command.label() === "Global search");
ok("默认键位 = ⌘⇧K / Ctrl+Shift+K（声明的 profile 一致，且不含 web:linux）",
  g.GS_PROFILES.length === 5 && !g.GS_PROFILES.includes("web:linux")
  && g.GS_PROFILES.every((profile) => command?.defaults?.[profile]?.code === "KeyK"
    && JSON.stringify(command.defaults[profile].modifiers) === JSON.stringify(["primary", "shift"]))
  && command.defaults["web:linux"] === undefined,
  JSON.stringify(command?.defaults));
// 回归护栏：DSH 的 register() 会检查所有声明的 profile，Web/Linux 的默认键位白名单不含
// ⌘⇧K（只放行 ⌘/ ⌘⇧, ⌘⇧.），声明 web:linux 会让注册在所有平台抛错 → 快捷键彻底失效。
ok("bundle 不声明 web:linux 默认键位", !/defaults\[[^\]]*\] = \{ code: "Key[KS]", modifiers: \["primary", "shift"\] \};[\s\S]{0,200}web:linux/.test(bundle)
  && !bundle.includes('"web:macos", "web:windows", "web:linux"]'));
ok("regions 含 page / editable，modals 含自身浮层", Array.isArray(command?.regions) && command.regions.includes("page") && command.regions.includes("editable")
  && command.modals.includes(g.GS_MODAL));
ok("无其它 modal 时 handled 并切换浮层", command.resolve({ modal: null }).status === "handled" && g.gsUi.open === false);
command.resolve({ modal: null }).run();
ok("run() 打开浮层", g.gsUi.open === true);
command.resolve({ modal: g.GS_MODAL }).run();
ok("浮层自身是 modal 时再按一次关闭", g.gsUi.open === false);
ok("其它 modal 打开时放行（pass）", command.resolve({ modal: "settings" }).status === "pass");

ok("注册 locale 词典（zh + en 键一致）", localeCalls.length === 1 && localeCalls[0].ns === g.GS_NS
  && Object.keys(localeCalls[0].dicts.zh).sort().join(",") === Object.keys(localeCalls[0].dicts.en).sort().join(","));

// 侧栏行：追加到「找到项目」下方，且 mount 幂等
const findRow = panelList.children.find((el) => el.attrs["data-dshsci-act"] === "find-session");
const searchRow = panelList.children.find((el) => el.attrs["data-dshsci-act"] === "global-search");
ok("侧栏追加「全局搜索」行（「找到项目」之后、panelList 末尾）", Boolean(findRow) && Boolean(searchRow)
  && panelList.children.indexOf(searchRow) === panelList.children.indexOf(findRow) + 1
  && panelList.lastElementChild === searchRow,
  panelList.children.map((el) => el.attrs["data-dshsci-act"] || el.tagName).join(" → "));
ok("「全局搜索」行复用「找到项目」行样式并带快捷键提示", searchRow.className.includes("dshsci-find-nav") && searchRow.className.includes("dshsci-gs-nav")
  && searchRow.innerHTML.includes("dshsci-gs-nav-kbd") && searchRow.innerHTML.includes("⌘⇧K"));
searchRow.click();
ok("点击侧栏行打开浮层", g.gsUi.open === true);
g.gsUi.set({ open: false });

const before = mutations;
for (let i = 0; i < 3; i += 1) plugin._findSessionTest.findNavMount();
ok("mount 幂等（位置正确时零 DOM 变更，避免 MutationObserver 自触发循环）", mutations === before, `mutations=${mutations - before}`);

panelList.appendChild(new FakeEl("div"));
plugin._findSessionTest.findNavMount();
ok("React 在后面插入原生行后重新排到末尾", panelList.children.map((el) => el.attrs["data-dshsci-act"] || el.tagName).join(" → ") === "div → div → find-session → global-search",
  panelList.children.map((el) => el.attrs["data-dshsci-act"] || el.tagName).join(" → "));

findRow.remove();
searchRow.remove();
plugin._findSessionTest.findNavMount();
ok("注入行被 React 移除后自动补回", panelList.children.map((el) => el.attrs["data-dshsci-act"] || el.tagName).join(" → ") === "div → div → find-session → global-search");

// 同 id 重复注册（插件被重复 apply）时替换旧行，不出现两条一样的入口。
const dupBuild = () => {
  const el = new FakeEl("button");
  el.attrs["data-dshsci-act"] = "dup-row";
  return el;
};
const disposeDupA = plugin._findSessionTest.findNavRegisterExtra({ id: "dup", build: dupBuild });
const disposeDupB = plugin._findSessionTest.findNavRegisterExtra({ id: "dup", build: dupBuild });
ok("同 id 追加行不重复挂载", panelList.children.filter((el) => el.attrs["data-dshsci-act"] === "dup-row").length === 1);
disposeDupB();
disposeDupA();
ok("追加行可被 disposer 移除", !panelList.children.some((el) => el.attrs["data-dshsci-act"] === "dup-row"));

let disposeError = null;
try {
  for (const dispose of effects) if (typeof dispose === "function") dispose();
} catch (error) {
  disposeError = error;
}
ok("卸载清理不抛错", disposeError === null, disposeError ? String(disposeError) : "");
ok("卸载时释放快捷键 / locale / 侧栏行", command.disposed === true && localeCalls[0].disposed === true
  && !panelList.children.some((el) => el.attrs["data-dshsci-act"] === "global-search"));

// 快捷键键位冲突（register 抛错）时不能连带整个插件失败
let conflictError = null;
try {
  g.apply({
    get: (name) => ({ slots: slotsStub, shortcuts: { register: () => { throw new Error("Conflicting shortcut defaults"); } } }[name]),
    effect: undefined,
    on: () => {},
  });
} catch (error) {
  conflictError = error;
}
ok("快捷键注册失败（键位冲突）时静默降级", conflictError === null, conflictError ? String(conflictError) : "");
for (const dispose of effects) if (typeof dispose === "function") dispose();

// locale 回显 key（命名空间未注册 / 词典没命中）时必须退回内置中文词典，不能把 raw key 当文案。
const echoCommands = [];
let echoError = null;
try {
  g.apply({
    get: (name) => ({
      slots: slotsStub,
      shortcuts: { register: (item) => { echoCommands.push(item); return () => {}; } },
      locale: { register: () => () => {}, bind: () => (key) => key },
    }[name]),
    effect: undefined,
    on: () => {},
  });
} catch (error) {
  echoError = error;
}
ok("locale 查不到（回显 key）时退回内置中文词典", echoError === null && echoCommands[0]?.label() === "全局搜索", echoCommands[0]?.label());
for (const dispose of effects) if (typeof dispose === "function") dispose();
delete sandbox.document;

// ── 5. 静态护栏 ───────────────────────────────────────────────────────
console.log("\n== 5. 静态护栏 ==");
ok("bundle 含全局搜索浮层与侧栏行锚点", bundle.includes("dshsci-gs-mask") && bundle.includes("dshsci-gs-panel") && bundle.includes('data-dshsci-act", "global-search"'));
ok("bundle 注册 shell.overlay 浮层", bundle.includes('{ name: "shell.overlay", id: GS_OVERLAY_ID') && bundle.includes("science-global-search"));
ok("bundle 走宿主内容检索 RPC（原样发送字面查询）", bundle.includes("sessions.search(raw, controller.signal)") && bundle.includes("controller.abort()"));
ok("bundle 复用侧栏定位 / 打开 / 题外话定位", bundle.includes("api.locateWorkspace(item.id)") && bundle.includes("api.openSession(item.id)")
  && bundle.includes("asLocateThread(ctx, item.sessionId, item.thread)") && bundle.includes("asOpenAsidePanel(ctx, item.sessionId, item.thread.id)"));
ok("bundle 侧栏行经 findNavRegisterExtra 追加", bundle.includes("findNavRegisterExtra({ id: \"global-search\", build: gsBuildNavRow })") && bundle.includes("findNavExtras"));
// 回归护栏：⌘K 是原生「搜索会话」的默认键位（dsh-client-ui-workspace 的 session.search），
// 全局搜索只能占用 ⌘⇧K，且注册失败必须被吞掉（否则会连带整个 client 插件加载失败）。
ok("全局搜索不占用原生 ⌘K", bundle.includes('{ code: "KeyK", modifiers: ["primary", "shift"] }') && !bundle.includes('{ code: "KeyK", modifiers: ["primary"] }'));
ok("快捷键注册包在 try/catch 里", bundle.includes("全局搜索快捷键注册失败"));
ok("bundle 含测试用纯函数表", bundle.includes("_globalSearchTest") && bundle.includes("gsSplitHighlight"));
ok("源码文件存在（global-search.js 参与拼接）", existsSync(path.join(pkg, "client", "remote-hosts-ui", "src", "global-search.js")));

console.log(`\n结果：${passed} 通过，${failures} 失败`);
process.exit(failures === 0 ? 0 : 1);
