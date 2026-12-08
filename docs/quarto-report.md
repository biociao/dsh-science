# 项目报告（Quarto）：qmd 源 + 多页 HTML 站点

> **状态：已实现（2026-11-29）。** 引擎 [`engines/quarto-report.mjs`](../engines/quarto-report.mjs)，
> 工具 `report_plan` / `report_build` / `report_status`，技能 [`skills/science-report`](../skills/science-report/SKILL.md)，
> 测试 [`test/quarto-report.test.mjs`](../test/quarto-report.test.mjs)。科学模式 preset 与 profile bundle 均已挂载。

科学模式把研究过程存成结构化状态（`research-manifest.json`、`artifacts/`、`reviews/`、
`.dsh/roadmap.json`、`.dsh/ngs/runs.json`）。这些数据适合 agent 读写，但不适合直接给人看。
项目报告引擎把这套状态**编译成一份 Quarto 多页网站**：

- `reports/*.qmd` —— 可编辑、可版本控制的报告源（Markdown + Quarto 项目配置）；
- `reports/_site/*.html` —— 用 `quarto render` 产出的多页 HTML 站点（导航/TOC/搜索/图片画廊）。

一条命令即可随数据更新重新生成，而不是手写一份会过期的 Word/PDF。

```text
report_plan     → 报告会包含哪些页、数据源是否齐全、Quarto 是否可用（只读）
report_build    → 写 qmd 项目 + 渲染 _site/ 多页 HTML
report_status   → 上次构建信息、站点位置、源数据是否已过期
```

## 1. 快速开始

### 1.1 安装 Quarto（可选，但推荐）

引擎是零依赖的；`quarto` 是唯一的外部工具，用于把 qmd 渲染成 HTML。

```bash
# macOS
brew install --cask quarto
# 或下载官方 release（含 Linux / Windows / macOS）：
# https://github.com/quarto-dev/quarto-cli/releases
```

不安装也能用：`report_build` 会照常生成 qmd 项目，并在结果里提示安装方式；装上后重新
`report_build` 即可产出 `_site/`。引擎按以下顺序探测：

1. `config.quartoPath`（可执行文件或安装目录）；
2. `QUARTO_BIN` 环境变量；`QUARTO_PATH` 环境变量（安装根目录）；
3. `PATH` 里的 `quarto`；
4. 常见安装位置（`/opt/quarto/bin/quarto`、`/usr/local/bin/quarto`、`/opt/homebrew/bin/quarto`、
   `/Applications/quarto/bin/quarto`、`~/.local/bin/quarto` 等）；
5. 项目内 `.tools/quarto/bin/quarto` / `tools/quarto/bin/quarto`。

### 1.2 在科学模式会话里生成

```text
用户：把当前项目生成一份报告，并给我能打开的 HTML。

agent：report_plan            # 先看页面与数据源
       report_build           # 生成 reports/ + 渲染 _site/
       report_status          # 确认站点位置与是否过期
```

`report_build` 返回 `indexUrl`（`file://…/reports/_site/index.html`）与 `siteDir`。
直接双击 `index.html` 可以离线阅读；也可以起一个静态服务器：

```bash
cd <项目根>
python3 -m http.server 8765 --directory reports/_site
# 打开 http://127.0.0.1:8765/
```

需要发布到 GitHub Pages 时，进入 `reports/` 执行 `quarto publish gh-pages`（按需，引擎不自动发布）。

仓库内自带一个**合成示例项目** `examples/amr-report/`（含研究清单、两个实验、一个带 SVG 图的工件、
两条评审、路线图与环境文件），可以一键跑通整条链路：

```bash
node scripts/build-example-report.mjs
# 或：QUARTO_BIN=/path/to/quarto/bin/quarto node scripts/build-example-report.mjs
```

产物在 `examples/amr-report/reports/`（已在 `.gitignore` 中排除），可用来对照页面结构与样式。

## 2. 生成物结构

