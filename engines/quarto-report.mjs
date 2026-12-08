// science-quarto-report —— 科研项目的 Quarto 报告引擎（qmd 源 + 多页 HTML 站点）
//
// 科学模式的「研究清单 + 工件溯源 + 评审 + 路线图 + 运行记录」已经以结构化数据落盘，
// 但给人读的交付物仍然只能靠临时手写。Claude Science 的 Project 面板之外，研究者真正
// 需要的是**一份可以打开、可以分享、可以随数据更新重新生成的项目报告**。
//
// 本引擎把项目状态编译成一个 Quarto 网站项目：
//   reports/
//   ├── _quarto.yml          # website 多页配置（导航/主题/TOC）
//   ├── styles.css           # 报告样式（卡片/徽章/表格/打印）
//   ├── index.qmd            # 概览：研究问题、关键指标、摘要、最近循环
//   ├── question.qmd         # 研究问题与循环历史
//   ├── hypotheses.qmd       # 假设与验证（状态 + 评审）
//   ├── experiments.qmd      # 实验（设计 / 日志 / 结果文件）
//   ├── artifacts.qmd        # 工件与溯源（版本、命令、输入哈希、图片画廊）
//   ├── reviews.qmd          # 独立评审（结论 + 问题清单）
//   ├── reproducibility.qmd  # 方法与可复现性（环境、溯源总表、目录清单）
//   ├── roadmap.qmd          # 技术路线图（mermaid + 分泳道进度，可选）
//   ├── runs.qmd             # 分析运行记录（NGS，可选）
//   ├── narrative.md         # 用户/agent 手写的研究摘要（可选，不覆盖）
//   ├── report.json          # 本次构建元数据（页面、资产、源文件指纹、Quarto 版本）
//   └── _site/               # `quarto render` 产出的多页 HTML 站点
//
// 四个设计约束：
//   1. 零第三方依赖：只用 node 内置模块；`quarto` 是可选的**外部工具**，缺失时仍生成
//      qmd（可手动渲染），并按常见安装位置自动探测（PATH / /Applications / brew / conda）。
//   2. 不臆造内容：所有数字、结论、命令都来自磁盘上的结构化记录；同一份数据重复构建
//      产出同一份报告（除 buildId/时间戳）。缺失数据只提示，不填占位假数据。
//   3. 可重复构建：生成文件归引擎所有（每次重建覆盖），`narrative.md` 归用户所有
//      （永不覆盖）；构建走文件锁 + 原子写，读方不会看到半截站点。
//   4. 可移植：站点内相对链接回指项目文件（experiments/、artifacts/、reviews/），
//      用 file:// 打开或起一个静态服务器都能点开原始记录。
//
// 工具：
//   report_plan    只读预演：会生成哪些页面/资产、数据源是否齐全、Quarto 是否可用
//   report_build   生成 qmd（并在 Quarto 可用时渲染 _site/ 多页 HTML）
//   report_status  查看上次构建、站点位置、源数据是否已过期
//
// 配置（cordis.patch.yml / preset）：
//   outDir            报告目录（默认 reports，必须在项目根内）
//   render            是否调用 quarto 渲染（默认 true；false 只生成 qmd）
//   quartoPath        Quarto 可执行文件/安装目录（默认自动探测，可用 QUARTO_BIN 环境变量）
//   timeoutMs         单次渲染超时（默认 240000）
//   maxFigureBytes    单张图片进入站点的上限（默认 8 MiB）
//   maxInlineChars    日志/评审原文内联到页面的上限（默认 20000 字符）
//   includeRoadmap    是否生成路线图页（默认 true，无 .dsh/roadmap.json 时自动跳过）
//   includeNgs        是否生成运行记录页（默认 true，无 runs.json 时自动跳过）
//   isolateHome       "auto" | "always" | "never"：沙箱内 HOME 不可写时用项目内 HOME 重试

import { promises as fsp, existsSync, constants as fsConstants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import * as core from "./core.mjs";
import {
  loadRoadmap,
  renderMermaid,
  progressOf,
  progressLabel,
  KIND_LABEL as ROADMAP_KIND_LABEL,
  STATUS_LABEL as ROADMAP_STATUS_LABEL,
  EDGE_LABEL,
} from "./roadmap.mjs";

export const name = "science-quarto-report";
export const inject = ["tools"];

const SCHEMA = 1;
const REPORT_FILE = "report.json";
const NARRATIVE_FILE = "narrative.md";
const DEFAULT_OUT_DIR = "reports";
const DEFAULT_TIMEOUT_MS = 240000;
const DEFAULT_MAX_FIGURE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_ASSET_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_INLINE_CHARS = 20000;
const DEFAULT_MAX_HISTORY = 50;
const MAX_LISTED_FILES = 300;
const HASH_SIZE_LIMIT = 32 * 1024 * 1024;

const PHASES = ["literature", "hypothesis", "experiment", "analysis", "manuscript", "concluded"];
const PHASE_LABEL = {
  literature: "文献调研",
  hypothesis: "假设提出",
  experiment: "实验设计",
  analysis: "数据分析",
  manuscript: "论文撰写",
  concluded: "已收束",
};

const HYP_STATUS_LABEL = {
  proposed: "已提出",
  testing: "验证中",
  supported: "获得支持",
  refuted: "被否定",
  inconclusive: "尚无定论",
};
const HYP_STATUS_CLASS = {
  proposed: "info",
  testing: "warn",
  supported: "ok",
  refuted: "bad",
  inconclusive: "muted",
};

const EXP_STATUS_LABEL = { planned: "已规划", running: "运行中", concluded: "已结束" };
const EXP_STATUS_CLASS = { planned: "info", running: "warn", concluded: "ok" };

const VERDICT_LABEL = {
  supported: "支持",
  refuted: "否定",
  inconclusive: "无定论",
  "needs-work": "需返工",
  unverifiable: "不可验证",
  pending: "待评审",
};
const VERDICT_CLASS = {
  supported: "ok",
  refuted: "bad",
  inconclusive: "muted",
  "needs-work": "warn",
  unverifiable: "muted",
  pending: "info",
};
const PENDING_VERDICTS = ["needs-work", "refuted"];

const RUN_STATUS_LABEL = {
  submitted: "已提交",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  killed: "已取消",
  cancelled: "已取消",
  unknown: "未知",
};
const RUN_STATUS_CLASS = {
  submitted: "info",
  running: "warn",
  succeeded: "ok",
  failed: "bad",
  killed: "muted",
  cancelled: "muted",
  unknown: "muted",
};

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".avif"]);
const ENV_EXTS = new Set([".yaml", ".yml", ".lock", ".txt", ".toml", ".json"]);
const FENCE = "```";

// ── 配置 ────────────────────────────────────────────────────────────────────

function normalizeConfig(config = {}) {
  const num = (v, dflt, min = 1) => (Number.isFinite(Number(v)) && Number(v) >= min ? Number(v) : dflt);
  return {
    outDir: typeof config.outDir === "string" && config.outDir.trim() ? config.outDir.trim() : DEFAULT_OUT_DIR,
    render: config.render !== false,
    quartoPath: typeof config.quartoPath === "string" ? config.quartoPath.trim() : "",
    timeoutMs: num(config.timeoutMs, DEFAULT_TIMEOUT_MS, 1000),
    maxFigureBytes: num(config.maxFigureBytes, DEFAULT_MAX_FIGURE_BYTES, 1024),
    maxTotalAssetBytes: num(config.maxTotalAssetBytes, DEFAULT_MAX_TOTAL_ASSET_BYTES, 1024),
    maxInlineChars: num(config.maxInlineChars, DEFAULT_MAX_INLINE_CHARS, 500),
    maxHistory: num(config.maxHistory, DEFAULT_MAX_HISTORY, 1),
    maxListedFiles: num(config.maxListedFiles, MAX_LISTED_FILES, 10),
    theme: typeof config.theme === "string" && config.theme.trim() ? config.theme.trim() : "cosmo",
    lang: typeof config.lang === "string" && config.lang.trim() ? config.lang.trim() : "zh",
    includeRoadmap: config.includeRoadmap !== false,
    includeNgs: config.includeNgs !== false,
    isolateHome: ["auto", "always", "never"].includes(config.isolateHome) ? config.isolateHome : "auto",
    lock: {
      timeoutMs: Number.isFinite(Number(config.lock?.timeoutMs)) ? Number(config.lock.timeoutMs) : 180000,
      staleMs: Number.isFinite(Number(config.lock?.staleMs)) ? Number(config.lock.staleMs) : 600000,
    },
  };
}

// ── 文本 / 路径小工具 ───────────────────────────────────────────────────────

const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC_MAP[c]);

/**
 * 行内代码。命令/路径里的 `--` / `...` 会被 Pandoc 的智能标点改成 en dash / 省略号
 * （即使关掉 smart，raw HTML 内的文本仍会被处理），所以用字符实体写死，浏览器显示
 * 与复制结果都保持原样。
 */
function code(text, cls = "") {
  const body = esc(text)
    .replace(/-/g, "&#45;")
    .replace(/\./g, "&#46;");
  return `<code${cls ? ` class="${cls}"` : ""}>${body}</code>`;
}

/** 段落块拼接：块与块之间保证一个空行（Markdown 与原始 HTML 块都需要）。 */
function blocks(parts) {
  return parts
    .filter((x) => x !== null && x !== undefined && String(x).trim() !== "")
    .join("\n\n");
}
const posix = (p) => String(p ?? "").split(path.sep).join("/");

/** YAML 双引号标量：JSON 字符串字面量是合法的 YAML 双引号标量（含换行转义）。 */
const yamlStr = (v) => JSON.stringify(String(v ?? ""));

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(String(iso));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "—";
  if (v < 1024) return `${v} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x.toFixed(x >= 100 ? 0 : x >= 10 ? 1 : 2)} ${units[i]}`;
}

const shortHash = (h, n = 12) => (typeof h === "string" && h.length > n ? `${h.slice(0, n)}…` : h || "—");

function truncateText(text, maxChars, { tail = false } = {}) {
  const s = String(text ?? "");
  if (s.length <= maxChars) return { text: s, truncated: false };
  if (tail) {
    return { text: `…（前文已截断，仅显示最后 ${maxChars} 字符）\n\n${s.slice(-maxChars)}`, truncated: true };
  }
  return { text: `${s.slice(0, maxChars)}\n\n…（已截断，共 ${s.length} 字符）`, truncated: true };
}

// 读取文本文件（有上限）：日志可能很大，只读头/尾一段，避免把宿主内存打爆。
async function readTextCapped(abs, maxBytes, { tail = false } = {}) {
  let st;
  try {
    st = await fsp.stat(abs);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  if (st.size <= maxBytes) return fsp.readFile(abs, "utf8");
  const fh = await fsp.open(abs, "r");
  try {
    const len = maxBytes;
    const buf = Buffer.alloc(len);
    const pos = tail ? Math.max(0, st.size - len) : 0;
    const { bytesRead } = await fh.read(buf, 0, len, pos);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fh.close();
  }
}

function stripFrontMatter(text) {
  const s = String(text ?? "");
  if (!s.startsWith("---\n")) return s;
  const end = s.indexOf("\n---\n", 4);
  if (end < 0) return s;
  return s.slice(end + 5);
}

/** 把内联 Markdown 的标题降级，避免把页面结构冲掉（不触碰代码围栏）。 */
function demoteHeadings(md, levels = 2) {
  let fenced = false;
  return String(md ?? "")
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      const m = /^(#{1,6})(\s+)/.exec(line);
      if (!m) return line;
      const n = Math.min(6, m[1].length + levels);
      return "#".repeat(n) + line.slice(m[1].length);
    })
    .join("\n");
}

function isImageFile(p) {
  return IMAGE_EXTS.has(path.extname(String(p ?? "")).toLowerCase());
}

/** 安全检查：相对路径不得越出所在目录。 */
function safeRel(p) {
  const s = String(p ?? "").replace(/\\/g, "/").trim();
  if (!s || s.startsWith("/") || /^[a-zA-Z]:\//.test(s)) return null;
  const norm = path.posix.normalize(s);
  if (norm === ".." || norm.startsWith("../") || norm.startsWith("/")) return null;
  return norm;
}

function withinRoot(root, rel) {
  const abs = path.resolve(root, rel);
  const r = path.resolve(root);
  if (abs !== r && !abs.startsWith(r + path.sep)) {
    throw core.sciErr("ERR_PATH", `路径越出项目根：${rel}`);
  }
  return abs;
}

function resolveOutDir(root, requested, cfg) {
  const raw = String(requested ?? cfg.outDir ?? DEFAULT_OUT_DIR).trim() || DEFAULT_OUT_DIR;
  const abs = path.resolve(root, raw);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw core.sciErr("ERR_PATH", `报告目录必须在项目根内：${raw}`);
  }
  return { abs, rel: posix(rel) };
}

/** 站点页（reports/_site/x.html）内指向项目文件（experiments/E01/log.md）的相对链接。 */
function projectHref(outDirRel, targetRel) {
  const from = path.posix.join(outDirRel, "_site");
  const target = posix(targetRel);
  let rel = path.posix.relative(from, target);
  if (!rel) rel = ".";
  return encodeURI(rel);
}

