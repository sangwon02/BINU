/**
 * 일반 채팅 모듈 보호(2026-11-01 · UI 방식) · 보내는 쪽 — 방 설정 "모듈 없으면 가리기" 를 켠 방에서 내 일반
 * 1:1 · 단톡 글을 보호 표시 봉투에 싸서 보낸다(`normal-sealed-envelope`). 받는 쪽은 내 모듈이 붙어 있을 때만
 * 보여 준다.
 *
 * 기본은 꺼짐 — 예전처럼 다 보인다(2026-11-03 사용자 결정 · 예전엔 모듈을 등록하면 모든 방이 저절로 켜졌다).
 * 모듈이 없거나 떼고 있어도 보내는 것은 막지 않는다. 받는 쪽에서 가려질 뿐이고, 내 화면에 안내 한 줄이 뜬다
 * (`module-gate-notice`).
 */

import { isModuleGateRoom } from './module-gate-room-store';
import { decodeCommentBodyText } from './message-comment';
import { decodeEditBodyText } from './message-edit';
import { decodeEditBodyText as decodeEditSentinel } from './normal-edit-body-codec';
import { decodeReplyBodyText } from './normal-reply-body-codec';
import { isSealedBodyText, sealNormalBody, type SealedKind } from './normal-sealed-envelope';
import { decodeTtlBodyText, encodeTtlBodyText } from './normal-ttl-body-codec';

function nonEmptyTarget<T>(value: T | null, targetOf: (v: T) => string): T | null {
  return value !== null && targetOf(value).length > 0 ? value : null;
}

/**
 * 보낼 본문 → 보호 표시 본문. 사라지는 메시지 표식은 바깥에 다시 씌우고, 수정 · 댓글은 새 글 · 댓글만 안에
 * 넣어 종류 · 대상을 봉투 겉(`pg.k` · `pg.t`)에 둔다. 이미 봉투 모양인 글은 보통 메시지로 통째로 싼다.
 */
export function protectOutgoingBody(body: string, selfUserId: string): string {
  const ttl = decodeTtlBodyText(body);
  const unwrapped = ttl?.body ?? body;
  let kind: SealedKind = 'msg';
  let targetId = '';
  let quoteSenderId = selfUserId;
  let inner = unwrapped;
  const looksSealed = isSealedBodyText(unwrapped);
  const edit = looksSealed
    ? null
    : nonEmptyTarget(decodeEditBodyText(unwrapped), (e) => e.targetId);
  // 훅의 `editMessage` 가 쓰는 `\x1EEDIT\x1E` 수정본 — 자기 글만 고치므로 대상 작성자는 나다. 이걸 보통
  // 메시지로 싸면 받는 쪽에 새 말풍선이 생겼다(2026-11-02).
  const editSentinel =
    looksSealed || edit !== null
      ? null
      : nonEmptyTarget(decodeEditSentinel(unwrapped), (e) => e.targetId);
  const comment =
    looksSealed || edit !== null || editSentinel !== null
      ? null
      : nonEmptyTarget(decodeCommentBodyText(unwrapped), (c) => c.parentId);
  if (edit !== null) {
    kind = 'edit';
    targetId = edit.targetId;
    quoteSenderId = edit.authorId;
    inner = edit.text;
  } else if (editSentinel !== null) {
    kind = 'edit';
    targetId = editSentinel.targetId;
    inner = editSentinel.text;
  } else if (comment !== null) {
    kind = 'comment';
    targetId = comment.parentId;
    quoteSenderId = decodeReplyBodyText(unwrapped)?.quote.senderId ?? '';
    inner = comment.text;
  }
  const sealed = sealNormalBody({ authorId: selfUserId, kind, targetId, quoteSenderId, inner });
  return ttl === null ? sealed : encodeTtlBodyText(ttl.sec, sealed);
}

/** 이 방에 가리기를 켰으면 보호 표시로 싼 본문, 아니면 그대로. */
export async function protectOutgoingIfRoomGated(
  body: string,
  selfUserId: string,
  conversationId: string,
): Promise<string> {
  if (selfUserId.trim().length === 0) return body;
  return (await isModuleGateRoom(conversationId)) ? protectOutgoingBody(body, selfUserId) : body;
}
