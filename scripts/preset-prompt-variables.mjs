/**
 * preset-prompt-variables.mjs — preset 提示词变量策略（门禁脚本与测试共用）。
 *
 * WHY
 *   dsh 的 @deepseek-ai/dsh-system-prompt 对 `{{name}}` 做**严格插值**：引用未注册
 *   变量会让整段 system prompt 在组装阶段直接抛错
 *     unknown prompt variable "{{x}}" in section "…"; registered variables: provider, model
 *   模型请求根本发不出去 —— 会话「装得上、一说话就炸」。agent loop 只注册
 *   provider / model；dsh 0.2.1-rc.3 起内置 `{{cwd}}` 也已移除（当前目录改由
 *   working-directory 服务通过 runtime context 提供，见 @deepseek-ai/dsh-system-prompt
 *   README）。preset 的人设 / plan-mode 文本因此不许再引用 `{{cwd}}`：要指代工作区
 *   就写「runtime context 里的 Current working directory」。
 *
 * WHAT
 *   1. REGISTERED_PROMPT_VARIABLES / PROMPT_TEXT_FIELDS：哪些变量已注册、哪些配置
 *      字段的文本会被当提示词段落插值；
 *   2. promptVariableRefs / unregisteredPromptVariableRefs：从文本里取引用并挑出
 *      会让组装失败的（未注册或命名非法）；
 *   3. validatePromptVariables：给 scripts/validate-presets.mjs 逐行用的校验入口。
 *
 *   只覆盖提示词字段；其他 config 里的 `{{…}}` 可能是正则 / 模板 / 用户内容，
 *   不归本策略管。
 */

/** agent loop 实际注册的提示词变量（dsh 0.2.1-rc.3 起只有这两个）。 */
export const REGISTERED_PROMPT_VARIABLES = new Set(["provider", "model"]);

/** 插件名 → 文本会被当提示词段落插值的配置字段。 */
export const PROMPT_TEXT_FIELDS = new Map([
  ["@deepseek-ai/dsh-persona", ["prefix", "suffix"]],
  ["@deepseek-ai/dsh-plan-mode", ["section"]],
]);

/** 合法变量名（与 dsh 的 VARIABLE_NAME 同规则）。 */
export const PROMPT_VARIABLE_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * 取出文本里所有 `{{name}}` 引用（与 dsh 的 GROUP_AT 同语义：简单、无嵌套）。
 * 孤立的 `{{`（后面没有 `}}`）在 dsh 里按字面量处理，这里同样忽略。
 * @param {string} text - 提示词文本。
 * @returns {string[]} 引用里的变量名（可能含非法名，由调用方判断）。
 */
export function promptVariableRefs(text) {
  const refs = [];
  for (let open = text.indexOf("{{"); open >= 0; open = text.indexOf("{{", open + 2)) {
    const close = text.indexOf("}}", open + 2);
    if (close < 0) break;
    refs.push(text.slice(open + 2, close));
    open = close;
  }
  return refs;
}

/**
 * 该引用是否会让 dsh 的严格插值失败：命名非法，或变量未注册。
 * @param {string} ref - `{{…}}` 里的变量名。
 * @returns {boolean} true 表示会失败。
 */
export function isUnregisteredPromptVariable(ref) {
  return !PROMPT_VARIABLE_NAME.test(ref) || !REGISTERED_PROMPT_VARIABLES.has(ref);
}

/**
 * 文本里所有会触发组装失败的引用（保持出现顺序，不去重）。
 * @param {string} text - 提示词文本。
 * @returns {string[]} 有问题的变量名。
 */
export function unregisteredPromptVariableRefs(text) {
  return promptVariableRefs(text).filter(isUnregisteredPromptVariable);
}

/**
 * 校验一条 preset 行的提示词文本。非提示词行（或没有配置文本）直接通过。
 * @param {string} name - 插件包名，如 `@deepseek-ai/dsh-persona`。
 * @param {object} config - 该行的 config。
 * @returns {{status: "ok"} | {status: "fail", why: string}} 校验结论。
 */
export function validatePromptVariables(name, config) {
  const fields = PROMPT_TEXT_FIELDS.get(name);
  if (fields === undefined) return { status: "ok" };
  const offending = [];
  for (const field of fields) {
    const text = config?.[field];
    if (typeof text !== "string") continue;
    for (const ref of promptVariableRefs(text)) {
      if (!PROMPT_VARIABLE_NAME.test(ref)) {
        offending.push(`"{{${ref}}}"（变量名需匹配 ${String(PROMPT_VARIABLE_NAME)}）`);
      } else if (!REGISTERED_PROMPT_VARIABLES.has(ref)) {
        offending.push(`"{{${ref}}}"`);
      }
    }
  }
  if (offending.length === 0) return { status: "ok" };
  const hint = name === "@deepseek-ai/dsh-persona" && offending.some((entry) => entry.includes("cwd"))
    ? "（0.2.1-rc.3 起内置 {{cwd}} 已移除：工作目录由 working-directory 服务的 runtime context 提供，改写真「runtime context 里的 Current working directory」）"
    : "";
  return {
    status: "fail",
    why: `提示词变量未注册：${[...new Set(offending)].join("、")} → prompt 组装会抛 unknown prompt variable；loop 只注册 provider / model${hint}`,
  };
}
