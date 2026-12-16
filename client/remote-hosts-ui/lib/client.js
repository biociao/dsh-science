window.__ModuleLoader__.load({
	id: "dsh-science",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const React = require("react");
		const h = React.createElement;
		//#region dsh-science/client/remote-hosts-ui/src
// dsh-science Codex 式侧栏增强 —— Client 侧（DOM 增强，纯浏览器 API + fetch）
//
// 背景：DSH 的左侧栏（brand / New session / 全局面板行 / 工作区·会话浏览区 / 设置）
// 中，浏览区由 shell 的 `sidebar.workspaces` **single slot** 提供，插件无法再注册
// 第二个 occupant。因此本文件的增强走 DOM 层：在真实侧栏 DOM 上叠加
//
//   1. 「置顶」项目区（pinned projects）：工作区行右键「置顶项目」后出现在会话列表上方，
//      可点击展开/收起对应工作区、可悬停看项目卡、可右键管理；
//   2. 工作区行右键菜单：置顶/取消置顶、在 Finder 中显示、打开项目目录、复制路径、
//      在新会话中打开项目、展开/收起会话（原生「...」菜单只有重命名/移除）；
//   3. 悬停信息：原生工作区悬停卡（名称/路径/创建时间）追加上「会话数 / 最近活跃 /
//      已置顶」与快捷操作；置顶区行有独立项目卡。
//
// 数据：优先读取平台 client 服务（ctx.get("workspaces") / ctx.get("sessions")）的
// 快照（与原生列表同一份数据）；置顶状态与「在文件管理器中打开」经宿主路由
// /dsh-science/sidebar/*（engines/sidebar-ui.mjs）落地，置顶按 workspaceId 持久化在
// $DSH_HOME/dsh-science/sidebar.json。
//
// 稳定性：所有 DOM 锚点都基于 DSH 语义属性而非 CSS Module 哈希类名
// （[data-row-key^="workspace:"]、role、aria-label、原生 hover 卡的 *_hoverContent 局部名），
// 并用 MutationObserver 在 React 重渲染后自动恢复注入节点。

// ── 主题与样式（全部走 shell 的 --dsw-alias-* 变量，亮/暗色自动适配）──────────
const SIDEBAR_CSS = `
.dshsci-section{flex:none;display:flex;flex-direction:column;min-width:0;margin:2px 0 0}
.dshsci-section.is-hidden{display:none}
/* 起始内缩跟随宿主 sectionHeader 的 --dsh-sidebar-row-padding（0.2.1 起为 12px，等于
   「行内缩 9px + 3px paint inset」），这样注入的 caret / 标题与原生「工作区」标题在
   同一 x，也能对齐原生项目行/会话行的 16px 图标列；旧宿主没有该变量时退回 4px。 */
.dshsci-section-head{display:flex;align-items:center;gap:4px;height:36px;padding:0 4px;padding-left:var(--dsh-sidebar-row-padding,4px);color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:20px;font-weight:400;user-select:none}
.dshsci-section-head-btn{display:inline-flex;align-items:center;gap:4px;border:0;background:0 0;color:inherit;font:inherit;font-weight:inherit;cursor:pointer;padding:0;border-radius:4px}
.dshsci-section-head-btn:focus-visible{outline:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));outline-offset:2px}
/* 与原生 .sectionLabel 同步的 1px 光学左移，让两段标题的正文墨迹落在同一 x。 */
.dshsci-section-label{position:relative;left:-1px}
.dshsci-section-caret{display:inline-flex;transition:transform .12s ease;transform:rotate(90deg);opacity:.85}
.dshsci-section.is-collapsed .dshsci-section-caret{transform:rotate(0deg)}
.dshsci-section-count{margin-inline-start:auto;font-size:11px;font-variant-numeric:tabular-nums;opacity:.9}
.dshsci-section-body{display:flex;flex-direction:column;gap:1px;min-width:0}
.dshsci-section.is-collapsed .dshsci-section-body{display:none}
.dshsci-section-empty{padding:2px 8px 8px;padding-left:var(--dsh-sidebar-row-padding,8px);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsci-recent-row{position:relative;display:flex;align-items:center;gap:6px;height:28px;min-width:0;padding:0 6px;padding-left:var(--dsh-sidebar-row-padding,6px);border-radius:var(--dsw-radius-md,8px);cursor:pointer;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;user-select:none}
.dshsci-recent-row:hover,.dshsci-recent-row:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dshsci-recent-ico{display:inline-flex;flex:none;width:16px;height:16px;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.dshsci-recent-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-recent-time{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dshsci-recent-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary)}
.dshsci-workspaces-toggle{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px;padding:0;border:0;background:0 0;color:inherit;font:inherit;cursor:pointer;border-radius:4px}
.dshsci-workspaces-toggle:focus-visible{outline:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));outline-offset:2px}
/* 整个中段（置顶 + 工作区 + 最近）共用一个滚动容器：置顶/最近不再各自限高滚动，
   避免展开大量会话时把「工作区 / 最近」挤掉。overflow 必须 !important：原生
   regionArea 的 overflow:hidden 与属性选择器同权重且加载更晚，不加 !important
   会被覆盖成 hidden（内容被裁切、鼠标滚轮无法滚动）。 */
[data-dshsci-scroll="1"]{overflow-y:auto!important;overflow-x:hidden!important;min-height:0;scroll-padding-top:108px}
[data-dshsci-scroll="1"] > div:not([data-dshsci-section]){flex:0 0 auto;min-height:0}
[data-dshsci-scroll="1"] [data-dshsci-browser="1"]{flex:0 0 auto;height:auto;min-height:0;max-height:none!important;overflow:visible}
[data-dshsci-scroll="1"] [data-dshsci-browser="1"] > [class*="_listArea"]{flex:0 0 auto;min-height:0;overflow:visible!important;overflow-y:visible!important}
[data-dshsci-scroll="1"] [class*="_treeBody"]{flex:0 0 auto;min-height:0;height:auto}
[data-dshsci-scroll="1"] [class*="_list"]{flex:0 0 auto!important;height:auto!important;max-height:none!important;overflow:visible!important;padding-bottom:8px}
[data-dshsci-scroll="1"] [class*="_fade"]{display:none}
[data-dshsci-scroll="1"] .dshsci-section-body{overflow:visible;max-height:none}
/* ── DSH 0.2.2+：外壳视口（scrollArea）也会滚动，页面上出现「两种滚动模式」 ──────
   0.2.2 把「插件 / 自动化任务 / 更多」导航行也放进了外壳自己的滚动视口，并给「工作区」
   区块单独绑定滚动（scroll handoff）。结果是：向下滚时导航先被滚走（插件…整块消失），
   同时外壳视口和区块列表各有一个滚动条。这里把外壳视口改成**不滚动的固定列**：
   导航行留在顶部，只有中段 regionArea 滚动 —— 导航与「置顶」标题都不动，
   「工作区 / 最近」标题按 top:0 / 36px 分组吸顶（滚动到置顶下方就停住）。
   · 视口原来的 grid 三列（4px / 1fr / padding-2px）与左右负 margin 用 padding 还原，
     注入行与原生行横向对齐不变；:before/:after 两个网格占位在 flex 下自然为 0 高。
   · 视口上的 wheel 监听由 JS 在 capture 阶段拦掉（外壳的 handoff 会 preventDefault
     并把滚动量分给「视口 + 区块」，中段收不到滚轮），见 applySidebar 里的 onViewportWheel。 */
[data-dshsci-viewport="1"]{display:flex!important;flex-direction:column!important;overflow:hidden!important;padding-left:4px!important;padding-right:calc(var(--dsh-sidebar-inline-padding,8px) - 2px)!important}
[data-dshsci-viewport="1"] > [class*="_panelList"]{flex:0 0 auto!important}
[data-dshsci-viewport="1"] > [data-dshsci-region="1"]{flex:1 1 auto!important;min-height:0!important}
/* 「工作区」区块的根节点用 display:contents 退掉自己的盒子：这样原生「工作区」标题的
   sticky 包含块从「这一小段工作区」扩到整个中段 —— 否则工作区一折叠（只剩 36px 标题）或
   滚过工作区内容后，标题就跟着滚出/被「最近」标题顶掉，表现为「工作区消失」。
   0.2.1 的根节点带 padding-right，退掉盒子会改宽度，所以只在 0.2.2 视口模式启用。 */
[data-dshsci-viewport="1"] [data-dshsci-browser="1"]{display:contents!important}
/* 0.2.2 视口模式下三行标题都常驻（最近 0 / 置顶 36 / 工作区 72），所以滚动内边距按三行算。 */
[data-dshsci-viewport="1"] [data-dshsci-scroll="1"]{scroll-padding-top:108px}
/* ── 标题常驻（吸顶）：上下滚动中段时只让项目 / 会话列表滚 ─────────────────────
   自上而下三行标题各自钉在自己的位置：「最近」钉在滚动区顶部（0px）、「置顶」钉在 36px、
   原生「工作区」钉在 72px，并且**都一直留在那里**（不随内容滚走、互不顶掉）。三行标题都铺
   不透明底色，列表从标题底下滚过去。
   · 注入的两个 section 用 display:contents 退掉自己的盒子 —— 这样 sticky 的包含块变成整个
     regionArea；否则标题只在「自己那一小段」内生效，一滚出该段就跟着消失。
   · 原生「工作区」标题自带 margin-top:2px，吸顶时归零，避免和上一行标题之间露出 2px 缝。
   · 背景必须**不透明**：滚动内容会从标题底下穿过，半透明/backdrop-filter 会让文字透出来，
     而且 backdrop-filter 在滚动容器里还可能把虚化区域画到标题框外（表现为整片发灰）。
     侧栏非 macOS 时是实色 --dsw-specific-sidebar-fill，标题用同色即完全贴合；macOS 侧栏
     由系统毛玻璃材质着色（外观随壁纸变），用不透明的 --dsw-alias-bg-layer-3 近似该材质色
     （深色主题 #353638，浅色主题 #fff），标题行与侧栏底色基本一致、且完全挡住下面的列表。
   · 侧栏收起为 rail / 进入搜索视图时 resetScrollMarkers 会摘掉 data-dshsci-scroll，
     这些规则随之失效，恢复原生滚动行为。 */
[data-dshsci-scroll="1"] [data-dshsci-section="pinned"]:not(.is-hidden),
[data-dshsci-scroll="1"] [data-dshsci-section="recents"]:not(.is-hidden){display:contents}
[data-dshsci-scroll="1"] [data-dshsci-section="pinned"] > *,
[data-dshsci-scroll="1"] [data-dshsci-section="recents"] > *{flex:0 0 auto;min-height:0}
[data-dshsci-scroll="1"] [data-dshsci-section="pinned"] > .dshsci-section-head,
[data-dshsci-scroll="1"] [data-dshsci-section="recents"] > .dshsci-section-head,
[data-dshsci-scroll="1"] [data-dshsci-browser="1"] > [class*="_sectionHeader"]{position:sticky;top:72px;z-index:4;border-radius:0;background:var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#1b1b1c))}
[data-dshsci-scroll="1"] [data-dshsci-browser="1"] > [class*="_sectionHeader"]{margin-top:0}
[data-dshsci-scroll="1"] [data-dshsci-section="pinned"] > .dshsci-section-head{top:36px;z-index:5}
[data-dshsci-scroll="1"] [data-dshsci-section="recents"] > .dshsci-section-head{top:0;z-index:6}
[data-platform=darwin] [data-dshsci-scroll="1"] [data-dshsci-section="pinned"] > .dshsci-section-head,
[data-platform=darwin] [data-dshsci-scroll="1"] [data-dshsci-section="recents"] > .dshsci-section-head,
[data-platform=darwin] [data-dshsci-scroll="1"] [data-dshsci-browser="1"] > [class*="_sectionHeader"]{background:var(--dsw-alias-bg-layer-3,#353638)}
[data-dshsci-workspaces="collapsed"] .dshsci-workspaces-toggle .dshsci-section-caret{transform:rotate(0deg)}
[data-dshsci-workspaces="collapsed"] > [class*="_listArea"]{display:none!important}
[data-dshsci-workspaces="collapsed"] [class*="_sectionHeader"]{justify-content:flex-start}
[data-dshsci-workspaces="collapsed"] [class*="_sectionHeader"] [class*="_searchSlot"],
[data-dshsci-workspaces="collapsed"] [class*="_sectionHeader"] [class*="_headerActions"]{display:none!important}
.dshsci-pinned-row{position:relative;display:flex;align-items:center;gap:6px;height:34px;min-width:0;padding:0 8px;padding-left:var(--dsh-sidebar-row-padding,8px);border-radius:var(--dsw-radius-md,8px);cursor:pointer;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;user-select:none}
.dshsci-pinned-row:hover,.dshsci-pinned-row:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dshsci-pin-ico{display:inline-flex;flex:none;width:16px;height:16px;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.dshsci-pinned-row .dshsci-pinned-caret{display:none}
.dshsci-pinned-row:hover .dshsci-pinned-caret,.dshsci-pinned-row:focus-within .dshsci-pinned-caret{display:inline-flex}
.dshsci-pinned-row:hover .dshsci-pin-ico,.dshsci-pinned-row:focus-within .dshsci-pin-ico{display:none}
.dshsci-pinned-row:hover .dshsci-row-pin{opacity:0}
.dshsci-pinned-more{display:none;flex:none;align-items:center;justify-content:center;width:20px;height:20px;border:0;border-radius:6px;background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0}
.dshsci-pinned-row:hover .dshsci-pinned-more,.dshsci-pinned-row:focus-within .dshsci-pinned-more{display:inline-flex}
.dshsci-pinned-more:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsci-pinned-edit{display:none;flex:none;align-items:center;justify-content:center;width:20px;height:20px;border:0;border-radius:6px;background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0}
.dshsci-pinned-row:hover .dshsci-pinned-edit,.dshsci-pinned-row:focus-within .dshsci-pinned-edit{display:inline-flex}
.dshsci-pinned-edit:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsci-row-edit{display:none;flex:none;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer}
[data-row-key^="workspace:"]:hover .dshsci-row-edit,[data-row-key^="workspace:"]:focus-within .dshsci-row-edit{display:inline-flex}
.dshsci-row-edit:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsci-modal-mask{position:fixed;inset:0;z-index:2147483100;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;padding:24px}
.dshsci-modal{box-sizing:border-box;width:min(430px,100%);border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 24px 64px rgba(0,0,0,.28);padding:18px;display:flex;flex-direction:column;gap:13px;font-size:13px}
.dshsci-modal-title{font-size:15px;font-weight:600;line-height:22px}
.dshsci-field{display:flex;flex-direction:column;gap:5px}
.dshsci-label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dshsci-input{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:0 0;color:var(--dsw-alias-label-primary);font:inherit}
.dshsci-input:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.dshsci-path-row{display:flex;gap:8px}
.dshsci-path-row .dshsci-input{flex:1;min-width:0;font-family:ui-monospace,Menlo,monospace;font-size:12px}
.dshsci-hint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsci-hint-warn{color:var(--dsw-alias-state-warn-primary)}
.dshsci-modal-error{font-size:12px;line-height:16px;color:var(--dsw-alias-state-error-primary);min-height:16px}
.dshsci-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:2px}
.dshsci-btn{height:30px;padding:0 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:15px;background:0 0;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dshsci-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshsci-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.dshsci-btn:disabled{opacity:.55;cursor:default}
.dshsci-pinned-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-count{flex:none;font-size:11px;line-height:16px;padding:0 6px;border-radius:99px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dshsci-pinned-new{display:none;flex:none;align-items:center;justify-content:center;width:20px;height:20px;border:0;border-radius:6px;background:0 0;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0}
.dshsci-pinned-row:hover .dshsci-pinned-new,.dshsci-pinned-row:focus-within .dshsci-pinned-new{display:inline-flex}
.dshsci-pinned-new:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsci-pinned-caret{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px;padding:0;border:0;background:0 0;color:inherit;font:inherit;cursor:pointer;border-radius:4px;opacity:.85}
.dshsci-pinned-caret:hover{opacity:1}
.dshsci-pinned-caret:focus-visible{outline:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));outline-offset:2px}
.dshsci-pinned-caret .dshsci-section-caret{transform:rotate(0deg)}
.dshsci-pinned-row.is-open .dshsci-pinned-caret .dshsci-section-caret{transform:rotate(90deg)}
.dshsci-pinned-session{display:flex;align-items:center;gap:6px;height:32px;min-width:0;padding:0 8px;padding-left:var(--dsh-sidebar-row-padding,8px);border-radius:var(--dsw-radius-md,8px);cursor:pointer;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;user-select:none}
.dshsci-pinned-session:hover,.dshsci-pinned-session:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dshsci-session-slot{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px}
.dshsci-session-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary)}
.dshsci-pinned-session .dshsci-recent-time{font-size:11px}
.dshsci-pinned-more-sessions{display:flex;align-items:center;min-height:26px;margin:0;padding:0 8px;padding-left:calc(var(--dsh-sidebar-row-padding,8px) + 16px + 6px);border:0;background:0 0;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;text-align:left;border-radius:var(--dsw-radius-md,8px)}
.dshsci-pinned-more-sessions:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
/* 「最近」的「展开更多」：与最近会话行的标题列对齐（行内缩 + 16px 图标列 + 6px 间距）。 */
.dshsci-recents-more{display:flex;align-items:center;min-height:26px;margin:0;padding:0 8px;padding-left:calc(var(--dsh-sidebar-row-padding,6px) + 16px + 6px);border:0;background:0 0;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;text-align:left;border-radius:var(--dsw-radius-md,8px)}
.dshsci-recents-more:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsci-row-pin{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:inline-flex;pointer-events:none;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}
[data-row-key^="workspace:"]:hover .dshsci-row-pin,[data-row-key^="workspace:"]:focus-within .dshsci-row-pin{opacity:0}
[data-row-key^="workspace:"]{position:relative}
.dshsci-menu{position:fixed;z-index:2147483000;min-width:248px;max-width:380px;padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 10px 34px rgba(0,0,0,.18);font-size:13px;line-height:20px;user-select:none}
.dshsci-menu-head{display:flex;flex-direction:column;gap:2px;padding:6px 8px 8px;margin-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dshsci-menu-title{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-menu-path{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-menu-item{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;border:0;border-radius:8px;background:0 0;color:inherit;font:inherit;cursor:pointer;text-align:left}
.dshsci-menu-item:hover,.dshsci-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dshsci-menu-item.is-danger{color:var(--dsw-alias-state-error-primary)}
.dshsci-menu-item svg{flex:none;opacity:.75}
.dshsci-menu-sep{height:1px;margin:4px 2px;background:var(--dsw-alias-border-l2)}
.dshsci-pop{position:fixed;z-index:2147483000;min-width:264px;max-width:400px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 10px 34px rgba(0,0,0,.18);font-size:12px;line-height:18px}
.dshsci-pop-title{font-size:13px;font-weight:500;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-pop-path{margin-top:2px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace;word-break:break-all}
.dshsci-hover-extra{margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;gap:6px}
.dshsci-hover-stats{display:flex;align-items:center;gap:6px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.dshsci-hover-stats b{font-weight:600;color:var(--dsw-alias-label-primary)}
.dshsci-hover-chip{margin-inline-start:auto;padding:0 6px;border-radius:99px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px}
.dshsci-toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:2147483000;max-width:520px;padding:8px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 10px 34px rgba(0,0,0,.18);font-size:12px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsci-toast.is-error{color:var(--dsw-alias-state-error-primary)}
/* 「找到项目」定位高亮：原生会话行与注入的置顶/最近行共用一个脉冲动画，
   用主题色描边 + 淡底色，亮/暗主题都可见；动画结束后移除类名以便再次触发。
   每个关键帧都带一条不用 color-mix 的兜底声明（旧 Chromium 忽略 color-mix 行）。 */
.dshsci-find-hit{animation:dshsci-find-pulse 1.9s ease-out 1}
@keyframes dshsci-find-pulse{
0%{background:var(--dsw-alias-interactive-bg-hover,rgba(120,160,255,.28));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 34%,transparent);box-shadow:inset 0 0 0 2px var(--dsw-alias-state-business-primary)}
55%{background:var(--dsw-alias-interactive-bg-hover,rgba(120,160,255,.14));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent);box-shadow:inset 0 0 0 2px var(--dsw-alias-state-business-primary)}
100%{background:transparent;box-shadow:inset 0 0 0 2px transparent}
}
@media (prefers-reduced-motion:reduce){
.dshsci-find-hit{animation:none;background:var(--dsw-alias-interactive-bg-hover,rgba(120,160,255,.18));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 20%,transparent);box-shadow:inset 0 0 0 2px var(--dsw-alias-state-business-primary)}
}
`

// ── 纯函数（无 DOM；供 test/sidebar-client.test.mjs 通过 plugin._sidebarTest 断言）──

/** HTML 转义（所有插入 innerHTML 的文本都必须经过它）。 */
function sbEscapeHtml(value) {
  return String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, (ch) => (
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;"
  ))
}

/** 「N 分钟前」形式的时间；数值按毫秒时间戳处理。 */
function sbRelativeTime(timestamp, now) {
  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || ts <= 0) return ""
  const current = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const diff = Math.max(0, current - ts)
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return "刚刚"
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 2 * day) return "昨天"
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
  const d = new Date(ts)
  const pad = (n) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 平台对应的「在文件管理器中显示」文案。 */
function sbRevealLabel(platform) {
  const p = String(platform || "")
  if (p === "darwin" || p === "mac" || p === "macos") return "在 Finder 中显示"
  if (p === "win32" || p === "windows") return "在资源管理器中显示"
  return "在文件管理器中显示"
}

/** 右键菜单条目模型（纯数据，便于单测与实际渲染共用）。 */
function sbMenuModel(info) {
  const pinned = Boolean(info && info.pinned)
  return [
    { act: pinned ? "unpin" : "pin", label: pinned ? "取消置顶项目" : "置顶项目", icon: "pin" },
    { act: "edit-workspace", label: "编辑项目…", icon: "edit" },
    { act: "reveal", label: sbRevealLabel(info && info.platform), icon: "folder" },
    { act: "open", label: "打开项目目录", icon: "external" },
    { act: "copy", label: "复制项目路径", icon: "copy" },
    { sep: true },
    { act: "new", label: "在新会话中打开项目", icon: "plus" },
    { act: "toggle", label: "展开 / 收起会话", icon: "chevron" },
  ]
}

/** 把菜单限制在视口内（先右/下展开，越界则翻转，最后夹紧）。 */
function sbClampMenuPosition(x, y, width, height, viewportWidth, viewportHeight, margin = 8) {
  const vw = Math.max(0, Number(viewportWidth) || 0)
  const vh = Math.max(0, Number(viewportHeight) || 0)
  const w = Math.max(0, Number(width) || 0)
  const h = Math.max(0, Number(height) || 0)
  const m = Math.max(0, Number(margin) || 0)
  let left = Number(x) || 0
  let top = Number(y) || 0
  if (vw > 0 && left + w + m > vw) left = Math.max(m, vw - w - m)
  if (vh > 0 && top + h + m > vh) top = Math.max(m, vh - h - m)
  return { left: Math.round(left), top: Math.round(top) }
}

/** 会话统计：非空白会话数、运行中数量、最近活跃时间（毫秒）。 */
function sbSessionStats(workspace, sessionsById) {
  if (!workspace || !Array.isArray(workspace.sessionIds)) return { count: 0, running: 0, lastActive: 0 }
  let count = 0
  let running = 0
  let lastActive = 0
  for (const id of workspace.sessionIds) {
    const summary = sessionsById ? sessionsById[id] : undefined
    if (!summary) continue
    if (summary.blank) continue
    count += 1
    if (summary.running) running += 1
    const updated = Number(summary.updatedAt)
    if (Number.isFinite(updated) && updated > lastActive) lastActive = updated
  }
  return { count, running, lastActive }
}

/** 规范化宿主返回的置顶列表：去掉坏条目，去重，按 pinnedAt 倒序（最新置顶在前）。 */
function sbNormalizePins(raw) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const workspaceId = typeof item.workspaceId === "string" ? item.workspaceId.trim() : ""
    if (!workspaceId || seen.has(workspaceId)) continue
    seen.add(workspaceId)
    out.push({
      workspaceId,
      path: typeof item.path === "string" ? item.path : "",
      title: typeof item.title === "string" ? item.title : "",
      pinnedAt: typeof item.pinnedAt === "string" ? item.pinnedAt : "",
    })
  }
  return out
}

// ── 「找到项目」的轮转顺序（最近 → 置顶 → 工作区，与侧栏自上而下的视觉顺序一致）──
// 同一个会话可以同时出现在三个 section 里：最近聚合列表、置顶项目展开后的内联会话、
// 以及原生工作区分组里的会话行。按钮每次点击按这个顺序前进一步，跳过不存在的栏。
const SB_FIND_SECTIONS = ["recents", "pinned", "workspace"]
const SB_FIND_LABELS = { pinned: "置顶", workspace: "工作区", recents: "最近" }

/** 从 `lastKind` 之后按 SB_FIND_SECTIONS 顺序找下一个可用的栏；没有可用栏时返回 null。 */
function sbFindNextSection(lastKind, available) {
  const list = Array.isArray(available) ? available : []
  const start = lastKind && SB_FIND_SECTIONS.indexOf(lastKind) >= 0 ? SB_FIND_SECTIONS.indexOf(lastKind) + 1 : 0
  for (let step = 0; step < SB_FIND_SECTIONS.length; step += 1) {
    const kind = SB_FIND_SECTIONS[(start + step) % SB_FIND_SECTIONS.length]
    if (list.indexOf(kind) >= 0) return kind
  }
  return null
}

/** 路径归一化：统一分隔符、去掉末尾 `/`（用于按 cwd 反查工作区时的比较）。 */
function sbNormalizePathKey(value) {
  let text = String(value === undefined || value === null ? "" : value).trim().replace(/\\/g, "/")
  if (text.length > 1) text = text.replace(/\/+$/, "")
  return text
}

/**
 * 按会话 cwd 反查工作区：工作区快照的 `sessionIds` 可能滞后于新建会话（或该会话属于
 * 已迁移目录），此时用 cwd 与工作区 path 做归一化比较兜底。
 * @returns 命中的工作区条目，或 null。
 */
function sbFindWorkspaceByCwd(workspaces, cwd) {
  const key = sbNormalizePathKey(cwd)
  if (!key || !Array.isArray(workspaces)) return null
  for (const workspace of workspaces) {
    if (workspace && sbNormalizePathKey(workspace.path) === key) return workspace
  }
  return null
}

/**
 * 工作区树按**路径前缀**嵌套（DSH 的 workspace-tree）：列出一个工作区的祖先工作区
 * （路径是其父目录的工作区），按路径长度升序。祖先分组折叠时子工作区行不会渲染，
 * 定位前需要逐级展开。
 */
function sbFindWorkspaceAncestors(workspaces, path, selfId) {
  const target = sbNormalizePathKey(path) + "/"
  const self = String(selfId === undefined || selfId === null ? "" : selfId)
  if (!target || !Array.isArray(workspaces)) return []
  const out = []
  for (const workspace of workspaces) {
    if (!workspace) continue
    const id = String(workspace.workspaceId === undefined ? "" : workspace.workspaceId)
    if (!id || id === self) continue
    const key = sbNormalizePathKey(workspace.path)
    if (!key) continue
    if (target.indexOf(key + "/") !== 0) continue
    out.push({ workspaceId: id, path: key })
  }
  out.sort((left, right) => left.path.length - right.path.length)
  return out.map((item) => item.workspaceId)
}

// ── DOM 层 ───────────────────────────────────────────────────────────

const SIDEBAR_ROW_SEL = '[data-row-key^="workspace:"]'
const SIDEBAR_ROW_PREFIX = "workspace:"
const SIDEBAR_PINNED_CLS = "dshsci-pinned-row"
const NATIVE_CARD_SEL = 'body > div[role="button"][aria-label^="Copy: "]'
const SECTION_ATTR = "data-dshsci-section"
const HOVER_EXTRA_CLS = "dshsci-hover-extra"
const HOVER_DELAY_MS = 240
const PINNED_COLLAPSED_KEY = "dsh-science/sidebar/pinned-collapsed"
const RECENTS_COLLAPSED_KEY = "dsh-science/sidebar/recents-collapsed"
const WORKSPACES_COLLAPSED_KEY = "dsh-science/sidebar/workspaces-collapsed"
const PINNED_EXPANDED_KEY = "dsh-science/sidebar/pinned-expanded"
const RECENTS_LIMIT = 50
// 「最近」默认只展示前 5 条；点一次「展开更多」再展开 5 条（水位不持久化，刷新回到 5 条）。
const RECENTS_WATERMARK = 5
const PINNED_SESSION_WATERMARK = 5
// 「找到项目」定位：高亮时长、等待 React 渲染会话行的上限、以及首屏/列表未就绪时的
// 重试窗口（毫秒）。刷新页面后立刻点按钮时，会话行要等列表加载才出现，所以失败要重试。
const SB_FIND_HIGHLIGHT_MS = 1900
const SB_FIND_RENDER_WAIT_MS = 1200
const SB_FIND_RETRY_WINDOW_MS = 2600
const SB_FIND_HIGHLIGHT_CLS = "dshsci-find-hit"
// 供 find-session.js 的会话头部按钮调用；applySidebar 安装，卸载时清空。
let sbFindSessionApi = null

const sbIcon = (name) => {
  const svg = (paths) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
  switch (name) {
    case "pin": return svg('<path d="M6.2 2.4h3.6l-.5 3.1 2 2v1.2H4.7V7.5l2-2-.5-3.1Z"/><path d="M8 8.7v4.9"/>')
    case "folder": return svg('<path d="M2.4 5.2c0-.7.5-1.2 1.2-1.2h2.1l1.1 1.2h4.6c.7 0 1.2.5 1.2 1.2v4.4c0 .7-.5 1.2-1.2 1.2H3.6c-.7 0-1.2-.5-1.2-1.2V5.2Z"/>')
    case "external": return svg('<path d="M9.2 3.2h3.6v3.6"/><path d="M12.8 3.2 7.4 8.6"/><path d="M12.4 9.6v2.6c0 .4-.3.7-.7.7H3.9c-.4 0-.7-.3-.7-.7V4.4c0-.4.3-.7.7-.7h2.6"/>')
    case "copy": return svg('<rect x="5.4" y="5.4" width="7.2" height="7.2" rx="1.4"/><path d="M10.6 5.4V4.2c0-.6-.5-1.1-1.1-1.1H4.2c-.6 0-1.1.5-1.1 1.1v5.3c0 .6.5 1.1 1.1 1.1h1.2"/>')
    case "plus": return svg('<path d="M8 3.6v8.8"/><path d="M3.6 8h8.8"/>')
    case "chevron": return svg('<path d="m6 4.2 3.8 3.8L6 11.8"/>')
    case "edit": return svg('<path d="M3.3 12.7 3.8 9.9 10.9 2.8c.3-.3.8-.3 1.1 0l1.2 1.2c.3.3.3.8 0 1.1l-7.1 7.1-2.8.5Z"/><path d="M9.9 3.8l2.3 2.3"/>')
    case "ellipsis": return svg('<circle cx="3.4" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.6" cy="8" r="1" fill="currentColor" stroke="none"/>')
    case "chat": return svg('<path d="M2.8 4.2c0-.8.6-1.4 1.4-1.4h7.6c.8 0 1.4.6 1.4 1.4v5.2c0 .8-.6 1.4-1.4 1.4H7.4L4.4 13v-2.2H4.2c-.8 0-1.4-.6-1.4-1.4V4.2Z"/>')
    case "caret": return svg('<path d="m6 4.2 3.8 3.8L6 11.8"/>')
    default: return ""
  }
}

/** 宿主 REST 调用（与脚本里其它面板同一约定：POST JSON）。 */
function sbApi(method, body) {
  return fetch("/dsh-science/sidebar/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }).then(async (res) => {
    let payload = null
    try { payload = await res.json() } catch { /* 宿主未安装时可能返回空响应 */ }
    if (!payload || typeof payload !== "object") throw new Error("宿主未响应（HTTP " + res.status + "）")
    return payload
  })
}

// #19：只有导航下方还容得下三行吸顶标题和一行内容时，才接管外壳滚动。
// 回到原生 grid 后继续观察两者，窗口拉高或插件行减少时可恢复固定导航。
function sbWatchViewport(viewport, panel, region) {
  // 视口上的 wheel 监听（capture 阶段，先于 shell 的 handoff）：
  //   · 中段内部的滚轮：只 stopPropagation，让浏览器原生滚动 regionArea；
  //   · 顶部固定导航行上的滚轮：手动转发给 regionArea（导航不在滚动容器里）。
  // 不拦的话 shell 的 handoff 会 preventDefault 并把滚动量分给「视口 + 区块」，
  // 中段收不到滚轮，表现就是「滚不动 / 两种滚动模式」。
  const onViewportWheel = (event) => {
    if (!region.isConnected || !region.clientHeight || region.scrollHeight <= region.clientHeight) return
    const target = event.target
    if (target && typeof target.nodeType === "number" && region.contains(target)) {
      event.stopPropagation()
      return
    }
    if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * region.clientHeight : event.deltaY
    if (!delta) return
    event.preventDefault()
    event.stopPropagation()
    const max = Math.max(0, region.scrollHeight - region.clientHeight)
    region.scrollTop = Math.max(0, Math.min(max, region.scrollTop + delta))
  }

  let fixed = false
  const setFixed = (next) => {
    if (next === fixed) return
    fixed = next
    if (fixed) {
      viewport.setAttribute("data-dshsci-viewport", "1")
      region.setAttribute("data-dshsci-region", "1")
      viewport.scrollTop = 0
      viewport.addEventListener("wheel", onViewportWheel, { capture: true, passive: false })
    } else {
      viewport.removeEventListener("wheel", onViewportWheel, { capture: true })
      viewport.removeAttribute("data-dshsci-viewport")
      region.removeAttribute("data-dshsci-region")
    }
  }
  const update = () => {
    const remaining = viewport.clientHeight - panel.getBoundingClientRect().height
    setFixed(remaining >= 108 + 36 + 8) // 三行标题 + 一行内容 + 外壳间距
  }
  const observer = new ResizeObserver(update)
  observer.observe(viewport)
  observer.observe(panel, { box: "border-box" })
  update()
  return () => {
    observer.disconnect()
    setFixed(false)
  }
}

