import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';

/**
 * 메시지별 "안읽은 인원 수"(카카오식)의 근거 상태.
 *
 * ## 왜 타임스탬프 하나로 두는가
 *
 * 읽음은 "이 사람이 어디까지 봤다" 로 단조 증가한다. 메시지 id 집합을 주고받으면
 * 방을 오래 쓸수록 신호가 커지고, 놓친 id 하나가 영영 안읽음으로 남는다. 커서 하나면
 * 신호가 상수 크기이고, 중간에 몇 개를 놓쳐도 다음 신호가 전부 따라잡는다.
 *
 * ## 왜 서버가 아니라 여기인가
 *
 * 라이브 스택(Signal)은 서버가 본문을 저장하지 않는 relay 라, 서버가 들고 있는 읽음
 * 영수증이 없다. 그래서 비밀채팅의 `secret_read` 와 같은 방식으로 **읽음 커서만**
 * 시그널로 주고받는다. 서버에는 "누가 언제까지 읽었다" 만 지나가고 본문은 없다.
 *
 * ## 왜 기기에 저장하는가
 *
 * 처음엔 세션 메모리에만 뒀는데, 그러면 **읽음 표시가 되살아난다**. 커서는 상대가
 * "더 최근까지 읽었을 때만" 새로 오기 때문에, 네트워크가 한 번 끊기거나 방을 나갔다
 * 들어오는 것처럼 상태를 잃는 순간이 오면 그 방의 읽음 정보를 되찾을 길이 없다 —
 * 상대는 이미 읽었으므로 보낼 새 커서가 없고, 화면에는 안읽음 1 이 영영 남는다.
 * (2026-07-28 실기기 제보 · 원인)
 *
 * 저장 형식은 다른 로컬 취향값들(`pinned-conversations-store` ·
 * `notification-mute-store`)과 같은 SecureStore JSON 단건 패턴. 대신 무한정 쌓이지
 * 않도록 최근 방 `MAX_ROOMS` 개만 남긴다.
 *
 * ## 언제 저장하나 (2026-10-27)
 *
 * 예전엔 커서가 오를 때마다 바로 썼다. 쌓인 메시지를 풀거나 단톡 커서가 재접속 때 몰려 오면
 * 같은 JSON 을 수십 번 연달아 썼다. 이제 마지막 변경 뒤 `PERSIST_DEBOUNCE_MS` 에 한 번 쓴다.
 *
 * 그리고 **저장본을 읽기 전에는 쓰지 않는다.** 읽기 전에 쓰면 이번 세션에 받은 커서 몇 개가
 * 저장본 전체(다른 방들의 읽음 정보)를 덮어써 버린다. 읽고 병합한 뒤 한 번 쓴다.
 */

const STORAGE_KEY = 'binu.chats.read-cursors';
/** 저장할 방 수 상한 — 최근에 읽힌 방부터. SecureStore 한 항목이 커지는 것을 막는다. */
const MAX_ROOMS = 50;
/** 마지막 변경 뒤 이만큼 조용하면 저장한다 (파일 상단 "언제 저장하나"). */
export const PERSIST_DEBOUNCE_MS = 500;
/** 변경이 끊이지 않아도 이보다 오래 미루지는 않는다 — 계속 미루다 앱이 꺼지면 다 잃는다. */
export const PERSIST_MAX_WAIT_MS = 2_000;

type Cursors = Record<string, Record<string, number>>;

interface ReadReceiptState {
  /** roomId → reader(소문자) → 그 사람이 읽은 마지막 시점(epoch ms). */
  cursors: Cursors;
  hydrated: boolean;
  hydrate(): Promise<void>;
  noteRead(roomId: string, reader: string, upToTs: number): void;
  clearRoom(roomId: string): void;
  /**
   * 로그아웃·계정 전환 wipe — 메모리와 SecureStore 저장본을 함께 비운다. 방 id 가 계정을
   * 가리지 않고 겹치므로(일반 1:1 = 상대 username) 남기면 다음 계정의 읽음 표시가 이전
   * 계정의 커서로 계산된다.
   */
  clearAll(): Promise<void>;
}

/**
 * `clearAll` 이 올리는 세대 번호. 그 전에 시작된 hydrate 가 늦게 끝나면 이전 계정의
 * 저장본을 다시 병합할 수 있어, 세대가 바뀌었으면 그 결과를 버린다.
 */
let storageGeneration = 0;

/** 지금 저장 세대 — 앱 전역 읽음 커서 처리(`app-read-cursor-handler`)가 wipe 를 알아챈다. */
export function readReceiptStorageGeneration(): number {
  return storageGeneration;
}

/** 예약된 저장 (debounce) · 첫 미룸 시각. */
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistDeferredSince = 0;
/**
 * 저장소 작업 줄 — 쓰기 · 지우기를 순서대로. 늦게 끝난 옛 쓰기가 `clearAll` 의 지우기 뒤에
 * 저장본을 되살리지 않게 한 줄로 세운다.
 */
