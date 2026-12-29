/** 대화 번역(화면) — 휴대폰 `features/translate` 와 같은 규칙. 번역문은 메모리에만 두고, 껐다 켜면 원문이다. */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import { flushSync } from 'react-dom';

import { parseBubblePayload } from '@/features/chats/chat-card';
import { findLinks } from '@/features/chats/link-util';
import { editableTextOf } from '@/features/chats/message-edit';
import { isStickerBody } from '@/features/stickers/sticker-body';
import { detectLang } from '@/features/translate/detect-lang';

import type { PcMessage } from '../engine/engine';
import { TRANSLATE_TEXT_MAX, type TranslateLang } from '../engine/translate-lang';

/** 지금 방을 보여 줄 언어. null = 원문. */
export const TranslateTo = createContext<TranslateLang | null>(null);

/** `언어\0원문` → 번역문. '' = 옮기지 못함(원문을 보여 준다). */
const cache = new Map<string, string>();
const CACHE_MAX = 2000; // 넘으면 비우고 지금 보이는 것부터 다시 채운다
const BATCH_MAX = 40;
const watchers = new Set<() => void>();
const watch = (cb: () => void) => {
  watchers.add(cb);
  return () => void watchers.delete(cb);
};

interface Job {
  text: string;
  source: TranslateLang;
  target: TranslateLang;
}
const queued = new Map<string, Job>();
const asked = new Set<string>();
/** 같은 글을 보이는 자리 수 — 사라지는 글의 번역은 마지막 자리가 없어질 때 지운다. */
const users = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

function ask(key: string, job: Job): void {
  if (asked.has(key)) return;
  asked.add(key);
  queued.set(key, job);
  timer ??= setTimeout(() => void flush(), 30);
}

async function flush(): Promise<void> {
  timer = null;
  const groups = Map.groupBy(queued, ([, j]) => `${j.source}>${j.target}`);
  queued.clear();
  for (const all of groups.values()) {
    const { source, target } = all[0]![1];
    const ready = await window.binu.translatePrepare([source], target);
    // 언어팩을 받는 사이 사라진 글 · 해제된 연결의 글은 넘기지 않는다.
    const group = all.filter(([key]) => asked.has(key));
    for (let i = 0; i < group.length; i += BATCH_MAX) {
      const batch = group.slice(i, i + BATCH_MAX);
      const texts = batch.map(([, j]) => j.text);
      const out = ready
        ? await window.binu.translate(texts, source, target).catch(() => null)
        : null;
      if (cache.size + batch.length > CACHE_MAX) cache.clear();
      batch.forEach(([key, job], n) => {
        // 방을 나가며 비운 뒤에 온 결과는 버린다.
        if (asked.delete(key)) cache.set(key, sameLinks(job.text, out?.[n] ?? ''));
      });
      // 맨 아래를 보고 있었으면 글이 길어져도 맨 아래로 둔다.
      const list = document.querySelector('.msgs');
      const atEnd = list && list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      flushSync(() => watchers.forEach((cb) => cb()));
      if (atEnd) list.scrollTop = list.scrollHeight;
    }
  }
}

/** 옮기다 주소가 바뀌면 엉뚱한 곳이 열린다 — 그런 글은 원문으로 둔다. */
function sameLinks(text: string, out: string): string {
  const urls = (s: string) =>
    findLinks(s)
      .map((l) => l.url)
      .join('\n');
  return urls(text) === urls(out) ? out : '';
}

/** 번역문을 메모리에서 버린다(연결을 해제했을 때). */
export function forgetTranslations(): void {
  cache.clear();
  queued.clear();
  asked.clear();
}

/** 옮기지 못한 자리는 번역을 다시 켤 때 다시 해 본다. */
export function retryFailed(): void {
  for (const [key, out] of cache) if (out === '') cache.delete(key);
}

/** 이 대화에 나오는 언어들 — 받을 언어팩을 고를 때 본다. */
export const langsIn = (messages: PcMessage[]): TranslateLang[] => [
  ...new Set(
    messages.flatMap((m) => {
      if (m.text === null || isStickerBody(m.text)) return [];
      if (parseBubblePayload(m.text).kind !== 'plain') return [];
      return detectLang(editableTextOf(m.text)) ?? [];
    }),
  ),
];

/**
 * 글 한 덩어리 — 번역이 켜진 방이면 화면에 보일 때 옮겨 바꿔 그린다. 옮기는 동안 · 못 옮기면 원문. `fades` = 사라지는
 * 글 — 화면에서 없어지면 원문 · 번역문을 메모리에도 남기지 않는다.
 */
export function Translated({
  text,
  fades = false,
  children,
}: {
  text: string;
  fades?: boolean;
  children: (shown: string) => ReactNode;
}) {
  const target = useContext(TranslateTo);
  const source = target === null || text.length > TRANSLATE_TEXT_MAX ? null : detectLang(text);
  const key = source === null || source === target ? null : `${target}\0${text}`;
  const out = useSyncExternalStore(watch, () => (key === null ? undefined : cache.get(key)));
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (key === null || out !== undefined) return undefined;
    // 방의 글을 모두 그려 두므로, 눈에 들어온 것만 옮긴다.
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      ask(key, { text, source: source!, target: target! });
    });
    io.observe(box.current!);
    return () => io.disconnect();
  }, [key, out]);
  useEffect(() => {
    if (key === null) return undefined;
    users.set(key, (users.get(key) ?? 0) + 1);
    return () => {
      const left = users.get(key)! - 1;
      if (left > 0) users.set(key, left);
      else users.delete(key);
      if (left > 0 || !fades) return;
      cache.delete(key);
      queued.delete(key);
      asked.delete(key); // 지금 옮기는 중이면 온 결과를 버린다
    };
  }, [key, fades]);
  // bdi — 아랍어 글은 오른쪽에서 왼쪽으로.
  return <bdi ref={box}>{children(out || text)}</bdi>;
}
