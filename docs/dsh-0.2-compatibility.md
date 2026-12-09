# DSH 0.2.0-rc.2 兼容性迁移

当前修复与集成验证的目标为 **`@deepseek-ai/dsh@0.2.0-rc.2`**。
依据是本机安装的 DSH 插件源码与隔离 profile 测试；以下命令是复核入口，
不能把静态配置检查或旧版测试通过视为新版运行时已全部通过。

## 接口变化与处理

| 位置 | 升级后的影响 | 本仓库处理 |
| --- | --- | --- |
| preset 注册 | 新版使用 `@deepseek-ai/dsh-agent-preset` 的 `config.plugins` 注册定义，旧 `.agent-presets/` 目录安装方式不再自动发现模式 | 根 bundle 同时声明根补丁与两个 preset 补丁；由 `agent.cordis.yml` 生成声明式配置 |
| preset 引擎解析 | 声明式插件列表需要可从 profile 解析的包名 | 生成器将 `./engines/` 改为 `dsh-science/engines/` 子路径导出；本地安装器再改为所选模式的本地包名 |
| workflow | 旧 `@deepseek-ai/dsh-workflow-worker-thread` 已不在当前 DSH 依赖中 | 两个模式改用 `@deepseek-ai/dsh-workflow-ptc` |
| 模型分档 adapter | 新版通过 adapter 的 `prepareCall` 准备并绑定一次模型调用；旧 adapter 在真实调用时出现 `TypeError: registration.adapter.prepareCall is not a function` | 配套路由包补齐 `prepareCall` 与 `imageRequestPricing`；一次调用绑定模型方案快照，后续调用读取更新后的方案 |
| `/goal` 命令 | 新版 Web profile 禁用了宿主 `command-goal` 行，标准 preset 自行注册 | 科学模式与 Biomni 模式在自己的插件清单注册命令 |
| 发布门禁 | 旧门禁固定在 `0.1.5-rc.1`，单看 boot 无法证明 preset 子插件可挂载和执行 | CI 与发布固定 `0.2.0-rc.2`，并检查真实 preset 挂载、工具执行、workflow 与 HTTP 路由 |

### 0.2.1-rc.3：`{{cwd}}` 提示词变量被移除

`@deepseek-ai/dsh-system-prompt` 的变量插值是**严格模式**：`{{name}}` 必须已注册，
否则整段 system prompt 组装抛 `unknown prompt variable "{{…}}" in section "…"`，
模型请求根本发不出去（会话「能挂载、一说话就炸」）。

- `0.2.0-rc.2` 的 agent loop 注册 `model` 与 `cwd`；
- `0.2.1-rc.3` 起只注册 `provider` 与 `model`，内置 `{{cwd}}` 移除，当前目录改由
  working-directory 服务以 runtime context（`Current working directory: …`）提供。

本仓库此前在科学模式 / Biomni 模式的人设 `prefix` 里写了
`working in {{cwd}}` 与「会话绑定在 {{cwd}} 这个工作区」，升级后每次请求都在组装
阶段失败。修复方式：删掉 `{{cwd}}` 引用，改写真「runtime context 里的
Current working directory」；提示词变量策略抽到 `scripts/preset-prompt-variables.mjs`，
`scripts/validate-presets.mjs` 增加提示词变量门禁
（只允许 `provider` / `model`），`test/validate-presets.test.mjs` 覆盖该回归；
`test/preset-prompt-variables.test.mjs` 是不依赖 dsh 安装的独立门禁（解析 preset YAML
的提示词块标量，校验两个源清单 + 两个生成补丁），已进 `npm test`。

`preset/agent.cordis.yml` 和 `preset-biomni/agent.cordis.yml` 是可编辑的源清单。
`preset/cordis.patch.yml` 与 `preset-biomni/cordis.patch.yml` 为生成文件，修改清单后运行：

```bash
node scripts/build-preset-bundles.mjs
node scripts/build-preset-bundles.mjs --check
```

### 0.2.2-rc.2：侧栏滚动改为「外壳视口 + 区块 handoff」