/** 侧栏增强入口：由 index.js 的 apply 调用。 */
function applySidebar(ctx) {
  if (typeof window === "undefined" || typeof document === "undefined") return
  if (typeof fetch !== "function") return

  // 每次本地写置顶（pin/unpin）都自增：用于丢弃「写之前发起、写之后才返回」的
  // 过期 pins 读取，避免慢请求把刚置顶的项目从列表里覆盖掉（表现为点一次不生效、
  // 再点一次才生效）。
  let pinsRevision = 0

  const state = {
    pins: [],
    platform: "",
    view: new Map(),
    pinnedEl: null,
    recentsEl: null,
    menu: null,
    pop: null,
    toast: null,
    toastTimer: 0,
    editDialog: null,
    hoverRow: null,
    hoverTimer: 0,
    hoverRestoreTimer: 0,
    hideTimer: 0,
    nativeCardObserver: null,
    nativeMenuObserver: null,
    nativeMenuTimer: 0,
    nativeMenuFallback: 0,
    pendingNativeMenu: "",
    pinnedCollapsed: false,
    recentsCollapsed: false,
    workspacesCollapsed: false,
    pinnedExpanded: new Set(),
    pinnedWatermark: new Map(),
    pinnedItems: [],
    // 「最近」的全部候选行（已按最近活跃倒序）与当前可见水位。
    recentsItems: [],
    recentsWatermark: RECENTS_WATERMARK,
    // 最近一次 sync 认定的侧栏浏览区根节点：MutationObserver 用它做包含性剪枝，
    // 让主对话区的流式渲染（每秒几十次 childList 变更）完全不进入重同步路径。
    browserRoot: null,
    sig: "",
    servicesReady: false,
    unsubs: [],
    observers: [],
    intervals: [],
    disposed: false,
  }

  // 样式注入：data-plugin / data-plugin-css 会被 client-modules 认领并随插件清理。
  const cssTagId = "dsh-science/sidebar-ui.css"
  let cssTag = document.querySelector('style[data-plugin-css="' + cssTagId + '"]')
  if (cssTag === null) {
    cssTag = document.createElement("style")
    cssTag.dataset.plugin = "dsh-science"
    cssTag.dataset.pluginCss = cssTagId
    cssTag.textContent = SIDEBAR_CSS
    document.head.appendChild(cssTag)
  }

  try {
    state.pinnedCollapsed = window.localStorage.getItem(PINNED_COLLAPSED_KEY) === "1"
    state.recentsCollapsed = window.localStorage.getItem(RECENTS_COLLAPSED_KEY) === "1"
    state.workspacesCollapsed = window.localStorage.getItem(WORKSPACES_COLLAPSED_KEY) === "1"
    const expanded = JSON.parse(window.localStorage.getItem(PINNED_EXPANDED_KEY) || "[]")
    if (Array.isArray(expanded)) state.pinnedExpanded = new Set(expanded.filter((id) => typeof id === "string"))
  } catch { state.pinnedCollapsed = false; state.recentsCollapsed = false; state.workspacesCollapsed = false }

  const safeGet = (name) => {
    try { return ctx && typeof ctx.get === "function" ? ctx.get(name) : undefined } catch { return undefined }
  }

  const bindServices = () => {
    const ws = safeGet("workspaces")
    const ss = safeGet("sessions")
    if (!ws && !ss) return false
    try {
      if (ws && ws.list && typeof ws.list.subscribe === "function") state.unsubs.push(ws.list.subscribe(scheduleSync))
      if (ss && ss.list && typeof ss.list.subscribe === "function") state.unsubs.push(ss.list.subscribe(scheduleSync))
    } catch { /* 服务形状不同则退化为 DOM MutationObserver 刷新 */ }
    return true
  }

  const readData = () => {
    let workspaces = null
    let sessionsById = null
    let sessionIds = null
    let archivedSessionIds = []
    let pinnedSessionIds = []
    try {
      const ws = safeGet("workspaces")
      const snapshot = ws && ws.list && ws.list.getSnapshot ? ws.list.getSnapshot() : null
      if (snapshot && Array.isArray(snapshot.items)) workspaces = snapshot.items
      if (snapshot && Array.isArray(snapshot.archivedSessionIds)) archivedSessionIds = snapshot.archivedSessionIds
      if (snapshot && Array.isArray(snapshot.pinnedSessionIds)) pinnedSessionIds = snapshot.pinnedSessionIds
    } catch { /* ignore */ }
    try {
      const ss = safeGet("sessions")
      const snapshot = ss && ss.list && ss.list.getSnapshot ? ss.list.getSnapshot() : null
      if (snapshot && snapshot.byId && typeof snapshot.byId === "object") {
        sessionsById = snapshot.byId
        sessionIds = Array.isArray(snapshot.ids) ? snapshot.ids : Object.keys(snapshot.byId)
      }
    } catch { /* ignore */ }
    return { workspaces, sessionsById, sessionIds, archivedSessionIds, pinnedSessionIds }
  }

  const findBrowserRoot = (row) => {
    let node = row
    for (let depth = 0; depth < 8 && node && node !== document.body; depth += 1, node = node.parentElement) {
      const children = node.children || []
      for (const child of children) {
        if (typeof child.className === "string" && child.className.includes("_sectionHeader")) return node
      }
    }
    return null
  }

  const findRegion = (root) => {
    let node = root
    for (let depth = 0; depth < 6 && node && node !== document.body; depth += 1, node = node.parentElement) {
      const cls = typeof node.className === "string" ? node.className : ""
      if (cls.includes("_regionArea")) return node
    }
    return null
  }

  // DSH 0.2.2+ 的外壳滚动视口（`_scrollArea`）：0.2.2 把「插件 / 自动化任务 / 更多」导航行
  // 也放进这个视口一起滚，并用 scroll handoff 给「工作区」区块单独分配滚动量。返回 null
  // 表示还是 0.2.1 的结构（regionArea 自己就是滚动容器），走旧逻辑。
  const findShellViewport = (region) => {
    let node = region ? region.parentElement : null
    for (let depth = 0; depth < 8 && node && node !== document.body; depth += 1, node = node.parentElement) {
      const cls = typeof node.className === "string" ? node.className : ""
      if (cls.includes("_scrollArea")) return node
    }
    return null
  }

  let shell = null
  const syncShell = (viewport, region) => {
    const panel = viewport?.querySelector(':scope > [class*="_panelList"]')
    if (shell && shell.viewport === viewport && shell.region === region && shell.panel === panel) return
    shell?.dispose()
    shell = null
    if (panel && region.parentElement === viewport && typeof ResizeObserver === "function") {
      shell = { viewport, region, panel, dispose: sbWatchViewport(viewport, panel, region) }
    }
  }

  const createSection = (kind) => {
    const el = document.createElement("div")
    el.className = "dshsci-section is-hidden"
    el.setAttribute(SECTION_ATTR, kind)
    return el
  }

  // 最近/置顶是与原生「工作区」平行的两个 section：最近在最上面，置顶紧随其后，
  // 原生工作区浏览区在最后（顺序：最近 → 置顶 → 工作区）。
  const ensureSections = (root) => {
    if (!state.pinnedEl) state.pinnedEl = createSection("pinned")
    if (!state.recentsEl) state.recentsEl = createSection("recents")
    if (!root) {
      state.pinnedEl.classList.add("is-hidden")
      state.recentsEl.classList.add("is-hidden")
      resetScrollMarkers()
      return false
    }
    const region = findRegion(root)
    const wrapper = root.parentElement
    if (!region || !wrapper || wrapper.parentElement !== region) {
      // 兜底：找不到 regionArea 时把两个注入区塞进浏览区顶部（最近仍在置顶之上）。
      if (state.pinnedEl.parentElement !== root) root.insertBefore(state.pinnedEl, root.firstChild)
      if (state.recentsEl.parentElement !== root || state.recentsEl.nextElementSibling !== state.pinnedEl) {
        root.insertBefore(state.recentsEl, state.pinnedEl)
      }
      resetScrollMarkers()
      return true
    }
    // 最近 / 置顶 / 工作区 都放进 regionArea 这一个滚动容器：最近在前、置顶次之。
    if (state.pinnedEl.parentElement !== region || state.pinnedEl.nextElementSibling !== wrapper) {
      region.insertBefore(state.pinnedEl, wrapper)
    }
    if (state.recentsEl.parentElement !== region || state.recentsEl.nextElementSibling !== state.pinnedEl) {
      region.insertBefore(state.recentsEl, state.pinnedEl)
    }
    region.setAttribute("data-dshsci-scroll", "1")
    root.setAttribute("data-dshsci-browser", "1")
    syncShell(findShellViewport(region), region)
    ensureWorkspacesToggle(root)
    return true
  }

  const resetScrollMarkers = () => {
    syncShell(null, null)
    for (const el of document.querySelectorAll("[data-dshsci-scroll]")) el.removeAttribute("data-dshsci-scroll")
    for (const el of document.querySelectorAll("[data-dshsci-browser]")) el.removeAttribute("data-dshsci-browser")
    for (const el of document.querySelectorAll("[data-dshsci-viewport]")) el.removeAttribute("data-dshsci-viewport")
    for (const el of document.querySelectorAll("[data-dshsci-region]")) el.removeAttribute("data-dshsci-region")
  }

  // 原生「工作区」sectionHeader 没有折叠控件：注入一个与置顶/最近一致的 caret 按钮，
  // 折叠时隐藏 listArea 与搜索/添加图标，并让 region 让出高度给「最近」。
  const ensureWorkspacesToggle = (root) => {
    const header = Array.prototype.find.call(root.children, (child) => typeof child.className === "string" && child.className.includes("_sectionHeader"))
    if (!header) return
    let toggle = header.querySelector(":scope > .dshsci-workspaces-toggle")
    if (!toggle) {
      toggle = document.createElement("button")
      toggle.type = "button"
      toggle.className = "dshsci-workspaces-toggle"
      toggle.setAttribute("data-dshsci-act", "toggle-workspaces")
      toggle.setAttribute("aria-label", "展开 / 收起工作区")
      toggle.innerHTML = '<span class="dshsci-section-caret">' + sbIcon("caret") + "</span>"
      header.insertBefore(toggle, header.firstChild)
    }
    root.setAttribute("data-dshsci-workspaces", state.workspacesCollapsed ? "collapsed" : "expanded")
    toggle.setAttribute("aria-expanded", state.workspacesCollapsed ? "false" : "true")
    toggle.title = state.workspacesCollapsed ? "展开工作区" : "收起工作区"
  }

  const buildView = (rows, workspaces, sessionsById) => {
    const byId = new Map()
    if (Array.isArray(workspaces)) {
      for (const ws of workspaces) if (ws && ws.workspaceId !== undefined) byId.set(String(ws.workspaceId), ws)
    }
    const pinsById = new Map(state.pins.map((pin) => [pin.workspaceId, pin]))
    const view = new Map()
    for (const row of rows) {
      const key = String(row.getAttribute("data-row-key") || "")
      const workspaceId = key.slice(SIDEBAR_ROW_PREFIX.length)
      if (!workspaceId) continue
      const ws = byId.get(workspaceId)
      const pin = pinsById.get(workspaceId)
      const title = (ws && ws.title) || (pin && pin.title) || String(row.textContent || "").trim()
      const workspacePath = (ws && ws.path) || (pin && pin.path) || ""
      view.set(workspaceId, {
        workspaceId,
        title,
        path: workspacePath,
        pinned: pinsById.has(workspaceId),
        stats: sbSessionStats(ws, sessionsById),
      })
    }
    return { byId, view }
  }

  const buildPinnedList = (byId, view, data) => {
    const sessionsById = data.sessionsById
    const archived = new Set(data.archivedSessionIds || [])
    const list = []
    for (const pin of state.pins) {
      const ws = byId.get(pin.workspaceId)
      const rendered = view.get(pin.workspaceId)
      if (!ws && !rendered) continue // 工作区已注销：不展示悬空置顶
      const title = (ws && ws.title) || (rendered && rendered.title) || pin.title || pin.workspaceId
      const workspacePath = (ws && ws.path) || (rendered && rendered.path) || pin.path || ""
      // 置顶项目内联展示它的会话（与 Codex 的 pinned project 展开一致）：
      // 排除空白草稿/子代理/已归档，按最近活跃倒序。
      const sessions = (ws && Array.isArray(ws.sessionIds) ? ws.sessionIds : [])
        .map((id) => (sessionsById ? sessionsById[id] : undefined))
        .filter((summary) => summary && !summary.blank && summary.origin !== "subagent" && !archived.has(summary.id))
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
        .map((summary) => ({
          id: summary.id,
          title: summary.displayTitle || summary.title || title,
          updatedAt: Number(summary.updatedAt) || 0,
          running: Boolean(summary.running),
        }))
      list.push({
        workspaceId: pin.workspaceId,
        title,
        path: workspacePath,
        pinned: true,
        stats: sbSessionStats(ws, sessionsById),
        sessions,
      })
    }
    return list
  }

  // 最近会话：跨工作区按 updatedAt 倒序（排除空白草稿、子代理、已归档），最多 RECENTS_LIMIT 条。
  const buildRecents = (data, byId) => {
    if (!Array.isArray(data.sessionIds) || !data.sessionsById) return []
    const archived = new Set(data.archivedSessionIds || [])
    const pinnedSessions = new Set(data.pinnedSessionIds || [])
    const owner = new Map()
    for (const ws of byId.values()) for (const id of ws.sessionIds || []) if (!owner.has(id)) owner.set(id, ws)
    const rows = []
    for (const id of data.sessionIds) {
      const summary = data.sessionsById[id]
      if (!summary || summary.blank || summary.origin === "subagent") continue
      if (archived.has(id)) continue
      const ws = owner.get(id)
      rows.push({
        id,
        title: summary.displayTitle || summary.title || (ws && ws.title) || String(id),
        updatedAt: Number(summary.updatedAt) || 0,
        running: Boolean(summary.running),
        workspaceTitle: ws ? ws.title : "",
        pinned: pinnedSessions.has(id),
      })
    }
    rows.sort((a, b) => b.updatedAt - a.updatedAt || (a.title < b.title ? -1 : 1))
    return { rows: rows.slice(0, RECENTS_LIMIT), total: rows.length }
  }

  const sectionHeadHtml = (kind, label, count, collapsed) => {
    return '<div class="dshsci-section-head">'
      + '<button type="button" class="dshsci-section-head-btn" data-dshsci-act="toggle-section"'
      + ' data-dshsci-section-kind="' + kind + '" aria-expanded="' + (collapsed ? "false" : "true") + '"'
      + ' title="' + (collapsed ? "展开" + label : "收起" + label) + '">'
      + '<span class="dshsci-section-caret">' + sbIcon("caret") + "</span>"
      + '<span class="dshsci-section-label">' + sbEscapeHtml(label) + "</span>"
      + "</button>"
      + (count === "" || count === undefined ? "" : '<span class="dshsci-section-count">' + count + "</span>")
      + "</div>"
  }

  const pinnedSessionRowHtml = (session) => {
    return '<div class="dshsci-pinned-session" role="treeitem" tabindex="0"'
      + ' data-dshsci-session="' + sbEscapeHtml(session.id) + '"'
      + ' title="' + sbEscapeHtml(session.title) + '">'
      + '<span class="dshsci-session-slot">' + (session.running ? '<span class="dshsci-session-dot" title="运行中"></span>' : "") + "</span>"
      + '<span class="dshsci-recent-title">' + sbEscapeHtml(session.title) + "</span>"
      + '<span class="dshsci-recent-time">' + sbEscapeHtml(session.updatedAt ? sbRelativeTime(session.updatedAt) : "") + "</span>"
      + "</div>"
  }

  const pinnedSessionsHtml = (item) => {
    const all = item.sessions
    if (all.length === 0) return ""
    const watermark = state.pinnedWatermark.get(item.workspaceId) || PINNED_SESSION_WATERMARK
    const expanded = watermark >= all.length
    const visible = expanded ? all : all.slice(0, watermark)
    const hidden = all.length - visible.length
    let html = visible.map(pinnedSessionRowHtml).join("")
    if (hidden > 0) {
      html += '<button type="button" class="dshsci-pinned-more-sessions" data-dshsci-act="pinned-more-sessions" data-dshsci-ws="'
        + sbEscapeHtml(item.workspaceId) + '">展开其余 ' + hidden + " 个会话</button>"
    } else if (all.length > PINNED_SESSION_WATERMARK) {
      html += '<button type="button" class="dshsci-pinned-more-sessions" data-dshsci-act="pinned-collapse-sessions" data-dshsci-ws="'
        + sbEscapeHtml(item.workspaceId) + '">收起会话</button>'
    }
    return html
  }

  const pinnedRowsHtml = (pinnedList) => pinnedList.map((item) => {
    const open = state.pinnedExpanded.has(item.workspaceId)
    const row = '<div class="' + SIDEBAR_PINNED_CLS + (open ? " is-open" : "") + '" role="treeitem" tabindex="0"'
      + ' data-dshsci-ws="' + sbEscapeHtml(item.workspaceId) + '"'
      + ' aria-expanded="' + (open ? "true" : "false") + '"'
      + ' title="' + sbEscapeHtml(item.path || item.title) + '">'
      + '<button type="button" class="dshsci-pinned-caret" data-dshsci-act="toggle-pinned" data-dshsci-ws="' + sbEscapeHtml(item.workspaceId) + '"'
      + ' aria-label="' + (open ? "收起会话" : "展开会话") + '" aria-expanded="' + (open ? "true" : "false") + '">'
      + '<span class="dshsci-section-caret">' + sbIcon("caret") + "</span></button>"
      + '<span class="dshsci-pin-ico">' + sbIcon("folder") + "</span>"
      + '<span class="dshsci-pinned-name">' + sbEscapeHtml(item.title) + "</span>"
      + '<span class="dshsci-row-pin" title="已置顶" aria-label="已置顶">' + sbIcon("pin") + "</span>"
      + '<button type="button" class="dshsci-pinned-edit" data-dshsci-act="edit-workspace" data-dshsci-ws="' + sbEscapeHtml(item.workspaceId) + '" title="编辑项目" aria-label="编辑项目">' + sbIcon("edit") + "</button>"
      + '<button type="button" class="dshsci-pinned-more" data-dshsci-act="more" data-dshsci-ws="' + sbEscapeHtml(item.workspaceId) + '" title="项目操作" aria-label="项目操作">' + sbIcon("ellipsis") + "</button>"
      + '<button type="button" class="dshsci-pinned-new" data-dshsci-act="new" data-dshsci-ws="' + sbEscapeHtml(item.workspaceId) + '" title="新建会话" aria-label="新建会话">' + sbIcon("plus") + "</button>"
      + "</div>"
    if (!open) return row
    return row + pinnedSessionsHtml(item)
  }).join("")

  const recentsRowsHtml = (recents) => recents.map((item) => {
    const title = item.title + (item.workspaceTitle ? " · " + item.workspaceTitle : "")
    return '<div class="dshsci-recent-row" role="treeitem" tabindex="0"'
      + ' data-dshsci-session="' + sbEscapeHtml(item.id) + '"'
      + ' title="' + sbEscapeHtml(title) + '">'
      + '<span class="dshsci-recent-ico">' + sbIcon("chat") + "</span>"
      + '<span class="dshsci-recent-title">' + sbEscapeHtml(item.title) + "</span>"
      + (item.running ? '<span class="dshsci-recent-dot" title="运行中"></span>' : "")
      + '<span class="dshsci-recent-time">' + sbEscapeHtml(item.updatedAt ? sbRelativeTime(item.updatedAt) : "") + "</span>"
      + "</div>"
  }).join("")

  // 「最近」默认只展示 RECENTS_WATERMARK 条；剩余还有条目时在底部给一个「展开更多」。
  const recentsBodyHtml = (recents) => {
    const visible = recents.slice(0, Math.max(RECENTS_WATERMARK, state.recentsWatermark))
    const hidden = recents.length - visible.length
    let html = recentsRowsHtml(visible)
    if (hidden > 0) {
      html += '<button type="button" class="dshsci-recents-more" data-dshsci-act="recents-more"'
        + ' title="再展开 ' + Math.min(RECENTS_WATERMARK, hidden) + ' 条">展开更多</button>'
    }
    return html
  }

  const renderSections = (pinnedList, recents, recentsTotal) => {
    const pinnedEl = state.pinnedEl
    const recentsEl = state.recentsEl
    if (pinnedEl) {
      const body = pinnedList.length > 0
        ? pinnedRowsHtml(pinnedList)
        : '<div class="dshsci-section-empty">右键工作区 →「置顶项目」把项目固定到这里</div>'
      const html = sectionHeadHtml("pinned", "置顶", pinnedList.length, state.pinnedCollapsed)
        + '<div class="dshsci-section-body">' + body + "</div>"
      pinnedEl.classList.toggle("is-collapsed", state.pinnedCollapsed)
      if (pinnedEl.innerHTML !== html) pinnedEl.innerHTML = html
      pinnedEl.classList.remove("is-hidden")
    }
    if (recentsEl) {
      if (recents.length === 0) {
        recentsEl.classList.add("is-hidden")
      } else {
        const html = sectionHeadHtml("recents", "最近", "", state.recentsCollapsed)
          + '<div class="dshsci-section-body">' + recentsBodyHtml(recents) + "</div>"
        recentsEl.classList.toggle("is-collapsed", state.recentsCollapsed)
        if (recentsEl.innerHTML !== html) recentsEl.innerHTML = html
        recentsEl.classList.remove("is-hidden")
      }
    }
  }

  const decorateRows = (view) => {
    const rows = document.querySelectorAll(SIDEBAR_ROW_SEL)
    for (const row of rows) {
      const key = String(row.getAttribute("data-row-key") || "")
      const info = view.get(key.slice(SIDEBAR_ROW_PREFIX.length))
      const pinned = Boolean(info && info.pinned)
      const badge = row.querySelector(":scope > .dshsci-row-pin")
      if (pinned && !badge) {
        const badgeEl = document.createElement("span")
        badgeEl.className = "dshsci-row-pin"
        badgeEl.title = "已置顶"
        badgeEl.setAttribute("aria-label", "已置顶")
        badgeEl.innerHTML = sbIcon("pin")
        row.appendChild(badgeEl)
      } else if (!pinned && badge) {
        badge.remove()
      }
      const actions = row.querySelector(':scope > [class*="rowActions"]')
      if (actions !== null) {
        let edit = actions.querySelector(":scope > .dshsci-row-edit")
        if (edit === null) {
          edit = document.createElement("button")
          edit.type = "button"
          edit.className = "dshsci-row-edit"
          edit.setAttribute("data-dshsci-act", "edit-workspace")
          edit.title = "编辑项目"
          edit.setAttribute("aria-label", "编辑项目")
          edit.innerHTML = sbIcon("edit")
          actions.insertBefore(edit, actions.lastElementChild)
        }
        // 幂等写入：值没变就不碰 DOM。每次 sync 无条件 setAttribute 会为每个工作区行
        // 产生一条属性变更，既放大 DOM 变更量又会打断样式共享（流式渲染时每秒数十次）。
        const wsId = key.slice(SIDEBAR_ROW_PREFIX.length)
        if (edit.getAttribute("data-dshsci-ws") !== wsId) edit.setAttribute("data-dshsci-ws", wsId)
      }
    }
  }

  const sync = () => {
    if (state.disposed) return
    const rows = Array.from(document.querySelectorAll(SIDEBAR_ROW_SEL))
    const root = rows.length > 0 ? findBrowserRoot(rows[0]) : null
    state.browserRoot = root
    // 侧栏收起为 56px rail / 搜索视图替换列表时没有工作区行：隐藏两个注入区，
    // 等列表恢复后由 MutationObserver 再同步。
    if (!ensureSections(root) || !root) { state.sig = ""; return }
    const data = readData()
    const { byId, view } = buildView(rows, data.workspaces, data.sessionsById)
    state.view = view
    const pinnedList = buildPinnedList(byId, view, data)
    state.pinnedItems = pinnedList
    const recentsResult = buildRecents(data, byId)
    const recents = recentsResult.rows
    const recentsTotal = recentsResult.total
    state.recentsItems = recents
    if (state.recentsWatermark < RECENTS_WATERMARK) state.recentsWatermark = RECENTS_WATERMARK
    const minute = Math.floor(Date.now() / 60000)
    const sig = JSON.stringify([
      state.pins.map((pin) => pin.workspaceId),
      rows.map((row) => [row.getAttribute("data-row-key"), String(row.textContent || "").trim()]),
      pinnedList.map((item) => [item.workspaceId, item.title, item.path, item.stats ? item.stats.count : -1, item.stats ? item.stats.lastActive : 0,
        state.pinnedExpanded.has(item.workspaceId) ? item.sessions.map((s) => [s.id, s.title, s.updatedAt, s.running]) : null,
        state.pinnedWatermark.get(item.workspaceId) || PINNED_SESSION_WATERMARK]),
      state.pinnedCollapsed,
      state.recentsCollapsed,
      recents.map((item) => [item.id, item.title, item.updatedAt, item.running, item.workspaceTitle]),
      state.recentsWatermark,
      minute,
    ])
    if (sig !== state.sig) {
      state.sig = sig
      renderSections(pinnedList, recents, recentsTotal)
    }
    // 行级置顶徽标每次同步都校正：React 重挂载工作区行会丢掉我们追加的子节点，
    // 而数据签名可能不变（行 key/文本相同），只靠签名会漏补。
    decorateRows(view)
  }

  let pending = false
  function scheduleSync() {
    if (state.disposed || pending) return
    pending = true
    state.syncTimer = setTimeout(() => { pending = false; state.syncTimer = 0; sync() }, 120)
  }

  const resolveInfo = (workspaceId) => {
    const info = state.view.get(workspaceId)
    if (info) return info
    const pin = state.pins.find((item) => item.workspaceId === workspaceId)
    if (!pin) return null
    return { workspaceId, title: pin.title || pin.workspaceId, path: pin.path || "", pinned: true, stats: null }
  }

  // ── toast ──
  const showToast = (message, isError) => {
    if (state.toast) state.toast.remove()
    const toast = document.createElement("div")
    toast.className = "dshsci-toast" + (isError ? " is-error" : "")
    toast.setAttribute("role", "status")
    toast.textContent = String(message || "")
    document.body.appendChild(toast)
    state.toast = toast
    state.toastTimer = setTimeout(() => {
      if (state.toast === toast) { toast.remove(); state.toast = null }
    }, isError ? 4200 : 2200)
  }

  // ── 编辑项目（改名 / 更换工作区目录）──
  // 读取宿主置顶列表；若读取期间发生过本地 pin/unpin，返回的旧快照直接丢弃。
  const fetchPins = async () => {
    const revision = pinsRevision
    const result = await sbApi("pins")
    if (revision !== pinsRevision) return false
    if (result && result.ok !== false && Array.isArray(result.pins)) {
      state.pins = sbNormalizePins(result.pins)
      state.sig = ""
      return true
    }
    return false
  }

  // 置顶写入：自增 revision 让并发中的旧读取失效，并优先采用宿主返回的权威列表。
  const mutatePins = async (method, body) => {
    pinsRevision += 1
    const result = await sbApi(method, body)
    if (result && result.ok === false) throw new Error(result.error || "置顶操作失败")
    if (result && Array.isArray(result.pins)) state.pins = sbNormalizePins(result.pins)
    return result
  }

  const refreshPins = async () => {
    try { await fetchPins() } catch { /* ignore */ }
  }

  const closeEditDialog = () => {
    if (state.editDialog) { state.editDialog.remove(); state.editDialog = null }
  }

  const migratePinnedWorkspace = async (oldInfo, created, title) => {
    const wasPinned = state.pins.some((pin) => pin.workspaceId === oldInfo.workspaceId)
    if (!wasPinned) return
    try {
      await mutatePins("pin", { workspaceId: String(created.workspaceId), path: created.path || "", title: title || created.title || "" })
      await mutatePins("unpin", { workspaceId: oldInfo.workspaceId })
      if (state.pinnedExpanded.has(oldInfo.workspaceId)) {
        state.pinnedExpanded.delete(oldInfo.workspaceId)
        state.pinnedExpanded.add(String(created.workspaceId))
      }
    } catch { /* 置顶迁移失败不影响项目本身 */ }
  }

  // 编辑对话框：改名 + 更换绑定目录。DSH 的工作区路径本身不可变，更换目录的语义是
  // 「注册新路径为新工作区 + 移除旧注册」（会话记录保留，会落到「未分组」），
  // 这里同时把置顶状态迁移到新工作区，并在对话框里明确提示这一点。
  const openEditDialog = (info) => {
    closeEditDialog()
    const mask = document.createElement("div")
    mask.className = "dshsci-modal-mask"
    const box = document.createElement("div")
    box.className = "dshsci-modal"
    box.setAttribute("role", "dialog")
    box.setAttribute("aria-modal", "true")
    box.setAttribute("aria-label", "编辑项目")
    box.innerHTML = '<div class="dshsci-modal-title">编辑项目</div>'
      + '<div class="dshsci-field"><span class="dshsci-label">项目名称</span>'
      + '<input class="dshsci-input dshsci-edit-title" maxlength="200" spellcheck="false" /></div>'
      + '<div class="dshsci-field"><span class="dshsci-label">工作区目录</span>'
      + '<div class="dshsci-path-row"><input class="dshsci-input dshsci-edit-path" spellcheck="false" />'
      + '<button type="button" class="dshsci-btn dshsci-edit-pick">选择目录…</button></div>'
      + '<div class="dshsci-hint">项目绑定到该目录；路径必须是一个已存在的目录。</div>'
      + '<div class="dshsci-hint dshsci-hint-warn dshsci-edit-warn" style="display:none">'
      + "更换目录会注册为新工作区并移除旧工作区注册：现有会话会保留，但会显示在「未分组」中（会话记录不会迁移）。</div></div>"
      + '<div class="dshsci-modal-error dshsci-edit-error"></div>'
      + '<div class="dshsci-modal-actions">'
      + '<button type="button" class="dshsci-btn dshsci-edit-cancel">取消</button>'
      + '<button type="button" class="dshsci-btn dshsci-btn-primary dshsci-edit-save">保存</button></div>'
    mask.appendChild(box)
    document.body.appendChild(mask)
    state.editDialog = mask

    const titleInput = box.querySelector(".dshsci-edit-title")
    const pathInput = box.querySelector(".dshsci-edit-path")
    const warn = box.querySelector(".dshsci-edit-warn")
    const errorEl = box.querySelector(".dshsci-edit-error")
    const pickBtn = box.querySelector(".dshsci-edit-pick")
    const cancelBtn = box.querySelector(".dshsci-edit-cancel")
    const saveBtn = box.querySelector(".dshsci-edit-save")
    titleInput.value = info.title || ""
    pathInput.value = info.path || ""
    let busy = false
    const updateWarn = () => {
      const changed = pathInput.value.trim() !== (info.path || "")
      warn.style.display = changed ? "" : "none"
    }
    updateWarn()
    pathInput.addEventListener("input", updateWarn)
    titleInput.focus()
    titleInput.select()

    const close = () => {
      if (busy) return
      closeEditDialog()
    }
    mask.addEventListener("mousedown", (event) => { if (event.target === mask) close() })
    cancelBtn.addEventListener("click", close)
    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); close() }
      else if (event.key === "Enter" && (event.target === titleInput || event.target === pathInput)) { event.preventDefault(); void save() }
    })
    pickBtn.addEventListener("click", async () => {
      const ui = safeGet("uiWorkspace")
      if (!ui || typeof ui.pickDirectory !== "function") { errorEl.textContent = "当前环境不支持目录选择，请手动输入路径"; return }
      pickBtn.disabled = true
      errorEl.textContent = ""
      try {
        const picked = await ui.pickDirectory()
        if (typeof picked === "string" && picked !== "") { pathInput.value = picked; updateWarn() }
      } catch (error) {
        errorEl.textContent = String((error && error.message) || error)
      } finally {
        pickBtn.disabled = false
      }
    })

    async function save() {
      if (busy) return
      const workspaces = safeGet("workspaces")
      if (!workspaces || typeof workspaces.create !== "function") { errorEl.textContent = "工作区服务不可用"; return }
      const desiredTitle = titleInput.value.trim()
      const desiredPath = pathInput.value.trim()
      if (desiredTitle === "") { errorEl.textContent = "项目名称不能为空"; return }
      if (desiredPath === "") { errorEl.textContent = "工作区目录不能为空"; return }
      busy = true
      errorEl.textContent = ""
      saveBtn.disabled = true
      cancelBtn.disabled = true
      pickBtn.disabled = true
      saveBtn.textContent = "保存中…"
      try {
        const oldId = info.workspaceId
        let targetId = oldId
        let createdTitle = ""
        if (desiredPath !== info.path) {
          const snapshotBefore = workspaces.list && workspaces.list.getSnapshot ? workspaces.list.getSnapshot() : null
          const itemsBefore = snapshotBefore && Array.isArray(snapshotBefore.items) ? snapshotBefore.items : []
          const created = await workspaces.create({ path: desiredPath })
          const createdId = String(created.workspaceId)
          createdTitle = created.title || ""
          if (createdId !== oldId && itemsBefore.some((item) => String(item.workspaceId) === createdId)) {
            const owner = itemsBefore.find((item) => String(item.workspaceId) === createdId)
            throw new Error("该目录已绑定到项目「" + ((owner && owner.title) || created.title || createdId) + "」，请直接在原项目中操作")
          }
          if (createdId !== oldId) {
            const snapshot = workspaces.list && workspaces.list.getSnapshot ? workspaces.list.getSnapshot() : null
            const items = snapshot && Array.isArray(snapshot.items) ? snapshot.items : []
            const oldIndex = items.findIndex((item) => String(item.workspaceId) === oldId)
            if (oldIndex >= 0) {
              const anchor = items[oldIndex + 1] ? String(items[oldIndex + 1].workspaceId) : undefined
              try { if (anchor) await workspaces.insertBefore(createdId, anchor); else await workspaces.insertBefore(createdId) } catch { /* 顺序失败不阻断 */ }
            }
            await workspaces.delete(oldId)
            targetId = createdId
            await migratePinnedWorkspace(info, created, desiredTitle)
          }
        } else if (desiredTitle !== info.title && state.pins.some((pin) => pin.workspaceId === oldId)) {
          // 仅改名：同步置顶记录里的展示标题（失败不影响改名本身）。
          try { await mutatePins("pin", { workspaceId: oldId, path: info.path || "", title: desiredTitle }) } catch { /* ignore */ }
        }
        const needsRename = targetId === oldId ? desiredTitle !== info.title : desiredTitle !== createdTitle
        if (needsRename) {
          try { await workspaces.rename(targetId, desiredTitle) } catch { /* 标题冲突时保留默认标题 */ }
        }
        busy = false
        closeEditDialog()
        await refreshPins()
        state.sig = ""
        sync()
        showToast(targetId === oldId ? "已更新项目「" + desiredTitle + "」" : "已更换目录并更新项目「" + desiredTitle + "」")
      } catch (error) {
        busy = false
        saveBtn.disabled = false
        cancelBtn.disabled = false
        pickBtn.disabled = false
        saveBtn.textContent = "保存"
        errorEl.textContent = String((error && error.message) || error)
      }
    }
    saveBtn.addEventListener("click", () => { void save() })
  }

  // ── 右键菜单 ──
  const closeMenu = () => {
    if (state.menu) { state.menu.remove(); state.menu = null }
  }

  const openMenu = (x, y, info, fromPinned) => {
    closeMenu()
    closePop()
    clearTimeout(state.hideTimer)
    clearTimeout(state.hoverTimer)
    state.hoverRow = null
    const menu = document.createElement("div")
    menu.className = "dshsci-menu"
    menu.setAttribute("role", "menu")
    menu.setAttribute("aria-label", "项目操作")
    const items = sbMenuModel({ ...info, platform: state.platform })
    const itemHtml = items.map((item) => item.sep
      ? '<div class="dshsci-menu-sep" role="separator"></div>'
      : '<button type="button" class="dshsci-menu-item' + (item.act === "unpin" ? "" : "") + '" role="menuitem" tabindex="-1" data-dshsci-act="' + sbEscapeHtml(item.act) + '">'
        + sbIcon(item.icon) + "<span>" + sbEscapeHtml(item.label) + "</span></button>").join("")
    menu.innerHTML = '<div class="dshsci-menu-head">'
      + '<span class="dshsci-menu-title">' + sbEscapeHtml(info.title) + "</span>"
      + (info.path ? '<span class="dshsci-menu-path">' + sbEscapeHtml(info.path) + "</span>" : "")
      + "</div>" + itemHtml
    menu.__dshsciInfo = info
    menu.__dshsciFromPinned = Boolean(fromPinned)
    document.body.appendChild(menu)
    const rect = menu.getBoundingClientRect()
    const pos = sbClampMenuPosition(x, y, rect.width, rect.height, window.innerWidth, window.innerHeight)
    menu.style.left = pos.left + "px"
    menu.style.top = pos.top + "px"
    state.menu = menu
    const first = menu.querySelector('[role="menuitem"]')
    if (first) first.focus()
  }

  const menuKeydown = (event) => {
    if (!state.menu) return
    const items = Array.from(state.menu.querySelectorAll('[role="menuitem"]'))
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement)
    if (event.key === "Escape") { event.preventDefault(); closeMenu(); return }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const step = event.key === "ArrowDown" ? 1 : -1
      const next = items[(index + step + items.length) % items.length]
      if (next) next.focus()
    }
  }

  // ── 悬停信息 ──
  const closePop = () => {
    if (state.pop) { state.pop.remove(); state.pop = null }
  }

  const scheduleHidePop = () => {
    clearTimeout(state.hideTimer)
    state.hideTimer = setTimeout(closePop, 180)
  }

  const hoverStatsHtml = (info) => {
    const stats = info.stats || { count: 0, running: 0, lastActive: 0 }
    const parts = []
    parts.push("<span><b>" + stats.count + "</b> 个会话</span>")
    if (stats.running > 0) parts.push("<span>· 运行中 " + stats.running + "</span>")
    if (stats.lastActive > 0) parts.push("<span>· 最近活跃 " + sbEscapeHtml(sbRelativeTime(stats.lastActive)) + "</span>")
    return '<div class="dshsci-hover-stats">' + parts.join("")
      + (info.pinned ? '<span class="dshsci-hover-chip">已置顶</span>' : "") + "</div>"
  }

  const showPinnedCard = (anchor, info) => {
    closePop()
    clearTimeout(state.hideTimer)
    const pop = document.createElement("div")
    pop.className = "dshsci-pop"
    pop.innerHTML = '<div class="dshsci-pop-title">' + sbEscapeHtml(info.title) + "</div>"
      + '<div class="dshsci-pop-path">' + sbEscapeHtml(info.path || "") + "</div>"
      + '<div class="dshsci-hover-extra">' + hoverStatsHtml(info) + "</div>"
    pop.addEventListener("mouseenter", () => clearTimeout(state.hideTimer))
    pop.addEventListener("mouseleave", scheduleHidePop)
    document.body.appendChild(pop)
    const rect = anchor.getBoundingClientRect()
    const popRect = pop.getBoundingClientRect()
    const left = rect.right + 8 + popRect.width > window.innerWidth ? Math.max(8, rect.left - popRect.width - 8) : rect.right + 8
    const top = Math.max(8, Math.min(rect.top, window.innerHeight - popRect.height - 8))
    pop.style.left = Math.round(left) + "px"
    pop.style.top = Math.round(top) + "px"
    state.pop = pop
  }

  // 原生悬停卡由 ui-workspace 在 800ms 后 portal 到 body；等它出现后追加统计行与操作。
  const stopNativeCardWatch = () => {
    if (state.nativeCardObserver) { state.nativeCardObserver.disconnect(); state.nativeCardObserver = null }
    clearTimeout(state.hoverRestoreTimer)
  }

  const augmentNativeCard = (workspaceId) => {
    const info = resolveInfo(workspaceId)
    if (!info) return
    const cards = document.querySelectorAll(NATIVE_CARD_SEL)
    for (const card of cards) {
      const content = card.querySelector('[class*="_hoverContent"]')
      if (!content) continue
      if (content.querySelector("." + HOVER_EXTRA_CLS)) continue
      const aria = String(card.getAttribute("aria-label") || "")
      const cardPath = aria.replace(/^Copy:\s*/, "")
      if (info.path && cardPath && cardPath !== info.path) continue
      const extra = document.createElement("div")
      extra.className = HOVER_EXTRA_CLS
      extra.innerHTML = hoverStatsHtml(info)
      content.appendChild(extra)
    }
  }

  const hasNativeCardFor = (info) => {
    for (const card of document.querySelectorAll(NATIVE_CARD_SEL)) {
      const aria = String(card.getAttribute("aria-label") || "").replace(/^Copy:\s*/, "")
      if (!info.path || !aria || aria === info.path) return true
    }
    return false
  }

  const watchNativeCard = (workspaceId) => {
    stopNativeCardWatch()
    const observer = new MutationObserver(() => { if (state.hoverRow) augmentNativeCard(workspaceId) })
    observer.observe(document.body, { childList: true })
    state.nativeCardObserver = observer
    // 原生卡片 800ms 后出现；再兜底扫一次，避免 observer 注册晚于卡片插入。
    state.hoverRestoreTimer = setTimeout(() => {
      if (state.hoverRow) augmentNativeCard(workspaceId)
      // DSH 改版后原生悬停卡锚点不存在时，退回自己渲染项目卡（不阻塞其它功能）。
      const info = resolveInfo(workspaceId)
      if (info && !hasNativeCardFor(info) && state.hoverRow) showPinnedCard(state.hoverRow, info)
    }, 1100)
  }

  const clearHover = () => {
    clearTimeout(state.hoverTimer)
    stopNativeCardWatch()
    scheduleHidePop()
    state.hoverRow = null
  }

  const setHover = (target, workspaceId) => {
    if (state.menu) return
    if (state.hoverRow === target) return
    clearHover()
    state.hoverRow = target
    state.hoverTimer = setTimeout(() => {
      if (state.hoverRow !== target || state.menu) return
      if (target.classList.contains(SIDEBAR_PINNED_CLS)) {
        const info = resolveInfo(workspaceId)
        if (info) showPinnedCard(target, info)
      } else {
        watchNativeCard(workspaceId)
      }
    }, HOVER_DELAY_MS)
  }

  // ── 原生「…」菜单扩展：动作放进菜单按钮，悬停卡只展示项目状态 ──
  const closeNativeMenus = () => {
    for (const menu of document.querySelectorAll('[role="menu"]')) {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    }
  }

  const clearPendingNativeMenu = () => {
    state.pendingNativeMenu = ""
    clearTimeout(state.nativeMenuTimer)
    clearTimeout(state.nativeMenuFallback)
    if (state.nativeMenuObserver) { state.nativeMenuObserver.disconnect(); state.nativeMenuObserver = null }
  }

  const augmentNativeMenu = () => {
    const workspaceId = state.pendingNativeMenu
    if (!workspaceId) return
    const info = resolveInfo(workspaceId)
    if (!info) { clearPendingNativeMenu(); return }
    for (const menu of document.querySelectorAll('[role="menu"]')) {
      if (menu.closest(".dshsci-menu") || menu.closest("[data-dshsci-section]")) continue
      if (menu.getAttribute("data-dshsci-native") === workspaceId) continue
      const viewport = menu.querySelector('[role="presentation"]') || menu
      const template = viewport.querySelector(":scope > div")
      if (!template || !template.querySelector('button[role="menuitem"]')) continue
      const fragment = document.createDocumentFragment()
      for (const item of sbMenuModel({ ...info, platform: state.platform })) {
        if (item.sep) continue
        const wrap = template.cloneNode(true)
        const button = wrap.querySelector('button[role="menuitem"]')
        if (!button) continue
        button.className = button.className.replace(/\s*\S*_danger\S*/g, "")
        button.setAttribute("data-dshsci-act", item.act)
        button.setAttribute("data-dshsci-ws", workspaceId)
        button.setAttribute("data-dshsci-native-item", "1")
        const icon = wrap.querySelector("svg")
        if (icon) icon.outerHTML = sbIcon(item.icon)
        const label = wrap.querySelector('[class*="itemLabel"]')
        if (label) label.textContent = item.label
        fragment.appendChild(wrap)
      }
      const separator = document.createElement("div")
      separator.setAttribute("aria-hidden", "true")
      separator.style.cssText = "height:1px;margin:4px 8px;background:var(--dsw-alias-border-l2)"
      fragment.appendChild(separator)
      viewport.insertBefore(fragment, viewport.firstChild)
      menu.setAttribute("data-dshsci-native", workspaceId)
      clearPendingNativeMenu()
      return
    }
  }

  const watchNativeMenu = (workspaceId) => {
    clearPendingNativeMenu()
    state.pendingNativeMenu = workspaceId
    state.nativeMenuTimer = setTimeout(augmentNativeMenu, 30)
    if (!state.nativeMenuObserver) {
      const observer = new MutationObserver(() => { if (state.pendingNativeMenu) augmentNativeMenu() })
      observer.observe(document.body, { childList: true })
      state.nativeMenuObserver = observer
    }
    state.nativeMenuFallback = setTimeout(() => { augmentNativeMenu(); clearPendingNativeMenu() }, 900)
  }

  // ── 动作 ──
  const findNativeRow = (workspaceId) => document.querySelector('[data-row-key="workspace:' + workspaceId + '"]')

  const clickNativeRowButton = (workspaceId, which) => {
    const row = findNativeRow(workspaceId)
    if (!row) return false
    if (which === "toggle") { row.click(); return true }
    const buttons = row.querySelectorAll("button")
    if (buttons.length === 0) return false
    buttons[buttons.length - 1].click()
    return true
  }

  const changePinnedWatermark = (workspaceId, step, collapse) => {
    if (!workspaceId) return
    if (collapse) {
      state.pinnedWatermark.set(workspaceId, PINNED_SESSION_WATERMARK)
    } else {
      const item = state.pinnedItems.find((entry) => entry.workspaceId === workspaceId)
      const total = item ? item.sessions.length : 0
      const current = state.pinnedWatermark.get(workspaceId) || PINNED_SESSION_WATERMARK
      const remaining = total - current
      state.pinnedWatermark.set(workspaceId, remaining <= PINNED_SESSION_WATERMARK ? Infinity : current + PINNED_SESSION_WATERMARK)
    }
    state.sig = ""
    sync()
  }

  // 「最近」的「展开更多」：每次把可见水位抬高 RECENTS_WATERMARK 条（全部展开后按钮消失）。
  const expandRecents = () => {
    state.recentsWatermark = Math.max(RECENTS_WATERMARK, state.recentsWatermark) + RECENTS_WATERMARK
    state.sig = ""
    sync()
  }

  const togglePinned = (workspaceId) => {
    if (!workspaceId) return
    if (state.pinnedExpanded.has(workspaceId)) state.pinnedExpanded.delete(workspaceId)
    else state.pinnedExpanded.add(workspaceId)
    try { window.localStorage.setItem(PINNED_EXPANDED_KEY, JSON.stringify([...state.pinnedExpanded])) } catch { /* ignore */ }
    state.sig = ""
    sync()
  }

  const toggleWorkspaces = () => {
    state.workspacesCollapsed = !state.workspacesCollapsed
    try { window.localStorage.setItem(WORKSPACES_COLLAPSED_KEY, state.workspacesCollapsed ? "1" : "0") } catch { /* ignore */ }
    state.sig = ""
    sync()
  }

  const toggleSection = (kind) => {
    if (kind === "pinned") {
      state.pinnedCollapsed = !state.pinnedCollapsed
      try { window.localStorage.setItem(PINNED_COLLAPSED_KEY, state.pinnedCollapsed ? "1" : "0") } catch { /* ignore */ }
    } else if (kind === "recents") {
      state.recentsCollapsed = !state.recentsCollapsed
      try { window.localStorage.setItem(RECENTS_COLLAPSED_KEY, state.recentsCollapsed ? "1" : "0") } catch { /* ignore */ }
    } else {
      return
    }
    state.sig = ""
    sync()
  }

  // 打开最近会话：优先用 ui-workspace 的导航服务；不可用时退回点击原生行
  // （必要时先展开所属工作区，等 React 渲染出会话行后再点）。
  const openSessionById = (sessionId) => {
    if (!sessionId) return
    try {
      const ui = safeGet("uiWorkspace")
      if (ui && typeof ui.openSession === "function") { ui.openSession(sessionId); return }
    } catch { /* fall through */ }
    const direct = document.querySelector('[data-row-key="session:' + sessionId + '"]')
    if (direct) { direct.click(); direct.scrollIntoView({ block: "nearest" }); return }
    const data = readData()
    const owner = (data.workspaces || []).find((ws) => Array.isArray(ws.sessionIds) && ws.sessionIds.includes(sessionId))
    const workspaceId = owner ? String(owner.workspaceId) : ""
    const workspaceRow = workspaceId ? findNativeRow(workspaceId) : null
    if (!workspaceRow) { showToast("没有找到该会话所在的工作区", true); return }
    if (workspaceRow.getAttribute("aria-expanded") !== "true") workspaceRow.click()
    setTimeout(() => {
      const target = document.querySelector('[data-row-key="session:' + sessionId + '"]')
      if (target) { target.click(); target.scrollIntoView({ block: "nearest" }) }
      else showToast("会话不在当前列表可见范围内", true)
    }, 160)
  }

  const doPin = async (info) => {
    const payload = { workspaceId: info.workspaceId, path: info.path || "", title: info.title || "" }
    const method = info.pinned ? "unpin" : "pin"
    const result = await mutatePins(method, info.pinned ? { workspaceId: info.workspaceId } : payload)
    // mutatePins 已优先用宿主返回的权威 pins；旧宿主若未返回，则本地乐观更新兜底。
    if (!result || !Array.isArray(result.pins)) {
      if (info.pinned) state.pins = state.pins.filter((pin) => pin.workspaceId !== info.workspaceId)
      else state.pins = sbNormalizePins([{ ...payload, pinnedAt: new Date().toISOString() }, ...state.pins])
    }
    state.sig = ""
    closeMenu()
    scheduleSync()
    showToast(info.pinned ? "已取消置顶「" + info.title + "」" : "已置顶「" + info.title + "」")
  }

  const doReveal = async (info) => {
    if (!info.path) throw new Error("该项目没有目录路径")
    const result = await sbApi("reveal", { path: info.path })
    if (result && result.ok === false) throw new Error(result.error || "打开失败")
    closeMenu()
    showToast("已在文件管理器中显示：" + info.path)
  }

  const doOpen = async (info) => {
    if (!info.path) throw new Error("该项目没有目录路径")
    const result = await sbApi("open", { path: info.path })
    if (result && result.ok === false) throw new Error(result.error || "打开失败")
    closeMenu()
    showToast("已打开项目目录：" + info.path)
  }

  const doCopy = async (info) => {
    if (!info.path) throw new Error("该项目没有目录路径")
    const text = info.path
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text)
    } else {
      const input = document.createElement("textarea")
      input.value = text
      input.style.position = "fixed"
      input.style.opacity = "0"
      document.body.appendChild(input)
      input.select()
      try { document.execCommand("copy") } finally { input.remove() }
    }
    closeMenu()
    showToast("已复制项目路径")
  }

  const doAction = async (act, info) => {
    if (!info) return
    try {
      if (act === "pin" || act === "unpin") return await doPin(info)
      if (act === "edit-workspace") { closeMenu(); openEditDialog(info); return }
      if (act === "reveal") return await doReveal(info)
      if (act === "open") return await doOpen(info)
      if (act === "copy") return await doCopy(info)
      if (act === "new") { closeMenu(); clickNativeRowButton(info.workspaceId, "new"); return }
      if (act === "toggle") {
        const fromPinned = Boolean(state.menu && state.menu.__dshsciFromPinned)
        closeMenu()
        if (fromPinned) togglePinned(info.workspaceId)
        else clickNativeRowButton(info.workspaceId, "toggle")
        return
      }
    } catch (error) {
      showToast(String(error && error.message ? error.message : error), true)
    }
  }

  // ── 事件 ──
  const onContextMenu = (event) => {
    const target = event.target
    if (!target || typeof target.closest !== "function") return
    const row = target.closest(SIDEBAR_ROW_SEL)
    const pinnedRow = row ? null : target.closest("." + SIDEBAR_PINNED_CLS)
    if (!row && !pinnedRow) return
    const workspaceId = row
      ? String(row.getAttribute("data-row-key") || "").slice(SIDEBAR_ROW_PREFIX.length)
      : String(pinnedRow.getAttribute("data-dshsci-ws") || "")
    const info = resolveInfo(workspaceId)
    if (!info) return
    event.preventDefault()
    event.stopPropagation()
    openMenu(event.clientX, event.clientY, info, Boolean(pinnedRow))
  }

  const onDocumentClick = (event) => {
    const target = event.target
    if (!target || typeof target.closest !== "function") return
    // 工作区行「…」按钮打开的原生菜单：等 portal 出现后把项目级动作插进菜单顶部。
    const actionRow = target.closest(SIDEBAR_ROW_SEL)
    if (actionRow) {
      const button = target.closest("button")
      const buttons = Array.from(actionRow.querySelectorAll("button")).filter((item) => item.classList.contains("dshsci-row-edit") === false)
      if (button && buttons.length > 0 && buttons[0] === button) {
        const workspaceId = String(actionRow.getAttribute("data-row-key") || "").slice(SIDEBAR_ROW_PREFIX.length)
        if (workspaceId) watchNativeMenu(workspaceId)
      }
    }
    const actEl = target.closest("[data-dshsci-act]")
    if (actEl) {
      const act = String(actEl.getAttribute("data-dshsci-act") || "")
      if (act === "pinned-more-sessions" || act === "pinned-collapse-sessions") {
        event.preventDefault()
        event.stopPropagation()
        changePinnedWatermark(String(actEl.getAttribute("data-dshsci-ws") || ""), 0, act === "pinned-collapse-sessions")
        return
      }
      if (act === "recents-more") {
        event.preventDefault()
        event.stopPropagation()
        expandRecents()
        return
      }
      if (act === "more") {
        event.preventDefault()
        event.stopPropagation()
        const rect = actEl.getBoundingClientRect()
        const info = resolveInfo(String(actEl.getAttribute("data-dshsci-ws") || ""))
        if (info) openMenu(rect.left, rect.bottom + 4, info, true)
        return
      }
      if (act === "toggle-pinned") {
        event.preventDefault()
        event.stopPropagation()
        togglePinned(String(actEl.getAttribute("data-dshsci-ws") || ""))
        return
      }
      if (act === "toggle-workspaces") {
        event.preventDefault()
        event.stopPropagation()
        toggleWorkspaces()
        return
      }
      if (act === "toggle-section") {
        event.preventDefault()
        event.stopPropagation()
        toggleSection(String(actEl.getAttribute("data-dshsci-section-kind") || ""))
        return
      }
      const wsAttr = String(actEl.getAttribute("data-dshsci-ws") || "")
      const menuInfo = state.menu && state.menu.contains(actEl) ? state.menu.__dshsciInfo : null
      const info = wsAttr ? resolveInfo(wsAttr) : menuInfo
      if (info) {
        event.preventDefault()
        event.stopPropagation()
        const fromNativeMenu = Boolean(actEl.closest('[data-dshsci-native-item]'))
        void doAction(act, info)
        if (fromNativeMenu) closeNativeMenus()
        return
      }
    }
    const recentRow = target.closest("[data-dshsci-session]")
    if (recentRow) {
      event.preventDefault()
      event.stopPropagation()
      openSessionById(String(recentRow.getAttribute("data-dshsci-session") || ""))
      return
    }
    const workspacesHeader = target.closest('[class*="_sectionHeader"]')
    if (workspacesHeader && !target.closest("button") && workspacesHeader.parentElement
      && workspacesHeader.parentElement.hasAttribute("data-dshsci-workspaces")) {
      event.preventDefault()
      event.stopPropagation()
      toggleWorkspaces()
      return
    }
    if (state.menu && !state.menu.contains(target)) closeMenu()
    if (state.pop && !state.pop.contains(target)) closePop()
    const pinnedRow = target.closest("." + SIDEBAR_PINNED_CLS)
    if (pinnedRow) {
      togglePinned(String(pinnedRow.getAttribute("data-dshsci-ws") || ""))
    }
  }

  const onPinnedKeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return
    const target = event.target
    if (!target || typeof target.closest !== "function") return
    if (target.closest("button")) return
    const recentRow = target.closest("[data-dshsci-session]")
    if (recentRow) {
      event.preventDefault()
      openSessionById(String(recentRow.getAttribute("data-dshsci-session") || ""))
      return
    }
    const pinnedRow = target.closest("." + SIDEBAR_PINNED_CLS)
    if (!pinnedRow) return
    event.preventDefault()
    togglePinned(String(pinnedRow.getAttribute("data-dshsci-ws") || ""))
  }

  const onMouseOver = (event) => {
    const target = event.target
    if (!target || typeof target.closest !== "function") return
    const row = target.closest(SIDEBAR_ROW_SEL)
    const pinnedRow = row ? null : target.closest("." + SIDEBAR_PINNED_CLS)
    if (!row && !pinnedRow) return
    const workspaceId = row
      ? String(row.getAttribute("data-row-key") || "").slice(SIDEBAR_ROW_PREFIX.length)
      : String(pinnedRow.getAttribute("data-dshsci-ws") || "")
    setHover(row || pinnedRow, workspaceId)
  }

  const onMouseOut = (event) => {
    if (!state.hoverRow) return
    const related = event.relatedTarget
    if (related && (state.hoverRow.contains(related) || (state.pop && state.pop.contains(related)))) return
    clearHover()
  }

  const onScrollOrResize = () => {
    closeMenu()
    if (state.pop) {
      const anchor = state.hoverRow
      if (anchor && anchor.isConnected) {
        const rect = anchor.getBoundingClientRect()
        const popRect = state.pop.getBoundingClientRect()
        const left = rect.right + 8 + popRect.width > window.innerWidth ? Math.max(8, rect.left - popRect.width - 8) : rect.right + 8
        const top = Math.max(8, Math.min(rect.top, window.innerHeight - popRect.height - 8))
        state.pop.style.left = Math.round(left) + "px"
        state.pop.style.top = Math.round(top) + "px"
      } else {
        closePop()
      }
    }
  }

  document.addEventListener("contextmenu", onContextMenu, true)
  document.addEventListener("click", onDocumentClick, true)
  document.addEventListener("mouseover", onMouseOver, true)
  document.addEventListener("mouseout", onMouseOut, true)
  document.addEventListener("keydown", menuKeydown, true)
  document.addEventListener("keydown", onPinnedKeydown, true)
  window.addEventListener("resize", onScrollOrResize)
  document.addEventListener("scroll", onScrollOrResize, true)
  // 只有「可能影响侧栏浏览区」的 DOM 变更才触发重同步：会话消息流式渲染会造成大量
  // body 级 childList 变更，若每次都扫侧栏会浪费主线程。我们的注入节点自身变更也跳过。
  const isRelevantNode = (node) => {
    if (!node || node.nodeType !== 1) return false
    // 注入区被 React 重渲染移出时需要重新安放；注入区内部更新则跳过（避免自触发循环）。
    if (node === state.pinnedEl || node === state.recentsEl) return true
    if (node.closest && node.closest("[data-dshsci-section],.dshsci-menu,.dshsci-pop,.dshsci-toast")) return false
    if (node.matches && node.matches(SIDEBAR_ROW_SEL)) return true
    if (node.querySelector && node.querySelector(SIDEBAR_ROW_SEL)) return true
    const cls = typeof node.className === "string" ? node.className : ""
    return cls.includes("_panelList") || cls.includes("_listArea") || cls.includes("_sectionHeader")
  }
  // 侧栏浏览区包含性剪枝：流式 token 只改主对话区，先判 record 是否落在侧栏根内，
  // 不落在就整条丢弃——每个 token 只付一次 contains()，而不是走完整重同步。
  const inBrowserRoot = (node, root) => {
    if (node === root) return true
    try { return root.contains(node) } catch { return false }
  }
  const touchesSidebar = (record) => {
    const root = state.browserRoot
    // 还没认出侧栏根（首帧 / 侧栏被整体替换）：保守地按旧规则判定，保证不漏同步。
    if (!root || !root.isConnected) return true
    if (inBrowserRoot(record.target, root)) return true
    if (isRelevantNode(record.target)) return true
    for (const node of record.addedNodes || []) if (inBrowserRoot(node, root) || isRelevantNode(node)) return true
    for (const node of record.removedNodes || []) if (isRelevantNode(node)) return true
    return false
  }
  const bodyObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (touchesSidebar(record)) { scheduleSync(); return }
    }
  })
  bodyObserver.observe(document.body, { childList: true, subtree: true })
  state.observers.push(bodyObserver)

  // 服务绑定是一次性事件：就绪立即停表；未就绪时有限次重试（约 60s 后放弃），
  // 不再常驻 500ms 轮询。
  let serviceTries = 0
  const servicesPoll = setInterval(() => {
    if (state.disposed) { clearInterval(servicesPoll); return }
    if (state.servicesReady) { clearInterval(servicesPoll); return }
    state.servicesReady = bindServices()
    if (state.servicesReady) {
      clearInterval(servicesPoll)
      scheduleSync()
    } else if (++serviceTries >= 120) {
      clearInterval(servicesPoll)
    }
  }, 500)
  state.intervals.push(servicesPoll)

  // 启动顺序：先拿宿主置顶状态与平台，再首屏同步；宿主不可用时保持空置顶区（不阻塞原生侧栏）。
  sbApi("config")
    .then((result) => { if (result && result.ok !== false && typeof result.platform === "string") state.platform = result.platform })
    .catch(() => { /* ignore */ })
    .then(() => fetchPins())
    .then((applied) => { if (applied) scheduleSync() })
    .catch(() => { /* 宿主未安装 sidebar-ui 时静默降级 */ })

  state.servicesReady = bindServices()
  scheduleSync()

  // ── 找到项目：在侧栏定位当前会话（最近 → 置顶 → 工作区 轮转）──────────────
  // 同一个会话最多出现在三处：置顶项目展开后的内联会话行、原生工作区分组里的会话行、
  // 「最近」聚合列表。按钮每次点击定位下一处（自动展开对应 section / 工作区分组 /
  // 收起为 rail 的侧栏），滚动到可见位置并播放高亮动画；连续点击即在三栏间轮转。
  let findCursor = { sessionId: "", kind: "" }
  let findHighlightTimer = 0
  let findBusy = false

  const findWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  const findCssEscape = (value) => {
    const text = String(value === undefined || value === null ? "" : value)
    if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") return CSS.escape(text)
    return text.replace(/["\\\]]/g, "\\$&")
  }

  // 行是否真的可见：侧栏 rail / 「搜索会话」视图 / 「工作区」section 折叠时，原生行仍留在
  // DOM 里但 display:none —— 只按 querySelector 判存在会把滚动条滚到顶部、并返回一个
  // 「已定位」的假成功（getBoundingClientRect 全 0）。定位一律要求 getClientRects 非空。
  const findRowVisible = (row) => {
    if (!row) return false
    try {
      if (typeof row.getClientRects === "function") return row.getClientRects().length > 0
    } catch {
      /* 退化为「存在即可」 */
    }
    return true
  }

  const findSessionWorkspace = (sessionId, data) => {
    const list = data && Array.isArray(data.workspaces) ? data.workspaces : []
    for (const ws of list) {
      if (ws && Array.isArray(ws.sessionIds) && ws.sessionIds.indexOf(sessionId) >= 0) return ws
    }
    // 工作区快照的 sessionIds 可能滞后（刚建的会话）或会话已迁移目录：按 cwd 兜底。
    const summary = data && data.sessionsById ? data.sessionsById[sessionId] : undefined
    return summary ? sbFindWorkspaceByCwd(list, summary.cwd) : null
  }

  const findWorkspaceRowSelector = (workspaceId) => '[data-row-key="workspace:' + findCssEscape(String(workspaceId)) + '"]'

  // 原生工作区树按路径前缀嵌套：祖先分组折叠时子工作区行根本不会渲染，定位前逐级展开。
  const findExpandWorkspaceAncestors = async (data, workspace) => {
    const ancestorIds = sbFindWorkspaceAncestors(data && data.workspaces, workspace && workspace.path, workspace && workspace.workspaceId)
    for (const ancestorId of ancestorIds) {
      const row = document.querySelector(findWorkspaceRowSelector(ancestorId))
      if (row !== null && row.getAttribute("aria-expanded") !== "true") {
        row.click()
        await findWait(140)
      }
    }
  }

  // 最近的可滚动祖先：优先用侧栏中段（data-dshsci-scroll），侧栏 rail / 搜索视图下
  // 原生列表自己滚动时也能找到正确的容器。
  const findScrollParent = (row) => {
    let node = row ? row.parentElement : null
    for (let depth = 0; depth < 12 && node && node !== document.body; depth += 1, node = node.parentElement) {
      let style = null
      try { style = window.getComputedStyle(node) } catch { style = null }
      if (!style) continue
      const overflowY = style.overflowY
      if (overflowY !== "auto" && overflowY !== "scroll" && overflowY !== "overlay") continue
      if (node.scrollHeight <= node.clientHeight + 2) continue
      return node
    }
    return null
  }

  const findScrollTo = (row) => {
    if (!row) return
    const scroller = findScrollParent(row)
    if (scroller) {
      const rowRect = row.getBoundingClientRect()
      const boxRect = scroller.getBoundingClientRect()
      const top = Math.max(0, Math.round(scroller.scrollTop + (rowRect.top - boxRect.top) - (scroller.clientHeight - rowRect.height) / 2))
      try { scroller.scrollTo({ top, behavior: "smooth" }) } catch { scroller.scrollTop = top }
      return
    }
    try { row.scrollIntoView({ block: "center", behavior: "smooth" }) } catch {
      try { row.scrollIntoView() } catch { /* ignore */ }
    }
  }

  const findFlash = (row) => {
    clearTimeout(findHighlightTimer)
    // 只保留最新一处的脉冲：上一次的类名在快速连点时也要立刻摘掉。
    for (const previous of document.querySelectorAll("." + SB_FIND_HIGHLIGHT_CLS)) previous.classList.remove(SB_FIND_HIGHLIGHT_CLS)
    row.classList.remove(SB_FIND_HIGHLIGHT_CLS)
    // 强制一次回流，让同一行的连续定位也能重播脉冲动画。
    void row.offsetWidth
    row.classList.add(SB_FIND_HIGHLIGHT_CLS)
    findHighlightTimer = setTimeout(() => {
      findHighlightTimer = 0
      if (row.isConnected) row.classList.remove(SB_FIND_HIGHLIGHT_CLS)
    }, SB_FIND_HIGHLIGHT_MS)
  }

  // 侧栏收起成 rail（或列表被搜索视图替换）时先展开：原生折叠按钮是侧栏根元素里
  // 第一个带 *_toggle 的按钮；找不到就放弃（由调用方提示）。
  const findEnsureSidebarExpanded = async () => {
    if (document.querySelector(SIDEBAR_ROW_SEL)) return true
    let root = null
    try {
      root = Array.prototype.find.call(
        document.querySelectorAll('[class*="_collapsed"]'),
        (el) => typeof el.className === "string" && el.className.indexOf("_root") >= 0,
      ) || null
    } catch { root = null }
    if (!root) return false
    const toggle = root.querySelector('button[class*="_toggle"]') || root.querySelector("button")
    if (!toggle) return false
    toggle.click()
    await findWait(360)
    return Boolean(document.querySelector(SIDEBAR_ROW_SEL))
  }

  // 侧栏可能停在「搜索会话」结果视图（有 query 时列表被搜索结果替换，原生行全部卸载）：
  // 先点清空按钮；没有清空按钮（搜索框已收起）时直接把搜索框的值清空并派发 input 事件
  // （React onChange 会复位 query，列表随之恢复）。恢复不了返回 false。
  const findClearSidebarSearch = async () => {
    if (document.querySelector(SIDEBAR_ROW_SEL)) return false
    const clear = document.querySelector('button[class*="_clearButton"]')
    if (clear !== null) {
      clear.click()
    } else {
      const input = document.querySelector('input[class*="_searchInput"]')
      if (input === null) return false
      try {
        const proto = typeof HTMLInputElement !== "undefined" ? HTMLInputElement.prototype : null
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null
        if (setter) setter.call(input, "")
        else input.value = ""
        input.dispatchEvent(new Event("input", { bubbles: true }))
        input.dispatchEvent(new Event("change", { bubbles: true }))
      } catch { return false }
    }
    await findWait(260)
    return Boolean(document.querySelector(SIDEBAR_ROW_SEL))
  }

  // 置顶区出现位置：必要时展开置顶 section、展开该项目的会话列表、抬高可见水位。
  const findPinnedOccurrence = (sessionId, data) => {
    if (!state.pinnedEl || !state.pinnedEl.isConnected) return null
    if (state.pinnedEl.classList.contains("is-hidden")) return null
    const ws = findSessionWorkspace(sessionId, data)
    if (!ws) return null
    const workspaceId = String(ws.workspaceId)
    if (!state.pins.some((pin) => pin.workspaceId === workspaceId)) return null
    let changed = false
    if (state.pinnedCollapsed) {
      state.pinnedCollapsed = false
      try { window.localStorage.setItem(PINNED_COLLAPSED_KEY, "0") } catch { /* ignore */ }
      changed = true
    }
    if (!state.pinnedExpanded.has(workspaceId)) {
      state.pinnedExpanded.add(workspaceId)
      try { window.localStorage.setItem(PINNED_EXPANDED_KEY, JSON.stringify([...state.pinnedExpanded])) } catch { /* ignore */ }
      changed = true
    }
    if (changed) { state.sig = ""; sync() }
    // 默认只展示前 PINNED_SESSION_WATERMARK 条：目标会话在更后面时把水位抬到它之后。
    const item = state.pinnedItems.find((entry) => entry.workspaceId === workspaceId)
    if (!item) return null
    const index = item.sessions.findIndex((entry) => entry.id === sessionId)
    if (index < 0) return null
    const watermark = state.pinnedWatermark.get(workspaceId) || PINNED_SESSION_WATERMARK
    if (index >= watermark) {
      const remaining = item.sessions.length - (index + 1)
      state.pinnedWatermark.set(workspaceId, remaining <= PINNED_SESSION_WATERMARK ? Infinity : index + 1)
      state.sig = ""
      sync()
    }
    return state.pinnedEl.querySelector('.dshsci-pinned-session[data-dshsci-session="' + findCssEscape(sessionId) + '"]')
  }

  // 工作区出现位置：原生会话行（data-row-key="session:<id>"）。可能要先展开工作区
  // section、展开侧栏、展开祖先分组与所属分组、点开分组水位——展开后由 React 异步渲染，轮询等待。
  const findWorkspaceOccurrence = async (sessionId, data) => {
    const selector = '[data-row-key="session:' + findCssEscape(sessionId) + '"]'
    let row = document.querySelector(selector)
    if (findRowVisible(row)) return row
    if (state.workspacesCollapsed) {
      state.workspacesCollapsed = false
      try { window.localStorage.setItem(WORKSPACES_COLLAPSED_KEY, "0") } catch { /* ignore */ }
      state.sig = ""
      sync()
      row = document.querySelector(selector)
      if (findRowVisible(row)) return row
    }
    const expanded = await findEnsureSidebarExpanded()
    row = document.querySelector(selector)
    if (findRowVisible(row)) return row
    if (!expanded && !document.querySelector(SIDEBAR_ROW_SEL)) return null
    const ws = findSessionWorkspace(sessionId, data)
    if (!ws) return null
    await findExpandWorkspaceAncestors(data, ws)
    const workspaceRow = document.querySelector(findWorkspaceRowSelector(ws.workspaceId))
    if (workspaceRow !== null && workspaceRow.getAttribute("aria-expanded") !== "true") {
      workspaceRow.click()
      await findWait(140)
    }
    // 原生分组的「显示更多会话」水位行：目标不在前 N 条时先点开它。
    if (document.querySelector(selector) === null) {
      const overflow = document.querySelector('[data-row-key="overflow:' + findCssEscape(String(ws.workspaceId)) + '"]')
      if (overflow !== null) {
        overflow.click()
        await findWait(140)
      }
    }
    const deadline = Date.now() + SB_FIND_RENDER_WAIT_MS
    while (Date.now() < deadline) {
      row = document.querySelector(selector)
      if (findRowVisible(row)) return row
      await findWait(60)
    }
    return null
  }

  // 「最近」出现位置：注入的最近 section 行（默认收起的 section 先展开；目标在可见水位
  // 之外时把水位抬到它之后）。
  const findRecentsOccurrence = (sessionId) => {
    if (!state.recentsEl || !state.recentsEl.isConnected) return null
    if (state.recentsEl.classList.contains("is-hidden")) return null
    if (state.recentsCollapsed) {
      state.recentsCollapsed = false
      try { window.localStorage.setItem(RECENTS_COLLAPSED_KEY, "0") } catch { /* ignore */ }
      state.sig = ""
      sync()
    }
    const index = state.recentsItems.findIndex((entry) => entry.id === sessionId)
    if (index >= 0 && index >= state.recentsWatermark) {
      state.recentsWatermark = index + 1
      state.sig = ""
      sync()
    }
    return state.recentsEl.querySelector('.dshsci-recent-row[data-dshsci-session="' + findCssEscape(sessionId) + '"]')
  }

  // 兜底：会话行确实不在三栏（未分组 / 团队子会话 / 超出水位）时，定位「所属项目行」。
  const findProjectOccurrence = async (sessionId) => {
    if (!document.querySelector(SIDEBAR_ROW_SEL)) {
      const expanded = await findEnsureSidebarExpanded()
      if (!expanded) return null
      sync()
    }
    const data = readData()
    const ws = findSessionWorkspace(sessionId, data)
    if (!ws) return null
    if (state.workspacesCollapsed) {
      state.workspacesCollapsed = false
      try { window.localStorage.setItem(WORKSPACES_COLLAPSED_KEY, "0") } catch { /* ignore */ }
      state.sig = ""
      sync()
    }
    await findExpandWorkspaceAncestors(data, ws)
    const row = document.querySelector(findWorkspaceRowSelector(ws.workspaceId))
    if (!findRowVisible(row)) return null
    return { row, title: ws.title || "" }
  }

  const findOccurrence = async (kind, sessionId, data) => {
    if (kind === "pinned") return findPinnedOccurrence(sessionId, data)
    if (kind === "recents") return findRecentsOccurrence(sessionId)
    return findWorkspaceOccurrence(sessionId, data)
  }

  // 失败时留一份诊断快照（不弹窗、不发网络请求），方便在 DevTools 里看为什么没找到。
  const findRecordDebug = (sessionId, extra) => {
    try {
      const data = readData()
      const ws = findSessionWorkspace(sessionId, data)
      window.__dshsciFindDebug = {
        at: new Date().toISOString(),
        sessionId,
        workspaceId: ws ? String(ws.workspaceId) : null,
        attempts: extra && extra.attempts ? extra.attempts : 0,
        sidebarRows: document.querySelectorAll(SIDEBAR_ROW_SEL).length,
        sidebarRegion: Boolean(document.querySelector('[data-dshsci-scroll], [class*="_regionArea"]')),
        pins: state.pins.length,
        pinnedSection: state.pinnedEl ? state.pinnedEl.className : null,
        recentsSection: state.recentsEl ? state.recentsEl.className : null,
        sessionRow: Boolean(document.querySelector('[data-row-key="session:' + findCssEscape(sessionId) + '"]')),
        recentRows: document.querySelectorAll('.dshsci-recent-row').length,
        pinnedSessionRows: document.querySelectorAll('.dshsci-pinned-session').length,
      }
    } catch { /* 诊断失败不影响主流程 */ }
  }

  /** 单轮尝试：展开侧栏/注入区后按光标顺序试三个栏，命中则高亮并返回。 */
  const findLocateOnce = async (id) => {
    const data = readData()
    // 侧栏收起成 rail / 停在搜索视图时注入区被隐藏（原生行也全部卸载）：先恢复列表
    // （展开 rail，或清空搜索），再把注入区重新挂回去，否则首击会漏掉置顶/最近。
    if (!document.querySelector(SIDEBAR_ROW_SEL)) {
      const expanded = await findEnsureSidebarExpanded()
      if (expanded) sync()
      else if (await findClearSidebarSearch()) sync()
    }
    const available = ["workspace"]
    if (state.pinnedEl && state.pinnedEl.isConnected && !state.pinnedEl.classList.contains("is-hidden")) available.unshift("pinned")
    if (state.recentsEl && state.recentsEl.isConnected && !state.recentsEl.classList.contains("is-hidden")) available.push("recents")
    const lastKind = findCursor.sessionId === id ? findCursor.kind : ""
    const start = lastKind ? SB_FIND_SECTIONS.indexOf(lastKind) + 1 : 0
    for (let step = 0; step < SB_FIND_SECTIONS.length; step += 1) {
      const kind = SB_FIND_SECTIONS[(start + step) % SB_FIND_SECTIONS.length]
      if (available.indexOf(kind) < 0) continue
      let row = await findOccurrence(kind, id, data)
      if (!findRowVisible(row)) continue
      // React 可能在展开后重建行：等两帧再取一次，避免高亮/滚动落在已卸载的节点上。
      await new Promise((resolve) => {
        if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))
        else setTimeout(resolve, 32)
      })
      row = await findOccurrence(kind, id, data)
      if (!findRowVisible(row)) continue
      findCursor = { sessionId: id, kind }
      findFlash(row)
      findScrollTo(row)
      return { ok: true, kind, label: SB_FIND_LABELS[kind] || kind }
    }
    return { ok: false }
  }

  /**
   * 定位当前会话在侧栏的下一处出现位置：从上次定位的栏之后开始，按
   * 最近 → 置顶 → 工作区 轮转，跳过不存在/不可达的栏；命中后滚动 + 高亮。
   * 页面刚刷新、列表还在加载时第一轮可能什么都找不到 —— 重试窗口内会自动重试；
   * 仍然找不到会话行时退回定位「所属项目行」（未分组 / 团队子会话 / 超出水位）。
   * @returns {Promise<{ok: boolean, kind?: string, label?: string, error?: string}>}
   */
  const locateSessionInSidebar = async (sessionId) => {
    const id = String(sessionId === undefined || sessionId === null ? "" : sessionId)
    if (!id) return { ok: false, error: "没有可定位的会话" }
    if (findBusy) return { ok: false, busy: true, error: "正在定位…" }
    findBusy = true
    try {
      const deadline = Date.now() + SB_FIND_RETRY_WINDOW_MS
      let result = await findLocateOnce(id)
      let attempts = 1
      while (!result.ok && Date.now() < deadline) {
        try { sync() } catch { /* ignore */ }
        await findWait(180 + Math.min(200, attempts * 40))
        attempts += 1
        result = await findLocateOnce(id)
      }
      if (result.ok) return result
      const project = await findProjectOccurrence(id)
      if (project) {
        findCursor = { sessionId: id, kind: "" }
        await new Promise((resolve) => {
          if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))
          else setTimeout(resolve, 32)
        })
        findFlash(project.row)
        findScrollTo(project.row)
        return { ok: true, kind: "project", label: "项目「" + (project.title || "当前工作区") + "」" }
      }
      findCursor = { sessionId: id, kind: "" }
      findRecordDebug(id, { attempts })
      return { ok: false, error: "未在左侧栏找到当前会话（已尝试展开侧栏 / 置顶 / 工作区 / 最近）" }
    } finally {
      findBusy = false
    }
  }

  // ── 全局搜索：定位「项目行」（原生工作区行）──────────────────────────────
  // 全局搜索选中一个项目后调用：展开收成 rail 的侧栏 / 清掉「搜索会话」结果视图 /
  // 展开「工作区」section 与路径祖先分组，滚到该项目行并播放高亮。
  const findWorkspaceRowOnce = async (workspaceId, data) => {
    const selector = findWorkspaceRowSelector(workspaceId)
    let row = document.querySelector(selector)
    if (findRowVisible(row)) return row
    // 列表不可见（rail 收起 / 搜索视图 / 「工作区」section 折叠）时原生行仍在 DOM 里但
    // display:none：先恢复列表，否则 getBoundingClientRect 全 0，滚动与高亮都落在空处。
    if (!document.querySelector(SIDEBAR_ROW_SEL)) {
      const expanded = await findEnsureSidebarExpanded()
      if (!expanded) await findClearSidebarSearch()
      sync()
    }
    if (state.workspacesCollapsed) {
      state.workspacesCollapsed = false
      try { window.localStorage.setItem(WORKSPACES_COLLAPSED_KEY, "0") } catch { /* ignore */ }
      state.sig = ""
      sync()
    }
    row = document.querySelector(selector)
    if (findRowVisible(row)) return row
    const list = data && Array.isArray(data.workspaces) ? data.workspaces : []
    const ws = list.find((item) => item && String(item.workspaceId) === String(workspaceId))
    if (ws) await findExpandWorkspaceAncestors(data, ws)
    const deadline = Date.now() + SB_FIND_RENDER_WAIT_MS
    while (Date.now() < deadline) {
      row = document.querySelector(selector)
      if (findRowVisible(row)) return row
      await findWait(60)
    }
    return null
  }

  /**
   * 定位一个项目（工作区）在左侧栏的行：页面刚刷新 / 列表还在加载时在重试窗口内重试；
   * 命中后滚到可见位置并高亮。
   * @returns {Promise<{ok: boolean, kind?: string, label?: string, error?: string}>}
   */
  const locateWorkspaceInSidebar = async (workspaceId) => {
    const id = String(workspaceId === undefined || workspaceId === null ? "" : workspaceId)
    if (!id) return { ok: false, error: "没有可定位的项目" }
    if (findBusy) return { ok: false, busy: true, error: "正在定位…" }
    findBusy = true
    try {
      const deadline = Date.now() + SB_FIND_RETRY_WINDOW_MS
      let data = readData()
      let row = await findWorkspaceRowOnce(id, data)
      let attempts = 1
      while (!row && Date.now() < deadline) {
        try { sync() } catch { /* ignore */ }
        await findWait(180 + Math.min(200, attempts * 40))
        attempts += 1
        data = readData()
        row = await findWorkspaceRowOnce(id, data)
      }
      if (!row) {
        try {
          window.__dshsciFindDebug = {
            at: new Date().toISOString(),
            workspaceId: id,
            attempts,
            sidebarRows: document.querySelectorAll(SIDEBAR_ROW_SEL).length,
            workspacesCollapsed: state.workspacesCollapsed,
          }
        } catch { /* 诊断失败不影响主流程 */ }
        return { ok: false, error: "未在左侧栏找到该项目（已尝试展开侧栏 / 工作区 / 祖先分组）" }
      }
      // React 可能在展开后重建行：等两帧再取一次，避免高亮 / 滚动落在已卸载的节点上。
      await new Promise((resolve) => {
        if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))
        else setTimeout(resolve, 32)
      })
      row = document.querySelector(findWorkspaceRowSelector(id)) || row
      if (!row.isConnected || !findRowVisible(row)) return { ok: false, error: "项目行已卸载，请重试" }
      findFlash(row)
      findScrollTo(row)
      const ws = (data.workspaces || []).find((item) => item && String(item.workspaceId) === id)
      return { ok: true, kind: "workspace", label: (ws && ws.title) || id }
    } finally {
      findBusy = false
    }
  }

  sbFindSessionApi = {
    locateNext: locateSessionInSidebar,
    locateWorkspace: locateWorkspaceInSidebar,
    openSession: openSessionById,
    pinnedIds: () => state.pins.map((pin) => pin.workspaceId),
    notify: showToast,
  }

  const cleanup = () => {
    if (state.disposed) return
    state.disposed = true
    document.removeEventListener("contextmenu", onContextMenu, true)
    document.removeEventListener("click", onDocumentClick, true)
    document.removeEventListener("mouseover", onMouseOver, true)
    document.removeEventListener("mouseout", onMouseOut, true)
    document.removeEventListener("keydown", menuKeydown, true)
    document.removeEventListener("keydown", onPinnedKeydown, true)
    window.removeEventListener("resize", onScrollOrResize)
    document.removeEventListener("scroll", onScrollOrResize, true)
    while (state.observers.length) state.observers.pop().disconnect()
    while (state.intervals.length) clearInterval(state.intervals.pop())
    while (state.unsubs.length) { try { state.unsubs.pop()() } catch { /* ignore */ } }
    clearTimeout(state.syncTimer)
    clearTimeout(findHighlightTimer)
    findHighlightTimer = 0
    sbFindSessionApi = null
    stopNativeCardWatch()
    clearPendingNativeMenu()
    clearTimeout(state.hoverTimer)
    clearTimeout(state.hideTimer)
    clearTimeout(state.toastTimer)
    closeMenu(); closePop(); closeEditDialog()
    if (state.toast) { state.toast.remove(); state.toast = null }
    for (const toggle of document.querySelectorAll(".dshsci-workspaces-toggle")) toggle.remove()
    for (const root of document.querySelectorAll("[data-dshsci-workspaces]")) root.removeAttribute("data-dshsci-workspaces")
    resetScrollMarkers()
    if (state.pinnedEl) { state.pinnedEl.remove(); state.pinnedEl = null }
    if (state.recentsEl) { state.recentsEl.remove(); state.recentsEl = null }
    if (cssTag && cssTag.parentElement) cssTag.remove()
  }

  try {
    if (typeof ctx.effect === "function") ctx.effect(() => cleanup)
    else if (typeof ctx.on === "function") ctx.on("dispose", cleanup)
  } catch { /* ignore */ }
}

