import { create } from 'zustand';

import {
  clearShares,
  deleteShareBatch,
  listPendingShares,
  type ShareBatch,
} from '../../../modules/binu-share-intake';

import {
  isSecretRoomId,
  sameShareRoom,
  type ShareRoomKind,
  type ShareTarget,
} from './share-intake-model';

/**
 * 지금 다루는 공유 묶음 하나 — 메모리에만 둔다.
 *
 * 사진 파일과 묶음 정보는 네이티브 저장소에 있고, 앱이 꺼지면 다시 읽는다. 여기에는 "어느 묶음을
 * 화면에 올렸고 어느 방으로 보내기로 했는가" 만 든다. 묶음은 한 번에 하나씩 다룬다.
 *
 * 흐름: 스캔 → `batch`(피커가 뜬다) → `target`(방을 골랐다) → `claimed`(방 화면이 보내는 중) → 삭제.
 */
export interface ClaimedShare {
  batch: ShareBatch;
  target: ShareTarget;
}

interface ShareIntakeState {
  batch: ShareBatch | null;
  target: ShareTarget | null;
  claimed: boolean;
  /**
   * 이 프로세스에서 끝낸 묶음. 지우는 중이거나 지우기가 실패한 묶음이 다음 스캔에 다시 올라오지
   * 않게 한다 — 나간 묶음을 또 묻거나 보낸 사진을 또 보내면 안 된다.
   */
  handledIds: ReadonlySet<string>;
  /** 로그아웃마다 오른다. 그 전에 시작한 스캔 결과를 버리는 데 쓴다. */
  generation: number;
  /** 스캔 결과를 받아 다음에 다룰 묶음을 정한다. 목록은 오래된 순이다. */
  offer(batches: readonly ShareBatch[]): void;
  /** 방을 골랐다. 비밀방이거나 지금 묶음이 아니면 거절한다. */
  choose(target: ShareTarget): boolean;
  /** 이 방의 요청을 가져간다. 동기라서 몇 번을 불러도 한 번만 돌려준다. */
  claim(kind: ShareRoomKind, roomId: string): ClaimedShare | null;
  markHandled(batchId: string): void;
  reset(): void;
}

export const useShareIntakeStore = create<ShareIntakeState>((set, get) => ({
  batch: null,
  target: null,
  claimed: false,
  handledIds: new Set(),
  generation: 0,
  offer: (batches) => {
    const { batch, target, claimed, handledIds } = get();
    const fresh = batches.filter((candidate) => !handledIds.has(candidate.id));
    const held = batch !== null && !handledIds.has(batch.id) ? batch : null;
    if (held !== null) {
      if (claimed || target === null) return;
      // 방까지 골랐는데 아직 못 보낸 묶음(방 비밀번호 화면에 있다 등)만 있으면 기다린다. 새 공유가
      // 왔으면 고른 방을 내려놓는다. 안 그러면 이 묶음이 앱을 다시 켤 때까지 새 공유를 막는다.
      if (!fresh.some((candidate) => candidate.id !== held.id)) return;
    }
    set({ batch: fresh[0] ?? null, target: null, claimed: false });
  },
  choose: (target) => {
    const { batch, claimed } = get();
    if (claimed || batch?.id !== target.batchId || isSecretRoomId(target.roomId)) return false;
    set({ target });
    return true;
  },
  claim: (kind, roomId) => {
    const { batch, target, claimed } = get();
    if (claimed || batch === null || target === null) return null;
    if (!sameShareRoom(target, kind, roomId)) return null;
    set({ claimed: true });
    return { batch, target };
  },
  markHandled: (batchId) => set({ handledIds: new Set([...get().handledIds, batchId]) }),
  reset: () =>
    set({
      batch: null,
      target: null,
      claimed: false,
      handledIds: new Set(),
      generation: get().generation + 1,
    }),
}));

let scanInFlight: Promise<void> | null = null;
let scanAgain = false;

async function runScans(): Promise<void> {
  do {
    scanAgain = false;
    const { generation } = useShareIntakeStore.getState();
    let batches: readonly ShareBatch[] = [];
    try {
      batches = await listPendingShares();
    } catch (err) {
      console.warn('[share-intake] 묶음 목록을 읽지 못했다', err);
    }
    const state = useShareIntakeStore.getState();
    if (state.generation === generation) state.offer(batches);
  } while (scanAgain);
}

/**
 * 네이티브 저장소를 읽어 다음 묶음을 올린다. 도는 중에 또 부르면 한 바퀴 더 돈다 — 돌려받은
 * promise 가 끝나면 부른 시점 이후의 내용까지 읽은 것이다.
 */
export function scanShares(): Promise<void> {
  if (scanInFlight !== null) {
    scanAgain = true;
    return scanInFlight;
  }
  scanInFlight = runScans().finally(() => {
    scanInFlight = null;
  });
  return scanInFlight;
}

/**
 * 묶음을 끝낸다 — 지우고 다음 묶음을 찾는다.
 *
 * 다 지운 뒤 스캔 결과가 들어올 때 함께 손에서 놓는다. 먼저 비우면 그 사이 `/share` 가 "보낼 사진
 * 없음" 으로 나가 버린다.
 */
export async function discardShareBatch(batchId: string): Promise<void> {
  const { generation, markHandled } = useShareIntakeStore.getState();
  markHandled(batchId);
  try {
    await deleteShareBatch(batchId);
  } catch (err) {
    console.warn('[share-intake] 묶음을 지우지 못했다', err);
  }
  if (useShareIntakeStore.getState().generation !== generation) return;
  await scanShares();
}

/** 메모리만 비운다 — 도는 전송을 멈추고 저장된 사진은 남긴다. */
export function resetShareIntakeMemory(): void {
  useShareIntakeStore.getState().reset();
}

/** 로그아웃 — 메모리를 먼저 비워 도는 전송이 멈추게 하고, 저장된 사진을 지운다. */
export async function clearShareIntake(): Promise<void> {
  resetShareIntakeMemory();
  await clearShares();
}
