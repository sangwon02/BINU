/**
 * 상대별 **마지막으로 열어 본 1:1 프레임의 보낸 시각** — 옛 세션의 잔재가 멀쩡한 세션을
 * 부수지 않게 (2026-10-21 · 에뮬 오프라인 수신 실측).
 *
 * ## 무엇을 고치는가
 *
 * 1:1 세션이 한 번 리셋되면 그 전에 봉인된 프레임은 **어느 세션으로도 영영 못 연다.** 그런
 * 프레임이 서버 큐에 NO-ACK 로 남아 있으면 다시 접속할 때마다 맨 먼저 재전송되고, 받는 쪽은
 * 못 연다는 이유로 "세션이 깨졌다" 고 보고 **양쪽 세션을 다시 버리게 했다**
 * (`onPeerSessionLost` → `dropPeerSessionsLocally` + `requestSessionReset`).
 *
 * 실제로 이렇게 메시지가 사라졌다: 아이폰17 → 안드로이드 쪽에 10/20 의 SKDM 두 개가 남아
 * 있었다. 안드로이드가 오프라인에서 돌아올 때마다 그 둘이 먼저 와서 세션을 부쉈고, 바로 뒤에
 * 온 아이폰17 의 1:1 메시지는 세션이 없어 `one_to_one.ek_pub required` 로 **영구 복호 불가**가
 * 됐다. 그 메시지가 다시 다음 접속의 "옛 프레임" 이 되어 같은 일이 연쇄로 반복됐다.
 *
 * ## 판정
 *
 * 못 연 프레임의 보낸 시각이 **그 상대에게서 이미 열어 본 프레임의 보낸 시각보다 이르면**
 * 그 프레임은 옛 세션의 잔재다 — 세션은 그 뒤의 프레임으로 이미 제대로 돌고 있다. 그런
 * 프레임 때문에는 리셋하지 않는다. 두 시각 모두 **보낸 사람 기기의 시계**라 기기 사이의
 * 시계 차이가 끼어들지 않는다.
 *
 * 새 세션의 첫 프레임은 `ekPub` 을 실어 X3DH respond 로 열리므로 이 판정을 타지 않는다.
 * 지금보다 나중에 봉인된 프레임이 못 열리면(진짜로 어긋남) 예전처럼 리셋한다.
 *
 * ## 축과 저장
 *
 * 정상 세션과 비밀(vault) 세션은 저장소가 달라 따로 센다. 앱을 다시 켜도 옛 프레임이 맨
 * 먼저 오므로 보안 저장소에 남긴다 — 시각 숫자 하나뿐이라 키 재료는 없다. 매 메시지마다
 * 쓰지 않도록 30초 이상 앞설 때만 쓴다(옛 프레임은 그보다 훨씬 오래됐다).
 */
import * as SecureStore from 'expo-secure-store';

/** 세션 저장소 축 — 정상 1:1·그룹 제어 프레임은 `normal`, 비밀 1:1 은 `secret`. */
export type PeerSessionAxis = 'normal' | 'secret';

/** 이만큼 앞설 때만 저장소에 쓴다. */
const PERSIST_MIN_STEP_MS = 30_000;

const lastOpenedAt = new Map<string, number>();
const persistedAt = new Map<string, number>();
const hydrated = new Set<string>();

function keyOf(self: string, axis: PeerSessionAxis, peerId: string): string {
  // SecureStore 키는 [A-Za-z0-9._-] 만 — username 은 영숫자라 그대로 쓴다. 계정을 바꿔
  // 로그인한 기기에서 남의 기록을 쓰지 않도록 내 이름도 넣는다.
  return `peer_last_open.${self}.${axis}.${peerId}`;
}

async function hydrate(key: string): Promise<void> {
  if (hydrated.has(key)) return;
  hydrated.add(key);
  try {
    const raw = await SecureStore.getItemAsync(key);
    const stored = raw === null ? Number.NaN : Number(raw);
    if (!Number.isFinite(stored)) return;
    lastOpenedAt.set(key, Math.max(lastOpenedAt.get(key) ?? 0, stored));
    persistedAt.set(key, Math.max(persistedAt.get(key) ?? 0, stored));
  } catch {
    // 못 읽으면 기록이 없는 것으로 본다 — 예전 동작(리셋)으로 떨어진다.
  }
}

/** 이 상대의 프레임 하나를 세션으로 열었다. `sentAt` = 봉투의 보낸 시각(보낸 사람 시계). */
export function noteFrameOpened(
  self: string,
  axis: PeerSessionAxis,
  peerId: string,
  sentAt: number,
): void {
  if (self === '' || peerId === '' || !Number.isFinite(sentAt) || sentAt <= 0) return;
  const key = keyOf(self, axis, peerId);
  if (sentAt <= (lastOpenedAt.get(key) ?? 0)) return;
  lastOpenedAt.set(key, sentAt);
  const saved = persistedAt.get(key) ?? 0;
  if (sentAt - saved < PERSIST_MIN_STEP_MS) return;
  persistedAt.set(key, sentAt);
  void SecureStore.setItemAsync(key, String(sentAt)).catch(() => {
    persistedAt.set(key, saved); // 다음 프레임 때 다시 쓴다.
  });
}

/**
 * 못 연 프레임이 **이미 열어 본 프레임보다 먼저 봉인된** 옛 세션의 잔재인가.
 * 기록이 없으면 false — 예전처럼 리셋 판단으로 넘어간다.
 */
export async function isOlderThanOpened(
  self: string,
  axis: PeerSessionAxis,
  peerId: string,
  sentAt: number,
): Promise<boolean> {
  if (self === '' || peerId === '' || !Number.isFinite(sentAt) || sentAt <= 0) return false;
  const key = keyOf(self, axis, peerId);
  await hydrate(key);
  const last = lastOpenedAt.get(key);
  return last !== undefined && sentAt < last;
}

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetPeerFrameWatermark(): void {
  lastOpenedAt.clear();
  persistedAt.clear();
  hydrated.clear();
}
