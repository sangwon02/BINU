/**
 * 그룹별로 **내 sender key(SKDM)를 이미 보낸 상대** 집합 (이 앱 실행 동안).
 *
 * ## 왜 필요한가
 *
 * 예전에는 `state.ownChain.messageNumber === 0` 일 때만, 즉 **내 첫 메시지 직전에
 * 한 번만** SKDM 을 뿌렸다. 그래서 내가 한 번이라도 말한 뒤에 들어온 사람에게는
 * 영영 sender key 가 가지 않는다 — 나갔다 다시 초대된 사람이 **자기 말은 보내지는데
 * 남의 말은 하나도 안 보이는** 증상이 정확히 이것이다.
 *
 * 복구 경로(UnknownSender → `sender_key_dist/request`)가 있지만, 그때는 이미 체인이
 * 앞서 있어 **기다리는 동안 도착한 메시지는 영구 복호 불가**가 된다
 * (`Replay: header.messageNumber=0 < chain.messageNumber=N`). 받는 쪽이 요청하기
 * 전에 **보내는 쪽이 먼저** 주는 편이 맞다.
 *
 * ## 이미 가진 사람에게는 다시 보내지 않는다
 *
 * 뒤처진 멤버에게 현재 체인을 다시 심으면 그 사람이 아직 처리하지 못한 이전
 * 메시지가 replay 로 거부된다. 그래서 "아직 못 받은 사람" 에게만 보낸다.
 *
 * ## 나가면 기록을 지운다
 *
 * ⚠️ 이게 없으면 **나갔다 재입장한 사람에게 재배포가 안 된다** (2026-09-27 에뮬
 * 3대 실측). 나간 사람은 로컬 상태를 지우므로 돌아오면 sender key 를 **다시
 * 받아야 하는데**, 집합에 그대로 남아 있으면 "이미 받은 사람" 으로 보여 건너뛴다.
 * 실제로 재입장자가 자기 말은 보내지는데 남의 말은 하나도 못 보는 상태가 됐다.
 *
 * 나감 신호는 모든 멤버 기기가 받으므로(`app-leave-notice-handler`) 거기서 지운다.
 *
 * ## 왜 별도 모듈인가
 *
 * `use-normal-group`(훅)과 `app-leave-notice-handler`(React 밖) 양쪽이 써야 하는데,
 * 서로 import 하면 순환이 된다. 상태만 들고 있는 이 파일을 둘이 함께 본다.
 *
 * ## 앱을 다시 켜도 남는다 (2026-10-21)
 *
 * 예전엔 메모리에만 있어 재시작하면 비었고, 그때는 **현재 멤버가 전부 이미 받았다고 보고**
 * 집합을 채웠다. 그런데 내 앱이 꺼져 있던(또는 재시작한) 사이에 **남이 초대한 사람**도 그
 * "현재 멤버" 에 섞여 있어서, 그 사람은 내 키를 영영 못 받았다 — 내 메시지가 키 없는 채로
 * 쌓였다가, 뒤늦게 요청해 받은 키는 이미 앞서 있어 그 메시지들은 **영구 복호 불가**였다
 * (실기기 S22: 초대 직후 보낸 m8 부터 하나도 안 보임 · 서버 큐에 NO-ACK 로 남음).
 *
 * 그래서 보안 저장소(`expo-secure-store` · 암호화)에 그룹별로 남긴다 — 멤버 id 목록뿐이라
 * 키 재료는 없다. 저장된 것이 없을 때(이 버전 이전 설치)만 예전처럼 한 번 "다 받았다" 로
 * 시작하고, 그 뒤로는 실제 기록을 쓴다.
 */
import * as SecureStore from 'expo-secure-store';

const deliveredByGroup = new Map<string, Set<string>>();
/** 저장소에서 이미 한 번 읽어 본 그룹 — 없던 것을 매번 다시 읽지 않는다. */
const hydratedGroups = new Set<string>();
/**
 * 지금 저장소에서 읽는 중인 그룹 — 같은 순간의 다른 호출도 **같은 결과를 기다린다**.
 *
 * ⚠️ 이게 없을 때 (2026-10-21 · 에뮬 실측): 오프라인에서 돌아오면 서버가 밀린 나감 신호를 한꺼번에
 * 재생한다. 같은 방의 두 번째 나감이 첫 번째의 읽기가 끝나기 전에 와서 "이미 읽어 봤다 → 기록 없음"
 * 으로 넘어갔고, 그 사람은 "내 키를 이미 받은 사람" 으로 남았다. 다시 초대된 그 사람은 내 다음
 * 메시지를 영영 못 열었다(키를 늦게 요청해 받으면 체인이 이미 앞서 replay 로 거부).
 */
