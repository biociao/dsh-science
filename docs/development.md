# dsh-science 维护与开发指南 —— 当前局限性与开发方向

> 面向仓库维护者。基于 v0.1.0 源码逐项核对（含代码行号引用），
> 按优先级（P0 正确性 → P1 数据质量/工件 → P2 架构/产品/工程化）给出开发路线图。

## 一、当前局限性

### A. 状态一致性与并发（最严重）

1. **共享状态文件无并发保护。** `research-manifest.json` 与 `artifacts/artifacts.json`
   都是"读-改-写"（`saveManifest` research-loop.mjs L92-108；`readJson`/`writeJson`
   artifact-registry.mjs L111-124），无文件锁、无原子 rename、无版本号。
   `parallel-delegation` 技能又恰恰鼓励并行 subagent——并行轨道同时调用
   `research_*` / `artifact_save` 会发生丢失更新（lost update）或半截 JSON。
   目前只能靠"清单更新回主会话串行"的纪律规避，引擎本身不防。
2. **manifest.artifacts 是死字段。** `research-manifest.json` 初始化了
   `artifacts: []`（research-loop.mjs L151），但全文件**只读不写**（仅 L180 仪表盘
   取 length），因此仪表盘"工件（0）"恒为 0；真实的工件索引在
   `artifacts/artifacts.json`（artifact-registry.mjs L265-282）。两套索引不打通：
   循环仪表盘看不到工件，工件也关联不到假设/实验/评审。
3. **ID 分配与 iteration 语义不一致。** 假设 `H{length+1}`（L340）、实验
   `E{length+1}`（L386）、评审 `R{length+1}`（L536）都基于数组长度，删除或并发会
   碰撞/跳号；`m.loop.iteration` 一处被赋值为 `experiments.length`（L422）、另一处
   是 `+1`（L476），同一字段两种语义。
4. **写入非原子。** `saveManifest` 直接 `writeFile`，进程中断会留下损坏的 JSON。

### B. 校验与数据质量

5. **`research_review.verdict` 无枚举校验**（L525 是裸 string；对比 hypothesis
   status、findings conclusion、phase 都有 `enum`）。
6. **假设状态无转移约束**：`proposed` 可直跳 `supported`，不经 `testing`/实验，状态机形同虚设。
7. **循环阶段可任意跳转**：`literature` 可直跳 `concluded`；进入 `manuscript` 无"证据
   充分性"门槛（只有技能文档里的纪律）。
8. **允许空核心问题**跑循环；问题更新只能借道 hypothesis/findings 参数，无
   `research_question` 工具。
9. **评审与假设/实验无联动**：评审结论不自动回写假设状态或实验状态。

### C. 工件系统

10. **全文件哈希整读入内存**：`sha256File` 用 `readFile`（artifact-registry.mjs
    L90-93），对多 GB 测序数据会爆内存/极慢；无流式、无进度、无大小上限。
11. **全量复制、无去重**：v2 与 v1 完全相同也会整份重拷（`fsp.cp` L217/224），无
    hardlink/增量/相同跳过；生信场景成本高。
12. **无版本差异/废弃/校验工具**：没有 `artifact_diff`（对比 v1/v2）、没有
    `artifact_deprecate`（append-only 是特性，但无法在索引标记废弃）、没有
    `artifact_verify`（重算 SHA-256 对比记录）。
13. **溯源信息不足**：environment 只记 platform/arch/node 版本（L237），不含 conda
    env 哈希/包清单；inputs 只记路径不记哈希；`artifact_reproduce` 只输出文字指引，
    不真正校验可复现性。

### D. 引擎实现与架构

14. **双引擎大量重复代码**：`resolveCwd` / `findProjectRoot` / `makeTool` /
    `requireStr` / `optStr` / `asList` 在两个引擎各拷一份；零依赖约束下仍可抽
    `engines/core.mjs` 共享。
15. **工具输出恒为字符串**：`makeTool` 的 `output.schema` 固定 `{type:"string"}`
    （research-loop.mjs L219-221），无结构化 JSON 输出；模型只能解析文本，Web UI
    也无法用卡片渲染结构化状态。
16. **manifest 无 schema 迁移机制**：`schema: 1` 硬编码（L132），未来加字段没有
    migration runner，旧清单会静默缺字段。