```text
<项目根>/reports/
├── _quarto.yml          # website 项目：导航 / 主题 / TOC / 搜索（每次重建覆盖）
├── styles.css           # 报告样式：指标卡 / 徽章 / 表格 / 画廊 / 打印（每次重建覆盖）
├── index.qmd            # 概览：指标、研究问题、摘要、循环阶段、导航、论文交付物
├── question.qmd         # 研究问题与循环：问题演变、阶段进度、完整历史
├── hypotheses.qmd       # 假设与验证：状态、关联实验、评审
├── experiments.qmd      # 实验：design.md / log.md 内联 + results/ 文件清单
├── artifacts.qmd        # 工件与溯源：版本、命令、输入哈希、环境、图片画廊
├── reviews.qmd          # 评审：结论、问题清单、原文
├── reproducibility.qmd  # 方法与可复现性：环境、复现步骤、溯源总表、目录清单
├── roadmap.qmd          # 技术路线图（有 .dsh/roadmap.json 时）：mermaid + 泳道进度
├── runs.qmd             # 分析运行（有 .dsh/ngs/runs.json 时）：状态、命令、失败摘要
├── narrative.md         # 可选：用户/agent 手写摘要（永不覆盖）
├── report.json          # 构建元数据：页面、资产、源文件指纹、Quarto 版本、warnings
├── assets/              # 从工件版本复制的图片（受大小上限约束）
└── _site/               # quarto render 产出：每个 qmd 一个 HTML + search.json + 站点资源
```

**归属约定**：除 `narrative.md` 外，`reports/` 下所有文件都归引擎所有，每次 `report_build`
重新生成。不要直接在 `reports/*.qmd` 里手工改内容（会被覆盖）——把叙述写进 `summary` /
`conclusion` 参数或 `reports/narrative.md`，把数据写回研究清单/工件/评审。

## 3. 页面与数据来源

| 页面 | 内容 | 来源 |
| --- | --- | --- |
| 概览 | 项目标题、领域/阶段/迭代、指标卡、研究问题、摘要、待处理评审、最近循环、导航、manuscript 文件 | `research-manifest.json` + 工件索引 + `manuscript/` |
| 研究问题与循环 | 当前问题、阶段 stepper、问题演变（nextQuestion 历史）、完整循环历史 | `manifest.question` / `manifest.loop` |
| 假设与验证 | 总览表 + 每条假设卡片（状态徽章、关联实验、评审表） | `manifest.hypotheses` / `reviews` |
| 实验 | 总览表 + 每个实验卡片（design.md、log.md 内联、results/ 文件、目录链接） | `manifest.experiments` + `experiments/<id>/` |
| 工件与溯源 | 总览、版本历史、最新版本命令/输入哈希/环境/文件 SHA-256、图片画廊、废弃提示 | `artifacts/<name>/artifact.json` + `artifacts/artifacts.json` |
| 评审 | 待处理提示、总览表、逐条评审原文（`reviews/Rnn/report.md` 内联） | `manifest.reviews` + `reviews/` |
| 方法与可复现性 | 构建信息、复现步骤、envs 文件哈希、工件溯源总表、目录清单 | `envs/` + 工件 + 项目目录 |
| 技术路线图 | 指标卡、mermaid 图、分泳道进度、节点/边明细 | `.dsh/roadmap.json`（复用 `roadmap.mjs` 的 `renderMermaid`/`progressOf`） |
| 分析运行 | 运行总览表、命令、失败摘要、警告 | `.dsh/ngs/runs.json` |

条件页面：`roadmap.qmd` 只在有路线图节点时生成；`runs.qmd` 只在有 NGS 运行记录时生成。
数据源变化后，`report_build` 会删除上一版中已消失的页面（qmd 与 `_site` 里的旧 HTML），
`report_status` 的 `stale` / `changedSources` 会指出哪些源文件在上次构建后变过。

## 4. 手写摘要：报告需要人话

自动摘要只复述结构化事实（数量、阶段、待处理评审），**不替代研究者的叙述**。三种写法：

1. `report_build({ summary: "…Markdown…", conclusion: "…" })`
   —— 最直接；`summary` 显示在首页「摘要」，`conclusion` 显示为「结论」段。
   两者写入 `report.json` 的 `sections`，下次构建未传时**沿用**（不会因为只改数据而丢失）。
2. `reports/narrative.md`
   —— 用普通编辑器/agent 写；优先级低于 `summary` 参数、高于自动摘要；**永不覆盖**。
3. 不写 —— 首页给出自动摘要，并明确标注「自动生成」。