let storageQueue: Promise<void> = Promise.resolve();
/** 진행 중인 hydrate — 레이아웃과 방 화면이 동시에 불러도 한 번만 읽는다. */
let hydrating: Promise<void> | null = null;
/** 저장본을 읽기 전에 비운 방 — 병합할 때 저장본의 옛 커서로 되살리지 않는다. */
const clearedBeforeHydrate = new Set<string>();

function enqueueStorage(op: () => Promise<void>): Promise<void> {
  const run = storageQueue.then(op, op);
  storageQueue = run.catch(() => undefined);
  return run;
}

/** 방의 최신 커서 — 상한을 넘겼을 때 어떤 방을 버릴지 정하는 기준. */
function latestOf(room: Record<string, number>): number {
  let max = 0;
  for (const k in room) if ((room[k] ?? 0) > max) max = room[k] ?? 0;
  return max;
}

function capRooms(cursors: Cursors): Cursors {
  const ids = Object.keys(cursors);
  if (ids.length <= MAX_ROOMS) return cursors;
  const keep = ids
    .sort((a, b) => latestOf(cursors[b] ?? {}) - latestOf(cursors[a] ?? {}))
    .slice(0, MAX_ROOMS);
  const next: Cursors = {};
  for (const id of keep) next[id] = cursors[id] as Record<string, number>;
  return next;
}

async function persist(cursors: Cursors): Promise<void> {
  try {
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(cursors));
  } catch {
    // Best-effort — 실패해도 이번 세션의 읽음 표시는 그대로 동작한다.
  }
}

function cancelPendingPersist(): void {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = null;
  persistDeferredSince = 0;
}

/** 지금 상태를 저장 줄에 올린다 — 그 사이 wipe 되면 쓰지 않는다. */
function flushPersist(): Promise<void> {
  cancelPendingPersist();
  const generation = storageGeneration;
  return enqueueStorage(async () => {
    if (generation !== storageGeneration) return;
    // 쓰는 시점의 최신 상태 — 줄에서 기다리는 사이 오른 커서까지 한 번에.
    await persist(useReadReceiptStore.getState().cursors);
  });
}

/** 저장 예약 (파일 상단 "언제 저장하나"). 저장본을 읽기 전에는 예약하지 않는다. */
function schedulePersist(): void {
  if (!useReadReceiptStore.getState().hydrated) return;
  const now = Date.now();
  if (persistTimer !== null) clearTimeout(persistTimer);
  if (persistDeferredSince === 0) persistDeferredSince = now;
  const waited = now - persistDeferredSince;
  const delay = Math.max(0, Math.min(PERSIST_DEBOUNCE_MS, PERSIST_MAX_WAIT_MS - waited));
  persistTimer = setTimeout(() => {
    void flushPersist();
  }, delay);
  (persistTimer as { unref?: () => void }).unref?.();
}

/** 테스트 전용 — 예약된 저장을 지금 쓰고 줄이 빌 때까지 기다린다. */
export async function __flushReadReceiptPersistForTest(): Promise<void> {
  if (persistTimer !== null) await flushPersist();
  await storageQueue;
}

/** 테스트 전용 — 모듈 상태(예약 · 줄 · hydrate) 초기화. */
export function __resetReadReceiptPersistForTest(): void {
  cancelPendingPersist();
  storageQueue = Promise.resolve();
  hydrating = null;
  clearedBeforeHydrate.clear();
}

/** 두 커서 표가 같은가 — hydrate 뒤 저장할 것이 있는지 본다. */
function sameCursors(a: Cursors, b: Cursors): boolean {
  const aRooms = Object.keys(a);
  if (aRooms.length !== Object.keys(b).length) return false;
  for (const roomId of aRooms) {
    const ra = a[roomId] ?? {};
    const rb = b[roomId];
    if (rb === undefined) return false;
    const readers = Object.keys(ra);
    if (readers.length !== Object.keys(rb).length) return false;
    for (const reader of readers) if (ra[reader] !== rb[reader]) return false;
  }
  return true;
}

/** 저장된 JSON 을 신뢰하지 않고 형태를 확인해서 통과시킨다(손상 시 통째로 무시). */
function parseCursors(raw: string | null): Cursors {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: Cursors = {};
    for (const [roomId, readers] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof readers !== 'object' || readers === null) continue;
      const room: Record<string, number> = {};
      for (const [reader, ts] of Object.entries(readers as Record<string, unknown>)) {
        if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0)
          room[reader.toLowerCase()] = ts;
      }
      if (Object.keys(room).length > 0) out[roomId] = room;
    }
    return out;
  } catch {
    return {};
  }
}

