/**
 * 대화 번역 확인 — 언어팩을 받아(처음 한 번 약 145MB) 실제 엔진으로 옮겨 본다.
 *
 * 실행:  npm run translate-smoke
 */

import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTranslator } from '../src/engine/translate-engine';
import { ensurePack, missingBytes, pairsFor } from '../src/engine/translate-packs';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`FAIL · ${what}`);
  console.log(`ok · ${what}`);
};

async function main(): Promise<void> {
  const dir = join(tmpdir(), 'binu-translate-packs');
  check(pairsFor('ko', 'ja').join() === 'koen,enja', '한국어 → 일본어는 영어를 거친다');
  check(pairsFor('en', 'ko').join() === 'enko', '영어 → 한국어는 한 번에');
  const none = join(dir, 'none');
  check(
    missingBytes(none, ['koen', 'koen']) === missingBytes(none, ['koen']) &&
      missingBytes(none, ['koen']) > 30e6,
    '없는 언어팩 크기(같은 것은 한 번만)',
  );

  await Promise.all([ensurePack(dir, 'koen'), ensurePack(dir, 'koen')]); // 같이 불러도 한 번만
  await ensurePack(dir, 'enko');
  await ensurePack(dir, 'jaen');
  await ensurePack(dir, 'enja');
  check(missingBytes(dir, ['koen', 'enko']) === 0, '언어팩 받기 · 해시 확인 · 풀기');

  const vendor = 'vendor/bergamot'; // npm run 은 desktop/ 에서 돈다
  const translate = await createTranslator(
    readFileSync(join(vendor, 'bergamot-translator.js'), 'utf8'),
    readFileSync(join(vendor, 'bergamot-translator.wasm')),
    (pair, name) => {
      const path = join(dir, pair, `${name}.bin`);
      return existsSync(path) ? readFileSync(path) : null;
    },
  );
  const [hi, meeting, link, lines] = translate(
    [
      '안녕',
      '오늘 회의 몇 시야?',
      '이거 봐 https://www.example.com/pc/ 여기서 받아',
      '첫 줄이에요\n\n- 둘째 줄이에요',
    ],
    ['koen'],
  );
  console.log([hi, meeting, link, lines]);
  check(hi === 'Hi', '짧은 인사 — 붙인 마침표도 떼어 낸다');
  check(/meeting/i.test(meeting!), '문장');
  check(link!.includes('https://www.example.com/pc/'), '주소는 그대로');
  check(/^[^\n]+\n\n- [^\n]+$/.test(lines!), '줄바꿈은 그대로');
  const [ko] = translate(['See you tomorrow at 3'], ['enko']);
  check(/내일/.test(ko!), `영어 → 한국어: ${ko}`);
  const [url] = translate(['https://www.example.com/pc/ check this out'], ['enko']);
  check(url!.startsWith('https://www.example.com/pc/ '), `주소로 시작하는 글: ${url}`);
  const long = 'We will meet at the station and walk to the office together. '.repeat(60);
  const out = translate([`${long}\n${'a'.repeat(5000)}\nSee you soon`], ['enko'])[0]!.split('\n');
  check(out[0]!.length > 1000 && /[가-힣]/.test(out[0]!), '긴 글');
  check(out[1]!.length > 0 && /[가-힣]/.test(out[2]!), '못 옮긴 줄은 원문, 나머지 줄은 옮긴다');
  const [ja] = translate(['감사합니다'], ['koen', 'enja']);
  check(/ありがとう/.test(ja!), `한국어 → 일본어: ${ja}`);
  const [back] = translate(['ありがとうございます'], ['jaen', 'enko']); // 모델 네 개째 — 앞 것을 닫고 연다
  check(/감사/.test(back!), `일본어 → 한국어: ${back}`);
  console.log('PASS');
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