0.2.2 的 `ui-sidebar` 把「插件 / 自动化任务 / 更多」导航行也放进了外壳自己的滚动视口
（`SidebarRoot` 的 `scrollRegion > scrollArea`，`scrollArea` 是 `overflow:hidden auto` 的 grid），
`regionArea` 退化为 grid 区域（`grid-area:4/2`）；`ui-workspace` 的 `WorkspaceBrowser` 把根节点
限高成 `max-height:100cqh`，`listArea` 自成一个滚动容器，并通过 `sidebar.workspaces` 的
`hookContext.useSectionScroller().bindScrollerRef` 与外壳的 `createScrollHandoff` 配合：
向下滚先滚走导航、再滚区块；向上滚先让区块回到顶部、导航再出现。

影响：导航会跟着滚走，页面上同时存在「视口」和「区块列表」两个滚动条（用户看到的就是
「两种滚动模式」）；注入的置顶 / 最近 section 只被外壳视口带着滚，`regionArea` 上的吸顶逻辑
失效。

处理（`client/remote-hosts-ui/src/sidebar.js`）：

- 检测祖先 `_scrollArea`（`findShellViewport`），给它加 `data-dshsci-viewport="1"`：外层改成
  固定 flex 列（`display:flex` + `overflow:hidden`），导航行留在顶部；
- `regionArea` 加 `data-dshsci-region="1"`，成为唯一滚动容器（`flex:1` + `overflow-y:auto`），
  同时取消 `WorkspaceBrowser` 的 `max-height:100cqh` 与 `listArea` 的内部滚动；
- 在视口上用 capture 阶段的 `wheel` 监听拦掉 shell 的 handoff（否则它 `preventDefault` 后只滚
  「视口 + 区块」，中段收不到滚轮）：中段内部的滚轮只 `stopPropagation` 交给浏览器原生滚动，
  固定导航行上的滚轮手动转发给中段；
- 「工作区」标题常驻：工作区根节点在视口模式下改 `display:contents`，把标题的 sticky 包含块
  从「工作区自身那一小段」扩到整个中段——否则工作区折叠（只剩 36px 标题）或内容滚过去之后，
  标题会跟着滚出/被「最近」标题顶掉（用户反馈的「工作区消失」）；「最近」标题相应改钉 `top:72px`，
  叠在「工作区」下方，顶部固定区变成「置顶 0 / 工作区 36 / 最近 72」三行。

兼容：0.2.1 的 `regionArea` 本身就是滚动容器、没有 `_scrollArea`，插件保持旧逻辑；后续 DSH
若改类名，需要同步 `findShellViewport` 与 `SIDEBAR_CSS` 里的选择器。

本机实测：`0.2.2-rc.3` 的 `ui-sidebar` / `ui-workspace` 仍是同一套 `scrollRegion > scrollArea >
panelList + regionArea` 结构（`_scrollArea`、`_regionArea`、`data-sidebar-scrollport` 都在），
插件在 rc.2 / rc.3 上行为一致；DOM 结构由从安装包 `app.asar` 里抽出的真实 shell CSS + 同结构
fixture 复核（导航/置顶/工作区/最近固定，仅中段滚动）。

### 0.2.2：ToolRuntime `execute` 改成批处理入参（影响 verify-* 探针，不影响插件）

`0.2.2-rc.5` 的 `@deepseek-ai/dsh-tools` 把 `ctx.tools.execute` 的入参从「单次调用」
（`{ name, arguments, agent, callId, signal }` → `{ isError, value }`）改成「一批原始调用」
（`{ calls: [{ id, name, arguments }], agent, signal }` → 逐调用结算），内部
`executeToolBatch(input)` 直接读 `input.calls.map`。

- **影响**：本仓库的运行时探针（`test/runtime-probe.mjs`，由 `test/verify-bundle.sh` 与
  `test/verify-preset-install.sh` 拉起）仍用旧形参，因此在 `0.2.2-rc.5` 上会在第一次工具
  调用就抛 `ToolBatchExecutionError`（底层是 `undefined.map`）。CI 与发布门禁钉的是
  `0.2.0-rc.2`，不受影响。
- **不影响插件本体**：`0.2.2-rc.5` 下 bundle 正常挂载、工具正常注册并执行 —— 已在真实
  运行时实跑 `ngs_list`（返回 `{ok:true,count:0}`）与 `report_plan`（返回 8 个页面与数据源
  计数）。探针的双版本兼容（按 `calls` 是否存在分流）留作后续改动，避免在发布前动门禁脚本。
- **0.2.2 还移除了 `@deepseek-ai/dsh-tool-subagent-control/list-agents` 子路径**：两个
  preset 里对应的 `tool-subagent-list-agents` 行已删除（保留会令 presets「never started」，
  0.2.2 下运行时探针的 `preset.broken` 会直接报出来）。

