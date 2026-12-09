# 示例项目：AMR 耐药基因监测（用于演示 Quarto 项目报告）

这是一个**合成**的科研项目夹具（synthetic fixture），用于演示科学模式的全部结构化记录如何被
`report_build` 编译成多页报告：

- `research-manifest.json`：3 条假设（H1 supported / H2 testing / H3 proposed）、2 个实验、2 次评审、循环历史；
- `experiments/`：每个实验的 `design.md` / `log.md` / `results/`；
- `artifacts/amr-gene-table/`：带命令、输入哈希、envFile 与图片的版本化工件。v1 为队列汇总；v2 增加样本级表与图，**图 2 的纵轴为样本名称**（`fig2_sample_profile.svg`，12 株示范子集）；
- `reviews/R01`、`R02`：`needs-work` 与 `supported` 两种评审结论；
- `.dsh/roadmap.json`：4 个节点、4 条关系边（含 feedback / parallel）；
- `envs/amr.yaml`、`manuscript/draft.md`、`data/`。

## 生成报告

```bash
# 在仓库根目录执行；Quarto 在 PATH 或设置 QUARTO_BIN
node scripts/build-example-report.mjs

# 指定 Quarto 路径（例如本地解压的 release）
QUARTO_BIN=/path/to/quarto/bin/quarto node scripts/build-example-report.mjs
```

产物在 `examples/amr-report/reports/`：

- `reports/*.qmd`：可编辑的 Quarto 多页源；
- `reports/_site/index.html`：可直接打开的 HTML 报告（导航 / TOC / 搜索 / 图片画廊）；
- `reports/report.json`：构建元数据（页面、资产、源文件指纹、Quarto 版本）。

`reports/` 是生成物，已在 `.gitignore` 中排除；随时可以重新生成。

> 这是演示数据，不是真实临床结论。报告中所有数字都直接来自上述文件，没有额外推断。
