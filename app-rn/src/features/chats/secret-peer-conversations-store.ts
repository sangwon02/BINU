import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

import { useBlastedRoomsStore } from './blasted-rooms-store';
import { isSecretDirectRoomId } from './secret-direct-room-id';

/**
 * 비밀 1:1 · "방장 각자 생성" 방 기록 — 로컬 전용 zustand 스토어 (task #14).
 *
 * P2-CD Step 5 이후 비밀 1:1 은 서버 방이 없다. 그래서 목록은 로컬 SQLCipher
 * 이력에서만 파생됐고, **메시지가 오가기 전에는 방이 목록에 아예 없었다** — A 가
 * 방을 만들어도 B 목록엔 아무것도 안 뜨고, A 자신도 첫 메시지를 보내기 전엔 방을
 * 다시 찾을 수 없었다. 이 스토어가 "이 방을 시작했다" 는 사실 자체를 기록해 이력
 * 없는 방도 목록에 세운다 (`use-local-secret-conversations` 의 union).
 *
 * `pinned-conversations-store` 와 같은 SecureStore JSON 단건 persist 패턴 —
 * 값이 작고 쓰기 빈도가 낮아 lazy hydrate + best-effort persist 로 충분하다.
 * 서버에 두지 않는 이유도 같다: 비밀방의 존재 자체를 서버에 남기면 무저장 규율과
 * 어긋난다.
 *
 * ## 키 축 — peer 축 → **방(roomId) 축** (방장별 방 분리 · 3단계)
 *
 * 예전 키는 peerUserId(=상대 username) 였다. 상대당 방이 딱 하나뿐이라 "내가
 * 시작한 방" 과 "상대가 시작한 방" 을 나눌 수 없었다. 이제 키는 **방 id** 다
 * ({@link secretDirectRoomId} 의 `sd_` + sha256(owner|peer)).
 *
 * 그래서 레코드에 **`peer` 필드가 반드시 필요**하다 — 예전엔 키가 곧 상대라 따로
 * 들 이유가 없었지만, 방 id 는 해시라 **거기서 상대를 되꺼낼 수 없다.** 목록의
 * 제목·라우팅·K_author 축이 전부 상대 이름을 요구하므로 기록 시점에 같이 남긴다.
 *
 * 값도 이제 실제 방 id 다 (6단계). 같은 상대와 방이 둘 있을 수 있고, 둘 다 이
 * 맵에 각각 한 줄로 앉는다.
 *
 * `createdBy` 는 **방장의 보조 기록**이다. 정본은 방 id 도출
 * ({@link resolveSecretDirectOwner}) 이고, 목록의 👑 배지도 도출을 먼저 본다
 * (`use-local-secret-conversations` 의 owner 채움). 이 필드는 도출이 불가능한
 * 경우(옛 peer 축 id · self/peer 미상)의 폴백으로만 남는다.
 *
 * ## 기록 시점 (다섯 경로가 같은 noteStarted 로 수렴)
 *
 *   - 개설(D1): `use-start-secret-conversation` — mint 성공 직후 (createdBy=self).
 *   - 시작 신호 수신(D2): `secret-conversation-started-handler` (createdBy=sender,
 *     소유자 명시 신호면 createdBy=self).
 *   - 첫 비밀 메시지 수신 폴백(A1): `normal-message-subscription` (createdBy=sender).
 *   - 바로가기 카드 탭(D3): `use-secret-shortcut` (createdBy=카드 발신자). 카드는
 *     "내 비밀방으로 와" 라는 초대라, 탭해서 들어간 쪽은 손님이지 방장이 아니다.
 *   - 바로가기 카드 **발신**(D3s): `use-secret-shortcut` (createdBy=self). 카드를
 *     보낸 쪽이 그 초대의 방장이므로 D1 과 같은 대칭을 발신 기기에도 세운다.
 *
 * 다섯 경로 모두 **멱등** — 첫 기록이 곧 그 방의 생성자다.
 *
 * 시작 신호(D2)만 `noteStarted` 그대로고, 나머지 넷(D1 · A1 · D3 · D3s)은 `revive` 를
 * 탄다 (2026-10-20). 살아 있는 방에서는 둘이 똑같이 멱등이고, 다른 점은 **지운 방**
 * 하나다 — 내가 다시 열었거나 상대가 새 메시지를 보낸 경우만 지운 방을 되살린다.
 *
 * ## 걷어낸 것 — 근거의 강도(`source`)와 교정 기계
 *
 * 예전에는 레코드에 `source`(LOCAL/REMOTE/INFERRED)를 달고, "상대가 값으로 알려
 * 준 소유자(REMOTE)만 추정 레코드(INFERRED)를 교정한다" 는 규칙과, 폭파 직후 창
 * 안의 원격 재기록을 억제하는 tombstone 판정을 함께 돌렸다. 그 기계 전체가 푸는
 * 문제는 하나였다 — **"이 방의 방장이 누구인지 두 기기가 서로 알려야 한다."**
 *
 * 방 id 가 결정적이 되면서 그 문제가 사라진다. 수신 측에서 가능한 후보는
 * `H(self, peer)` 와 `H(peer, self)` 둘뿐이라 **방장을 방 id 만 보고 도출**할 수
 * 있다 ({@link resolveSecretDirectOwner}). 알려 줄 필요가 없으면 교정할 것도 없고,
 * 교정이 없으면 근거의 강도를 저장할 이유도 없다.
 *
 * ⚠️ 함께 사라진 등식: 옛 `ownerSourceOf` 는 `createdBy === peerId`(키)를 "추정"
 * 의 근거로 삼았다. 방 축에서는 키가 상대가 아니라 방 id 라 이 등식이 깨진다.
 * 그 등식에 기대던 유일한 곳이 {@link peerOwnedRooms} 였고, 지금은 키 대신
 * **레코드의 `peer` 필드**와 비교한다 (값 무변화 · 축만 정정).
 *
 * 폭파/나가기는 `secret-room-purge` 가 `markDeleted` 로, 로그아웃은
 * `purgeSecretSignalPersistence` 가 `clearAll` 로 대칭 정리한다 — 안 지우면
 * 폭파한 방이 이 기록 때문에 빈 행으로 목록에 부활한다.
 *
 * ## 지운 방 표식(tombstone) — 상대가 새 메시지를 보낼 때만 다시 생긴다 (2026-10-20)
 *
 * 예전엔 지운 방의 기록을 통째로 지웠다(`remove`). 그러면 "이 방을 지웠다" 는 사실도
 * 함께 사라져서, 지운 방이 **새 메시지 없이** 빈 행(👑 · "(ME)")으로 되살아났다 —
 * 폭파를 못 받았거나 나가기만 본 상대가 소켓을 열 때마다 소유권을 재발신하고
 * (`reannounceSecretConversationOwnership`), 그 신호가 `noteStarted` 로 기록을 새로
 * 세우고, 키 확보(`acquireMyKAuthor`)가 없는 키를 새로 MINT 했다.
 *
 * 그래서 이제 지우면 기록을 **표식으로 바꿔 남긴다** (`deletedAt`). 표식은 목록에 안
 * 서고, 신호·재발신으로는 되살아나지 않는다 (`noteStarted` 멱등이 그대로 막는다).
 * 되살리는 길은 둘뿐이다 — `revive`:
 *   - 내가 다시 연다: 친구 프로필 개설(`use-start-secret-conversation`), 바로가기 카드
 *     발신·탭(`use-secret-shortcut`).
 *   - 상대가 **지운 뒤에** 새 메시지를 보낸다: 수신 폴백(`normal-message-subscription`).
 *     지우기 전에 보낸 메시지가 늦게 오면 저장하지 않고 ACK 만 한다
 *     ({@link predatesSecretRoomDeletion}) — 옛 대화로 방이 되살아나면 안 된다.
 */