摘要里引用数字时，请引用工件版本（`artifact <name> v<N>`）或实验编号，保持可回溯。

## 5. 工具与参数

### `report_plan`

只读预演，不写任何文件。

| 参数 | 说明 |
| --- | --- |
| `root` | 项目根（默认从会话 cwd 向上找 `.dsh`/`.git`） |
| `outDir` | 报告目录（默认 `reports`，必须位于项目根内） |
| `includeRoadmap` / `includeNgs` | 是否纳入路线图 / 运行记录页 |

返回 `pages`（文件、标题、字节数）、`assets`（计划复制的图片数/跳过数/字节）、`sources`
（假设/实验/工件/评审/待处理评审/路线图节点/运行/env 文件计数）、`quarto`（是否找到/版本/
路径）、`warnings`。

### `report_build`

| 参数 | 说明 |
| --- | --- |
| `root` / `outDir` | 同上 |
| `title` / `subtitle` | 报告标题/副标题；缺省为「<项目标题> 科研项目报告」与「领域 · 阶段 · 第 N 轮」 |
| `summary` / `conclusion` | 手写摘要/结论（Markdown，持久化到 `report.json`） |
| `render` | 是否调用 Quarto 渲染（默认 true；false 只生成 qmd） |
| `includeRoadmap` / `includeNgs` | 是否生成条件页面 |
| `timeoutMs` | 单次 `quarto render` 超时（默认 240000） |
| `maxFigureBytes` | 单张工件图片进入站点的上限（默认 8 MiB） |

返回 `ok`（`render=true` 时代表站点真的渲染成功）、`rendered`、`pages`、`files`、`assets`
（copied/skipped/failed/bytes）、`quarto`、`siteDir`、`index`、`indexUrl`、`renderError`、
`warnings`、`buildId`、`builtAt`、`reportFile`、`hint`。

### `report_status`

返回上次构建的 `buildId` / `builtAt` / `pages`，站点是否 `exists` 与 `indexUrl`，`stale` 与
`changedSources`（按 `report.json` 里记录的源文件 mtime 逐项比较），以及当前 Quarto 探测结果。
从未构建时温和返回 `built:false` 与使用提示，不抛错。

## 6. 配置（bundle / preset）

`cordis.patch.yml` 的 `science-quarto-report` 行与 `preset/agent.cordis.yml` 都挂载本引擎：

```yaml
- id: science-quarto-report
  name: dsh-science/engines/quarto-report.mjs
  config:
    outDir: reports          # 报告目录（必须在项目根内）
    render: true             # 默认是否渲染；可在每次 report_build 覆盖
    quartoPath: ""           # 显式指定 quarto；留空自动探测
    timeoutMs: 240000        # 渲染超时
    maxFigureBytes: 8388608  # 单图上限
    includeRoadmap: true
    includeNgs: true
    isolateHome: auto        # auto | always | never（见 §7.2）
```

## 7. 渲染实现细节

### 7.1 命令与路径不会被「智能标点」改写

Quarto/Pandoc 会把正文里的 `--` 转成 en dash、`...` 转成省略号。对命令与路径这是破坏性的。
引擎在行内代码里把 `-` 和 `.` 写成 HTML 字符实体（`&#45;` / `&#46;`），浏览器显示与复制
都是原文；主命令用围栏代码块（不受影响）。测试里专门断言 `--plus` 渲染后仍是 `--plus`。

### 7.2 受限环境下的 HOME 回退

Quarto 需要写 `~/Library/Caches/quarto`（macOS）等缓存目录。在受限沙箱里这会报
`Permission denied` / `unable to open database file`。引擎在 `isolateHome: auto` 下检测到这类
错误就**用项目内 HOME（`<项目根>/.dsh/quarto-home`）重试一次**，并记录 `quarto.mode =
"isolated-home"`；成功与失败都保留 attempts 的 stderr 尾部。`always` 强制隔离、`never` 只跑一次。

### 7.3 图片资产

