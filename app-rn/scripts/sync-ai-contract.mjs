/**
 * AI 계약 동기화 — 학습 쪽(Python, `BINU/ai/workspace/src`)과 앱(TS)이 같은 계약을 쓰게 한다.
 *
 *   node scripts/sync-ai-contract.mjs            # 기본 원본: ../ai/workspace/src
 *   BINU_AI_SRC=/path/to/src node scripts/sync-ai-contract.mjs
 *
 * 가져오는 것 (→ src/features/assistant/contract/):
 *   - rules/rules.json · rules/rules_test.json  그대로 복사 (규칙 · 라우터 표)
 *   - label/prompt.py 의 TEACHER_SYSTEM          → teacher-prompt.ts (사전학습 모델의 시스템 프롬프트)
 *   - label/prompt.py 의 SCHEMA                  → agentplan.schema.json (AgentPlan 출력 문법)
 *   - 원본 파일 sha256 · rules 버전              → contract-version.json
 *
 * `ai/` 는 git 밖이라 앱이 기준으로 삼는 것은 이 사본이다. 원본이 바뀌면 다시 돌리고 골든도 다시 만든다
 * (`scripts/assistant-golden.py`).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const src = path.resolve(
  process.env.BINU_AI_SRC ?? path.join(appRoot, '..', 'ai', 'workspace', 'src'),
);
const out = path.join(appRoot, 'src', 'features', 'assistant', 'contract');

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function python(code) {
  // Windows 는 `py`, 나머지는 `python3` — 먼저 되는 것을 쓴다.
  for (const exe of ['python3', 'python', 'py']) {
    try {
      return execFileSync(exe, ['-c', code], {
        cwd: src,
        encoding: 'utf8',
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  throw new Error('python 을 찾지 못했다');
}

if (!fs.existsSync(path.join(src, 'rules', 'rules.json'))) {
  throw new Error(`원본이 없다: ${src} (BINU_AI_SRC 로 지정)`);
}
fs.mkdirSync(out, { recursive: true });

for (const name of ['rules.json', 'rules_test.json']) {
  fs.copyFileSync(path.join(src, 'rules', name), path.join(out, name));
}

const dumped = JSON.parse(
  python(
    'import json, sys; sys.path.insert(0, "."); from label.prompt import TEACHER_SYSTEM, SCHEMA; ' +
      'print(json.dumps({"system": TEACHER_SYSTEM, "schema": SCHEMA}, ensure_ascii=False))',
  ),
);
fs.writeFileSync(
  path.join(out, 'agentplan.schema.json'),
  `${JSON.stringify(dumped.schema, null, 2)}\n`,
);
const promptFile = path.join(out, 'teacher-prompt.ts');
const promptSource =
  '// scripts/sync-ai-contract.mjs 가 만든 파일 — 손으로 고치지 않는다(원본: ai/workspace/src/label/prompt.py).\n\n' +
  '/** 사전학습 모델용 시스템 프롬프트 — 교사 라벨링과 같은 판정 규칙 · 예시. */\n' +
  `export const TEACHER_SYSTEM =\n  ${JSON.stringify(dumped.system)};\n`;
// CI 가 format:check 를 돌린다 — 만든 파일도 prettier 모양으로 둔다.
const prettier = await import('prettier');
const prettierOptions = (await prettier.resolveConfig(promptFile)) ?? {};
fs.writeFileSync(
  promptFile,
  await prettier.format(promptSource, { ...prettierOptions, filepath: promptFile }),
);

const rules = JSON.parse(fs.readFileSync(path.join(src, 'rules', 'rules.json'), 'utf8'));
const version = {
  rules: rules.version,
  sources: Object.fromEntries(
    [
      'rules/rules.json',
      'rules/rules_test.json',
      'label/prompt.py',
      'agent/state.py',
      'agent/session.py',
      'agent/router.py',
      'rules/engine.py',
    ].map((f) => [f, sha256(path.join(src, f))]),
  ),
};
fs.writeFileSync(path.join(out, 'contract-version.json'), `${JSON.stringify(version, null, 2)}\n`);
console.log(`synced contract rules ${rules.version} → ${path.relative(appRoot, out)}`);
