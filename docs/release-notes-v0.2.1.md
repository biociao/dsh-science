# dsh-science v0.2.1 发布说明

> 对比 **v0.2.0**（npm 与仓库的上一版）。`0.3.0` / `0.3.1` / `0.4.0` / `0.5.0` 是开发
> 过程中用过的版本号，从未单独打 tag 或发布；这一批内容全部并入本版本，所以 npm 上是
> 从 `0.2.0` 直接升到 `0.2.1`。文末「附：开发版本号对照」列出它们的归属。
>
> 一句话：v0.2.1 把 dsh-science 从「单会话科研循环」变成「**多项目管理 + 可视化路线图 +
> 长任务/旁支协作 + 可分享报告**」的形态 —— v0.2.0 之后新增 16 个宿主引擎与 6 个浏览器内
> 视图/面板（科研工作台设置页、技术路线图视图、题外话便签与左栏树、题外话右栏面板、
> NGS 运行卡片、全局搜索浮层）、1 个并列 agent 模式（Biomni）、1 个把结构化状态编译成
> Quarto 多页网站的报告引擎，并把侧栏、路线图、NGS 运行做成了「有闸门、可定位、可回溯」
> 的形态。

## 亮点

- **科研工作台**（多项目分类 + 状态追踪）：一个「伞形」视图汇总工作区里所有科研项目的
  分类元数据与实时状态，解决「项目一多就管不过来」。
- **技术路线图 + 质量闸门**：issue board → 带类型的节点/边画布；新增 `roadmap_validate`
  三档质量闸门（19 个诊断码），AI 生成从「一次成图」升级为「生成 → 校验 → 回灌修复
  （≤2 轮）→ 0 error 才通过」。
- **NGS 运行卡片**：对标 Codex NGS Analysis Workbench 的「计划 → 原生审批 → 执行监控」，
  `ngs_plan` 冻结不可变计划（plan_id + sha256），`ngs_run` 是唯一执行入口，`ngs_observe`
  把 Snakemake 原生日志解析成引擎中立的 `ExecutionObservation`，对话内卡片每 2.5s 轮询。
- **题外话（Aside）**：回合下便签 + 选区浮标 + 左栏折叠树 + **右侧栏旁支面板**
  （会话菜单 / ⌘⇧S / 临时-保留生命周期）；旁路 LLM 调用不写主会话、不进模型上下文。
- **Codex 式侧栏**：置顶 → 工作区 → 最近三段、编辑项目（改名 / 换绑定目录）、「找到项目」
  定位、三行标题吸顶常驻；并接管 DSH 0.2.2 的外壳滚动视口，只留中段一个滚动条。
- **全局搜索**：⌘⇧K 命令面板，实时筛**项目 / 会话 / 会话内容 / 题外话主题**，回车直接
  定位到侧栏行、会话或锚定轮次；纯客户端实现，刷新页面即生效。
- **项目报告（Quarto）**：`report_plan` / `report_build` / `report_status` 把研究清单、
  工件溯源、评审、路线图与运行记录**编译**成 `reports/` 下的多页 qmd 项目并渲染
  `_site/` HTML；只读、不臆造、人手写摘要永不覆盖。
- **Biomni 模式**：与「科学模式」并列的通用生物医学 agent（检索增强规划 + 代码优先执行
  + 反思自批判），4 个引擎 + 10 个工具 + 独立 preset。
- **修复**：0.2.1-rc.3 下「科学模式 / Biomni 模式」完全无法对话（`{{cwd}}` 严格插值）、
  题外话每轮「模型没有返回内容」（网关会话头 + 失败终态被丢弃）、置顶首次点击不生效、
  侧栏中段无法滚动、左栏题外话树不显示等。

---

## 一、科研工作台（Research Workbench）

工具：`research_workbench` / `research_project_list` / `research_project_show` /
`research_project_register` / `research_project_classify`（5 个）；宿主 REST 路由
`/dsh-science/workbench/*`（`engines/workbench-ui.mjs`）+ 设置页「科研工作台」。

- **注册表**：`<工作台根>/.dsh/workbench.json` 保存分类元数据（分类 / 标签 / 优先级 /
  生命周期状态 / 备注），原子写 + 文件锁。
- **发现**：扫描工作台根的直接子目录里含 `research-manifest.json` 的项目；缺 manifest 的
  登记项保留但标记 `hasManifest: false`；路径必须落在工作台根内（`ERR_PATH`）。
