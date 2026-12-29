import { useCallback, useEffect, useState } from 'react';

import { useToastStore } from '@/components/toast';
import { translate } from '@/features/i18n/language-store';

/** 원본으로 옮겨 간 뒤 그 말풍선을 강조해 두는 시간(ms) — 어디로 왔는지 눈에 띄게. */
export const JUMP_FLASH_MS = 1600;

export interface MessageJump {
  /**
   * 이 메시지로 옮겨 간다. 지금 불러온 목록에 없으면(지워졌거나 아직 안 불러온 옛 대화) false.
   */
  jumpTo: (messageId: string) => boolean;
  /** 옮겨 가는 동안의 데이터 index — 강조가 끝나면 null(검색 스크롤이 다시 쓴다). */
  targetIndex: number | null;
  /** 이동 요청 일련번호 — 같은 메시지를 다시 눌러도 다시 스크롤한다. */
  nonce: number;
  /** 강조할 메시지 id. */
  flashId: string | null;
}

/**
 * 답장 인용을 누르면 **원본 메시지로 올라간다**(2026-10-28 · 눌러도 아무 일이 없었다).
 *
 * 일반 · 비밀 1:1 · 단톡 4개 스레드가 같이 쓴다. 스크롤은 방 안 검색과 같은 장치
 * (`useScrollToSearchHit` · 가상화 실패 재시도 포함)로 하고, 스레드는 이 훅의 `targetIndex`
 * 가 있으면 그것을, 없으면 검색 결과를 넘긴다. 목록은 `inverted`(최신순)라 index 도 그 축이다.
 */
export function useMessageJump(messages: readonly { messageId: string }[]): MessageJump {
  const [state, setState] = useState<{ id: string; nonce: number } | null>(null);
  const [nonce, setNonce] = useState(0);

  const jumpTo = useCallback(
    (messageId: string) => {
      if (!messages.some((m) => m.messageId === messageId)) return false;
      setNonce((n) => n + 1);
      setState((prev) => ({ id: messageId, nonce: (prev?.nonce ?? 0) + 1 }));
      return true;
    },
    [messages],
  );

  // 강조는 잠깐만 — 끝나면 검색이 열려 있을 때 그 결과 위치로 돌아갈 수 있게 비운다.
  useEffect(() => {
    if (state === null) return undefined;
    const timer = setTimeout(() => setState(null), JUMP_FLASH_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const index = state === null ? -1 : messages.findIndex((m) => m.messageId === state.id);
  return {
    jumpTo,
    targetIndex: index >= 0 ? index : null,
    nonce,
    flashId: state?.id ?? null,
  };
}

/** 원본을 못 찾았을 때 — 지워졌거나, 아직 불러오지 않은 옛 대화다. */
export function notifyQuoteMissing(): void {
  useToastStore
    .getState()
    .show(
      translate(
        "Couldn't find the original message. Scroll up to load older messages.",
        '원본 메시지를 찾지 못했어요. 위로 올려 이전 대화를 더 불러와 주세요.',
      ),
    );
}
