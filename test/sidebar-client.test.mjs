// dsh-science 侧栏增强（client bundle）单元测试 —— 纯函数 + bundle 契约：
//   1. bundle 形状：window.__ModuleLoader__.load({id, factory})、可被 Node 加载
//   2. 纯函数：HTML 转义 / 相对时间 / 平台文案 / 菜单模型 / 菜单夹取 /
//      会话统计 / 置顶列表规范化
//   3. apply 契约：无 DOM（Node）时静默跳过，不抛错
//   4. 静态护栏：bundle 含侧栏锚点与宿主路由、package.json exports["./client"] 未变
// 全部 headless、零依赖。用法：node test/sidebar-client.test.mjs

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
}
vm.createContext(sandbox);
let loadError = null;
try {
  vm.runInContext(bundle, sandbox, { filename: "dsh-science-client.js" });
} catch (error) {
  loadError = error;
}
ok("bundle 可执行且注册 ModuleLoader 模块", loadError === null && loaded !== null && typeof loaded.factory === "function", loadError ? String(loadError) : "");
ok("bundle id 为 dsh-science", loaded?.id === "dsh-science");

const reactStub = {
  createElement: () => ({}),
  useState: () => [],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
}
const plugin = loaded.factory((name) => (name === "react" ? reactStub : undefined));
ok("factory 返回插件对象（name/inject/apply）", plugin?.name === "remote-hosts-ui" && Array.isArray(plugin?.inject) && typeof plugin?.apply === "function");
ok("插件导出侧栏纯函数表", plugin?._sidebarTest && typeof plugin._sidebarTest.sbRelativeTime === "function");

// ── 2. apply 的降级契约（无 DOM 的 Node 环境）──────────────────────────
console.log("\n== 2. apply 降级 ==");
let applyError = null;
try {
  plugin.apply({ get: () => undefined, effect: undefined, on: () => {} });
} catch (error) {
  applyError = error;
}
ok("无 DOM / 无 slots 时 apply 静默返回", applyError === null, applyError ? String(applyError) : "");

// ── 3. 纯函数 ─────────────────────────────────────────────────────────
console.log("\n== 3. 纯函数 ==");
const t = plugin._sidebarTest;

