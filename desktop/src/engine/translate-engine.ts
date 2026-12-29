/**
 * 대화 번역 엔진 — Firefox 의 번역 엔진(vendor/bergamot)을 불러 글을 옮긴다. 글은 이 PC 밖으로 나가지 않는다.
 * 한쪽 방향마다 메모리를 200 - 350MB 쓰므로 따로 도는 프로세스(`main/translate-worker.ts`)에서만 부른다.
 */

import { runInThisContext } from 'node:vm';

import type { Pair } from './translate-packs';

/** 언어팩 파일 하나를 읽는다. 없는 파일(vocab ↔ srcvocab · trgvocab)이면 null. */
export type ReadPack = (pair: Pair, name: string) => Uint8Array | null;

// Firefox `translations-engine.worker.js` 와 같은 설정.
const CONFIG = [
  'beam-size: 1',
  'normalize: 1.0',
  'word-penalty: 0',
  'max-length-break: 128',
  'mini-batch-words: 1024',
  'workspace: 128',
  'max-length-factor: 2.0',
  'skip-cost: true',
  'cpu-threads: 0',
  'quiet: true',
  'quiet-translation: true',
  'gemm-precision: int8shiftAlphaAll',
  'alignment: soft',
].join('\n');

/** 마지막 글자가 글 · 숫자면 문장 부호가 없는 것이다. */
const OPEN_END = /[\p{L}\p{N}]$/u;

/**
 * 문장 부호 없이 짧게 쓴 말은 엔진이 자주 틀린다("안녕" → Bye). 마침표를 붙이고 영어 첫 글자를 크게 해서 넣고,
 * 결과에서 붙인 마침표를 뗀다. 옮기지 못한 줄('')은 원문으로 둔다.
 */
const dress = (line: string) =>
  OPEN_END.test(line)
    ? `${line.replace(/^[a-z](?=[a-z']*(?:[\s,!?]|$))/, (c) => c.toUpperCase())}.` // 주소는 그대로
    : line;
const undress = (line: string, out: string) =>
  (OPEN_END.test(line) ? out.replace(/[.。]\s*$/, '') : out) || line;

export async function createTranslator(glue: string, wasm: Uint8Array, read: ReadPack) {
  // 엔진 파일은 브라우저 워커용이라 워커인 척 부른다. 스스로 받아 오는 것은 없다(wasmBinary 를 준다).
  const load = runInThisContext(
    `(function (self, location, importScripts) {${glue}\nreturn loadBergamot;})`,
  )({ location: { href: '' } }, { href: '' }, () => undefined);
  const M = await new Promise<any>((resolve, reject) => {
    const module = load({
      INITIAL_MEMORY: 41_943_040,
      print: () => undefined,
      printErr: () => undefined,
      wasmBinary: wasm,
      onAbort: () => reject(new Error('translation engine failed to start')),
      onRuntimeInitialized: () => setTimeout(() => resolve({ module })),
    });
  }).then((r) => r.module);
  const service = new M.BlockingService({ cacheSize: 0 });

  const models = new Map<Pair, any>();
  const memory = (bytes: Uint8Array, align: number) => {
    const m = new M.AlignedMemory(bytes.byteLength, align);
    m.getByteArrayView().set(bytes);
    return m;
  };
  /** 모델을 연다. `keep` 말고 두 개를 넘기면 먼저 연 것을 닫는다 — 메모리가 계속 늘지 않게. */
  const modelOf = (pair: Pair, keep: Pair[]) => {
    const open = models.get(pair);
    if (open !== undefined) return open;
    for (const old of [...models.keys()]) {
      if (models.size < 2) break;
      if (keep.includes(old)) continue;
      models.get(old).delete();
      models.delete(old);
    }
    const vocabs = new M.AlignedMemoryList();
    for (const name of ['vocab', 'srcvocab', 'trgvocab']) {
      const bytes = read(pair, name);
      if (bytes !== null) vocabs.push_back(memory(bytes, 64));
    }
    const model = new M.TranslationModel(
      pair.slice(0, 2),
      pair.slice(2),
      CONFIG,
      memory(read(pair, 'model')!, 256),
      memory(read(pair, 'lex')!, 64),
      vocabs,
      null,
    );
    models.set(pair, model);
    return model;
  };

  /** 입력과 같은 길이. 줄마다 옮겨 줄바꿈을 그대로 둔다. */
  return (texts: string[], pairs: Pair[]): string[] => {
    const lines = texts.map((t) => t.split('\n'));
    const input = new M.VectorString();
    const options = new M.VectorResponseOptions();
    const sent = lines.flat().filter((l) => l.trim() !== '');
    for (const line of sent) {
      input.push_back(dress(line));
      options.push_back({ qualityScores: false, alignment: false, html: false });
    }
    const opened = pairs.map((p) => modelOf(p, pairs));
    const res =
      opened.length > 1
        ? service.translateViaPivoting(opened[0], opened[1], input, options)
        : service.translate(opened[0], input, options);
    try {
      let at = 0;
      // 꺼낸 답도 따로 지운다 — 목록을 지워도 남아서 엔진 메모리가 계속 는다.
      const next = (): string => {
        const r = res.get(at++);
        const out = r.getTranslatedText();
        r.delete();
        return out;
      };
      return lines.map((ls) =>
        ls.map((l) => (l.trim() === '' ? l : undress(l, next()))).join('\n'),
      );
    } finally {
      input.delete();
      options.delete();
      res.delete();
    }
  };
}
