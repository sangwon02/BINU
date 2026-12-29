import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * 방별 안읽음 카운트 — 클라이언트 로컬 추적 (카톡식 목록 배지).
 *
 * 서버 conversations 응답의 `unread_count` 는 현재 0 하드코딩이라
 * (serialization.py) 배지를 서버 값으로는 만들 수 없다. 대신 알림 파이프라인
 * (`useChatNotifications`)이 이미 "내 메시지 아님 + 그 방 화면 아님" 판정을
 * 하므로 같은 지점에서 증가시키고, 방에 들어가면 리셋한다.
 *
 * ## 앱을 다시 켜도 남는다 (2026-10-21)
 *
 * 예전엔 메모리에만 있어 재시작하면 0 부터였다. 1:1 은 대화 DB 의 읽음 기준으로 다시 세지만
 * 단톡은 이 숫자뿐이라 **앱을 껐다 켜면 안 읽은 단톡 배지가 사라졌다**(5대 QA). 그래서 보안
 * 저장소에 남긴다 — 방 id 가 들어가므로 평문 저장소가 아니라 SecureStore 다.
 *
 *   - 켤 때 복원한다(`hydrate`). 복원 전에 도착한 수는 더하고, 복원 전에 연 방은 되살리지 않는다.
 *   - 비밀 1:1(`secret:` 버킷)은 저장하지 않는다 — 그 행은 비밀 대화 DB 의 읽음 기준으로
 *     다시 세어지고, 상대 id 를 평문에 가깝게 한 곳에 모아 두지 않는다.
 *   - 다른 계정 로그인은 `clearAll` 로 저장본까지 지운다. 같은 계정 재로그인은 남긴다.
 */

const STORAGE_KEY = 'unread_counts.v1';

interface UnreadState {
  counts: Record<string, number>;
  /** 저장본을 읽어 왔는가. 그 전에는 저장하지 않는다(덮어쓰면 저장본이 사라진다). */
  hydrated: boolean;
  /** 도착 1건 = +1. `isSecret` 는 **비밀 1:1** 도착일 때만 true (그룹은 방 id 축). */
  increment(conversationId: string, isSecret?: boolean): void;
  clear(conversationId: string): void;
  /** 방을 열었을 때 그 행의 카운트를 비운다. `isSecret` 는 연 방이 비밀 1:1 일 때만 true. */
  clearRow(roomId: string, peerUsername?: string | null, isSecret?: boolean): void;
  /** 일반 방 버킷을 이 수 이하로(내 PC 에서 읽음). 늘리지는 않는다. 비밀 1:1 버킷은 안 건드린다. */
  lowerTo(conversationId: string, count: number): void;
  /** 앱을 켤 때 한 번 — 저장된 숫자를 되살린다. */
  hydrate(): Promise<void>;
  /** 다른 계정 로그인 · 계정 없음 — 메모리와 저장본을 함께 비운다. */
  clearAll(): Promise<void>;
}

/**
 * ⚠️ 카운트 키(버킷) 규칙 — P2-CD peer 축 이관(2026-08-03) 이후의 세계.
 *
 * 수신 파이프라인이 쓰는 "대화 식별자":
 *   - 일반 1:1 (Signal) — **상대 user_id** (`normal-message-ws` 가 sender_id 를
 *     conversationId 로 쓴다. 서버 방 없음).
 *   - 비밀 1:1 (Signal · kind='secret') — **역시 상대 user_id** (같은 peer 축).
 *   - 그룹(일반·비밀) · 레거시 서버 방 — 서버 방 id (`g_...`/`sg_...`/`r_...`).
 *
 * 목록 행의 식별자도 같아졌다: 일반·비밀 1:1 행 모두 `row.id === peerUsername`
 * (use-local-normal-conversations / use-local-secret-conversations 의
 * `conversation_id = peerUserId`). 즉 **같은 상대의 일반 1:1 과 비밀 1:1 이 같은
 * 식별자를 쓴다.** 그대로 한 버킷에 세면 (2026-07-28 제보의 구조적 재발):
 *   - 일반 도착이 같은 상대의 비밀방 행에도 겹쳐 뜨고,
 *   - 한쪽 방을 열면 다른 쪽 배지도 같이 지워진다.
 *
 * 그래서 **비밀 1:1 은 `secret:` prefix 버킷으로 분리**한다. increment / 행 조회 /
 * clearRow 가 전부 같은 규칙을 쓰므로 도착 1건 = 정확히 그 행 배지 +1 이고,
 * `totalUnread`(버킷 합) = 행 배지 합이 유지된다. 비밀 그룹(`sg_...`)은 방 id 가
 * username 과 충돌할 수 없어 prefix 없이 방 id 버킷을 그대로 쓴다.
 */