// 供 test/sidebar-client.test.mjs 通过 bundle 的 plugin._sidebarTest 调用的测试接口。
const sbTest = {
  sbWatchViewport,
  sbEscapeHtml,
  sbRelativeTime,
  sbRevealLabel,
  sbMenuModel,
  sbClampMenuPosition,
  sbSessionStats,
  sbNormalizePins,
  sbFindNextSection,
  sbFindSections: SB_FIND_SECTIONS,
  sbNormalizePathKey,
  sbFindWorkspaceByCwd,
  sbFindWorkspaceAncestors,
}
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
// dsh-science 科研工作台 Web 面板 —— Client 源码（打包进 remote-hosts-ui 同一 client bundle）
//
// 说明：DSH 的 client-modules 按包名只解析一个 `exports["./client"]`/`dsh.client` 声明，
// 因此本面板与远程主机页共用同一个 client bundle（scripts/build-client-bundle.mjs 会把
// 本文件与主入口 src/index.js 按顺序拼接成 factory 作用域，共享 React / h / 主题变量）。
// 文件名统一加 wb 前缀避免跨文件命名冲突。数据通过 fetch 调用宿主侧 webServer 路由
// /dsh-science/workbench/<method>（engines/workbench-ui.mjs）。

// 主题对齐 DSH 设置页：全部使用 shell 提供的 --dsw-alias-* 主题变量（dsh-client-ui-theme）。
const wbCSS = `
.wbui{font-size:13px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:12px;padding:4px 2px 16px;max-width:860px}
.wbui-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wbui-title{font-size:16px;font-weight:500;line-height:24px}
.wbui-hint{font-size:12px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace}
.wbui-err{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.wbui-busy{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wbui-btn{box-sizing:border-box;height:28px;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;background:0 0;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:0 12px;display:inline-flex;align-items:center;justify-content:center}
.wbui-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wbui-btn:disabled{opacity:.5;cursor:default}
.wbui-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.wbui-btn-danger{color:var(--dsw-alias-state-error-primary)}
.wbui-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.wbui-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px}
.wbui-stat{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:2px}
.wbui-stat-num{font-size:18px;font-weight:600;line-height:24px}
.wbui-stat-label{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wbui-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wbui-projtitle{font-weight:500;font-size:14px;line-height:22px}
.wbui-badge{font-size:11px;line-height:16px;border-radius:4px;padding:1px 6px;border:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));color:var(--dsw-alias-label-secondary)}
.wbui-badge-active{color:var(--dsw-alias-state-success-primary)}
.wbui-badge-paused{color:var(--dsw-alias-state-warn-primary)}
.wbui-badge-finished{color:var(--dsw-alias-label-tertiary)}
.wbui-badge-archived{color:var(--dsw-alias-label-secondary)}
.wbui-badge-priority{color:var(--dsw-alias-state-warn-primary)}
.wbui-meta{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wbui-parent{font-size:12px;color:var(--dsw-alias-label-secondary)}
.wbui-cat{font-size:13px;font-weight:500;line-height:20px;margin-top:6px}
.wbui-input{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 8px;font-size:12px;background:0 0;color:var(--dsw-alias-label-primary)}
.wbui-select{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:4px 6px;font-size:12px;background:0 0;color:var(--dsw-alias-label-primary)}
.wbui-field{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.wbui-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.wbui-empty{font-size:12px;color:var(--dsw-alias-label-tertiary);padding:6px 0}
.wbui-tags{font-size:12px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,Menlo,monospace}
.wbui-section-head{display:flex;align-items:center;gap:8px;margin-top:4px}
.wbui-section-title{font-size:14px;font-weight:500;line-height:22px}
.wbui-filerow{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
`

