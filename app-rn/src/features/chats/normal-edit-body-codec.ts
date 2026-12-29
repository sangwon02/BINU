/**
 * 일반 채팅(1:1 · 단톡) 메시지 수정(edit) sentinel 코덱 — 2026-10-31.
 *
 * ## WHY 시그널이 아니라 메시지로 보내는가
 *
 * 수정본은 **새 본문 평문**이라 서버가 보면 안 된다. `POST /signals` 는 payload 를 그대로
 * 릴레이하는 평문 통로라 못 쓴다. 비밀방은 K_author 로 재봉인해 시그널에 실을 수 있지만
 * 일반 채팅의 본문 키는 Signal 세션(1:1) · Sender Key(단톡)라 한 통마다 새 키다.
 *
 * 그래서 답장 · 미디어와 같은 규약을 따른다 — 평범한 메시지의 **평문 안에** sentinel + JSON 을
 * 실어 기존 파이프라인이 그대로 암호화하게 한다. 받는 쪽은 이 봉투를 새 말풍선으로 넣지 않고,
 * 같은 작성자의 원래 메시지 본문만 바꾼다(`applyNormalEdit`).
 *
 * 형식: `\x1EEDIT\x1E` || JSON `{ id: <원래 메시지 id>, text: <새 본문> }`
 *
 * ⚠️ 이 봉투를 모르는 옛 앱은 sentinel 이 섞인 글을 새 말풍선으로 보여 준다.
 */

const EDIT_SENTINEL = '\x1EEDIT\x1E';

interface EditSentinelJson {
  id: string;
  text: string;
}

export interface DecodedEditBodyText {
  /** 고칠 원래 메시지 id. */
  targetId: string;
  /** 새 본문. */
  text: string;
}

export function encodeEditBodyText(targetId: string, text: string): string {
  const json: EditSentinelJson = { id: targetId, text };
  return EDIT_SENTINEL + JSON.stringify(json);
}

export function isEditBodyText(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.startsWith(EDIT_SENTINEL);
}

/** 깨진 payload 는 null — 호출부는 그 메시지를 버린다(새 말풍선으로도 넣지 않는다). */
export function decodeEditBodyText(text: string | null | undefined): DecodedEditBodyText | null {
  if (!isEditBodyText(text)) return null;
  try {
    const parsed = JSON.parse(
      (text as string).slice(EDIT_SENTINEL.length),
    ) as Partial<EditSentinelJson>;
    if (typeof parsed.id !== 'string' || parsed.id === '') return null;
    if (typeof parsed.text !== 'string' || parsed.text.trim() === '') return null;
    return { targetId: parsed.id, text: parsed.text };
  } catch {
    return null;
  }
}