/**
 * persist 키. **v2 = 방 축** (키가 roomId · 레코드에 peer 필드).
 *
 * 옛 키(v1)는 키가 username 이라 roomId 로 해석하면 상대를 알 수 없는 레코드가
 * 된다 — 목록에는 제목도 라우팅 대상도 없는, 열리지 않는 빈 행으로 남는다.
 * 그래서 마이그레이션하지 않고 hydrate 때 **명시적으로 지운다**. 잃는 것은
 * "이력 없는 방의 목록 노출" 뿐이고, 이력이 있는 방은 로컬 DB 에서 그대로
 * 파생된다.
 */
const STORAGE_KEY = 'binu.chats.secret-peer-conversations.v2';

/** 축 전환 전(peer 축) 키. hydrate 때 지운다 — 위 STORAGE_KEY 주석 참조. */
const LEGACY_PEER_AXIS_STORAGE_KEY = 'binu.chats.secret-peer-conversations';

/** 방 하나의 시작 기록. 키(roomId)와 짝을 이룬다. */
export interface SecretPeerConversationRecord {
  /**
   * 방을 만든 쪽의 username (self 또는 상대) = 이 방의 방장.
   *
   * 👑 배지 판정의 **보조** 소스 — 정본은 방 id 도출이다
   * ({@link resolveSecretDirectOwner}). `noteStarted` 가 멱등이라 나중 경로가
   * 덮어쓰지 못한다 — 첫 기록이 곧 생성자다.
   */
  createdBy: string;
  /** 기록 시각(ms). 이력이 아직 없는 방의 정렬 폴백. */
  createdAt: number;
  /**
   * 이 방의 상대 username.
   *
   * 방 축에서는 키(roomId)가 해시라 **상대를 되꺼낼 수 없다.** 목록 제목 · 라우팅
   * 대상 · K_author 축이 전부 상대 이름을 요구하므로 기록 시점에 함께 남긴다.
   */
  peer: string;
  /**
   * 이 방에 처음으로 메시지 이력이 생긴 것을 본 시각(ms). 없으면 아직 한 번도 없었다.
   *
   * **상대가 만든 방**은 이 값이 생기기 전까지 내 대화 목록에 띄우지 않는다
   * (`mergeSecretConversations`) — 상대가 비밀채팅을 열기만 하고 첫 메시지를 보내기
   * 전에는 내 목록에 빈 방이 생기지 않게 (2026-10-14). 한 번 기록되면 지우지 않는다:
   * 나중에 메시지가 자동 삭제로 다 사라져도 이미 보이던 방이 목록에서 사라지면 안 된다.
   *
   * 지우면(`markDeleted`) 함께 지운다 — 되살아난 방은 새 방이라 "첫 메시지 전에는 안
   * 띄운다" 를 처음부터 다시 따른다.
   */
  revealedAt?: number;
  /**
   * 내가 이 방을 지운(폭파 · 나가기 · 원격 폭파) 시각(ms). 있으면 이 레코드는 **지운 방
   * 표식**(tombstone)이다 (2026-10-20) — 목록에 안 서고, 신호·재발신으로 되살아나지
   * 않고, 이 시각 전에 보낸 메시지가 늦게 와도 저장하지 않는다. 파일 상단 참조.
   *
   * 표식에서는 `peer` · `createdBy` 가 빈 문자열일 수 있다 — 기록 없이 이력만 있던 방
   * (v2 축 전환 전에 만든 방 등)을 지우면 상대를 모른 채 표식만 남긴다.
   */
  deletedAt?: number;
  /**
   * 표식이 마지막으로 되살리기 신호를 막은 시각(ms). 보관 기한은 이 값(없으면
   * `deletedAt`)부터 센다 — 상대가 소켓을 열 때마다 재발신하는 동안은 표식이 남아야
   * 기한이 지난 뒤에도 빈 행이 다시 안 생긴다.
   */
  deletedSeenAt?: number;
}

