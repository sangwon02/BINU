/**
 * 일반 채팅 모듈 보호(2026-11-01 · UI 방식) — 보호 표시 봉투 · 싸기 · 풀기.
 *
 * 모듈을 등록한 사람이 보낸 글은 이 봉투에 싸서 보낸다. 받는 쪽은 보낸 사람의 모듈이 지금 붙어 있을 때만
 * 풀어서 보여 주고, 아니면 가린다(`normal-sealed-present`). 암호화는 하지 않는다 — 보여 줄지 말지는 화면이
 * 정한다(사용자 결정 · 2026-11-01 "UI로만").
 *
 * ## 모양 — 답장 껍데기 안에 원래 글
 *
 * ```
 * \x1EREPLY\x1E{"quote":{"messageId":"<대상 id 또는 "">","senderId":"<인용 대상 작성자>","snippet":"가려진 메시지"},
 *              "text":"최신 앱에서 볼 수 있는 메시지",
 *              "pg":{"v":1,"a":"<A>","k":"msg|edit|comment","t":"<대상 id>","b":"<원래 글 · base64(UTF-8)>"}
 *              [,"edit":true | ,"comment":true]}      ← 반드시 맨 끝
 * ```
 *
 * 옛 앱도 아는 답장 sentinel 이라 옛 앱에는 "가려진 메시지 인용 + 안내 문구" 답장으로 보인다. 수정 · 댓글
 * 표식은 맨 끝에 둔다 — 목록 · 정리 SQL 이 `,"edit":true}` 꼬리로 수정본 줄을 알아본다(`EDIT_ROW_SQL`).
 *
 * 안쪽(`b`)은 기존 평문 형식 그대로를 base64 로 담는다(글 / 미디어 / 답장 / 카드 …) — 옛 앱의 길게 누르기
 * 미리보기는 저장 원문을 그대로 그려서, 평문으로 담으면 글이 읽혔다(2026-11-03). 수정 · 댓글이면 새 글 · 댓글 본문만
 * 넣고, 풀 때 원래의 수정 · 댓글 봉투로 다시 만든다 — 그 뒤의 접기 · 표시는 지금 코드 그대로. 사라지는
 * 메시지 표식(`\x1ETTL\x1E`)은 이 봉투 **바깥**을 감싼다.
 *
 * 봉투의 작성자(`pg.a`)가 실제 보낸 사람과 다르면 깨진 메시지로 본다 — 남의 보호 글을 옮겨 붙인 것.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

import { encodeCommentBodyText } from './message-comment';
import { encodeEditBodyText } from './message-edit';
import { encodeReplyBodyText, isReplyBodyText } from './normal-reply-body-codec';

/** 옛 앱 · 가려진 행 미리보기에 보이는 바깥 글. */
export const SEALED_PLACEHOLDER_TEXT = '최신 앱에서 볼 수 있는 메시지';
/** 바깥 인용 스냅샷 · 보호 글을 인용할 때의 스냅샷 — 늘 이것. */
export const SEALED_SNIPPET = '가려진 메시지';

export type SealedKind = 'msg' | 'edit' | 'comment';

/** 풀지 않고도 아는 봉투의 겉 — 가려진 행이 종류 · 대상을 알게. */
export interface SealedRef {
  kind: SealedKind;
  /** 수정 · 댓글의 대상 id. 보통 메시지면 ''. */
  targetId: string;
  /** 인용 대상의 작성자 — 수정이면 A, 댓글이면 부모 글 작성자, 보통이면 A. */
  quoteSenderId: string;
  authorId: string;
}

export type OpenedNormal =
  /** 봉투가 아니다 — 원문 그대로 쓴다. */
  | { kind: 'plain' }
  /** 풀었다 — `body` 는 원래 형식(수정 · 댓글이면 원래 봉투). */
  | { kind: 'open'; body: string; sealed: SealedRef }
  /** 보낸 사람이 다르거나 형식이 깨졌다. */
  | { kind: 'broken' };

const KINDS: readonly SealedKind[] = ['msg', 'edit', 'comment'];

export interface SealNormalBodyParams {
  authorId: string;
  kind: SealedKind;
  /** 수정 · 댓글의 대상 id. 보통 메시지면 ''. */
  targetId: string;
  /** 인용 대상 작성자 ({@link SealedRef.quoteSenderId}). */
  quoteSenderId: string;
  /** 원래 형식의 본문(수정 · 댓글이면 새 글 · 댓글 글만). TTL 표식은 넣지 않는다. */
  inner: string;
}

