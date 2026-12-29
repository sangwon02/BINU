import { createContext, useContext, useEffect } from 'react';

import { detectLang } from './detect-lang';
import { cacheBucket, cacheKey, requestTranslation, useTranslateStore } from './translate-store';

/**
 * 번역을 켤 수 있는 방의 키(`translateRoomKey`). 일반 · 비밀 1:1 / 그룹 스레드가 내려 준다 — 미리보기
 * 같은 다른 곳에는 없어서 그곳 말풍선은 언제나 원문이다. 가려진 말풍선(`TapToReveal`, 모듈 보호)은 본문을
 * 그리지 않으므로 번역도 일어나지 않는다.
 */
export const TranslateRoomContext = createContext<string | null>(null);

/**
 * 말풍선 글의 번역문. 방이 번역 모드가 아니거나, 이미 그 언어이거나, 아직 옮기는 중이거나, 옮기지 못했으면
 * null — 호출부는 원문을 보여 준다.
 */
export function useTranslatedText(text: string, enabled: boolean): string | null {
  const roomKey = useContext(TranslateRoomContext);
  const target = useTranslateStore((state) =>
    roomKey === null ? undefined : state.targets[roomKey],
  );
  const source = enabled && target !== undefined ? detectLang(text) : null;
  const bucket = roomKey === null ? '' : cacheBucket(roomKey);
  const key =
    source !== null && target !== undefined && source !== target
      ? cacheKey(target, text, bucket)
      : null;
  const cached = useTranslateStore((state) => (key === null ? undefined : state.cache[key]));
  useEffect(() => {
    if (key === null || cached !== undefined || source === null || target === undefined) return;
    requestTranslation(text, source, target, bucket);
  }, [key, cached, source, target, text, bucket]);
  return cached !== undefined && cached.length > 0 ? cached : null;
}