export const useReadReceiptStore = create<ReadReceiptState>((set, get) => ({
  cursors: {},
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    if (hydrating !== null) return hydrating;
    const run = (async () => {
      const generation = storageGeneration;
      const stored = parseCursors(await SecureStore.getItemAsync(STORAGE_KEY).catch(() => null));
      // 읽는 사이 wipe 됐다 — 이미 비운 상태에 옛 저장본을 병합하지 않는다.
      if (generation !== storageGeneration) return;
      // 이미 이번 세션에서 받은 커서가 더 최신일 수 있다 — 저장본이 덮어쓰지 않도록 병합.
      // 읽기 전에 비운 방(방 나가기 · 폭파)은 저장본의 옛 커서로 되살리지 않는다.
      const merged: Cursors = {};
      for (const [roomId, room] of Object.entries(stored)) {
        if (!clearedBeforeHydrate.has(roomId)) merged[roomId] = { ...room };
      }
      clearedBeforeHydrate.clear();
      for (const [roomId, room] of Object.entries(get().cursors)) {
        const base = merged[roomId] ?? {};
        for (const [reader, ts] of Object.entries(room)) {
          if ((base[reader] ?? 0) < ts) base[reader] = ts;
        }
        merged[roomId] = base;
      }
      const next = capRooms(merged);
      set({ cursors: next, hydrated: true });
      // 병합으로 저장본과 달라졌으면(읽기 전에 받은 커서 · 비운 방) 이제 한 번 쓴다.
      if (!sameCursors(next, stored)) schedulePersist();
    })();
    hydrating = run;
    try {
      await run;
    } finally {
      if (hydrating === run) hydrating = null;
    }
  },
  noteRead: (roomId, reader, upToTs) => {
    if (!roomId || !reader || !Number.isFinite(upToTs)) return;
    const key = reader.toLowerCase();
    const room = get().cursors[roomId] ?? {};
    // 커서는 단조 증가 — 늦게 도착한 옛 신호가 되돌리면 안 읽은 것으로 되살아난다.
    if ((room[key] ?? 0) >= upToTs) return;
    const next = capRooms({ ...get().cursors, [roomId]: { ...room, [key]: upToTs } });
    set({ cursors: next });
    schedulePersist();
  },
  clearRoom: (roomId) => {
    if (!roomId) return;
    if (!get().hydrated) clearedBeforeHydrate.add(roomId);
    if (!(roomId in get().cursors)) return;
    const next = { ...get().cursors };
    delete next[roomId];
    set({ cursors: next });
    schedulePersist();
  },
  clearAll: async () => {
    storageGeneration += 1;
    // 예약된 저장은 버린다 — 이전 계정의 커서다. 이미 줄에 선 쓰기는 세대가 달라 건너뛴다.
    cancelPendingPersist();
    clearedBeforeHydrate.clear();
    set({ cursors: {}, hydrated: true });
    // 쓰는 중인 저장이 끝난 **뒤에** 지운다 — 늦게 끝난 쓰기가 지운 저장본을 되살리지 않게.
    await enqueueStorage(() => SecureStore.deleteItemAsync(STORAGE_KEY));
  },
}));

/**
 * 이 메시지를 아직 안 읽은 사람 수.
 *
 * `expectedReaders` 는 발신자를 제외한 방 인원(1:1 이면 1, 단톡이면 멤버수-1).
 * 커서가 메시지 시각 이상인 사람을 읽은 것으로 세고, 나머지를 반환한다. 0 이면
 * 호출부가 숫자를 감춘다(카톡과 동일 — 다 읽으면 사라진다).
 *
 * 단톡은 `joinedAt`(지금 방에 있는 사람 → 들어온 시각)으로 센다 (2026-12-11). 나가거나 내보낸 사람의
 * 커서가 남은 사람 몫을 대신 지우지 않고, 새로 초대된 사람 때문에 옛 글의 숫자가 다시 오르지 않는다.
 *
 * 순수 함수 — 렌더에서 매 메시지마다 부르므로 상태를 만지지 않는다.
 */
export function unreadReadersFor(params: {
  cursors: Record<string, number> | undefined;
  messageTs: number;
  senderId: string;
  expectedReaders: number;
  joinedAt?: Record<string, number>;
}): number {
  const { cursors, messageTs, senderId, expectedReaders, joinedAt } = params;
  const sender = senderId.toLowerCase();
  if (joinedAt !== undefined) {
    return Object.entries(joinedAt).filter(
      ([member, at]) => member !== sender && Math.max(cursors?.[member] ?? 0, at) < messageTs,
    ).length;
  }
  if (expectedReaders <= 0) return 0;
  if (!cursors) return expectedReaders;
  let read = 0;
  for (const reader in cursors) {
    // 발신자 자신의 커서는 세지 않는다 — 내가 읽은 건 안읽음 수와 무관하다.
    if (reader === sender) continue;
    if ((cursors[reader] ?? 0) >= messageTs) read += 1;
  }
  return Math.max(0, expectedReaders - read);
}
