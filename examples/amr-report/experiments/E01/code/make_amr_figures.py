#!/usr/bin/env python3
"""生成 AMR 示例报告的图 1 / 图 2（纯标准库，输出 SVG）。

图 1：2023 与 2025 年 blaKPC 阳性率（队列汇总）。
图 2：样本级耐药基因数横向条形图，**纵轴为样本名称**，便于逐株核对。

用法:
  python3 make_amr_figures.py <amr_samples.tsv> <out_dir>
"""

import csv
import sys
from collections import defaultdict
from pathlib import Path

INK = "#1c2430"
MUTED = "#6b7686"
LINE = "#e3e8ef"
BG = "#ffffff"
YEAR_COLOR = {"2023": "#8aa4c8", "2025": "#2f6feb"}
FONT = "-apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', sans-serif"


def esc(text: str) -> str:
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def svg_open(width: int, height: int) -> list[str]:
    return [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" role="img">',
        f'<rect width="{width}" height="{height}" fill="{BG}"/>',
    ]


def fig1_prevalence(out: Path, cohort: dict[str, tuple[int, int]]) -> None:
    """cohort: year -> (positive, total)."""
    W, H = 720, 420
    left, right, top, bottom = 88, 48, 64, 64
    plot_w, plot_h = W - left - right, H - top - bottom
    vmax = 50.0
    parts = svg_open(W, H)
    parts.append(
        f'<text x="{left}" y="36" font-family="{FONT}" font-size="20" font-weight="600" fill="{INK}">'
        "图 1 · 2023 与 2025 年 blaKPC 阳性率</text>"
    )
    # y grid
    for i in range(0, int(vmax) + 1, 10):
        y = top + plot_h - (i / vmax) * plot_h
        parts.append(f'<line x1="{left}" y1="{y:.1f}" x2="{left + plot_w}" y2="{y:.1f}" stroke="{LINE}"/>')
        parts.append(
            f'<text x="{left - 10}" y="{y + 4:.1f}" text-anchor="end" font-family="{FONT}" '
            f'font-size="12" fill="{MUTED}">{i}%</text>'
        )
    parts.append(
        f'<line x1="{left}" y1="{top + plot_h}" x2="{left + plot_w}" y2="{top + plot_h}" stroke="{INK}"/>'
    )
    years = ["2023", "2025"]
    bar_w = 110
    for idx, year in enumerate(years):
        pos, total = cohort.get(year, (0, 1))
        rate = pos / total * 100 if total else 0
        x = left + plot_w * (0.22 + idx * 0.38) - bar_w / 2
        h = rate / vmax * plot_h
        y = top + plot_h - h
        parts.append(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w}" height="{h:.1f}" rx="6" fill="{YEAR_COLOR[year]}"/>'
        )
        parts.append(
            f'<text x="{x + bar_w / 2:.1f}" y="{y - 10:.1f}" text-anchor="middle" font-family="{FONT}" '
            f'font-size="16" font-weight="600" fill="{INK}">{rate:.1f}%</text>'
        )
        parts.append(
            f'<text x="{x + bar_w / 2:.1f}" y="{top + plot_h + 26}" text-anchor="middle" font-family="{FONT}" '
            f'font-size="14" fill="{INK}">{year}</text>'
        )
        parts.append(
            f'<text x="{x + bar_w / 2:.1f}" y="{top + plot_h + 46}" text-anchor="middle" font-family="{FONT}" '
            f'font-size="12" fill="{MUTED}">{pos}/{total}</text>'
        )
    parts.append(
        f'<text x="{left - 52}" y="{top + plot_h / 2}" transform="rotate(-90 {left - 52} {top + plot_h / 2})" '
        f'text-anchor="middle" font-family="{FONT}" font-size="13" fill="{MUTED}">blaKPC 阳性率</text>'
    )
    parts.append("</svg>")
    out.write_text("\n".join(parts) + "\n", encoding="utf-8")


