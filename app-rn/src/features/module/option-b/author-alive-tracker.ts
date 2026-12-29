import { ed25519Verify } from '@/crypto/normal/primitives/ed25519';
import { fromBase64 } from '@/crypto/encoding';

import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';
import { useKAuthorSessionStore } from './k-author-session-store';
import { fetchModuleIdentityPub } from './module-identity-api';
import type { AuthorId } from './types';

/**
 * 작성자 생존 추적 — **신호가 끊기면 잠근다** (fail-closed).
 *
 * ## 왜 필요한가
 *
 * 자석 뗌 `revoke_kauthor` 는 반대 방향이다 — 신호가 **오면** 잠근다. 그래서 그
 * 신호가 못 오는 상황에서는 아무 일도 일어나지 않는다:
 *
 *   - 서버가 죽었다
 *   - 서버가 적대적이라 revoke 를 일부러 안 보낸다
 *   - **내가** 비행기 모드로 바꿔 revoke 를 피한다 ← 이게 제일 곤란하다
 *
 * 마지막 경우는 수신자가 능동적으로 회수를 회피할 수 있다는 뜻이라, 위협모델상
 * 그냥 둘 수 없다. 그래서 반대로 뒤집는다 — 살아 있다는 **증명이 계속 와야만**
 * 키를 유지한다. 아무것도 안 오면(=끊기면) 폐기한다.
 *
 * ## 왜 서명인가
 *
 * 서버를 믿지 않기 때문이다. 평범한 "살아 있음" 메시지라면 적대적 서버가 계속
 * 지어내 나를 영원히 열어 둘 수 있다. 증명은 **모듈만** 만들 수 있는 Ed25519
 * 서명이고, 검증은 여기서 모듈 identity pub 으로 한다.
 *
 * ## 재생 방어
 *
 * 모듈에 시계가 없어 절대 시각을 못 쓴다. 대신 서명 안에 든
 * `(boot_counter, uptime_ms)` 는 모듈 일생 동안 엄격히 증가한다 — boot_counter
 * 는 NVS 에 있고 켤 때마다 +1, uptime 은 그 부팅 안에서 단조. 마지막으로 본
 * 값보다 **큰 것만** 받아들이므로:
 *
 *   - 옛 프레임 재생 → 값이 작다 → 거부
 *   - 최신 프레임 반복 → 값이 같다 → 거부
 *
 * ## 한계 (정직하게)
 *
 * 앱을 개조한 수신자에게는 소용없다 — 타이머를 지우면 그만이다. 이 방어가 실제로
 * 막는 것은 **정직한 클라이언트 + 적대적 서버 + 신호 회피** 조합이다. 개조된
 * 클라이언트까지 막으려면 평문이 앱 RAM 에 오지 않아야 하고(복호를 모듈 안에서
 * 수행), 그건 훨씬 큰 설계 변경이다.
 */

/** 모듈이 증명을 보내는 주기. 펌웨어 `ATTEST_INTERVAL_MS` 와 짝. */
export const ATTEST_INTERVAL_MS = 30_000;

/**
 * 이만큼 침묵하면 그 작성자의 K_author 를 폐기한다.
 *
 * 주기의 3배 — 잠깐 끊겼다고 헛되이 잠그면 사용자는 멀쩡한 대화가 잠기는 걸
 * 겪는다. 3번 놓칠 여유를 준다. 짧게 잡을수록 회피 창이 줄지만 오탐이 는다.
 */
export const ATTEST_SILENCE_TIMEOUT_MS = 90_000;

/** 서명 도메인 — 펌웨어 `ATTEST_DOMAIN` 과 **바이트가 같아야 한다.** */
const ATTEST_DOMAIN = 'binu/module-alive/v1';

/** payload = boot_counter(4) + uptime(4) + sig(64). */
const ATTEST_FRAME_LEN = 72;

interface AliveRecord {
  /** 마지막으로 검증에 성공한 시각 (앱 시계). */
  lastSeenAtMs: number;
  /** 마지막으로 본 (boot_counter, uptime) — 이보다 커야 받아들인다. */
  lastBootCounter: number;
  lastUptimeMs: number;
}

const records = new Map<AuthorId, AliveRecord>();

