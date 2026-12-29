/**
 * 암호 상태를 **한 번에 하나씩** 고치게 하는 줄 세우기 (2026-10-20).
 *
 * ## 왜
 *
 * 1:1 Ratchet 세션과 그룹 Sender Chain 은 "읽고 → 한 칸 전진 → 쓰기" 로 쓴다. 그 사이에
 * await 가 끼어 있어서 두 작업이 겹치면 **둘 다 같은 옛 상태를 읽는다**:
 *
 *   - 연달아 보낸 두 메시지가 같은 카운터로 암호화된다. 상대는 첫 번째를 열고 두 번째를
 *     "이미 쓴 번호" 로 거부한다 — 서버 큐에 남아 접속할 때마다 재전송되고 매번 실패한다
 *     (2026-10-20 실측 · 연속 3개 중 가운데 메시지만 영영 안 보임).
 *   - 받는 중에 보내면 한쪽 저장이 다른 쪽을 덮어 카운터가 뒤로 돌아간다.
 *   - 그룹은 건너뛴 키를 보관하지 않아서, 순서가 뒤집히면 앞 메시지를 영영 못 연다.
 *
 * ## 무엇을 줄 세우나
 *
 *   - `withPeerSession` · `withSenderChain` — 상태 하나(상대 1명의 세션 · 그룹 하나의 체인)를
 *     읽고 쓰는 구간. 보내기와 받기가 같은 열쇠를 쓴다.
 *   - `inInboundLane` — 받은 프레임을 **도착 순서대로** 처리하는 줄. 1:1 · 비밀 1:1(작성자별)
 *     · 그룹(방별)로 나눈다. 비밀 1:1 은 K_author 를 기다리느라 수십 초 걸릴 수 있어서,
 *     한 줄로 묶으면 그동안 다른 방 메시지까지 멈춘다.
 *   - `inSendLane` — 같은 방으로 보내는 메시지를 순서대로 내보내는 줄 (그룹은 순서가
 *     뒤집히면 받는 쪽이 앞 메시지를 못 연다).
 *
 * ## 교착을 피하는 규칙
 *
 *   - 상태 구간(`withPeerSession` · `withSenderChain`) 안에서 **다른 상태 구간을 잡지 않는다.**
 *   - 줄(`inInboundLane` · `inSendLane`) 안에서 **같은 줄을 기다리지 않는다.** 줄 안에서
 *     생긴 재처리는 기다리지 말고 줄 뒤에 넣는다 (`void inInboundLane(...)`).
 */

const tails = new Map<string, Promise<void>>();

function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

// 같은 사람이라도 정상 저장소와 비밀(vault) 저장소의 세션은 서로 다른 상태다 — 저장소
// 객체마다 번호를 매겨 열쇠에 넣는다.
const storeIds = new WeakMap<object, number>();
let nextStoreId = 1;

function storeKey(store: object): number {
  let id = storeIds.get(store);
  if (id === undefined) {
    id = nextStoreId;
    nextStoreId += 1;
    storeIds.set(store, id);
  }
  return id;
}

/** 상대 한 명과의 1:1 세션을 읽고 쓰는 구간. */
export function withPeerSession<T>(
  store: object,
  peerId: string,
  task: () => Promise<T>,
): Promise<T> {
  return runExclusive(`session:${storeKey(store)}:${peerId}`, task);
}

/** 그룹 하나의 Sender Chain(내 체인 + 멤버 체인 전부)을 읽고 쓰는 구간. */
export function withSenderChain<T>(
  store: object,
  groupId: string,
  task: () => Promise<T>,
): Promise<T> {
  return runExclusive(`chain:${storeKey(store)}:${groupId}`, task);
}

/** 받은 프레임을 도착 순서대로 처리하는 줄. */
export function inInboundLane<T>(lane: string, task: () => Promise<T>): Promise<T> {
  return runExclusive(`inbound:${lane}`, task);
}

/** 같은 대상으로 보내는 메시지를 순서대로 내보내는 줄. */
export function inSendLane<T>(lane: string, task: () => Promise<T>): Promise<T> {
  return runExclusive(`send:${lane}`, task);
}

/** 테스트 격리 — 남은 줄을 버린다 (진행 중인 작업은 그대로 끝난다). */
export function __resetCryptoStateLocksForTest(): void {
  tails.clear();
}
