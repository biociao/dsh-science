# 全局搜索（Global Search）

> 一句话：**全局搜索**是一个随处可开的命令面板式浮层（**⌘⇧K / Ctrl+Shift+K**，或左侧栏「更多」下方的「全局搜索」行），
> 输入即筛 **项目 / 会话 / 会话内容 / 题外话主题**，回车直接**定位**到目标：
> 项目 → 左侧栏滚到该项目行并高亮；会话 → 打开并在侧栏定位；题外话 → 打开所属会话、跳到对应轮次并展开右侧旁支面板。
> 纯客户端实现（`client/remote-hosts-ui/src/global-search.js`），**不新增宿主路由、不需重启，刷新页面即可**。

## 入口

| 入口 | 说明 |
| --- | --- |
| 快捷键 | ⌘⇧K（macOS）/ Ctrl+Shift+K（其它）。⌘K 是原生「搜索会话」的默认键位（`dsh-client-ui-workspace` 的 `session.search`），全局搜索只用 ⌘⇧K；注册时若与其它命令的默认键位冲突会抛错，此时自动降级为只有侧栏入口（控制台一条 warn，不影响其它功能）。键位可在 设置 → 快捷键 里改（命令 id `science.search`）。 |
| 侧栏行 | 左侧栏「更多」正下方、「找到项目」之下的「全局搜索」一行（DOM 注入到 `panelList` 末尾，复用「找到项目」行的样式与 rail 收起行为；右侧显示快捷键提示）。 |

## 结果分组与动作

| 分组 | 匹配字段 | 回车动作 | 条数上限 |
| --- | --- | --- | --- |
| 项目 | 工作区标题、路径（置顶项目带「已置顶」徽标与当前会话数） | 左侧栏滚到该项目行 + 脉冲高亮（自动展开收起的侧栏 / 清掉「搜索会话」视图 / 展开「工作区」section 与路径祖先分组；toast「已定位到项目「X」」） | 6 |
| 会话 | 会话标题、所属项目、cwd（排除空白草稿 / 子代理 / 已归档） | 打开该会话（`uiWorkspace.openSession`），并在左侧栏定位高亮（定位失败不打扰） | 8 |
| 会话内容 | 宿主全文检索 `sessions.search(query, signal)`（与原生「搜索会话」同一 RPC），命中片段显示在副标题；标题已命中的会话会把片段并到「会话」行 | 打开该会话（内容检索只给片段、不给事件位置，所以不跳到具体消息） | 6（宿主上限 20） |
| 题外话主题 | 线程的问题、回答、引用、所属会话标题 | 打开所属会话 → 定位到锚定轮次并高亮便签 → 打开右侧旁支面板并选中该线程 | 6 |

- **空查询 = 快速切换**：置顶项目 → 最近活跃项目、最近会话、最近题外话（不触发宿主检索）。
- **多词 AND**：空格分隔的每个词都要命中；总分 = 各词最高分之和。
- **打分**：前缀 100 > 词边界后的子串 80 > 普通子串 60 > 模糊子序列（按顺序命中所有字符，10~40）。字段带权重（会话：标题 1 / 项目 0.5 / cwd 0.4；题外话：问题 1 / 回答与引用 0.6 / 所属会话标题 0.5）。同分按最近活跃 / 最近更新。
- **范围**：`Tab` / `Shift+Tab`（或点顶部 chip）在「全部 / 项目 / 会话 / 题外话」间切换；「会话」范围同时包含标题命中与内容命中。
- **键盘**：`↑↓` 选择、`Enter` 打开、`Esc` 关闭（焦点还给打开前的元素）；鼠标悬停改高亮、点击执行、点遮罩关闭。

## 数据来源（全部是浏览器侧已有能力）

```
ctx.get("workspaces").list.getSnapshot()    项目：items[{workspaceId,path,title,sessionIds}] + archived/pinnedSessionIds
ctx.get("sessions").list.getSnapshot()      会话：ids / byId[{id,displayTitle,title?,cwd?,origin?,running,blank,updatedAt}]
ctx.get("sessions").search(q, signal)       宿主侧会话内容检索 → {items:[{sessionId,snippet}], hasMore}
题外话：asSummary（/dsh-science/aside/summary）+ asStoreFor(id).ensureLoaded()（/dsh-science/aside/list）
```

打开浮层时会刷新题外话 summary 并补载有线程的会话（并发 4，store 自带缓存，重复打开不重复请求）；
summary 变化（新建 / 删除线程）时自动补载。宿主内容检索防抖 220ms、每次查询可取消（`AbortController`），
且只合并**与当前查询一致**的结果，慢结果不会串到下一个查询里。

## 实现要点

- **浮层**注册在 `shell.overlay`（框架级浮层槽，list 类型，新 id 与宿主已有条目并存）：关闭时组件返回 `null`，
  不占位、不拦点击；打开时根节点是遮罩。面板带 `role="dialog" aria-modal="true" data-shortcut-modal="science-search"`，
  这样浮层打开时全局快捷键系统把它识别成 modal（Web/Linux 下自己的 ⌘⇧K 仍可用来关闭，其它命令照常）。
- **定位 / 打开**复用侧栏增强的 `sbFindSessionApi`（`sidebar.js`）：`locateWorkspace(workspaceId)`（新增）、
  `openSession(id)`、`locateNext(id)`、`pinnedIds()`、`notify()`。`locateWorkspace` 与「找到项目」共用同一套
  「展开 rail / 清搜索视图 / 展开祖先分组 / 滚动到中段 / 脉冲高亮」逻辑与重试窗口。
- **题外话定位**复用 `aside-tree.js` 的 `asLocateThread` 与 `aside-panel.js` 的 `asOpenAsidePanel`。
- **侧栏行**经 `find-session.js` 新增的 `findNavRegisterExtra({id, build})` 追加到「找到项目」下方；
  `findNavMount` 保持**幂等**（位置都正确时零 DOM 变更），否则注入节点自己的变更会反复触发 MutationObserver。
- **文案**走宿主 locale 服务（命名空间 `dsh-science.search`，注册 `zh` / `en` 两个基线词典；服务不可用时退回内置 zh）。
- **样式**全部使用 `--dsw-alias-*` 主题变量，亮 / 暗色自动适配。

## 降级与限制

- 宿主内容检索不可用 / 失败：只显示项目 / 会话 / 题外话三组，不报错。
- 已归档会话不进入结果（侧栏默认也隐藏它们）；子代理会话只在「会话内容」里出现（打开但不定位侧栏）。
- 题外话宿主（`science-aside`）未加载：没有「题外话主题」分组，其它不受影响。
- 快捷键冲突 / `shell.overlay` 槽不存在：浮层从侧栏行仍可打开；若槽缺失则无浮层（静默）。
- 内容检索给的是片段而不是事件位置，所以「会话内容」命中只打开会话，不跳到具体消息。

## 启用 / 测试

```bash
node scripts/build-client-bundle.mjs            # 改 src/*.js 后重新生成 lib/client.js
node scripts/build-client-bundle.mjs --check    # 校验 bundle 与源码一致（CI 门禁）
node test/global-search.test.mjs                # 101 项：纯函数 + 挂载契约 + bundle 护栏
```

客户端 bundle 是 profile/bundle 级功能；本功能**没有新增宿主行**，所以改完只需**刷新页面**（不必重启宿主）。