const wbApi = (method, body) =>
  fetch("/dsh-science/workbench/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }).then((r) => r.json())

const statusLabel = (s) => ({ active: "进行中", paused: "已暂停", finished: "已结束", archived: "已归档" }[s] || s)
const phaseLabel = (p) => ({ literature: "文献调研", hypothesis: "假设提出", experiment: "实验设计", analysis: "数据分析", manuscript: "论文撰写", concluded: "已收束" }[p] || p)

function WorkbenchPage() {
  const [root, setRoot] = React.useState("")
  const [overview, setOverview] = React.useState(null)
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState("")
  const [filter, setFilter] = React.useState({ category: "", status: "", priority: "" })
  const [editPath, setEditPath] = React.useState("")
  const [addOpen, setAddOpen] = React.useState(false)

  const load = React.useCallback(async (target) => {
    if (!target) { setOverview(null); return }
    setBusy("加载中…"); setError("")
    try {
      const res = await wbApi("overview", { root: target })
      if (res && res.ok === false) throw new Error(res.error)
      setOverview(res)
    } catch (e) { setError(String(e.message)) } finally { setBusy("") }
  }, [])

  React.useEffect(() => {
    wbApi("config").then((c) => {
      if (c && c.ok !== false && c.defaultRoot) {
        setRoot(c.defaultRoot)
        load(c.defaultRoot)
      }
    }).catch(() => {})
  }, [load])

  const refresh = React.useCallback(() => { if (overview) load(overview.root) }, [overview, load])
  const classify = async (path, patch) => {
    setBusy("保存中…"); setError("")
    try {
      const res = await wbApi("classify", { root: overview.root, path, ...patch })
      if (res && res.ok === false) throw new Error(res.error)
      setEditPath("")
      await load(overview.root)
    } catch (e) { setError(String(e.message)) } finally { setBusy("") }
  }
  const register = async (path, patch) => {
    setBusy("登记中…"); setError("")
    try {
      const res = await wbApi("register", { root: overview.root, path, ...patch })
      if (res && res.ok === false) throw new Error(res.error)
      setAddOpen(false)
      await load(overview.root)
    } catch (e) { setError(String(e.message)) } finally { setBusy("") }
  }

  const projects = overview ? overview.projects.filter((p) =>
    (!filter.category || p.category === filter.category) &&
    (!filter.status || p.status === filter.status) &&
    (!filter.priority || p.priority === filter.priority)
  ) : []
  const categories = overview ? [...new Set(projects.map((p) => p.category || "(未分类)"))] : []
  const s = overview ? (overview.summary || {}) : {}

  return h("div", { className: "wbui" },
    h("div", { className: "wbui-head" },
      h("span", { className: "wbui-title" }, "科研工作台"),
      h("span", { className: "wbui-meta" }, s.projects != null ? "共 " + overview.projects.length + " 个项目（已登记 " + (overview.projects.filter((p) => p.registeredAt).length) + "）" : "…"),
      busy ? h("span", { className: "wbui-busy" }, busy) : null,
      h("div", { style: { flex: 1 } }),
      h("button", { className: "wbui-btn", disabled: !!busy, onClick: refresh }, "刷新"),
      h("button", { className: "wbui-btn wbui-btn-primary", disabled: !!busy, onClick: () => setAddOpen(true) }, "＋ 登记项目"),
    ),
    h("div", { className: "wbui-row" },
      h("input", { className: "wbui-input", style: { flex: 1 }, value: root, onChange: (e) => setRoot(e.target.value), placeholder: "工作台根（伞目录，如 /Users/me/labs）" }),
      h("button", { className: "wbui-btn", disabled: !!busy || !root, onClick: () => load(root) }, "加载"),
    ),
    overview ? h("div", { className: "wbui-hint" }, "注册表：" + overview.registryFile) : null,
    error ? h("div", { className: "wbui-err" }, error) : null,
    addOpen ? h(RegisterForm, { root: overview && overview.root, onDone: register, onCancel: () => setAddOpen(false) }) : null,

    Object.keys(s).length ? h("div", { className: "wbui-summary" },
      stat(s.projects || 0, "项目"),
      stat(s.withManifest || 0, "含清单"),
      stat((s.total && s.total.hypotheses) || 0, "假设"),
      stat((s.total && s.total.experiments) || 0, "实验"),
      stat((s.total && s.total.artifacts) || 0, "工件"),
      stat((s.total && s.total.pendingReviews) || 0, "待处理评审"),
      stat((s.runningJobs && (s.runningJobs.running + s.runningJobs.submitted)) || 0, "运行中作业"),
    ) : null,

    overview ? h("div", { className: "wbui-filerow" },
      h("select", { className: "wbui-select", value: filter.category, onChange: (e) => setFilter({ ...filter, category: e.target.value }) },
        h("option", { value: "" }, "全部分类"),
        categories.map((c) => h("option", { value: c, key: c }, c))),
      h("select", { className: "wbui-select", value: filter.status, onChange: (e) => setFilter({ ...filter, status: e.target.value }) },
        h("option", { value: "" }, "全部状态"),
        ["active", "paused", "finished", "archived"].map((st) => h("option", { value: st, key: st }, statusLabel(st)))),
      h("select", { className: "wbui-select", value: filter.priority, onChange: (e) => setFilter({ ...filter, priority: e.target.value }) },
        h("option", { value: "" }, "全部优先级"),
        ["high", "medium", "low"].map((pr) => h("option", { value: pr, key: pr }, pr === "high" ? "高" : pr === "medium" ? "中" : "低"))),
    ) : null,

    overview === null ? h("div", { className: "wbui-empty" }, "设置工作台根后加载。") :
      projects.length === 0 ? h("div", { className: "wbui-empty" }, "暂无项目。子目录含 research-manifest.json 会自动收录；也可点“登记项目”。") :
        categories.map((cat) => h("div", { key: cat },
          h("div", { className: "wbui-cat" }, cat + "（" + projects.filter((p) => (p.category || "(未分类)") === cat).length + "）"),
          projects.filter((p) => (p.category || "(未分类)") === cat).map((p) => h(ProjectCard, {
            key: p.path, p, root: overview.root, busy, onEdit: () => setEditPath(editPath === p.path ? "" : p.path), editing: editPath === p.path, onClassify: classify, onMsg: setError,
          })),
        )),
  )
}

function stat(n, label) {
  return h("div", { className: "wbui-stat" },
    h("div", { className: "wbui-stat-num" }, n),
    h("div", { className: "wbui-stat-label" }, label))
}

function ProjectCard({ p, root, busy, editing, onEdit, onClassify, onMsg }) {
  const [draft, setDraft] = React.useState({ category: p.category || "", priority: p.priority || "medium", status: p.status || "active", notes: p.notes || "", tags: (p.tags || []).join(",") })
  const save = async () => {
    const tags = draft.tags.split(",").map((x) => x.trim()).filter(Boolean)
    try { await onClassify(p.path, { category: draft.category, priority: draft.priority, status: draft.status, notes: draft.notes, tags }) }
    catch (e) { onMsg(String(e.message)) }
  }
  const hyp = p.counts.hypotheses || {}
  const exp = p.counts.experiments || {}
  const jb = (p.jobs && p.jobs.by) || {}
  const activeJobs = (jb.running || 0) + (jb.submitted || 0)
  const badgeCls = p.status === "active" ? "wbui-badge-active" : p.status === "paused" ? "wbui-badge-paused" : p.status === "finished" ? "wbui-badge-finished" : "wbui-badge-archived"
  return h("div", { className: "wbui-card" },
    h("div", { className: "wbui-row" },
      h("span", { className: "wbui-projtitle" }, p.title || p.path),
      h("span", { className: "wbui-badge " + badgeCls }, statusLabel(p.status)),
      p.priority === "high" ? h("span", { className: "wbui-badge wbui-badge-priority" }, "高") : null,
      p.domain ? h("span", { className: "wbui-badge" }, p.domain) : null,
      p.manifest ? h("span", { className: "wbui-badge" }, phaseLabel(p.manifest.phase)) : null,
      h("div", { style: { flex: 1 } }),
      h("button", { className: "wbui-btn", disabled: !!busy, onClick: onEdit }, editing ? "收起" : "分类"),
    ),
    p.path !== p.title ? h("div", { className: "wbui-meta" }, p.path) : null,
    h("div", { className: "wbui-parent" },
      "假设 " + (hyp.total || 0) + (hyp.testing ? "（验证中 " + hyp.testing + "）" : "") +
      " ｜ 实验 " + (exp.total || 0) + (exp.running ? "（运行 " + exp.running + "）" : "") +
      " ｜ 工件 " + (p.counts.artifacts || 0) +
      (p.counts.pendingReviews ? " ｜ 待评审 " + p.counts.pendingReviews : "") +
      (activeJobs ? " ｜ 作业运行 " + activeJobs : "") +
      (p.lastActive ? " ｜ 活跃于 " + String(p.lastActive).slice(0, 10) : "")),
    (p.tags && p.tags.length) ? h("div", { className: "wbui-tags" }, "#" + p.tags.join(" #")) : null,
    editing ? h("div", { style: { marginTop: 6 } },
      h("div", { className: "wbui-field" }, h("span", { className: "wbui-label" }, "分类"), h("input", { className: "wbui-input", value: draft.category, onChange: (e) => setDraft({ ...draft, category: e.target.value }), placeholder: "genomics / pathogen / review…" })),
      h("div", { className: "wbui-field" }, h("span", { className: "wbui-label" }, "标签（逗号分隔）"), h("input", { className: "wbui-input", value: draft.tags, onChange: (e) => setDraft({ ...draft, tags: e.target.value }) })),
      h("div", { className: "wbui-row", style: { marginTop: 6 } },
        h("div", { className: "wbui-field", style: { flex: 1 } }, h("span", { className: "wbui-label" }, "优先级"), h("select", { className: "wbui-select", value: draft.priority, onChange: (e) => setDraft({ ...draft, priority: e.target.value }) }, ["high", "medium", "low"].map((x) => h("option", { value: x, key: x }, x === "high" ? "高" : x === "medium" ? "中" : "低")))),
        h("div", { className: "wbui-field", style: { flex: 1 } }, h("span", { className: "wbui-label" }, "状态"), h("select", { className: "wbui-select", value: draft.status, onChange: (e) => setDraft({ ...draft, status: e.target.value }) }, ["active", "paused", "finished", "archived"].map((x) => h("option", { value: x, key: x }, statusLabel(x))))),
      ),
      h("div", { className: "wbui-field" }, h("span", { className: "wbui-label" }, "备注"), h("textarea", { className: "wbui-input", style: { minHeight: 48, resize: "vertical" }, value: draft.notes, onChange: (e) => setDraft({ ...draft, notes: e.target.value }) })),
      h("div", { className: "wbui-row", style: { marginTop: 8 } },
        h("button", { className: "wbui-btn", disabled: !!busy, onClick: onEdit }, "取消"),
        h("button", { className: "wbui-btn wbui-btn-primary", disabled: !!busy, onClick: save }, busy ? "保存中…" : "保存分类"),
      ),
    ) : null,
  )
}

function RegisterForm({ root, onDone, onCancel }) {
  const [f, setF] = React.useState({ path: "", category: "", priority: "medium", status: "active", notes: "", tags: "" })
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const sub = async () => {
    setBusy(true); setErr("")
    const tags = f.tags.split(",").map((x) => x.trim()).filter(Boolean)
    try { await onDone(f.path, { category: f.category, priority: f.priority, status: f.status, notes: f.notes, tags }) }
    catch (e) { setErr(String(e.message)); setBusy(false) }
  }
  return h("div", { className: "wbui-card" },
    h("div", { className: "wbui-row" }, h("span", { className: "wbui-projtitle" }, "登记项目")),
    err ? h("div", { className: "wbui-err", style: { marginTop: 8 } }, err) : null,
    h("div", { className: "wbui-field" }, h("span", { className: "wbui-label" }, "项目目录（相对工作台根）"), h("input", { className: "wbui-input", value: f.path, onChange: set("path"), placeholder: "projA" })),
    h("div", { className: "wbui-field" }, h("span", { className: "wbui-label" }, "分类"), h("input", { className: "wbui-input", value: f.category, onChange: set("category") })),
    h("div", { className: "wbui-row", style: { marginTop: 6 } },
      h("div", { className: "wbui-field", style: { flex: 1 } }, h("span", { className: "wbui-label" }, "优先级"), h("select", { className: "wbui-select", value: f.priority, onChange: set("priority") }, ["medium", "high", "low"].map((x) => h("option", { value: x, key: x }, x === "high" ? "高" : x === "medium" ? "中" : "低")))),
      h("div", { className: "wbui-field", style: { flex: 1 } }, h("span", { className: "wbui-label" }, "状态"), h("select", { className: "wbui-select", value: f.status, onChange: set("status") }, ["active", "paused", "finished", "archived"].map((x) => h("option", { value: x, key: x }, statusLabel(x))))),
    ),
    h("div", { className: "wbui-field" }, h("span", { className: "wbui-label" }, "标签（逗号分隔）"), h("input", { className: "wbui-input", value: f.tags, onChange: set("tags") })),
    h("div", { className: "wbui-row", style: { marginTop: 8 } },
      h("button", { className: "wbui-btn", disabled: busy, onClick: onCancel }, "取消"),
      h("button", { className: "wbui-btn wbui-btn-primary", disabled: busy || !f.path, onClick: sub }, busy ? "登记中…" : "登记"),
    ),
  )
}

function applyWorkbench(ctx) {
  const slots = ctx.get("slots")
  if (slots === undefined) return
  const tagId = "dsh-science/workbench-ui.css"
  if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"" + tagId + "\"]") === null) {
    const tag = document.createElement("style")
    tag.dataset.plugin = "dsh-science"
    tag.dataset.pluginCss = tagId
    tag.textContent = wbCSS
    document.head.appendChild(tag)
  }
  slots.inject("settings.section", () => slots.register(
    { name: "settings.section", id: "workbench", order: 4, label: "科研工作台" },
    () => h(WorkbenchPage, null),
  ))
}
// dsh-science 技术路线图画布 —— Client 源码（打包进 remote-hosts-ui 同一 client bundle）
//
// 说明：DSH 的 client-modules 按包名只解析一个 exports["./client"]/dsh.client 声明，因此本
// 画布与「远程主机」「科研工作台」两个设置页共用同一个 client bundle
// （scripts/build-client-bundle.mjs 把本文件与 src/index.js 按顺序拼接成同一个 factory
// 作用域，共享 React / h / 主题变量）。所有顶层名统一加 rd 前缀避免跨文件冲突。
//
// 数据通过 fetch 调用宿主侧 webServer 路由 /dsh-science/roadmap/<method>
// （engines/roadmap-ui.mjs），落同一份 <项目根>/.dsh/roadmap.json。
//
// 能力：
//   - SVG 画布：拖拽平移、滚轮缩放（以光标为锚点）、首次载入/布局后自动适应窗口、网格背景
//   - 自动布局样式可切换（紧凑蛇形 / 横向泳道 / 纵向阶段），随文档保存
//   - 节点 IO 契约：inputs / outputs / tool / command 写进节点，「数据流」页汇总产物传递与工具；
//     边标签在无自定义文字时直接显示传递的产物名
//   - 节点：拖动改位置、多选（Shift/⌘/Ctrl+点击、Shift+拖动框选、全选）后整体拖动、
//     右侧面板可收起（画布占满宽度，便于整图一屏查看）、
//     自定义颜色与形状、右下角手柄缩放尺寸
//   - 关系：串联/并联/反馈/循环四类边，点击连线模式建边，点边可改类型/标签/删除
//   - 版本：节点属性面板 + 版本历史（含变更字段）与一键回滚（append-only）
//   - AI：宿主侧模型生成／复制提示词到会话／粘贴 JSON 规格导入
//   - 导出：一键复制 Mermaid（可直接粘进 README/论文）

