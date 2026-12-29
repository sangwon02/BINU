/**
 * 지금 이 앱 실행에서 **실제로 보내고 있는** 메시지 (2026-10-20).
 *
 * 보내는 도중 앱이 죽으면(보내고 바로 쓸어 닫기 · 크래시 · OS 가 종료) 그 메시지는 저장소에
 * `pending` 으로 남는다. 다시 켜도 아무도 보내지 않고, 실패 표시가 아니라서 다시 보내기
 * 버튼도 안 뜬다 — 사용자 화면에서는 영영 "보내는 중" 인 메시지가 된다.
 *
 * 방을 열 때 내 `pending` 메시지 중 여기 없는 것은 중단된 것으로 보고 `failed` 로 바꾼다
 * (`staleOutgoingIds`). 이 앱 실행에서 보내는 중인 것은 여기 있으므로 건드리지 않는다.
 */

import { translate, type Translate } from '@/features/i18n/language-store';

import { isEditBodyText } from './message-edit';

const inFlight = new Map<string, number>();

/** 메시지 id 로 보내는 동안 `task` 를 돌린다 — 끝나면(성공이든 실패든) 목록에서 뺀다. */
export async function trackSend<T>(messageId: string, task: () => Promise<T>): Promise<T> {
  inFlight.set(messageId, (inFlight.get(messageId) ?? 0) + 1);
  try {
    return await task();
  } finally {
    const left = (inFlight.get(messageId) ?? 1) - 1;
    if (left <= 0) inFlight.delete(messageId);
    else inFlight.set(messageId, left);
  }
}

export function isSendInFlight(messageId: string): boolean {
  return inFlight.has(messageId);
}

/** 내가 보낸 `pending`/`sending` 메시지 중 지금 보내고 있지 않은 것 — 중단된 전송. */
export function staleOutgoingIds(
  rows: readonly { messageId: string; senderId: string; status: string }[],
  selfId: string,
): string[] {
  if (selfId === '') return [];
  return rows
    .filter(
      (r) =>
        r.senderId === selfId &&
        (r.status === 'pending' || r.status === 'sending') &&
        !inFlight.has(r.messageId),
    )
    .map((r) => r.messageId);
}

/**
 * 화면에 띄우는 실패 사유. 메시지 행(`error_message`)에 **이 한국어 그대로** 저장되고
 * 자동 재전송 판정(`isTransientSendError`)의 키이기도 하다 — 바꾸지 말고, 영어 화면은
 * 그릴 때 옮긴다({@link sendFailureDisplayText}).
 */
export const INTERRUPTED_SEND_ERROR = '전송이 중단됐어요. 다시 보내 주세요.';

/**
 * 상대가 아직 서버에 E2EE 신원 · 프리키를 안 올렸을 때의 실패 사유(`direct-send`).
 * 위와 같이 저장되는 문장이라 한국어 그대로 두고 그릴 때 옮긴다.
 */
export const PEER_KEYS_MISSING_SEND_ERROR =
  '상대가 아직 E2EE 키를 등록하지 않았습니다 (상대 기기에서 앱 로그인 필요)';

/**
 * 비공개 계정에 승인 전에 보냈다 — 서버 `POST /messages/send` 의 403 `recipient_private`
 * (2026-10-27). 행에는 서버 오류 원문(`ApiRequestError` 메시지) 그대로 저장되고, 그릴 때
 * 안내로 바꾼다. 영어 원문이 말풍선에 그대로 뜨면 사용자는 무슨 뜻인지 모른다.
 */
export const RECIPIENT_PRIVATE_SEND_ERROR = 'API 403: recipient_private';

/**
 * "상대가 수락해야 보낼 수 있다" 안내 — 위 실패의 말풍선 문구이자, 승인 대기 중인 1:1 방
 * 입력창을 잠글 때의 한 줄(`peer-chat-gate`)이다. 두 자리가 같은 말을 쓰도록 여기 하나만 둔다.
 */