function linkTo(outDirRel, targetRel, label) {
  return `<a href="${projectHref(outDirRel, targetRel)}">${esc(label ?? targetRel)}</a>`;
}

// ── HTML 片段（保持单块、内部无空行，Pandoc 会原样透传）──────────────────────

function badge(label, cls = "info") {
  return `<span class="rp-badge rp-${esc(cls)}">${esc(label)}</span>`;
}

function kv(rows) {
  const inner = rows
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`)
    .join("");
  return `<dl class="rp-kv">${inner}</dl>`;
}

function htmlTable(headers, rows, { align = [] } = {}) {
  const cell = (tag, content, i) => {
    const a = align[i] ? ` class="rp-${align[i]}"` : "";
    return `<${tag}${a}>${content ?? ""}</${tag}>`;
  };
  const thead = `<thead><tr>${headers.map((h, i) => cell("th", h, i)).join("")}</tr></thead>`;
  const tbody = `<tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => cell("td", c, i)).join("")}</tr>`)
    .join("")}</tbody>`;
  return `<table class="rp-table">${thead}${tbody}</table>`;
}

function metric(value, label, hint = "") {
  return `<div class="rp-metric"><div class="rp-metric-value">${esc(value)}</div><div class="rp-metric-label">${esc(label)}</div>${
    hint ? `<div class="rp-metric-hint">${esc(hint)}</div>` : ""
  }</div>`;
}

function metricsGrid(items) {
  return `<div class="rp-metrics">${items.map((it) => metric(it.value, it.label, it.hint)).join("")}</div>`;
}

function phaseStepper(current) {
  const idx = PHASES.indexOf(current);
  return `<ol class="rp-phases">${PHASES.map((p, i) => {
    const cls = idx >= 0 && i < idx ? "done" : i === idx ? "current" : "pending";
    return `<li class="rp-${cls}"><span class="rp-phase-idx">${i + 1}</span><span class="rp-phase-name">${esc(
      PHASE_LABEL[p]
    )}</span></li>`;
  }).join("")}</ol>`;
}

function callout(kind, title, bodyMarkdown) {
  const k = ["note", "tip", "warning", "important", "caution"].includes(kind) ? kind : "note";
  return `::: {.callout-${k}}\n${title ? `## ${title}\n\n` : ""}${String(bodyMarkdown ?? "").trim()}\n:::`;
}

function card(inner) {
  return `::: {.rp-card}\n\n${String(inner ?? "").trim()}\n\n:::`;
}

function gallery(figures) {
  if (!figures.length) return "";
  return `<div class="rp-gallery">${figures
    .map(
      (f) =>
        `<figure><img src="${encodeURI(f.href)}" alt="${esc(f.alt)}" loading="lazy" /><figcaption>${esc(
          f.caption
        )}</figcaption></figure>`
    )
    .join("")}</div>`;
}

// ── 数据源 ──────────────────────────────────────────────────────────────────

function normalizeManifest(raw) {
  const m = raw ?? {};
  const project = m.project ?? {};
  const loop = m.loop ?? {};
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    schema: Number(m.schema) || 2,
    project: {
      id: project.id ?? "",
      title: project.title || "未命名研究项目",
      domain: project.domain || "life-science",
      status: project.status || "active",
      created: project.created || "",
    },
    question: { text: m.question?.text || "", updatedAt: m.question?.updatedAt || "" },
    hypotheses: list(m.hypotheses).map((h) => ({
      id: String(h.id ?? ""),
      text: String(h.text ?? ""),
      status: HYP_STATUS_LABEL[h.status] ? h.status : "proposed",
      created: h.created || "",
      updatedAt: h.updatedAt || "",
      experiments: list(h.experiments).map(String),
      reviews: list(h.reviews).map(String),
    })),
    experiments: list(m.experiments).map((e) => ({
      id: String(e.id ?? ""),
      title: String(e.title ?? ""),
      hypothesis: e.hypothesis ? String(e.hypothesis) : null,
      status: EXP_STATUS_LABEL[e.status] ? e.status : "planned",
      created: e.created || "",
      updatedAt: e.updatedAt || "",
      concludedAt: e.concludedAt || "",
      reviews: list(e.reviews).map(String),
    })),
    loop: {
      phase: PHASES.includes(loop.phase) ? loop.phase : "literature",
      iteration: Number.isFinite(Number(loop.iteration)) ? Number(loop.iteration) : 0,
      history: list(loop.history).map((h) => ({
        at: h.at || "",
        iteration: Number(h.iteration) || 0,
        phase: h.phase || "",
        action: String(h.action ?? ""),
        detail: String(h.detail ?? ""),
      })),
    },
    reviews: list(m.reviews).map((r) => ({
      id: String(r.id ?? ""),
      target: String(r.target ?? ""),
      verdict: VERDICT_LABEL[r.verdict] ? r.verdict : "pending",
      created: r.created || "",
    })),
    artifacts: list(m.artifacts),
    updatedAt: m.updatedAt || "",
  };
}

async function loadArtifacts(root, warnings) {
  const indexPath = path.join(root, "artifacts", "artifacts.json");
  let index = await core.readJson(indexPath, null);
  if (!index) {
    index = { artifacts: [] };
    // 索引缺失时退回目录扫描，报告仍然可用
    try {
      const entries = await fsp.readdir(path.join(root, "artifacts"), { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const meta = await core.readJson(path.join(root, "artifacts", e.name, "artifact.json"), null);
        if (meta) index.artifacts.push({ name: e.name, latestVersion: Math.max(0, ...(meta.versions ?? []).map((v) => Number(v.version) || 0)) });
      }
      if (index.artifacts.length) warnings.push("artifacts/artifacts.json 缺失，已回退扫描 artifacts/*/artifact.json（建议用 artifact_save 重建索引）。");
    } catch {
      /* 没有工件目录：正常 */
    }
  }

  const out = [];
  for (const item of Array.isArray(index.artifacts) ? index.artifacts : []) {
    const name = String(item?.name ?? "").trim();
    if (!name) continue;
    const dir = path.join(root, "artifacts", name);
    const meta = await core.readJson(path.join(dir, "artifact.json"), null);
    if (!meta) {
      warnings.push(`工件 ${name} 的 artifact.json 缺失，已跳过（目录：artifacts/${name}）。`);
      continue;
    }
    const versions = (Array.isArray(meta.versions) ? meta.versions : [])
      .map((v) => ({
        version: Number(v.version) || 0,
        created: v.created || "",
        author: v.author || "model",
        deprecated: v.deprecated ?? null,
        provenance: {
          command: v.provenance?.command ?? "",
          inputs: Array.isArray(v.provenance?.inputs) ? v.provenance.inputs : [],
          inputHashes: Array.isArray(v.provenance?.inputHashes) ? v.provenance.inputHashes : [],
          envFile: v.provenance?.envFile ?? null,
          notes: v.provenance?.notes ?? "",
          environment: v.provenance?.environment ?? "",
        },
        files: (Array.isArray(v.files) ? v.files : [])
          .map((f) => ({
            path: String(f.path ?? ""),
            sha256: String(f.sha256 ?? ""),
            size: Number(f.size) || 0,
            linkedFrom: f.linkedFrom ?? "",
          }))
          .filter((f) => f.path),
      }))
      .sort((a, b) => a.version - b.version);
    const latest = versions.length ? versions[versions.length - 1] : null;
    const deprecated = meta.deprecated ?? item.deprecated ?? null;
    const hasProvenance = existsSync(path.join(dir, "provenance.md"));
    const hasMeta = existsSync(path.join(dir, "artifact.json"));
    if (!versions.length) warnings.push(`工件 ${name} 没有任何版本记录，已跳过。`);
    out.push({
      name,
      description: item.description || meta.description || "",
      tags: Array.isArray(item.tags) ? item.tags : Array.isArray(meta.tags) ? meta.tags : [],
      updatedAt: item.updatedAt || meta.updatedAt || latest?.created || "",
      deprecated,
      versions,
      latest,
      hasProvenance,
      hasMeta,
      dirRel: posix(path.join("artifacts", name)),
    });
  }
  out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return out;
}

async function listFiles(root, relDir, { max = MAX_LISTED_FILES } = {}) {
  const abs = path.join(root, relDir);
  let entries;
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true });
  } catch {
    return { files: [], truncated: false };
  }
  const files = [];
  let truncated = false;
  const walk = async (dirAbs, dirRel) => {
    let list;
    try {
      list = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of list) {
      if (files.length >= max) {
        truncated = true;
        return;
      }
      const childAbs = path.join(dirAbs, e.name);
      const childRel = posix(path.join(dirRel, e.name));
      if (e.isDirectory()) await walk(childAbs, childRel);
      else if (e.isFile()) {
        const st = await fsp.stat(childAbs).catch(() => null);
        if (st) files.push({ path: childRel, size: st.size });
      }
    }
  };
  await walk(abs, relDir);
  return { files, truncated };
}

async function loadEnvFiles(root) {
  const dir = path.join(root, "envs");
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isFile()) continue;
    if (!ENV_EXTS.has(path.extname(e.name).toLowerCase())) continue;
    const abs = path.join(dir, e.name);
    const st = await fsp.stat(abs).catch(() => null);
    if (!st) continue;
    let sha256 = null;
    if (st.size <= HASH_SIZE_LIMIT) sha256 = await core.sha256Stream(abs).catch(() => null);
    out.push({ path: posix(path.join("envs", e.name)), size: st.size, sha256 });
  }
  return out;
}

async function loadNgsRuns(root) {
  const data = await core.readJson(path.join(root, ".dsh", "ngs", "runs.json"), null);
  const runs = Array.isArray(data?.runs) ? data.runs : [];
  return runs.map((r) => ({
    run_id: String(r.run_id ?? ""),
    plan_id: String(r.plan_id ?? ""),
    display_name: String(r.display_name ?? ""),
    engine: String(r.engine ?? ""),
    status: String(r.status ?? "unknown"),
    target: r.target?.host ? `ssh:${r.target.host}` : String(r.target?.target_id ?? "local"),
    started_at: r.started_at || "",
    completed_at: r.completed_at || "",
    returncode: r.returncode ?? null,
    command: Array.isArray(r.command) ? r.command : [],
    cwd: String(r.cwd ?? ""),
    failure_summary: r.failure_summary ?? null,
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
  }));
}

