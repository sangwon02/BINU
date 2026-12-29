/** 대화 번역 — 언어팩을 받고, 글을 따로 도는 프로세스에 넘긴다. */

import { utilityProcess, type UtilityProcess } from 'electron';

import type { TranslateLang } from '../engine/translate-lang';
import { ensurePack, missingBytes, pairsFor } from '../engine/translate-packs';
import type { TranslateJob } from './translate-worker';
import workerPath from './translate-worker?modulePath';

/** 이만큼 옮길 것이 없으면 번역 프로세스를 끝낸다(메모리 약 0.5GB 를 돌려받는다). */
const IDLE_MS = 60_000;

export class Translator {
  private child: UtilityProcess | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private nextId = 0;
  private readonly waiting = new Map<number, (texts: string[] | null) => void>();

  constructor(private readonly dir: string) {}

  private pairs = (sources: TranslateLang[], target: TranslateLang) =>
    sources.flatMap((s) => pairsFor(s, target));

  /** 더 받아야 하는 언어팩 크기(바이트). */
  missing(sources: TranslateLang[], target: TranslateLang): number {
    return missingBytes(this.dir, this.pairs(sources, target));
  }

  async prepare(sources: TranslateLang[], target: TranslateLang): Promise<void> {
    for (const pair of this.pairs(sources, target)) await ensurePack(this.dir, pair);
  }

  /** 입력과 같은 길이. 대화에 새로 나온 언어면 언어팩을 먼저 받는다(휴대폰과 같다). 못 옮기면 null. */
  async translate(
    texts: string[],
    source: TranslateLang,
    target: TranslateLang,
  ): Promise<string[] | null> {
    const pairs = pairsFor(source, target);
    if (pairs.length === 0 || texts.length === 0) return texts;
    await this.prepare([source], target);
    const id = this.nextId++;
    const child = this.running();
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      child.postMessage({ id, texts, pairs } satisfies TranslateJob);
    });
  }

  stop(): void {
    if (this.idle !== null) clearTimeout(this.idle);
    this.child?.kill();
  }

  private running(): UtilityProcess {
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = null;
    if (this.child !== null) return this.child;
    const child = utilityProcess.fork(workerPath, [this.dir], { serviceName: 'BINU Translate' });
    child.on('message', ({ id, texts }: { id: number; texts: string[] }) => {
      this.waiting.get(id)?.(texts);
      this.waiting.delete(id);
      if (this.waiting.size > 0) return;
      if (this.idle !== null) clearTimeout(this.idle);
      this.idle = setTimeout(() => {
        this.child = null; // 끝나는 사이에 온 글은 새로 띄운 프로세스로
        child.kill();
      }, IDLE_MS);
    });
    // 엔진 오류 · 메모리 부족으로 죽었다 — 기다리던 글은 원문으로 두고, 다음 번역 때 새로 띄운다.
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      for (const done of this.waiting.values()) done(null);
      this.waiting.clear();
    });
    this.child = child;
    return child;
  }
}
