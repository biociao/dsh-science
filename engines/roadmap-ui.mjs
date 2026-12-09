// science-roadmap-ui —— 技术路线图 Web 画布面板的宿主侧（webServer REST API）
//
// 浏览器侧的「技术路线图」画布（client/remote-hosts-ui/src/roadmap.js）通过 fetch 调用本
// 插件注册的 HTTP 前缀路由 /dsh-science/roadmap/*，复用 roadmap 引擎（./roadmap.mjs）的
// 同一份数据文件 <项目根>/.dsh/roadmap.json —— 画布上的拖拽、缩放、颜色/形状、连线与版本
// 操作，和 AI 在会话里用 roadmap_* 工具做的改动，落的是同一个文件，互相实时可见。
//
// 除画布 CRUD 外，本层还提供两条「AI 辅助生成」通路：
//   prompt   把当前路线图 + 目标渲染成一段可直接粘贴到 DSH 会话的提示词（让会话里的 agent
//            调用 roadmap_apply 落盘）——不依赖任何模型配置，永远可用；
//   generate 宿主侧直接发起一次 LLM 调用（config.model 显式指定优先，否则回落全局默认模型），
//            要求模型只输出路线图 JSON 规格，解析后用 applySpec 原子落盘 —— 等价于
//            scientific-reviewer 的"引擎侧独立调用"模式。
//
// 零第三方依赖（node 内置模块）。作为 bundle 行挂载于 profile（cordis.patch.yml），不进
// agent preset（面板是 profile 级 UI）。

import path from "node:path";
import * as core from "./core.mjs";
import * as rm from "./roadmap.mjs";
import { isTrustedLocalRequest } from "./http-guard.mjs";

export const name = "science-roadmap-ui";
export const inject = ["webServer"];

