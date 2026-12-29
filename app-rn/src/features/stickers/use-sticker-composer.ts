import { useCallback, useRef, useState } from 'react';
import { Keyboard } from 'react-native';

import type { MasticonId } from '@/features/chats/veil-masticon';

import { buildStickerBody } from './sticker-body';
import { findPack, type StickerDef } from './sticker-catalog';

/** 캐릭터의 색 — 받는 쪽도 이 색으로 그린다(라임 스프라이트). 모르는 팩이면 라임. */
function tintOf(pack: string): MasticonId {
  return findPack(pack)?.tint ?? 'lime';
}

/**
 * 입력창의 이모티콘 — 판 열고 닫기 · 고른 것(미리보기) · 보내기. 일반 1:1 · 단톡 스레드가 같이
 * 쓴다. 보내는 길(`send`)은 스레드가 준다 — 글 메시지와 같은 파이프라인(E2EE · 사라지는 메시지
 * 타이머)을 그대로 탄다.
 */
export function useStickerComposer(send: (body: string) => Promise<void>) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ pack: string; def: StickerDef } | null>(null);

  const toggle = useCallback(() => {
    setOpen((was) => {
      // 판은 키보드 자리에 올라온다 — 열 때 키보드를 내린다.
      if (!was) Keyboard.dismiss();
      return !was;
    });
  }, []);
  const close = useCallback(() => setOpen(false), []);
  // 보낼 이모티콘은 ref 로도 쥔다 — 보내기를 빠르게 두 번 누르면 두 번째 누름이 아직 비워지기 전의
  // `draft` 를 보고 같은 이모티콘을 또 보낸다. 바꾸는 곳(고르기 · 취소 · 보내기)에서만 같이 적는다.
  const draftRef = useRef<{ pack: string; def: StickerDef } | null>(null);
  const pick = useCallback((def: StickerDef, pack: string) => {
    draftRef.current = { pack, def };
    setDraft({ pack, def });
  }, []);
  const cancel = useCallback(() => {
    draftRef.current = null;
    setDraft(null);
  }, []);
  const sendDraft = useCallback(() => {
    const picked = draftRef.current;
    if (!picked) return;
    draftRef.current = null;
    const body = buildStickerBody(
      { pack: picked.pack, id: picked.def.id, tint: tintOf(picked.pack) },
      picked.def.label,
    );
    setDraft(null);
    void send(body);
  }, [send]);

  // 미리보기 색 — 고른 캐릭터의 색.
  const tint = tintOf(draft?.pack ?? '');

  return { tint, open, draft, toggle, close, pick, cancel, sendDraft };
}