export function recipientPrivateText(t: Translate = translate): string {
  return t(
    'You can message them once they accept your request.',
    '상대가 수락하면 메시지를 보낼 수 있어요',
  );
}

/** 저장된 실패 사유(한국어) → 영어. 여기 없는 한국어 사유는 영어 화면에서 일반 안내로 그린다. */
const SEND_ERROR_EN: ReadonlyMap<string, string> = new Map([
  [INTERRUPTED_SEND_ERROR, 'Sending was interrupted. Please send it again.'],
  [
    PEER_KEYS_MISSING_SEND_ERROR,
    "The recipient hasn't registered encryption keys yet (they need to sign in to the app on their device).",
  ],
]);

/**
 * 말풍선 아래 실패 사유 — 저장값은 그대로 두고 그릴 때 표시 언어로 바꾼다 (2026-10-24).
 * 화면은 `useT()` 의 `t` 를 넘겨 언어가 바뀌면 다시 그려지게 한다.
 */
export function sendFailureDisplayText(error: string, t: Translate = translate): string {
  // 서버 오류 원문이라 표(한국어 저장값)에 없다 — 원문을 그대로 그리기 전에 먼저 본다.
  if (error.includes(RECIPIENT_PRIVATE_SEND_ERROR)) return recipientPrivateText(t);
  const en = SEND_ERROR_EN.get(error);
  if (en !== undefined) return t(en, error);
  // 표에 없는 사유 — 대개 모듈 계층의 한국어 원문이다(예: K_author 캐시 miss). 영어 화면에는
  // 일반 안내를, 한국어 화면에는 원문 그대로를 보인다. 영어 원문은 두 화면 모두 그대로다.
  return HANGUL.test(error)
    ? t("Couldn't send. Check your module connection and try again.", error)
    : error;
}

const HANGUL = /[ㄱ-ㆎ가-힣]/;

/**
 * 이보다 오래된 중단 전송은 **자동으로 다시 보내지 않는다** — 하루 지난 말을 말없이 보내면
 * 받는 사람도 보낸 사람도 놀란다. 그런 것만 실패로 돌려 사용자가 고르게 한다.
 */
export const AUTO_RESEND_WINDOW_MS = 24 * 60 * 60 * 1000;

interface InterruptedRow {
  messageId: string;
  senderId: string;
  status: string;
  bodyText: string | null;
  timestamp: number;
}

/**
 * 중단된 전송을 어떻게 할지 (2026-10-21 · 사용자 요청 "보내자마자 종료해도 실패로 남지 않게").
 *
 * 예전엔 전부 실패로 돌려 "다시 보내기" 를 눌러야 했다. 이제는 **같은 메시지 id · 원래 발송
 * 시각** 그대로 자동으로 다시 보낸다(오래된 순 — 대화 순서 유지). 받는 쪽은 메시지 id 로
 * 저장하므로(`INSERT OR REPLACE`) 앱이 죽기 직전에 이미 나간 것이었어도 두 번 보이지 않는다.
 *
 * 실패로 돌리는 것: 보낼 준비가 안 됐을 때(암호 저장소 미준비) · 본문이 없는 행 · 하루 넘은 것.
 */
export function planInterruptedSends<T extends InterruptedRow>(
  rows: readonly T[],
  selfId: string,
  input: { now: number; canSend: boolean },
): { resend: T[]; fail: string[] } {
  const stale = new Set(staleOutgoingIds(rows, selfId));
  const resend: T[] = [];
  const fail: string[] = [];
  for (const r of rows) {
    if (!stale.has(r.messageId)) continue;
    const resendable =
      input.canSend &&
      r.bodyText !== null &&
      r.bodyText.length > 0 &&
      input.now - r.timestamp <= AUTO_RESEND_WINDOW_MS;
    if (resendable) resend.push(r);
    else fail.push(r.messageId);
  }
  resend.sort((a, b) => a.timestamp - b.timestamp);
  return { resend, fail };
}