/** 보호 표시 봉투로 싼 바깥 본문. */
export function sealNormalBody(params: SealNormalBodyParams): string {
  const pg = {
    v: 1,
    a: params.authorId,
    k: params.kind,
    t: params.targetId,
    // 원래 글은 base64(UTF-8) 로 담는다(2026-11-03) — 암호화가 아니라, 저장 원문을 그대로 그리는 옛 앱
    // 화면(채팅 목록 길게 누르기 미리보기)에 글이 읽히는 꼴로 보이지 않게 하려는 것이다.
    b: toBase64(new TextEncoder().encode(params.inner)),
  };
  const reply = encodeReplyBodyText(
    {
      messageId: params.targetId,
      senderId: params.quoteSenderId,
      snippet: SEALED_SNIPPET,
    },
    SEALED_PLACEHOLDER_TEXT,
  );
  const flag =
    params.kind === 'edit' ? ',"edit":true' : params.kind === 'comment' ? ',"comment":true' : '';
  return `${reply.slice(0, -1)},"pg":${JSON.stringify(pg)}${flag}}`;
}

interface ParsedSealed {
  ref: SealedRef;
  inner: string;
}

function parseSealed(raw: string): ParsedSealed | 'plain' | 'broken' {
  if (!isReplyBodyText(raw)) return 'plain';
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(raw.slice(raw.indexOf('{'))) as Record<string, unknown>;
  } catch {
    return 'plain';
  }
  if (typeof json !== 'object' || json === null || !('pg' in json)) return 'plain';
  const pg = json.pg as Record<string, unknown> | null;
  const quote = json.quote as Record<string, unknown> | null;
  if (typeof pg !== 'object' || pg === null || typeof quote !== 'object' || quote === null) {
    return 'broken';
  }
  const kind = pg.k as SealedKind;
  if (
    pg.v !== 1 ||
    typeof pg.a !== 'string' ||
    pg.a.length === 0 ||
    !KINDS.includes(kind) ||
    typeof pg.t !== 'string' ||
    typeof pg.b !== 'string' ||
    typeof quote.senderId !== 'string'
  ) {
    return 'broken';
  }
  // 겉 표식과 안쪽 종류가 어긋나면 깨진 것 — 옛 SQL 꼬리 판별 · 접기가 다른 종류로 보지 않게.
  const flaggedEdit = json.edit === true;
  const flaggedComment = json.comment === true;
  if (flaggedEdit !== (kind === 'edit') || flaggedComment !== (kind === 'comment')) {
    return 'broken';
  }
  if ((kind === 'msg') !== (pg.t.length === 0)) return 'broken';
  let inner: string;
  try {
    inner = new TextDecoder().decode(fromBase64(pg.b));
  } catch {
    return 'broken';
  }
  return {
    ref: { kind, targetId: pg.t, quoteSenderId: quote.senderId, authorId: pg.a },
    inner,
  };
}

/** 봉투면 겉 정보, 아니면 null (깨진 봉투도 null — 그때는 {@link openNormalSealed} 가 broken). */
export function peekSealedRef(raw: string | null | undefined): SealedRef | null {
  if (!raw) return null;
  const parsed = parseSealed(raw);
  return typeof parsed === 'string' ? null : parsed.ref;
}

/** 보호 표시 봉투 모양인가 (깨진 것 포함). */
export function isSealedBodyText(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return parseSealed(raw) !== 'plain';
}

/** 디코드 지점 하나 — 모든 소비처가 이 결과를 쓴다. `senderId` 는 실제로 보낸 사람. */
export function openNormalSealed(raw: string, ctx: { senderId: string }): OpenedNormal {
  const parsed = parseSealed(raw);
  if (parsed === 'plain') return { kind: 'plain' };
  if (parsed === 'broken') return { kind: 'broken' };
  const { ref, inner } = parsed;
  if (ref.authorId.trim().toLowerCase() !== ctx.senderId.trim().toLowerCase()) {
    return { kind: 'broken' };
  }
  const target = { messageId: ref.targetId, senderId: ref.quoteSenderId };
  const body =
    ref.kind === 'edit'
      ? encodeEditBodyText(target, '', inner)
      : ref.kind === 'comment'
        ? encodeCommentBodyText(target, '', inner)
        : inner;
  return { kind: 'open', body, sealed: ref };
}