const rdCSS = `
.rd{font-size:13px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:10px;padding:4px 2px 16px}
.rd-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rd-title{font-size:16px;font-weight:500;line-height:24px}
.rd-hint{font-size:12px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace}
.rd-err{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;white-space:pre-wrap}
.rd-ok{color:var(--dsw-alias-state-success-primary);font-size:12px}
.rd-busy{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.rd-btn{box-sizing:border-box;height:28px;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;background:0 0;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:0 12px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap}
.rd-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rd-btn:disabled{opacity:.5;cursor:default}
.rd-btn-on{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.rd-btn-danger{color:var(--dsw-alias-state-error-primary)}
.rd-input,.rd-select,.rd-textarea{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 8px;font-size:12px;background:0 0;color:var(--dsw-alias-label-primary);font-family:inherit}
.rd-textarea{min-height:56px;resize:vertical;font-family:ui-monospace,Menlo,monospace;line-height:1.5}
.rd-body{display:flex;gap:10px;align-items:stretch;min-height:clamp(520px,68vh,920px);flex-wrap:wrap}
.rd-canvas{position:relative;flex:1 1 480px;min-width:320px;height:clamp(520px,68vh,920px);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-module-platform)}
.rd-canvas svg{display:block;width:100%;height:100%;cursor:grab;touch-action:none;user-select:none}
.rd-marquee{position:absolute;pointer-events:none;border:1.5px dashed var(--dsw-alias-brand-primary);background:rgba(79,142,247,.12);border-radius:4px}
.rd-canvas svg.rd-panning{cursor:grabbing}
.rd-node{cursor:move}
.rd-node.rd-sel .rd-shape{stroke:var(--dsw-alias-brand-primary);stroke-width:3}
.rd-shape{stroke-width:1.5}
.rd-node-label{font-size:12px;pointer-events:none;user-select:none}
.rd-node-sub{font-size:10px;pointer-events:none;user-select:none;opacity:.85}
.rd-edge-hit{cursor:pointer}
.rd-edge.rd-sel{stroke-width:4}
.rd-edge-label{font-size:10px;pointer-events:none;user-select:none}
.rd-hud{position:absolute;left:8px;bottom:8px;display:flex;gap:6px;align-items:center;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-module-platform));border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:3px 6px}
.rd-hud button{border:0;background:0 0;color:var(--dsw-alias-label-primary);cursor:pointer;font-size:13px;width:20px;height:20px;line-height:1}
.rd-hud-k{font-size:11px;color:var(--dsw-alias-label-tertiary);min-width:34px;text-align:center}
.rd-tip{position:absolute;left:8px;top:8px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-module-platform));border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:4px 10px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.rd-side{width:320px;flex:1 1 320px;max-width:380px;display:flex;flex-direction:column;gap:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:10px 12px;overflow:auto;max-height:clamp(520px,68vh,920px)}
.rd-tabs{display:flex;gap:6px}
.rd-tab{font-size:12px;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);cursor:pointer;background:0 0;color:var(--dsw-alias-label-secondary)}
.rd-tab.rd-tab-on{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.rd-field{display:flex;flex-direction:column;gap:3px;margin-top:6px}
.rd-label{font-size:11px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.rd-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.rd-swatches{display:flex;gap:4px;flex-wrap:wrap;align-items:center}
.rd-swatch{width:18px;height:18px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);cursor:pointer;padding:0}
.rd-swatch.rd-swatch-on{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.rd-ver{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:3px}
.rd-meta{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rd-empty{font-size:12px;color:var(--dsw-alias-label-tertiary);padding:8px 0}
.rd-pre{font-size:11px;background:var(--dsw-alias-bg-module-platform);border-radius:8px;padding:8px;font-family:ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto}
.rd-count{font-size:11px;padding:0 8px;border-radius:99px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.rd-overall{display:flex;align-items:center;gap:8px;min-width:190px}
.rd-bar{position:relative;flex:1;height:8px;min-width:70px;border-radius:99px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.rd-bar-fill{position:absolute;left:0;top:0;bottom:0;border-radius:99px;background:var(--dsw-alias-brand-primary);transition:width .25s ease}
.rd-bar-fill.rd-bar-done{background:var(--dsw-alias-state-success-primary)}
.rd-progress-big{font-size:24px;font-weight:600;line-height:30px}
.rd-prog-row{display:flex;flex-direction:column;gap:3px;margin-top:7px}
.rd-prog-head{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.rd-prog-node{display:flex;align-items:center;gap:8px;padding:2px 0;cursor:pointer;border-radius:6px}
.rd-prog-node:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rd-prog-node .rd-bar{min-width:56px;height:6px}
.rd-prog-name{font-size:11px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rd-prog-pct{font-size:11px;color:var(--dsw-alias-label-secondary);min-width:34px;text-align:right}
.rd-q-item{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px;margin-top:6px;display:flex;flex-direction:column;gap:3px;cursor:pointer}
.rd-q-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rd-q-err{border-left:3px solid var(--dsw-alias-state-error-primary,#ef4444)}
.rd-q-warn{border-left:3px solid var(--dsw-alias-state-warn-primary,#f59e0b)}
.rd-q-code{font-size:10px;font-family:ui-monospace,Menlo,monospace;color:var(--dsw-alias-label-tertiary)}
.rd-q-big{font-size:20px;font-weight:600;line-height:26px}
`

const rdApi = (method, body) =>
  fetch("/dsh-science/roadmap/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }).then((r) => r.json())

const rdKindLabel = { step: "步骤", issue: "issue", milestone: "里程碑" }
const rdStatusLabel = { planned: "计划", running: "进行中", blocked: "受阻", done: "完成", dropped: "放弃" }
const rdStatusColor = { planned: "#94a3b8", running: "#3b82f6", blocked: "#ef4444", done: "#22c55e", dropped: "#a1a1aa" }
const rdEdgeLabel = { serial: "串联", parallel: "并联", feedback: "反馈", loop: "循环" }
const rdEdgeColor = { serial: "#64748b", parallel: "#0ea5e9", feedback: "#ef4444", loop: "#a855f7" }
const rdQualityLabel = { draft: "草稿", standard: "标准", showcase: "严格" }
const rdShapes = ["box", "round", "pill", "diamond", "hexagon", "circle", "note"]
const rdShapeLabel = { box: "矩形", round: "圆角", pill: "胶囊", diamond: "菱形", hexagon: "六边形", circle: "圆形", note: "注释" }
const rdPalette = ["#4f8ef7", "#22c55e", "#f59e0b", "#ef4444", "#a855f7", "#06b6d4", "#64748b", "#ec4899"]
const rdDefaultSize = { w: 200, h: 68 }
const rdRootKey = "dsh-science.roadmap.root"
const rdStyleKey = "dsh-science.roadmap.layoutStyle"

const rdCut = (s, n) => {
  const t = String(s || "")
  return t.length > n ? t.slice(0, n - 1) + "…" : t
}
const rdSizeOf = (n) => (n && n.size ? n.size : rdDefaultSize)
const rdRectOf = (n, pos) => {
  const s = rdSizeOf(n)
  return { x: pos.x, y: pos.y, w: s.w, h: s.h, cx: pos.x + s.w / 2, cy: pos.y + s.h / 2 }
}
const rdFillOf = (n) => n.color || rdStatusColor[n.status] || "#94a3b8"

// 完成进度：显式 percent > done/total > 状态推导（done=100 / dropped=0 / 其余未知=null）。
// 优先用宿主算好的 n.percent；旧宿主没有该字段时在这里兜底推导，保证画布行为一致。
function rdPercentOf(n) {
  if (!n) return null
  if (typeof n.percent === "number" && Number.isFinite(n.percent)) return Math.max(0, Math.min(100, Math.round(n.percent)))
  const p = n.progress
  if (p && typeof p === "object") {
    if (Number.isFinite(Number(p.percent))) return Math.max(0, Math.min(100, Math.round(Number(p.percent))))
    if (Number.isFinite(Number(p.done)) && Number.isFinite(Number(p.total)) && Number(p.total) > 0) {
      return Math.max(0, Math.min(100, Math.round((Number(p.done) / Number(p.total)) * 100)))
    }
  }
  if (n.status === "done") return 100
  if (n.status === "dropped") return 0
  return null
}

function rdProgressTextOf(n) {
  const p = n && n.progress
  const pct = rdPercentOf(n)
  if (p && Number.isFinite(Number(p.done)) && Number.isFinite(Number(p.total))) {
    return `${p.done}/${p.total}${p.unit ? " " + p.unit : ""}${pct !== null ? "（" + pct + "%）" : ""}`
  }
  return pct !== null ? pct + "%" : ""
}

// 汇总进度（总进度 / 分泳道 / 分类型 / 样本合计）——客户端自算，旧宿主也能显示
function rdProgressOf(rm) {
  const nodes = (rm && rm.nodes) || []
  const known = []
  const samples = { done: 0, total: 0 }
  const bag = () => ({ nodes: 0, known: 0, sum: 0, percent: null, done: 0, total: 0 })
  const byTrack = {}
  const byKind = {}
  const bump = (m, key, n, pct) => {
    const k = key || "（未分类）"
    const slot = m[k] || (m[k] = bag())
    slot.nodes += 1
    if (pct !== null) { slot.known += 1; slot.sum += pct }
    const p = n.progress
    if (p && Number.isFinite(Number(p.done))) slot.done += Number(p.done)
    if (p && Number.isFinite(Number(p.total))) slot.total += Number(p.total)
  }
  for (const n of nodes) {
    const pct = rdPercentOf(n)
    if (pct !== null) known.push(pct)
    const p = n.progress
    if (p && Number.isFinite(Number(p.done))) samples.done += Number(p.done)
    if (p && Number.isFinite(Number(p.total))) samples.total += Number(p.total)
    bump(byTrack, n.track, n, pct)
    bump(byKind, n.kind, n, pct)
  }
  for (const m of [byTrack, byKind]) for (const k of Object.keys(m)) m[k].percent = m[k].known ? Math.round(m[k].sum / m[k].known) : null
  const doneNodes = nodes.filter((n) => n.status === "done").length
  return {
    overall: known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null,
    known: known.length,
    unknown: nodes.length - known.length,
    nodes: nodes.length,
    doneNodes,
    samples: { done: samples.done, total: samples.total, percent: samples.total > 0 ? Math.round((samples.done / samples.total) * 100) : null },
    byTrack,
    byKind,
  }
}

// 从矩形 a 的中心指向 b 的中心，取与 a 边框的交点作为连线锚点
function rdAnchor(a, b) {
  const dx = b.cx - a.cx
  const dy = b.cy - a.cy
  if (!dx && !dy) return { x: a.cx, y: a.cy }
  const sx = dx ? a.w / 2 / Math.abs(dx) : Infinity
  const sy = dy ? a.h / 2 / Math.abs(dy) : Infinity
  const s = Math.min(sx, sy)
  return { x: a.cx + dx * s, y: a.cy + dy * s }
}

// 形状：返回 SVG 元素（矩形/圆角/胶囊/菱形/六边形/圆形/注释）
// 注意：这里必须把高度解构成 hh —— `h` 在本 bundle 里是 React.createElement 的别名，
// 若写 `const { x, y, w, h }` 会把创建函数遮住，整块画布都会崩（渲染测试已覆盖）。
function rdShapeEl(shape, r, attrs) {
  const { x, y, w, h: hh } = r
  const common = { ...attrs }
  switch (shape) {
    case "round": return h("rect", { ...common, x, y, width: w, height: hh, rx: 18, ry: 18 })
    case "pill": return h("rect", { ...common, x, y, width: w, height: hh, rx: hh / 2, ry: hh / 2 })
    case "diamond": return h("polygon", { ...common, points: `${x + w / 2},${y} ${x + w},${y + hh / 2} ${x + w / 2},${y + hh} ${x},${y + hh / 2}` })
    case "hexagon": {
      const c = Math.min(24, w / 4)
      return h("polygon", { ...common, points: `${x + c},${y} ${x + w - c},${y} ${x + w},${y + hh / 2} ${x + w - c},${y + hh} ${x + c},${y + hh} ${x},${y + hh / 2}` })
    }
    case "circle": return h("ellipse", { ...common, cx: x + w / 2, cy: y + hh / 2, rx: w / 2, ry: hh / 2 })
    case "note": {
      const f = Math.min(20, w / 4)
      return h("polygon", { ...common, points: `${x},${y} ${x + w - f},${y} ${x + w},${y + f} ${x + w},${y + hh} ${x},${y + hh}` })
    }
    default: return h("rect", { ...common, x, y, width: w, height: hh, rx: 6, ry: 6 })
  }
}

// 技术路线图跟随项目：项目根 = 当前会话所属 Workspace 的目录。`conversation.view` 的
// 标准 props 自带全局 useWorkspaces（WorkspaceSnapshot.items），会话 → Workspace 的归属
// 由 WorkspaceView.sessionIds 提供；同一项目下的所有会话共享
// `<项目根>/.dsh/roadmap.json`，切换会话不换数据。

// ── 自动布局样式（客户端侧）────────────────────────────────────────────────
// 面板在「旧宿主进程」上也能切换布局：位置完全由这里算出，再用 mode=manual 一次性落盘，
// 不依赖宿主是否已重启加载新引擎。几何参数与 engines/roadmap.mjs 的 DEFAULT_LAYOUT 保持一致，
// test/roadmap.test.mjs 会逐样式对比两端坐标，防止实现漂移。
const rdLayoutConf = { colGap: 250, rowGap: 96, marginX: 60, marginY: 60, trackGap: 118, bandGap: 84 }
const rdLayoutViewport = { w: 1400, h: 820 }
const rdLayoutStyleIds = ["compact", "horizontal", "vertical"]
const rdStyleOf = (rm) => (rm && rdLayoutStyleIds.indexOf(rm.layoutStyle) >= 0 ? rm.layoutStyle : "compact")

function rdLayoutPositions(rm, style) {
  const nodes = (rm && rm.nodes) || []
  if (!nodes.length) return {}
  const st = rdLayoutStyleIds.indexOf(style) >= 0 ? style : "compact"
  const conf = rdLayoutConf
  const tracks = (rm && Array.isArray(rm.tracks)) ? rm.tracks : []
  const depthOf = (n) => (Number.isFinite(n.depth) ? n.depth : 0)
  const sizeOf = (n) => (n && n.size ? n.size : { w: 200, h: 68 })
  const byTrack = {}
  for (const n of nodes) byTrack[n.track || "主线"] = true
  const trackIdx = {}
  for (const t of tracks) trackIdx[t] = Object.keys(trackIdx).length
  // 未出现在 tracks 里的泳道追加到末尾，保证确定性
  for (const t of Object.keys(byTrack)) if (trackIdx[t] === undefined) trackIdx[t] = Object.keys(trackIdx).length

  if (st === "horizontal") {
    const used = {}
    const out = {}
    for (const n of nodes) {
      const d = depthOf(n)
      const t = n.track || "主线"
      const key = t + "|" + d
      const stack = used[key] || 0
      used[key] = stack + 1
      out[n.id] = { x: conf.marginX + d * conf.colGap, y: conf.marginY + (trackIdx[t] || 0) * conf.trackGap + stack * conf.rowGap }
    }
    return out
  }
  if (st === "vertical") {
    const pitchY = 68 + 44
    const used = {}
    const out = {}
    for (const n of nodes) {
      const d = depthOf(n)
      const t = n.track || "主线"
      const key = t + "|" + d
      const stack = used[key] || 0
      used[key] = stack + 1
      out[n.id] = { x: conf.marginX + (trackIdx[t] || 0) * conf.colGap, y: conf.marginY + d * pitchY + stack * (68 + 24) }
    }
    return out
  }

  // compact：深度分列 + 蛇形换行 + 带内泳道区间装箱
  const depthMax = nodes.reduce((m, n) => Math.max(m, depthOf(n)), 0)
  const layoutForWrap = (perRow) => {
    const rows = Math.ceil((depthMax + 1) / perRow)
    const pos = {}
    const used = {}
    let y = conf.marginY
    for (let row = 0; row < rows; row++) {
      const rowNodes = nodes.filter((n) => Math.floor(depthOf(n) / perRow) === row)
      if (!rowNodes.length) continue
      const span = new Map()
      for (const n of rowNodes) {
        const t = n.track || "主线"
        const d = depthOf(n)
        const sp = span.get(t) || { min: d, max: d }
        sp.min = Math.min(sp.min, d)
        sp.max = Math.max(sp.max, d)
        span.set(t, sp)
      }
      const laneOf = new Map()
      const lanes = []
      for (const t of Object.keys(byTrack)) {
        const sp = span.get(t)
        if (!sp) continue
        let lane = lanes.findIndex((ranges) => ranges.every(([a, b]) => sp.max < a || sp.min > b))
        if (lane === -1) { lanes.push([]); lane = lanes.length - 1 }
        lanes[lane].push([sp.min, sp.max])
        laneOf.set(t, lane)
      }
      const laneCount = Math.max(1, lanes.length)
      for (const n of rowNodes) {
        const d = depthOf(n)
        const col = d % perRow
        const xCol = row % 2 === 1 ? perRow - 1 - col : col
        const lane = laneOf.get(n.track || "主线") || 0
        const key = row + "|" + col + "|" + lane
        const stack = used[key] || 0
        used[key] = stack + 1
        pos[n.id] = { x: conf.marginX + xCol * conf.colGap, y: y + lane * conf.trackGap + stack * conf.rowGap }
      }
      y += laneCount * conf.trackGap + conf.bandGap
    }
    return pos
  }
  const bounds = (pos) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of nodes) {
      const p = pos[n.id]
      if (!p) continue
      const sz = sizeOf(n)
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x + sz.w); maxY = Math.max(maxY, p.y + sz.h)
    }
    if (!Number.isFinite(minX)) return { w: 0, h: 0 }
    return { w: maxX - minX, h: maxY - minY }
  }
  const D = depthMax + 1
  const candidates = []
  if (D > 5) for (let p = 3; p <= Math.min(D, 10); p++) candidates.push(p)
  if (candidates.indexOf(D) < 0) candidates.push(D)
  let best = null
  for (const perRow of candidates) {
    const pos = layoutForWrap(perRow)
    const b = bounds(pos)
    const scale = Math.min(rdLayoutViewport.w / Math.max(1, b.w), rdLayoutViewport.h / Math.max(1, b.h))
    const penalty = Math.abs(b.w / Math.max(1, b.h) - rdLayoutViewport.w / rdLayoutViewport.h) * 0.015
    const score = scale - penalty
    if (best === null || score > best.score + 1e-9) best = { pos, score }
  }
  return best.pos
}

function rdProjectOf(items, sessionId) {
  if (!Array.isArray(items) || !sessionId) return null
  for (const item of items) {
    if (item && Array.isArray(item.sessionIds) && item.sessionIds.indexOf(sessionId) >= 0) return item
  }
  return null
}