/**
 * 지운 방 표식 보관 기한 — 지운 지(또는 마지막으로 재발신을 막은 지) 이만큼 지나면
 * hydrate 때 버린다. 서버 메시지 큐 보관(7일)보다 짧으면 늦게 온 옛 메시지가 방을
 * 되살릴 수 있어 넉넉히 잡고, 아직 못 보낸 폭파 지시의 보관 기한
 * (`PENDING_SECRET_BLAST_TTL_MS` · 30일 — 그동안 상대는 폭파를 모른 채 재발신한다)과 맞춘다.
 */
export const SECRET_ROOM_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 표식 기한 연장(`deletedSeenAt`) 간격 — 재발신이 올 때마다 파일을 쓰지 않게. */
const TOMBSTONE_TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * 지운 시각 근처에 찍힌 메시지를 "지우기 전에 보낸 것" 으로 보는 여유(ms).
 *
 * 메시지 시각은 **보낸 기기 시계**이고 지운 시각은 내 시계라, 두 기기 시계가 어긋난
 * 만큼 경계가 흐려진다 (실기기에서 ~5초 차이를 봤다). 지우기 직전에 보낸 메시지가
 * 시계 차이로 "지운 뒤" 로 보이면 방이 옛 대화로 되살아나므로 그만큼 넉넉히 잡는다.
 * 대가로 지운 직후 이 시간 안에 온 새 메시지는 버려진다 (그 다음 메시지부터 방이 선다).
 */
