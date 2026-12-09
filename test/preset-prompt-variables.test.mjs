// 独立回归门禁：preset 的提示词文本只能引用 dsh agent loop 真正注册的变量。
//
// 背景：dsh 0.2.1-rc.3 移除了内置 {{cwd}} 提示词变量，而
// @deepseek-ai/dsh-system-prompt 是严格插值——人设 prefix 里留着
// "working in {{cwd}}" 会让每次请求在组装阶段抛 unknown prompt variable，
// 科学模式 / Biomni 模式因此一条消息都发不出去。
//
// 这个测试不需要安装 dsh：它直接从 preset YAML 里解析出提示词块标量再检查
// 变量引用，所以 node 18/20 的 CI 与离线开发机也能拦住同类回归
//（scripts/validate-presets.mjs 的门禁需要 dsh 提供 js-yaml，装不上会跳过）。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGISTERED_PROMPT_VARIABLES,
  promptVariableRefs,
  unregisteredPromptVariableRefs,
  validatePromptVariables,
} from '../scripts/preset-prompt-variables.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRESETS = [
  {
    label: 'preset（科学模式）',
    source: path.join(root, 'preset', 'agent.cordis.yml'),
    generated: path.join(root, 'preset', 'cordis.patch.yml'),
  },
  {
    label: 'preset-biomni（Biomni 模式）',
    source: path.join(root, 'preset-biomni', 'agent.cordis.yml'),
    generated: path.join(root, 'preset-biomni', 'cordis.patch.yml'),
  },
];

/** 文本会被当提示词段落插值的配置键（与 scripts/preset-prompt-variables.mjs 呼应）。 */
const PROMPT_KEYS = new Set(['prefix', 'suffix', 'section']);

/** YAML 块标量头：`|` / `>` + 可选 chomping/缩进指示符，如 `>-`、`|`、`|2-`。 */
const BLOCK_SCALAR_HEADER = /^[>|](?:[+-][1-9]?|[1-9][+-]?)?$/;