const hydrating = new Map<string, Promise<Set<string> | undefined>>();
/**
 * 기록이 아직 없는 그룹에서 나간 사람 (그룹별). 기록이 처음 만들어질 때 "지금 멤버는 다 받았다"
 * 가정에서 빼야 한다 — 안 빼면 그사이 다시 초대된 그 사람이 받은 사람으로 시드된다.
 */
const leftBeforeRecord = new Map<string, Set<string>>();

function storageKey(groupId: string): string {
  // SecureStore 키는 [A-Za-z0-9._-] 만 — 그룹 id(g_/sg_ + hex)는 그대로 쓸 수 있다.
  return `skdm_delivered.${groupId}`;
}

function leftKey(groupId: string): string {
  return `skdm_left.${groupId}`;
}

async function loadLeftBeforeRecord(groupId: string): Promise<Set<string>> {
  const inMemory = leftBeforeRecord.get(groupId);
  if (inMemory !== undefined) return inMemory;
  const set = new Set<string>();
  try {
    const raw = await SecureStore.getItemAsync(leftKey(groupId));
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    if (Array.isArray(parsed)) for (const x of parsed) if (typeof x === 'string') set.add(x);
  } catch {
    // 못 읽으면 빈 것으로 — 예전 동작과 같다.
  }
  const raced = leftBeforeRecord.get(groupId);
  if (raced !== undefined) return raced;
  leftBeforeRecord.set(groupId, set);
  return set;
}

/**
 * 이 그룹의 기록을 메모리에 올린다 — 이미 있으면 그대로, 없으면 저장소에서 읽는다.
 * 저장소에도 없으면 `undefined` (= 이 버전 이전 설치 · 처음 보는 그룹).
 */
export async function loadSkdmDelivered(groupId: string): Promise<Set<string> | undefined> {
  const inMemory = deliveredByGroup.get(groupId);
  if (inMemory !== undefined) return inMemory;
  const pending = hydrating.get(groupId);
  if (pending !== undefined) return pending;
  if (hydratedGroups.has(groupId)) return undefined;
  hydratedGroups.add(groupId);
  const read = readSkdmDelivered(groupId);
  hydrating.set(groupId, read);
  try {
    return await read;
  } finally {
    hydrating.delete(groupId);
  }
}

async function readSkdmDelivered(groupId: string): Promise<Set<string> | undefined> {
  try {
    const raw = await SecureStore.getItemAsync(storageKey(groupId));
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    // 읽는 동안 다른 경로가 먼저 만들었으면 그것을 쓴다.
    const raced = deliveredByGroup.get(groupId);
    if (raced !== undefined) return raced;
    const set = new Set(parsed.filter((x): x is string => typeof x === 'string' && x !== ''));
    deliveredByGroup.set(groupId, set);
    return set;
  } catch {
    return undefined;
  }
}

/** 지금 메모리의 기록을 저장소에 쓴다. fire-and-forget — 실패해도 이번 실행 동안은 맞다. */
export function persistSkdmDelivered(groupId: string): void {
  const set = deliveredByGroup.get(groupId);
  if (set === undefined) return;
  void SecureStore.setItemAsync(storageKey(groupId), JSON.stringify([...set])).catch(() => {
    // 저장 실패 — 다음 변경 때 다시 쓴다.
  });
}

/** 이 그룹에서 내 SKDM 을 이미 받은 상대들. 없으면 `undefined`. */
export function getSkdmDelivered(groupId: string): Set<string> | undefined {
  return deliveredByGroup.get(groupId);
}

/** 빈 집합을 만들어 등록하고 돌려준다 (호출부가 바로 채워 넣는다). */
export function createSkdmDelivered(groupId: string): Set<string> {
  const fresh = new Set<string>();
  deliveredByGroup.set(groupId, fresh);
  return fresh;
}

/**
 * 기록이 없는 그룹의 기록을 **"이 사람들은 이미 받았다" 가정으로** 처음 만든다 (저장까지).
 * 기록이 없던 동안 나간 사람은 가정에서 뺀다 — 다시 초대됐으면 키를 새로 받아야 한다.
 */
export async function seedSkdmDelivered(
  groupId: string,
  assumedHolders: Iterable<string>,
): Promise<Set<string>> {
  const left = await loadLeftBeforeRecord(groupId);
  const known = deliveredByGroup.get(groupId) ?? createSkdmDelivered(groupId);
  for (const id of assumedHolders) if (!left.has(id)) known.add(id);
  persistSkdmDelivered(groupId);
  left.clear();
  void SecureStore.setItemAsync(leftKey(groupId), '[]').catch(() => undefined);
  return known;
}