export const SECRET_ROOM_DELETION_SKEW_MS = 5_000;

/** 이 레코드가 지운 방 표식인가. 기록이 없으면 false. */
export function isSecretRoomDeleted(record: SecretPeerConversationRecord | undefined): boolean {
  return record?.deletedAt !== undefined;
}

/**
 * 이 시각에 보낸 메시지가 **방을 지우기 전에** 보낸 것인가 (2026-10-20).
 *
 * 지운 방에 늦게 온 옛 메시지(서버 큐 · 재전송)는 저장하지 않고 ACK 만 해야 한다 — 저장하면
 * 지운 방이 옛 대화로 되살아난다. 지운 방이 아니면 언제나 false 다. 시각을 모르면(NaN)
 * 버리지 않는다 — 날짜를 못 매기는 메시지를 지우기 전 것으로 단정할 근거가 없다.
 */
export function predatesSecretRoomDeletion(
  record: SecretPeerConversationRecord | undefined,
  timestamp: number,
): boolean {
  if (record?.deletedAt === undefined || !Number.isFinite(timestamp)) return false;
  return timestamp <= record.deletedAt + SECRET_ROOM_DELETION_SKEW_MS;
}

/** 레코드 → 지운 방 표식. 상대·방장은 남기고 드러남(`revealedAt`)은 지운다. */
function tombstoneOf(
  record: SecretPeerConversationRecord | undefined,
  deletedAt: number,
): SecretPeerConversationRecord {
  return {
    createdBy: record?.createdBy ?? '',
    createdAt: record?.createdAt ?? deletedAt,
    peer: record?.peer ?? '',
    deletedAt,
  };
}

/** 보관 기한이 지난 표식인가. */
function isExpiredTombstone(record: SecretPeerConversationRecord, now: number): boolean {
  if (record.deletedAt === undefined) return false;
  return now - (record.deletedSeenAt ?? record.deletedAt) > SECRET_ROOM_TOMBSTONE_TTL_MS;
}

/** `noteStarted` 인자 — 방 축과 상대 축이 갈렸으므로 이름으로 받는다. */
export interface NoteSecretRoomStartedParams {
  /** 이 방의 id (= 이 스토어의 키) — `secretDirectRoomId(방장, 상대)`. */
  roomId: string;
  /** 이 방의 상대 username. */
  peer: string;
  /** 이 방을 만든 쪽 = 방장. */
  createdBy: string;
}