/** 去掉单行标量两侧的引号（只处理本仓库会写的简单形式）。 */
function unquoteScalar(value) {
  const match = /^(['"])(.*)\1$/s.exec(value);
  if (match === null) return value;
  return match[1] === '"' ? match[2].replace(/\\"/g, '"') : match[2].replace(/\\'/g, "'");
}

/**
 * 从 preset YAML 文本里抽出提示词配置的文本内容（不追求完整 YAML 解析，
 * 只覆盖本仓库实际使用的写法：块标量 `>-`/`|` 与单行标量）。
 * @param {string} yamlText - YAML 文件内容。
 * @returns {Array<{key: string, line: number, text: string}>} 每段提示词文本。
 */
function extractPromptBlocks(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const blocks = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    const match = /^(\s*)([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (match === null) continue;
    const [, indent, key, rest] = match;
    if (!PROMPT_KEYS.has(key)) continue;
    const keyIndent = indent.length;
    const value = rest.trim();
    if (value === '') continue; // 无值（嵌套对象），不是提示词文本
    if (BLOCK_SCALAR_HEADER.test(value)) {
      const content = [];
      let baseIndent = Number.POSITIVE_INFINITY;
      let cursor = index + 1;
      for (; cursor < lines.length; cursor++) {
        const contentLine = lines[cursor];
        if (contentLine.trim() === '') {
          content.push('');
          continue;
        }
        const contentIndent = contentLine.match(/^\s*/)[0].length;
        if (contentIndent <= keyIndent) break;
        baseIndent = Math.min(baseIndent, contentIndent);
        content.push(contentLine);
      }
      const text = Number.isFinite(baseIndent)
        ? content.map((contentLine) => (contentLine.trim() === '' ? '' : contentLine.slice(baseIndent))).join('\n').replace(/\s+$/, '')
        : '';
      blocks.push({ key, line: index + 1, text });
      index = cursor - 1;
    } else {
      blocks.push({ key, line: index + 1, text: unquoteScalar(value) });
    }
  }
  return blocks;
}

// ── 0. 解析器自检：确保它能抓到块标量 / 单行标量里的引用 ─────────────────────
// （否则「解析不到任何提示词」会让下面的断言永远通过，门禁形同虚设。）

const synthetic = [
  "- id: persona",
  "  name: '@deepseek-ai/dsh-persona'",
  '  config:',
  '    prefix: >-',
  '      Work in {{cwd}} as {{model}}.',
  '    suffix: "cwd is {{cwd}}"',
].join('\n');
const syntheticBlocks = extractPromptBlocks(synthetic);
assert.equal(syntheticBlocks.length, 2, '解析器应同时识别块标量与单行标量');
assert.deepEqual(
  syntheticBlocks.flatMap((block) => promptVariableRefs(block.text)).sort(),
  ['cwd', 'cwd', 'model'],
);
assert.deepEqual(unregisteredPromptVariableRefs(syntheticBlocks[0].text), ['cwd']);
console.log('✔ prompt-block 解析器自检通过（块标量 + 单行标量）');

// ── 1. 已注册变量集合与 dsh 的约定一致 ───────────────────────────────────────

assert.deepEqual(
  [...REGISTERED_PROMPT_VARIABLES].sort(),
  ['model', 'provider'],
  'dsh 的 agent loop 只注册 provider / model；若上游新增了变量，先核实文档再更新 scripts/preset-prompt-variables.mjs',
);
console.log('✔ 已注册提示词变量 = provider / model');

// ── 2. 共享校验函数的行为（无需 dsh） ───────────────────────────────────────

assert.equal(
  validatePromptVariables('@deepseek-ai/dsh-persona', { prefix: 'working in {{cwd}}' }).status,
  'fail',
  'persona 引用 {{cwd}} 必须失败',
);
assert.equal(
  validatePromptVariables('@deepseek-ai/dsh-persona', { prefix: 'powered by {{model}}' }).status,
  'ok',
  'persona 引用 {{model}} 必须通过',
);
assert.equal(
  validatePromptVariables('@deepseek-ai/dsh-persona', { prefix: 'bad {{CWD}} name' }).status,
  'fail',
  '非法变量名必须失败',
);
assert.equal(
  validatePromptVariables('@deepseek-ai/dsh-tool-bash', { command: 'echo {{cwd}}' }).status,
  'ok',
  '非提示词行里的 {{…}} 不受本策略管',
);
console.log('✔ validatePromptVariables 的失败/通过/非法名/非提示词行行为正确');

// ── 3. 四个真实文件：源清单 + 生成补丁都不许出现未注册变量 ───────────────────

for (const preset of PRESETS) {
  const sourceText = await readFile(preset.source, 'utf8');
  const generatedText = await readFile(preset.generated, 'utf8');
  const sourceBlocks = extractPromptBlocks(sourceText);
  const generatedBlocks = extractPromptBlocks(generatedText);

  // 防止「解析不到提示词」造成的假通过。
  assert.ok(
    sourceBlocks.some((block) => block.key === 'prefix' && block.text.length > 100),
    `${preset.label}: 没有解析到 persona prefix（或过短），测试自身失效`,
  );

  for (const [kind, blocks] of [['源清单', sourceBlocks], ['生成补丁', generatedBlocks]]) {
    for (const block of blocks) {
      const unregistered = unregisteredPromptVariableRefs(block.text);
      assert.deepEqual(
        unregistered,
        [],
        `${preset.label} ${kind} 第 ${block.line} 行 ${block.key} 引用了未注册提示词变量 `
          + `${unregistered.map((ref) => `{{${ref}}}`).join('、')}；loop 只注册 `
          + `${[...REGISTERED_PROMPT_VARIABLES].join(' / ')}。`
          + '（提示：工作目录由 runtime context 提供，不要写 {{cwd}}）',
      );
    }
  }

  // 生成补丁必须与源清单的提示词文本一致：改完 agent.cordis.yml 忘记
  // npm run build:presets 时，这里给出语义级提示（字节级一致性由
  // scripts/build-preset-bundles.mjs --check 负责）。
  const normalize = (blocks) => blocks.map((block) => `${block.key}: ${block.text}`).sort();
  assert.deepEqual(
    normalize(generatedBlocks),
    normalize(sourceBlocks),
    `${preset.label}: ${path.relative(root, preset.generated)} 与源清单的提示词文本不一致，运行 npm run build:presets`,
  );
  console.log(
    `✔ ${preset.label}：${sourceBlocks.length} 段提示词无未注册变量，生成补丁与源清单一致`,
  );
}

console.log('preset 提示词变量门禁通过。');
