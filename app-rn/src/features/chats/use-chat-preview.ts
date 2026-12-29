import { useCallback, useEffect, useState } from 'react';

import { translate } from '@/features/i18n/language-store';

import type { ChatRow } from './chats-model';
import { listPreviewText } from './list-preview-text';
import { collapseMediaAlbums } from './media-album';
import { foldComments } from './message-comment';
import { foldMessageEdits } from './message-edit';
import { formatNormalMessageTime } from './normal-chat-model';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import {
  PREVIEW_HIDDEN_REASON,
  type PreviewHiddenReason,
  type PreviewMessage,
  type PreviewState,
} from './components/chat-preview-sheet';
import { isSealedBodyText } from './normal-sealed-envelope';
import { isRoomLocked } from './room-lock-store';

/** 미리보기에 필요한 최소 필드 — 1:1 row 와 그룹 row 가 공유하는 모양. */
interface PreviewSource {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  timestamp: number;
  status?: string;
}

/**
 * 이 방의 로컬 대화를 읽는다.
 *
 * ⚠️ 방마다 **저장소도 키도 다르다.** 예전엔 종류를 가리지 않고
 * `useNormalSignalMessageStore.loadConversation(row.id)` 하나로 읽어서, 미리보기가
 * 보이는 두 경우 모두 항상 비어 있었다:
 *   - 일반 1:1 — 그 저장소가 맞지만 키가 방 id 가 아니라 **상대 user_id** 다
 *     (`use-normal-conversation` 의 `storageKey = peerUserId`).
 *   - 일반 단톡 — 메시지가 아예 다른 저장소(`useNormalGroupStore`)에 산다.
 *
 * (비밀방·잠긴 방은 위 `previewVisibility` 가 먼저 가리므로 여기 오지 않는다.)
 */
export async function loadPreviewSource(row: ChatRow): Promise<PreviewSource[]> {
  if (row.isGroup || row.isSecretGroup) {
    return useNormalGroupStore.getState().loadGroup(row.id);
  }
  return useNormalSignalMessageStore.getState().loadConversation(row.peerUsername ?? row.id);
}

/**
 * 미리보기에 보여줄 최근 메시지 개수.
 *
 * 예전엔 3이었다. 2026-08 목업이 "최근 채팅 내역"을 시트 높이(600)만큼 보여주고
 * 넘치면 **메시지 영역 안에서 스크롤**하라고 정해서, 3줄로는 그 영역이 늘 헐겁다.
 * 20은 600 높이를 채우고도 남는 양이고(한 줄 ≈ 40pt), 로컬 DB 를 읽는 비용도
 * 사실상 같다 — 어차피 방 전체를 읽어 와서 끝에서 잘라 쓴다.
 */
export const PREVIEW_LIMIT = 20;

/**
 * 미리보기에 무엇을 보여줄지 정하는 순수 판정.
 *
 * 가리는 두 경우:
 *   - **비밀방** — 모듈 게이트(그리고 K_author)를 통과해야 열람할 수 있는 방이다.
 *     목록 롱프레스로 본문이 나오면 그 게이트가 무의미해진다.
 *   - **비밀번호가 걸린 방** — 사용자가 직접 "들어올 때 확인받겠다" 고 건 잠금이다.
 *     미리보기가 그걸 건너뛰면 잠금을 건 이유가 사라진다.
 *
 * ⚠️ 돌려주는 것은 **사유 코드**지 문장이 아니다. 2026-08 목업이 두 경우에 서로 다른
 * 아이콘·제목·부제(그리고 비밀방만 라임)를 붙였는데, 문장 하나로는 그 셋을 못 고른다.
 * 문구 표는 화면(`PREVIEW_NOTICE`)이 들고, 이 판정은 "무엇 때문에 가렸나" 만 말한다.
 */
export function previewVisibility(row: ChatRow): {
  hidden: boolean;
  reason: PreviewHiddenReason | null;
} {
  if (row.isSecret || row.isSecretGroup) {
    return { hidden: true, reason: PREVIEW_HIDDEN_REASON.secret };
  }
  if (isRoomLocked(row.id)) {
    return { hidden: true, reason: PREVIEW_HIDDEN_REASON.locked };
  }
  return { hidden: false, reason: null };
}

/**
 * 최근 N개만, 오래된 것 → 최신 순으로. 시트는 위에서 아래로 시간이 흐르고 **가장
 * 최근 메시지가 맨 아래**다(스펙: 최신 메시지 기준 하단부터 노출).
 *
 * 말풍선은 대화방 그대로 그린다(`PreviewBubble`) — 예전엔 원문을 글자로 찍어서 사진이 base64 로
 * 보였다(2026-11-06 제보). 그래서 대화방과 같은 순서로 접는다: 수정본은 원본에, 댓글은 흐름 밖으로,
 * 사진 묶음은 장마다 메시지가 따로라 한 말풍선으로. `bodyText` 는 말풍선으로 못 그릴 때의 한 줄이다.
 */