17. **错误处理弱**：所有异常被吞成 `错误：{msg}` 字符串（L228），无错误码/类型，
    模型无法程序化区分"参数错 / 状态错 / IO 错"。
18. **无操作日志/审计**：只有 manifest.history（截断 400 字符/条、上限 1000 条），
    无项目级审计日志。
19. **`research_state detail=true` 全量 JSON 入上下文**（L313），无分页/裁剪参数，
    长项目会撑爆上下文。
20. **工具描述与行为不符**：`research_experiment` 描述称"返回…下一步建议"
    （L361），实际只返回 dashboard，无建议。
21. **无项目导入/导出**：跨机迁移只能整目录拷贝，无 `research_export` 报告工具。

### E. 技能与产品面

22. **技能是纯文档**：10 个技能全部是 SKILL.md，无可执行模板/脚本——literature-
    connector 无 fetch+bib 工具链、manuscript-writing 无草稿骨架生成器、
    bioinformatics-toolkit 无真实流水线模板。指导性强、落地弱。
23. **无 CLI**：只有 `init-project.sh` 骨架脚本，没有 `dsh-science` 命令行
    （init/status/export/reproduce）。
24. **无 git 集成**：不自动提交 manifest/工件，无 .gitignore 模板钩子。
25. **多项目/嵌套项目边界**：marker 探测取最近 `.dsh/.git`（research-loop.mjs
    L65-79），嵌套仓库会误判；单 manifest/项目根，无项目名隔离。
26. **领域绑定生信**：目录约定/技能/示例都面向基因组-病原体，其它科研领域复用成本高。
27. **安装脚本 POSIX-only**：install.sh / sync-engines.sh / verify-bundle.sh 都是
    bash；preset 虽已处理 win32 的 bash/pwsh 工具切换，但安装侧没有 Windows 路径。

### F. 测试与发布

28. **仍缺「真实模型会话」端到端**：`smoke-test` 用假 `exec` 对象直调工具；
    `test/runtime-probe.mjs` 已在隔离 profile 里起真实 DSH、调用工具与 HTTP 路由
    （由 `verify-bundle.sh` 第 6 步拉起），但不驱动真实模型的多轮对话，LLM 侧仍是 mock。
29. **大文件与快照测试**：并发 / 锁 / 原子写已由 `scripts/stability-test.mjs` 覆盖
    （并行保存、丢失更新回归、锁超时、死锁 soak、20 轮压力）；仍缺 >1GB 流式哈希与
    manifest 快照测试。
30. **发布已自动化，但无版本推导**：`ci.yml` / `release.yml` 已覆盖测试、bundle-verify、
    pack、npm publish 与 GitHub Release（tag 触发）；发布鉴权走 **npm Trusted Publishing
    （GitHub OIDC）**，不再依赖长期 `NPM_TOKEN`（npm 从 2025-11 起只保留 granular token，
    且 `Bypass 2FA` token 预计 2027-01 起不能再直接 publish）。版本号仍由人工改
    `package.json`，没有 semantic-release 式的提交推导；hub 收录仍是申请草稿
    （docs/hub-application.md）。
31. **dsh 版本兼容**：`package.json` 已声明 `peerDependencies` 范围
    （`>=0.2.0-rc.2 <0.3.0`）；CI 钉版 `0.2.0-rc.2`、`scripts/validate-presets.mjs`
    用真实 dsh 的插件 schema 逐行校验两个 preset 的 config、`verify-bundle.sh` 有
    「boot 未起来即失败」断言 + preset schema 门禁。仍未覆盖：dsh 运行时 API 漂移
    （工具 exec 结构、`ctx.llm.stream` 参数）只在固定版本上验证，没有跨版本矩阵。

## 二、开发方向（按优先级）

### P0 —— 正确性与并发（先修，小改动大收益）

| # | 方向 | 要点 |
|---|------|------|
| 1 | 状态文件原子写 + 轻量锁 | `saveManifest`/`writeJson` 改 tmp+rename；`O_EXCL` lockfile + 超时/陈旧检测（零依赖可行）；或清单乐观版本号 + 冲突报错 |
| 2 | 打通 manifest ↔ artifacts | `research_state` 读时合并 `artifacts/artifacts.json` 展示（零迁移成本）；`artifact_save` 增加 `experiment`/`hypothesis` 关联参数并回写 manifest |
| 3 | ID/iteration 语义统一 + schema 迁移 | id 从"最大现有 id + 1"推导而非 length；iteration 语义二选一并文档化；加 `schema: 2` 与 migration runner（向后兼容 schema:1） |