## 从旧版安装迁移

若安装完整 profile bundle，更新到包含本次修复的包或 checkout，再重新执行
`dsh plugin --profile web add <包或本地仓库路径>`。完整 bundle 注册科学模式与 Biomni 模式，
并提供 profile 级引擎、Web 面板及模型分档路由。

只安装一个模式时，在本仓库根目录运行：

```bash
bash scripts/install.sh          # 科学模式，默认 copy
bash scripts/install-biomni.sh   # Biomni 模式，默认 copy
DSH_PROFILE=my-profile bash scripts/install.sh link
```

安装器在 `$DSH_HOME/local-bundles/dsh-science-preset-science/` 或
`$DSH_HOME/local-bundles/dsh-science-preset-biomni/` 创建声明式 bundle，再注册到 profile。
`DSH_HOME` 默认 `~/.dsh`；`DSH_PROFILE` 默认 `web`。
`copy` 复制引擎，`link` 链接引擎目录。配置清单变更后，两种模式都应重新运行安装器。
安装后重启 DSH，在新会话中选择对应 preset。

旧 `.agent-presets/` 中的目录仅是旧版安装遗留；新版注册由 profile bundle 配置决定。
迁移脚本不会删除这些目录。

### 已链接本地仓库，但无法开启模式

`dsh plugin --profile web list` 显示 `dsh-science@link:...` 说明源码已安装，
不代表运行中的服务已加载新配置。DSH 默认 HMR 的 `root: []` 只监视 profile/home
补丁和 profile manifest；已选 bundle 的 `package.json` 新增补丁声明不会自动触发重组，
引擎代码也可能继续使用进程缓存。更新后重启 DSH，再刷新页面。

Web 设置中需开启「显示代码工作视图」才显示模式选择器。新建空白会话后，
在发送第一条消息前选择「科学模式」或「Biomni 模式」；已开始的会话不能切换模式。
完整 bundle 已注册两种模式，无需在同一 profile 重复安装单独 preset bundle。

2026-10-11 在实际本地 web 服务上复核：此前物化组合缺少 `preset-science` 和
`preset-biomni`；通过原生 profile 重载后，真实 `agentPresets/list` API 返回两种模式，
均无 `broken` 诊断，界面模式入口开关已开启。该检查没有创建研究会话或调用商业模型。

## 验证范围

独立逻辑检查继续覆盖 Node 18/20。真实 DSH 集成检查使用 Node 22、隔离的
`DSH_HOME` 与临时工作区，避免改动日常 profile 和研究数据：

```bash
npm test
node scripts/stability-test.mjs
bash test/verify-bundle.sh
bash test/verify-preset-install.sh
bash packages/dsh-model-tier/scripts/test-model-tier.sh
```

`npm test` 覆盖引擎逻辑、模型分档、科学评审与 preset 配置一致性；schema 校验在本地
找不到 DSH 时可以跳过。`test/verify-bundle.sh` 强制使用真实 schema，并安装打包后的
插件，启动隔离 profile，等待运行时探针提供成功结果。
探针检查两个模式的挂载、科研/Biomni 工具执行、workflow 与宿主 HTTP 路由。
单独 preset 安装测试覆盖 copy/link、重装、包导出与再次运行；独立模型路由测试用内存 mock
验证主请求和标题请求，无需用户凭据或商业模型调用。

该验证范围覆盖插件接口与本地执行链路；真实商业模型服务的认证、远程 SSH/SLURM
作业及浏览器交互仍需按各自环境验证。

## 本次实测结果（2026-10-10）

本机 Node `22.21.1`、DSH `0.2.0-rc.2`：逻辑测试 365 项、稳定性测试 25 项、
真实 schema 检查 98 项及 2 项校验器失败路径回归均通过。
完整发布包、单独 preset 的 copy/link 初装与重装、独立模型路由 bundle 集成验证均通过。
集成测试只写临时目录，模型由本地 mock 响应。浏览器交互、真实模型供应商及 SSH/SLURM
尚未纳入本次验收；CI 配置已更新，远端运行结果须在提交后确认。

`patch-session-isolation.mjs status` 能识别新版客户端中的原表达式，现有补丁脚本仍适用；
当前本机新版本尚未应用该 guard。本次只检查状态，没有修改全局 DSH 安装文件。