- **实时状态**：聚合每个项目的循环阶段 / 迭代、假设与实验状态分布、工件数、待处理评审
  （needs-work / refuted）、远程作业状态分布、最近活跃 —— 只读，不写回项目。
- **两种状态别混**：注册表的生命周期状态（active / paused / finished / archived）≠
  `research-manifest.json` 的 `project.status`；前者缺省由清单推导（concluded → finished）。
- 详见 [workbench.md](workbench.md)。

## 二、技术路线图：画布 + 质量闸门

会话顶部新增「技术路线图」视图（与「会话」「轨迹」并列，按项目共享一份
`<项目根>/.dsh/roadmap.json`）。工具 11 个：`roadmap_init` / `roadmap_show` /
`roadmap_validate` / `roadmap_node_add` / `roadmap_node_update` / `roadmap_node_history` /
`roadmap_node_revert` / `roadmap_link` / `roadmap_apply` / `roadmap_layout` / `roadmap_render`。

**画布能力**：节点可自定义颜色 / 形状 / 泳道 / 坐标尺寸，并带 `inputs / outputs / tool /
command` **IO 契约**（下游 inputs 与上游 outputs 同名即自动成为该产物的传递边）；边分
`serial / parallel / feedback / loop` 四种；拖拽、滚轮缩放（光标锚点）、适应窗口、多选
整体移动；自动布局三样式（紧凑蛇形 / 横向泳道 / 纵向阶段）；每节点独立版本管理（语义
字段变更追加版本、拖拽布局不进版本、回滚是追加式的）；完成进度按 `{done,total,unit}` 或
`{percent}` 从左向右填充节点。

**质量闸门（本版新增）**：`roadmap_validate` 做**确定性诊断**（不调用模型），三档：

| 档位 | `passed` 条件 | 预算 |
|------|---------------|------|
| `draft` 草稿 | 0 error | 不限 |
| `standard` 标准（默认） | 0 error | 24 节点 / 12 层 / 8 泳道 |
| `showcase` 严格 | 0 error **且** 0 warning | 12 节点 / 8 层 / 6 泳道；缺 tool / 缺 IO 升级为 error |

19 个诊断码覆盖：悬空边、重复标题、重复边、自环类型错误、串联成环、孤立节点、无起点、
多起点、产物无生产者 / 无消费者、步骤缺 tool / 缺 IO、进度与状态矛盾、节点/深度/泳道
预算、反馈边方向、输入产物不在上游、空路线图。每条诊断带稳定 `code`、`severity`、
可定位的 `subject`（node / edge / artifact / graph）与可执行 `fix`；画布工具栏有质量徽标，
侧栏「质量」页点一条诊断直接选中对应节点或边。

**AI 生成变成有界修复循环**：生成 → `validate` → 把诊断回灌给模型「只修被点名的问题」→
再校验（`ai.repairRounds`，默认 2，诊断不再减少就停）→ 只保留诊断最少的一版原子落盘；
不达标时 `ai.gate: warn`（默认）落盘最佳草稿并标记 `passed: false`，`ai.gate: block`
拒绝落盘。三条入口（`roadmap_validate` / `/dsh-science/roadmap/validate` / 画布徽标）
共用同一套判定。详见 [roadmap.md](roadmap.md)。

## 三、NGS 运行卡片（对标 Codex NGS Analysis Workbench）

工具 5 个：`ngs_plan` / `ngs_run` / `ngs_observe` / `ngs_cancel` / `ngs_list`。

```text
ngs_plan(display_name=…, target=local|<host id>, cwd=…, snakemake={…}|command=[…],
         timeout_minutes=1440)          # 只读：冻结成不可变计划（plan_id + sha256）
ngs_run(plan_id=…, plan_checksum=…)     # 唯一执行入口：校验 checksum → 原生审批 → 启动
ngs_observe(run_id=…)                   # 协调控制器状态 + 解析执行日志
```

- **计划即契约**：目标机 / 工作目录 / 精确 argv / 输入 / 超时 / 执行观测契约都写进
  `plan.json`，`plan_checksum` 防止审批后计划被篡改；同一计划重复执行默认拒绝
  （`force=true` 才允许）。
- **执行**：本机走 detached 进程，远程走 SSH；运行注册表在 `<项目根>/.dsh/ngs/`。
- **观测**：`engines/ngs-observation.mjs` 把 Snakemake 原生日志解析成
  `ExecutionObservation`（`schema_version=1`，字段与 Codex 逐字一致：counts / progress /
  process 分组 / 逐次 task attempts）；Nextflow 解析器按 engine-neutral schema 预留。