async function loadSources(root, cfg, warnings) {
  const manifestPath = path.join(root, "research-manifest.json");
  const raw = await core.readJson(manifestPath, null);
  if (!raw) {
    throw core.sciErr(
      "ERR_NOT_INIT",
      `项目未初始化（${root} 缺少 research-manifest.json）。请先在科学模式调用 research_init，再生成报告。`
    );
  }
  const manifest = normalizeManifest(raw);
  const artifacts = await loadArtifacts(root, warnings);

  // 评审：以 manifest 为准，磁盘上的孤儿目录给出提示
  const reviews = manifest.reviews.map((r) => ({
    ...r,
    rel: posix(path.join("reviews", r.id, "report.md")),
  }));
  try {
    const dirs = await fsp.readdir(path.join(root, "reviews"), { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      if (reviews.some((r) => r.id === d.name)) continue;
      if (existsSync(path.join(root, "reviews", d.name, "report.md"))) {
        warnings.push(`发现未登记到研究清单的评审目录 reviews/${d.name}（报告未纳入该评审）。`);
      }
    }
  } catch {
    /* 没有 reviews 目录：正常 */
  }

  // 技术路线图（可选）
  let roadmap = null;
  if (cfg.includeRoadmap) {
    roadmap = await loadRoadmap(root).catch((err) => {
      warnings.push(`技术路线图读取失败，已跳过路线图页：${err?.message ?? err}`);
      return null;
    });
    if (roadmap && !roadmap.nodes.length) roadmap = null;
  }

  const ngsRuns = cfg.includeNgs ? await loadNgsRuns(root) : [];
  const envFiles = await loadEnvFiles(root);
  const manuscript = await listFiles(root, "manuscript", { max: 200 });

  const dirNames = ["data", "analyses", "figures", "literature", "experiments", "manuscript", "envs", "artifacts", "reviews", cfg.outDir];
  const dirs = [];
  for (const d of dirNames) {
    try {
      const entries = await fsp.readdir(path.join(root, d), { withFileTypes: true });
      dirs.push({ name: d, entries: entries.length, exists: true });
    } catch {
      dirs.push({ name: d, entries: 0, exists: false });
    }
  }

  return {
    root,
    manifest,
    manifestRel: "research-manifest.json",
    artifacts,
    reviews,
    roadmap,
    roadmapRel: ".dsh/roadmap.json",
    ngsRuns,
    ngsRel: ".dsh/ngs/runs.json",
    envFiles,
    manuscript,
    dirs,
  };
}

function pendingReviews(sources) {
  const m = sources.manifest;
  const out = [];
  const seen = new Set();
  for (const h of m.hypotheses) {
    const ids = h.reviews.filter((id) => m.reviews.some((r) => r.id === id));
    const last = ids.length ? m.reviews.find((r) => r.id === ids[ids.length - 1]) : null;
    if (last && PENDING_VERDICTS.includes(last.verdict) && !seen.has(last.id)) {
      seen.add(last.id);
      out.push({ id: last.id, target: last.target, verdict: last.verdict, scope: `假设 ${h.id}` });
    }
  }
  for (const e of m.experiments) {
    const ids = e.reviews.filter((id) => m.reviews.some((r) => r.id === id));
    const last = ids.length ? m.reviews.find((r) => r.id === ids[ids.length - 1]) : null;
    if (last && PENDING_VERDICTS.includes(last.verdict) && !seen.has(last.id)) {
      seen.add(last.id);
      out.push({ id: last.id, target: last.target, verdict: last.verdict, scope: `实验 ${e.id}` });
    }
  }
  return out;
}

function hypothesisLabel(m, id) {
  const h = m.hypotheses.find((x) => x.id === id);
  return h ? `${h.id}` : id || "—";
}

function countBy(list, key) {
  const out = {};
  for (const it of list) {
    const k = String(it[key] ?? "");
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

// ── 资产（工件图片）─────────────────────────────────────────────────────────

function planAssets(sources, cfg, outDirRel, warnings) {
  const copy = [];
  const skipped = [];
  let totalBytes = 0;
  for (const a of sources.artifacts) {
    if (a.deprecated) continue;
    const v = a.latest;
    if (!v) continue;
    if (v.deprecated) continue;
    for (const f of v.files) {
      if (!isImageFile(f.path)) continue;
      const safe = safeRel(f.path);
      if (!safe) {
        skipped.push({ artifact: a.name, version: v.version, path: f.path, size: f.size, reason: "路径不安全" });
        continue;
      }
      if (f.size > cfg.maxFigureBytes) {
        skipped.push({ artifact: a.name, version: v.version, path: f.path, size: f.size, reason: "超过单图大小上限" });
        continue;
      }
      if (totalBytes + f.size > cfg.maxTotalAssetBytes) {
        skipped.push({ artifact: a.name, version: v.version, path: f.path, size: f.size, reason: "超过图片总大小上限" });
        continue;
      }
      const from = posix(path.join("artifacts", a.name, `v${v.version}`, safe));
      const to = posix(path.join("assets", "artifacts", a.name, `v${v.version}`, safe));
      copy.push({ artifact: a.name, version: v.version, from, to, size: f.size });
      totalBytes += f.size;
    }
  }
  if (skipped.length) {
    warnings.push(`有 ${skipped.length} 张工件图片未纳入站点（大小/路径限制），详见 report.json 的 assets.skipped。`);
  }
  return { copy, skipped, totalBytes, outDirRel };
}

async function copyAssets(root, outAbs, plan) {
  const copied = [];
  const failed = [];
  for (const item of plan.copy) {
    const src = withinRoot(root, item.from);
    const dst = path.join(outAbs, item.to);
    try {
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.copyFile(src, dst);
      copied.push(item);
    } catch (err) {
      failed.push({ ...item, error: String(err?.message ?? err) });
    }
  }
  return { copied, failed };
}

// ── Quarto 探测与渲染 ───────────────────────────────────────────────────────

function quartoCandidates(root, cfg) {
  const out = [];
  const push = (p, source) => {
    if (!p) return;
    const s = String(p).trim();
    if (!s) return;
    if (!out.some((x) => x.path === s)) out.push({ path: s, source });
  };

  if (cfg.quartoPath) {
    const p = cfg.quartoPath;
    if (/\bquarto(\.exe)?$/i.test(p) || existsSync(p) && !existsSync(path.join(p, "bin"))) push(p, "config.quartoPath");
    else push(path.join(p, "bin", "quarto"), "config.quartoPath");
  }
  if (process.env.QUARTO_BIN) push(process.env.QUARTO_BIN, "env:QUARTO_BIN");
  if (process.env.QUARTO_PATH) push(path.join(process.env.QUARTO_PATH, "bin", "quarto"), "env:QUARTO_PATH");

  for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    push(path.join(dir, process.platform === "win32" ? "quarto.exe" : "quarto"), "PATH");
  }
  const home = os.homedir();
  const common = [
    "/opt/quarto/bin/quarto",
    "/usr/local/bin/quarto",
    "/usr/bin/quarto",
    "/opt/homebrew/bin/quarto",
    "/snap/bin/quarto",
    "/Applications/quarto/bin/quarto",
    path.join(home, "Applications", "quarto", "bin", "quarto"),
    path.join(home, ".local", "bin", "quarto"),
    path.join(home, "bin", "quarto"),
    path.join(root, ".tools", "quarto", "bin", "quarto"),
    path.join(root, "tools", "quarto", "bin", "quarto"),
  ];
  if (process.platform === "win32") {
    const exe = "quarto.exe";
    if (process.env.LOCALAPPDATA) {
      common.push(path.join(process.env.LOCALAPPDATA, "Programs", "Quarto", "bin", exe));
    }
    common.push("C:\\Program Files\\Quarto\\bin\\quarto.exe");
  }
  for (const p of common) push(p, "common");
  return out;
}

async function isExecutable(p) {
  try {
    const st = await fsp.stat(p);
    if (!st.isFile()) return false;
    await fsp.access(p, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function runProcess(bin, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, {
        cwd,
        env: env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      resolve({ code: null, stdout: "", stderr: "", spawnError: String(err?.message ?? err), timedOut: false });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const cap = (s, chunk) => {
      s += chunk;
      return s.length > 40000 ? s.slice(-40000) : s;
    };
    child.stdout.on("data", (d) => {
      stdout = cap(stdout, d.toString());
    });
    child.stderr.on("data", (d) => {
      stderr = cap(stderr, d.toString());
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* 已退出 */
      }
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, spawnError: String(err?.message ?? err), timedOut });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, signal, timedOut, spawnError: null });
    });
  });
}

async function findQuarto(root, cfg, cache) {
  if (cache.quarto) return cache.quarto;
  const tried = [];
  for (const c of quartoCandidates(root, cfg)) {
    if (!(await isExecutable(c.path))) {
      tried.push({ path: c.path, source: c.source, ok: false });
      continue;
    }
    tried.push({ path: c.path, source: c.source, ok: true });
    const v = await runProcess(c.path, ["--version"], { cwd: root, timeoutMs: 15000 });
    const version = String(v.stdout || "").split("\n").find((l) => /^\d+\.\d+/.test(l.trim()))?.trim() ?? null;
    cache.quarto = { found: true, path: c.path, source: c.source, version, tried };
    return cache.quarto;
  }
  // 不缓存「没找到」：宿主进程是长驻的，用户可能随后安装 Quarto 再重试。
  return { found: false, path: null, version: null, tried };
}

const CACHE_PERMISSION_RE =
  /Permission denied|PermissionDenied|unable to open database file|EACCES|Operation not permitted|Read-only file system/i;

async function renderSite(root, outAbs, cfg, quarto, cache) {
  const started = Date.now();
  const attempts = [];
  const base = { cwd: root, timeoutMs: cfg.timeoutMs };

  const runOnce = async (label, env) => {
    if (label === "isolated-home") await fsp.mkdir(path.join(root, ".dsh", "quarto-home"), { recursive: true });
    const r = await runProcess(quarto.path, ["render", outAbs], { ...base, env });
    attempts.push({
      label,
      code: r.code,
      timedOut: r.timedOut,
      signal: r.signal ?? null,
      spawnError: r.spawnError ?? null,
      stderrTail: r.stderr.slice(-4000),
      stdoutTail: r.stdout.slice(-2000),
    });
    return r;
  };

  let result;
  let mode = "normal";
  if (cfg.isolateHome === "always") {
    mode = "isolated-home";
    result = await runOnce(mode, isolatedHomeEnv(root));
  } else {
    result = await runOnce("normal", process.env);
    if (result.code !== 0 && cfg.isolateHome === "auto" && CACHE_PERMISSION_RE.test(`${result.stderr}\n${result.stdout}`)) {
      // 常见于受限沙箱：Quarto 想写 ~/Library/Caches 却被拒绝。用项目内 HOME 重试一次。
      mode = "isolated-home";
      result = await runOnce(mode, isolatedHomeEnv(root));
    }
  }

  const ok = result.code === 0 && !result.timedOut && !result.spawnError;
  const siteAbs = path.join(outAbs, "_site");
  const indexAbs = path.join(siteAbs, "index.html");
  const indexExists = existsSync(indexAbs);
  return {
    ok: ok && indexExists,
    rendered: ok && indexExists,
    mode,
    attempts,
    durationMs: Date.now() - started,
    siteAbs,
    indexAbs,
    indexExists,
    timedOut: result.timedOut,
    exitCode: result.code,
    stderrTail: result.stderr.slice(-4000),
    stdoutTail: result.stdout.slice(-2000),
    spawnError: result.spawnError ?? null,
  };
}

function isolatedHomeEnv(root) {
  const home = path.join(root, ".dsh", "quarto-home");
  return {
    ...process.env,
    HOME: home,
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
  };
}

// ── 页面内容 ────────────────────────────────────────────────────────────────

function autoSummary(c) {
  const m = c.sources.manifest;
  const counts = countBy(m.hypotheses, "status");
  const parts = [];
  parts.push(
    `本报告汇总了项目「${m.project.title}」自 ${fmtTime(m.project.created)} 以来的研究状态：` +
      `${m.hypotheses.length} 条假设、${m.experiments.length} 个实验、${c.sources.artifacts.length} 个工件、` +
      `${m.reviews.length} 次评审；当前处于「${PHASE_LABEL[m.loop.phase]}」阶段（第 ${m.loop.iteration} 轮迭代）。`
  );
  const hypBits = [];
  for (const st of ["supported", "refuted", "inconclusive", "testing", "proposed"]) {
    if (counts[st]) hypBits.push(`${counts[st]} 条${HYP_STATUS_LABEL[st]}`);
  }
  if (hypBits.length) parts.push(`假设分布：${hypBits.join("、")}。`);
  const pend = pendingReviews(c.sources);
  if (pend.length) {
    parts.push(`有 ${pend.length} 条评审意见仍待处理（${pend.map((p) => p.id).join("、")}），相关论断在处置前不宜当作定论。`);
  } else if (m.reviews.length) {
    parts.push("当前没有待处理的评审意见。");
  } else {
    parts.push("项目尚无独立评审记录。");
  }
  parts.push("各页数据均直接来自 research-manifest.json、artifacts/、reviews/ 与 .dsh/ 下的结构化记录，可随数据更新重新生成本报告。");
  return parts.join("\n\n");
}

async function summarySection(c) {
  if (c.sections.summary && c.sections.summary.trim()) {
    return { markdown: c.sections.summary.trim(), source: "sections" };
  }
  const narrative = await readNarrative(c);
  if (narrative.text) return { markdown: narrative.text, source: "narrative.md" };
  return { markdown: autoSummary(c), source: "auto" };
}

async function readNarrative(c) {
  const abs = path.join(c.outAbs, NARRATIVE_FILE);
  try {
    const st = await fsp.stat(abs);
    if (!st.isFile()) return { text: "", truncated: false };
    const raw = await readTextCapped(abs, Math.max(1024 * 1024, c.cfg.maxInlineChars * 8));
    if (raw === null) return { text: "", truncated: false };
    const t = truncateText(stripFrontMatter(raw).trim(), c.cfg.maxInlineChars);
    return { text: t.text, truncated: t.truncated, rel: posix(path.join(c.outDirRel, NARRATIVE_FILE)) };
  } catch {
    return { text: "", truncated: false };
  }
}

function pendingNotice(c, pending) {
  if (!pending.length) return "";
  const rows = pending.map((p) => [
    `<strong>${esc(p.id)}</strong>`,
    esc(p.target),
    badge(VERDICT_LABEL[p.verdict], VERDICT_CLASS[p.verdict]),
    esc(p.scope),
    linkTo(c.outDirRel, posix(path.join("reviews", p.id, "report.md")), "report.md"),
  ]);
  return callout(
    "warning",
    "待处理评审",
    `${htmlTable(["评审", "对象", "结论", "范围", "详情"], rows)}\n\n这些评审意见尚未处置，涉及的研究结论请按评审意见修订后再引用。`
  );
}

function historyRows(c, limit, { reverse = true } = {}) {
  let hist = c.sources.manifest.loop.history;
  if (limit && hist.length > limit) hist = hist.slice(-limit);
  if (reverse) hist = [...hist].reverse();
  return hist.map((h) => [
    fmtTime(h.at),
    String(h.iteration),
    esc(PHASE_LABEL[h.phase] ?? h.phase ?? "—"),
    esc(h.action),
    esc(h.detail),
  ]);
}