### P1 —— 数据质量与校验

| # | 方向 | 要点 |
|---|------|------|
| 4 | 结构化工具输出 | `makeTool` 支持 JSON output（`output.schema` 可配对象），新增 `research_report` 返回结构化状态；文本渲染保留兼容 |
| 5 | 校验补齐 | verdict 枚举；假设状态机（proposed→testing→supported/refuted）；阶段跳转 guard（可选配置）；空问题警告/开关 |
| 6 | 错误码化 | 统一错误前缀 `ERR_NOT_INIT / ERR_NOT_FOUND / ERR_VALIDATION / ERR_IO`，模型可程序化分支 |

### P1 —— 工件系统升级

| # | 方向 | 要点 |
|---|------|------|
| 7 | 流式哈希与大文件支持 | `createReadStream` 哈希 + 进度回调 + 文件大小配额（默认值 + 可配置） |
| 8 | 版本智能 | 先哈希再决定是否拷贝（相同跳过）；可选 hardlink；新增 `artifact_diff`（v1/v2 文件与哈希对比） |
| 9 | 可复现性闭环 | `artifact_verify`（重算哈希对比）；`artifact_deprecate`；溯源增强：`envFile` 参数自动记录 conda env 导出摘要、inputs 记录哈希 |

### P2 —— 引擎架构与工具补全

| # | 方向 | 要点 |
|---|------|------|
| 10 | 抽 `engines/core.mjs` | 共享 resolve/makeTool/校验/锁（零依赖不变，同步 smoke-test 的镜像一致性检查） |
| 11 | 工具补全 | `research_question` / `research_export`（Markdown 项目报告）/ `research_timeline` / 实验状态更新（planned→running→concluded 显式工具） |
| 12 | 审计日志 | 项目 `.dsh/science.log`（NDJSON，追加式），与 manifest.history 互补 |

### P2 —— 技能落地与产品化

| # | 方向 | 要点 |
|---|------|------|
| 13 | 技能可执行化 | literature-connector 附 bib 维护脚本；manuscript-writing 附草稿骨架生成器；bioinformatics-toolkit 附真实流水线模板（fastp/kraken2/AMRFinder） |
| 14 | CLI | 单文件 Node CLI：`dsh-science init|status|export|reproduce`，复用引擎模块 |
| 15 | git 集成 | `.gitignore` 模板、可选手动 `research_commit`（提交 manifest+工件+日志） |
| 16 | 领域解耦 | 目录约定/示例抽成 domain pack（life-science 默认，其它领域可换） |

### P2 —— 工程化与发布

| # | 方向 | 要点 |
|---|------|------|
| 17 | 真实 dsh 集成测试 | verify-bundle 扩展：隔离 profile 里起真实会话，跑一遍 research_init→…→artifact_save 断言落盘 |
| 18 | 测试矩阵 | 并发写入测试（并行 artifact_save）、大文件（>1GB 流式）、manifest 快照测试 |
| 19 | CI + 自动发版 | GitHub Actions：PR 跑 smoke+verify；main 打 tag 触发 semantic-release → npm publish |
| 20 | 兼容与社区 | 声明 dsh peer 范围；工具描述英文化（面向 hub/awesome 社区）；提交 hub 收录 |

## 三、建议的落地顺序

```
P0（并发安全 + manifest↔artifacts 打通 + 迁移机制）     → v0.1.1 ✅
P1（结构化输出 + 校验 + 工件流式/差异/校验）            → v0.1.1 ✅
P2（core 抽取 + 工具补全 + 技能可执行化 + CLI）         → v0.2.0（新功能版本）
工程化（CI/集成测试/自动发版/hub 收录）                 → 全程穿插
```

## 四、v0.1.1 修复记录（鲁棒性更新，已落地）