- **卡片**：`tool.call.toolview` 注册 `ngs_plan` / `ngs_run`，运行中每 2.5s 轮询
  `/dsh-science/ngs/run`（标题 + 状态、计算目标 / 最新日志行、Observed progress、
  task 节点 rail、attempts 表），终态停表；卡片与 `ngs_observe` 共用同一份 payload。
- preset-only 安装有工具但无轮询路由（卡片仍显示 `ngs_run` 返回的快照）；bundle 形态
  才有实时刷新。详见 [ngs-run-card.md](ngs-run-card.md)。

## 四、题外话（Aside）

- **入口**：该轮操作行的 💡「题外话」、选中文字后的浮标、会话行菜单「题外话 / 旁支」、
  右栏「题外话」tab、快捷键 `⌘⇧S`。
- **形态**：回合下便签（`turnTail`）+ 左栏可展开的会话级折叠树（点击定位到对应 turn）+
  右侧栏旁支面板（独立 composer、线程 chips 切换、临时 / 保留标签）。
- **隔离**：独立 LLM 调用，答案只存在 sidecar（`$DSH_HOME/dsh-science/aside/<sessionId>.json`），
  **不写主会话 Session log、不进模型上下文**；线程可物理删除。
- **生命周期**：默认 ephemeral（宿主内存，退出即弃）；点「保留」才写 sidecar，避免静默丢失。
- 已知修复：见下文「修复清单」中的题外话两条。详见 [aside.md](aside.md)。

## 五、Codex 式侧栏增强

- **三段布局**：置顶（Pinned，与「工作区」平行、显示在其上，可展开内联会话，默认 5 条 +
  「展开其余 N 个会话」）→ 工作区 → 最近（跨工作区按时间倒序，最多 20 条）。
- **编辑项目**：改名 / 更换绑定目录（可调系统目录选择器），置顶与展开状态随迁移；目标目录
  已被占用则拒绝。
- **找到项目**：左侧栏「更多」正下方一行，连续点击在「置顶 → 工作区 → 最近」之间轮转定位
  并高亮当前会话，必要时自动展开折叠的 section / 项目 / rail 侧栏。
- **滚动与吸顶**：中段共用一个滚动容器；「置顶 / 工作区 / 最近」三行标题吸顶常驻
  （0 / 36 / 72px），吸顶标题不透明铺底；内缩统一走 `--dsh-sidebar-row-padding` 与原生
  「工作区」逐列对齐。
- **0.2.2 外壳视口接管**：检测 `_scrollArea` 后把外壳改成固定列（导航行留在顶部），中段
  成为唯一滚动容器，并在 capture 阶段拦掉 shell 的 scroll handoff —— 修掉「滚轮一会儿滚
  整栏、一会儿只滚列表」和「向下滚导航跟着滚走」。0.2.1 没有该结构时保持旧逻辑。
- 宿主 REST：`/dsh-science/sidebar/*`（置顶读写 + 调系统文件管理器）；数据在
  `$DSH_HOME/dsh-science/sidebar.json`。详见 [sidebar.md](sidebar.md)。

## 六、全局搜索（Global Search）

命令面板式浮层：**⌘⇧K / Ctrl+Shift+K**，或左侧栏「更多」下方、「找到项目」之下的
「全局搜索」行（同一注入点，复用该行样式与 rail 收起行为）。

- **四类结果**：项目（侧栏工作区，含置顶）→ 回车滚到该项目行并脉冲高亮；会话（标题 /
  所属项目 / cwd；排除空白草稿、子代理、已归档）→ 打开并在侧栏定位；会话内容（复用宿主
  `sessions.search` 全文 RPC，命中片段作副标题）→ 打开会话；题外话主题（问题 / 回答 /
  引用 / 所属会话标题）→ 打开所属会话、跳到锚定轮次并展开右侧旁支面板。
- **空查询 = 快速切换**（置顶项目 → 最近活跃项目 / 最近会话 / 最近题外话）；空格分隔的
  多词为 AND；打分前缀 100 > 词边界 80 > 子串 60 > 模糊子序列，字段带权重，同分按最近
  活跃；`Tab` 切范围（全部 / 项目 / 会话 / 题外话），`↑↓` 选择，`Enter` 打开，`Esc` 关闭。
- **零宿主侧改动**：只读浏览器侧已有服务快照 + `/dsh-science/aside/*`，**不新增路由、
  不需重启，刷新页面即可**。⌘K 仍是原生「搜索会话」，键位冲突时降级为只有侧栏入口
  （命令 id `science.search`，可在 设置 → 快捷键 改）。详见 [global-search.md](global-search.md)。