/** 서명 대상 바이트 — 펌웨어가 서명한 것과 정확히 같아야 한다. */
function signedMessage(frame: Uint8Array): Uint8Array {
  const domain = new TextEncoder().encode(ATTEST_DOMAIN);
  const out = new Uint8Array(domain.length + 8);
  out.set(domain, 0);
  out.set(frame.subarray(0, 8), domain.length);
  return out;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

/** (boot_counter, uptime) 사전식 비교 — 새 것이 엄격히 커야 true. */
export function isStrictlyNewer(
  prev: { bootCounter: number; uptimeMs: number },
  next: { bootCounter: number; uptimeMs: number },
): boolean {
  if (next.bootCounter !== prev.bootCounter) return next.bootCounter > prev.bootCounter;
  return next.uptimeMs > prev.uptimeMs;
}

/**
 * 왜 거절했는지를 **작성자별로 한 번씩만** 남긴다.
 *
 * ⚠️ 2026-08-19: 이 함수의 거절 경로가 전부 조용했다. 그 결과 "다른 사람이 보낸
 * 채팅이 안 보인다" 를 조사할 때, 두 에뮬의 생존 증명이 **받아들여지지 않는다**는
 * 사실은 보이는데 **왜** 인지는 로그가 한 줄도 없었다. 받아들여지지 않으면 그
 * 작성자는 침묵으로 취급돼 그 사람 메시지가 잠긴 채로 남는다 — 사용자에게는
 * "안 보인다" 로 보인다.
 *
 * fail-closed 는 옳다. 다만 **왜 닫혔는지는 말해야 한다.** 이유가 바뀔 때만 찍어
 * 30초 주기 ping 이 logcat 을 덮지 않게 한다. 재생(replay)은 정상 동작이라 뺀다.
 */
const lastRejectReason = new Map<AuthorId, string>();

function rejectOnce(authorId: AuthorId, reason: string): false {
  if (lastRejectReason.get(authorId) !== reason) {
    lastRejectReason.set(authorId, reason);
    console.warn(`[K_author] 생존 증명 거절 · author=${authorId} · 이유=${reason}`);
  }
  return false;
}

/**
 * 생존 증명 1건 검증 + 기록. 받아들였으면 true.
 *
 * 검증 실패는 받아들이지 않는다(fail-closed) — 위조 시도이거나 잡음이다. 다만
 * 거절 이유는 위 `rejectOnce` 로 한 번 남긴다.
 */
export async function acceptAuthorAlive(
  authorId: AuthorId,
  attestBase64: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  let frame: Uint8Array;
  try {
    frame = fromBase64(attestBase64);
  } catch {
    return rejectOnce(authorId, 'base64 디코드 실패');
  }
  if (frame.length !== ATTEST_FRAME_LEN) {
    return rejectOnce(authorId, `프레임 길이 ${frame.length} ≠ ${ATTEST_FRAME_LEN}`);
  }

  const bootCounter = readU32LE(frame, 0);
  const uptimeMs = readU32LE(frame, 4);

  const prev = records.get(authorId);
  if (
    prev !== undefined &&
    !isStrictlyNewer(
      { bootCounter: prev.lastBootCounter, uptimeMs: prev.lastUptimeMs },
      { bootCounter, uptimeMs },
    )
  ) {
    // 재생 — 옛것이거나 같은 것. 서명 검증까지 갈 필요도 없다.
    return false;
  }

  // 여기가 가장 유력한 침묵 지점이다 — 이 사람의 모듈 공개키를 서버에서 못 얻으면
  // 서명 검증 자체가 불가능하고, 그 작성자는 영영 침묵으로 취급된다.
  const pub = await fetchModuleIdentityPub(authorId).catch(() => null);
  if (pub === null) return rejectOnce(authorId, '모듈 공개키 조회 실패(서버에 없음/네트워크)');

  const sig = frame.subarray(8);
  let ok = false;
  try {
    ok = ed25519Verify(pub, signedMessage(frame), sig);
  } catch {
    ok = false;
  }
  if (!ok) return rejectOnce(authorId, 'Ed25519 서명 불일치');

  // 그 작성자의 **첫** 증명만 찍는다. 30초마다 찍으면 이 로그가 logcat 을 덮어
  // 정작 필요한 사건을 밀어낸다 (오늘 liveness ping 로그가 그랬다). 첫 줄이면
  // "배선이 살아 있다" 를 확인하기 충분하고, 그 뒤 관심사는 침묵(만료)뿐인데
  // 그건 만료 시점에 따로 찍힌다.
  lastRejectReason.delete(authorId); // 다시 받아들여졌다 — 다음 거절은 새로 찍는다
  if (records.get(authorId) === undefined) {
    console.warn(`[K_author] 생존 증명 수신 시작 · author=${authorId} · boot=${bootCounter}`);
  }
  records.set(authorId, {
    lastSeenAtMs: nowMs,
    lastBootCounter: bootCounter,
    lastUptimeMs: uptimeMs,
  });
  return true;
}

/**
 * 침묵이 길어진 작성자의 K_author 를 폐기한다. 1초 tick 에서 호출.
 *
 * **한 번도 증명을 못 본 작성자는 건드리지 않는다.** 상대 모듈이 아직 이 기능이
 * 없는 펌웨어일 수 있고, 그때 잠가 버리면 멀쩡한 대화가 죽는다. 증명을 한 번이라도
 * 본 뒤에야 "끊김" 이라는 판정이 성립한다.
 *
 * @returns 이번에 폐기한 작성자 목록 (호출부가 화면 갱신에 쓴다).
 */
export function expireSilentAuthors(nowMs: number = Date.now()): AuthorId[] {
  const expired: AuthorId[] = [];
  for (const [authorId, rec] of records) {
    if (nowMs - rec.lastSeenAtMs < ATTEST_SILENCE_TIMEOUT_MS) continue;
    records.delete(authorId);
    useKAuthorSessionStore.getState().flushAuthor(authorId);
    // 그룹 축도 같이 버린다. **이게 빠져 있었다** — 생존 증명이 끊긴 작성자의
    // 비밀 1:1 메시지는 잠기는데 비밀 그룹 메시지는 계속 읽혔다 (2026-08-07).
    //
    // 이 만료는 "신호가 못 오는 경우" 를 덮는 마지막 층이다. 상대가 비행기
    // 모드로 회수 신호를 피하거나 배터리를 뽑아 BLE 끊김조차 안 오면, 여기 말고
    // 잠글 계기가 없다. 한 축만 처리하면 그 축만 방어된다.
    useGroupKAuthorSessionStore.getState().flushAuthor(authorId);
    expired.push(authorId);
  }
  return expired;
}

/** 로그아웃 · 테스트 격리. */
export function clearAuthorAliveRecords(): void {
  records.clear();
}

/** 진단용 · 현재 추적 중인 작성자 수. */
export function trackedAuthorCount(): number {
  return records.size;
}