// index.qmd
async function indexPage(c) {
  const m = c.sources.manifest;
  const count = countBy(m.hypotheses, "status");
  const pending = pendingReviews(c.sources);
  const summary = await summarySection(c);
  const artifacts = c.sources.artifacts;
  const expRunning = m.experiments.filter((e) => e.status === "running").length;

  const items = [
    { value: m.hypotheses.length, label: "假设", hint: `${count.supported ?? 0} 支持 · ${count.refuted ?? 0} 否定 · ${count.testing ?? 0} 验证中` },
    { value: m.experiments.length, label: "实验", hint: expRunning ? `${expRunning} 个运行中` : "全部已结束 / 待开始" },
    { value: artifacts.length, label: "工件", hint: artifacts.reduce((s, a) => s + a.versions.length, 0) + " 个版本" },
    { value: m.reviews.length, label: "评审", hint: pending.length ? `${pending.length} 条待处理` : "无待处理" },
    { value: m.loop.iteration, label: "迭代轮次", hint: PHASE_LABEL[m.loop.phase] },
  ];

  const nav = (c.pageDefs ?? [])
    .filter((p) => p.file !== "index.qmd")
    .map(
      (p) =>
        `<a class="rp-nav-card" href="${encodeURI(p.file.replace(/\.qmd$/, ".html"))}"><span class="rp-nav-card-title">${esc(
          p.title
        )}</span><span class="rp-nav-card-desc">${esc(p.desc)}</span></a>`
    )
    .join("");

  const manuscript = c.sources.manuscript;
  const manuscriptBlock = manuscript.files.length
    ? htmlTable(
        ["文件", "大小"],
        manuscript.files.map((f) => [linkTo(c.outDirRel, f.path, f.path), esc(fmtBytes(f.size))]),
        { align: ["", "right"] }
      )
    : `<p class="rp-muted">尚无 manuscript/ 交付物。论文草稿可从工件与方法学出发，按 manuscript-writing 技能逐节写成。</p>`;

  const body = blocks([
    `# ${esc(m.project.title)}`,
    "",
    `<p class="rp-lede">${esc(c.subtitle)}</p>`,
    "",
    metricsGrid(items),
    "",
    "## 研究问题",
    "",
    `<blockquote class="rp-question"><p>${esc(m.question.text || "（尚未设定研究问题；可在科学模式用 research_hypothesis 的 question 参数或 research_init 设定）")}</p></blockquote>`,
    "",
    `## 摘要（${esc(summary.source === "auto" ? "自动生成" : "手写")}）`,
    "",
    summary.markdown,
    "",
    c.sections.conclusion && c.sections.conclusion.trim() ? "## 结论" : null,
    c.sections.conclusion && c.sections.conclusion.trim() ? "" : null,
    c.sections.conclusion && c.sections.conclusion.trim() ? c.sections.conclusion.trim() : null,
    "",
    pendingNotice(c, pending),
    pending.length ? "" : null,
    "## 循环阶段",
    "",
    phaseStepper(m.loop.phase),
    "",
    `<p class="rp-muted">阶段只允许前进（回退需配置 allowPhaseRewind）；第 ${m.loop.iteration} 轮迭代。完整的循环历史见 <a href="${encodeURI(
      "question.html"
    )}">研究问题与循环</a>。</p>`,
    "",
    "## 最近循环历史",
    "",
    m.loop.history.length
      ? htmlTable(["时间", "迭代", "阶段", "动作", "详情"], historyRows(c, 8))
      : `<p class="rp-muted">尚无循环历史记录。</p>`,
    "",
    "## 报告导航",
    "",
    `<div class="rp-grid">${nav}</div>`,
    "",
    "## 论文与交付物",
    "",
    manuscriptBlock,
    manuscript.truncated ? `\n<p class="rp-muted">（文件过多，仅列出前 ${c.cfg.maxListedFiles} 个）</p>` : "",
  ]);

  return { file: "index.qmd", title: "项目概览", nav: "概览", desc: "关键指标、研究问题摘要、循环阶段与导航", body };
}

// question.qmd
function questionPage(c) {
  const m = c.sources.manifest;
  const hist = historyRows(c, 0, { reverse: false });
  const questionUpdates = m.loop.history.filter((h) => h.action === "findings" && /下一轮问题/.test(h.detail));
  const updateRows = questionUpdates.map((h) => [
    fmtTime(h.at),
    String(h.iteration),
    esc(h.detail.replace(/^.*下一轮问题：/, "")),
  ]);

  const body = blocks([
    "## 当前研究问题",
    "",
    `<blockquote class="rp-question"><p>${esc(m.question.text || "（尚未设定）")}</p></blockquote>`,
    "",
    kv([
      ["最后更新", fmtTime(m.question.updatedAt)],
      ["当前阶段", esc(PHASE_LABEL[m.loop.phase])],
      ["已完成迭代", String(m.loop.iteration)],
      ["项目状态", esc(m.project.status)],
    ]),
    "",
    "## 循环进度",
    "",
    phaseStepper(m.loop.phase),
    "",
    "研究循环按 Question → Hypothesis → Experiment → Observe → Analyze → Conclude 推进；每轮以 `research_findings` 的 nextQuestion 开启下一轮（iteration + 1）。",
    "",
    "## 问题演变",
    "",
    updateRows.length
      ? htmlTable(["时间", "迭代", "新的研究问题"], updateRows)
      : `<p class="rp-muted">尚无「下一轮问题」记录。</p>`,
    "",
    "## 完整循环历史",
    "",
    hist.length
      ? htmlTable(["时间", "迭代", "阶段", "动作", "详情"], hist)
      : `<p class="rp-muted">尚无循环历史记录。</p>`,
  ]);

  return { file: "question.qmd", title: "研究问题与循环", nav: "研究问题", desc: "研究问题的演变、阶段进度与完整循环历史", body };
}

// hypotheses.qmd
function hypothesesPage(c) {
  const m = c.sources.manifest;
  const rows = m.hypotheses.map((h) => [
    `<strong>${esc(h.id)}</strong>`,
    esc(h.text),
    badge(HYP_STATUS_LABEL[h.status], HYP_STATUS_CLASS[h.status]),
    h.experiments.length ? h.experiments.map((id) => esc(id)).join("、") : "—",
    h.reviews.length ? h.reviews.map((rid) => esc(rid)).join("、") : "—",
    fmtTime(h.updatedAt || h.created),
  ]);

  const cards = m.hypotheses.map((h) => {
    const reviewIds = h.reviews.filter((rid) => m.reviews.some((r) => r.id === rid));
    const reviewRows = reviewIds.map((rid) => {
      const r = m.reviews.find((x) => x.id === rid);
      return [
        `<strong>${esc(rid)}</strong>`,
        badge(VERDICT_LABEL[r.verdict], VERDICT_CLASS[r.verdict]),
        fmtTime(r.created),
        linkTo(c.outDirRel, posix(path.join("reviews", rid, "report.md")), "report.md"),
      ];
    });
    return card(
      blocks([
        `## ${esc(h.id)} ${badge(HYP_STATUS_LABEL[h.status], HYP_STATUS_CLASS[h.status])}`,
        "",
        h.text ? esc(h.text) : `<span class="rp-muted">（假设文本缺失）</span>`,
        "",
        kv([
          ["状态", esc(HYP_STATUS_LABEL[h.status])],
          ["关联实验", h.experiments.length ? h.experiments.map((id) => esc(id)).join("、") : "—"],
          ["创建", fmtTime(h.created)],
          ["更新", fmtTime(h.updatedAt)],
        ]),
        "",
        reviewIds.length
          ? `**相关评审**\n\n${htmlTable(["评审", "结论", "时间", "详情"], reviewRows)}`
          : `<p class="rp-muted">尚无关联评审。</p>`,
      ])
    );
  });

  const body = blocks([
    `<p class="rp-lede">假设是研究循环的可证伪陈述：状态只能从 proposed → testing → supported/refuted/inconclusive 推进，结论须由实验发现或评审产生。</p>`,
    "",
    "## 总览",
    "",
    rows.length
      ? htmlTable(["ID", "假设", "状态", "关联实验", "评审", "更新时间"], rows)
      : `<p class="rp-muted">尚未登记假设。用 research_hypothesis 添加 H1/H2/…。</p>`,
    "",
    "## 逐条假设",
    "",
    cards.length ? cards.join("\n\n") : "",
  ]);

  return { file: "hypotheses.qmd", title: "假设与验证", nav: "假设", desc: "每条假设的状态、关联实验与评审结论", body };
}

// experiments.qmd
async function experimentsPage(c) {
  const m = c.sources.manifest;
  const rows = m.experiments.map((e) => [
    `<strong>${esc(e.id)}</strong>`,
    esc(e.title),
    badge(EXP_STATUS_LABEL[e.status], EXP_STATUS_CLASS[e.status]),
    e.hypothesis ? esc(e.hypothesis) : "—",
    e.reviews.length ? e.reviews.map((r) => esc(r)).join("、") : "—",
    fmtTime(e.concludedAt || e.updatedAt || e.created),
  ]);

  const cards = [];
  let anyTruncated = false;
  for (const e of m.experiments) {
    const dirRel = posix(path.join("experiments", e.id));
    let designText = "";
    let logText = "";
    let truncated = false;
    try {
      const designRaw = await readTextCapped(path.join(c.root, dirRel, "design.md"), Math.max(1024 * 1024, c.cfg.maxInlineChars * 8));
      if (designRaw === null) throw new Error("missing design.md");
      const t = truncateText(stripFrontMatter(designRaw), c.cfg.maxInlineChars);
      designText = demoteHeadings(t.text, 3);
      truncated = truncated || t.truncated;
    } catch {
      /* 缺失不阻断 */
    }
    try {
      const logRaw = await readTextCapped(path.join(c.root, dirRel, "log.md"), Math.max(1024 * 1024, c.cfg.maxInlineChars * 8), { tail: true });
      if (logRaw === null) throw new Error("missing log.md");
      const t = truncateText(stripFrontMatter(logRaw), c.cfg.maxInlineChars, { tail: true });
      logText = demoteHeadings(t.text, 3);
      truncated = truncated || t.truncated;
    } catch {
      /* 缺失不阻断 */
    }
    anyTruncated = anyTruncated || truncated;
    const results = await listFiles(c.root, posix(path.join(dirRel, "results")), { max: c.cfg.maxListedFiles });
    const resultRows = results.files.map((f) => [
      linkTo(c.outDirRel, f.path, f.path.replace(`${dirRel}/results/`, "")),
      esc(fmtBytes(f.size)),
    ]);

    cards.push(
      card(
        blocks([
          `## ${esc(e.id)} · ${esc(e.title)} ${badge(EXP_STATUS_LABEL[e.status], EXP_STATUS_CLASS[e.status])}`,
          "",
          kv([
            ["关联假设", e.hypothesis ? esc(e.hypothesis) : "—"],
            ["状态", esc(EXP_STATUS_LABEL[e.status])],
            ["创建", fmtTime(e.created)],
            ["结束", e.concludedAt ? fmtTime(e.concludedAt) : "—"],
            ["目录", linkTo(c.outDirRel, dirRel, `${dirRel}/`)],
          ]),
          "",
          e.hypothesis
            ? `<p class="rp-muted">假设 ${esc(e.hypothesis)} 的状态见「<a href="hypotheses.html">假设与验证</a>」。</p>`
            : "",
          "",
          "### 实验设计",
          "",
          designText || `<p class="rp-muted">design.md 缺失。</p>`,
          "",
          "### 运行日志与发现",
          "",
          logText || `<p class="rp-muted">log.md 缺失。</p>`,
          "",
          "### 结果文件",
          "",
          resultRows.length
            ? htmlTable(["文件", "大小"], resultRows, { align: ["", "right"] })
            : `<p class="rp-muted">results/ 下暂无文件。</p>`,
          results.truncated ? `<p class="rp-muted">（文件过多，仅列出前 ${c.cfg.maxListedFiles} 个）</p>` : "",
        ])
      )
    );
  }

  const body = blocks([
    `<p class="rp-lede">每个实验都有独立的目录（design.md / log.md / code/ / results/），报告内联设计、日志与结果文件清单，便于评审与复现。</p>`,
    "",
    truncatedNote(c, anyTruncated),
    "",
    "## 总览",
    "",
    rows.length
      ? htmlTable(["ID", "实验", "状态", "假设", "评审", "结束/更新"], rows)
      : `<p class="rp-muted">尚未登记实验。用 research_experiment 创建 E01/E02/…。</p>`,
    "",
    "## 逐条实验",
    "",
    cards.length ? cards.join("\n\n") : "",
  ]);

  return { file: "experiments.qmd", title: "实验", nav: "实验", desc: "实验设计、运行日志、发现与结果文件", body };
}

function truncatedNote(c, hasTruncated) {
  return hasTruncated
    ? `<p class="rp-muted">部分长文本按 maxInlineChars=${c.cfg.maxInlineChars} 截断，完整内容请打开 experiments/ 下的原始文件。</p>`
    : "";
}