## 七、项目报告（Quarto 多页站点）

科学模式能回答「项目现在处于什么状态」，但这些状态分散在 `research-manifest.json` /
`artifacts/` / `reviews/` / `.dsh/roadmap.json` / `.dsh/ngs/runs.json` 里。报告引擎把
「给人看」变成一次确定性的**只读编译**：数据是唯一事实来源，报告是它的投影。

| 工具 | 作用 |
| --- | --- |
| `report_plan` | 只读预演：页面清单、数据源计数、图片资产、Quarto 可用性、warnings |
| `report_build` | 生成 `reports/`（`_quarto.yml` / `styles.css` / 多页 qmd / `report.json`）并渲染 `_site/` |
| `report_status` | 上次构建信息、站点是否存在、源数据是否在上次构建后变化（stale） |

- **页面**：概览 / 研究问题与循环 / 假设 / 实验 / 工件与溯源 / 评审 / 方法与可复现性 /
  技术路线图（条件页）/ 分析运行（条件页）；HTML 带导航、右侧 TOC、搜索与图片画廊。
- **约束**：零第三方依赖（Quarto 是可选外部工具，`config.quartoPath → QUARTO_BIN →
  QUARTO_PATH → PATH → 常见安装位置` 探测，缺失时仍出 qmd）；不臆造数字；`summary` /
  `conclusion` 参数或 `reports/narrative.md` 优先且永不覆盖；重复构建除 buildId / 时间戳
  外一致并清理已消失页面与旧资产；构建持 `report.json.lock` + tmp+rename；沙箱 `$HOME`
  不可写时用项目内 HOME 重试（`isolateHome`）；命令行里的 `--` / `.` 用字符实体保护。
- **接线**：bundle `cordis.patch.yml` 的 `science-quarto-report` 行 + preset
  `preset/agent.cordis.yml`（引擎行 + persona「项目报告（Quarto）」段）+ 技能
  `science-report` + 文档 [quarto-report.md](quarto-report.md)。
- **示例与自检**：`examples/amr-report/`（合成夹具：3 假设 / 2 实验 / 2 评审 / 版本化工件
  含图 / 路线图）+ `scripts/build-example-report.mjs` 一键重建。详见 [quarto-report.md](quarto-report.md)。

## 八、Biomni 模式

