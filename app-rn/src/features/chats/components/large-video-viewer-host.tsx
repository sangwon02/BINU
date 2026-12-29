import { useCallback, useState, type ReactNode } from 'react';

import type { MediaRefPayload } from '@/features/media/media-envelope';

import { LargeVideoViewerModal } from './large-video-bubble';
import { LargeVideoViewerContext } from './large-video-viewer-context';

/**
 * 스레드 전체의 큰 동영상 뷰어 — 줄이 다시 마운트돼도 보던 영상이 닫히지 않는다.
 *
 * `canShow` 는 매 렌더 다시 묻는다. 말풍선 안에 있던 때는 메시지가 잠기거나 지워지면 말풍선과 함께
 * 뷰어도 사라졌으므로, 그 규칙을 여기서 그대로 지킨다.
 */
export function LargeVideoViewerHost({
  canShow,
  children,
}: {
  canShow: (messageId: string) => boolean;
  children: ReactNode;
}) {
  const [viewing, setViewing] = useState<{ messageId: string; payload: MediaRefPayload } | null>(
    null,
  );
  // 안 변하는 함수여야 한다 — 메모된 줄들이 이 값을 구독하므로 바뀌면 전부 다시 그려진다.
  const open = useCallback(
    (messageId: string, payload: MediaRefPayload) => setViewing({ messageId, payload }),
    [],
  );
  const close = useCallback(() => setViewing(null), []);
  const showing = viewing !== null && canShow(viewing.messageId);
  // 상태까지 지운다 — 남겨 두면 그 메시지가 목록에 다시 들어올 때 뷰어가 저절로 열린다.
  if (viewing !== null && !showing) setViewing(null);
  return (
    <LargeVideoViewerContext.Provider value={open}>
      {children}
      {showing ? <LargeVideoViewerModal payload={viewing.payload} onClose={close} /> : null}
    </LargeVideoViewerContext.Provider>
  );
}

interface LargeVideoViewerMessage {
  messageId: string;
  lockedByAuthorId?: string | undefined;
  sealedBroken?: true | undefined;
}

/**
 * 스레드의 `canShow` — 지금도 이 메시지를 화면에 띄워도 되는가. 스레드 넷이 같은 규칙을 쓴다.
 *
 * `messages` 는 접기 **전** 전체 목록이어야 한다. 접힌 행을 넘기면 묶음의 나머지 장이 없는 메시지로 잡힌다.
 *
 * '눌러서 보기': 다시 가려지면 말풍선 내용이 언마운트돼 뷰어도 닫혔다(`TapToReveal` 은 가려진 동안
 * children 을 그리지 않는다). 연 표시는 대표 행 id 로 남으므로 묶음은 어느 장이든 열려 있으면 연 것으로
 * 친다 — 안 그러면 새 항목이 와 대표 행이 바뀌는 순간 닫혀서 고치려던 문제가 그대로 남는다.
 */
export function canShowLargeVideo(
  messageId: string,
  messages: readonly LargeVideoViewerMessage[],
  tapToReveal: {
    enabled: boolean;
    revealedIds: Readonly<Record<string, true>>;
    membersOf: ReadonlyMap<string, readonly { messageId: string }[]>;
  },
): boolean {
  const message = messages.find((m) => m.messageId === messageId);
  if (message === undefined) return false;
  if (message.lockedByAuthorId !== undefined || message.sealedBroken === true) return false;
  if (!tapToReveal.enabled) return true;
  if (tapToReveal.revealedIds[messageId] === true) return true;
  for (const members of tapToReveal.membersOf.values()) {
    if (members.some((m) => m.messageId === messageId)) {
      return members.some((m) => tapToReveal.revealedIds[m.messageId] === true);
    }
  }
  return false;
}