// artifacts.qmd
function artifactsPage(c) {
  const arts = c.sources.artifacts;
  const rows = arts.map((a) => [
    `<strong>${esc(a.name)}</strong>`,
    esc(a.description || "—"),
    a.latest ? `v${a.latest.version}` : "—",
    String(a.versions.length),
    a.tags.length ? a.tags.map((t) => `<span class="rp-tag">${esc(t)}</span>`).join("") : "—",
    a.deprecated ? badge("已废弃", "bad") : badge("在用", "ok"),
    fmtTime(a.updatedAt),
  ]);

  const totalFiles = arts.reduce((s, a) => s + (a.latest?.files.length ?? 0), 0);
  const totalBytes = arts.reduce((s, a) => s + (a.latest?.files.reduce((x, f) => x + f.size, 0) ?? 0), 0);

  let figureNo = 0; // 工件页内的图片统一编号，便于在正文/评审里引用「图 N」
  const cards = arts.map((a) => {
    const v = a.latest;
    const versionRows = [...a.versions].reverse().map((x) => [
      `<strong>v${x.version}</strong>`,
      fmtTime(x.created),
      esc(x.author),
      String(x.files.length),
      x.provenance.command ? code(x.provenance.command) : "—",
      x.deprecated ? badge("已废弃", "bad") : "",
    ]);
    const fileRows = v
      ? v.files.map((f) => [
          esc(f.path),
          `<code class="rp-hash">${esc(shortHash(f.sha256, 16))}</code>`,
          esc(fmtBytes(f.size)),
          f.linkedFrom ? esc(`复用 ${f.linkedFrom}`) : "复制",
        ])
      : [];
    const inputRows = (v?.provenance.inputs ?? []).map((inp) => {
      const h = (v.provenance.inputHashes ?? []).find((x) => x.path === inp);
      return [esc(inp), h ? `<code class="rp-hash">${esc(shortHash(h.sha256, 16))}</code>` : "—"];
    });
    const assetItems = c.assetPlan.copy.filter((x) => x.artifact === a.name);
    const figures = assetItems.map((x) => {
      figureNo += 1;
      const name = x.from.replace(`artifacts/${a.name}/v${x.version}/`, "");
      return { href: x.to, alt: `${a.name} v${x.version} ${name}`, caption: `图 ${figureNo} · ${name}` };
    });
    const versionRel = v ? posix(path.join(a.dirRel, `v${v.version}`)) : a.dirRel;

    return card(
      blocks([
        `## ${esc(a.name)} ${a.deprecated ? badge("已废弃", "bad") : ""}`,
        "",
        a.description ? esc(a.description) : `<p class="rp-muted">（无描述）</p>`,
        "",
        a.deprecated
          ? callout(
              "caution",
              "已废弃",
              `该工件于 ${fmtTime(a.deprecated.at)} 被标记废弃${a.deprecated.reason ? `：${esc(a.deprecated.reason)}` : "（未注明原因）"}。引用前请确认是否有更新的替代工件。`
            )
          : "",
        a.deprecated ? "" : "",
        kv([
          ["最新版本", v ? `v${v.version}` : "—"],
          ["版本数", String(a.versions.length)],
          ["标签", a.tags.length ? a.tags.map((t) => `<span class="rp-tag">${esc(t)}</span>`).join("") : "—"],
          ["更新时间", fmtTime(a.updatedAt)],
          ["目录", linkTo(c.outDirRel, a.dirRel, `${a.dirRel}/`)],
          ["元数据", a.hasMeta ? linkTo(c.outDirRel, posix(path.join(a.dirRel, "artifact.json")), "artifact.json") : "—"],
          ["溯源日志", a.hasProvenance ? linkTo(c.outDirRel, posix(path.join(a.dirRel, "provenance.md")), "provenance.md") : "—"],
        ]),
        "",
        "### 版本历史",
        "",
        versionRows.length
          ? htmlTable(["版本", "时间", "作者", "文件数", "命令", ""], versionRows)
          : `<p class="rp-muted">无版本记录。</p>`,
        "",
        v ? "### 最新版本溯源" : "",
        v ? "" : "",
        v
          ? kv([
              ["版本", `v${v.version}`],
              ["时间", fmtTime(v.created)],
              ["作者", esc(v.author)],
              ["环境", v.provenance.environment ? code(v.provenance.environment) : "—"],
              ["环境文件", v.provenance.envFile ? `${code(v.provenance.envFile.path)} <span class="rp-muted">sha256 ${esc(shortHash(v.provenance.envFile.sha256, 16))}</span>` : "—"],
            ])
          : "",
        v && v.provenance.command ? `**命令**\n\n${FENCE}bash\n${v.provenance.command}\n${FENCE}` : "",
        v && v.provenance.notes ? `**备注**\n\n${esc(v.provenance.notes)}` : "",
        v && inputRows.length ? `**输入**\n\n${htmlTable(["输入", "SHA-256"], inputRows)}` : "",
        v && v.files.length ? `**文件**\n\n${htmlTable(["文件", "SHA-256", "大小", "来源"], fileRows, { align: ["", "", "right", ""] })}` : "",
        v && figures.length ? `**图片**\n\n${gallery(figures)}` : "",
        v
          ? `\n<p class="rp-muted">完整溯源见 ${linkTo(c.outDirRel, posix(path.join(a.dirRel, "artifact.json")), "artifact.json")}；版本文件位于 ${linkTo(
              c.outDirRel,
              versionRel,
              `${versionRel}/`
            )}。</p>`
          : "",
      ])
    );
  });

  const body = blocks([
    `<p class="rp-lede">工件是带版本与溯源的交付物：每个版本记录命令、输入哈希、环境与文件 SHA-256。下方图片直接从工件版本复制进站点，其余文件可从目录链接打开。</p>`,
    "",
    metricsGrid([
      { value: arts.length, label: "工件", hint: `${arts.reduce((s, a) => s + a.versions.length, 0)} 个版本` },
      { value: totalFiles, label: "最新版本文件", hint: fmtBytes(totalBytes) },
      { value: arts.filter((a) => a.deprecated).length, label: "已废弃", hint: "引用前请确认替代" },
    ]),
    "",
    "## 工件总览",
    "",
    rows.length
      ? htmlTable(["名称", "描述", "最新", "版本数", "标签", "状态", "更新"], rows)
      : `<p class="rp-muted">尚无工件。用 artifact_save 归档重要结果（数据表、图、变异列表等）。</p>`,
    "",
    "## 逐件溯源",
    "",
    cards.length ? cards.join("\n\n") : "",
  ]);

  return { file: "artifacts.qmd", title: "工件与溯源", nav: "工件", desc: "版本化结果、命令、输入哈希与图片", body };
}

// reviews.qmd
async function reviewsPage(c) {
  const m = c.sources.manifest;
  const pending = pendingReviews(c.sources);
  const rows = m.reviews.map((r) => {
    const h = m.hypotheses.find((x) => x.reviews.includes(r.id));
    const e = m.experiments.find((x) => x.reviews.includes(r.id));
    return [
      `<strong>${esc(r.id)}</strong>`,
      esc(r.target),
      badge(VERDICT_LABEL[r.verdict], VERDICT_CLASS[r.verdict]),
      h ? `假设 ${esc(h.id)}` : e ? `实验 ${esc(e.id)}` : "—",
      fmtTime(r.created),
      linkTo(c.outDirRel, posix(path.join("reviews", r.id, "report.md")), "report.md"),
    ];
  });

  const cards = [];
  for (const r of m.reviews) {
    const rel = posix(path.join("reviews", r.id, "report.md"));
    let text = "";
    const t = await readTextCapped(path.join(c.root, rel), Math.max(1024 * 1024, c.cfg.maxInlineChars * 8));
    if (t !== null) {
      const clipped = truncateText(stripFrontMatter(t), c.cfg.maxInlineChars);
      text = demoteHeadings(clipped.text, 2);
    }
    const h = m.hypotheses.find((x) => x.reviews.includes(r.id));
    const e = m.experiments.find((x) => x.reviews.includes(r.id));
    cards.push(
      card(
        blocks([
          `## ${esc(r.id)} · ${esc(r.target)} ${badge(VERDICT_LABEL[r.verdict], VERDICT_CLASS[r.verdict])}`,
          "",
          kv([
            ["对象", esc(r.target)],
            ["结论", esc(VERDICT_LABEL[r.verdict])],
            ["时间", fmtTime(r.created)],
            ["关联", h ? `假设 ${esc(h.id)}` : e ? `实验 ${esc(e.id)}` : "—"],
            ["原文", linkTo(c.outDirRel, rel, rel)],
          ]),
          "",
          text || `<p class="rp-muted">reviews/${esc(r.id)}/report.md 缺失。</p>`,
        ])
      )
    );
  }

  const body = blocks([
    `<p class="rp-lede">评审由 HOST 平面的 scientific-reviewer 引擎独立执行，或按 scientific-reviewer 技能手动兜底。结论为 needs-work / refuted 的评审未处置前，相关论断不应作为定论。</p>`,
    "",
    pendingNotice(c, pending),
    pending.length ? "" : "",
    "## 评审总览",
    "",
    rows.length
      ? htmlTable(["评审", "对象", "结论", "关联", "时间", "原文"], rows)
      : `<p class="rp-muted">尚无评审记录。重要论断进入论文前应经过独立评审。</p>`,
    "",
    "## 逐条评审",
    "",
    cards.length ? cards.join("\n\n") : "",
  ]);

  return { file: "reviews.qmd", title: "评审", nav: "评审", desc: "独立评审的结论、问题清单与处置状态", body };
}

// reproducibility.qmd
function reproducibilityPage(c) {
  const m = c.sources.manifest;
  const arts = c.sources.artifacts;
  const provenanceRows = arts.map((a) => {
    const v = a.latest;
    return [
      `<strong>${esc(a.name)}</strong>`,
      v ? `v${v.version}` : "—",
      v?.provenance.command ? code(v.provenance.command) : "—",
      String(v?.provenance.inputs.length ?? 0),
      v?.provenance.envFile ? code(v.provenance.envFile.path) : "—",
      a.deprecated ? badge("已废弃", "bad") : badge("在用", "ok"),
    ];
  });
  const envRows = c.sources.envFiles.map((f) => [
    linkTo(c.outDirRel, f.path, f.path),
    esc(fmtBytes(f.size)),
    f.sha256 ? `<code class="rp-hash">${esc(shortHash(f.sha256, 16))}</code>` : "—",
  ]);
  const dirRows = c.sources.dirs
    .filter((d) => d.exists)
    .map((d) => [esc(d.name), String(d.entries), linkTo(c.outDirRel, d.name, `${d.name}/`)]);
  const reviewLinks = m.reviews.map((r) => linkTo(c.outDirRel, posix(path.join("reviews", r.id, "report.md")), r.id));

  const body = blocks([
    `<p class="rp-lede">这一页说明报告里的数字与结论从哪里来、如何重建环境、如何重跑分析。复现 = 用溯源记录重建环境 → 重跑命令 → 对比输出哈希。</p>`,
    "",
    "## 构建信息",
    "",
    kv([
      ["构建 ID", code(c.buildId)],
      ["构建时间（本机时区）", fmtTime(c.builtAt)],
      ["Quarto", c.quarto.found ? esc(c.quarto.version || "未知版本") : "未找到（仅生成 qmd；安装后重建）"],
      ["项目根", `${esc(path.basename(c.root))} <span class="rp-muted">（本机绝对路径仅记录在 report.json，不入站点）</span>`],
      ["报告目录", code(`${c.outDirRel}/`)],
      ["数据源", "research-manifest.json · artifacts/artifacts.json · reviews/ · .dsh/roadmap.json · .dsh/ngs/runs.json"],
    ]),
    "",
    "## 复现步骤",
    "",
    "1. **恢复环境**：按 `envs/` 的环境文件重建（conda / 容器 / 版本锁定），见 `conda-environments` 技能。",
    "2. **查看源记录**：`research_state` 读取研究清单；`artifact_show <name>` / `artifact_reproduce <name>` 读取工件的命令与输入。",
    "3. **重跑分析**：按工件溯源里的命令与输入重跑；远程分析用 `remote_*` 或 `ngs_*` 工具复现。",
    "4. **核对哈希**：用 `artifact_verify <name>` 重算文件 SHA-256，与报告中的记录比对。",
    "5. **重新生成报告**：数据变化后再次 `report_build`，站点会被重建（`narrative.md` 不会被覆盖）。",
    "",
    "## 环境文件",
    "",
    envRows.length
      ? htmlTable(["文件", "大小", "SHA-256"], envRows, { align: ["", "right", ""] })
      : `<p class="rp-muted">envs/ 下没有环境文件。建议用 conda 导出 yaml/lock 并纳入项目。</p>`,
    "",
    "## 工件溯源总表",
    "",
    provenanceRows.length
      ? htmlTable(["工件", "最新版本", "命令", "输入数", "环境文件", "状态"], provenanceRows)
      : `<p class="rp-muted">尚无工件溯源记录。</p>`,
    "",
    "## 评审与原始记录",
    "",
    reviewLinks.length ? `<p>评审原文：${reviewLinks.join("、")}</p>` : `<p class="rp-muted">尚无评审。</p>`,
    "",
    "## 项目目录清单",
    "",
    htmlTable(["目录", "顶层条目数", "打开"], dirRows, { align: ["", "right", ""] }),
  ]);

  return { file: "reproducibility.qmd", title: "方法与可复现性", nav: "方法", desc: "环境、复现步骤、溯源总表与目录清单", body };
}