/**
 * 일시적인 실패라 **자동으로 다시 보낼 만한가** (2026-10-21 · 5대 QA).
 *
 * 보내자마자 앱을 뒤로 보내면 요청이 시간 초과·네트워크 오류로 끊겨 'failed' 로 남았고, 앱으로
 * 돌아와도 "재시도" 를 직접 눌러야 했다. 네트워크 · 시간 초과 · 서버 일시 오류 · 중단만
 * 고른다 — 권한 · 멤버 아님 · 키 없음처럼 다시 보내도 같은 결과인 실패는 손대지 않는다.
 */
const TRANSIENT_SEND_ERROR =
  /request timed out|network request failed|fetch failed|failed to fetch|aborted|API 0:|API 5\d\d|ECONN|ETIMEDOUT|EAI_AGAIN/i;

export function isTransientSendError(error: string | null | undefined): boolean {
  if (error === undefined || error === null || error === '') return false;
  return error === INTERRUPTED_SEND_ERROR || TRANSIENT_SEND_ERROR.test(error);
}

/** 이보다 오래된 실패는 자동으로 다시 보내지 않는다 — 늦은 말이 말없이 나가지 않게. */
export const AUTO_RETRY_FAILED_WINDOW_MS = 10 * 60 * 1000;

/**
 * 방을 열거나 앱이 다시 앞으로 나왔을 때 자동으로 다시 보낼 내 실패 메시지 (오래된 순).
 * 같은 메시지 id · 원래 시각으로 다시 나가므로 받는 쪽에 두 번 생기지 않는다.
 *
 * 수정본(`message-edit.ts`)은 뺀다 (2026-10-31). 못 보낸 수정본은 말풍선을 고치기 전 글로 되돌리고
 * '다시 보내기' 를 묻는다 — 몇 분 뒤 말없이 다시 나가면 아무것도 안 했는데 글이 바뀐다.
 */
export function transientFailuresToRetry<T extends InterruptedRow & { errorMessage?: string }>(
  rows: readonly T[],
  selfId: string,
  now: number,
): T[] {
  if (selfId === '') return [];
  return rows
    .filter(
      (r) =>
        r.senderId === selfId &&
        r.status === 'failed' &&
        r.bodyText !== null &&
        r.bodyText.length > 0 &&
        now - r.timestamp <= AUTO_RETRY_FAILED_WINDOW_MS &&
        isTransientSendError(r.errorMessage) &&
        !isEditBodyText(r.bodyText) &&
        !inFlight.has(r.messageId),
    )
    .sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * 보내다 끊긴 내 메시지 중 **본문이 잠긴** 것이 있는가 (2026-10-22 · 비밀방).
 *
 * 비밀방은 내 메시지도 내 K_author 로 봉인해 저장한다. 앱을 다시 켜고 방을 연 직후에는 그 키를
 * 아직 받아 오는 중이라 내 행이 잠겨(본문 null) 읽히고, 그대로 계획하면 "본문이 없는 행" 으로
 * 보고 전부 실패로 돌렸다 — 보내다 앱이 꺼진 175통이 자동으로 다시 나가지 않았다(5대 실측).
 */
export function hasLockedOwnUnsent(
  rows: readonly (InterruptedRow & { lockedByAuthorId?: string })[],
  selfId: string,
): boolean {
  if (selfId === '') return false;
  return rows.some(
    (r) =>
      r.senderId === selfId &&
      (r.status === 'pending' || r.status === 'sending') &&
      r.bodyText === null &&
      r.lockedByAuthorId !== undefined,
  );
}

/** 방 진입 때 내 K_author 를 받아 오기를 기다리는 최대 시간. */
export const OWN_KAUTHOR_WAIT_MS = 15_000;

/** `check` 가 참이 될 때까지 기다린다. 제한 시간 안에 참이 되면 true. */
export async function waitUntil(
  check: () => boolean,
  timeoutMs: number,
  stepMs = 250,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return true;
}

/** 테스트 격리. */
export function __resetInFlightSendsForTest(): void {
  inFlight.clear();
}