// ── HTTP 辅助 ─────────────────────────────────────────────────────────────

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let buf = "";
    req.on("data", (c) => {
      buf += c;
      if (buf.length > limit) { reject(new Error("body too large")); req.destroy(); }
    });
    req.on("end", () => {
      if (!buf) return resolve({});
      try {
        resolve(JSON.parse(buf));
      } catch (err) {
        reject(new Error(`请求体不是合法 JSON：${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

// 来源校验见 ./http-guard.mjs：桌面端（页面 origin 为 dsh-app://app，主进程转发到
// 本机 Host 时会删除 Origin）因此必须放行「无 Origin + 回环 Host」；跨站或不匹配的
// Origin 仍然拒绝。

const fail = (msg) => ({ ok: false, error: String((msg && msg.message) || msg).slice(0, 600) });
const str = (v) => (v === undefined || v === null ? "" : String(v).trim());

// ── AI 生成：提示词与输出解析 ───────────────────────────────────────────────

const SPEC_SHAPE = `{
  "doc": { "title": "路线图标题", "description": "一句话说明" },
  "nodes": [
    {
      "ref": "qc",                       // 本规格内的本地别名（edges 用它引用）
      "kind": "step",                    // step | issue | milestone
      "title": "数据质控",                // 必填，唯一可读标题
      "summary": "fastp + 去宿主",
      "status": "planned",               // planned | running | blocked | done | dropped
      "track": "数据",                    // 泳道 / 阶段
      "color": "#4f8ef7",                // #rrggbb 或调色板名
      "shape": "box",                    // box | round | pill | diamond | hexagon | circle | note
      "strategy": "分析策略说明",
      "params": { "q20": 0.9 },          // 超参
      "tests": ["per-base quality"],     // 测试
      "tags": ["qc"],
      "refs": { "experiment": "E01", "artifact": "tab@2", "hypothesis": "H1" },
      "progress": { "done": 30, "total": 120, "unit": "样本" }   // 可选：完成样本数/百分比（不确定就不要写）
    }
  ],
  "edges": [
    { "from": "qc", "to": "asm", "type": "serial", "label": "clean reads" }
  ]
}`;

function buildGeneratePrompt(goal, doc) {
  const existing = doc && doc.nodes.length
    ? doc.nodes.map((n) => `- ${n.id}｜${n.title}｜${n.kind}/${n.status}｜泳道 ${n.track}`).join("\n")
    : "（当前路线图为空）";
  const existingEdges = doc && doc.edges.length
    ? doc.edges.map((e) => `- ${e.from} —[${e.type}]→ ${e.to}${e.label ? "（" + e.label + "）" : ""}`).join("\n")
    : "（无）";
  return [
    "你是科研项目的技术路线图设计助手。请把下面的研究目标拆解成一条可执行、可迭代的技术路线图。",
    "",
    "## 研究目标",
    goal,
    "",
    "## 当前路线图已有节点（可复用其 title 使增量生成幂等；也可新建）",
    existing,
    "",
    "## 当前已有关系",
    existingEdges,
    "",
    "## 关系语义（必须严格使用这四种）",
    "- serial   串联：前者完成后后者才开始（严格顺序）",
    "- parallel 并联：两者可并行推进，无先后约束",
    "- feedback 反馈：下游结果回灌上游（例如评估结果反过来修正前处理）",
    "- loop     循环：回到更早节点形成迭代环（例如调参→重跑→再评估）",
    "",
    "## 撰写不变量（比「写全」更重要的是「写对」）",
    "1. **一条主路径**：从数据入口一路到交付物，读图的人能一眼跟下来；支路从最近的主动节点分叉，不要从图中间凭空长出来。",
    "2. **少而准**：6~18 个节点（严格档 ≤12）。粒度相近的步骤合并（如「比对+去重」），细节写进 strategy / params，不要拆成几十个碎节点。",
    "3. **不要为凑结构编造边**：只有目标里真的存在并行或迭代时才加 parallel / feedback / loop。编造出来的反馈边会让路线图变成假的。",
    "4. **生信语义**：QC 闸门（质控/验证是否通过）用 diamond 形状，通过/不通过用两条 serial 边分叉；每个 step 必须写 tool 与 inputs/outputs；产物名上下游**同名**（如 raw_reads.fastq → clean_reads.fastq），数据流才连得起来。",
    "5. **不编造事实**：目标里没给的软件、版本、参数、样本数一律不写；确实需要但未知的工具写 \"TODO\"。progress 只在目标给了真实数字时记录。",
    "6. **标题唯一且具体**：用「质控（原始 reads）」「质控（组装后）」而不是两个都叫「质控」。",
    "",
    "## 质量闸门（生成后会逐条校验，不达标会被打回重写）",
    "- error：悬空引用、标题重复、串联成环（回路里没有 feedback/loop 边）、自环用了 serial/parallel；",
    "- warning：孤立节点、没有起点、产物无生产者/无消费者、步骤缺 tool 或 inputs/outputs、进度与状态矛盾、反馈边指向更下游、节点/深度/泳道超预算。",
    "严格档（showcase）下「步骤缺 tool」「步骤缺 IO」「产物无生产者」也是 error，且要求 0 warning。",
    "",
    "## 要求",
    "1. 每个节点是 步骤/issue/里程碑；写清 策略(strategy)、超参(params)、测试(tests)，让不同分析策略的上下游逻辑关系可追溯。",
    "2. 泳道(track) 按阶段划分（如 数据 / 组装 / 分析 / 验证），控制在 6 条以内。",
    "3. 只输出一个 JSON 对象，不要解释、不要 markdown 代码块围栏。",
    "",
    "## JSON 结构",
    SPEC_SHAPE,
  ].join("\n");
}

// 修复提示词：把校验诊断原样回灌，只允许改被点名的位置（对齐 archify 的
// 「只按诊断修复、非诊断处不动」原则，避免模型每轮整篇重写、越改越偏）。
function buildRepairPrompt(goal, spec, quality, extra) {
  const items = (quality?.diagnostics || []).map((d, i) =>
    `${i + 1}. [${d.severity}] ${d.code}${d.subject?.label ? "（" + d.subject.label + "）" : ""}：${d.message}${d.fix ? " → 修法：" + d.fix : ""}`).join("\n");
  return [
    "你是科研项目的技术路线图设计助手。上一版路线图没有通过质量闸门，请**只修被诊断出的问题**。",
    "",
    "## 研究目标",
    goal,
    "",
    "## 上一版规格（JSON）",
    "```json",
    JSON.stringify(spec, null, 2),
    "```",
    "",
    "## 诊断（逐条修复，不要顺手改没被点名的地方）",
    items || "（无结构化诊断）",
    extra ? "\n## 补充说明\n" + extra : "",
    "",
    "## 修复原则",
    "- 保持节点数量与整体结构不变，除非诊断要求合并/删除；",
    "- 不要为了消掉警告而删掉真实步骤或真实依赖；",
    "- 产物命名对齐（上下游同名）后，数据流会自动连上；",
    "- 修不掉的（例如确实不知道用什么工具）保留 \"TODO\"，不要编造。",
    "",
    "## 输出",
    "只输出修复后的**完整** JSON 规格（同样的 doc/nodes/edges 结构），不要解释、不要代码块围栏。",
  ].join("\n");
}

function formatDiagnostics(quality) {
  return (quality?.diagnostics || [])
    .map((d) => `[${d.severity}] ${d.code} ${d.subject?.label || ""}：${d.message}${d.fix ? "（修法：" + d.fix + "）" : ""}`)
    .join("\n");
}

// 从模型输出里抠出 JSON（容忍 ```json 围栏与前后废话）
export function extractSpec(text) {
  if (typeof text !== "string") return null;
  let s = text.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) s = fence[1].trim();
  const start = s.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// 生成结果体检：形状 + 规模上限
function sanitizeSpec(spec, maxNodes) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error("模型输出不是 JSON 对象");
  const nodes = Array.isArray(spec.nodes) ? spec.nodes.filter((n) => n && typeof n === "object" && str(n.title)) : [];
  if (!nodes.length) throw new Error("模型输出里没有带 title 的节点");
  if (nodes.length > maxNodes) throw new Error(`模型输出节点过多（${nodes.length} > ${maxNodes}），已拒绝`);
  const edges = Array.isArray(spec.edges)
    ? spec.edges.filter((e) => e && (typeof e.from === "string" || typeof e.from === "number") && (e.to === undefined || e.to === null || typeof e.to === "string" || typeof e.to === "number"))
    : [];
  return { doc: spec.doc && typeof spec.doc === "object" ? spec.doc : undefined, nodes, edges };
}

// ── 处理器 ─────────────────────────────────────────────────────────────────

function makeHandlers(config = {}, ctx) {
  const defaultRoot = str(config.roadmapRoot || config.defaultRoot || "");
  const markers = Array.isArray(config.markers) && config.markers.length ? config.markers : [".dsh", ".git"];
  const layoutCfg = { ...rm.DEFAULT_LAYOUT, ...(config.layout || {}) };
  const lockOpts = { timeoutMs: config.lock?.timeoutMs ?? 10000, staleMs: config.lock?.staleMs ?? 30000 };
  const maxNodes = Number(config.ai?.maxNodes) || 40;
  const aiCfg = config.ai && typeof config.ai === "object" ? config.ai : {};
  const aiModel = aiCfg.model && typeof aiCfg.model === "object" ? aiCfg.model : {};

  const rootOf = (a) => {
    const r = str(a.root) || defaultRoot;
    if (!r) throw new Error("缺少项目根（root），请在面板顶部设置");
    return path.resolve(r);
  };

  const fileOf = (root) => rm.roadmapPath(root);

  // 所有写操作：持锁 → 读 → 变更 → 原子写（与引擎工具同一条写路径）
  const mutate = async (root, fn) => {
    const file = fileOf(root);
    return core.withFileLock(file, async () => {
      const doc = await rm.requireRoadmap(root);
      const out = await fn(doc);
      await rm.saveRoadmap(root, doc);
      return { rev: doc.rev, ...out };
    }, lockOpts);
  };

  const requireView = async (root) => {
    const doc = await rm.loadRoadmap(root);
    if (!doc) throw new Error(`路线图未初始化（缺 ${rm.roadmapPath(root)}）：先在画布上点「初始化」或用 AI 生成`);
    return { doc, view: rm.roadmapView(doc, layoutCfg) };
  };

  // 模型解析：config.ai.model 显式指定优先，否则回落全局默认模型
  const resolveModel = () => {
    if (aiModel.provider && aiModel.model) return { provider: aiModel.provider, model: aiModel.model, reasoningEffort: aiModel.reasoningEffort };
    try {
      const adm = ctx.get ? ctx.get("agentDefaultModel") : ctx.agentDefaultModel;
      const sel = adm?.currentSelection?.();
      if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model, reasoningEffort: aiModel.reasoningEffort };
    } catch {
      /* 服务不可用 */
    }
    return null;
  };

  const callModel = async (prompt) => {
    const model = resolveModel();
    if (!model) throw new Error("无可用模型：请在 cordis.patch.yml 的 science-roadmap-ui 行配置 ai.model {provider, model}");
    const llm = ctx.get ? ctx.get("llm") : ctx.llm;
    if (!llm?.stream) throw new Error("LLM 服务不可用");
    const timeoutMs = Number(aiCfg.timeoutMs) || 180000;
    const iter = llm.stream({
      provider: model.provider,
      model: model.model,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      maxTokens: Number(aiCfg.maxTokens) || 8000,
      temperature: 0,
      ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
    });
    let out = "";
    const consume = (async () => {
      try {
        for await (const chunk of iter) {
          if (chunk?.type === "text-delta" && typeof chunk.text === "string") out += chunk.text;
        }
      } finally {
        try { await iter.return?.(); } catch { /* 忽略 */ }
      }
    })();
    // 超时护栏：无论谁先完成都清掉定时器，避免残留 timer 挂住进程
    let timer = null;
    try {
      await Promise.race([
        consume,
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`生成超时（${timeoutMs}ms）`)), timeoutMs); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return { text: out, model };
  };

  const author = (a) => str(a.author) || "human";

  return {
    async config() {
      const model = resolveModel();
      // provider 是否已注册：没注册时「AI 生成」必然失败，面板据此提前提示（仍可走「复制提示词」）
      let reachable = null;
      try {
        const llm = ctx.get ? ctx.get("llm") : ctx.llm;
        const providers = await Promise.resolve(llm?.listProviders?.() ?? []);
        if (Array.isArray(providers)) reachable = providers.some((p) => (p?.id ?? p) === model?.provider);
      } catch {
        /* 探测失败则不提示 */
      }
      return {
        ok: true,
        defaultRoot,
        roadmapFile: defaultRoot ? rm.roadmapPath(defaultRoot) : "",
        layout: layoutCfg,
        layoutStyles: rm.LAYOUT_STYLES,
        shapes: rm.SHAPES,
        kinds: rm.KINDS,
        statuses: rm.STATUSES,
        edgeTypes: rm.EDGE_TYPES,
        kindLabel: rm.KIND_LABEL,
        statusLabel: rm.STATUS_LABEL,
        edgeLabel: rm.EDGE_LABEL,
        ai: {
          configured: Boolean(aiModel.provider && aiModel.model),
          provider: model?.provider ?? null,
          model: model?.model ?? null,
          reachable,
          maxNodes,
        },
      };
    },

    async show(a) {
      const root = rootOf(a);
      const doc = await rm.loadRoadmap(root);
      if (!doc) {
        return { ok: true, root, file: fileOf(root), initialized: false, roadmap: null };
      }
      return { ok: true, root, file: fileOf(root), initialized: true, roadmap: rm.roadmapView(doc, layoutCfg) };
    },

    async init(a) {
      const root = rootOf(a);
      const file = fileOf(root);
      const created = await core.withFileLock(file, async () => {
        const existing = await rm.loadRoadmap(root);
        if (existing) return false;
        const doc = rm.emptyDoc(root, str(a.title) || "技术路线图");
        if (str(a.description)) doc.description = str(a.description);
        rm.bumpRev(doc, { author: author(a), op: "init", target: "-", note: "面板初始化" });
        await rm.saveRoadmap(root, doc);
        return true;
      }, lockOpts);
      const { view } = await requireView(root);
      return { ok: true, root, file, created, roadmap: view };
    },

    async "node-add"(a) {
      const root = rootOf(a);
      const out = await mutate(root, async (doc) => {
        const node = rm.createNode(doc, a, { author: author(a), note: str(a.note) });
        if (a.pos && typeof a.pos === "object") node.pos = { x: Number(a.pos.x) || 0, y: Number(a.pos.y) || 0 };
        return { node };
      });
      core.appendAudit(root, { tool: "roadmap_ui", ok: true, op: "node-add", node: out.node.id });
      return { ok: true, root, ...out };
    },

    async "node-update"(a) {
      const root = rootOf(a);
      const id = str(a.node);
      if (!id) return fail("缺少 node");
      const out = await mutate(root, async (doc) => {
        const res = rm.patchNode(doc, id, a.patch && typeof a.patch === "object" ? a.patch : a, {
          author: author(a), note: str(a.note),
        });
        return { node: res.node, version: res.version };
      });
      core.appendAudit(root, { tool: "roadmap_ui", ok: true, op: "node-update", node: id });
      return { ok: true, root, ...out };
    },

    async "node-remove"(a) {
      const root = rootOf(a);
      const id = str(a.node);
      if (!id) return fail("缺少 node");
      const out = await mutate(root, async (doc) => rm.removeNode(doc, id, { author: author(a) }));
      core.appendAudit(root, { tool: "roadmap_ui", ok: true, op: "node-remove", node: id });
      return { ok: true, root, ...out };
    },

    async "node-history"(a) {
      const root = rootOf(a);
      const doc = await rm.loadRoadmap(root);
      if (!doc) return fail("路线图未初始化");
      const id = str(a.node);
      const node = doc.nodes.find((n) => n.id === id);
      if (!node) return fail(`节点不存在：${id}`);
      const out = {
        ok: true,
        root,
        node: id,
        title: node.title,
        current: node.version,
        versions: node.versions.map((v) => ({
          version: v.version, at: v.at, author: v.author, note: v.note, change: v.change,
          changed: v.changed || [], title: v.snapshot?.title ?? "", status: v.snapshot?.status ?? "",
        })),
      };
      if (a.from !== undefined && a.to !== undefined) {
        out.diff = rm.versionDiff(doc, id, Number(a.from), Number(a.to));
      }
      return out;
    },

    async "node-revert"(a) {
      const root = rootOf(a);
      const id = str(a.node);
      const version = Number(a.version);
      if (!id) return fail("缺少 node");
      if (!Number.isFinite(version)) return fail("缺少 version");
      const out = await mutate(root, async (doc) => {
        const res = rm.revertNode(doc, id, version, { author: author(a), note: str(a.note) });
        return { node: res.node, revertedTo: res.revertedTo, version: res.version };
      });
      core.appendAudit(root, { tool: "roadmap_ui", ok: true, op: "node-revert", node: id, to: version });
      return { ok: true, root, ...out };
    },

    async link(a) {
      const root = rootOf(a);
      const action = str(a.action) || "add";
      const out = await mutate(root, async (doc) => {
        if (action === "remove") return rm.removeLink(doc, str(a.id), { author: author(a) });
        if (action === "update") return { edge: rm.updateLink(doc, a, { author: author(a) }) };
        return { edge: rm.addLink(doc, a, { author: author(a) }) };
      });
      core.appendAudit(root, { tool: "roadmap_ui", ok: true, op: "link-" + action });
      return { ok: true, root, ...out };
    },

    async apply(a) {
      const root = rootOf(a);
      let spec = a.spec;
      if ((!spec || typeof spec !== "object") && typeof a.specJson === "string" && a.specJson.trim()) {
        try { spec = JSON.parse(a.specJson); } catch (err) { return fail(`specJson 解析失败：${err.message}`); }
      }
      if (!spec || typeof spec !== "object") return fail("缺少 spec");
      const file = fileOf(root);
      const out = await core.withFileLock(file, async () => {
        let doc = await rm.loadRoadmap(root);
        if (!doc) {
          doc = rm.emptyDoc(root, spec.doc?.title);
          rm.bumpRev(doc, { author: author(a), op: "init", target: "-", note: "面板 apply 自动初始化" });
        }
        const res = rm.applySpec(doc, spec, {
          mode: str(a.mode) === "replace" ? "replace" : "merge",
          author: author(a),
          note: str(a.note),
          matchTitle: a.matchTitle !== false,
        });
        await rm.saveRoadmap(root, doc);
        return { rev: doc.rev, result: res, roadmap: rm.roadmapView(doc, layoutCfg) };
      }, lockOpts);
      core.appendAudit(root, { tool: "roadmap_ui", ok: true, op: "apply", created: out.result.created.length });
      return { ok: true, root, ...out };
    },

    async layout(a) {
      const root = rootOf(a);
      const mode = str(a.mode) === "manual" ? "manual" : "auto";
      const styleArg = str(a.style);
      const out = await mutate(root, async (doc) => {
        const style = rm.LAYOUT_STYLE_IDS.includes(styleArg) ? styleArg : rm.layoutStyleOf(doc);
        const positions = {};
        if (mode === "manual") {
          const input = a.positions && typeof a.positions === "object" ? a.positions : {};
          for (const [id, p] of Object.entries(input)) {
            const node = doc.nodes.find((n) => n.id === id);
            if (!node) continue;
            node.pos = { x: Math.round(Number(p?.x) || 0), y: Math.round(Number(p?.y) || 0) };
            positions[id] = node.pos;
          }
        } else {
          const auto = rm.autoLayoutPositions(doc, layoutCfg, { style });
          for (const node of doc.nodes) {
            if (!a.overwrite && node.pos) { positions[node.id] = node.pos; continue; }
            node.pos = auto[node.id];
            positions[node.id] = node.pos;
          }
          doc.layoutStyle = style;
        }
        if (a.viewport && typeof a.viewport === "object") {
          doc.viewport = { x: Number(a.viewport.x) || 0, y: Number(a.viewport.y) || 0, k: Number(a.viewport.k) || 1 };
        }
        if (mode === "auto" || rm.LAYOUT_STYLE_IDS.includes(styleArg)) doc.layoutStyle = style;
        // 与工具 path 一致：布局变更写一条 history（不进节点版本），便于回溯谁动了画布
        rm.bumpRev(doc, {
          author: "human",
          op: "layout",
          target: "-",
          note: `布局：${mode}${mode === "auto" ? `·${style}` : ""}（${Object.keys(positions).length} 节点，面板）`,
        });
        return { mode, style, moved: Object.keys(positions).length, positions, viewport: doc.viewport };
      });
      return { ok: true, root, ...out, rev: out.rev };
    },

    async viewport(a) {
      const root = rootOf(a);
      const out = await mutate(root, async (doc) => {
        if (a.viewport && typeof a.viewport === "object") {
          doc.viewport = { x: Number(a.viewport.x) || 0, y: Number(a.viewport.y) || 0, k: Number(a.viewport.k) || 1 };
        }
        return { viewport: doc.viewport };
      });
      return { ok: true, root, ...out };
    },

    async render(a) {
      const root = rootOf(a);
      const doc = await rm.loadRoadmap(root);
      if (!doc) return fail("路线图未初始化");
      const format = str(a.format) === "dot" ? "dot" : "mermaid";
      const direction = ["LR", "TB", "RL", "BT"].includes(str(a.direction)) ? str(a.direction) : "LR";
      const text = format === "dot" ? rm.renderDot(doc, { direction }) : rm.renderMermaid(doc, { direction });
      return { ok: true, root, format, direction, text, nodes: doc.nodes.length, edges: doc.edges.length };
    },

    // 不依赖模型：把「目标 + 现有路线图」渲染成可粘贴到会话的提示词
    async prompt(a) {
      const goal = str(a.goal);
      if (!goal) return fail("缺少 goal（这次想生成/扩展什么）");
      const root = rootOf(a);
      const doc = await rm.loadRoadmap(root);
      return { ok: true, root, prompt: buildGeneratePrompt(goal, doc), hasRoadmap: Boolean(doc) };
    },

    // 宿主侧 LLM 生成：模型输出 JSON 规格 → applySpec 原子落盘
    // 只读：按档位校验当前路线图（面板「质量」页与 agent 共用同一套诊断）
    async validate(a) {
      const root = rootOf(a);
      const doc = await rm.loadRoadmap(root);
      if (!doc) return fail(`路线图未初始化（缺 ${rm.roadmapPath(root)}）`);
      const quality = rm.QUALITY_PROFILES.includes(str(a.quality)) ? str(a.quality) : "standard";
      // ok 放最后：validate 结果里的 ok 表示「是否通过闸门」，HTTP 层的 ok 表示请求成功，
      // 两者必须分开（客户端按 ok=false 抛错，会把诊断一起吞掉）。
      return { root, rev: doc.rev, ...rm.validate(doc, { quality }), ok: true };
    },

    // 宿主侧 LLM 生成：生成 → 校验 → 把诊断回灌修复（≤ repairRounds 轮，无改进即停）
    // → 只有 0 error（showcase 还要 0 warning）才算 passed；默认仍落盘最佳草稿（gate=warn），
    // 配置 ai.gate=block 可在不达标时拒绝落盘。
    async generate(a) {
      const goal = str(a.goal);
      if (!goal) return fail("缺少 goal（这次想生成/扩展什么）");
      const root = rootOf(a);
      const quality = rm.QUALITY_PROFILES.includes(str(a.quality)) ? str(a.quality) : (aiCfg.quality || "standard");
      const gate = str(a.gate) || (str(aiCfg.gate) === "block" ? "block" : "warn");
      const mode = str(a.mode) === "replace" ? "replace" : "merge";
      const repairCfg = Number.isFinite(Number(aiCfg.repairRounds)) ? Number(aiCfg.repairRounds) : 2;
      const rounds = Math.max(0, Math.min(3, Number.isFinite(Number(a.repair)) ? Number(a.repair) : repairCfg));
      const note = str(a.note) || `AI 生成：${goal.slice(0, 80)}`;
      const base = await rm.loadRoadmap(root);
      const baseForRound = () => {
        if (mode === "replace" || !base) return rm.emptyDoc(root, "技术路线图");
        return JSON.parse(JSON.stringify(base));
      };
      const better = (q, best) => {
        if (!best) return true;
        if (q.summary.errors !== best.quality.summary.errors) return q.summary.errors < best.quality.summary.errors;
        return q.summary.warnings < best.quality.summary.warnings;
      };

      let best = null;
      let model = null;
      let raw = 0;
      let feedback = "";
      let attempts = 0;
      for (let round = 0; round <= rounds; round++) {
        attempts = round + 1;
        const prompt = round === 0 || !best
          ? buildGeneratePrompt(goal, base)
          : buildRepairPrompt(goal, best.spec, best.quality, feedback);
        let res;
        try {
          res = await callModel(prompt);
        } catch (err) {
          return fail(err.message);
        }
        model = res.model;
        raw += (res.text || "").length;
        const parsed = extractSpec(res.text);
        if (!parsed) { feedback = "上一次输出没有可解析的 JSON 规格。"; continue; }
        let spec;
        try {
          spec = sanitizeSpec(parsed, maxNodes);
        } catch (err) { feedback = `规格不合法：${err.message}`; continue; }
        let trial;
        let q;
        try {
          trial = baseForRound();
          rm.applySpec(trial, spec, { mode, author: "ai", note, matchTitle: a.matchTitle !== false });
          q = rm.validate(trial, { quality });
        } catch (err) { feedback = `规格无法落图：${err.message}`; continue; }
        if (better(q, best)) best = { spec, quality: q };
        if (q.passed) break;
        feedback = formatDiagnostics(q);
      }

      if (!best) {
        return fail(`AI 生成失败：${attempts} 轮都没有可落盘的规格${feedback ? "（" + feedback.slice(0, 200) + "）" : ""}；可改用「复制提示词」交给会话里的 agent`);
      }
      if (!best.quality.passed && gate === "block") {
        return {
          ok: false, applied: false, root, gate, quality: best.quality, attempts,
          error: `质量闸门未通过（${best.quality.summary.errors} error / ${best.quality.summary.warnings} warning），已按 ai.gate=block 拒绝落盘`,
          diagnostics: best.quality.diagnostics,
        };
      }
      const file = fileOf(root);
      const out = await core.withFileLock(file, async () => {
        let d = await rm.loadRoadmap(root);
        if (!d) {
          d = rm.emptyDoc(root, best.spec.doc?.title || "技术路线图");
          rm.bumpRev(d, { author: "ai", op: "init", target: "-", note: "AI 生成自动初始化" });
        }
        const res = rm.applySpec(d, best.spec, { mode, author: "ai", note, matchTitle: a.matchTitle !== false });
        await rm.saveRoadmap(root, d);
        return { rev: d.rev, result: res, roadmap: rm.roadmapView(d, layoutCfg) };
      }, lockOpts);
      const q = out.roadmap.quality || best.quality;
      core.appendAudit(root, {
        tool: "roadmap_ui", ok: true, op: "generate",
        created: out.result.created.length, quality: q.quality, errors: q.summary.errors, warnings: q.summary.warnings,
      });
      return {
        ok: true, applied: true, root, model, gate, attempts, raw,
        passed: q.passed, quality: q, diagnostics: q.diagnostics, ...out,
      };
    },

    async mermaid(a) {
      const root = rootOf(a);
      const doc = await rm.loadRoadmap(root);
      if (!doc) return fail("路线图未初始化");
      return { ok: true, root, text: rm.renderMermaid(doc, { direction: str(a.direction) || "LR" }) };
    },
  };
}

const METHODS = [
  "config", "show", "init", "node-add", "node-update", "node-remove", "node-history",
  "node-revert", "link", "apply", "layout", "viewport", "render", "validate", "prompt", "generate", "mermaid",
];

function apply(ctx, config = {}) {
  const webServer = ctx.get("webServer");
  if (!webServer) return;
  const handlers = makeHandlers(config, ctx);
  const disposer = webServer.register({
    kind: "prefix",
    path: "/dsh-science/roadmap",
    async handler(req, res) {
      if (req.method !== "POST") return send(res, 405, { ok: false, error: "仅支持 POST" });
      if (!isTrustedLocalRequest(req)) return send(res, 403, { ok: false, error: "请求来源校验失败（Origin 与 Host 不一致，或 Host 不是本机回环地址）" });
      // 先剥 query/hash 再取方法名：浏览器可能给请求追加 ?token= 等查询串，
      // 不剥会把方法解析成 "config?token=..." 而误判 404。
      const name = (req.url || "").split("?")[0].split("#")[0].replace(/^\/dsh-science\/roadmap\/?/, "").split("/")[0];
      if (!name || !METHODS.includes(name)) return send(res, 404, { ok: false, error: `未知方法 ${name}` });
      try {
        const body = await readBody(req);
        const result = await handlers[name](body || {});
        send(res, 200, result);
      } catch (e) {
        send(res, 200, fail(e));
      }
    },
  });
  ctx.on("dispose", disposer);
}

export { apply, makeHandlers, buildGeneratePrompt, sanitizeSpec, METHODS };