/**
 * 상대가 방장인 방들 — 소유권 통지 재발신 대상
 * (`secret-conversation-started-handler`).
 *
 * 판별은 `createdBy === record.peer`. 예전에는 근거가 확정(LOCAL)인 것만 골랐지만,
 * 그 필터는 소유자 교정 기계의 일부라 함께 걷어냈다(파일 상단 참조). 넓어진 만큼
 * 재발신은 "상대가 이미 알고 있는 사실" 을 한 번 더 알리는 멱등 통지가 되고,
 * 대상 수는 `OWNER_REANNOUNCE_LIMIT` 이 묶는다.
 *
 * ⚠️ 판별 축이 키 → `peer` 필드로 바뀐 것이 이 함수의 실제 변경점이다. 방 축에서
 * 키는 더 이상 상대 이름이 아니므로 옛 `createdBy === key` 는 영영 false 가 된다.
 *
 * 지운 방(표식)은 빼다 (2026-10-20) — 지운 손님 방을 계속 알리면 상대 기기에 "내가
 * 방장" 인 빈 행이 되살아난다. 상대도 지웠다면 그쪽 표식이 막지만, 애초에 보낼 이유가 없다.
 */
export function peerOwnedRooms(
  records: Record<string, SecretPeerConversationRecord>,
): { roomId: string; peer: string }[] {
  const out: { roomId: string; peer: string }[] = [];
  for (const [roomId, record] of Object.entries(records)) {
    if (isSecretRoomDeleted(record)) continue;
    if (record.peer === '' || record.createdBy !== record.peer) continue;
    out.push({ roomId, peer: record.peer });
  }
  return out;
}

interface SecretPeerConversationsState {
  /** roomId → 방 시작 기록 (지운 방 표식 포함 — `isSecretRoomDeleted`). */
  records: Record<string, SecretPeerConversationRecord>;
  hydrated: boolean;
  hydrate(): Promise<void>;
  /**
   * 방 시작 기록 — 멱등(첫 기록이 이긴다). 지운 방(표식)도 그대로 둔다 — 신호·재발신이
   * 지운 방을 되살리면 안 된다 (2026-10-20).
   */
  noteStarted(params: NoteSecretRoomStartedParams): void;
  /**
   * 지운 방까지 되살리는 기록 (2026-10-20) — 내가 다시 열었거나(개설 · 카드), 상대가 지운
   * 뒤에 새 메시지를 보냈을 때만 부른다. 살아 있는 방이면 `noteStarted` 와 같이 no-op,
   * 기록이 없으면 `noteStarted` 와 같이 새로 세운다.
   */
  revive(params: NoteSecretRoomStartedParams): void;
  /** 이 방에 메시지 이력이 생긴 것을 처음 봤다 — 이미 기록됐거나 없는(지운) 방이면 no-op. */
  markRevealed(roomId: string): void;
  /**
   * 폭파/나가기 대칭 정리 — 기록을 지운 방 표식으로 바꾼다 (2026-10-20 · 예전 `remove`).
   * 기록이 없으면 비밀 1:1 방 id(`sd_…`)일 때만 상대를 모르는 표식을 남긴다.
   */
  markDeleted(roomId: string): void;
  /** 기록을 통째로 지우고 저장이 끝날 때까지 기다린다 — `se_` 방 전용. 저장 실패는 던진다. */
  removeDurably(roomId: string): Promise<void>;
  /** 로그아웃 wipe — 메모리 + SecureStore 파일 모두 (지운 방 표식까지). */
  clearAll(): void;
}

/**
 * hydrate 동시 호출 합류 — SecureStore 읽기를 한 번만 태운다. 스토어 state 에
 * 두면 불필요한 rerender 를 만들므로 module-local.
 */
let hydratePromise: Promise<void> | null = null;

/**
 * hydrate 가 끝나기 전에 지운 방들 → 지운 시각. hydrate 결과가 늦게 도착해 이미 지운
 * 방을 되살리지 않도록 저장본 위에 표식을 다시 덮는다 (부트 직후 원격 blast 수신 같은
 * 엣지 — 드물지만 "잘못 되살아난 방" 은 되돌릴 수 없다).
 *
 * 이건 **읽기 순서** 방어라 소유자 근거(source)와 무관하다 — 그래서 교정 기계를
 * 걷어낼 때 함께 걷어내지 않았다.
 */
const deletedBeforeHydrate = new Map<string, number>();