function RdPage(props) {
  // 只在宿主真的提供该 hook 时调用（无会话上下文的渲染没有它，回落到手动根目录）。
  const useWorkspaces = props && typeof props.useWorkspaces === "function" ? props.useWorkspaces : null
  const wsItems = useWorkspaces ? useWorkspaces((snapshot) => snapshot.items) : null
  const project = rdProjectOf(wsItems, props && props.sessionId)
  const wsRoot = project && project.path ? project.path : ""
  const [cfg, setCfg] = React.useState(null)
  const [root, setRoot] = React.useState("")
  const [rm, setRm] = React.useState(null)
  const [err, setErr] = React.useState("")
  const [okMsg, setOkMsg] = React.useState("")
  const [busy, setBusy] = React.useState("")
  const [tab, setTab] = React.useState("prog")
  const [sel, setSel] = React.useState([])
  const [selEdge, setSelEdge] = React.useState("")
  const [linkFrom, setLinkFrom] = React.useState("")
  const [linkType, setLinkType] = React.useState("serial")
  const [view, setView] = React.useState({ x: 40, y: 40, k: 1 })
  const [positions, setPositions] = React.useState({})
  const [draft, setDraft] = React.useState(null)
  const [versions, setVersions] = React.useState(null)
  const [aiGoal, setAiGoal] = React.useState("")
  const [aiSpec, setAiSpec] = React.useState("")
  const [aiPrompt, setAiPrompt] = React.useState("")
  const [aiMode, setAiMode] = React.useState("merge")
  const [panning, setPanning] = React.useState(false)
  const [sizes, setSizes] = React.useState({})
  const [fitTick, setFitTick] = React.useState(0)
  // 框选矩形（屏幕坐标，相对画布左上角）与「框选模式」开关
  const [marquee, setMarquee] = React.useState(null)
  const [boxMode, setBoxMode] = React.useState(false)
  // 右侧属性面板是否展开（收起后画布占满整个宽度，整图更容易一屏看全）
  const [sideOpen, setSideOpen] = React.useState(true)
  // 自动布局样式：compact 紧凑蛇形 / horizontal 横向泳道 / vertical 纵向阶段
  const [layoutStyle, setLayoutStyle] = React.useState("compact")
  // 质量闸门：手动重算的档位与结果（rev 对齐；不手动算时用 show 内嵌的 standard 结果）
  const [qLevel, setQLevel] = React.useState("standard")
  const [qResult, setQResult] = React.useState(null)

  const canvasRef = React.useRef(null)
  const dragRef = React.useRef(null)
  const viewRef = React.useRef(view)
  const posRef = React.useRef(positions)
  const rootRef = React.useRef(root)
  const sizeRef = React.useRef(sizes)
  const skipViewport = React.useRef(true)
  const needFit = React.useRef(false)
  const rmRef = React.useRef(null)
  viewRef.current = view
  posRef.current = positions
  rootRef.current = root
  sizeRef.current = sizes
  rmRef.current = rm

  // 尺寸预览（拖拽时本地态）：同步写 ref，供 pointerup 立即读到最新尺寸
  const patchNodeLocalSize = (id, w, hh) => {
    const next = { ...sizeRef.current, [id]: { w, h: hh } }
    sizeRef.current = next
    setSizes(next)
    setRm((m) => m && { ...m, nodes: m.nodes.map((n) => (n.id === id ? { ...n, size: { w, h: hh } } : n)) })
  }

  const nodeById = React.useMemo(() => {
    const m = {}
    for (const n of (rm && rm.nodes) || []) m[n.id] = n
    return m
  }, [rm])

  const posOf = React.useCallback((id) => {
    const p = positions[id]
    if (p) return p
    const n = nodeById[id]
    return (n && n.pos) || { x: 0, y: 0 }
  }, [positions, nodeById])

  // ── 载入 ──
  const load = React.useCallback(async (target) => {
    if (!target) { setRm(null); return }
    setBusy("加载中…"); setErr(""); setOkMsg("")
    try {
      const r = await rdApi("show", { root: target })
      if (r && r.ok === false) throw new Error(r.error)
      if (!r.initialized) { setRm(null); return }
      setRm(r.roadmap)
      if (r.roadmap.layoutStyle) setLayoutStyle(r.roadmap.layoutStyle)
      else {
        try {
          const saved = window.localStorage.getItem(rdStyleKey)
          if (rdLayoutStyleIds.indexOf(saved) >= 0) setLayoutStyle(saved)
        } catch { /* 忽略 */ }
      }
      const p = {}
      for (const n of r.roadmap.nodes) p[n.id] = { x: n.pos.x, y: n.pos.y }
      setPositions(p)
      needFit.current = true
      if (r.roadmap.viewport && skipViewport.current) {
        setView({ x: r.roadmap.viewport.x || 0, y: r.roadmap.viewport.y || 0, k: r.roadmap.viewport.k || 1 })
      }
      skipViewport.current = false
      try { window.localStorage.setItem(rdRootKey, target) } catch { /* 忽略 */ }
    } catch (e) { setErr(String(e.message)) } finally { setBusy("") }
  }, [])

  // 载入优先级：当前会话所属项目（跟随项目）→ 上次手动根目录 → 插件配置 roadmapRoot。
  React.useEffect(() => {
    let cancelled = false
    rdApi("config").then((c) => {
      if (cancelled || !c || c.ok === false) return
      setCfg(c)
      if (wsRoot) return // 跟随项目时不读 localStorage 之类的旧根目录
      let saved = ""
      try { saved = window.localStorage.getItem(rdRootKey) || "" } catch { /* 忽略 */ }
      const target = saved || c.defaultRoot || c.cwd || ""
      setRoot(target)
      if (target) load(target)
    }).catch((e) => setErr(String(e.message)))
    if (wsRoot) {
      setRoot(wsRoot)
      load(wsRoot)
    }
    return () => { cancelled = true }
  }, [wsRoot, load])

  // ── 滚轮缩放（原生非 passive 监听，才能 preventDefault）──
  React.useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      setView((v) => {
        const k = Math.min(3, Math.max(0.2, v.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))
        const wx = (mx - v.x) / v.k
        const wy = (my - v.y) / v.k
        return { k, x: mx - wx * k, y: my - wy * k }
      })
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [rm !== null])

  // ── 全局指针移动/抬起：拖节点、拖画布 ──
  React.useEffect(() => {
    const move = (e) => {
      const d = dragRef.current
      if (!d) return
      if (d.type === "pan") {
        setView((v) => ({ ...v, x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) }))
        return
      }
      if (d.type === "marquee") {
        d.ex = e.clientX
        d.ey = e.clientY
        const r = d.rect
        setMarquee({
          x0: d.sx - r.left, y0: d.sy - r.top,
          x1: e.clientX - r.left, y1: e.clientY - r.top,
        })
        return
      }
      const k = viewRef.current.k || 1
      const dx = (e.clientX - d.sx) / k
      const dy = (e.clientY - d.sy) / k
      const next = { ...posRef.current }
      for (const o of d.orig) next[o.id] = { x: Math.round(o.pos.x + dx), y: Math.round(o.pos.y + dy) }
      setPositions(next)
    }
    const up = () => {
      const d = dragRef.current
      if (!d) return
      dragRef.current = null
      setPanning(false)
      if (d.type === "marquee") {
        // 框选：把屏幕矩形换算到图坐标，命中的节点整体选中（可接着整体拖动）。
        setMarquee(null)
        const doc = rmRef.current
        if (!doc || !doc.nodes) return
        const ex = d.ex === undefined ? d.sx : d.ex
        const ey = d.ey === undefined ? d.sy : d.ey
        if (Math.abs(ex - d.sx) < 4 && Math.abs(ey - d.sy) < 4) { setSel([]); setSelEdge(""); return }
        const k = viewRef.current.k || 1
        const vx = viewRef.current.x
        const vy = viewRef.current.y
        const r = d.rect
        const ax = (Math.min(d.sx, ex) - r.left - vx) / k
        const ay = (Math.min(d.sy, ey) - r.top - vy) / k
        const bx = (Math.max(d.sx, ex) - r.left - vx) / k
        const by = (Math.max(d.sy, ey) - r.top - vy) / k
        const hit = []
        for (const n of doc.nodes) {
          const p = posRef.current[n.id] || n.pos || { x: 0, y: 0 }
          const sz = rdSizeOf(n)
          if (p.x + sz.w < ax || p.x > bx || p.y + sz.h < ay || p.y > by) continue
          hit.push(n.id)
        }
        setSel(hit)
        setSelEdge("")
        return
      }
      if (d.type !== "node") return
      const moved = {}
      for (const o of d.orig) if (posRef.current[o.id]) moved[o.id] = posRef.current[o.id]
      if (!Object.keys(moved).length) return
      rdApi("layout", { root: rootRef.current, mode: "manual", positions: moved })
        .then((r) => { if (r && r.ok === false) setErr(r.error) })
        .catch((e) => setErr(String(e.message)))
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up) }
  }, [])

  // ── 视口持久化（防抖）──
  React.useEffect(() => {
    if (!root || !rm || skipViewport.current) return
    const t = setTimeout(() => {
      rdApi("viewport", { root, viewport: view }).catch(() => {})
    }, 700)
    return () => clearTimeout(t)
  }, [view, root, rm])

  // ── 选中节点 → 属性草稿 ──
  const selNode = sel.length === 1 ? nodeById[sel[0]] : null
  React.useEffect(() => {
    if (!selNode) { setDraft(null); setVersions(null); return }
    setDraft({
      title: selNode.title || "",
      kind: selNode.kind || "step",
      status: selNode.status || "planned",
      track: selNode.track || "",
      summary: selNode.summary || "",
      strategy: selNode.strategy || "",
      params: JSON.stringify(selNode.params || {}, null, 2),
      tests: (selNode.tests || []).join("\n"),
      tags: (selNode.tags || []).join(", "),
      refs: JSON.stringify(selNode.refs || {}, null, 2),
      owner: selNode.owner || "",
      inputs: (selNode.inputs || []).join("\n"),
      outputs: (selNode.outputs || []).join("\n"),
      tool: selNode.tool || "",
      command: selNode.command || "",
      // 进度输入（保存走「样本数」按钮；百分比按钮即时生效）
      progDone: selNode.progress && Number.isFinite(Number(selNode.progress.done)) ? String(selNode.progress.done) : "",
      progTotal: selNode.progress && Number.isFinite(Number(selNode.progress.total)) ? String(selNode.progress.total) : "",
      progUnit: (selNode.progress && selNode.progress.unit) || "样本",
      note: "",
    })
    setVersions(null)
    setTab("props")
  }, [sel.length === 1 ? sel[0] : "", selNode ? selNode.version : 0])

  const wrap = async (label, fn) => {
    setBusy(label); setErr(""); setOkMsg("")
    try {
      const r = await fn()
      if (r && r.ok === false) throw new Error(r.error)
      return r
    } catch (e) { setErr(String(e.message)); return null } finally { setBusy("") }
  }

  const refresh = async () => {
    if (!root) return
    const r = await wrap("刷新中…", () => rdApi("show", { root }))
    if (r) {
      if (!r.initialized) { setRm(null); return }
      setRm(r.roadmap)
      const p = {}
      for (const n of r.roadmap.nodes) p[n.id] = { x: n.pos.x, y: n.pos.y }
      setPositions(p)
    }
  }

  const patchNode = async (id, patch, note) => {
    const r = await wrap("保存中…", () => rdApi("node-update", { root, node: id, patch, note: note || "" }))
    if (r) { await refresh(); setOkMsg(`已保存（v${r.node.version}）`) }
    return r
  }

  const quickPatch = (id, patch) => patchNode(id, patch)

  const addNode = async () => {
    const el = canvasRef.current
    const rect = el ? el.getBoundingClientRect() : { width: 800, height: 560 }
    const pos = { x: Math.round((rect.width / 2 - view.x) / view.k - 100), y: Math.round((rect.height / 2 - view.y) / view.k - 34) }
    const r = await wrap("新增中…", () => rdApi("node-add", { root, title: "新步骤", kind: "step", status: "planned", pos }))
    if (r) { await refresh(); setSel([r.node.id]); setOkMsg(`已新增 ${r.node.id}`) }
  }

  const removeNode = async (id) => {
    if (!window.confirm(`删除节点 ${id}（含其全部关系）？节点版本历史会随节点移除。`)) return
    const r = await wrap("删除中…", () => rdApi("node-remove", { root, node: id }))
    if (r) { setSel([]); await refresh(); setOkMsg("已删除") }
  }

  const createLink = async (from, to) => {
    const r = await wrap("连线中…", () => rdApi("link", { root, action: "add", from, to, type: linkType }))
    if (r) { await refresh(); setOkMsg(`${from} —[${rdEdgeLabel[linkType]}]→ ${to}`) }
    return r
  }

  const updateLink = async (id, patch) => {
    const r = await wrap("保存关系…", () => rdApi("link", { root, action: "update", id, ...patch }))
    if (r) await refresh()
  }

  const removeLink = async (id) => {
    const r = await wrap("删除关系…", () => rdApi("link", { root, action: "remove", id }))
    if (r) { setSelEdge(""); await refresh() }
  }

  const RD_STYLE_FALLBACK = [
    { id: "compact", label: "紧凑蛇形" },
    { id: "horizontal", label: "横向泳道" },
    { id: "vertical", label: "纵向阶段" },
  ]
  const styleList = () => (cfg && Array.isArray(cfg.layoutStyles) && cfg.layoutStyles.length ? cfg.layoutStyles : RD_STYLE_FALLBACK)
  const styleLabel = (id) => {
    const hit = styleList().find((x) => x.id === id)
    return hit ? hit.label : id
  }

  // 客户端算坐标 → mode=manual 一次性落盘：即使宿主进程还是旧引擎（未重启），切换样式也能生效。
  const autoLayout = async (styleArg) => {
    const style = rdLayoutStyleIds.indexOf(styleArg) >= 0 ? styleArg : layoutStyle
    if (!rm || !rm.nodes.length) return
    const pos = rdLayoutPositions(rm, style)
    if (!Object.keys(pos).length) return
    setLayoutStyle(style)
    try { window.localStorage.setItem(rdStyleKey, style) } catch { /* 忽略 */ }
    const next = { ...positions }
    for (const id of Object.keys(pos)) next[id] = pos[id]
    setPositions(next) // 先本地重绘，再落盘
    const r = await wrap("自动布局…", () => rdApi("layout", { root, mode: "manual", positions: pos, style, note: "面板布局：" + styleLabel(style) }))
    if (r) {
      await refresh()
      setFitTick((t) => t + 1)
      setOkMsg("已按「" + styleLabel(style) + "」重排并适应窗口")
    }
  }

  // 计算「整图适配当前画布」的视口（含 40px 内边距）；内容为空返回 null。
  const computeFit = () => {
    const el = canvasRef.current
    if (!el || !rm || !rm.nodes.length) return null
    const rect = el.getBoundingClientRect()
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of rm.nodes) {
      const p = posOf(n.id)
      const s = rdSizeOf(n)
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x + s.w); maxY = Math.max(maxY, p.y + s.h)
    }
    const bw = Math.max(1, maxX - minX)
    const bh = Math.max(1, maxY - minY)
    const k = Math.min(1.6, Math.max(0.2, Math.min((rect.width - 80) / bw, (rect.height - 80) / bh)))
    return { k, x: 40 - minX * k, y: 40 - minY * k }
  }
  const fitView = () => { const v = computeFit(); if (v) setView(v) }

  // 自动布局后等 rm/positions 重渲染完成再适应窗口（否则会按旧坐标算 bbox）
  React.useEffect(() => { if (fitTick > 0) fitView() }, [fitTick])

  // 首次载入该图时自动适应窗口（用户曾明显放大过则尊重其视口）。
  React.useEffect(() => {
    if (!rm || !needFit.current) return
    needFit.current = false
    const t = setTimeout(() => {
      const stored = rm.viewport
      const fit = computeFit()
      // 尊重用户上一次的视口：只有在「和适配比例接近」的区间内才保留，避免打开就是
      // 过度缩小（看不清）或放大到只剩局部（看不到全图）。
      if (stored && fit && Number(stored.k) > 0) {
        const k = Number(stored.k)
        if (k >= fit.k * 0.85 && k <= fit.k * 1.8) return
      }
      if (fit) setView(fit)
    }, 0)
    return () => clearTimeout(t)
  }, [rm, positions])

  const revert = async (version) => {
    if (!selNode) return
    const r = await wrap("回滚中…", () => rdApi("node-revert", { root, node: selNode.id, version, note: `面板回滚到 v${version}` }))
    if (r) { await refresh(); setOkMsg(`已回滚到 v${version}（新版本 v${r.node.version}）`); setVersions(null); setTab("props") }
  }

  const loadVersions = async () => {
    if (!selNode) return
    const r = await wrap("读取版本…", () => rdApi("node-history", { root, node: selNode.id }))
    if (r) { setVersions(r.versions || []); setTab("ver") }
  }

  const saveDraft = async () => {
    if (!selNode || !draft) return
    const patch = { note: draft.note || "" }
    if (draft.title !== selNode.title) patch.title = draft.title
    if (draft.kind !== selNode.kind) patch.kind = draft.kind
    if (draft.status !== selNode.status) patch.status = draft.status
    if ((draft.track || "") !== (selNode.track || "")) patch.track = draft.track
    if ((draft.summary || "") !== (selNode.summary || "")) patch.summary = draft.summary
    if ((draft.strategy || "") !== (selNode.strategy || "")) patch.strategy = draft.strategy
    if ((draft.owner || "") !== (selNode.owner || "")) patch.owner = draft.owner
    const parseJson = (s, label) => {
      if (!String(s || "").trim()) return {}
      try { return JSON.parse(s) } catch { throw new Error(`${label} 不是合法 JSON`) }
    }
    try {
      const params = parseJson(draft.params, "超参(params)")
      if (JSON.stringify(params) !== JSON.stringify(selNode.params || {})) patch.params = params
      const refs = parseJson(draft.refs, "关联(refs)")
      if (JSON.stringify(refs) !== JSON.stringify(selNode.refs || {})) patch.refs = refs
    } catch (e) { setErr(String(e.message)); return }
    const tests = String(draft.tests || "").split("\n").map((x) => x.trim()).filter(Boolean)
    if (JSON.stringify(tests) !== JSON.stringify(selNode.tests || [])) patch.tests = tests
    const toList = (v) => String(v || "").split("\n").map((x) => x.trim()).filter(Boolean)
    const inputs = toList(draft.inputs)
    if (JSON.stringify(inputs) !== JSON.stringify(selNode.inputs || [])) patch.inputs = inputs
    const outputs = toList(draft.outputs)
    if (JSON.stringify(outputs) !== JSON.stringify(selNode.outputs || [])) patch.outputs = outputs
    if ((draft.tool || "") !== (selNode.tool || "")) patch.tool = draft.tool || ""
    if ((draft.command || "") !== (selNode.command || "")) patch.command = draft.command || ""
    const tags = String(draft.tags || "").split(/[,，]/).map((x) => x.trim()).filter(Boolean)
    if (JSON.stringify(tags) !== JSON.stringify(selNode.tags || [])) patch.tags = tags
    if (Object.keys(patch).length <= 1) { setOkMsg("没有改动"); return }
    await patchNode(selNode.id, patch, draft.note)
  }

  const aiGenerate = async () => {
    if (!aiGoal.trim()) { setErr("请先填写研究目标"); return }
    const r = await wrap("AI 生成中…（生成 → 校验 → 修复）", () => rdApi("generate", { root, goal: aiGoal, mode: aiMode, quality: qLevel }))
    if (r) {
      if (r.roadmap) { setRm(r.roadmap); const p = {}; for (const n of r.roadmap.nodes) p[n.id] = { x: n.pos.x, y: n.pos.y }; setPositions(p) }
      const q = r.quality
      const base = `已生成：新建 ${r.result.created.length} / 更新 ${r.result.updated.length} 节点，新增 ${r.result.edgesAdded.length} 关系（模型 ${r.model.provider}/${r.model.model}，${r.attempts} 轮）`
      setQResult(null)
      if (q && !r.passed) {
        setErr(`${base}。质量闸门未通过：${q.summary.errors} error / ${q.summary.warnings} warning —— 打开「质量」页逐条修（点诊断可直接定位节点）`)
      } else {
        setOkMsg(`${base}。质量通过（${q ? q.quality : "standard"} 档：0 error${q ? " / " + q.summary.warnings + " warning" : ""}）`)
      }
    }
  }

  // 手动重算质量诊断（换档位时用；standard 结果已内嵌在 show 里，不必每次请求）
  const runValidate = async () => {
    const r = await wrap("校验中…", () => rdApi("validate", { root, quality: qLevel }))
    if (r) {
      setQResult(r)
      setOkMsg(`校验完成（${r.quality} 档）：${r.summary.errors} error / ${r.summary.warnings} warning` + (r.passed ? " · 通过" : " · 未通过"))
    }
  }

  const aiMakePrompt = async () => {
    if (!aiGoal.trim()) { setErr("请先填写研究目标"); return }
    const r = await wrap("生成提示词…", () => rdApi("prompt", { root, goal: aiGoal }))
    if (r) {
      setAiPrompt(r.prompt)
      try { await navigator.clipboard.writeText(r.prompt); setOkMsg("提示词已复制，粘贴到 DSH 会话即可让 agent 调用 roadmap_apply") } catch { setOkMsg("提示词已生成（浏览器未授权剪贴板，请手动复制）") }
    }
  }

  const aiImport = async () => {
    if (!aiSpec.trim()) { setErr("请粘贴路线图 JSON 规格"); return }
    const r = await wrap("导入中…", () => rdApi("apply", { root, specJson: aiSpec, mode: aiMode, author: "human", note: "面板导入" }))
    if (r) {
      setRm(r.roadmap); const p = {}; for (const n of r.roadmap.nodes) p[n.id] = { x: n.pos.x, y: n.pos.y }; setPositions(p)
      setOkMsg(`已导入：新建 ${r.result.created.length} / 更新 ${r.result.updated.length}`)
    }
  }

  const copyMermaid = async () => {
    const r = await wrap("渲染中…", () => rdApi("render", { root, format: "mermaid" }))
    if (r) {
      try { await navigator.clipboard.writeText(r.text); setOkMsg("Mermaid 已复制到剪贴板") } catch { setAiPrompt(r.text); setOkMsg("已渲染（剪贴板不可用，见下方文本框）") }
    }
  }

  const initRoadmap = async () => {
    const r = await wrap("初始化…", () => rdApi("init", { root, title: "技术路线图" }))
    if (r) { setRm(r.roadmap); setPositions({}); setOkMsg("已初始化") }
  }

  // ── 画布交互 ──
  const onCanvasDown = (e) => {
    if (e.target !== e.currentTarget && e.target.getAttribute?.("data-rd-bg") !== "1") return
    if (e.button !== undefined && e.button !== 0) return
    if (e.shiftKey || boxMode) {
      const r = canvasRef.current ? canvasRef.current.getBoundingClientRect() : { left: 0, top: 0 }
      dragRef.current = { type: "marquee", sx: e.clientX, sy: e.clientY, ex: e.clientX, ey: e.clientY, rect: r }
      setMarquee({ x0: e.clientX - r.left, y0: e.clientY - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top })
      return
    }
    dragRef.current = { type: "pan", sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y }
    setPanning(true)
  }
  const onNodeDown = (e, id) => {
    e.stopPropagation()
    const multi = e.shiftKey || e.metaKey || e.ctrlKey
    let next = sel
    if (multi) next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]
    else if (!sel.includes(id)) next = [id]
    setSel(next)
    setSelEdge("")
    if (linkFrom) return
    const ids = next.includes(id) ? next : [id]
    dragRef.current = { type: "node", sx: e.clientX, sy: e.clientY, orig: ids.map((x) => ({ id: x, pos: { ...posOf(x) } })) }
  }
  const onNodeClick = (e, id) => {
    e.stopPropagation()
    if (!linkFrom) return
    if (linkFrom === id && linkType !== "loop" && linkType !== "feedback") { setErr("自环只允许「循环/反馈」（自反馈）"); return }
    createLink(linkFrom, id)
    setLinkFrom("")
  }
  // 只有点到画布空白（svg 本体或背景 rect）才清空选择，避免节点/连线的点击被冒泡清掉
  const onCanvasClick = (e) => {
    const isBg = e.target === e.currentTarget || e.target.getAttribute?.("data-rd-bg") === "1"
    if (!isBg) return
    if (linkFrom) return
    setSel([])
    setSelEdge("")
  }

  // ── 渲染 ──
  const nodes = (rm && rm.nodes) || []
  const edges = (rm && rm.edges) || []
  const rects = {}
  for (const n of nodes) rects[n.id] = rdRectOf(n, posOf(n.id))

  const edgePath = (e) => {
    const a = rects[e.from]
    const b = rects[e.to]
    if (!a || !b) return ""
    if (e.from === e.to) {
      const x = a.x + a.w
      const y = a.y
      return `M ${x - 10} ${y} C ${x + 60} ${y - 60}, ${x + 60} ${y + 40}, ${x - 10} ${y + 12}`
    }
    const p1 = rdAnchor(a, b)
    const p2 = rdAnchor(b, a)
    if (e.type === "serial" || e.type === "parallel") {
      return `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`
    }
    // 反馈 / 循环：带法向偏移的曲线，视觉上"绕回去"
    const mx = (p1.x + p2.x) / 2
    const my = (p1.y + p2.y) / 2
    const dx = p2.x - p1.x
    const dy = p2.y - p1.y
    const len = Math.max(1, Math.hypot(dx, dy))
    const off = 46
    const cx = mx - (dy / len) * off
    const cy = my + (dx / len) * off
    return `M ${p1.x} ${p1.y} Q ${cx} ${cy} ${p2.x} ${p2.y}`
  }

  const selEdgeObj = edges.find((e) => e.id === selEdge) || null
  const stats = (rm && rm.stats) || null
  const io = (rm && rm.io) || null
  const prog = rm ? rdProgressOf(rm) : null
  // 质量诊断：默认用 show 返回里内嵌的 standard 档结果；在「质量」页手动重算（换档位）时
  // 以 rev 对齐，图一改（rev 变化）就自动回落到内嵌结果，不会显示过期的诊断。
  const qEmbedded = (rm && rm.quality) || null
  const qView = qResult && rm && qResult.rev === rm.rev ? qResult : qEmbedded
  const qErrors = qView && qView.summary ? qView.summary.errors : 0
  const qWarnings = qView && qView.summary ? qView.summary.warnings : 0
  const transferByEdge = new Map(((io && io.transfers) || []).map((t) => [t.edge, t.artifacts]))

  const toolbar = h("div", { className: "rd-head" },
    h("span", { className: "rd-title" }, "技术路线图"),
    rm ? h("span", { className: "rd-count" }, nodes.length + " 节点 / " + edges.length + " 关系" + (io ? " / " + io.artifacts.length + " 产物" : "")) : null,
    stats && stats.cycleCount ? h("span", { className: "rd-count", style: { color: "var(--dsw-alias-state-warn-primary)" } }, "回路 " + stats.cycleCount) : null,
    // 质量闸门徽标：点开「质量」页看逐条诊断（standard 档，随每次改动自动更新）
    qView ? h("span", {
      className: "rd-count",
      style: {
        cursor: "pointer",
        color: qErrors ? "var(--dsw-alias-state-error-primary,#ef4444)"
          : qWarnings ? "var(--dsw-alias-state-warn-primary)" : "var(--dsw-alias-state-success-primary,#22c55e)",
      },
      title: "质量闸门：" + qErrors + " error / " + qWarnings + " warning（点击打开「质量」页）",
      onClick: () => setTab("q"),
    }, qErrors ? "质量 " + qErrors + " 错" : qWarnings ? "质量 " + qWarnings + " 警告" : "质量通过") : null,
    // 总进度：所有"已知进度"节点的平均值（未记录进度的不计入），鼠标悬停看样本合计
    prog && prog.overall !== null ? h("div", {
      className: "rd-overall",
      title: "总体完成进度：" + prog.overall + "%（" + prog.known + "/" + prog.nodes + " 个节点有进度记录）" + (prog.samples.total > 0 ? "；样本 " + prog.samples.done + "/" + prog.samples.total : ""),
    },
      h("span", { className: "rd-label" }, "总进度"),
      h("div", { className: "rd-bar" }, h("div", { className: "rd-bar-fill" + (prog.overall >= 100 ? " rd-bar-done" : ""), style: { width: Math.max(0, Math.min(100, prog.overall)) + "%" } })),
      h("span", { className: "rd-meta" }, prog.overall + "%" + (prog.samples.total > 0 ? " · " + prog.samples.done + "/" + prog.samples.total : "")),
    ) : null,
    busy ? h("span", { className: "rd-busy" }, busy) : null,
    h("div", { style: { flex: 1 } }),
    rm ? h("button", { className: "rd-btn", disabled: !!busy, onClick: addNode }, "＋ 节点") : null,
    rm ? h("span", { className: "rd-label", style: { marginLeft: 2 }, title: "自动布局样式" }, "布局") : null,
    rm ? h("select", {
      className: "rd-select", value: layoutStyle, disabled: !!busy,
      title: "自动布局样式：选中立即重排（紧凑蛇形=一屏总览 / 横向泳道=层级清晰、较长 / 纵向阶段=自上而下）",
      onChange: (e) => { const s2 = e.target.value; setLayoutStyle(s2); autoLayout(s2) },
    }, styleList().map((st) => h("option", { value: st.id, key: st.id, title: st.hint || "" }, st.label))) : null,
    rm ? h("button", { className: "rd-btn", disabled: !!busy, onClick: () => autoLayout(), title: "按选中样式重排（会覆盖现有坐标），并自动适应窗口" }, "自动布局") : null,
    rm ? h("button", { className: "rd-btn", disabled: !!busy, onClick: fitView }, "适应窗口") : null,
    rm ? h("button", {
      className: "rd-btn" + (boxMode ? " rd-btn-on" : ""),
      title: "框选模式：在空白处拖动画框选中多个节点（也可直接 Shift+拖动）",
      onClick: () => { setBoxMode((v) => !v); setMarquee(null) },
    }, "框选") : null,
    rm ? h("button", {
      className: "rd-btn", disabled: !!busy || !nodes.length, title: "选中全部节点，可整体拖动",
      onClick: () => { setSel(nodes.map((n) => n.id)); setSelEdge(""); setOkMsg("已全选 " + nodes.length + " 个节点，拖动任一节点即可整体移动") },
    }, "全选") : null,
    rm ? h("button", {
      className: "rd-btn" + (sideOpen ? "" : " rd-btn-on"),
      title: "收起/展开右侧属性面板，让画布占满宽度（收起后自动重新适应窗口）",
      onClick: () => { setSideOpen((v) => !v); setFitTick((t) => t + 1) },
    }, sideOpen ? "收起侧栏" : "展开侧栏") : null,
    rm ? h("button", { className: "rd-btn", disabled: !!busy, onClick: copyMermaid }, "复制 Mermaid") : null,
    h("button", { className: "rd-btn", disabled: !!busy || !root, onClick: refresh }, "刷新"),
  )

  const linkBar = rm ? h("div", { className: "rd-row" },
    h("span", { className: "rd-label" }, "连线模式"),
    h("select", { className: "rd-select", value: linkType, onChange: (e) => setLinkType(e.target.value) },
      Object.keys(rdEdgeLabel).map((t) => h("option", { value: t, key: t }, rdEdgeLabel[t]))),
    h("button", {
      className: "rd-btn" + (linkFrom ? " rd-btn-on" : ""), disabled: !!busy,
      onClick: () => setLinkFrom(linkFrom ? "" : (sel[0] || "")),
      title: "先选中起点节点，再点此进入连线模式，然后点终点节点",
    }, linkFrom ? "选择终点…（取消）" : "从选中节点连线"),
    linkFrom ? h("span", { className: "rd-hint" }, "起点 " + linkFrom + " → 点目标节点") : h("span", { className: "rd-meta" }, sel.length > 1 ? "已选 " + sel.length + " 个节点：拖动任一节点可整体移动" : "Shift / ⌘+点击多选，或空白处 Shift+拖动框选"),
  ) : null

  const canvas = h("div", { className: "rd-canvas", ref: canvasRef },
    h("svg", {
      className: panning ? "rd-panning" : "",
      onPointerDown: onCanvasDown,
      onClick: onCanvasClick,
    },
      h("defs", null,
        h("marker", { id: "rd-a-serial", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" },
          h("path", { d: "M0,0 L10,5 L0,10 z", fill: rdEdgeColor.serial })),
        h("marker", { id: "rd-a-parallel", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" },
          h("path", { d: "M0,0 L10,5 L0,10 z", fill: rdEdgeColor.parallel })),
        h("marker", { id: "rd-a-feedback", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" },
          h("path", { d: "M0,0 L10,5 L0,10 z", fill: rdEdgeColor.feedback })),
        h("marker", { id: "rd-a-loop", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" },
          h("path", { d: "M0,0 L10,5 L0,10 z", fill: rdEdgeColor.loop })),
        // 每个节点一份裁剪路径：进度填充被裁进节点形状里（菱形/六边形/圆形同样成立）
        nodes.map((n) => h("clipPath", { id: "rd-clip-" + n.id, key: "clip-" + n.id },
          rdShapeEl(n.shape, rects[n.id], {}))),
      ),
      h("rect", { "data-rd-bg": "1", x: 0, y: 0, width: "100%", height: "100%", fill: "transparent" }),
      h("g", { transform: `translate(${view.x},${view.y}) scale(${view.k})` },
        // 换行带标记：蛇形布局下用「① → / ② ←」提示每一带的阅读方向（手动布局也有行号）
        (() => {
          if (!nodes.length) return null
          const sorted = nodes.slice().sort((a, b) => rects[a.id].y - rects[b.id].y)
          const bands = []
          for (const n of sorted) {
            const r = rects[n.id]
            const b = bands[bands.length - 1]
            if (!b || r.y - b.maxY > 120) {
              bands.push({ minX: r.x, minY: r.y, maxY: r.y + r.h, list: [n] })
            } else {
              b.minX = Math.min(b.minX, r.x)
              b.maxY = Math.max(b.maxY, r.y + r.h)
              b.list.push(n)
            }
          }
          if (bands.length < 2) return null
          const gx = Math.min(...bands.map((b) => b.minX)) - 46
          const nums = "①②③④⑤⑥⑦⑧⑨⑩"
          return h("g", null,
            bands.map((b, i) => {
              const byDepth = b.list.slice().sort((a, c) => (a.depth ?? 0) - (c.depth ?? 0))
              const first = rects[byDepth[0].id]
              const last = rects[byDepth[byDepth.length - 1].id]
              const dir = last.cx >= first.cx ? "→" : "←"
              return h("text", {
                key: "band" + i, x: gx, y: b.minY + 4,
                className: "rd-node-sub", fill: "var(--dsw-alias-label-tertiary)", fontSize: 13,
              }, (nums[i] || String(i + 1)) + " " + dir)
            }),
          )
        })(),
        // 泳道底纹：同一 track 若因自动换行被拆到多条「带」，按纵向空隙切成多个簇分别描底，
        // 避免一个横跨多带的巨大底色块压住别的泳道。
        (() => {
          const tracks = (rm && rm.tracks) || []
          if (!tracks.length || !nodes.length) return null
          const byTrack = {}
          for (const n of nodes) byTrack[n.track || "主线"] = (byTrack[n.track || "主线"] || []).concat([n])
          const clustersOf = (list) => {
            const sorted = list.slice().sort((a, b) => rects[a.id].y - rects[b.id].y)
            const out = []
            for (const n of sorted) {
              const r = rects[n.id]
              const c = out[out.length - 1]
              if (!c || r.y - c.maxY > 90) {
                out.push({ minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h })
              } else {
                c.minX = Math.min(c.minX, r.x); c.minY = Math.min(c.minY, r.y)
                c.maxX = Math.max(c.maxX, r.x + r.w); c.maxY = Math.max(c.maxY, r.y + r.h)
              }
            }
            return out
          }
          return tracks.map((t, i) => {
            const list = byTrack[t] || []
            if (!list.length) return null
            return h("g", { key: "lane" + i },
              clustersOf(list).map((c, ci) => h("g", { key: "c" + ci },
                h("rect", { "data-rd-bg": "1", x: c.minX - 24, y: c.minY - 18, width: c.maxX - c.minX + 48, height: c.maxY - c.minY + 36, rx: 14, fill: "var(--dsw-alias-bg-layer-2)", opacity: 0.5 }),
                h("text", { x: c.minX - 18, y: c.minY - 24, className: "rd-node-sub", fill: "var(--dsw-alias-label-tertiary)" }, t),
              )),
            )
          })
        })(),
        // 边
        edges.map((e) => {
          const d = edgePath(e)
          const color = e.color || rdEdgeColor[e.type] || "#64748b"
          const dashed = e.type === "feedback" || e.type === "loop" || e.style === "dashed"
          const isSel = e.id === selEdge
          return h("g", { key: e.id },
            h("path", {
              className: "rd-edge-hit", d, fill: "none", stroke: "transparent", strokeWidth: 16,
              onPointerDown: (ev) => ev.stopPropagation(),
              onClick: (ev) => { ev.stopPropagation(); setSelEdge(e.id); setSel([]) },
            }),
            h("path", {
              className: "rd-edge" + (isSel ? " rd-sel" : ""), d, fill: "none",
              stroke: color, strokeWidth: isSel ? 4 : 2,
              strokeDasharray: dashed ? "7 5" : undefined,
              markerEnd: e.type === "parallel" ? undefined : `url(#rd-a-${e.type})`,
              opacity: e.type === "parallel" ? 0.75 : 1,
            }),
            (() => {
              // 缩得太小时只保留选中/反馈/循环的标签，避免 20+ 条标签糊满画布
              const showLabel = view.k >= 0.55 || isSel || (view.k >= 0.42 && (e.type === "feedback" || e.type === "loop"))
              if (!showLabel) return null
              const a = rects[e.from]
              const b = rects[e.to]
              if (!a || !b) return null
              const lx = e.from === e.to ? a.x + a.w + 20 : (a.cx + b.cx) / 2
              const ly = e.from === e.to ? a.y - 26 : (a.cy + b.cy) / 2
              const passed = transferByEdge.get(e.id)
              const mark = e.type === "parallel" ? " ∥" : ""
              // 有 IO 传递时把「产物名」放在第一行（这是用户要看的 IO 关系），自定义语义 label 降为第二行
              if (passed && passed.length && e.label) {
                return h("text", { className: "rd-edge-label", x: lx, y: ly, textAnchor: "middle", fill: color }, [
                  h("tspan", { key: "io", x: lx, dy: 0 }, rdCut(passed.join(" / "), 26)),
                  h("tspan", { key: "lbl", x: lx, dy: 11, opacity: 0.7 }, rdCut(e.label, 22)),
                ])
              }
              const label = passed && passed.length
                ? passed.join(" / ") + " · " + rdEdgeLabel[e.type]
                : (e.label || rdEdgeLabel[e.type]) + mark
              return h("text", { className: "rd-edge-label", x: lx, y: ly, textAnchor: "middle", fill: color }, label)
            })(),
          )
        }),
        // 节点
        nodes.map((n) => {
          const r = rects[n.id]
          const fill = rdFillOf(n)
          const isSel = sel.includes(n.id)
          const isLinkSrc = linkFrom === n.id
          return h("g", {
            key: n.id,
            className: "rd-node" + (isSel || isLinkSrc ? " rd-sel" : ""),
            onPointerDown: (e) => onNodeDown(e, n.id),
            onClick: (e) => onNodeClick(e, n.id),
            onDoubleClick: (e) => { e.stopPropagation(); setSel([n.id]); setTab("props") },
          },
            rdShapeEl(n.shape, r, {
              className: "rd-shape", fill, stroke: isLinkSrc ? "#fff" : "rgba(0,0,0,.25)",
              opacity: n.status === "dropped" ? 0.5 : 1,
            }),
            // 完成进度：按百分比从左向右填充节点形状（裁剪到形状内部），并在填充前沿画一条亮线。
            // 未记录进度（percent=null）的节点不画填充，避免把"没数据"误读成 0%。
            (() => {
              const pct = rdPercentOf(n)
              if (pct === null || pct <= 0) return null
              const edgeX = r.x + (r.w * pct) / 100
              return h("g", { clipPath: "url(#rd-clip-" + n.id + ")", style: { pointerEvents: "none" } },
                h("rect", { x: r.x, y: r.y, width: Math.max(0.5, r.w * pct / 100), height: r.h, fill: "#fff", opacity: 0.3 }),
                h("line", { x1: edgeX, y1: r.y, x2: edgeX, y2: r.y + r.h, stroke: "#fff", strokeWidth: 1.5, opacity: 0.6 }),
              )
            })(),
            n.kind === "milestone" ? h("text", { className: "rd-node-sub", x: r.x + 6, y: r.y + 12, fill: "#fff", opacity: 0.9 }, "◆") : null,
            n.inCycle ? h("text", { className: "rd-node-sub", x: r.x + r.w - 14, y: r.y + 13, fill: "#fff", opacity: 0.9 }, "↻") : null,
            h("text", { className: "rd-node-label", x: r.cx, y: r.cy - 2, textAnchor: "middle", fill: "#fff" }, rdCut(n.title, 18)),
            view.k >= 0.42 ? h("text", { className: "rd-node-sub", x: r.cx, y: r.cy + 15, textAnchor: "middle", fill: "#fff" },
              (rdKindLabel[n.kind] || n.kind) + " · " + (rdStatusLabel[n.status] || n.status) + (n.track ? " · " + rdCut(n.track, 8) : "")) : null,
            view.k >= 0.35 ? h("text", { className: "rd-node-sub", x: r.x + r.w - 6, y: r.y + r.h - 5, textAnchor: "end", fill: "#fff", opacity: 0.75 },
              "v" + n.version + (rdPercentOf(n) !== null ? " · " + rdPercentOf(n) + "%" : "")) : null,
            view.k >= 0.5 && n.tool ? h("text", { className: "rd-node-sub", x: r.x + 6, y: r.y + r.h - 5, textAnchor: "start", fill: "#fff", opacity: 0.9 }, "⚙ " + rdCut(n.tool, 9)) : null,
            // 尺寸手柄
            isSel && sel.length === 1 ? h("rect", {
              x: r.x + r.w - 7, y: r.y + r.h - 7, width: 12, height: 12, rx: 3,
              fill: "var(--dsw-alias-brand-primary)", stroke: "#fff", strokeWidth: 1,
              style: { cursor: "nwse-resize" },
              onPointerDown: (ev) => {
                ev.stopPropagation()
                const start = { x: ev.clientX, y: ev.clientY, w: rdSizeOf(n).w, h: rdSizeOf(n).h }
                const onMove = (me) => {
                  const k = viewRef.current.k || 1
                  const w = Math.max(80, Math.round(start.w + (me.clientX - start.x) / k))
                  const hh = Math.max(40, Math.round(start.h + (me.clientY - start.y) / k))
                  patchNodeLocalSize(n.id, w, hh)
                }
                const onUp = () => {
                  window.removeEventListener("pointermove", onMove)
                  window.removeEventListener("pointerup", onUp)
                  const s = sizeRef.current[n.id]
                  if (s) rdApi("node-update", { root: rootRef.current, node: n.id, patch: { size: s } }).then(() => {})
                }
                window.addEventListener("pointermove", onMove)
                window.addEventListener("pointerup", onUp)
              },
            }) : null,
          )
        }),
      ),
    ),
    marquee ? h("div", {
      className: "rd-marquee",
      style: {
        left: Math.min(marquee.x0, marquee.x1),
        top: Math.min(marquee.y0, marquee.y1),
        width: Math.abs(marquee.x1 - marquee.x0),
        height: Math.abs(marquee.y1 - marquee.y0),
      },
    }) : null,
    h("div", { className: "rd-hud" },
      h("button", { onClick: () => setView((v) => ({ ...v, k: Math.max(0.2, v.k / 1.2) })), title: "缩小" }, "−"),
      h("span", { className: "rd-hud-k" }, Math.round(view.k * 100) + "%"),
      h("button", { onClick: () => setView((v) => ({ ...v, k: Math.min(3, v.k * 1.2) })), title: "放大" }, "＋"),
      h("button", { onClick: fitView, title: "适应窗口", style: { width: "auto", padding: "0 4px" } }, "⤢"),
    ),
    linkFrom ? h("div", { className: "rd-tip" }, "连线模式：" + linkFrom + " → 点目标节点") : null,
  )

  // ── 侧栏 ──
  const sideProps = selNode ? h("div", null,
    h("div", { className: "rd-row" },
      h("span", { className: "rd-label" }, selNode.id + " · v" + selNode.version),
      selNode.inCycle ? h("span", { className: "rd-count" }, "在回路中") : null,
      h("div", { style: { flex: 1 } }),
      h("button", { className: "rd-btn rd-btn-danger", disabled: !!busy, onClick: () => removeNode(selNode.id) }, "删除"),
    ),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "标题"),
      h("input", { className: "rd-input", value: draft ? draft.title : "", onChange: (e) => setDraft({ ...draft, title: e.target.value }) })),
    h("div", { className: "rd-row" },
      h("div", { className: "rd-field", style: { flex: 1 } }, h("span", { className: "rd-label" }, "类型"),
        h("select", { className: "rd-select", value: draft ? draft.kind : "step", onChange: (e) => setDraft({ ...draft, kind: e.target.value }) },
          Object.keys(rdKindLabel).map((k) => h("option", { value: k, key: k }, rdKindLabel[k])))),
      h("div", { className: "rd-field", style: { flex: 1 } }, h("span", { className: "rd-label" }, "状态"),
        h("select", { className: "rd-select", value: draft ? draft.status : "planned", onChange: (e) => setDraft({ ...draft, status: e.target.value }) },
          Object.keys(rdStatusLabel).map((k) => h("option", { value: k, key: k }, rdStatusLabel[k])))),
    ),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "泳道 / 阶段"),
      h("input", { className: "rd-input", value: draft ? draft.track : "", onChange: (e) => setDraft({ ...draft, track: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "颜色（即时生效）"),
      h("div", { className: "rd-swatches" },
        rdPalette.map((c) => h("button", {
          key: c, className: "rd-swatch" + (selNode.color === c ? " rd-swatch-on" : ""),
          style: { background: c }, title: c, onClick: () => quickPatch(selNode.id, { color: c }),
        })),
        h("input", { type: "color", value: /^#/.test(selNode.color) ? selNode.color : "#4f8ef7", onChange: (e) => quickPatch(selNode.id, { color: e.target.value }), style: { width: 26, height: 22, padding: 0, border: 0, background: "0 0" } }),
        h("button", { className: "rd-btn", onClick: () => quickPatch(selNode.id, { color: "" }) }, "默认"),
      )),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "形状（即时生效）"),
      h("select", { className: "rd-select", value: selNode.shape, onChange: (e) => quickPatch(selNode.id, { shape: e.target.value }) },
        rdShapes.map((s) => h("option", { value: s, key: s }, rdShapeLabel[s])))),
    // 完成进度：百分比按钮即时生效（画布节点图形块按比例填充），也可按「完成/总数」记录样本数
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "完成进度（即时生效）"),
      h("div", { className: "rd-row" },
        [0, 25, 50, 75, 100].map((p) => h("button", {
          key: "p" + p, className: "rd-btn", disabled: !!busy,
          onClick: () => patchNode(selNode.id, { progress: p }, "进度设为 " + p + "%"),
        }, p + "%")),
        rdPercentOf(selNode) !== null ? h("span", { className: "rd-count" }, "当前 " + rdPercentOf(selNode) + "%") : h("span", { className: "rd-meta" }, "未记录"),
      ),
      h("div", { className: "rd-row", style: { marginTop: 4 } },
        h("input", { className: "rd-input", style: { width: 62 }, type: "number", min: 0, placeholder: "完成", value: draft ? draft.progDone : "", onChange: (e) => setDraft({ ...draft, progDone: e.target.value }) }),
        h("span", { className: "rd-meta" }, "/"),
        h("input", { className: "rd-input", style: { width: 62 }, type: "number", min: 1, placeholder: "总数", value: draft ? draft.progTotal : "", onChange: (e) => setDraft({ ...draft, progTotal: e.target.value }) }),
        h("input", { className: "rd-input", style: { width: 58 }, placeholder: "单位", value: draft ? draft.progUnit : "", onChange: (e) => setDraft({ ...draft, progUnit: e.target.value }) }),
        h("button", {
          className: "rd-btn", disabled: !!busy || !draft || !draft.progTotal,
          onClick: () => patchNode(selNode.id, {
            progress: { done: Number(draft.progDone) || 0, total: Number(draft.progTotal), unit: draft.progUnit || undefined },
          }, "样本 " + (Number(draft.progDone) || 0) + "/" + Number(draft.progTotal)),
        }, "保存样本数"),
        selNode.progress ? h("button", { className: "rd-btn rd-btn-danger", disabled: !!busy, onClick: () => patchNode(selNode.id, { progress: null }, "清除进度") }, "清除") : null,
      ),
      selNode.progress && selNode.progress.note ? h("div", { className: "rd-meta" }, "备注：" + selNode.progress.note) : null,
    ),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "输入 inputs（每行一个产物/数据）"),
      h("textarea", { className: "rd-textarea", style: { minHeight: 48 }, value: draft ? draft.inputs : "", onChange: (e) => setDraft({ ...draft, inputs: e.target.value }), placeholder: "如：raw_reads.fastq\nmanifest.tsv" })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "输出 outputs（每行一个产物/数据）"),
      h("textarea", { className: "rd-textarea", style: { minHeight: 48 }, value: draft ? draft.outputs : "", onChange: (e) => setDraft({ ...draft, outputs: e.target.value }), placeholder: "如：clean_reads.fastq\nqc_report.html" })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "工具 / 软件 tool"),
      h("input", { className: "rd-input", value: draft ? draft.tool : "", onChange: (e) => setDraft({ ...draft, tool: e.target.value }), placeholder: "如：Phrap / GLIMMER / bwa+bcftools" })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "命令 / 程序 command"),
      h("textarea", { className: "rd-textarea", style: { minHeight: 56 }, value: draft ? draft.command : "", onChange: (e) => setDraft({ ...draft, command: e.target.value }), placeholder: "如：phrap reads.fasta -minmatch 30 -penalty -2" })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "摘要"),
      h("textarea", { className: "rd-textarea", value: draft ? draft.summary : "", onChange: (e) => setDraft({ ...draft, summary: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "分析策略"),
      h("textarea", { className: "rd-textarea", value: draft ? draft.strategy : "", onChange: (e) => setDraft({ ...draft, strategy: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "超参 params（JSON）"),
      h("textarea", { className: "rd-textarea", value: draft ? draft.params : "", onChange: (e) => setDraft({ ...draft, params: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "测试 tests（每行一条）"),
      h("textarea", { className: "rd-textarea", value: draft ? draft.tests : "", onChange: (e) => setDraft({ ...draft, tests: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "标签 tags（逗号分隔）"),
      h("input", { className: "rd-input", value: draft ? draft.tags : "", onChange: (e) => setDraft({ ...draft, tags: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "关联 refs（JSON：experiment/artifact/hypothesis）"),
      h("textarea", { className: "rd-textarea", value: draft ? draft.refs : "", onChange: (e) => setDraft({ ...draft, refs: e.target.value }) })),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "版本备注（为什么改）"),
      h("input", { className: "rd-input", value: draft ? draft.note : "", onChange: (e) => setDraft({ ...draft, note: e.target.value }), placeholder: "如：换用 bwa-mem2，超参 grid 调整" })),
    h("div", { className: "rd-row", style: { marginTop: 8 } },
      h("button", { className: "rd-btn", disabled: !!busy, onClick: loadVersions }, "版本历史"),
      h("button", { className: "rd-btn rd-btn-on", disabled: !!busy, onClick: saveDraft }, busy ? "保存中…" : "保存（新版本）"),
    ),
    h("div", { className: "rd-meta", style: { marginTop: 6 } }, "上游 " + (selNode.upstream || []).join(",") + " ｜ 下游 " + (selNode.downstream || []).join(",")),
  ) : selEdgeObj ? h("div", null,
    h("div", { className: "rd-row" }, h("span", { className: "rd-label" }, "关系 " + selEdgeObj.id)),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "类型（即时生效）"),
      h("select", { className: "rd-select", value: selEdgeObj.type, onChange: (e) => updateLink(selEdgeObj.id, { type: e.target.value }) },
        Object.keys(rdEdgeLabel).map((t) => h("option", { value: t, key: t }, rdEdgeLabel[t])))),
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "标签"),
      h("input", {
        className: "rd-input", defaultValue: selEdgeObj.label || "", key: selEdgeObj.id,
        onKeyDown: (e) => { if (e.key === "Enter") updateLink(selEdgeObj.id, { label: e.target.value }) },
        onBlur: (e) => { if ((e.target.value || "") !== (selEdgeObj.label || "")) updateLink(selEdgeObj.id, { label: e.target.value }) },
      })),
    h("div", { className: "rd-meta", style: { marginTop: 6 } }, selEdgeObj.from + " → " + selEdgeObj.to + "（回车或失焦保存标签）"),
    h("div", { className: "rd-row", style: { marginTop: 8 } },
      h("button", { className: "rd-btn rd-btn-danger", disabled: !!busy, onClick: () => removeLink(selEdgeObj.id) }, "删除关系")),
  ) : sel.length > 1 ? h("div", null,
    h("div", { className: "rd-row" },
      h("span", { className: "rd-label" }, "已选 " + sel.length + " 个节点"),
      h("span", { className: "rd-count" }, "可整体拖动"),
    ),
    h("div", { className: "rd-meta", style: { marginTop: 6 } },
      "按住任一选中节点拖动即可整体移动；Shift / ⌘ / Ctrl + 点击加选或减选；在画布空白处 Shift+拖动（或点上方「框选」）框选多个节点。"),
    h("div", { className: "rd-row", style: { marginTop: 8 } },
      h("button", { className: "rd-btn", onClick: () => { setSel(nodes.map((n) => n.id)); setSelEdge("") } }, "全选"),
      h("button", { className: "rd-btn", onClick: () => setSel([]) }, "清空选择"),
    ),
  )
    : h("div", { className: "rd-empty" }, "点选节点看属性/版本；点选连线可改类型；Shift / ⌘ + 点击多选，或空白处 Shift+拖动框选（点上方「框选」可免按 Shift）。")

  const sideVer = h("div", null,
    versions === null ? h("div", { className: "rd-empty" }, "点「版本历史」读取。")
      : versions.length === 0 ? h("div", { className: "rd-empty" }, "暂无版本。")
        : versions.slice().reverse().map((v) => h("div", { className: "rd-ver", key: v.version, style: { marginTop: 6 } },
          h("div", { className: "rd-row" },
            h("span", { className: "rd-label" }, "v" + v.version + " · " + (v.change === "create" ? "新建" : v.change === "revert" ? "回滚" : "更新")),
            h("div", { style: { flex: 1 } }),
            selNode && v.version !== selNode.version ? h("button", { className: "rd-btn", disabled: !!busy, onClick: () => revert(v.version) }, "回滚到此版") : h("span", { className: "rd-meta" }, "当前"),
          ),
          h("div", { className: "rd-meta" }, (v.at || "").slice(0, 19).replace("T", " ") + " · " + (v.author || "")),
          v.note ? h("div", { className: "rd-meta" }, "备注：" + v.note) : null,
          v.changed && v.changed.length ? h("div", { className: "rd-meta" }, "变更：" + v.changed.join(", ")) : null,
        )),
  )

  const sideAi = h("div", null,
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "研究目标（AI 据此拆解路线图）"),
      h("textarea", { className: "rd-textarea", style: { minHeight: 72 }, value: aiGoal, onChange: (e) => setAiGoal(e.target.value), placeholder: "如：从 Illumina 原始 reads 到耐药基因分型，需要比较两套组装策略并做超参搜索" })),
    h("div", { className: "rd-row", style: { marginTop: 6 } },
      h("select", { className: "rd-select", value: aiMode, onChange: (e) => setAiMode(e.target.value) },
        h("option", { value: "merge" }, "合并（增量，推荐）"),
        h("option", { value: "replace" }, "重建（清空后生成）")),
      cfg && cfg.ai ? h("span", { className: "rd-meta" }, cfg.ai.configured
        ? "AI 模型：" + cfg.ai.provider + "/" + cfg.ai.model + (cfg.ai.reachable === false ? "（provider 未注册，请改用「复制提示词给会话」）" : "")
        : "未配置 ai.model，AI 生成会回落全局默认模型") : null,
    ),
    h("div", { className: "rd-row", style: { marginTop: 6 } },
      h("button", { className: "rd-btn rd-btn-on", disabled: !!busy, onClick: aiGenerate }, "AI 生成"),
      h("button", { className: "rd-btn", disabled: !!busy, onClick: aiMakePrompt }, "复制提示词给会话"),
    ),
    aiPrompt ? h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "提示词（粘贴到 DSH 会话让 agent 调 roadmap_apply）"),
      h("textarea", { className: "rd-textarea", style: { minHeight: 120 }, value: aiPrompt, readOnly: true })) : null,
    h("div", { className: "rd-field" }, h("span", { className: "rd-label" }, "粘贴路线图 JSON 规格导入"),
      h("textarea", { className: "rd-textarea", style: { minHeight: 100 }, value: aiSpec, onChange: (e) => setAiSpec(e.target.value), placeholder: '{"nodes":[{"ref":"qc","title":"质控"}],"edges":[]}' })),
    h("div", { className: "rd-row", style: { marginTop: 6 } },
      h("button", { className: "rd-btn", disabled: !!busy, onClick: aiImport }, "导入规格"),
      h("button", { className: "rd-btn", disabled: !!busy || !rm, onClick: copyMermaid }, "复制 Mermaid"),
    ),
    rm && rm.history && rm.history.length ? h("div", { className: "rd-field" },
      h("span", { className: "rd-label" }, "最近操作（rev " + rm.rev + "）"),
      h("div", { className: "rd-pre" }, rm.history.slice(0, 8).map((x) => `#${x.rev} ${x.op} ${x.target} ${x.note || ""}`).join("\n")),
    ) : null,
  )

  const sideIo = h("div", null,
    h("div", { className: "rd-meta" }, "IO 传递：节点的 outputs 与下游 inputs 同名时，自动成为这条边上的产物；「属性」页可编辑 inputs/outputs/tool/command。"),
    !io ? h("div", { className: "rd-empty" }, "宿主未返回 IO 汇总（需要重启 DSH 载入新引擎）。")
      : h("div", null,
        h("div", { className: "rd-label", style: { marginTop: 8 } }, "产物传递（" + io.transfers.length + " 条）"),
        io.transfers.length ? io.transfers.map((t) => h("div", { className: "rd-ver", key: "io" + t.edge },
          h("div", { className: "rd-meta" }, t.from + " → " + t.to + "（" + (rdEdgeLabel[t.type] || t.type) + "）"),
          h("div", { className: "rd-node-label", style: { color: "var(--dsw-alias-label-primary)", fontSize: 12, textAlign: "left" } }, t.artifacts.join(" / ")),
        )) : h("div", { className: "rd-empty" }, "暂无同名 inputs/outputs 匹配；在节点属性里补齐输入/输出后自动出现。"),
        h("div", { className: "rd-label", style: { marginTop: 8 } }, "工具 / 软件"),
        nodes.filter((n) => n.tool).length
          ? nodes.filter((n) => n.tool).map((n) => h("div", { className: "rd-row", key: "tool" + n.id },
            h("span", { className: "rd-count" }, n.id),
            h("span", { className: "rd-node-label", style: { fontSize: 12, textAlign: "left" } }, "⚙ " + n.tool),
            n.command ? h("span", { className: "rd-meta", title: n.command }, "命令") : null,
          ))
          : h("div", { className: "rd-empty" }, "尚未登记工具。"),
        h("div", { className: "rd-label", style: { marginTop: 8 } }, "产物清单（" + io.artifacts.length + "）"),
        io.artifacts.length ? io.artifacts.map((a) => h("div", { className: "rd-meta", key: "art" + a.name, style: { wordBreak: "break-all" } },
          a.name + "｜产出 " + (a.producedBy.join(",") || "—") + " → 消费 " + (a.consumedBy.join(",") || "—"))) : h("div", { className: "rd-empty" }, "还没有输入/输出登记。"),
        (io.orphanOutputs.length || io.missingInputs.length)
          ? h("div", { className: "rd-meta", style: { marginTop: 6, color: "var(--dsw-alias-state-warn-primary)" } },
            [io.orphanOutputs.length ? "无消费者：" + io.orphanOutputs.join(", ") : "", io.missingInputs.length ? "无生产者：" + io.missingInputs.join(", ") : ""].filter(Boolean).join(" ｜ "))
          : null,
      ),
  )

  // ── 进度面板：总体完成度 + 分泳道/分类型 + 逐步进度（点行定位到节点）──
  const progRow = (label, slot, nodeId) => h("div", {
    className: "rd-prog-row" + (nodeId ? " rd-prog-node" : ""),
    key: (nodeId || "g") + ":" + label,
    onClick: nodeId ? () => { setSel([nodeId]); setSelEdge(""); setTab("props") } : undefined,
    title: nodeId ? "点击定位该步骤" : undefined,
  },
    h("div", { className: "rd-prog-head" },
      h("span", { className: "rd-prog-name" }, label),
      h("span", { className: "rd-prog-pct" },
        slot && slot.total
          ? (slot.done || 0) + "/" + slot.total
          : slot && slot.percent !== null && slot.percent !== undefined ? slot.percent + "%" : "—"),
    ),
    h("div", { className: "rd-bar" },
      h("div", {
        className: "rd-bar-fill" + (slot && slot.percent >= 100 ? " rd-bar-done" : ""),
        style: { width: Math.max(0, Math.min(100, (slot && slot.percent) || 0)) + "%" },
      })),
  )

  const sideProg = h("div", null,
    h("div", { className: "rd-row" },
      h("div", { className: "rd-progress-big" }, prog && prog.overall !== null ? prog.overall + "%" : "—"),
      h("div", { style: { flex: 1 } }),
      h("span", { className: "rd-meta" }, prog ? prog.doneNodes + "/" + prog.nodes + " 步骤完成" : ""),
    ),
    h("div", { className: "rd-bar", style: { height: 10, marginTop: 6 } },
      h("div", { className: "rd-bar-fill" + (prog && prog.overall >= 100 ? " rd-bar-done" : ""), style: { width: Math.max(0, Math.min(100, (prog && prog.overall) || 0)) + "%" } })),
    h("div", { className: "rd-meta", style: { marginTop: 5 } },
      prog
        ? "有进度记录 " + prog.known + "/" + prog.nodes + " 个节点" + (prog.unknown ? "（未记录 " + prog.unknown + " 个不计入平均）" : "") + (prog.samples.total > 0 ? " ｜ 样本 " + prog.samples.done + "/" + prog.samples.total + "（" + prog.samples.percent + "%）" : "")
        : ""),
    h("div", { className: "rd-label", style: { marginTop: 12 } }, "按泳道"),
    prog ? Object.keys(prog.byTrack).map((k) => progRow(k, prog.byTrack[k], null)) : h("div", { className: "rd-empty" }, "暂无数据。"),
    h("div", { className: "rd-label", style: { marginTop: 12 } }, "按类型"),
    prog ? Object.keys(prog.byKind).map((k) => progRow(rdKindLabel[k] || k, prog.byKind[k], null)) : null,
    h("div", { className: "rd-label", style: { marginTop: 12 } }, "逐步进度（点击定位）"),
    nodes.length
      ? nodes.map((n) => progRow(rdCut(n.title, 18), { percent: rdPercentOf(n), done: n.progress && n.progress.done, total: n.progress && n.progress.total }, n.id))
      : h("div", { className: "rd-empty" }, "还没有步骤。"),
  )

  // ── 质量面板：确定性诊断（错误码 + 定位 + 修法），点诊断直接跳到节点/边 ──
  const sideQ = h("div", null,
    h("div", { className: "rd-row" },
      h("select", {
        className: "rd-select", value: qLevel,
        title: "质量档位：草稿只看硬错误；标准 0 error 通过；严格要求 0 error 且 0 warning",
        onChange: (e) => { setQLevel(e.target.value); setQResult(null) },
      },
        h("option", { value: "draft" }, "草稿（只看硬错误）"),
        h("option", { value: "standard" }, "标准（0 error 通过）"),
        h("option", { value: "showcase" }, "严格（0 error 且 0 warning）")),
      h("button", { className: "rd-btn", disabled: !!busy || !root, onClick: runValidate }, "重新校验"),
    ),
    !qView ? h("div", { className: "rd-empty" }, "宿主未返回质量诊断（需要重启 DSH 载入新引擎）。")
      : h("div", null,
        h("div", { className: "rd-row", style: { marginTop: 8 } },
          h("div", {
            className: "rd-q-big",
            style: { color: qView.passed ? "var(--dsw-alias-state-success-primary,#22c55e)" : "var(--dsw-alias-state-error-primary,#ef4444)" },
          }, qView.passed ? "通过" : "未通过"),
          h("div", { style: { flex: 1 } }),
          h("span", { className: "rd-count" }, qView.summary.errors + " error"),
          h("span", { className: "rd-count" }, qView.summary.warnings + " warning"),
        ),
        h("div", { className: "rd-meta", style: { marginTop: 4 } },
          "档位 " + (rdQualityLabel[qView.quality] || qView.quality) +
          " · " + qView.summary.nodes + " 节点 / " + qView.summary.tracks + " 泳道 / 最长链 " + qView.summary.maxDepth + " 层 / " + qView.summary.artifacts + " 产物"),
        qView.quality === "showcase" && qView.summary.errors === 0 && qView.summary.warnings > 0
          ? h("div", { className: "rd-meta", style: { marginTop: 4, color: "var(--dsw-alias-state-warn-primary)" } },
            "严格档要求 0 warning，所以这些警告也算未通过；只关心硬错误时可切到「标准」档。")
          : null,
        ((qView.diagnostics || []).length
          ? qView.diagnostics.map((d, i) => h("div", {
            className: "rd-q-item " + (d.severity === "error" ? "rd-q-err" : "rd-q-warn"),
            key: d.code + ":" + i,
            title: d.subject && d.subject.id ? "点击定位 " + d.subject.id : "",
            onClick: () => {
              if (!d.subject) return
              if (d.subject.kind === "node") { setSel([d.subject.id]); setSelEdge(""); setTab("props") }
              else if (d.subject.kind === "edge" && d.subject.id) { setSelEdge(d.subject.id); setSel([]); setTab("props") }
            },
          },
            h("div", { className: "rd-row" },
              h("span", { className: "rd-q-code" }, d.code),
              h("div", { style: { flex: 1 } }),
              h("span", { className: "rd-meta" }, d.severity === "error" ? "错误" : "警告"),
            ),
            h("div", { className: "rd-node-label", style: { fontSize: 12, textAlign: "left" } }, d.message),
            d.fix ? h("div", { className: "rd-meta" }, "修法：" + d.fix) : null,
          ))
          : h("div", { className: "rd-empty" }, "没有发现问题。")),
        h("div", { className: "rd-meta", style: { marginTop: 10 } },
          "质量检查是确定性的（不调用模型）：悬空引用、重复标题、串联成环、孤立节点、产物无生产者/消费者、步骤缺 tool 或 IO、进度与状态矛盾、节点/深度/泳道预算。AI 生成会自动跑一遍并把诊断回灌修复。"),
      ),
  )

  const side = h("div", { className: "rd-side" },
    h("div", { className: "rd-tabs" },
      h("button", { className: "rd-tab" + (tab === "props" ? " rd-tab-on" : ""), onClick: () => setTab("props") }, "属性"),
      h("button", { className: "rd-tab" + (tab === "prog" ? " rd-tab-on" : ""), onClick: () => setTab("prog") }, "进度"),
      h("button", { className: "rd-tab" + (tab === "q" ? " rd-tab-on" : ""), onClick: () => setTab("q") }, "质量" + (qErrors ? " " + qErrors : qWarnings ? " " + qWarnings : "")),
      h("button", { className: "rd-tab" + (tab === "ver" ? " rd-tab-on" : ""), onClick: () => { setTab("ver"); if (selNode && versions === null) loadVersions() } }, "版本"),
      h("button", { className: "rd-tab" + (tab === "io" ? " rd-tab-on" : ""), onClick: () => setTab("io") }, "数据流"),
      h("button", { className: "rd-tab" + (tab === "ai" ? " rd-tab-on" : ""), onClick: () => setTab("ai") }, "AI 生成"),
    ),
    tab === "props" ? sideProps : tab === "prog" ? sideProg : tab === "q" ? sideQ : tab === "ver" ? sideVer : tab === "io" ? sideIo : sideAi,
  )

  return h("div", { className: "rd" },
    toolbar,
    h("div", { className: "rd-row" },
      h("input", { className: "rd-input", style: { flex: 1 }, value: root, readOnly: !!wsRoot, onChange: (e) => setRoot(e.target.value), placeholder: "项目根目录（含 .dsh/，如 /Users/me/projA）" }),
      wsRoot
        ? h("span", { className: "rd-meta", title: "路线图跟随当前会话所属项目，同一项目的所有会话共用一份" }, "跟随项目：" + (project.title || project.path))
        : null,
      h("button", { className: "rd-btn", disabled: !!busy || !root, onClick: () => load(root) }, "刷新"),
      !rm ? h("button", { className: "rd-btn rd-btn-on", disabled: !!busy || !root, onClick: initRoadmap }, "初始化路线图") : null,
    ),
    rm && rm.file ? h("div", { className: "rd-hint" }, "数据文件：" + rm.file + "（AI 用 roadmap_* 工具改的就是这份；拖拽/连线即时落盘）") : null,
    err ? h("div", { className: "rd-err" }, err) : null,
    okMsg ? h("div", { className: "rd-ok" }, okMsg) : null,
    busy ? h("div", { className: "rd-busy" }, busy) : null,
    linkBar,
    h("div", { className: "rd-body" },
      root && rm === null && !busy
        ? h("div", { className: "rd-canvas", style: { display: "flex", alignItems: "center", justifyContent: "center" } },
            h("div", { className: "rd-empty" }, root
              ? "该目录还没有路线图：点「初始化路线图」，或在「AI 生成」里让模型直接生成一版。"
              : "当前会话还没有关联项目目录：新建会话时选一个工作区，或在顶部手动填写项目根目录。"))
        : canvas,
      sideOpen ? side : null,
    ),
    stats ? h("div", { className: "rd-row" },
      h("span", { className: "rd-count" }, "步骤 " + (stats.byKind.step || 0)),
      h("span", { className: "rd-count" }, "issue " + (stats.byKind.issue || 0)),
      h("span", { className: "rd-count" }, "里程碑 " + (stats.byKind.milestone || 0)),
      h("span", { className: "rd-count" }, "串联 " + (stats.byType.serial || 0)),
      h("span", { className: "rd-count" }, "并联 " + (stats.byType.parallel || 0)),
      h("span", { className: "rd-count" }, "反馈 " + (stats.byType.feedback || 0)),
      h("span", { className: "rd-count" }, "循环 " + (stats.byType.loop || 0)),
      stats.criticalPath && stats.criticalPath.length > 1 ? h("span", { className: "rd-meta" }, "关键路径：" + stats.criticalPath.join(" → ")) : null,
      stats.cycles && stats.cycles.length ? h("span", { className: "rd-meta", style: { color: "var(--dsw-alias-state-warn-primary)" } }, "回路：" + stats.cycles.map((c) => "[" + c.join(",") + "]").join(" ")) : null,
    ) : null,
  )
}

// ── 按项目显隐「技术路线图」标签页 ───────────────────────────────────────────
// conversation.view 的 tab 列表由 slots.entries() 全局生成（shell 没有"按会话过滤"的钩子，
// 唯一内建特例是 developerTools 关闭时隐藏 trajectory），所以「项目没有路线图就不显示这个
// 标签页」只能这样做：**只在当前项目有 .dsh/roadmap.json 时才把入口注册进去，否则 dispose**。
//
// 当前项目 = 当前会话所属 Workspace 的 path：
//   workspaces.list.getSnapshot().items 里有 { workspaceId, path, sessionIds[] }，
//   uiWorkspace.mainReference.sessionId 是当前会话 id（与 shell 新建会话时的推导方式一致）。
// 工作区变化时重新判定；隐藏期间每 5s 轻量复查一次（本地 HTTP，开销可忽略），
// 这样 AI 在会话里 roadmap_init 后，标签页最多 5s 内自动出现。

const RD_VIEW_META = { name: "conversation.view", id: "roadmap", order: 20, label: "技术路线图" }
const RD_RECHECK_HIDDEN_MS = 5000

function rdCurrentProjectRoot(ctx) {
  try {
    const ws = ctx.get("workspaces")
    const store = ws && ws.list
    if (!store || typeof store.getSnapshot !== "function") return { supported: false, root: null }
    const snap = store.getSnapshot() || {}
    const items = Array.isArray(snap.items) ? snap.items : []
    const ui = ctx.get("uiWorkspace")
    const ref = ui && ui.mainReference
    const sessionId = ref && ref.sessionId
    const project = rdProjectOf(items, sessionId)
    const root = project && typeof project.path === "string" && project.path ? project.path : null
    return { supported: true, root }
  } catch {
    return { supported: false, root: null }
  }
}

function rdMountView(ctx, slots) {
  let slotReady = false
  let entry = null
  let want = false
  let lastRoot = null
  let lastProbeAt = 0
  let probing = false
  let timer = null

  const sync = () => {
    if (!slotReady) return
    if (want && !entry) {
      entry = slots.register(RD_VIEW_META, RdPage) || null
    } else if (!want && entry) {
      try { entry() } catch { /* 忽略 */ }
      entry = null
    }
  }

  const probe = async (root) => {
    if (probing) return
    probing = true
    lastProbeAt = Date.now()
    try {
      const r = await rdApi("show", { root })
      want = Boolean(r && r.ok !== false && r.initialized)
      lastRoot = root
      sync()
    } catch {
      /* 宿主不可用 / 尚未重启加载本引擎：保持现状，不误隐藏 */
    } finally {
      probing = false
    }
  }

  const recheck = (force) => {
    const cur = rdCurrentProjectRoot(ctx)
    // 宿主没提供 workspaces 服务（旧版本/受限宿主）→ 退回旧行为：始终显示，不误隐藏
    if (!cur.supported) { want = true; sync(); return }
    // 有服务但没有当前项目（欢迎页/未选会话）→ 不显示
    if (!cur.root) { want = false; sync(); return }
    const root = cur.root
    if (!force && root === lastRoot) {
      if (want) return                                              // 已显示且项目没变 → 不用再查
      if (Date.now() - lastProbeAt < RD_RECHECK_HIDDEN_MS) return    // 隐藏中 → 限流复查
    }
    probe(root)
  }

  // 槽位就绪后先判定一次：默认不注册，避免"没有路线图的项目"闪一下标签页
  slots.inject("conversation.view", () => {
    slotReady = true
    recheck(true)
    return () => {
      slotReady = false
      if (entry) {
        try { entry() } catch { /* 忽略 */ }
        entry = null
      }
    }
  })

  // 工作区列表变化（新建/切换/删除工作区）→ 重新判定
  try {
    const ws = ctx.get("workspaces")
    const store = ws && ws.list
    if (store && typeof store.subscribe === "function" && typeof ctx.effect === "function") {
      ctx.effect(() => store.subscribe(() => recheck(false)))
    }
  } catch {
    /* 无 workspaces 服务时靠轮询兜底 */
  }
  // 会话切换（同一工作区内换项目）与"隐藏期间 AI 新建了路线图"两件事都靠轮询兜底。
  // Node 下 unref，避免测试/无浏览器环境因定时器挂住进程；浏览器里返回数字，无此方法。
  timer = setInterval(() => recheck(false), 3000)
  if (timer && typeof timer.unref === "function") timer.unref()

  return () => {
    if (timer) { clearInterval(timer); timer = null }
    if (entry) {
      try { entry() } catch { /* 忽略 */ }
      entry = null
    }
  }
}

function applyRoadmap(ctx) {
  const slots = ctx.get("slots")
  if (slots === undefined) return
  const tagId = "dsh-science/roadmap-ui.css"
  if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"" + tagId + "\"]") === null) {
    const tag = document.createElement("style")
    tag.dataset.plugin = "dsh-science"
    tag.dataset.pluginCss = tagId
    tag.textContent = rdCSS
    document.head.appendChild(tag)
  }
  // 顶层会话视图：与「会话」「轨迹」并列（conversation.view），跟随会话所属项目，
  // 且**项目没有路线图时不注册**——标签页因此不出现。
  const teardown = rdMountView(ctx, slots)
  if (typeof ctx.effect === "function") ctx.effect(() => () => { if (typeof teardown === "function") teardown() })
}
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
// NGS 运行卡片的纯数据模型（无 React / 无 DOM）——
// 从工具调用的 args / 返回 JSON 归一化出卡片需要的视图模型，并负责
// 「工具返回 → 轮询合并」的幂等更新。与宿主侧 engines/ngs-observation.mjs
// 的 ExecutionObservation schema 对齐（schema_version=1）。
//
// 之所以拆成独立文件：Node 侧单测（test/ngs-run.test.mjs）可以直接 import 这些纯函数，
// 不需要构建 client bundle。