// roadmap.qmd
function roadmapPage(c) {
  const doc = c.sources.roadmap;
  if (!doc) return null;
  const nodes = doc.nodes ?? [];
  const edges = doc.edges ?? [];
  const done = nodes.filter((n) => n.status === "done").length;
  const running = nodes.filter((n) => n.status === "running").length;
  const blocked = nodes.filter((n) => n.status === "blocked").length;
  const withProgress = nodes.filter((n) => progressOf(n) !== null);
  const avg =
    withProgress.length > 0
      ? Math.round(withProgress.reduce((s, n) => s + progressOf(n), 0) / withProgress.length)
      : null;

  const nodeRows = nodes.map((n) => {
    const pct = progressOf(n);
    return [
      `<strong>${esc(n.id)}</strong>`,
      esc(n.title),
      esc(ROADMAP_KIND_LABEL[n.kind] ?? n.kind),
      badge(ROADMAP_STATUS_LABEL[n.status] ?? n.status, n.status === "done" ? "ok" : n.status === "running" ? "warn" : n.status === "blocked" ? "bad" : "info"),
      esc(n.track || "主线"),
      pct === null ? "—" : `${pct}%${progressLabel(n) ? ` (${esc(progressLabel(n))})` : ""}`,
      n.tool ? code(n.tool) : "—",
      [n.inputs?.length ? `入：${n.inputs.map(esc).join("、")}` : "", n.outputs?.length ? `出：${n.outputs.map(esc).join("、")}` : ""]
        .filter(Boolean)
        .join("；") || "—",
    ];
  });

  const edgeRows = edges.map((e) => [
    `<strong>${esc(e.from)}</strong>`,
    badge(EDGE_LABEL[e.type] ?? e.type, e.type === "feedback" || e.type === "loop" ? "warn" : "info"),
    `<strong>${esc(e.to)}</strong>`,
    esc(e.label || "—"),
  ]);

  const tracks = Object.entries(
    nodes.reduce((acc, n) => {
      const t = n.track || "主线";
      acc[t] = acc[t] ?? { total: 0, done: 0, pct: [] };
      acc[t].total += 1;
      if (n.status === "done") acc[t].done += 1;
      const p = progressOf(n);
      if (p !== null) acc[t].pct.push(p);
      return acc;
    }, {})
  ).map(([t, v]) => [esc(t), String(v.total), String(v.done), v.pct.length ? `${Math.round(v.pct.reduce((a, b) => a + b, 0) / v.pct.length)}%` : "—"]);

  const mermaid = FENCE + "{mermaid}\n" + renderMermaid(doc, { direction: "LR" }) + "\n" + FENCE;

  const body = blocks([
    `<p class="rp-lede">${esc(doc.description || "技术路线图把步骤、issue 与里程碑显式化，并用带类型的边表达上下游关系。")}</p>`,
    "",
    metricsGrid([
      { value: nodes.length, label: "节点", hint: `${edges.length} 条关系` },
      { value: done, label: "已完成", hint: running ? `${running} 个进行中` : "无进行中" },
      { value: blocked, label: "受阻", hint: blocked ? "需要处置" : "无" },
      { value: avg === null ? "—" : `${avg}%`, label: "平均进度", hint: withProgress.length ? `${withProgress.length} 个节点有进度` : "未记录进度" },
    ]),
    "",
    "## 路线图",
    "",
    mermaid,
    "",
    "## 分泳道进度",
    "",
    tracks.length ? htmlTable(["泳道", "节点数", "已完成", "平均进度"], tracks, { align: ["", "right", "right", "right"] }) : "",
    "",
    "## 节点明细",
    "",
    nodeRows.length ? htmlTable(["ID", "标题", "类型", "状态", "泳道", "进度", "工具", "产物"], nodeRows) : "",
    "",
    "## 关系边",
    "",
    edgeRows.length ? htmlTable(["上游", "关系", "下游", "标签"], edgeRows) : `<p class="rp-muted">尚无关系边。</p>`,
    "",
    `<p class="rp-muted">数据源：<a href="${encodeURI(projectHref(c.outDirRel, c.sources.roadmapRel))}">${esc(
      c.sources.roadmapRel
    )}</a>（rev ${doc.rev ?? 0}）。改路线图后用 roadmap_* 工具，或重新 report_build 刷新本页。</p>`,
  ]);

  return { file: "roadmap.qmd", title: "技术路线图", nav: "路线图", desc: "节点、关系边、泳道进度与 mermaid 图", body };
}

// runs.qmd
function runsPage(c) {
  const runs = c.sources.ngsRuns;
  if (!runs.length) return null;
  const rows = runs.map((r) => [
    code(r.run_id),
    esc(r.display_name || "—"),
    badge(RUN_STATUS_LABEL[r.status] ?? r.status, RUN_STATUS_CLASS[r.status] ?? "muted"),
    esc(r.engine || "—"),
    esc(r.target),
    fmtTime(r.started_at),
    r.completed_at ? fmtTime(r.completed_at) : "—",
    r.returncode === null || r.returncode === undefined ? "—" : String(r.returncode),
  ]);
  const details = runs
    .filter((r) => r.failure_summary || r.command.length)
    .map((r) =>
      [
        `### ${esc(r.run_id)}`,
        "",
        kv([
          ["名称", esc(r.display_name || "—")],
          ["状态", badge(RUN_STATUS_LABEL[r.status] ?? r.status, RUN_STATUS_CLASS[r.status] ?? "muted")],
          ["工作目录", code(r.cwd || "—")],
          ["命令", r.command.length ? code(r.command.join(" ")) : "—"],
        ]),
        r.failure_summary ? callout("warning", "失败摘要", "```\n" + esc(r.failure_summary) + "\n```") : "",
        r.warnings.length ? `**警告**\n\n${r.warnings.map((w) => `- ${esc(w)}`).join("\n")}` : "",
      ]
    );

  const body = blocks([
    `<p class="rp-lede">NGS 运行卡片把「计划 → 审批 → 执行 → 观测」冻结为可追溯记录。下表来自 .dsh/ngs/runs.json（最多列出最近 ${c.cfg.maxHistory} 条）。</p>`,
    "",
    "## 运行总览",
    "",
    htmlTable(["Run", "名称", "状态", "引擎", "目标", "开始", "结束", "退出码"], rows, {
      align: ["", "", "", "", "", "", "", "right"],
    }),
    "",
    details.length ? "## 运行详情" : "",
    "",
    details.join("\n\n"),
  ]);

  return { file: "runs.qmd", title: "分析运行", nav: "运行", desc: "NGS 计划执行记录、状态与失败摘要", body };
}

// ── 项目配置 / 样式 ─────────────────────────────────────────────────────────

function buildQuartoConfig(c) {
  const nav = (c.pageDefs ?? []).map((p) => [`      - href: ${p.file}`, `        text: ${yamlStr(p.nav ?? p.title)}`]).flat();
  const lines = [
    "# Generated by dsh-science science-quarto-report; edit via report_build, not by hand.",
    "project:",
    "  type: website",
    "  output-dir: _site",
    "  render:",
    '    - "*.qmd"',
  ];
  if (c.assetPlan.copy.length) {
    lines.push("  resources:", "    - assets");
  }
  lines.push(
    "website:",
    `  title: ${yamlStr(c.title)}`,
    `  description: ${yamlStr(c.subtitle)}`,
    "  page-navigation: true",
    "  search: true",
    "  repo-actions: none",
    "  navbar:",
    "    left:",
    ...nav,
    "  page-footer:",
    `    left: ${yamlStr(`由 dsh-science 科学模式生成 · 构建 ${c.buildId}`)}`,
    `    right: ${yamlStr(c.builtAt ? fmtTime(c.builtAt) : "")}`,
    "format:",
    "  html:",
    `    theme: ${yamlStr(c.cfg.theme)}`,
    "    css: styles.css",
    "    toc: true",
    `    toc-title: ${yamlStr("本页目录")}`,
    "    toc-depth: 3",
    "    number-sections: false",
    "    code-fold: true",
    "    code-copy: true",
    "    code-overflow: wrap",
    "    fig-cap-location: bottom",
    "    anchor-sections: true",
    "    smooth-scroll: true",
    "    link-external-newwindow: true",
    `    lang: ${yamlStr(c.cfg.lang)}`,
    "    grid:",
    "      body-width: 960px",
    "      margin-width: 280px",
    ""
  );
  return lines.join("\n");
}

const STYLES_CSS = `/* dsh-science 科学模式项目报告样式（由 report_build 生成，请改引擎模板而非本文件） */

:root {
  --rp-ink: #1c2430;
  --rp-muted: #6b7686;
  --rp-line: #e3e8ef;
  --rp-bg: #ffffff;
  --rp-surface: #f7f9fc;
  --rp-accent: #2f6feb;
  --rp-ok: #1a7f4b;
  --rp-ok-bg: #e8f6ee;
  --rp-warn: #9a6700;
  --rp-warn-bg: #fff6e0;
  --rp-bad: #b42318;
  --rp-bad-bg: #fdecea;
  --rp-info: #175cd3;
  --rp-info-bg: #eaf2ff;
  --rp-muted-bg: #eef1f5;
}

html { scroll-behavior: smooth; }

body {
  color: var(--rp-ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB",
    "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  line-height: 1.7;
  font-size: 16px;
  background: var(--rp-bg);
}

h1, h2, h3, h4 { font-weight: 650; letter-spacing: -0.01em; margin-top: 2.1rem; }
h1 { font-size: 2.05rem; }
h2 { font-size: 1.42rem; padding-bottom: 0.35rem; border-bottom: 1px solid var(--rp-line); }
h3 { font-size: 1.12rem; }
p { margin-bottom: 0.85rem; }
a { color: var(--rp-accent); text-decoration: none; }
a:hover { text-decoration: underline; }

.navbar { border-bottom: 1px solid var(--rp-line); }
.navbar-brand { font-weight: 700; }
#quarto-document-content { max-width: 100%; }

.rp-lede { color: var(--rp-muted); font-size: 1rem; margin-bottom: 1.2rem; }
.rp-muted { color: var(--rp-muted); font-size: 0.9rem; }

.rp-question {
  margin: 1.2rem 0 1.6rem;
  padding: 1rem 1.15rem;
  border-left: 3px solid var(--rp-accent);
  background: var(--rp-surface);
  border-radius: 0 8px 8px 0;
  font-size: 1.06rem;
}
.rp-question p { margin: 0; }

.rp-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.8rem;
  margin: 1.3rem 0 1.6rem;
}
.rp-metric {
  border: 1px solid var(--rp-line);
  border-radius: 10px;
  padding: 0.85rem 0.95rem;
  background: var(--rp-surface);
}
.rp-metric-value { font-size: 1.55rem; font-weight: 700; line-height: 1.2; }
.rp-metric-label { font-size: 0.85rem; color: var(--rp-muted); margin-top: 0.1rem; }
.rp-metric-hint { font-size: 0.78rem; color: var(--rp-muted); margin-top: 0.35rem; }

.rp-phases {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem;
  list-style: none;
  padding: 0;
  margin: 1rem 0 1.3rem;
  counter-reset: none;
}
.rp-phases li {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.45rem 0.7rem;
  border: 1px solid var(--rp-line);
  border-radius: 999px;
  background: #fff;
  color: var(--rp-muted);
  font-size: 0.88rem;
}
.rp-phases li.rp-done { border-color: var(--rp-ok-bg); background: var(--rp-ok-bg); color: var(--rp-ok); }
.rp-phases li.rp-current { border-color: var(--rp-accent); background: var(--rp-info-bg); color: var(--rp-info); font-weight: 650; }
.rp-phase-idx {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.06);
  font-size: 0.75rem;
  font-weight: 700;
}
.rp-phases li.rp-current .rp-phase-idx { background: var(--rp-accent); color: #fff; }
.rp-phases li.rp-done .rp-phase-idx { background: var(--rp-ok); color: #fff; }

.rp-table { width: 100%; border-collapse: collapse; font-size: 0.92rem; margin: 0.6rem 0 1.4rem; }
.rp-table th, .rp-table td { border-bottom: 1px solid var(--rp-line); padding: 0.55rem 0.6rem; vertical-align: top; text-align: left; }
.rp-table th { background: var(--rp-surface); font-weight: 650; color: var(--rp-muted); font-size: 0.82rem; letter-spacing: 0.01em; }
.rp-table tr:hover td { background: #fbfcfe; }
.rp-table td.rp-right, .rp-table th.rp-right { text-align: right; }
.rp-table code { font-size: 0.85em; }

.rp-badge {
  display: inline-block;
  padding: 0.1rem 0.55rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
  vertical-align: 0.08em;
}
.rp-badge.rp-ok { background: var(--rp-ok-bg); color: var(--rp-ok); }
.rp-badge.rp-warn { background: var(--rp-warn-bg); color: var(--rp-warn); }
.rp-badge.rp-bad { background: var(--rp-bad-bg); color: var(--rp-bad); }
.rp-badge.rp-info { background: var(--rp-info-bg); color: var(--rp-info); }
.rp-badge.rp-muted { background: var(--rp-muted-bg); color: var(--rp-muted); }

.rp-tag {
  display: inline-block;
  margin: 0 0.25rem 0.2rem 0;
  padding: 0.05rem 0.45rem;
  border: 1px solid var(--rp-line);
  border-radius: 6px;
  font-size: 0.78rem;
  color: var(--rp-muted);
  background: #fff;
}

.rp-kv { display: grid; grid-template-columns: max-content 1fr; gap: 0.25rem 1rem; margin: 0.6rem 0 1rem; font-size: 0.9rem; }
.rp-kv dt { color: var(--rp-muted); font-weight: 500; }
.rp-kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }

.rp-card {
  border: 1px solid var(--rp-line);
  border-radius: 12px;
  padding: 1.15rem 1.25rem 1.3rem;
  margin: 1.4rem 0;
  background: #fff;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.03);
}
.rp-card > h2:first-child, .rp-card > h3:first-child { margin-top: 0; }
.rp-card > h2:first-child { border-bottom: none; padding-bottom: 0; }

.rp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0.75rem;
  margin: 1rem 0 1.5rem;
}
.rp-nav-card {
  display: block;
  padding: 0.9rem 1rem;
  border: 1px solid var(--rp-line);
  border-radius: 10px;
  background: var(--rp-surface);
  color: inherit;
  transition: border-color 120ms ease, transform 120ms ease;
}
.rp-nav-card:hover { border-color: var(--rp-accent); text-decoration: none; transform: translateY(-1px); }
.rp-nav-card-title { display: block; font-weight: 650; color: var(--rp-accent); margin-bottom: 0.2rem; }
.rp-nav-card-desc { display: block; font-size: 0.85rem; color: var(--rp-muted); }

.rp-gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 0.9rem; margin: 0.8rem 0 1.2rem; }
.rp-gallery figure { margin: 0; border: 1px solid var(--rp-line); border-radius: 10px; padding: 0.55rem; background: #fff; }
.rp-gallery img { width: 100%; height: auto; border-radius: 6px; display: block; }
.rp-gallery figcaption { font-size: 0.78rem; color: var(--rp-muted); margin-top: 0.45rem; overflow-wrap: anywhere; }

.rp-hash { font-size: 0.8em; color: var(--rp-muted); }

.callout { border-radius: 10px; }
.callout.callout-style-default > .callout-header { font-size: 0.95rem; }
pre { border-radius: 8px; font-size: 0.85rem; }

#TOC { font-size: 0.87rem; }
#TOC .active { font-weight: 650; }
.quarto-title-block { margin-bottom: 0.6rem; }
.quarto-title .title { font-size: 1.9rem; }

@media (max-width: 640px) {
  .rp-kv { grid-template-columns: 1fr; gap: 0.1rem; }
  .rp-kv dd { margin-bottom: 0.5rem; }
  .rp-table { display: block; overflow-x: auto; }
}

@media print {
  .navbar, #TOC, .quarto-title-block .quarto-title-meta, .page-footer { display: none !important; }
  .rp-card { break-inside: avoid; box-shadow: none; }
  a { color: inherit; }
}
`;