const SECRET_BUCKET_PREFIX = 'secret:';

/** 도착/조회/클리어가 공유하는 버킷 키. `isSecret` = 비밀 1:1 (그룹 제외). */
export function unreadBucketKey(conversationId: string, isSecret: boolean): string {
  return isSecret ? SECRET_BUCKET_PREFIX + conversationId : conversationId;
}

export function unreadForRow(
  counts: Record<string, number>,
  row: { id: string; peerUsername?: string | null; isSecret?: boolean; isSecretGroup?: boolean },
): number {
  // 비밀 1:1 — 전용(`secret:`) 버킷만 본다. 일반 도착과 같은 peer 식별자를 쓰지만
  // 버킷이 달라 겹쳐 뜨지 않는다 (2026-07-28 제보 · 크로스톡 방지).
  if (row.isSecret === true) return counts[unreadBucketKey(row.id, true)] ?? 0;

  const byRoom = counts[row.id] ?? 0;
  // 상대 id 축 합산은 **레거시 서버-방 형태의 일반 1:1** (`row.id = r_...`,
  // 카운트는 peer 키) 전용이다. P2-CD 이후 일반 1:1 은 `row.id === peerUsername`
  // 이라 두 축이 같은 버킷 — 그대로 더하면 배지가 2배가 되므로(탭 합계와도 불일치)
  // 식별자가 다를 때만 더한다. 비밀 그룹은 peerUsername 이 null 이지만 방어적으로 제외.
  const peer = row.peerUsername;
  const byPeer =
    row.isSecretGroup !== true && peer != null && peer !== '' && peer !== row.id
      ? (counts[peer] ?? 0)
      : 0;
  return byRoom + byPeer;
}

/**
 * 전체 안읽음 합계 (탭 배지용). selector 로 쓸 때 `useUnreadStore(totalUnread)` 처럼
 * 넘기면 counts 가 바뀔 때만 리렌더된다.
 */
export function totalUnread(state: { counts: Record<string, number> }): number {
  let sum = 0;
  for (const key in state.counts) sum += state.counts[key] ?? 0;
  return sum;
}

/** 저장할 몫 — 0 보다 큰 일반 버킷만 (비밀 1:1 `secret:` 은 뺀다). */
function persistable(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key in counts) {
    const n = counts[key] ?? 0;
    if (n > 0 && !key.startsWith(SECRET_BUCKET_PREFIX)) out[key] = n;
  }
  return out;
}

/** 복원 전에 비운(=읽은) 버킷 — 복원할 때 되살리지 않는다. */
const clearedBeforeHydrate = new Set<string>();
/** `clearAll` 이 올리는 세대 — 그 전에 시작된 복원이 늦게 끝나도 이전 계정 숫자를 쓰지 않게. */
let generation = 0;
let writing = false;
let dirty = false;

