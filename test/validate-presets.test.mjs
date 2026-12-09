// Regression gates for missing packages and default-exported Config schemas.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-preset-gate-'));
try {
  const file = path.join(dir, 'agent.cordis.yml');
  const run = () => spawnSync(process.execPath, [path.join(root, 'scripts/validate-presets.mjs'), file], {
    encoding: 'utf8', env: process.env,
  });
  await writeFile(file, "- id: missing\n  name: '@deepseek-ai/compat-missing-package'\n");
  const missing = run();
  const output = missing.stdout + missing.stderr;
  if (output.includes('找不到 @deepseek-ai/dsh') && missing.status === 0) {
    console.log('Preset gate regressions skipped: install DSH to run real schema checks.');
  } else {
    assert.equal(missing.status, 1, output);
    assert.match(output, /FAIL.*missing/);
    console.log('✔ Missing preset package fails validation');
    await writeFile(file, "- id: invalid\n  name: '@deepseek-ai/dsh-workflow-ptc'\n  config:\n    provider: 123\n");
    const invalid = run();
    assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
    assert.match(invalid.stdout + invalid.stderr, /FAIL.*invalid/);
    console.log('✔ Default-exported Config rejects invalid configuration');

    // 0.2.1-rc.3 removed the built-in {{cwd}} prompt variable: a persona that
    // still references it mounts fine but fails every prompt assembly. The gate
    // must catch it, and must accept the registered {{model}} variable.
    await writeFile(file, "- id: persona\n  name: '@deepseek-ai/dsh-persona'\n  config:\n    prefix: 'Working in {{cwd}} as {{model}}'\n");
    const unknownVariable = run();
    const unknownOutput = unknownVariable.stdout + unknownVariable.stderr;
    assert.equal(unknownVariable.status, 1, unknownOutput);
    assert.match(unknownOutput, /提示词变量未注册.*\{\{cwd\}\}/);
    console.log('✔ Unregistered {{cwd}} prompt variable fails validation');

    await writeFile(file, "- id: persona\n  name: '@deepseek-ai/dsh-persona'\n  config:\n    prefix: 'Working in {{model}}'\n");
    const registeredVariable = run();
    assert.equal(registeredVariable.status, 0, registeredVariable.stdout + registeredVariable.stderr);
    console.log('✔ Registered {{model}} prompt variable passes validation');
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