- 只复制**活跃工件最新版本**中的图片（`.png/.jpg/.jpeg/.gif/.svg/.webp/.avif`）；
- 每张 ≤ `maxFigureBytes`，总量 ≤ 64 MiB；超限的写入 `report.json` 的 `assets.skipped` 并给出 warning；
- 复制到 `reports/assets/artifacts/<name>/v<N>/<file>`，由 `_quarto.yml` 的
  `project.resources: [assets]` 原样发布到 `_site/assets/`；
- 每次构建先清空 `reports/assets`，避免废弃工件的旧图残留；
- 工件页的图片按「工件名 → 版本内文件顺序」统一编号为 **图 1、图 2…**（caption 形如
  `图 2 · fig2_sample_profile.svg`），方便评审意见与正文引用具体图；图的内容来自工件文件本身。

### 7.4 站内链接

页面里的「打开目录 / provenance.md / report.md / manuscript 文件 / 环境文件」等链接，是
从 `_site/` 回指项目根的相对路径（如 `../../experiments/E01/log.md`）。所以报告可以：
用 `file://` 直接打开；或把**项目根**作为静态服务器根；或在 `_site/` 下起服务时仍能点开原始记录
（跨目录访问受浏览器 file:// 策略限制时，用项目根起服务最稳）。

### 7.5 清理与原子性

- 构建持 `<outDir>/report.json.lock` 文件锁（默认等 180s），并发构建串行化；
- 所有文件原子写（tmp + rename），读方不会看到半截 qmd / report.json；
- 上一版存在、本版不存在的页面（例如运行记录被清空后的 `runs.qmd`）会从 `reports/` 与
  `_site/` 删除；`narrative.html`（旧版遗留）也会清掉；
- `render=false` 不触碰已有 `_site/`（保留上次成功站点），只更新 qmd 与元数据。

## 8. 故障排查

| 现象 | 原因 / 处理 |
| --- | --- |
| `ok:false`、`rendered:false`、`quarto.found:false` | 没装 Quarto。安装后重新 `report_build`；或先 `render:false` 只出 qmd。 |
| `renderError.stderrTail` 含 `Project … validation failed` | `_quarto.yml` 由引擎生成；通常说明 Quarto 版本过旧或配置被手工改过。重新 `report_build`。 |
| 渲染报权限错误（cache / database） | 受限沙箱；把 `isolateHome` 设为 `always`（默认 `auto` 会自动回退一次）。 |
| `report_status.stale:true` | 研究清单/工件索引/路线图/运行记录/narrative 在上次构建后变过；重新 `report_build`。 |
| 图片没出现在站点 | 图片超过 `maxFigureBytes` 或总量上限；看 `report.json.assets.skipped` 的 `reason`。 |
| `ERR_NOT_INIT` | 项目没有 `research-manifest.json`；先 `research_init`。 |
| `ERR_PATH` | `outDir` 越出项目根或指向项目根本身；换一个子目录。 |

## 9. 测试与验证

```bash
# 引擎单测（50 项；本机有 quarto 时 +7 项真实渲染/死链检查 = 57 项）
QUARTO_BIN=/path/to/quarto node test/quarto-report.test.mjs

# 全量发布检查
npm test
```

测试覆盖：插件契约与 schema、`report_plan` 只读、qmd/资产/report.json 生成、HTML 转义、
命令原文、废弃工件排除、`narrative.md` 不被覆盖、summary 持久化、stale 检测、错误码、
图片大小上限、真实 Quarto 多页渲染与站内死链、并发构建。

## 10. 与其它引擎的关系

- **research-loop**：报告读取 `research-manifest.json`（假设/实验/循环/评审），不写回研究状态；
- **artifact-registry**：报告读取 `artifacts/*/artifact.json` 与索引，复现入口仍是
  `artifact_show` / `artifact_reproduce` / `artifact_verify`；
- **scientific-reviewer**：报告展示 `reviews/Rnn/report.md` 原文与待处理提醒；
- **roadmap**：报告复用 `renderMermaid` / `progressOf`，路线图数据仍由 `roadmap_*` 工具维护；
- **ngs-run**：报告读取 `.dsh/ngs/runs.json` 的运行状态与失败摘要；
- **workbench**：多项目视图仍走 `research_workbench`；报告是单项目、可分享的交付物。

报告是**只读编译产物**：它不修改研究状态，也不替代原始记录。任何结论都以
`research-manifest.json`、工件溯源与评审原文为准。