export function toPreviewMessages(
  messages: {
    messageId: string;
    senderId: string;
    /** 미디어 전용 메시지는 본문이 없다 — 미리보기에선 종류만 알려 준다. */
    bodyText: string | null;
    timestamp: number;
    status?: string;
  }[],
  selfId: string,
): PreviewMessage[] {
  const edits = foldMessageEdits(messages);
  const newestFirst = [...foldComments(edits.rows, { keepOrphans: true }).rows].reverse();
  const albums = collapseMediaAlbums(newestFirst);
  const rows = albums.rows.slice(0, PREVIEW_LIMIT).reverse();
  return rows.map((m) => ({
    messageId: m.messageId,
    senderId: m.senderId,
    // 일반 1:1 모듈 보호(2026-11-01) — 보호 글은 목록 롱프레스 미리보기에 보이지 않는다(보낸 사람 모듈 상태를
    // 여기서는 보지 않는다). `listPreviewText` 가 가린다.
    bodyText: listPreviewText(m.bodyText) || translate('(Attachment)', '(첨부)'),
    raw: isSealedBodyText(m.bodyText) ? null : m.bodyText,
    ...(albums.membersOf.has(m.messageId) && { albumMembers: albums.membersOf.get(m.messageId) }),
    timeLabel: formatNormalMessageTime(m.timestamp),
    mine: m.senderId.toLowerCase() === selfId.toLowerCase(),
  }));
}

/**
 * 목록 롱프레스 미리보기 — 대상 방과 그 방의 최근 대화.
 *
 * ⚠️ **읽음 처리를 하지 않는다.** 로컬 DB 를 읽기만 하고 markRead 는 부르지 않는다.
 * 미리보기로 안읽음이 사라지면 "안 봤는데 봤다고 표시" 가 되고, 상대 화면의 안읽은
 * 숫자도 같이 잘못 내려간다.
 */
export function useChatPreview(selfId: string): {
  row: ChatRow | null;
  state: PreviewState;
  open: (row: ChatRow) => void;
  close: () => void;
} {
  const [row, setRow] = useState<ChatRow | null>(null);
  // 결과를 **대상 방과 함께** 들고 있는다. 방이 바뀔 때 effect 안에서 'loading' 으로
  // 되돌리면 렌더가 한 번 더 돌고(cascading render), 그 프레임 동안 **이전 방의 대화가
  // 새 방 미리보기에 보인다**. 값에 방 id 를 묶으면 읽는 쪽에서 바로 걸러진다.
  const [stored, setStored] = useState<{ roomId: string; state: PreviewState }>({
    roomId: '',
    state: { kind: 'loading' },
  });
  const setState = (roomId: string, next: PreviewState) => setStored({ roomId, state: next });

  // 가림 판정은 순수 함수라 **렌더에서 바로** 낸다. effect 로 미루면 렌더가 한 번 더
  // 돌고(cascading render), 그 한 프레임 동안 비밀방/잠긴 방의 본문이 스쳐 보인다.
  const visibility = row === null ? null : previewVisibility(row);
  const state: PreviewState =
    row === null
      ? { kind: 'loading' }
      : visibility?.hidden && visibility.reason !== null
        ? { kind: 'hidden', reason: visibility.reason }
        : stored.roomId === row.id
          ? stored.state
          : { kind: 'loading' };

  useEffect(() => {
    if (row === null) return;
    // 가려진 방은 로컬 대화를 읽지도 않는다 — 보여주지 않을 것을 메모리에 올릴 이유가 없다.
    if (previewVisibility(row).hidden) return;

    let cancelled = false;
    void loadPreviewSource(row)
      .then((messages) => {
        if (cancelled) return;
        const preview = toPreviewMessages(messages, selfId);
        setState(
          row.id,
          preview.length === 0 ? { kind: 'empty' } : { kind: 'ready', messages: preview },
        );
      })
      .catch(() => {
        // ⚠️ 실패를 `empty` 로 접지 않는다. 예전엔 그랬는데, 그러면 읽기가 깨진 방이
        // "아직 대화가 없는 방" 으로 보여 사용자가 다시 시도할 이유를 못 찾는다.
        if (!cancelled) setState(row.id, { kind: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [row, selfId]);

  const open = useCallback((target: ChatRow) => setRow(target), []);
  const close = useCallback(() => setRow(null), []);

  return { row, state, open, close };
}