// ── 构建编排 ────────────────────────────────────────────────────────────────

// 页面清单（含导航元数据）。条件页面（路线图/运行）按数据存在与否过滤——
// 这样 index 的「报告导航」在生成第一页时就知道完整页面集合。
function pageDefs(c) {
  const defs = [
    { file: "index.qmd", title: "项目概览", nav: "概览", desc: "关键指标、研究问题摘要、循环阶段与导航" },
    { file: "question.qmd", title: "研究问题与循环", nav: "研究问题", desc: "研究问题的演变、阶段进度与完整循环历史" },
    { file: "hypotheses.qmd", title: "假设与验证", nav: "假设", desc: "每条假设的状态、关联实验与评审结论" },
    { file: "experiments.qmd", title: "实验", nav: "实验", desc: "实验设计、运行日志、发现与结果文件" },
    { file: "artifacts.qmd", title: "工件与溯源", nav: "工件", desc: "版本化结果、命令、输入哈希与图片" },
    { file: "reviews.qmd", title: "评审", nav: "评审", desc: "独立评审的结论、问题清单与处置状态" },
    { file: "reproducibility.qmd", title: "方法与可复现性", nav: "方法", desc: "环境、复现步骤、溯源总表与目录清单" },
  ];
  if (c.sources.roadmap) {
    defs.push({ file: "roadmap.qmd", title: "技术路线图", nav: "路线图", desc: "节点、关系边、泳道进度与 mermaid 图" });
  }
  if (c.sources.ngsRuns.length) {
    defs.push({ file: "runs.qmd", title: "分析运行", nav: "运行", desc: "NGS 计划执行记录、状态与失败摘要" });
  }
  return defs;
}

async function buildPages(c) {
  c.pageDefs = pageDefs(c);
  const pages = [];
  pages.push(await indexPage(c));
  pages.push(questionPage(c));
  pages.push(hypothesesPage(c));
  pages.push(await experimentsPage(c));
  pages.push(artifactsPage(c));
  pages.push(await reviewsPage(c));
  pages.push(reproducibilityPage(c));
  const roadmap = roadmapPage(c);
  if (roadmap) pages.push(roadmap);
  const runs = runsPage(c);
  if (runs) pages.push(runs);

  // 页面标题以 pageDefs 为准（builder 里也写了一份，便于单独调用）
  return pages.map((p) => ({
    ...p,
    content: `---\ntitle: ${yamlStr(p.title)}\n---\n\n${String(p.body).trim()}\n`,
  }));
}

function makeBuildId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return `${stamp}-${randomBytes(3).toString("hex")}`;
}

function sourceStampPaths(c) {
  return [
    c.sources.manifestRel,
    posix(path.join("artifacts", "artifacts.json")),
    c.sources.roadmapRel,
    c.sources.ngsRel,
    posix(path.join(c.outDirRel, NARRATIVE_FILE)),
  ];
}