| 类别 | 修复内容 | 落点 |
|------|----------|------|
| A 并发一致性 | 全部状态写操作经 `withFileLock`（O_EXCL + 陈旧回收 + 超时）串行；`writeFileAtomic`（tmp+rename）保证读方永不见半截 JSON | `engines/core.mjs` |
| A 并发一致性 | ID 改为 `nextSeqId`（最大编号+1），并发/删除不再碰撞；`loop.iteration` 统一为"已完成轮次"（仅 nextQuestion 递增） | `engines/research-loop.mjs` |
| A 并发一致性 | manifest schema 升级到 2，v1→v2 迁移（加载时迁移、下次写入持久化、向后兼容） | `engines/research-loop.mjs` |
| A 打通 | `research_state` 实时合并 `artifacts/artifacts.json`（仪表盘不再恒为 0）；`artifact_save` 尽力回写 manifest.artifacts（共用同一 manifest 锁） | 两个引擎 |
| B 校验 | 假设状态机 proposed→testing→supported/refuted/inconclusive（初始状态限 proposed/testing；终态须经 testing 才能改判）；阶段只前进、回退需 `config.allowPhaseRewind`；`verdict` 枚举；空问题警告；评审可终结 testing 假设并关联实验/假设 | `research-loop.mjs` |
| C 工件 | 流式 SHA-256（大文件不爆内存）+ 大小配额 `config.maxFileBytes`；相同内容硬链接去重（失败退化复制）；`artifact_diff`（版本对比）/ `artifact_verify`（重算哈希）/ `artifact_deprecate`（废弃标记）；envFile + inputs 哈希溯源；列表/详情显示废弃与链接来源 | `artifact-registry.mjs` |
| D 架构 | 抽 `engines/core.mjs` 共享核心；错误码化（ERR_*）；`research_state` 支持 historyLimit 裁剪；审计日志 `.science.log`（NDJSON）；`research_report` 结构化 JSON 输出；`artifact_diff`/`artifact_verify` 结构化输出；`research_experiment` 返回下一步建议；未知实验不再产生垃圾目录 | 两个引擎 + core |
| 工程化 | 修复 dsh 加载器不支持 type 数组的 schema 问题（`artifact_diff.from` 移出 properties） | `artifact-registry.mjs` |
| 测试 | `smoke-test.mjs` 重写为 62 项（错误码/状态机/迁移/去重/结构化/审计）；新增 `stability-test.mjs` 25 项（并行保存、同工件丢失更新回归、并行 research_*、锁超时、写读原子性、死锁 soak、20 轮循环压力、结构化契约）；`verify-bundle.sh` 在 dsh 0.1.0-rc.6 上验证通过 | `scripts/` + `test/` |

> 说明：迁移在**加载时**应用、在**下次写入**时持久化到磁盘（避免只读操作产生写副作用）。
> 技能可执行化（方向 13）、CLI（14）、git 集成（15）、领域解耦（16）、CI/自动发版（19）尚未实施，属后续版本。

> 说明：以下 `v0.3.0` / `v0.3.1` / `v0.4.0` / `v0.5.0` 小节是**开发里程碑记录**，这些版本号
> 从未单独打 tag 或发布；它们的内容全部随 `v0.2.1` 一次发布（见
> [release-notes-v0.2.1.md](release-notes-v0.2.1.md)）。保留原编号是为了让提交历史与实现记录对得上。

## v0.3.0：独立自动评审引擎（对齐 Claude Science 的 reviewer agent）

评审从"主 agent 自觉执行的技能流程"升级为 HOST 平面的独立引擎
（`engines/scientific-reviewer.mjs`，仅 bundle 形态挂载，见根 `cordis.patch.yml`）：

- **观察/触发**：`ctx.on("agent/request")` 观察主会话 turn 边界（跳过子代理会话）；
  磁盘快照 diff（`<root>/.reviewer/state.json`）触发——新工件版本 / 假设更新 /
  manuscript 变更，`triggers.minIntervalSec` 防抖。
- **独立评审调用**：引擎只读收集论断与执行记录，用 `config.model` 显式指定的评审模型
  经 `ctx.llm.stream()` 发起调用（不经会话、不经 model-tier）——执行可用小模型、
  评审用强推理模型；缺省回落全局默认模型并 warn。
- **落盘与联动**：复用 research-loop 新导出的 `recordReview`（reviews/Rnn/report.md +
  manifest.reviews + history；supported/refuted/inconclusive 终结 testing 假设）；
  verdict 枚举补 `unverifiable`。