const NGS_TERMINAL_STATUSES = ["succeeded", "failed", "cancelled", "unknown"];

const STATUS_LABELS = {
  ready: { label: "可执行", tone: "info" },
  blocked: { label: "已阻断", tone: "warning" },
  starting: { label: "启动中", tone: "info" },
  running: { label: "运行中", tone: "info" },
  succeeded: { label: "已完成", tone: "success" },
  failed: { label: "失败", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
  unknown: { label: "状态未知", tone: "warning" },
};

function ngsParseJson(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function ngsIsTerminal(status) {
  return NGS_TERMINAL_STATUSES.includes(String(status || ""));
}

function ngsStatusView(status) {
  const key = String(status || "").trim();
  const known = STATUS_LABELS[key];
  if (known) return { status: key, terminal: ngsIsTerminal(key), ...known };
  const label = key ? key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "未知";
  return { status: key || "unknown", label, tone: "neutral", terminal: ngsIsTerminal(key) };
}

/** 取日志尾部的最后一条非空行（对应 Codex 卡片的 Latest 一栏）。 */
function ngsLastLogLine(text) {
  if (typeof text !== "string" || text === "") return "";
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line) return line.length > 200 ? `${line.slice(0, 200)}…` : line;
  }
  return "";
}

function attemptsTotal(execution) {
  const counts = execution?.counts;
  if (counts && Number.isFinite(counts.total)) return counts.total;
  return Array.isArray(execution?.attempts) ? execution.attempts.length : 0;
}

/** 把 ExecutionObservation 归一化成卡片直接可渲染的字段。 */
function ngsExecutionModel(execution) {
  const available = Boolean(execution && execution.evidence && execution.evidence.available);
  const counts = execution?.counts ?? {};
  const progress = execution?.progress ?? {};
  const attempts = Array.isArray(execution?.attempts) ? execution.attempts : [];
  const processes = Array.isArray(execution?.structure?.processes) ? execution.structure.processes : [];
  const lastAttempt = attempts.length ? attempts[attempts.length - 1] : null;
  const finished =
    Number.isFinite(progress.finished_attempts)
      ? progress.finished_attempts
      : (counts.completed ?? 0) + (counts.cached ?? 0) + (counts.failed ?? 0) + (counts.aborted ?? 0);
  const total = Number.isFinite(progress.total) ? progress.total : null;
  const determinate = progress.determinate === true && total !== null;
  return {
    available,
    reason: execution?.evidence?.reason ?? null,
    coverage: execution?.evidence?.coverage ?? "",
    evidencePath: execution?.evidence?.path ?? null,
    recordCount: Number.isFinite(execution?.evidence?.record_count) ? execution.evidence.record_count : null,
    engine: execution?.engine ?? null,
    progressText: determinate ? `${progress.completed ?? 0} / ${total}` : `${finished} 已完成`,
    completed: Number.isFinite(progress.completed) ? progress.completed : 0,
    total,
    determinate,
    finished,
    latestProcess: lastAttempt?.process_label || lastAttempt?.process || "等待首个任务",
    attemptsTotal: attemptsTotal(execution),
    attemptsTruncated: execution?.attempts_truncated === true,
    processes: processes.map((process) => ({
      name: process.name,
      label: process.label,
      counts: process.counts ?? {},
    })),
    rows: attempts.map((attempt) => ({
      key: attempt.attempt_id || `${attempt.process}:${attempt.task_id}`,
      process: attempt.process_label || attempt.process,
      sampleOrShard: attempt.sample_or_shard || "—",
      duration: attempt.duration || attempt.realtime || "—",
      peakMemory: attempt.peak_rss || attempt.peak_vmem || "—",
      state: attempt.state || "unknown",
    })),
  };
}

function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function numberValue(value) {
  return Number.isFinite(value) ? value : null;
}

/**
 * 由工具调用的参数与返回构造卡片模型。
 *
 * @param {object|null} args  工具参数（JSON）
 * @param {object|null} result 工具返回的 structured JSON（result 阶段才有）
 * @param {string} phase     "preparing" | "start" | "result"
 * @returns {object} 视图模型
 */
function ngsBuildModel(args, result, phase = "result") {
  const input = args && typeof args === "object" ? args : {};
  const payload = result && typeof result === "object" ? result : null;
  const hasRun = Boolean(payload && (payload.registry_run_id || payload.run_id));
  const isPlan = Boolean(
    payload && !hasRun && (payload.plan_checksum || payload.readiness) && (payload.command || payload.command_argv)
  );
  const kind = isPlan ? "plan" : "run";
  const status = isPlan
    ? payload?.readiness?.ok === false
      ? "blocked"
      : "ready"
    : hasRun
      ? stringValue(payload?.status) || "running"
      : phase === "preparing"
        ? "preparing"
        : "starting";
  const statusView = ngsStatusView(status);
  const execution = ngsExecutionModel(payload?.execution);
  const title =
    stringValue(payload?.display_name) ||
    stringValue(input.display_name) ||
    (kind === "plan" ? "NGS 执行计划" : "NGS 运行");
  const id =
    stringValue(payload?.registry_run_id) ||
    stringValue(payload?.run_id) ||
    stringValue(payload?.plan_id) ||
    stringValue(input.plan_id) ||
    "";
  const model = {
    kind,
    phase,
    status,
    statusView,
    title,
    id,
    runId: stringValue(payload?.registry_run_id) || stringValue(payload?.run_id),
    planId: stringValue(payload?.plan_id) || stringValue(input.plan_id),
    checksum: stringValue(payload?.plan_checksum),
    engine: stringValue(payload?.engine) || stringValue(input.engine) || (kind === "plan" ? "snakemake" : ""),
    startedAt: stringValue(payload?.started_at),
    target: stringValue(payload?.target?.target_id) || stringValue(input.target) || "local",
    cwd: stringValue(payload?.cwd) || stringValue(input.cwd),
    runDir: stringValue(payload?.run_dir),
    command: Array.isArray(payload?.command_argv)
      ? payload.command_argv
      : Array.isArray(payload?.command)
        ? payload.command
        : Array.isArray(input.command)
          ? input.command
          : [],
    timeoutMinutes: numberValue(payload?.timeout_minutes) ?? numberValue(input.timeout_minutes),
    pid: numberValue(payload?.pid),
    returncode: numberValue(payload?.returncode),
    failureSummary: stringValue(payload?.failure_summary),
    warnings: Array.isArray(payload?.warnings) ? payload.warnings.map(String) : [],
    blockers: Array.isArray(payload?.readiness?.blockers) ? payload.readiness.blockers.map(String) : [],
    readinessOk: payload?.readiness?.ok !== false,
    logTail: typeof payload?.log_tail === "string" ? payload.log_tail : "",
    latest: ngsLastLogLine(payload?.log_tail),
    execution,
    revision: Number.isFinite(payload?.revision) ? payload.revision : null,
    canPoll: kind === "run" && !statusView.terminal && Boolean(id || input.plan_id),
  };
  return model;
}

/**
 * 合并一次轮询返回。服务端 payload 是权威的，但只覆盖它确实提供的字段；
 * revision 更旧的结果直接忽略（与 Codex 的 revision guard 一致）。
 */