async function statSource(root, rel) {
  try {
    const st = await fsp.stat(path.join(root, rel));
    return { path: rel, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

async function prepare(c) {
  const warnings = c.warnings;
  // 资产计划先于页面生成：工件页会引用即将复制到站点里的图片路径。
  const assetPlan = planAssets(c.sources, c.cfg, c.outDirRel, warnings);
  c.assetPlan = assetPlan;
  const quarto = await findQuarto(c.root, c.cfg, c.cache);
  c.quarto = quarto; // 页面里的「构建信息」需要渲染前的探测结果
  const pages = await buildPages(c);
  return { pages, quarto, assetPlan, warnings };
}

function pageIndex(pages) {
  return pages.map((p) => ({ file: p.file, title: p.title, nav: p.nav ?? p.title, desc: p.desc ?? "", bytes: Buffer.byteLength(p.content, "utf8") }));
}

function buildMetadata(c, pages, quarto, assets, renderResult) {
  const siteRel = posix(path.join(c.outDirRel, "_site"));
  const indexRel = posix(path.join(siteRel, "index.html"));
  return {
    schema: SCHEMA,
    buildId: c.buildId,
    builtAt: c.builtAt,
    builtAtMs: c.builtAtMs,
    engine: "science-quarto-report",
    root: c.root,
    outDir: c.outDirRel,
    project: {
      title: c.sources.manifest.project.title,
      domain: c.sources.manifest.project.domain,
      status: c.sources.manifest.project.status,
      phase: c.sources.manifest.loop.phase,
      iteration: c.sources.manifest.loop.iteration,
    },
    pages: pageIndex(pages),
    assets: {
      copied: assets.copied.length,
      skipped: assets.skipped,
      failed: assets.failed,
      bytes: assets.copied.reduce((s, x) => s + x.size, 0),
      files: assets.copied,
    },
    sources: c.sourceStamps,
    narrative: c.summarySource,
    quarto: {
      found: quarto.found,
      path: quarto.path,
      version: quarto.version,
      source: quarto.source,
      rendered: Boolean(renderResult?.rendered),
      mode: renderResult?.mode ?? null,
      siteDir: siteRel,
      index: indexRel,
      renderMs: renderResult?.durationMs ?? null,
      stderrTail: renderResult?.stderrTail ?? "",
    },
    warnings: c.warnings,
  };
}

async function writeProject(c, prepared, renderResult) {
  const files = [
    { rel: posix(path.join(c.outDirRel, "_quarto.yml")), content: buildQuartoConfig(c) },
    { rel: posix(path.join(c.outDirRel, "styles.css")), content: STYLES_CSS },
    ...prepared.pages.map((p) => ({ rel: posix(path.join(c.outDirRel, p.file)), content: p.content })),
  ];
  const written = [];
  for (const f of files) {
    const abs = withinRoot(c.root, f.rel);
    await core.writeFileAtomic(abs, f.content);
    written.push({ file: f.rel, bytes: Buffer.byteLength(f.content, "utf8") });
  }
  return written;
}

function summarizeBuild(c, prepared, renderResult, written, wantRender) {
  const siteRel = posix(path.join(c.outDirRel, "_site"));
  const indexRel = posix(path.join(siteRel, "index.html"));
  const indexAbs = path.join(c.root, indexRel);
  const warnings = [...c.warnings];
  if (!prepared.quarto.found) {
    warnings.push(
      "未找到 quarto，已生成 qmd 但未渲染 HTML。安装方式：`brew install --cask quarto`，或从 https://github.com/quarto-dev/quarto-cli/releases 下载后设置 QUARTO_BIN。"
    );
  } else if (!renderResult?.rendered) {
    if (renderResult?.timedOut) warnings.push(`quarto render 超时（${c.cfg.timeoutMs}ms），qmd 已保留，可手动重跑。`);
    else if (renderResult && !renderResult.ok) warnings.push("quarto render 未产出 _site/index.html，详见 renderError.stderrTail。");
  }
  return {
    ok: wantRender ? Boolean(prepared.quarto.found && renderResult?.rendered) : true,
    rendered: Boolean(renderResult?.rendered),
    root: c.root,
    outDir: c.outDirRel,
    outDirAbs: c.outAbs,
    projectFile: posix(path.join(c.outDirRel, "_quarto.yml")),
    qmdDir: c.outDirRel,
    pages: pageIndex(prepared.pages),
    files: written,
    assets: {
      copied: prepared.assetPlan.copy.length,
      skipped: prepared.assetPlan.skipped.length,
      bytes: prepared.assetPlan.totalBytes,
    },
    quarto: {
      found: prepared.quarto.found,
      path: prepared.quarto.path,
      version: prepared.quarto.version,
      rendered: Boolean(renderResult?.rendered),
      mode: renderResult?.mode ?? null,
      durationMs: renderResult?.durationMs ?? null,
    },
    siteDir: siteRel,
    index: indexRel,
    indexUrl: renderResult?.rendered && existsSync(indexAbs) ? pathToFileURL(indexAbs).href : null,
    renderError:
      renderResult && !renderResult.rendered
        ? {
            exitCode: renderResult.exitCode,
            timedOut: Boolean(renderResult.timedOut),
            spawnError: renderResult.spawnError,
            stderrTail: renderResult.stderrTail,
            stdoutTail: renderResult.stdoutTail,
          }
        : null,
    warnings,
    buildId: c.buildId,
    builtAt: c.builtAt,
  };
}

// ── 插件入口 ────────────────────────────────────────────────────────────────

function apply(ctx, config = {}) {
  const cfg = normalizeConfig(config);
  const markers = Array.isArray(config.markers) && config.markers.length ? config.markers : [".dsh", ".git"];
  const cache = {};

  const audit = async (args, exec) => {
    try {
      return await core.resolveRoot(args, exec, markers);
    } catch {
      return undefined;
    }
  };

  const prepareContext = async (args, exec, { withSections = false } = {}) => {
    const root = await core.resolveRoot(args, exec, markers);
    const { abs: outAbs, rel: outDirRel } = resolveOutDir(root, args?.outDir, cfg);
    const effectiveCfg = {
      ...cfg,
      includeRoadmap: args?.includeRoadmap === undefined ? cfg.includeRoadmap : Boolean(args.includeRoadmap),
      includeNgs: args?.includeNgs === undefined ? cfg.includeNgs : Boolean(args.includeNgs),
      timeoutMs: Number.isFinite(Number(args?.timeoutMs)) ? Number(args.timeoutMs) : cfg.timeoutMs,
      maxFigureBytes: Number.isFinite(Number(args?.maxFigureBytes)) ? Number(args.maxFigureBytes) : cfg.maxFigureBytes,
    };
    const warnings = [];
    const sources = await loadSources(root, effectiveCfg, warnings);
    // 摘要/结论的持久化：本次未显式传入时沿用上次 report.json 里的手写内容，
    // 避免一次只改数据、不带 summary 的重新构建把手写摘要清空。
    const prevMeta = withSections ? await core.readJson(path.join(outAbs, REPORT_FILE), null) : null;
    const buildId = makeBuildId();
    const builtAt = core.nowISO();
    const title = String(args?.title ?? "").trim() || `${sources.manifest.project.title} 科研项目报告`;
    const subtitle =
      String(args?.subtitle ?? "").trim() ||
      `${sources.manifest.project.domain} · 循环阶段「${PHASE_LABEL[sources.manifest.loop.phase]}」· 第 ${sources.manifest.loop.iteration} 轮迭代`;
    const c = {
      root,
      outAbs,
      outDirRel,
      cfg: effectiveCfg,
      cache,
      sources,
      warnings,
      buildId,
      builtAt,
      builtAtMs: Date.parse(builtAt),
      title,
      subtitle,
      sections: withSections
        ? {
            summary: String(args?.summary ?? prevMeta?.sections?.summary ?? ""),
            conclusion: String(args?.conclusion ?? prevMeta?.sections?.conclusion ?? ""),
          }
        : { summary: "", conclusion: "" },
      pages: [],
      assetPlan: { copy: [], skipped: [], totalBytes: 0 },
      summarySource: "auto",
      quarto: { found: false, path: null, version: null },
      sourceStamps: [],
    };
    c.sourceStamps = (await Promise.all(sourceStampPaths(c).map((rel) => statSource(root, rel)))).filter(Boolean);
    return c;
  };

  // ── report_plan：只读预演 ──
  ctx.tools.register(
    core.makeTool({
      name: "report_plan",
      description:
        "预演科研项目报告：只读扫描 research-manifest.json / artifacts / reviews / .dsh/roadmap.json / NGS runs，返回将生成的 Quarto 页面清单、图片资产、数据源完整性与 Quarto 可用性。不写任何文件。生成报告前先用它确认内容来源。",
      parameters: {
        root: { type: "string", description: "项目根目录（默认自动探测）" },
        outDir: { type: "string", description: "报告目录（默认 reports，必须位于项目根内）" },
        includeRoadmap: { type: "boolean", description: "是否纳入 .dsh/roadmap.json（默认 true）" },
        includeNgs: { type: "boolean", description: "是否纳入 .dsh/ngs/runs.json（默认 true）" },
      },
      presentTitle: "预演项目报告",
      audit,
      outputSchema: {
        type: "object",
        additionalProperties: true,
        properties: {
          ok: { type: "boolean" },
          root: { type: "string" },
          outDir: { type: "string" },
          pages: { type: "array" },
          sources: { type: "object" },
          quarto: { type: "object" },
          warnings: { type: "array" },
        },
        required: ["ok", "root", "outDir", "pages", "quarto", "warnings"],
      },
      async execute(args, exec) {
        const c = await prepareContext(args, exec);
        const prepared = await prepare(c);
        const summary = await summarySection(c);
        return {
          ok: true,
          root: c.root,
          outDir: c.outDirRel,
          project: {
            title: c.sources.manifest.project.title,
            domain: c.sources.manifest.project.domain,
            phase: c.sources.manifest.loop.phase,
            iteration: c.sources.manifest.loop.iteration,
          },
          pages: pageIndex(prepared.pages),
          assets: {
            planned: prepared.assetPlan.copy.length,
            skipped: prepared.assetPlan.skipped.length,
            bytes: prepared.assetPlan.totalBytes,
          },
          sources: {
            manifest: c.sources.manifestRel,
            hypotheses: c.sources.manifest.hypotheses.length,
            experiments: c.sources.manifest.experiments.length,
            artifacts: c.sources.artifacts.length,
            artifactVersions: c.sources.artifacts.reduce((s, a) => s + a.versions.length, 0),
            reviews: c.sources.manifest.reviews.length,
            pendingReviews: pendingReviews(c.sources).length,
            roadmap: c.sources.roadmap ? c.sources.roadmap.nodes.length : 0,
            ngsRuns: c.sources.ngsRuns.length,
            envFiles: c.sources.envFiles.length,
            summarySource: summary.source,
          },
          quarto: {
            found: prepared.quarto.found,
            path: prepared.quarto.path,
            version: prepared.quarto.version,
            source: prepared.quarto.source,
          },
          warnings: prepared.warnings,
        };
      },
    })
  );

  // ── report_build：生成 qmd + 渲染站点 ──
  ctx.tools.register(
    core.makeTool({
      name: "report_build",
      description:
        "生成科研项目的 Quarto 报告：在 <项目根>/reports/ 写入 _quarto.yml、styles.css 与多页 qmd（概览/研究问题/假设/实验/工件溯源/评审/方法与可复现性/路线图/运行），并用 quarto render 产出 _site/ 多页 HTML 站点。render=false 只生成 qmd。sources 全部来自磁盘记录，不臆造；手写的 narrative.md 与 summary/conclusion 作为摘要。Quarto 缺失时仍生成 qmd 并给出安装提示。",
      parameters: {
        root: { type: "string", description: "项目根目录（默认自动探测）" },
        outDir: { type: "string", description: "报告目录（默认 reports，必须位于项目根内）" },
        title: { type: "string", description: "报告标题（默认「<项目标题> 科研项目报告」）" },
        subtitle: { type: "string", description: "副标题（默认领域 + 循环阶段 + 迭代）" },
        summary: { type: "string", description: "研究摘要（Markdown，可选；持久化到 report.json，优先于 narrative.md 与自动摘要）" },
        conclusion: { type: "string", description: "结论段（Markdown，可选，保存在 report.json 供下载/复用）" },
        render: { type: "boolean", description: "是否调用 quarto 渲染 HTML（默认 true）" },
        includeRoadmap: { type: "boolean", description: "是否生成路线图页（默认 true）" },
        includeNgs: { type: "boolean", description: "是否生成分析运行页（默认 true）" },
        timeoutMs: { type: "integer", description: "quarto render 超时毫秒数（默认 240000）" },
        maxFigureBytes: { type: "integer", description: "单张工件图片进入站点的上限字节（默认 8 MiB）" },
      },
      presentTitle: "生成项目报告",
      audit,
      outputSchema: {
        type: "object",
        additionalProperties: true,
        properties: {
          ok: { type: "boolean" },
          rendered: { type: "boolean" },
          root: { type: "string" },
          outDir: { type: "string" },
          pages: { type: "array" },
          quarto: { type: "object" },
          index: { type: "string" },
          warnings: { type: "array" },
        },
        required: ["ok", "rendered", "root", "outDir", "pages", "warnings"],
      },
      async execute(args, exec) {
        const c = await prepareContext(args, exec, { withSections: true });
        const reportPath = path.join(c.outAbs, REPORT_FILE);

        return core.withFileLock(
          reportPath,
          async () => {
            await fsp.mkdir(c.outAbs, { recursive: true });
            const prepared = await prepare(c);
            c.quarto = prepared.quarto;
            const summary = await summarySection(c);
            c.summarySource = summary.source;

            // 清理上一版生成物：已消失的页面 qmd / 旧图片资产。
            // narrative.md 与用户文件不在清理范围（它们不属于页面集合）。
            const prev = await core.readJson(reportPath, null);
            const current = new Set(prepared.pages.map((pg) => pg.file));
            for (const pg of Array.isArray(prev?.pages) ? prev.pages : []) {
              if (pg?.file && !current.has(pg.file)) {
                await fsp.rm(path.join(c.outAbs, pg.file), { force: true }).catch(() => {});
              }
            }
            await fsp.rm(path.join(c.outAbs, "assets"), { recursive: true, force: true }).catch(() => {});

            const written = await writeProject(c, prepared);
            const assets = await copyAssets(c.root, c.outAbs, prepared.assetPlan);
            if (assets.failed.length) {
              c.warnings.push(`有 ${assets.failed.length} 个图片资产复制失败，页面中的对应图片可能缺失。`);
            }
            const sourceRel = posix(path.join(c.outDirRel, REPORT_FILE));

            // 先落一份"未渲染"元数据：即使渲染失败，report_status 也能解释站点状态。
            await core.writeJsonAtomic(
              reportPath,
              buildMetadata(c, prepared.pages, prepared.quarto, { ...assets, skipped: prepared.assetPlan.skipped }, null)
            );

            const wantRender = args?.render === undefined ? c.cfg.render : Boolean(args.render);
            let renderResult = null;
            if (wantRender && prepared.quarto.found) {
              renderResult = await renderSite(c.root, c.outAbs, c.cfg, prepared.quarto, c.cache);
              if (renderResult.rendered) {
                const siteAbs = path.join(c.outAbs, "_site");
                // 页面被移除后 _site 里可能残留旧 HTML；narrative.html 是 1.0 之前版本的遗留物。
                for (const pg of Array.isArray(prev?.pages) ? prev.pages : []) {
                  if (pg?.file && !current.has(pg.file)) {
                    await fsp.rm(path.join(siteAbs, pg.file.replace(/\.qmd$/, ".html")), { force: true }).catch(() => {});
                  }
                }
                await fsp.rm(path.join(siteAbs, "narrative.html"), { force: true }).catch(() => {});
              }
            }

            const metadata = buildMetadata(
              c,
              prepared.pages,
              prepared.quarto,
              { ...assets, skipped: prepared.assetPlan.skipped },
              renderResult
            );
            metadata.sections = { summary: c.sections.summary, conclusion: c.sections.conclusion };
            await core.writeJsonAtomic(reportPath, metadata);

            const out = summarizeBuild(c, prepared, renderResult, written, wantRender);
            out.reportFile = sourceRel;
            out.assets.failed = assets.failed.length;
            out.hint = prepared.quarto.found
              ? renderResult?.rendered
                ? `用浏览器打开 ${out.index}（或在本机静态服务器下访问 ${out.outDir}/_site/）即可阅读多页报告。`
                : "qmd 已生成；修复 renderError 后重新 report_build 即可渲染 HTML。"
              : "qmd 已生成；安装 Quarto 后重新 report_build 即可渲染多页 HTML（brew install --cask quarto 或设置 QUARTO_BIN）。";
            return out;
          },
          c.cfg.lock
        );
      },
    })
  );

  // ── report_status：查看构建状态与是否过期 ──
  ctx.tools.register(
    core.makeTool({
      name: "report_status",
      description:
        "查看科研项目报告的构建状态：上次构建时间/页面/Quarto 版本、_site 站点是否存在、以及源数据（研究清单/工件索引/路线图/运行记录/narrative.md）是否在上次构建后发生变化（stale）。不写文件。",
      parameters: {
        root: { type: "string", description: "项目根目录（默认自动探测）" },
        outDir: { type: "string", description: "报告目录（默认 reports）" },
      },
      presentTitle: "查看报告状态",
      audit,
      outputSchema: {
        type: "object",
        additionalProperties: true,
        properties: {
          built: { type: "boolean" },
          root: { type: "string" },
          outDir: { type: "string" },
          pages: { type: "array" },
          stale: { type: "boolean" },
          changedSources: { type: "array" },
          quarto: { type: "object" },
        },
        required: ["built", "root", "outDir"],
      },
      async execute(args, exec) {
        const root = await core.resolveRoot(args, exec, markers);
        const { abs: outAbs, rel: outDirRel } = resolveOutDir(root, args?.outDir, cfg);
        const meta = await core.readJson(path.join(outAbs, REPORT_FILE), null);
        const quarto = await findQuarto(root, cfg, cache);
        if (!meta) {
          return {
            built: false,
            root,
            outDir: outDirRel,
            quarto,
            hint: "尚未生成报告。先运行 report_plan 预演内容，再 report_build 生成 qmd 与多页 HTML。",
          };
        }

        const known = new Map((Array.isArray(meta.sources) ? meta.sources : []).map((s) => [s.path, s]));
        const changed = [];
        for (const rel of [
          "research-manifest.json",
          posix(path.join("artifacts", "artifacts.json")),
          ".dsh/roadmap.json",
          ".dsh/ngs/runs.json",
          posix(path.join(outDirRel, NARRATIVE_FILE)),
        ]) {
          const st = await statSource(root, rel);
          const prev = known.get(rel);
          if (!st) {
            if (prev) changed.push(`${rel}（已删除）`);
            continue;
          }
          known.delete(rel);
          if (!prev || st.mtimeMs > prev.mtimeMs + 1) changed.push(rel);
        }
        const siteRel = posix(path.join(outDirRel, "_site"));
        const indexRel = posix(path.join(siteRel, "index.html"));
        const indexSt = await fsp.stat(path.join(root, indexRel)).catch(() => null);

        return {
          built: true,
          root,
          outDir: outDirRel,
          buildId: meta.buildId,
          builtAt: meta.builtAt,
          pages: meta.pages ?? [],
          site: {
            dir: siteRel,
            index: indexRel,
            exists: Boolean(indexSt),
            bytes: indexSt?.size ?? 0,
            indexUrl: indexSt ? pathToFileURL(path.join(root, indexRel)).href : null,
          },
          stale: changed.length > 0,
          changedSources: changed,
          narrative: meta.narrative ?? "auto",
          quarto: {
            found: quarto.found,
            path: quarto.path,
            version: quarto.version,
            rendered: Boolean(meta.quarto?.rendered),
            renderMode: meta.quarto?.mode ?? null,
          },
          warnings: meta.warnings ?? [],
          hint: changed.length
            ? "源数据已在上次构建后变化，重新 report_build 可刷新报告。"
            : "报告与源数据一致。",
        };
      },
    })
  );
}

export { apply, findQuarto, normalizeConfig, buildQuartoConfig, STYLES_CSS, PHASES, PHASE_LABEL };