- **回传与门禁**：dashboard 显示「评审（M，待处理 N）」，所有 `research_*` 工具返回尾部
  附待处理评审提醒；`gate: true` 时写 `<root>/.reviewer/gate` 标记，research_findings
  对最新评审 needs-work/refuted 的假设抛 `ERR_REVIEW_GATE`。
- **测试**：`test/scientific-reviewer.test.mjs` 32 项（触发判定/解析/端到端 mock ctx/
  门禁/recordReview 导出）；smoke-test 增加契约与挂载断言；verify-bundle 覆盖新行。

## v0.3.0：科研工作台（多项目分类与状态追踪）

解决「一个项目根 = 一个 research-manifest.json」带来的单项目视角盲区（见上文局限 #25）。
新增 `engines/workbench.mjs`（agent 工具）与 `engines/workbench-ui.mjs`（宿主 webServer
REST API，供 Web 设置页「科研工作台」调用）：

- **注册表**：`<工作台根>/.dsh/workbench.json` 保存分类元数据（分类/标签/优先级/生命周期
  状态/备注），原子写 + 文件锁（复用 core 的 withFileLock / writeJsonAtomic）。
- **发现**：`research_workbench` 扫描工作台根的直接子目录里含 `research-manifest.json` 的
  项目自动收录；注册表 path 即便缺 manifest 也保留（`hasManifest:false`）。项目路径须落在
  工作台根内（`ERR_PATH`，符合工作区隔离）。
- **状态汇总**：读取式聚合每个项目的循环阶段/迭代、假设与实验状态分布、工件总数、
  待处理评审（verdict ∈ needs-work/refuted）、远程作业状态分布（`.dsh/remotes/jobs.json`）、
  最近活跃；生命周期状态由注册表显式设置，否则由清单推导（concluded → finished）。
- **工具**：`research_workbench`（总览，结构化 JSON）/ `research_project_list`（筛选）/
  `research_project_show`（详情）/ `research_project_register`（登记）/ `research_project_classify`
  （分类 patch：category/tags/priority/status/notes/name）。全部结构化输出。
- **Web 面板**：设置页「科研工作台」（`client/remote-hosts-ui/src/workbench.js`，与远程主机页
  共用一个 client bundle——DSH 按包名只解析一个 `exports["./client"]`，故 build-client-bundle.mjs
  改为按序拼接多个 source 文件）。宿主 REST 路由 `/dsh-science/workbench/*`（overview/list/
  classify/register/remove，来源校验见 `engines/http-guard.mjs`）。
- **挂载**：`research-workbench` 进 preset（agent 工具）与 bundle；`workbench-ui` 仅 bundle
  （webServer 宿主）；`sync-engines.sh` 镜像清单加 `workbench.mjs`。
- **测试**：smoke-test 增加「11. 科研工作台」19 项（发现/汇总/分类/列表/详情/校验/路由/
  来源校验：同源放行、跨站 403、桌面端转发放行）；`build-client-bundle.mjs --check` 一致性校验。

## v0.3.1：修复 0.2.1-rc.3 下科学模式 / Biomni 模式无法对话

现象：桌面端升级到 DSH `0.2.1-rc.3` 后，选中「科学模式」的会话每次请求都失败：
`本轮运行失败 unknown prompt variable "{{cwd}}" in section "deployment:persona-prefix";
registered variables: provider, model` —— 会话完全无法对话。

- **根因**：`@deepseek-ai/dsh-system-prompt` 对 `{{name}}` 做严格插值，未注册变量会让
  整段 system prompt 在组装阶段抛错（模型请求发不出去）。`0.2.0-rc.2` 的 agent loop
  注册 `model` + `cwd`；`0.2.1-rc.3` 只注册 `provider` + `model`，内置 `{{cwd}}` 移除
  （当前目录改由 working-directory 服务的 runtime context 提供）。两个 preset 的人设
  `prefix` 里仍写着 `working in {{cwd}}` 与「会话绑定在 {{cwd}}」，于是必然失败。
- **修复**：`preset/agent.cordis.yml`、`preset-biomni/agent.cordis.yml` 删除全部
  `{{cwd}}` 引用，改写成「runtime context 里的 Current working directory」；重新生成
  `cordis.patch.yml`。人设里的 `{{model}}` 保留（仍是 loop 注册变量）。