/**
 * 그 사람이 이 그룹을 **나갔다** — 기록에서 지운다.
 *
 * 다시 초대되면 "아직 못 받은 사람" 이 되어 다음 발신 때 SKDM 을 새로 받는다.
 */
export function forgetSkdmDelivery(groupId: string, userId: string): void {
  if (groupId === '' || userId === '') return;
  const set = deliveredByGroup.get(groupId);
  if (set === undefined) {
    // 메모리에 아직 안 올라왔으면(재시작 뒤 이 방에서 아직 안 보냄) 저장소 기록에서 지운다 —
    // 안 지우면 다시 초대됐을 때 "이미 받은 사람" 으로 보여 재배포가 건너뛰어진다.
    void loadSkdmDelivered(groupId).then(async (loaded) => {
      if (loaded !== undefined) {
        if (loaded.delete(userId)) persistSkdmDelivered(groupId);
        return;
      }
      // 기록 자체가 없다 — 나중에 기록을 시드할 때 이 사람을 빼도록 남긴다.
      const left = await loadLeftBeforeRecord(groupId);
      left.add(userId);
      void SecureStore.setItemAsync(leftKey(groupId), JSON.stringify([...left])).catch(
        () => undefined,
      );
    });
    return;
  }
  set.delete(userId);
  persistSkdmDelivered(groupId);
  // ⚠️ 집합이 비어도 **그룹 항목 자체는 남긴다.** 지우면 다음 발신에서
  // `getSkdmDelivered` 가 undefined 를 돌려주고, 호출부는 그것을 "앱 재시작" 으로
  // 읽어 현재 멤버를 통째로 '이미 받음' 으로 다시 시드한다 — 방금 지운 것이
  // 그대로 되살아나 재배포가 또 건너뛰어진다.
  //
  // 빈 집합은 "이 그룹을 알고 있고, 아직 아무도 내 키를 안 받았다" 는 뜻이라
  // 정보가 다르다.
}

/**
 * 그 사람이 **Signal 상태를 통째로 잃었다**(재설치 · 다른 계정으로 갔다가 돌아옴 · 저장소 삭제) —
 * 모든 그룹 기록에서 지운다. 1:1 세션 재수립 요청(`session-reset-request-handler`)이 그 신호다.
 *
 * ⚠️ 이게 없을 때 (2026-10-21 · 에뮬 실측): 안드로이드2 가 다른 계정에 다녀와 키를 전부 잃었는데,
 * 아이폰18 은 "이미 내 키를 받은 사람" 으로 알고 다음 단톡 메시지를 키 없이 보냈다. 받는 쪽이 키를
 * 요청해 받았을 때는 체인이 이미 그 메시지 뒤라 replay 로 버려졌다 — 그 한 통이 영구 누락.
 * 지워 두면 다음 발신이 **메시지보다 먼저** 새 SKDM 을 보낸다.
 *
 * @param groupIds 기록이 아직 메모리에 안 올라온 그룹까지 — 호출부가 아는 그룹 목록.
 */
export function forgetSkdmDeliveryEverywhere(userId: string, groupIds: Iterable<string>): void {
  if (userId === '') return;
  const all = new Set<string>([...deliveredByGroup.keys(), ...groupIds]);
  for (const groupId of all) forgetSkdmDelivery(groupId, userId);
}

/**
 * 다른 계정 로그인 — 그룹별 "내 키를 받은 사람" 기록을 저장소에서도 지운다 (2026-10-21).
 * 남기면 새 계정 기기에 이전 계정의 단톡 id 와 멤버 이름이 남는다(기능은 새 체인이라 무관).
 */
export async function clearSkdmDeliveryRecords(groupIds: Iterable<string>): Promise<void> {
  const all = new Set<string>([
    ...deliveredByGroup.keys(),
    ...leftBeforeRecord.keys(),
    ...groupIds,
  ]);
  for (const groupId of all) {
    await SecureStore.deleteItemAsync(storageKey(groupId)).catch(() => undefined);
    await SecureStore.deleteItemAsync(leftKey(groupId)).catch(() => undefined);
  }
  __resetSkdmDeliveryTracking();
}

/** 테스트에서 앱 재시작을 흉내낼 때 쓴다. */
export function __resetSkdmDeliveryTracking(): void {
  deliveredByGroup.clear();
  hydratedGroups.clear();
  hydrating.clear();
  leftBeforeRecord.clear();
}
