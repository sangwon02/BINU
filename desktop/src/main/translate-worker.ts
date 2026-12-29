/** 번역만 하는 프로세스 — 안 쓰면 main 이 끝내서 메모리를 돌려받는다(`translate.ts`). */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createTranslator } from '../engine/translate-engine';
import type { Pair } from '../engine/translate-packs';
import glue from '../../vendor/bergamot/bergamot-translator.js?raw';
import wasmPath from '../../vendor/bergamot/bergamot-translator.wasm?asset';

export interface TranslateJob {
  id: number;
  texts: string[];
  pairs: Pair[];
}

const [packs] = process.argv.slice(2);
const ready = createTranslator(glue, readFileSync(wasmPath), (pair, name) => {
  const path = join(packs!, pair, `${name}.bin`);
  return existsSync(path) ? readFileSync(path) : null;
});

process.parentPort.on('message', ({ data }: { data: TranslateJob }) => {
  void ready
    .then((translate) => translate(data.texts, data.pairs))
    .then(
      (texts) => process.parentPort.postMessage({ id: data.id, texts }),
      () => process.exit(1), // 한 번 멈춘 엔진은 다시 못 쓴다 — 다음 번역 때 새로 뜬다
    );
});