- **门禁**：策略抽到 `scripts/preset-prompt-variables.mjs`（校验脚本与测试共用）——
  persona 的 `prefix`/`suffix` 与 plan-mode 的 `section` 只允许 `provider` / `model`，
  其他引用按失败处理并给出 `{{cwd}}` 专项提示；`scripts/validate-presets.mjs` 对每条
  preset 行调用该策略，`test/validate-presets.test.mjs` 增加未注册变量失败 / 已注册
  变量通过两条回归用例。
- **独立回归测试**：`test/preset-prompt-variables.test.mjs` 不依赖 dsh 安装（自己解析
  YAML 块标量），因此 node 18/20 的 CI 和离线机器也能拦住同类回归；它同时校验四个
  真实文件（两个源清单 + 两个生成补丁），并做源清单↔生成补丁的提示词文本一致性检查
  （忘记 `npm run build:presets` 时会报语义漂移）。已加入 `npm test` 第一项。
- **生效**：preset 定义在 profile 启动时组装，改完必须重启 DSH（桌面端退出重开），
  已在运行的会话不会自动恢复。


## v0.4.0：多项目管理 / 路线图质量闸门 / NGS 运行卡片 / 题外话

完整发布说明见 [release-notes-v0.2.1.md](release-notes-v0.2.1.md)。相对 v0.2.0 新增
16 个宿主引擎与 6 个浏览器内视图/面板（含本项目报告与全局搜索）；`0.3.x` / `0.4.0` /
`0.5.0` 是开发中的版本号，未单独打 tag，内容一并随 `v0.2.1` 发布。

- **科研工作台**：`engines/workbench.mjs`（5 个 `research_workbench` / `research_project_*`
  工具）+ `engines/workbench-ui.mjs`（`/dsh-science/workbench/*`）。注册表
  `<工作台根>/.dsh/workbench.json`，实时聚合各项目的阶段 / 假设与实验分布 / 工件 /
  待处理评审 / 远程作业 / 最近活跃；生命周期状态与 `research-manifest.json` 的
  `project.status` 分离（缺省由清单推导）。
- **技术路线图 + 质量闸门**：`engines/roadmap.mjs` / `roadmap-ui.mjs` 新增
  `roadmap_validate`（draft / standard / showcase 三档、19 个诊断码、稳定 code +
  severity + subject + fix），AI 生成改为「生成 → 校验 → 回灌修复（`ai.repairRounds`，
  默认 2，无改进即停）→ 0 error 才 passed」，`ai.gate: warn|block` 决定不达标时是否落盘；
  悬空边不再静默丢弃，读取时记入不可枚举的 `doc.invalidEdges`，由 validate 报出。
- **NGS 运行卡片**：`engines/ngs-run.mjs`（`ngs_plan` / `ngs_run` / `ngs_observe` /
  `ngs_cancel` / `ngs_list`）、`engines/ngs-observation.mjs`（Snakemake 原生日志 →
  `ExecutionObservation` schema_version=1）、`engines/ngs-run-ui.mjs`（`GET
  /dsh-science/ngs/{run,list}`）。计划冻结 plan_id + sha256，`ngs_run` 是唯一执行入口
  （校验 checksum + 原生审批 + 本地 detached / SSH 启动），注册表在
  `<项目根>/.dsh/ngs/`；卡片 `client/remote-hosts-ui/src/ngs-{model,card}.js` 每 2.5s
  轮询、终态停表。
- **题外话（Aside）**：`engines/aside.mjs` 增加 ephemeral / kept 生命周期与 `keep`
  端点、summary 合并内存线程；客户端新增 `aside-panel.js`（右栏 tab、会话菜单、⌘⇧S、
  线程切换 / 临时-保留标签），便签增加「在旁支打开」。
- **Codex 式侧栏**：置顶 → 工作区 → 最近三段、编辑项目（改名 / 换绑定目录）、
  「找到项目」轮转定位、三行标题吸顶常驻、内缩走 `--dsh-sidebar-row-padding`；检测到
  DSH 0.2.2 的 `_scrollArea` 时接管外壳视口（导航固定、中段唯一滚动容器、capture 阶段
  拦掉 scroll handoff），0.2.1 保持旧逻辑。
- **Biomni 模式**：`biomni-registry` / `biomni-retriever` / `biomni-plan` / `biomni-reflect`
  四个零依赖引擎 + 10 个工具 + `preset-biomni/`（检索增强规划 + 代码优先执行 + 反思自批判）。
