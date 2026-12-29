import { useEffect, useState } from 'react';

import { isTranslationSupported, type TranslateLang } from '../../../modules/binu-translate';

import {
  applyRoomTarget,
  clearRoomTranslations,
  roomLang,
  useTranslateStore,
} from './translate-store';

/**
 * 채팅방 상단 번역 버튼 · 시트에 필요한 것. `supported` 가 false(네이티브 모듈 없음 · iOS 18 미만)면 호출부는
 * 버튼을 그리지 않는다.
 *
 * - `toggle(on)`: 켜면 그 방에서 마지막으로 고른 언어(없으면 앱 화면 언어)로, 끄면 원문으로.
 * - `chooseLang(lang)`: 그 언어로 바꾸고 번역을 켠다.
 *
 * 비밀 방이면 방을 나갈 때 그 방 번역문을 메모리에서 버린다(`clearRoomTranslations`).
 */
export function useRoomTranslate(roomKey: string) {
  const target = useTranslateStore((state) => state.targets[roomKey] ?? null);
  const lang = useTranslateStore((state) => state.langs[roomKey]) ?? roomLang(roomKey);
  const preparing = useTranslateStore((state) => state.preparing[roomKey] === true);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => () => clearRoomTranslations(roomKey), [roomKey]);
  return {
    supported: isTranslationSupported(),
    target,
    lang,
    preparing,
    menuOpen,
    openMenu: () => setMenuOpen(true),
    closeMenu: () => setMenuOpen(false),
    toggle: (on: boolean) => {
      void applyRoomTarget(roomKey, on ? roomLang(roomKey) : null);
    },
    chooseLang: (next: TranslateLang) => {
      setMenuOpen(false);
      void applyRoomTarget(roomKey, next);
    },
  };
}