ok("sbEscapeHtml 转义 5 类字符", t.sbEscapeHtml(`<a href="x">'&'</a>`) === "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
ok("sbEscapeHtml null/undefined → 空串", t.sbEscapeHtml(null) === "" && t.sbEscapeHtml(undefined) === "");

const now = Date.parse("2026-10-18T12:00:00Z");
ok("sbRelativeTime 60s 内 → 刚刚", t.sbRelativeTime(now - 30 * 1000, now) === "刚刚");
ok("sbRelativeTime 分钟级", t.sbRelativeTime(now - 5 * 60 * 1000, now) === "5 分钟前");
ok("sbRelativeTime 小时级", t.sbRelativeTime(now - 3 * 60 * 60 * 1000, now) === "3 小时前");
ok("sbRelativeTime 昨天", t.sbRelativeTime(now - 30 * 60 * 60 * 1000, now) === "昨天");
ok("sbRelativeTime 天级", t.sbRelativeTime(now - 3 * 24 * 60 * 60 * 1000, now) === "3 天前");
ok("sbRelativeTime 超过 7 天 → 日期", /^\d{4}-\d{2}-\d{2}$/.test(t.sbRelativeTime(now - 30 * 24 * 60 * 60 * 1000, now)));
ok("sbRelativeTime 非法值 → 空串", t.sbRelativeTime(0, now) === "" && t.sbRelativeTime("", now) === "");

ok("sbRevealLabel darwin → Finder", t.sbRevealLabel("darwin") === "在 Finder 中显示");
ok("sbRevealLabel win32 → 资源管理器", t.sbRevealLabel("win32") === "在资源管理器中显示");
ok("sbRevealLabel linux → 文件管理器", t.sbRevealLabel("linux") === "在文件管理器中显示");

const unpinnedMenu = t.sbMenuModel({ pinned: false, platform: "darwin" });
const pinnedMenu = t.sbMenuModel({ pinned: true, platform: "darwin" });
ok("菜单含 7 个可点击项 + 1 个分隔符", unpinnedMenu.filter((x) => !x.sep).length === 7 && unpinnedMenu.filter((x) => x.sep).length === 1);
ok("菜单含「编辑项目…」项", unpinnedMenu.some((x) => x.act === "edit-workspace" && x.label.includes("编辑项目")));
ok("未置顶 → 置顶项目", unpinnedMenu[0].act === "pin" && unpinnedMenu[0].label === "置顶项目");
ok("已置顶 → 取消置顶项目", pinnedMenu[0].act === "unpin" && pinnedMenu[0].label === "取消置顶项目");
ok("菜单含在 Finder 中显示 / 打开目录 / 复制路径", ["reveal", "open", "copy"].every((act) => unpinnedMenu.some((x) => x.act === act)));

const clamped = t.sbClampMenuPosition(1500, 900, 300, 260, 1400, 950);
ok("菜单越界时夹取到视口内", clamped.left + 300 <= 1400 && clamped.top + 260 <= 950 && clamped.left >= 8 && clamped.top >= 8, JSON.stringify(clamped));
const normal = t.sbClampMenuPosition(100, 120, 240, 200, 1400, 950);
ok("菜单未越界时保持原位", normal.left === 100 && normal.top === 120);

const stats = t.sbSessionStats({ sessionIds: ["a", "b", "c", "d"] }, {
  a: { blank: false, running: false, updatedAt: now - 60 * 1000 },
  b: { blank: false, running: true, updatedAt: now - 5 * 60 * 1000 },
  c: { blank: true, running: true, updatedAt: now },
  d: undefined,
});
ok("sbSessionStats 统计非空白会话", stats.count === 2, JSON.stringify(stats));
ok("sbSessionStats 运行中数量", stats.running === 1);
ok("sbSessionStats 最近活跃", stats.lastActive === now - 60 * 1000);
ok("sbSessionStats 缺省安全", t.sbSessionStats(undefined, undefined).count === 0);

const pins = t.sbNormalizePins([
  { workspaceId: "w1", path: "/p/one", title: "one", pinnedAt: "2026-10-18T01:00:00Z" },
  { workspaceId: "w1", title: "dup" },
  { workspaceId: "", title: "no-id" },
  { title: "no-workspace-id" },
  null,
  { workspaceId: "w2" },
]);
ok("sbNormalizePins 去重 / 去坏条目", pins.length === 2 && pins[0].workspaceId === "w1" && pins[1].workspaceId === "w2", JSON.stringify(pins));
ok("sbNormalizePins 缺字段补空串", pins[1].path === "" && pins[1].title === "" && pins[1].pinnedAt === "");

// ── 3b. 「找到项目」：轮转顺序 + 侧栏行动作 ─────────────────────────
console.log("\n== 3b. 「找到项目」==");
ok("导出 sbFindNextSection", typeof t.sbFindNextSection === "function");
ok("轮转顺序为 recents → pinned → workspace（与侧栏自上而下一致）", Array.isArray(t.sbFindSections) && t.sbFindSections.join(",") === "recents,pinned,workspace");
ok("首击（无上次）落到最近", t.sbFindNextSection("", ["recents", "pinned", "workspace"]) === "recents");
ok("最近之后 → 置顶", t.sbFindNextSection("recents", ["recents", "pinned", "workspace"]) === "pinned");
ok("置顶之后 → 工作区", t.sbFindNextSection("pinned", ["recents", "pinned", "workspace"]) === "workspace");
ok("工作区之后回到最近（循环）", t.sbFindNextSection("workspace", ["recents", "pinned", "workspace"]) === "recents");
ok("跳过不存在的栏（无最近 → 置顶）", t.sbFindNextSection("", ["pinned", "workspace"]) === "pinned");
ok("跳过不存在的栏（无最近/置顶 → 工作区）", t.sbFindNextSection("", ["workspace"]) === "workspace");
ok("无可用栏返回 null", t.sbFindNextSection("", []) === null && t.sbFindNextSection("pinned", []) === null);
ok("未知 lastKind 从最近重新开始", t.sbFindNextSection("bogus", ["pinned", "workspace"]) === "pinned");

// 工作区反查/嵌套（cwd 兜底与祖先展开的纯函数）
ok("sbNormalizePathKey 去尾斜杠 + 统一分隔符", t.sbNormalizePathKey("/a/b/") === "/a/b" && t.sbNormalizePathKey("C:\\x\\y") === "C:/x/y");
ok("sbNormalizePathKey 空值安全", t.sbNormalizePathKey(null) === "" && t.sbNormalizePathKey(undefined) === "" && t.sbNormalizePathKey("/") === "/");
const wsList = [
  { workspaceId: "w1", path: "/repo/a" },
  { workspaceId: "w2", path: "/repo/a/b/" },
  { workspaceId: "w3", path: "/elsewhere/c" },
];
ok("sbFindWorkspaceByCwd 命中（忽略末尾斜杠）", t.sbFindWorkspaceByCwd(wsList, "/repo/a/b")?.workspaceId === "w2");
ok("sbFindWorkspaceByCwd 未命中 → null", t.sbFindWorkspaceByCwd(wsList, "/repo/a/b/c") === null && t.sbFindWorkspaceByCwd(wsList, "") === null && t.sbFindWorkspaceByCwd(undefined, "/x") === null);
const ancestorIds = t.sbFindWorkspaceAncestors(wsList, "/repo/a/b/c", "w2");
ok("sbFindWorkspaceAncestors 只列路径祖先（按长度升序、排除自身）", JSON.stringify(ancestorIds) === JSON.stringify(["w1"]), JSON.stringify(ancestorIds));
ok("sbFindWorkspaceAncestors 祖先按前缀判定（/repo/a 是 /repo/a/b 的父目录）", JSON.stringify(t.sbFindWorkspaceAncestors(wsList, "/repo/a/b", "w2")) === JSON.stringify(["w1"]));
ok("sbFindWorkspaceAncestors 根级工作区无祖先", t.sbFindWorkspaceAncestors(wsList, "/elsewhere/c", "w3").length === 0);
ok("sbFindWorkspaceAncestors 无前缀关系 → 空", t.sbFindWorkspaceAncestors(wsList, "/other/x", "w9").length === 0);

const findMeta = plugin._findSessionTest;
ok("导出侧栏行动作契约（panelList / class / 文案）",
  findMeta?.panelListSelector === '[class*="_panelList"]' && findMeta?.navClass === "dshsci-find-nav" && findMeta?.label === "找到项目" && findMeta?.hook === "find-session",
  JSON.stringify(findMeta));
ok("不再注册会话头部动作（按钮已移到侧栏）", findMeta?.slotName === undefined && findMeta?.slotId === undefined && findMeta?.slotOrder === undefined);

const pick = findMeta?.pickSessionId;
ok("当前会话解析：mainReference 优先", typeof pick === "function" && pick({ mainReference: "s-main", conversation: "s-dom", selectedRow: "s-row" }) === "s-main");
ok("当前会话解析：无 reference 时用对话 DOM", pick({ mainReference: "", conversation: "s-dom", selectedRow: "s-row" }) === "s-dom");
ok("当前会话解析：DOM 也没有时用侧栏选中行", pick({ selectedRow: "s-row" }) === "s-row");
ok("当前会话解析：都没有 → 空串", pick({}) === "" && pick(undefined) === "");

const slotRegistrations = [];
const slotsStub = {
  inject: (name, factory) => { slotRegistrations.push({ injected: name }); const dispose = factory(); return typeof dispose === "function" ? dispose : () => {}; },
  register: (options) => { slotRegistrations.push({ registered: options }); return () => {}; },
};
let registerError = null;
try {
  plugin.apply({ get: (name) => (name === "slots" ? slotsStub : undefined), effect: undefined, on: () => {} });
} catch (error) {
  registerError = error;
}
ok("apply 在无 DOM 时静默跳过侧栏行动作注入", registerError === null, registerError ? String(registerError) : "");
ok("apply 未注册会话头部动作", !slotRegistrations.some((item) => item.registered?.id === "find-session" || item.injected === "conversation.session.header.actions"));

// ── 4. 静态护栏 ───────────────────────────────────────────────────────
console.log("\n== 4. 静态护栏 ==");
ok("bundle 含侧栏注入锚点", bundle.includes("data-dshsci-section") && bundle.includes("dshsci-pinned-row"));
ok("bundle 含宿主路由前缀", bundle.includes("/dsh-science/sidebar/"));
ok("bundle 含原生行锚点（data-row-key workspace:）", bundle.includes('[data-row-key^="workspace:"]'));
ok("bundle 含原生「…」菜单增强锚点", bundle.includes("data-dshsci-native-item") && bundle.includes("sbMenuModel"));
ok("悬停卡只做状态展示（不含操作按钮实现）", bundle.includes("dshsci-hover-stats") && !bundle.includes("dshsci-hover-actions") && !bundle.includes("dshsci-mini"));
ok("bundle 含三段式 section（置顶与最近）", bundle.includes("dshsci-section-head") && bundle.includes("dshsci-recent-row") && bundle.includes("data-dshsci-section"));
// 回归护栏：中段滚动容器的 overflow 必须带 !important，否则会被原生 regionArea 的
// overflow:hidden 覆盖，导致侧栏无法用鼠标滚轮滚动、下方项目被裁切。
ok("中段滚动容器 overflow 强制 auto（!important）", bundle.includes('overflow-y:auto!important') && bundle.includes('data-dshsci-scroll="1"'));
ok("最近会话经 uiWorkspace.openSession 打开", bundle.includes("uiWorkspace") && bundle.includes("openSession"));
ok("编辑项目对话框与目录选择存在", bundle.includes("openEditDialog") && bundle.includes("dshsci-edit-path") && bundle.includes("pickDirectory"));
// 「找到项目」：侧栏「更多」下方的一行动作 + 侧栏定位/高亮（置顶 → 工作区 → 最近 轮转）。
ok("bundle 含「找到项目」侧栏行动作", bundle.includes("找到项目") && bundle.includes("dshsci-find-nav") && bundle.includes('data-dshsci-act", "find-session"'));
ok("bundle 挂到原生 panelList 末尾（「更多」下方）", bundle.includes('class*="_panelList"') && bundle.includes("list.appendChild(findNavEl)"));
ok("bundle 支持在「找到项目」下方追加行（全局搜索）", bundle.includes("findNavRegisterExtra") && bundle.includes("findNavExtras"));
ok("bundle 不再注册会话头部动作", !bundle.includes('conversation.session.header.actions'));
ok("bundle 含侧栏定位高亮样式与三栏锚点", bundle.includes("dshsci-find-hit") && bundle.includes("dshsci-pinned-session") && bundle.includes('data-row-key="session:') && bundle.includes("dshsci-recent-row"));
ok("bundle 暴露 sbFindSessionApi 给头部按钮", bundle.includes("sbFindSessionApi") && bundle.includes("locateNext"));
// 回归护栏：启动时的 pins 读取若慢返回，不能覆盖用户刚完成的 pin/unpin（否则表现为点一次不生效、再点一次才生效）。
ok("置顶写入防过期快照覆盖", bundle.includes("pinsRevision") && bundle.includes("mutatePins") && bundle.includes("fetchPins"));
// 回归护栏：注入的 section 标题与置顶/最近行必须跟随宿主左侧栏的继承内缩变量，
// 否则 DSH 改版后「置顶 / 最近」的 caret、图标、标题会比原生「工作区」整体左移 4~8px。
ok("标题/行起始内缩使用宿主 --dsh-sidebar-row-padding", (bundle.match(/padding-left:var\(--dsh-sidebar-row-padding,/g) || []).length >= 4);
ok("注入标题正文与原生 .sectionLabel 同步 -1px 光学左移", bundle.includes(".dshsci-section-label{position:relative;left:-1px}") && bundle.includes('class="dshsci-section-label"'));
// 会话行的展开水位提示与标题列对齐（行内缩 + 16px 状态位 + 6px 间距）。
ok("「展开其余 N 个会话」与置顶会话标题同列", bundle.includes("padding-left:calc(var(--dsh-sidebar-row-padding,8px) + 16px + 6px)"));
// 回归护栏：中段标题吸顶常驻（上下滚动只滚项目/会话列表，标题不滚走）。
// 注入的两个 section 必须 display:contents，否则 sticky 的包含块只有自身高度，一滚出该段标题就消失。
ok("注入 section 用 display:contents 扩大 sticky 包含块",
  bundle.includes('[data-dshsci-section="pinned"]:not(.is-hidden)')
  && bundle.includes('[data-dshsci-section="recents"]:not(.is-hidden){display:contents}')
  && bundle.includes('[data-dshsci-section="recents"] > *{flex:0 0 auto;min-height:0}'));
ok("三行标题 sticky 吸顶（最近 top:0 / 置顶 top:36px / 工作区 top:72px）",
  bundle.includes('> .dshsci-section-head{top:0;z-index:6}')
  && bundle.includes('> .dshsci-section-head{top:36px;z-index:5}')
  && bundle.includes("position:sticky;top:72px"));
ok("吸顶标题铺底 + 滚动内边距（内容滚到标题底下不重叠）", bundle.includes("background:var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#1b1b1c))")
  && bundle.includes("background:var(--dsw-alias-bg-layer-3,#353638)")
  && bundle.includes("scroll-padding-top:108px"));
// 回归护栏：吸顶标题必须不透明。半透明铺底会让下面滚过的行透出来；backdrop-filter 在滚动
// 容器里还会把虚化区域画到标题框外（表现为整片发灰），所以两者都不允许出现在吸顶样式里。
ok("吸顶标题不透明（不允许 backdrop-filter / 半透明铺底）", !bundle.includes("backdrop-filter:")
  && !bundle.includes("-webkit-backdrop-filter:") && !bundle.includes("color-mix(in srgb,var(--dsw-specific-sidebar-fill,#1b1b1c) 72%"));
ok("原生「工作区」标题吸顶时清掉 margin-top:2px（不留缝）", bundle.includes('[data-dshsci-browser="1"] > [class*="_sectionHeader"]{margin-top:0}'));
// #19：复用同一组 DOM 节点，模拟窗口和导航行分别变化。
{
  let resize, wheel, disconnected = false;
  const observed = new Set();
  sandbox.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(node) { observed.add(node); }
    disconnect() { disconnected = true; }
  };
  const element = () => ({
    setAttribute(key, value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; },
  });
  const viewport = {
    ...element(), clientHeight: 531, scrollTop: 120,
    addEventListener(type, fn) { if (type === "wheel") wheel = fn; },
    removeEventListener(type, fn) { if (type === "wheel" && wheel === fn) wheel = null; },
  };
  const panel = { height: 550, getBoundingClientRect() { return this; } };
  const region = { ...element(), isConnected: true, clientHeight: 0, scrollHeight: 1014, scrollTop: 0 };
  const dispose = t.sbWatchViewport(viewport, panel, region);
  const native = () => !wheel && !viewport["data-dshsci-viewport"] && !region["data-dshsci-region"];
  ok("导航高于视口时保留原生滚动并观察两者", native() && observed.has(viewport) && observed.has(panel));
  viewport.clientHeight = 650;
  resize();
  ok("剩余空间不足以显示吸顶标题和内容时保持原生滚动", native());
  viewport.clientHeight = 760;
  resize();
  ok("窗口变高后固定导航并清除外层滚动偏移", viewport["data-dshsci-viewport"] === "1"
    && region["data-dshsci-region"] === "1" && viewport.scrollTop === 0 && typeof wheel === "function");
  let prevented = 0, stopped = 0;
  const event = { deltaY: 120, preventDefault() { prevented++; }, stopPropagation() { stopped++; } };
  wheel(event);
  region.clientHeight = 1014;
  wheel(event);
  ok("中段高度为零或无溢出时不吞滚轮", !prevented && !stopped && !region.scrollTop);
  region.clientHeight = 202;
  wheel(event);
  ok("固定导航上的滚轮转给可滚动中段", prevented === 1 && stopped === 1 && region.scrollTop === 120);
  panel.height = 760;
  resize();
  ok("导航增加到与视口等高时解除接管", native());
  panel.height = 550;
  resize();
  ok("导航缩短后恢复接管", typeof wheel === "function");
  dispose();
  ok("卸载时解除观察、滚轮和布局标记", disconnected && native());
  delete sandbox.ResizeObserver;
}

// 回归护栏：DSH 0.2.2 把「插件 / 自动化任务 / 更多」导航也放进了外壳滚动视口（scrollArea），
// 并且给「工作区」区块单独绑定滚动 → 页面上出现「两种滚动模式」、导航会跟着滚走。
// 插件必须接管视口：导航固定、只让中段一个容器滚，并拦掉 shell 的 handoff wheel 监听。
ok("0.2.2 视口模式：外壳 scrollArea 改成固定列、只让中段滚", bundle.includes('[data-dshsci-viewport="1"]{display:flex!important')
  && bundle.includes('[data-dshsci-viewport="1"] > [data-dshsci-region="1"]{flex:1 1 auto!important;min-height:0!important}')
  && bundle.includes('_scrollArea'));
ok("0.2.2 视口模式：取消区块限高与区块内部滚动（避免第二个滚动条）", bundle.includes("max-height:none!important;overflow:visible")
  && bundle.includes("overflow-y:visible!important"));
ok("0.2.2 视口模式：capture 拦掉外壳 handoff wheel（中段/导航分别处理）", bundle.includes('addEventListener("wheel", onViewportWheel, { capture: true, passive: false })')
  && bundle.includes("findShellViewport")
  && bundle.includes("event.stopPropagation()"));
// 回归护栏：滚到下方时标题不能消失。工作区区块根节点 display:contents 把标题的
// sticky 包含块扩到整个中段（折叠 / 滚过工作区内容后仍钉在 72px）。
ok("0.2.2 视口模式：工作区标题常驻（root display:contents + 三行标题各钉其位）",
  bundle.includes('[data-dshsci-viewport="1"] [data-dshsci-browser="1"]{display:contents!important}')
  && bundle.includes('[data-dshsci-viewport="1"] [data-dshsci-scroll="1"]{scroll-padding-top:108px}'));
// 「最近」移到「置顶」上方：挂载顺序必须是 最近 → 置顶 → 工作区（原生浏览区）。
ok("最近 section 插在置顶 section 之前", bundle.includes('region.insertBefore(state.recentsEl, state.pinnedEl)')
  && bundle.includes("region.insertBefore(state.pinnedEl, wrapper)"));
// 「最近」默认 5 条 + 「展开更多」每次 +5。
ok("最近默认展示 5 条并提供「展开更多」", bundle.includes("const RECENTS_WATERMARK = 5")
  && bundle.includes('data-dshsci-act="recents-more"') && bundle.includes(">展开更多</button>")
  && bundle.includes("recents.slice(0, Math.max(RECENTS_WATERMARK, state.recentsWatermark))"));
const pkgJson = JSON.parse(readFileSync(path.join(pkg, "package.json"), "utf8"));
ok("package.json exports[\"./client\"] 指向 bundle", pkgJson?.exports?.["./client"] === "./client/remote-hosts-ui/lib/client.js");
ok("dsh.client 声明保留 web platform", pkgJson?.dsh?.client?.platform === "web");
ok("源码文件存在（sidebar.js 参与拼接）", existsSync(path.join(pkg, "client", "remote-hosts-ui", "src", "sidebar.js")));

console.log(`\n结果：${passed} 通过，${failures} 失败`);
process.exit(failures === 0 ? 0 : 1);