/** 저장은 겹치지 않게 하나씩 — 도중에 바뀌면 끝난 뒤 최신 값으로 한 번 더 쓴다. */
function persist(get: () => UnreadState): void {
  if (!get().hydrated) return;
  if (writing) {
    dirty = true;
    return;
  }
  writing = true;
  void (async () => {
    do {
      dirty = false;
      try {
        await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(persistable(get().counts)));
      } catch {
        // 저장 실패 — 이번 실행 동안은 메모리 값이 맞다. 다음 변경 때 다시 쓴다.
      }
    } while (dirty);
    writing = false;
  })();
}

export const useUnreadStore = create<UnreadState>((set, get) => ({
  counts: {},
  hydrated: false,
  increment: (conversationId, isSecret = false) => {
    const key = unreadBucketKey(conversationId, isSecret);
    const counts = { ...get().counts };
    counts[key] = (counts[key] ?? 0) + 1;
    set({ counts });
    persist(get);
  },
  clear: (conversationId) => {
    if (!get().hydrated) clearedBeforeHydrate.add(conversationId);
    if (!(conversationId in get().counts)) return;
    const counts = { ...get().counts };
    delete counts[conversationId];
    set({ counts });
    persist(get);
  },
  /**
   * 방 id · 상대 id 두 축을 함께 비운다 — 방을 열었으면 어느 축이든 다 읽은 것이다.
   * 단 **연 방과 같은 종류의 버킷만** 비운다: 비밀 1:1 을 열면 `secret:` 버킷만,
   * 일반 방을 열면 prefix 없는 버킷만. 같은 상대의 반대편 방 배지는 남아야 한다.
   */
  clearRow: (roomId, peerUsername, isSecret = false) => {
    const counts = { ...get().counts };
    let changed = false;
    for (const axis of [roomId, peerUsername]) {
      if (!axis) continue;
      const key = unreadBucketKey(axis, isSecret);
      if (!get().hydrated) clearedBeforeHydrate.add(key);
      if (key in counts) {
        delete counts[key];
        changed = true;
      }
    }
    if (changed) {
      set({ counts });
      persist(get);
    }
  },
  lowerTo: (conversationId, count) => {
    const key = unreadBucketKey(conversationId, false);
    if (count <= 0 && !get().hydrated) clearedBeforeHydrate.add(key);
    const current = get().counts[key];
    if (current === undefined || current <= count) return;
    const counts = { ...get().counts };
    if (count <= 0) delete counts[key];
    else counts[key] = count;
    set({ counts });
    persist(get);
  },
  hydrate: async () => {
    if (get().hydrated) return;
    const gen = generation;
    let stored: Record<string, number> = {};
    try {
      const raw = await SecureStore.getItemAsync(STORAGE_KEY);
      const parsed: unknown = raw === null ? {} : JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, n] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof n === 'number' && Number.isFinite(n) && n > 0) stored[key] = n;
        }
      }
    } catch {
      stored = {};
    }
    if (gen !== generation || get().hydrated) return;
    // 복원 전에 도착한 수는 그 뒤의 것이라 더한다. 복원 전에 연 방은 읽은 것이다.
    const counts = { ...get().counts };
    for (const [key, n] of Object.entries(stored)) {
      if (clearedBeforeHydrate.has(key)) continue;
      counts[key] = (counts[key] ?? 0) + n;
    }
    clearedBeforeHydrate.clear();
    set({ counts, hydrated: true });
    persist(get);
  },
  clearAll: async () => {
    generation += 1;
    clearedBeforeHydrate.clear();
    set({ counts: {}, hydrated: true });
    try {
      await SecureStore.deleteItemAsync(STORAGE_KEY);
    } catch {
      // 지우기 실패 — 다음 저장이 빈 값으로 덮는다.
    }
  },
}));

/** 테스트 격리용 — 프로덕션에서 호출하지 않는다. */
export function __resetUnreadPersistence(): void {
  generation += 1;
  clearedBeforeHydrate.clear();
  writing = false;
  dirty = false;
  useUnreadStore.setState({ counts: {}, hydrated: false });
}