- **修复**：0.2.1-rc.3 的 `{{cwd}}` 严格插值导致两个 preset 无法对话（删除引用 + 独立
  回归门禁）；题外话每轮「模型没有返回内容」（补线程级伪 sessionId 满足网关会话头、
  检查 `finish.reason` 回传真实失败、`reasoningEffort` 仅在模型支持时转发）；置顶首次
  点击不生效（pins revision 守卫）；侧栏中段无法滚动 / 下方项目被裁切（中段单一滚动容器）；
  置顶行题外话树与主题跳转；左栏题外话树不显示（summary 数组解析）；构建 bundle 时剥掉
  源文件行首 `export`（多个新源文件共享同一 factory 作用域）。
- **测试**：`npm test` 11 个套件约 960 项断言 + preset 变量门禁全绿，新增
  `test/preset-prompt-variables.test.mjs`（门禁）、`test/ngs-run.test.mjs`（53）、
  `test/aside.test.mjs`（68）、`test/sidebar-client.test.mjs` / `test/sidebar-ui.test.mjs`
  扩充（86 / 65）、`test/roadmap.test.mjs` 扩充到 232；`test/runtime-probe.mjs` 增加
  真实 DSH 的 `ngs_plan` / `ngs_list` 与 `GET /dsh-science/ngs/list` 探针；
  `test/verify-bundle.sh` 增加 `science-ngs-run` / `science-ngs-run-ui` 挂载断言。

## v0.5.0 · 项目报告（Quarto）

- **引擎**：`engines/quarto-report.mjs`（零第三方依赖，共享 `core.mjs`），三个工具：
  `report_plan`（只读预演）、`report_build`（生成 `reports/` 下的 `_quarto.yml` /
  `styles.css` / 多页 qmd / `report.json`，并调用 `quarto render` 产出 `_site/` 多页 HTML）、
  `report_status`（构建状态 + 源数据 stale 检测）。
- **数据来源**：`research-manifest.json`（问题/假设/实验/循环/评审）、`artifacts/*/artifact.json`
  与 `artifacts/artifacts.json`、`reviews/Rnn/report.md`、`.dsh/roadmap.json`（复用
  `renderMermaid` / `progressOf`）、`.dsh/ngs/runs.json`、`envs/`、`manuscript/`、`experiments/`。
  报告只读，不回写研究状态。
- **页面**：概览 / 研究问题与循环 / 假设 / 实验 / 工件与溯源 / 评审 / 方法与可复现性 /
  技术路线图（有数据时）/ 分析运行（有数据时）；导航 + 右侧 TOC + 搜索 + 图片画廊。
- **人写摘要**：`summary` / `conclusion` 参数（持久化到 `report.json`，未传时沿用）或
  `reports/narrative.md`（永不覆盖）；都没有时给自动摘要并标注来源。
- **Quarto 集成**：按 `config.quartoPath → QUARTO_BIN → QUARTO_PATH → PATH → 常见安装位置`
  探测；缺失时仍生成 qmd 并提示安装。`isolateHome: auto` 在受限沙箱（`$HOME` 缓存不可写）
  时用项目内 HOME 重试一次，`quarto.mode` 记录实际模式。
- **渲染正确性**：行内代码中的 `-` / `.` 用字符实体保护，避免 Pandoc 智能标点把
  `--plus` 变成 `–plus`；主命令走围栏代码块。构建清理已移除页面（qmd + `_site` 旧 HTML）、
  旧图片资产；`narrative.md` 不参与渲染（`project.render: ["*.qmd"]`）。
- **并发/原子性**：构建持 `<outDir>/report.json.lock`（默认等 180s），所有写走 tmp+rename；
  两次并发 `report_build` 不产生半截元数据。
- **接线**：bundle `cordis.patch.yml` 的 `science-quarto-report` 行 + `preset/agent.cordis.yml`
  （引擎行 + persona「项目报告（Quarto）」段）+ `scripts/sync-engines.sh` +
  `skills/science-report/SKILL.md` + `docs/quarto-report.md`。
- **测试**：`test/quarto-report.test.mjs` 50 项（无 Quarto）／57 项（有 Quarto，含真实多页
  渲染与站内死链扫描）。