function ngsMergeRun(model, payload, args) {
  if (!payload || typeof payload !== "object") return model;
  if (payload.ok === false) return model;
  const next = { ...model };
  if (Number.isFinite(payload.revision) && Number.isFinite(model.revision) && payload.revision < model.revision) {
    return model;
  }
  const rebuilt = ngsBuildModel(args, payload, "result");
  rebuilt.revision = Number.isFinite(payload.revision) ? payload.revision : model.revision;
  return rebuilt;
}
// NGS 运行卡片 —— 「计划评审 + 运行监控」的对话内卡片（tool.call.toolview 键控视图）。
//
// 视觉/信息结构对齐 Codex NGS Analysis Workbench 的 inline App：
//   标题 + 状态徽标 → 计划/运行事实（Compute target、Latest）→ Process activity
//   （Observed progress / Latest observed / Task attempts + 过程节点 + attempts 表）→ 明细折叠区。
// 差别：这里是 DSH 原生 React 卡片（不是 MCP App iframe），样式全部吃 --dsw-alias-* 主题变量；
// 运行中每 2.5s fetch 宿主 REST 路由（engines/ngs-run-ui.mjs），与 ngs_observe 同一份 payload。
//
// 注册：apply() 里把 wire tool 名 "ngs_plan" / "ngs_run" 注入 tool.call.toolview。
// 数据模型（纯函数）在 ngs-model.js。

const NGS_CSS = `
.ngs-card{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;font-size:13px;color:var(--dsw-alias-label-primary);max-width:100%}
.ngs-head{display:flex;align-items:center;gap:8px;min-width:0}
.ngs-title{font-size:14px;font-weight:500;line-height:22px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngs-chip{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px;font-size:11px;line-height:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:1px 8px;color:var(--dsw-alias-label-secondary)}
.ngs-chip[data-tone=success]{color:var(--dsw-alias-state-success-primary);border-color:currentColor}
.ngs-chip[data-tone=danger]{color:var(--dsw-alias-state-error-primary);border-color:currentColor}
.ngs-chip[data-tone=warning]{color:var(--dsw-alias-state-warn-primary);border-color:currentColor}
.ngs-chip[data-tone=info]{color:var(--dsw-alias-brand-primary);border-color:currentColor}
.ngs-dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.ngs-card[data-running=true] .ngs-dot{animation:ngs-pulse 1.2s ease-in-out infinite}
@keyframes ngs-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.ngs-sub{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.ngs-sub code{font-family:ui-monospace,Menlo,monospace;font-size:11px}
.ngs-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 18px}
.ngs-fact{display:flex;flex-direction:column;gap:2px;min-width:0}
.ngs-fact-k{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ngs-fact-v{font-size:12px;color:var(--dsw-alias-label-primary);line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngs-fact-v code{font-family:ui-monospace,Menlo,monospace;font-size:11px}
.ngs-panel{border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px;display:flex;flex-direction:column;gap:8px}
.ngs-panel-head{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.ngs-dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 18px;margin:0}
.ngs-dl>div{display:flex;flex-direction:column;gap:2px;min-width:0}
.ngs-dl dt{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:0}
.ngs-dl dd{font-size:13px;line-height:20px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngs-rail{list-style:none;display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:0}
.ngs-rail li{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 9px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.ngs-rail li[data-state=running] .ngs-dot{color:var(--dsw-alias-brand-primary)}
.ngs-rail li[data-state=completed] .ngs-dot{color:var(--dsw-alias-state-success-primary)}
.ngs-rail li[data-state=failed] .ngs-dot{color:var(--dsw-alias-state-error-primary)}
.ngs-table-wrap{overflow-x:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
.ngs-table{width:100%;border-collapse:collapse;font-size:12px}
.ngs-table th,.ngs-table td{text-align:left;padding:5px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);white-space:nowrap}
.ngs-table thead th{font-weight:500;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-module-platform)}
.ngs-table tbody tr:last-child th,.ngs-table tbody tr:last-child td{border-bottom:0}
.ngs-table tbody th{font-weight:400;color:var(--dsw-alias-label-secondary)}
.ngs-state{display:inline-flex;align-items:center;gap:5px;font-size:11px}
.ngs-state[data-state=completed],.ngs-state[data-state=succeeded]{color:var(--dsw-alias-state-success-primary)}
.ngs-state[data-state=failed]{color:var(--dsw-alias-state-error-primary)}
.ngs-state[data-state=running]{color:var(--dsw-alias-brand-primary)}
.ngs-state[data-state=cached]{color:var(--dsw-alias-label-tertiary)}
.ngs-state[data-state=aborted],.ngs-state[data-state=unknown]{color:var(--dsw-alias-state-warn-primary)}
.ngs-empty{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.ngs-warn{font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary)}
.ngs-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.ngs-pre{font-family:ui-monospace,Menlo,monospace;font-size:11px;line-height:1.5;background:var(--dsw-alias-bg-module-platform);border-radius:8px;padding:8px 10px;margin:0;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto}
.ngs-details summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);outline:none}
.ngs-details[open] summary{margin-bottom:6px}
.ngs-footer{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px}
.ngs-blockers{margin:0;padding-left:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary)}
`;

let ngsCssInjected = false;
function ngsInjectCss() {
  if (ngsCssInjected || typeof document === "undefined") return;
  const tagId = "dsh-science/ngs-card.css";
  if (!document.querySelector(`style[data-plugin-css="${tagId}"]`)) {
    const tag = document.createElement("style");
    tag.dataset.plugin = "dsh-science";
    tag.dataset.pluginCss = tagId;
    tag.textContent = NGS_CSS;
    document.head.appendChild(tag);
  }
  ngsCssInjected = true;
}

function ngsBlockArgs(phase, block) {
  const raw = phase === "result" ? block?.call?.argsRaw : block?.argsRaw;
  return ngsParseJson(raw);
}

function ngsBlockResult(phase, block) {
  if (phase !== "result" || !Array.isArray(block?.content)) return null;
  for (const item of block.content) {
    if (item && item.type === "text") {
      const parsed = ngsParseJson(item.text);
      if (parsed) return parsed;
    }
  }
  return null;
}

function ngsFormatCommand(command) {
  return command.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(" ");
}

function ngsFact(label, value, mono) {
  if (value === undefined || value === null || value === "") return null;
  return h("div", { className: "ngs-fact" },
    h("span", { className: "ngs-fact-k" }, label),
    h("span", { className: "ngs-fact-v", title: String(value) }, mono ? h("code", null, String(value)) : String(value)),
  );
}

function ngsStateCell(state) {
  const label = String(state || "unknown");
  return h("span", { className: "ngs-state", "data-state": label },
    h("span", { className: "ngs-dot" }),
    label,
  );
}

function NgsExecutionPanel(model) {
  const execution = model.execution;
  if (!execution.available) {
    return h("div", { className: "ngs-panel" },
      h("div", { className: "ngs-panel-head" }, "Process activity"),
      h("div", { className: "ngs-empty" }, execution.reason || "等待工作流运行时产生执行证据…"),
    );
  }
  return h("div", { className: "ngs-panel" },
    h("div", { className: "ngs-panel-head" }, "Process activity"),
    h("dl", { className: "ngs-dl" },
      h("div", null, h("dt", null, "Observed progress"), h("dd", null, execution.progressText)),
      h("div", null, h("dt", null, "Latest observed"), h("dd", { title: execution.latestProcess }, execution.latestProcess)),
      h("div", null, h("dt", null, "Task attempts"), h("dd", null, String(execution.attemptsTotal))),
    ),
    execution.processes.length
      ? h("ol", { className: "ngs-rail", "aria-label": "运行时发现的 process" },
          execution.processes.map((process) => {
            const counts = process.counts || {};
            const state = counts.running ? "running" : counts.failed ? "failed" : counts.completed || counts.cached ? "completed" : "queued";
            return h("li", { key: process.name, "data-state": state, title: process.name },
              h("span", { className: "ngs-dot" }),
              h("span", null, process.label || process.name),
            );
          }),
        )
      : null,
    execution.rows.length
      ? h("div", { className: "ngs-table-wrap" },
          h("table", { className: "ngs-table" },
            h("thead", null, h("tr", null,
              h("th", { scope: "col" }, "Process"),
              h("th", { scope: "col" }, "Sample / shard"),
              h("th", { scope: "col" }, "Duration"),
              h("th", { scope: "col" }, "Peak memory"),
              h("th", { scope: "col" }, "Status"),
            )),
            h("tbody", null, execution.rows.map((row) =>
              h("tr", { key: row.key },
                h("th", { scope: "row", title: row.process }, row.process),
                h("td", { title: row.sampleOrShard }, row.sampleOrShard),
                h("td", null, row.duration),
                h("td", null, row.peakMemory),
                h("td", null, ngsStateCell(row.state)),
              ))),
          ),
        )
      : h("div", { className: "ngs-empty" }, "执行证据已可读，但还没有完整任务记录（日志尚未 flush）。"),
    execution.recordCount
      ? h("details", { className: "ngs-details" },
          h("summary", null, "Execution evidence"),
          h("div", { className: "ngs-sub" }, `${execution.engine || "engine"} · ${execution.coverage || "native log"}`),
          execution.evidencePath ? h("div", { className: "ngs-sub" }, h("code", null, execution.evidencePath)) : null,
          h("div", { className: "ngs-sub" }, `records: ${execution.recordCount}${execution.attemptsTruncated ? "（attempts 已截断）" : ""}`),
        )
      : null,
  );
}

function NgsPlanView(model) {
  return h(React.Fragment, null,
    model.blockers.length
      ? h("ul", { className: "ngs-blockers" }, model.blockers.map((b, i) => h("li", { key: i }, b)))
      : h("div", { className: "ngs-facts" },
          ngsFact("Compute target", model.target, true),
          ngsFact("工作目录", model.cwd, true),
          ngsFact("引擎", model.engine || "snakemake"),
          ngsFact("超时", model.timeoutMinutes ? `${model.timeoutMinutes} 分钟` : null),
          ngsFact("Plan checksum", model.checksum, true),
        ),
    model.command.length
      ? h("details", { className: "ngs-details" },
          h("summary", null, "Exact command"),
          h("pre", { className: "ngs-pre" }, ngsFormatCommand(model.command)),
        )
      : null,
    h("div", { className: "ngs-footer" },
      model.blockers.length
        ? "计划已阻断：先让 agent 处理上面的 blocker，再创建新计划。"
        : "只读 · 本卡不能授权或启动执行；下一步让 agent 调用 ngs_run（原生审批）按此计划精确启动。",
    ),
  );
}

function NgsRunView(model) {
  const execution = model.execution;
  return h(React.Fragment, null,
    h("div", { className: "ngs-facts" },
      ngsFact("Compute target", model.target, true),
      ngsFact("Latest", model.latest || (model.logTail ? "" : "等待进程输出…")),
      model.returncode !== null ? ngsFact("Return code", String(model.returncode)) : null,
      model.runDir ? ngsFact("Run directory", model.runDir, true) : null,
    ),
    model.warnings.length
      ? h("div", { className: "ngs-warn" }, model.warnings.join("；"))
      : null,
    model.failureSummary ? h("div", { className: "ngs-error" }, `失败：${model.failureSummary}`) : null,
    NgsExecutionPanel(model),
    h("details", { className: "ngs-details" },
      h("summary", null, "Live execution record"),
      h("dl", { className: "ngs-dl" },
        h("div", null, h("dt", null, "Registry ID"), h("dd", null, h("code", null, model.runId || "—"))),
        h("div", null, h("dt", null, "PID"), h("dd", null, model.pid ? String(model.pid) : "未记录")),
        h("div", null, h("dt", null, "Started"), h("dd", null, model.startedAt || "—")),
      ),
      model.command.length
        ? h(React.Fragment, null,
            h("div", { className: "ngs-panel-head" }, "Approved command"),
            h("pre", { className: "ngs-pre" }, ngsFormatCommand(model.command)),
          )
        : null,
      model.logTail
        ? h(React.Fragment, null,
            h("div", { className: "ngs-panel-head" }, "Log tail"),
            h("pre", { className: "ngs-pre" }, model.logTail),
          )
        : null,
    ),
    h("div", { className: "ngs-footer" },
      execution.available ? "只读运行监控 · 每 2.5s 刷新；终态后停止轮询。" : "只读运行监控 · 等待执行证据。",
    ),
  );
}

function NgsCard(props) {
  const phase = props.phase;
  const block = props.block;
  const args = React.useMemo(() => ngsBlockArgs(phase, block), [phase, block]);
  const result = React.useMemo(() => ngsBlockResult(phase, block), [phase, block]);
  const base = React.useMemo(() => ngsBuildModel(args, result, phase), [args, result, phase]);
  const [polled, setPolled] = React.useState(null);
  const view = React.useMemo(() => (polled ? ngsMergeRun(base, polled, args) : base), [base, polled, args]);
  const cwd = props.cwd;

  React.useEffect(() => {
    if (!cwd) return undefined;
    if (view.kind !== "run") return undefined;
    if (view.statusView.terminal) return undefined;
    const runId = view.runId;
    const planId = view.planId;
    if (!runId && !planId) return undefined;
    let disposed = false;
    let timer = null;
    const query = runId
      ? `id=${encodeURIComponent(runId)}`
      : `plan=${encodeURIComponent(planId)}`;
    const url = `/dsh-science/ngs/run?cwd=${encodeURIComponent(cwd)}&${query}`;
    const tick = async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin" });
        if (!res.ok) return;
        const payload = await res.json();
        if (!disposed && payload && payload.ok !== false) setPolled(payload);
      } catch {
        /* 网络抖动：下一轮再试 */
      }
    };
    void tick();
    timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void tick();
    }, 2500);
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
    };
  }, [cwd, view.kind, view.runId, view.planId, view.statusView.terminal]);

  const tone = view.statusView.tone;
  const running = view.status === "running" || view.status === "starting";
  return h("div", {
    className: "ngs-card",
    "data-kind": view.kind,
    "data-tone": tone,
    "data-running": running ? "true" : "false",
    "data-tool": phase === "result" ? (block?.call?.name || "") : (block?.name || ""),
  },
    h("div", { className: "ngs-head" },
      h("span", { className: "ngs-title", title: view.title }, view.title),
      h("span", { className: "ngs-chip", "data-tone": tone },
        h("span", { className: "ngs-dot" }),
        view.statusView.label,
      ),
    ),
    h("div", { className: "ngs-sub" },
      view.id ? h("code", null, view.id) : (phase === "preparing" ? "准备中…" : null),
      view.kind === "run" && view.planId && view.planId !== view.id ? h("span", null, `计划 ${view.planId}`) : null,
    ),
    view.kind === "plan" ? NgsPlanView(view) : NgsRunView(view),
  );
}

/**
 * Client 插件入口：注册两张键控工具卡片（ngs_plan / ngs_run）。
 * @param {object} ctx dsh client root context
 */
function applyNgsCard(ctx) {
  const slots = ctx.get("slots");
  if (!slots) return;
  ngsInjectCss();
  const view = (props) => h(NgsCard, props);
  slots.inject("tool.call.toolview", () => {
    const disposers = [
      slots.register({ name: "tool.call.toolview", key: "ngs_plan" }, view),
      slots.register({ name: "tool.call.toolview", key: "ngs_run" }, view),
    ];
    return () => {
      for (const dispose of disposers) if (typeof dispose === "function") dispose();
    };
  });
}

// 供 test/ngs-run.test.mjs 在不构建 bundle 的情况下校验纯函数契约
const NGS_CARD_TEST_API = { NgsCard, ngsFormatCommand, ngsBlockArgs, ngsBlockResult, applyNgsCard };
// dsh-science 远程主机配置 UI —— Client 源码（正式 client 插件）
// 构建脚本 scripts/build-client-bundle.mjs 会把本文件包装为
// __ModuleLoader__.load({ id, factory }) 格式的 bundle（lib/client.js）。
// 约定：React 与 h(React.createElement) 由构建包装注入，本文件不声明。
// 数据通过 fetch 调用宿主侧 webServer 路由 /dsh-science/remote-hosts/<method>。

// 主题对齐 DSH 设置页：全部使用 shell 提供的 --dsw-alias-* 主题变量
// （dsh-client-ui-theme），暗色/亮色主题自动适配，不再硬编码颜色。
const CSS = `
.rhui{font-size:13px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:12px;padding:4px 2px 16px;max-width:720px}
.rhui-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rhui-title{font-size:16px;font-weight:500;line-height:24px}
.rhui-hint{font-size:12px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,monospace}
.rhui-err{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.rhui-busy{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.rhui-btn{box-sizing:border-box;height:28px;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;background:0 0;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:0 12px;display:inline-flex;align-items:center;justify-content:center}
.rhui-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.rhui-btn:disabled{opacity:.5;cursor:default}
.rhui-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.rhui-btn-danger{color:var(--dsw-alias-state-error-primary)}
.rhui-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.rhui-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.rhui-hostid{font-weight:500;font-size:14px;line-height:22px}
.rhui-badge{font-size:11px;line-height:16px;border-radius:4px;padding:1px 6px;border:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));color:var(--dsw-alias-label-secondary)}
.rhui-badge-local{color:var(--dsw-alias-state-success-primary)}
.rhui-badge-slurm{color:var(--dsw-alias-state-warn-primary)}
.rhui-meta{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.rhui-probe{font-size:12px;color:var(--dsw-alias-label-secondary)}
.rhui-probe-err{font-size:12px;color:var(--dsw-alias-state-error-primary)}
.rhui-detail{font-size:12px;background:var(--dsw-alias-bg-module-platform);border-radius:12px;padding:10px 12px;font-family:ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-all}
.rhui-notes{font-size:12px;white-space:pre-wrap;color:var(--dsw-alias-label-secondary)}
.rhui-field{display:flex;flex-direction:column;gap:4px;margin-top:8px}
.rhui-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.rhui-input{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 8px;font-size:12px;background:0 0;color:var(--dsw-alias-label-primary)}
.rhui-textarea{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:5px 8px;font-size:12px;min-height:64px;resize:vertical;background:0 0;color:var(--dsw-alias-label-primary)}
.rhui-select{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:4px 6px;font-size:12px;background:0 0;color:var(--dsw-alias-label-primary)}
.rhui-sec-title{font-size:14px;font-weight:500;line-height:22px}
.rhui-empty{font-size:12px;color:var(--dsw-alias-label-tertiary);padding:6px 0}
.rhui-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.rhui-save{display:flex;gap:8px;align-items:center;margin-top:6px}
.rhui-count{font-size:11px;padding:0 8px;border-radius:99px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
`

// 调用宿主侧 REST API（webServer 前缀路由）
const api = (method, body) =>
  fetch("/dsh-science/remote-hosts/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  }).then((r) => r.json())

const fmtB = (n) => (!n ? "—" : n >= 1073741824 ? (n / 1073741824).toFixed(1) + " GB" : n >= 1048576 ? (n / 1048576).toFixed(0) + " MB" : n + " B")

function AddForm({ onDone }) {
  const [f, setF] = React.useState({ host: "", alias: "", transport: "ssh", notes: "", scratch: "~/dsh-scratch", port: "", identityFile: "", maxConcurrent: "100", timeoutMinutes: "30", probe: true })
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value })
  const sub = async () => {
    setBusy(true); setErr("")
    const a = { ...f }
    if (!a.port) delete a.port
    if (!a.identityFile) delete a.identityFile
    try {
      const r = await api("add-host", a)
      if (r && r.ok === false) throw new Error(r.error)
      onDone()
    } catch (e) { setErr(String(e.message)); setBusy(false) }
  }
  const F = (k, label, el) => h("div", { className: "rhui-field" }, h("span", { className: "rhui-label" }, label), el(k))
  return h("div", { className: "rhui-card" },
    h("div", { className: "rhui-row" }, h("span", { className: "rhui-hostid" }, "添加主机（Add SSH host）")),
    err ? h("div", { className: "rhui-err", style: { marginTop: 8 } }, err) : null,
    h("div", { className: "rhui-grid2" },
      F("host", "host id（字母数字-_）", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k), placeholder: "bio01" })),
      F("alias", "ssh alias（~/.ssh/config 或 user@host）", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k), placeholder: "dgx21.tun" })),
      F("transport", "传输", (k) => h("select", { className: "rhui-select", value: f[k], onChange: set(k) }, h("option", { value: "ssh" }, "ssh（远程）"), h("option", { value: "local" }, "local（本机演练）"))),
      F("scratch", "scratch 根目录", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k) })),
    ),
    F("notes", "备注（Details 文档：环境激活/分区/约定）", (k) => h("textarea", { className: "rhui-textarea", value: f[k], onChange: set(k) })),
    h("div", { className: "rhui-grid2" },
      F("port", "端口（可选）", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k), placeholder: "22" })),
      F("identityFile", "私钥（可选）", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k), placeholder: "~/.ssh/id_ed25519" })),
      F("maxConcurrent", "并发上限", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k) })),
      F("timeoutMinutes", "默认作业超时(分钟)", (k) => h("input", { className: "rhui-input", value: f[k], onChange: set(k) })),
    ),
    h("div", { className: "rhui-row", style: { marginTop: 8 } },
      h("label", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 12 } }, h("input", { type: "checkbox", checked: f.probe, onChange: set("probe") }), "注册后立即只读探测"),
      h("div", { style: { flex: 1 } }),
      h("button", { className: "rhui-btn", onClick: onDone, disabled: busy }, "取消"),
      h("button", { className: "rhui-btn rhui-btn-primary", disabled: busy || !f.host, onClick: sub }, busy ? "添加中…" : "添加"),
    ),
  )
}

function HostCard({ host, onRefresh, onMsg }) {
  const [open, setOpen] = React.useState(false)
  const [notes, setNotes] = React.useState(host.notes || "")
  const [draft, setDraft] = React.useState({ scratch: host.scratch || "", maxConcurrent: String(host.maxConcurrent ?? ""), timeoutMinutes: String(host.timeoutMinutes ?? "") })
  const [busy, setBusy] = React.useState("")
  const p = host.probe || {}
  const gpus = (Array.isArray(p.gpus) ? p.gpus : []).filter((g) => g !== "none")
  const act = async (label, fn) => {
    setBusy(label)
    try { const r = await fn(); if (r && r.ok === false) onMsg(r.error); await onRefresh() }
    catch (e) { onMsg(String(e.message)) } finally { setBusy("") }
  }
  return h("div", { className: "rhui-card" },
    h("div", { className: "rhui-row" },
      h("span", { className: "rhui-hostid" }, host.id),
      h("span", { className: "rhui-badge" + (host.transport === "local" ? " rhui-badge-local" : "") }, host.transport === "local" ? "local" : "ssh"),
      p.sbatch ? h("span", { className: "rhui-badge rhui-badge-slurm" }, "slurm") : null,
      p.conda ? h("span", { className: "rhui-badge" }, "conda") : null,
      h("span", { className: "rhui-meta" }, host.alias ? "alias=" + host.alias : ""),
      h("div", { style: { flex: 1 } }),
      busy ? h("span", { className: "rhui-busy" }, busy) : null,
      h("button", { className: "rhui-btn", disabled: !!busy, onClick: () => act("探测中…", () => api("probe-host", { host: host.id })) }, "重新探测"),
      h("button", { className: "rhui-btn", disabled: !!busy, onClick: () => setOpen(!open) }, open ? "收起" : "详情/编辑"),
      h("button", { className: "rhui-btn rhui-btn-danger", disabled: !!busy, onClick: () => { if (confirm("确认移除主机 " + host.id + "？")) act("移除中…", () => api("remove-host", { host: host.id })) } }, "移除"),
    ),
    host.notes ? h("div", { className: "rhui-notes" }, host.notes) : null,
    h("div", { className: "rhui-probe", style: { marginTop: 4 } },
      (p.os ? p.os + " ｜ CPU " + p.cpus + " ｜ 内存 " + fmtB(p.memBytes) : "") + (gpus.length ? " ｜ GPU " + gpus.join("; ") : "") + (p.slurmVersion ? " ｜ SLURM " + p.slurmVersion : "") + (host.probedAt ? " ｜ 探测于 " + host.probedAt.slice(0, 19).replace("T", " ") : " ｜ 未探测"),
    ),
    host.probeError ? h("div", { className: "rhui-probe-err" }, "探测失败：" + host.probeError) : null,
    open ? h("div", { style: { marginTop: 8 } },
      h("div", { className: "rhui-sec-title" }, "备注（Details 文档）"),
      h("textarea", { className: "rhui-textarea", value: notes, onChange: (e) => setNotes(e.target.value), style: { marginTop: 4 } }),
      h("div", { className: "rhui-save" }, h("button", { className: "rhui-btn", disabled: !!busy || notes === (host.notes || ""), onClick: () => act("保存备注…", () => api("update-host", { host: host.id, patch: { notes } })) }, "保存备注")),
      h("div", { className: "rhui-sec-title", style: { marginTop: 10 } }, "运行设置"),
      h("div", { className: "rhui-grid2" },
        h("div", { className: "rhui-field" }, h("span", { className: "rhui-label" }, "scratch"), h("input", { className: "rhui-input", value: draft.scratch, onChange: (e) => setDraft({ ...draft, scratch: e.target.value }) })),
        h("div", { className: "rhui-field" }, h("span", { className: "rhui-label" }, "并发上限"), h("input", { className: "rhui-input", value: draft.maxConcurrent, onChange: (e) => setDraft({ ...draft, maxConcurrent: e.target.value }) })),
        h("div", { className: "rhui-field" }, h("span", { className: "rhui-label" }, "作业超时(分钟)"), h("input", { className: "rhui-input", value: draft.timeoutMinutes, onChange: (e) => setDraft({ ...draft, timeoutMinutes: e.target.value }) })),
      ),
      h("div", { className: "rhui-save" }, h("button", { className: "rhui-btn", disabled: !!busy, onClick: () => act("保存设置…", () => api("update-host", { host: host.id, patch: draft })) }, "保存设置")),
      h("div", { className: "rhui-sec-title", style: { marginTop: 10 } }, "配置与探测（JSON）"),
      h("div", { className: "rhui-detail" }, JSON.stringify(host, null, 2)),
    ) : null,
  )
}

function ProjectSection() {
  const [root, setRoot] = React.useState("")
  const [info, setInfo] = React.useState(null)
  const [busy, setBusy] = React.useState("")
  const [msg, setMsg] = React.useState("")
  const load = async (path) => {
    if (!path) { setInfo(null); setMsg(""); return }
    setBusy("读取项目数据…"); setMsg("")
    try {
      const r = await api("project-info", { root: path })
      if (r && r.ok === false) throw new Error(r.error)
      setInfo(r)
      setMsg(r.allowlistFile ? "白名单：" + r.allowlistFile + " ｜ 作业：" + r.jobsFile : "未找到项目数据（.dsh/remotes/ 不存在）")
    } catch (e) { setMsg(String(e.message)) } finally { setBusy("") }
  }
  const revoke = async (hid) => {
    if (!info || !root) return
    setBusy("撤销中…")
    try {
      const r = await api("revoke", { root, host: hid })
      if (r && r.ok === false) setMsg(r.error)
      else { setMsg("已撤销 " + hid + " 在本项目的授权"); await load(root) }
    } catch (e) { setMsg(String(e.message)) } finally { setBusy("") }
  }
  const stColor = { running: "var(--dsw-alias-brand-primary)", succeeded: "var(--dsw-alias-state-success-primary)", failed: "var(--dsw-alias-state-error-primary)", killed: "var(--dsw-alias-state-warn-primary)", submitted: "var(--dsw-alias-state-warn-primary)", unknown: "var(--dsw-alias-label-tertiary)" }
  return h("div", { className: "rhui-card" },
    h("div", { className: "rhui-sec-title" }, "项目访问白名单与作业（按 project 隔离）"),
    h("div", { className: "rhui-row", style: { marginTop: 6 } },
      h("input", { className: "rhui-input", style: { flex: 1 }, value: root, onChange: (e) => setRoot(e.target.value), placeholder: "项目根目录（如 /Users/me/projA），留空跳过" }),
      h("button", { className: "rhui-btn", disabled: !!busy || !root, onClick: () => load(root) }, "加载"),
    ),
    msg ? h("div", { className: "rhui-meta", style: { marginTop: 4 } }, msg) : null,
    info ? h("div", { style: { marginTop: 8 } },
      h("div", { className: "rhui-label" }, "白名单（" + info.allowlist.length + "）"),
      info.allowlist.length === 0 ? h("div", { className: "rhui-empty" }, "暂无授权主机——首次使用主机会弹审批自动加入") :
        info.allowlist.map((x) => h("div", { className: "rhui-row", key: x.host, style: { marginTop: 4 } },
          h("span", { className: "rhui-hostid", style: { fontSize: 12 } }, x.host),
          h("span", { className: "rhui-meta" }, "授权于 " + (x.grantedAt || "").slice(0, 19).replace("T", " ") + (x.note ? " ｜ " + x.note : "")),
          h("div", { style: { flex: 1 } }),
          h("button", { className: "rhui-btn rhui-btn-danger", disabled: !!busy, onClick: () => revoke(x.host) }, "撤销"),
        )),
      h("div", { className: "rhui-label", style: { marginTop: 8 } }, "作业（最近 " + info.jobs.length + "）"),
      h("div", { className: "rhui-row", style: { marginTop: 4 } },
        Object.keys(info.counts).length === 0 ? h("span", { className: "rhui-empty" }, "暂无作业") :
          Object.entries(info.counts).map(([s, n]) => h("span", { className: "rhui-count", style: { color: stColor[s] || "#555" } }, s + ": " + n)),
      ),
      info.jobs.length ? h("div", { className: "rhui-detail" }, info.jobs.map((j) => j.id + " [" + j.state + "] " + j.title + "（" + j.host + (j.exitCode != null ? ", exit=" + j.exitCode : "") + "）").join("\n")) : null,
    ) : null,
  )
}

function Page() {
  const [cfg, setCfg] = React.useState(null)
  const [hosts, setHosts] = React.useState(null)
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState("")
  const [addOpen, setAddOpen] = React.useState(false)
  const refresh = React.useCallback(async () => {
    setBusy("加载中…"); setError("")
    try {
      const [c, hh] = await Promise.all([api("config"), api("list")])
      if (c && c.ok === false) throw new Error(c.error)
      if (hh && hh.ok === false) throw new Error(hh.error)
      setCfg(c); setHosts((hh && hh.hosts) || [])
    } catch (e) { setError(String(e.message)) } finally { setBusy("") }
  }, [])
  React.useEffect(() => { refresh() }, [refresh])
  return h("div", { className: "rhui" },
    h("div", { className: "rhui-head" },
      h("span", { className: "rhui-title" }, "远程主机（Remote Hosts）"),
      h("span", { className: "rhui-meta" }, "共 " + (hosts ? hosts.length : "…") + " 台"),
      busy ? h("span", { className: "rhui-busy" }, busy) : null,
      h("div", { style: { flex: 1 } }),
      h("button", { className: "rhui-btn", disabled: !!busy, onClick: refresh }, "刷新"),
      h("button", { className: "rhui-btn rhui-btn-primary", disabled: !!busy, onClick: () => setAddOpen(true) }, "＋ 添加主机"),
    ),
    cfg && cfg.hostsFile ? h("div", { className: "rhui-hint" }, "主机注册表：" + cfg.hostsFile + "（全机共享；白名单/作业按项目存于各项目 .dsh/remotes/）") : null,
    error ? h("div", { className: "rhui-err" }, error) : null,
    addOpen ? h(AddForm, { onDone: () => { setAddOpen(false); refresh() } }) : null,
    hosts === null ? h("div", { className: "rhui-empty" }, "加载中…") :
      hosts.length === 0 ? h("div", { className: "rhui-empty" }, "暂无主机。点“添加主机”注册。") :
        hosts.map((x) => h(HostCard, { key: x.id, host: x, onRefresh: refresh, onMsg: setError })),
    h(ProjectSection, null),
  )
}

function apply(ctx) {
  // 侧栏增强（Codex 式置顶项目 / 右键菜单 / 悬停信息）走 DOM 层，不依赖 slots：
  // DSH 的 `sidebar.workspaces` 是 single slot，原生浏览区已占用，插件无法再注册。
  applySidebar(ctx)
  // 「找到项目」：侧栏「更多」下方注入一行动作，定位当前会话在左栏的下一处出现位置并高亮。
  // DOM 注入在 find-session.js，定位/展开/高亮逻辑在 sidebar.js（sbFindSessionApi）。
  applyFindSession(ctx)
  const slots = ctx.get("slots")
  if (slots === undefined) return
  // 注入样式（data-plugin 标签会被 client-modules 认领，随插件清理）
  const tagId = "dsh-science/remote-hosts-ui.css"
  if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=\"" + tagId + "\"]") === null) {
    const tag = document.createElement("style")
    tag.dataset.plugin = "dsh-science"
    tag.dataset.pluginCss = tagId
    tag.textContent = CSS
    document.head.appendChild(tag)
  }
  slots.inject("settings.section", () => slots.register(
    { name: "settings.section", id: "remote-hosts", order: 5, label: "远程主机" },
    (props) => h(Page, null),
  ))
  // 科研工作台面板（多项目分类/状态管理），来自同一 bundle 的 workbench.js（拼接注入）
  applyWorkbench(ctx)
  // 技术路线图画布（节点/关系/版本管理），来自同一 bundle 的 roadmap.js（拼接注入）
  applyRoadmap(ctx)
  // 「题外话」：Turn 便签 + 选区浮标 + 输入框入口（aside.js），左栏 session 下折叠树（aside-tree.js）
  applyAside(ctx)
  applyAsideTree(ctx)
  applyAsidePanel(ctx)
  // NGS 运行卡片：tool.call.toolview 键控视图（ngs_plan / ngs_run），运行中轮询
  // /dsh-science/ngs/run（engines/ngs-run-ui.mjs），数据模型见 ngs-model.js
  applyNgsCard(ctx)
  // 全局搜索：⌘⇧K 浮层（shell.overlay）+ 侧栏「全局搜索」行，来自 global-search.js
  applyGlobalSearch(ctx)
}

// 构建脚本会把 `module.exports = plugin` 追加到包装末尾（factory 内导出）。
const plugin = { name: "remote-hosts-ui", inject: ["slots"], apply }
// 侧栏增强的纯函数（无 DOM）暴露给 Node 侧单测：test/sidebar-client.test.mjs
plugin._sidebarTest = sbTest
// 「题外话」的纯函数/契约（无 DOM），供 test/aside.test.mjs 复用
plugin._asideTest = asTest
// 「找到项目」头部按钮的槽位契约（无 DOM），供 test/sidebar-client.test.mjs 复用
plugin._findSessionTest = findSessionTest
// 全局搜索的纯函数与契约（无 DOM），供 test/global-search.test.mjs 复用
plugin._globalSearchTest = gsTest
		//#endregion
		module.exports = plugin;
		return module.exports;
	}
});
