---
name: science-report
description: 把科学模式项目编译成一份可分享的 Quarto 多页报告（qmd 源 + HTML 站点）：report_plan → report_build → report_status。汇报、交接、组会、投稿前整理项目状态时使用。
whenToUse: 需要把研究项目变成一份人可读的报告（HTML/站点/PDF 底稿）时；项目阶段收束、交接、汇报前；需要把工件溯源与评审意见一起呈现时；需要给合作者一个可点击的静态站点时。
---

# 项目报告（Quarto）

报告引擎把科学模式的结构化状态**编译**成 Quarto 网站项目：`qmd` 是可编辑源，`_site/`
是 `quarto render` 产出的多页 HTML。报告是**只读交付物**——它不改研究状态，结论仍以研究清单、
工件溯源与评审原文为准。

## 何时生成（判据）

- 组会/周报/交接：需要一页页看完「问题 → 假设 → 实验 → 工件 → 评审」；
- 论文投稿前：需要检查每个数字都能回溯到工件版本；
- 项目阶段收束（`research_phase` 到 manuscript/concluded）：需要一份可归档快照；
- 给合作者一个能点开原始记录、带导航与搜索的静态站点。

日常迭代中不要每次都构建；数据有实质变化时再构建（`report_status` 会告诉你是否过期）。

## 三步工作流

1. **预演**：`report_plan`
   - 确认会生成哪些页面、假设/实验/工件/评审/路线图/运行记录的计数、Quarto 是否可用；
   - 有 warning（例如未登记评审目录、工件 meta 缺失）先处置，再构建。
2. **写摘要**（可选但强烈建议）
   - 用 `report_build` 的 `summary` / `conclusion` 参数，或直接写 `reports/narrative.md`；
   - 摘要里只写已确认的观察与不确定性，数字引用 `artifact <name> v<N>` 或实验编号；
   - `narrative.md` **永不被覆盖**；`summary` 会持久化到 `report.json`，下次不带也会沿用。
3. **构建与确认**：`report_build` → `report_status`
   - 默认会调用 Quarto 渲染 `reports/_site/`；没有 Quarto 时仍生成 qmd，并给出安装提示；
   - 把 `indexUrl` / `reports/_site/index.html` 交给用户；需要本地服务时用
     `python3 -m http.server --directory reports/_site`。

## 页面地图

| 页面 | 用途 |
| --- | --- |
| 概览 | 指标卡、研究问题、摘要、待处理评审、最近循环、导航 |
| 研究问题与循环 | 问题演变、阶段进度、完整 loop 历史 |
| 假设与验证 | 每条假设的状态、关联实验、评审结论 |
| 实验 | design.md / log.md 内联、results 文件清单 |
| 工件与溯源 | 版本、命令、输入哈希、环境、图片画廊、废弃标记 |
| 评审 | 待处理评审、逐条评审原文与问题清单 |
| 方法与可复现性 | 复现步骤、envs 哈希、工件溯源总表、目录清单 |
| 技术路线图 | mermaid 图 + 泳道进度 + 节点/边明细（有路线图时） |
| 分析运行 | NGS 运行状态、命令、失败摘要（有运行记录时） |

## 构建参数要点

- `render: false`：只出 qmd（无 Quarto / 想先审 Markdown 时）；
- `includeRoadmap` / `includeNgs`：临时不想要条件页面时关掉；
- `maxFigureBytes`：图片过大没进站点时，看 `report.json.assets.skipped` 或调大上限；
- `outDir`：默认 `reports`，必须在项目根内；换目录后 `report_status` 也要带同一个 `outDir`。

## 交付与发布

- 离线：直接打开 `reports/_site/index.html`（站内「打开原始记录」链接是相对项目根的路径）；
- 本地服务：`python3 -m http.server 8765 --directory reports/_site`（或把项目根作为服务根）；
- 发布：`cd reports && quarto publish gh-pages`（需要用户确认发布目标）；
- 归档：把 `reports/`（qmd + report.json + narrative.md）纳入版本库即可；`_site/` 可重新生成。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| `quarto.found:false` | 装 Quarto（`brew install --cask quarto`）或设置 `QUARTO_BIN`，然后重跑 `report_build`。 |
| 渲染权限错误（cache） | 沙箱 HOME 不可写；`isolateHome: always`，或让引擎 auto 回退。 |
| `ok:false` 但 qmd 在 | 渲染失败：读 `renderError.stderrTail` 修数据/环境后重跑；qmd 不丢。 |
| `stale:true` | 源数据变过；重新 `report_build`。 |
| 报告结论与评审冲突 | 以评审原文为准；先在 `research_*` / 实验记录中处置评审，再重建报告。 |

## 边界（必须遵守）

- 不为了报告好看而写未经确认的结论；没有数据的章节宁可留空并说明；
- 不手工编辑 `reports/*.qmd`（会被重建覆盖）；改叙述写 `narrative.md` / summary；
- 不夸大工件版本：引用必须能在 `artifacts/<name>/v<N>/` 找到；
- 报告里的「待处理评审」提示未清空前，相关假设不要下结论；
- 发布到公网（GitHub Pages 等）前，确认 `data/` 与大文件没有被纳入 `reports/`。