/**
 * hydrate 가 끝나기 전에 되살린(`revive`) 방들. 저장본이 지운 방 표식이면 이번 세션의
 * 새 기록이 이긴다 — 안 그러면 부트 직후 다시 연 방이 저장본의 표식에 덮여 사라진다.
 * 저장본이 살아 있는 기록이면 평소처럼 저장본(먼저 만들어진 기록)이 이긴다.
 */
const revivedBeforeHydrate = new Set<string>();

/**
 * persist 는 반드시 hydrate 이후에 — 전체 맵을 통째로 쓰는 방식이라, hydrate 전
 * 상태(이번 세션 기록만)로 쓰면 **이전 세션의 방 기록이 통째로 날아간다.**
 */
async function persistAfterHydrate(): Promise<void> {
  try {
    await useSecretPeerConversationsStore.getState().hydrate();
    await SecureStore.setItemAsync(
      STORAGE_KEY,
      JSON.stringify(useSecretPeerConversationsStore.getState().records),
    );
  } catch {
    // Best-effort — 실패해도 이번 세션의 목록 노출 자체는 동작한다.
  }
}

/** 양의 유한수만 시각으로 받는다. */
function positiveTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** persist JSON → 레코드 맵. 손상된 항목은 그 항목만 버린다(전체 유실 방지). */
function parsePersisted(raw: string | null): Record<string, SecretPeerConversationRecord> {
  const out: Record<string, SecretPeerConversationRecord> = {};
  if (raw === null || raw === '') return out;
  const parsed = JSON.parse(raw) as unknown;
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  for (const [roomId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (roomId.length === 0 || value === null || typeof value !== 'object') continue;
    const createdBy = (value as { createdBy?: unknown }).createdBy;
    const createdAt = (value as { createdAt?: unknown }).createdAt;
    const peer = (value as { peer?: unknown }).peer;
    const revealedAt = positiveTime((value as { revealedAt?: unknown }).revealedAt);
    const deletedAt = positiveTime((value as { deletedAt?: unknown }).deletedAt);
    const deletedSeenAt = positiveTime((value as { deletedSeenAt?: unknown }).deletedSeenAt);
    const createdAtMs = typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0;
    if (deletedAt !== undefined) {
      // 지운 방 표식 — 상대·방장을 몰라도 남긴다. 목록에 안 서므로 빈 행이 될 일이 없고,
      // 버리면 지운 방이 신호로 되살아난다 (파일 상단 참조).
      out[roomId] = {
        createdBy: typeof createdBy === 'string' ? createdBy : '',
        createdAt: createdAtMs,
        peer: typeof peer === 'string' ? peer : '',
        deletedAt,
        ...(deletedSeenAt !== undefined && { deletedSeenAt }),
      };
      continue;
    }
    if (typeof createdBy !== 'string' || createdBy.length === 0) continue;
    // peer 없는 레코드는 버린다 — 상대를 모르면 제목도 라우팅도 못 만들어 목록에
    // 열리지 않는 빈 행이 된다. (v1 키는 통째로 지우므로 여기 오지 않는다.)
    if (typeof peer !== 'string' || peer.length === 0) continue;
    out[roomId] = {
      createdBy,
      createdAt: createdAtMs,
      peer,
      ...(revealedAt !== undefined && { revealedAt }),
    };
  }
  return out;
}

export const useSecretPeerConversationsStore = create<SecretPeerConversationsState>((set, get) => ({
  records: {},
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    if (hydratePromise !== null) return hydratePromise;
    hydratePromise = (async () => {
      let persisted: Record<string, SecretPeerConversationRecord> = {};
      try {
        persisted = parsePersisted(await SecureStore.getItemAsync(STORAGE_KEY));
      } catch {
        // 손상/읽기 실패 — 빈 상태로 출발 (기록은 폴백 경로들이 다시 채운다).
      }
      // 옛 peer 축 파일은 **명시적으로 지운다.** 남겨 두면 다음 축 전환에서 다시
      // 읽힐 위험이 있고, 지금 읽어도 상대를 알 수 없는 빈 행만 만든다.
      void SecureStore.deleteItemAsync(LEGACY_PEER_AXIS_STORAGE_KEY).catch(() => {
        // Best-effort — 못 지워도 이 키는 어디서도 읽지 않는다.
      });
      // clearAll(로그아웃)이 먼저 지나갔으면 이 늦은 결과는 버린다 — 이전
      // 계정의 방 기록을 다음 세션에 되살리면 안 된다.
      if (get().hydrated) return;
      // 이 세션에서 이미 기록된 방과 병합 — 같은 방이면 persisted(먼저 만들어진
      // 기록)가 이긴다. noteStarted 의 "첫 기록 유지" 멱등 규율과 같은 방향.
      // 단 `revealedAt` 은 어느 쪽이든 있으면 남긴다 — hydrate 전에 이번 세션에서
      // 처음 드러난 방이 저장본에 덮여 다시 숨으면 안 된다. (지운 방 표식에는 얹지 않는다.)
      const session = get().records;
      const merged: Record<string, SecretPeerConversationRecord> = { ...session, ...persisted };
      for (const [roomId, record] of Object.entries(persisted)) {
        if (isSecretRoomDeleted(record)) continue;
        const revealedAt = record.revealedAt ?? session[roomId]?.revealedAt;
        if (revealedAt !== undefined) merged[roomId] = { ...record, revealedAt };
      }
      // hydrate 전에 되살린 방 — 저장본이 지운 방 표식이면 이번 세션의 새 기록이 이긴다.
      for (const roomId of revivedBeforeHydrate) {
        const fresh = session[roomId];
        if (fresh === undefined || isSecretRoomDeleted(fresh)) continue;
        if (persisted[roomId] === undefined || isSecretRoomDeleted(persisted[roomId])) {
          merged[roomId] = fresh;
        }
      }
      // hydrate 전에 지운 방 — 저장본이 살아 있어도 표식으로 덮는다.
      for (const [roomId, deletedAt] of deletedBeforeHydrate) {
        const base = merged[roomId];
        if (base !== undefined || isSecretDirectRoomId(roomId)) {
          merged[roomId] = tombstoneOf(base, deletedAt);
        }
      }
      revivedBeforeHydrate.clear();
      deletedBeforeHydrate.clear();
      // 기한이 지난 표식은 버린다 — 파일에는 다음 persist 때 반영된다.
      const now = Date.now();
      for (const [roomId, record] of Object.entries(merged)) {
        if (isExpiredTombstone(record, now)) delete merged[roomId];
      }
      set({ records: merged, hydrated: true });
    })();
    return hydratePromise;
  },

  noteStarted: ({ roomId, peer, createdBy }) => {
    if (roomId === '' || peer === '' || createdBy === '') return;
    const current = get().records;
    const existing = current[roomId];
    if (existing !== undefined) {
      // 멱등 — 기존 레코드 유지. 개설(D1)·카드 발신/탭(D3)·수신 폴백(A1)이 같은
      // 방에 겹쳐 들어와도 createdAt/createdBy/peer 가 흔들리지 않는다. 방 id 가
      // 곧 (방장, 상대) 쌍이므로 같은 방에 대해 다른 방장이 들어올 여지 자체가
      // 없다 — 예전의 교정 기계가 필요 없어진 이유다 (파일 상단 참조).
      //
      // 지운 방 표식도 그대로 둔다 (2026-10-20) — 이 경로로 들어오는 건 시작 신호 ·
      // 소유권 재발신이라 지운 방을 되살릴 근거가 못 된다. 대신 표식의 보관 기한을
      // 늘린다: 상대가 계속 재발신하는 동안 표식이 기한으로 사라지면 그때 빈 행이 생긴다.
      if (existing.deletedAt !== undefined) {
        const now = Date.now();
        const seenAt = existing.deletedSeenAt ?? existing.deletedAt;
        if (now - seenAt < TOMBSTONE_TOUCH_INTERVAL_MS) return;
        set({ records: { ...current, [roomId]: { ...existing, deletedSeenAt: now } } });
        void persistAfterHydrate();
      }
      return;
    }
    set({
      records: { ...current, [roomId]: { createdBy, createdAt: Date.now(), peer } },
    });
    void persistAfterHydrate();
  },

  revive: ({ roomId, peer, createdBy }) => {
    if (roomId === '' || peer === '' || createdBy === '') return;
    const current = get().records;
    const existing = current[roomId];
    // 살아 있는 방 — noteStarted 와 같은 멱등 (첫 기록이 이긴다).
    if (existing !== undefined && existing.deletedAt === undefined) return;
    if (!get().hydrated) {
      revivedBeforeHydrate.add(roomId);
      deletedBeforeHydrate.delete(roomId);
    }
    // 지운 방이면 **새 방**으로 세운다 — 만든 시각도 지금이고, 드러남(`revealedAt`)도
    // 없다. 상대가 만든 방이면 첫 메시지 전에는 목록에 안 뜨는 규칙을 처음부터 따른다.
    set({
      records: { ...current, [roomId]: { createdBy, createdAt: Date.now(), peer } },
    });
    // 폭파 표식(`blasted-rooms-store`)도 거둔다 — 상대가 폭파한 뒤 같은 방(방 id 가
    // 결정적이라 같은 값)을 다시 만들어 보냈는데 표식이 남아 있으면, 되살아난 방을
    // 처음 여는 순간 "폭파된 방" 으로 튕겨 나간다 (`use-exit-on-blast`).
    useBlastedRoomsStore.getState().clear(roomId);
    void persistAfterHydrate();
  },

  markRevealed: (roomId) => {
    const current = get().records;
    const record = current[roomId];
    if (record === undefined || record.revealedAt !== undefined) return;
    // 지운 방 표식은 드러내지 않는다 — 되살리는 건 `revive` 의 몫이다.
    if (isSecretRoomDeleted(record)) return;
    set({ records: { ...current, [roomId]: { ...record, revealedAt: Date.now() } } });
    void persistAfterHydrate();
  },

  markDeleted: (roomId) => {
    if (roomId === '') return;
    const now = Date.now();
    if (!get().hydrated) {
      deletedBeforeHydrate.set(roomId, now);
      revivedBeforeHydrate.delete(roomId);
    }
    const current = get().records;
    const existing = current[roomId];
    if (existing === undefined && !isSecretDirectRoomId(roomId)) {
      // 비밀 1:1 방이 아니고(sg_ 등) 기록도 없다 — 남길 표식이 없다. 메모리에 없어도
      // persist 층에는 있을 수 있다(hydrate 전) — 위 표식이 걸러내지만, hydrate 완료를
      // 기다렸다가 한 번 더 써서 파일도 맞춘다.
      void persistAfterHydrate();
      return;
    }
    set({ records: { ...current, [roomId]: tombstoneOf(existing, now) } });
    void persistAfterHydrate();
  },

  removeDurably: async (roomId) => {
    await get().hydrate();
    const next = { ...get().records };
    delete next[roomId];
    set({ records: next });
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(next));
  },

  clearAll: () => {
    deletedBeforeHydrate.clear();
    revivedBeforeHydrate.clear();
    // hydrated=true 로 함께 마킹 — 진행 중이던 hydrate 가 늦게 끝나도 이전
    // 계정의 기록을 되살리지 못한다 (hydrate 쪽 가드 참조).
    set({ records: {}, hydrated: true });
    void SecureStore.deleteItemAsync(STORAGE_KEY).catch(() => {
      // Best-effort — 메모리는 이미 비었고, 파일은 다음 persist 가 덮어쓴다.
    });
  },
}));

/**
 * 테스트 전용 — module-local hydrate 합류 상태까지 초기화. 프로덕션 앱 코드에서
 * 호출하지 않음 (`__resetSecretModuleProvider` 와 같은 규율).
 */
export function __resetSecretPeerConversationsStore(): void {
  hydratePromise = null;
  deletedBeforeHydrate.clear();
  revivedBeforeHydrate.clear();
  useSecretPeerConversationsStore.setState({ records: {}, hydrated: false });
}
