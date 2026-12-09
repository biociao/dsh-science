#!/usr/bin/env node
// build-client-bundle.mjs —— 把 client/remote-hosts-ui/src/ 下的 source 文件打包为
// __ModuleLoader__.load({ id, factory }) 格式的 client bundle（lib/client.js）。
//
// 背景：DSH 的 client 插件以预构建 bundle 分发（`dsh.client` + `exports["./client"]`），
// 正常由 dsh 仓库的 `pnpm run build` 工具链（rolldown）生成。本项目插件零依赖、
// 只用 React.createElement + 浏览器原生 fetch，因此用本脚本做等价的手写包装：
// factory 内注入 `const React = require("react")` 与 `const h = React.createElement`，
// 追加 `module.exports = plugin`，其余源码原样内嵌。
//
// 注意：DSH 的 client-modules 按包名只解析一个 `exports["./client"]`/`dsh.client` 声明，
// 因此本 bundle 同时承载「远程主机」与「科研工作台」两个设置页 —— 把多个 source 文件
// 按顺序拼接进同一个 factory 作用域（共享 React/h/主题变量），由主入口 index.js 的
// apply 统一注册两个 slots。拼接顺序：先 workbench.js（定义 applyWorkbench 等），再
// index.js（主入口，引用 applyWorkbench）。
//
// 用法：node scripts/build-client-bundle.mjs [--check]
//   --check：只校验产物存在且与源码哈希一致（CI 用）

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const srcDir = path.join(root, "client", "remote-hosts-ui", "src");
// 拼接顺序：sidebar.js（侧栏增强 applySidebar + 纯函数 sbTest）/ find-session.js
// （侧栏「找到项目」行动作 applyFindSession + findSessionTest）/ workbench.js / roadmap.js /
// aside.js（题外话：Turn 便签/选区浮标 + 纯函数 asTest）/ aside-tree.js（左栏树）/
// aside-panel.js（右侧栏旁支面板 + 会话菜单 + 快捷键）/
// global-search.js（全局搜索：⌘⇧K 浮层 + 侧栏行；依赖前面文件的 asMakeStore / asStoreFor /
// asSummary / asLocateThread / asOpenAsidePanel / sbFindSessionApi / sbRelativeTime）/
// ngs-model.js（NGS 卡片纯数据模型）+ ngs-card.js（计划/运行卡片视图），
// 最后 index.js（主入口，引用以上 apply* 与 sbTest/asTest/findSessionTest/gsTest）。
const sources = ["sidebar.js", "find-session.js", "workbench.js", "roadmap.js", "aside.js", "aside-tree.js", "aside-panel.js", "global-search.js", "ngs-model.js", "ngs-card.js", "index.js"].map((f) => path.join(srcDir, f));
const outPath = path.join(root, "client", "remote-hosts-ui", "lib", "client.js");

const BUNDLE_ID = "dsh-science";

function buildBundle(parts) {
  return [
    'window.__ModuleLoader__.load({',
    `\tid: ${JSON.stringify(BUNDLE_ID)},`,
    "\tfactory: (require) => {",
    "\t\tvar module = { exports: {} };",
    "\t\tvar exports = module.exports;",
    '\t\tconst React = require("react");',
    "\t\tconst h = React.createElement;",
    "\t\t//#region dsh-science/client/remote-hosts-ui/src",
    parts.join("\n"),
    "\t\t//#endregion",
    "\t\tmodule.exports = plugin;",
    "\t\treturn module.exports;",
    "\t}",
    "});",
    "",
  ].join("\n");
}

// 源文件里的 `export` 在 bundle 的 factory 作用域内是非法语法（所有文件共享同一个
// 作用域，靠顶层名互相引用）。这里把行首的 `export ` 去掉；没有 export 的老文件不受影响。
const stripExports = (code) => code.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "");
const parts = sources.map((p) => stripExports(readFileSync(p, "utf8")).replace(/\n$/, ""));
const bundle = buildBundle(parts);

if (process.argv.includes("--check")) {
  if (!existsSync(outPath)) {
    console.error(`✗ 缺少 client bundle：${outPath}（先运行 node scripts/build-client-bundle.mjs）`);
    process.exit(1);
  }
  const cur = readFileSync(outPath, "utf8");
  if (createHash("sha256").update(cur).digest("hex") !== createHash("sha256").update(bundle).digest("hex")) {
    console.error(`✗ client bundle 与源码不一致：${outPath}（重新运行 node scripts/build-client-bundle.mjs）`);
    process.exit(1);
  }
  console.log(`✔ client bundle 一致：${outPath}`);
  process.exit(0);
}

writeFileSync(outPath, bundle, "utf8");
console.log(`✔ 已生成 client bundle：${outPath}`);
console.log(`   （id=${BUNDLE_ID}，factory 注入 React；源码 ${sources.map((s) => path.basename(s)).join(" + ")}）`);