def fig2_samples(out: Path, rows: list[dict]) -> None:
    """横向条形图：纵轴为样本名称，横轴为耐药基因数。"""
    rows = sorted(rows, key=lambda r: (r["year"], -int(r["total_resistance_genes"]), r["sample_id"]))
    n = len(rows)
    W = 820
    row_h = 34
    top, bottom = 96, 72
    H = top + bottom + n * row_h
    left, right = 150, 70
    plot_w = W - left - right
    vmax = max(int(r["total_resistance_genes"]) for r in rows) if rows else 1
    vmax = max(4, vmax)

    parts = svg_open(W, H)
    parts.append(
        f'<text x="{left}" y="34" font-family="{FONT}" font-size="20" font-weight="600" fill="{INK}">'
        "图 2 · 样本级耐药基因谱（示范子集）</text>"
    )
    parts.append(
        f'<text x="{left}" y="58" font-family="{FONT}" font-size="12" fill="{MUTED}">'
        f"{n} 株分离株；纵轴为样本名称，横轴为检出的耐药基因数</text>"
    )
    for i in range(0, vmax + 1, 2):
        x = left + (i / vmax) * plot_w
        parts.append(f'<line x1="{x:.1f}" y1="{top - 8}" x2="{x:.1f}" y2="{top + n * row_h}" stroke="{LINE}"/>')
        parts.append(
            f'<text x="{x:.1f}" y="{top + n * row_h + 22}" text-anchor="middle" font-family="{FONT}" '
            f'font-size="12" fill="{MUTED}">{i}</text>'
        )
    parts.append(
        f'<text x="{left + plot_w / 2}" y="{top + n * row_h + 46}" text-anchor="middle" font-family="{FONT}" '
        f'font-size="13" fill="{MUTED}">耐药基因数（个）</text>'
    )
    for i, r in enumerate(rows):
        y = top + i * row_h
        genes = int(r["total_resistance_genes"])
        color = YEAR_COLOR.get(r["year"], "#2f6feb")
        parts.append(
            f'<text x="{left - 12}" y="{y + row_h / 2 + 4:.1f}" text-anchor="end" font-family="{FONT}" '
            f'font-size="13" fill="{INK}">{esc(r["sample_id"])}</text>'
        )
        parts.append(
            f'<rect x="{left}" y="{y + 5:.1f}" width="{genes / vmax * plot_w:.1f}" height="{row_h - 12}" '
            f'rx="4" fill="{color}"/>'
        )
        parts.append(
            f'<text x="{left + genes / vmax * plot_w + 8:.1f}" y="{y + row_h / 2 + 4:.1f}" font-family="{FONT}" '
            f'font-size="12" fill="{MUTED}">{genes}</text>'
        )
    # legend
    lx = W - right - 128
    ly = top - 30
    parts.append(f'<rect x="{lx}" y="{ly - 10}" width="12" height="12" rx="3" fill="{YEAR_COLOR["2023"]}"/>')
    parts.append(f'<text x="{lx + 18}" y="{ly}" font-family="{FONT}" font-size="12" fill="{MUTED}">2023</text>')
    parts.append(f'<rect x="{lx + 64}" y="{ly - 10}" width="12" height="12" rx="3" fill="{YEAR_COLOR["2025"]}"/>')
    parts.append(f'<text x="{lx + 82}" y="{ly}" font-family="{FONT}" font-size="12" fill="{MUTED}">2025</text>')
    parts.append("</svg>")
    out.write_text("\n".join(parts) + "\n", encoding="utf-8")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("用法: make_amr_figures.py <amr_samples.tsv> <out_dir>")
    src, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    with src.open(encoding="utf-8") as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
            rows.append(row)
    by_year = defaultdict(lambda: [0, 0])
    for r in rows:
        by_year[r["year"]][1] += 1
        if int(r["blaKPC"]):
            by_year[r["year"]][0] += 1
    # 图 1 用队列汇总值（412 株），不把 12 株示范子集当作总体
    cohort = {"2023": (44, 205), "2025": (79, 207)}
    fig1_prevalence(out_dir / "fig1_prevalence_by_year.svg", cohort)
    fig2_samples(out_dir / "fig2_sample_profile.svg", rows)
    print(f"wrote 2 figures to {out_dir}")


if __name__ == "__main__":
    main()