与「科学模式」并列的第二研究本体，复刻 [snap-stanford/Biomni](https://github.com/snap-stanford/Biomni)
与 Science 论文的设计哲学：**检索增强规划 + 代码优先执行 + 反思自批判**。

- 4 个零依赖引擎：`biomni-registry` / `biomni-retriever` / `biomni-plan` / `biomni-reflect`
  （状态在 `.biomni/{registry.json,plan.json,reflect.jsonl}`）。
- 10 个工具：`biomni_resources_list`、`biomni_registry_add|remove|show`、`biomni_retrieve`、
  `biomni_plan_init|update|status`、`biomni_reflect|list`。
- 以「Biomni 模式」preset（`preset-biomni/`）交付，也挂载进 profile bundle。详见
  [biomni-mode.md](biomni-mode.md)。

## 九、修复清单

| # | 现象 | 根因 | 落点 |
|---|------|------|------|
| 1 | 桌面端升到 DSH `0.2.1-rc.3` 后，「科学模式 / Biomni 模式」每次请求都失败：`unknown prompt variable "{{cwd}}"`，会话完全无法对话 | `dsh-system-prompt` 对 `{{name}}` 严格插值，0.2.1-rc.3 不再注册 `{{cwd}}`（只剩 provider / model），人设 prefix 里仍有引用 | 两个 preset 删除全部 `{{cwd}}`；新增 `scripts/preset-prompt-variables.mjs` 策略 + `test/preset-prompt-variables.test.mjs` 独立回归门禁（不依赖 dsh 安装） |
| 2 | 题外话每一轮约 1 秒后显示「（模型没有返回内容）」 | ① 旁路调用没带 `sessionId`，opencode-go 网关缺 `x-opencode-session` 直接 400；② 旧实现只累加 `text-delta`，把 `finish.reason = error` 整个丢弃，真实原因（400 / 鉴权 / 上下文超限）全丢 | `engines/aside.mjs`：每轮带线程级伪 sessionId；检查 `finish.reason` 并把 `failure.code/message` 作为轮次错误返回；`reasoningEffort` 仅在目标模型支持时才转发（避免 `UNSUPPORTED_REASONING_EFFORT` 硬失败） |
| 3 | 置顶项目第一次点击不生效 | 慢返回的 pins 快照覆盖了刚写入的状态 | 读 pins 加 revision 守卫（过期读取直接丢弃）；写操作优先采用宿主返回的权威 pins，旧宿主无返回时本地乐观更新兜底 |
| 4 | 侧栏中段无法滚轮滚动、下方项目被裁切 | 置顶 / 工作区 / 最近各自限高滚动，原生 `regionArea` 的 `overflow:hidden` 覆盖 | 整段共用 `regionArea` 一个滚动容器（`overflow:auto !important`），品牌行 / 新建会话 / 导航 / footer 固定 |
| 5 | 置顶行展开异常、题外话主题点击不跳转 / 定位不准 | 置顶行没挂题外话树；点击路径与 turn 锚点未统一 | 置顶行也挂题外话树；主题点击恢复主对话并定位到 exact turn，补充定位诊断 |
| 6 | 左栏 session 行下的题外话树不显示 | summary 返回值是数组，旧代码按对象解析 | 兼容数组 summary + 注入行锚点 |
| 7 | 画布上看不出来的图结构错误（悬空边 / 成环 / 断链） | 读取时静默丢弃悬空边，其余问题无判定 | 悬空边记到不可枚举的 `doc.invalidEdges` 并由 `roadmap_validate` 报 `RM_DANGLING_EDGE`；新增 19 个诊断码与质量闸门 |
| 8 | 新增客户端源文件里的 `export` 让拼接 bundle 语法错误 | 所有源文件共享同一 factory 作用域 | `scripts/build-client-bundle.mjs` 构建时剥掉行首 `export`（老文件不受影响） |
| 9 | 题外话在推理模型上仍然「回答为空 / 被截断」 | 思考与正文共享同一份 `maxTokens`，旧默认 1600 在思考阶段就被吃光 | `engines/aside.mjs` 默认 `maxAnswerTokens` 1600 → 8000（仍是便签级回答）；把 `cordis.patch.yml` 里的示例配置同步改为 8000 并注明原因 |

## 十、兼容性

- **DSH 版本**：目标 `>=0.2.0-rc.2 <0.3.0`；已在 `0.2.0-rc.2` / `0.2.1` / `0.2.2-rc.2` /
  `0.2.2-rc.3` 上核对，本机日常运行版本为 `0.2.2-rc.5`（npm `latest`，见
  [dsh-0.2-compatibility.md](dsh-0.2-compatibility.md)）。CI 的 bundle/preset 门禁钉在
  `0.2.0-rc.2`，0.2.2 的差异（侧栏外壳视口、`list-agents` 子路径移除）由定向改动与本机
  实跑覆盖。
- **0.2.2 侧栏结构变化**：外壳视口 + 区块 scroll handoff 由插件接管；若未来 DSH 改类名，
  需同步 `sidebar.js` 的 `findShellViewport` 与 `SIDEBAR_CSS` 选择器（找不到锚点时降级为
  原生滚动，不崩）。
- **preset 提示词变量**：只允许 `provider` / `model`；新增任何 `{{...}}` 前先跑
  `node scripts/validate-presets.mjs` 与 `node test/preset-prompt-variables.test.mjs`。
- **NGS 卡片**：轮询路由只在 bundle（profile）形态挂载；preset-only 安装显示快照不自动刷新。

## 十一、测试与发布门禁

`npm test` 全绿（14 个套件/脚本：11 个 `test/*.test.mjs` + `smoke-test` + `biomni-smoke-test`
+ `model-tier`，含 preset 提示词变量门禁与 skill-pack 校验），新增/扩充：

| 套件 | 项数 | 覆盖 |
|------|------|------|
| `test/preset-prompt-variables.test.mjs` | 门禁 | 四个真实文件的提示词变量门禁 + 源清单↔生成补丁一致性 |
| `test/ngs-run.test.mjs` | 53 | 日志解析、计划/校验和、审批边界、真实短进程端到端、REST、构建接线 |
| `test/roadmap.test.mjs` | 232 | 画布/版本/回滚/布局/渲染 + 质量闸门 + AI 修复循环（含 gate=block） |
| `test/sidebar-client.test.mjs` | 86 | 吸顶/视口接管/内缩变量/DOM 注入契约 |
| `test/sidebar-ui.test.mjs` | 65 | 置顶读写、参数校验、平台命令、错误码 |
| `test/aside.test.mjs` | 68 | 线程/便签/树/面板/ephemeral-keep/失败终态翻译 |
| `test/http-guard.test.mjs` | 38 | 同源放行 / 跨站 403 / 桌面端转发 |
| `scripts/smoke-test.mjs` | 241 | 第 11/12/13 节：科研工作台、路线图（含 validate 路由）、侧栏 |
| `scripts/biomni-smoke-test.mjs` | 52 | Biomni 四个引擎 + 10 工具契约 |
| `packages/dsh-model-tier/test/model-tier.test.mjs` | 92 | 路由决策矩阵 + E2E 模型分档 |
| `test/scientific-reviewer.test.mjs` | 32 | 触发判定 / 解析 / 端到端 / 门禁 |
| `test/global-search.test.mjs` | 101 | 打分/多词 AND/范围切换/空查询快速切换/四类结果的定位契约 |
| `test/quarto-report.test.mjs` | 50（本机 57） | 页面与资产清单、stale 检测、锁与原子写、真实多页渲染 + 站内死链扫描 |
| `test/runtime-probe.mjs` | — | 真实 DSH 运行时增加 `ngs_plan` / `ngs_list` 与 `GET /dsh-science/ngs/list` 探针 |

## 十二、升级与安装注意

- 升级后 **重启 DSH**（preset/宿主引擎在 profile 启动时组装），浏览器**硬刷新**以拿到新
  client bundle（侧栏、题外话、路线图、NGS 卡片都在这个 bundle 里）。
- 既有 `research-manifest.json` / `.dsh/roadmap.json` / `sidebar.json` 均向后兼容，无需迁移。
- 无人值守 / CI：NGS 与远程主机两道审批都可在 `cordis.patch.yml` 的引擎 config 里关闭
  （`requireApproval: false`、`requireHostAccess: false`），或调用时显式传 `approve=false`。
- **npm 版本跳号**：`0.2.0` → `0.2.1`（`0.3.x` / `0.4.0` / `0.5.0` 只作为开发期版本号
  存在，从未发布）。升级命令不变，`dsh plugin add dsh-science` 拿到的就是 0.2.1。
- **配套包 `dsh-model-tier` 不随本版本发布**：它是独立维护的配套包，有自己的维护/发布
  流程，本仓库的 release 工作流只发 `dsh-science`。npm 上它仍是 `0.1.0`，而主包依赖
  `^0.1.0`，`dsh plugin add dsh-science` 会正常解析到已发布版本。
  （仓库里 `packages/dsh-model-tier` 的版本号与 `http-guard` 等改动只影响本地构建的
  tarball 内容，不代表 npm 上已有新版本。）
- 发布流程：`feat/* → dev → main`，打 annotated tag（`v0.2.1`）推送即触发 npm publish +
  GitHub Release（CI 校验 tag 与 `package.json` 版本一致）。
- **发布鉴权改为 npm Trusted Publishing（GitHub OIDC）**：仓库不再保存 `NPM_TOKEN`，
  由 `release.yml` 的 `id-token: write` 换一次性发布凭据，npm 自动附 provenance。
  前置条件是在 npm 为 **`dsh-science` 一个包**配一次 Trusted Publisher
  （owner `biociao` / repo `dsh-science` / workflow `release.yml` / environment 留空）。
  这么做也是因为 npm 从 2025-11 起只保留 granular token，且 `Bypass 2FA` 的 token
  预计 2027-01 起不能再直接 publish。

---

## 附：开发版本号对照

| 开发版本号 | 内容 | 状态 |
|------|------|------|
| `0.3.0` | 科研工作台（多项目分类与状态追踪）、Biomni 模式、独立自动评审引擎升级、Codex 式侧栏增强、题外话 | 已并入 `0.2.1` |
| `0.3.1` | 修复 DSH `0.2.1-rc.3` 下 `{{cwd}}` 导致科学模式 / Biomni 模式无法对话 | 已并入 `0.2.1` |
| `0.4.0` | 路线图质量闸门（`roadmap_validate`）、NGS 运行卡片、全局搜索 | 已并入 `0.2.1` |
| `0.5.0` | 项目报告（Quarto 多页站点）、`examples/amr-report` 夹具、`science-report` 技能 | 已并入 `0.2.1` |

仓库没有为这些版本号单独打 tag，也没有单独的 release notes；本文件把它们合并成这一批
能力的说明，最终以 `v0.2.1` 一次发布。
