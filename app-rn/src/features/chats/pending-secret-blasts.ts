import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';

import { ApiRequestError, apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { postSignalRequestSchema } from '@/api/schemas/message-actions';
import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { chatSocket } from '@/api/ws/socket-client';
import { useAuthStore } from '@/store/auth-store';

/**
 * 상대에게 아직 전달되지 않은 비밀 1:1 폭파 지시.
 *
 * 비밀 1:1 의 `room_blast` 는 peer 축 신호라 서버가 큐에 담지 않는다 — 상대 앱이 서버에
 * 연결돼 있지 않으면(백그라운드 · 종료) 그냥 버리고 `delivered: false` 만 돌려준다
 * (server `_queue_signal_for_peer`). 예전에는 이 값을 보지 않아서, 상대 앱이 꺼져 있을
 * 때 폭파하면 방장 폰에서만 방이 사라지고 **상대 폰에는 방이 영구히 남았다.** 친구
 * 관계가 끊겨 서버가 중계를 거부(403)한 경우도 같다.
 *
 * 그래서 전달되지 않은 지시를 여기 보관하고, 다시 연결되거나 상대가 접속했다는 신호가
 * 오거나 일정 시간이 지날 때마다 전달될 때까지 다시 보낸다. 받는 쪽 폐기
 * (`app-blast-handler`)는 멱등이라 여러 번 받아도 안전하다.
 *
 * ## 누구의 지시인가
 *
 * 지시는 보낸 계정(`ownerUsername`)의 것이다. **로그아웃해도 지우지 않는다** — 다른
 * 기기 로그인이나 토큰 만료로 튕길 때마다 지우면, 방장이 다시 로그인해도 상대 폰에 방이
 * 영구히 남는 원래 버그로 돌아간다. 대신 그 계정으로 로그인해 있을 때만 다시 보내고,
 * 다른 계정이 이 폰에서 로그인하면 이전 계정 몫은 지운다(`dropPendingSecretBlastsNotOwnedBy`
 * · 계정 전환 정리와 같은 원칙).
 *
 * ⚠️ 비밀 1:1 방 id 는 (방장, 상대) 쌍으로 정해지는 고정값이다. 방장이 같은 상대와 방을
 * 다시 만들면 늦게 도착한 옛 지시가 새 방을 지운다 — 그래서 방장이 방을 다시 여는 곳에서
 * `cancelPendingSecretBlast` 로 취소한다.
 */

export interface PendingSecretBlast {
  /** 폭파한 방 id (`sd_…`). */
  roomId: string;
  /** 지시를 받을 상대 username — peer 축 라우팅 대상. */
  peerUserId: string;
  /** 지시를 보낸(=방장) 계정. 이 계정으로 로그인해 있을 때만 다시 보낸다. */
  ownerUsername: string;
  /** 처음 보관한 시각 (epoch ms) — 보관 기한 판정용. */
  createdAt: number;
  /**
   * 마지막 시도에서 서버가 관계 없음(403)으로 거부했다. 주기 재전송에서는 빼고, 다시
   * 연결되거나 상대가 접속했다는 신호가 올 때만 시도한다 — 30초마다 거부당할 요청을
   * 보내지 않기 위해서다.
   */
  noRelation?: boolean;
}

const STORAGE_KEY = 'binu.chats.pending-secret-blasts';

/** 이 기간 안에 전달하지 못한 지시는 버린다 — 서버의 그룹 신호 큐(30일)와 같은 상한. */
export const PENDING_SECRET_BLAST_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 보관된 지시가 있을 때 다시 보내 보는 간격. */
export const PENDING_SECRET_BLAST_RETRY_INTERVAL_MS = 30_000;

export const SECRET_BLAST_DELIVERY = {
  delivered: 'delivered',
  /** 상대 앱이 서버에 연결돼 있지 않아 서버가 버렸다(`delivered: false`). */
  undelivered: 'undelivered',
  /** 상대와 친구도 같은 방 멤버도 아니라 서버가 중계를 거부했다(403). */
  noRelation: 'no-relation',
} as const;
export type SecretBlastDelivery =
  (typeof SECRET_BLAST_DELIVERY)[keyof typeof SECRET_BLAST_DELIVERY];

/**
 * 비밀 1:1 `room_blast` 를 상대에게 보낸다. `undelivered` · `noRelation` 은 나중에 다시
 * 보내면 전달될 수 있다. 그 밖의 실패(네트워크 · 5xx)는 그대로 throw 한다 — 호출부가
 * 폭파 자체를 실패로 다룬다.
 *
 * 라우팅(`peer_user_id`)과 대상(`payload.room_id`)이 다른 축인 이유는
 * `blastSecretConversation` 주석 참고.
 */
export async function sendSecretBlastSignal(
  roomId: string,
  peerUserId: string,
): Promise<SecretBlastDelivery> {
  try {
    const resp = await apiClient.request<{ delivered?: boolean }>(endpoints.signals, {
      method: 'POST',
      body: postSignalRequestSchema.parse({
        type: 'room_blast',
        local_message_id: roomId,
        peer_user_id: peerUserId,
        payload: { room_id: roomId },
      }),
    });
    // 필드가 없으면(옛 서버) 전달 여부를 모른다 — 예전처럼 전달된 것으로 본다.
    return resp?.delivered === false
      ? SECRET_BLAST_DELIVERY.undelivered
      : SECRET_BLAST_DELIVERY.delivered;
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 403) {
      return SECRET_BLAST_DELIVERY.noRelation;
    }
    throw err;
  }
}

function isSameUser(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** 저장된 JSON → 지시 목록. 형태가 틀린 항목은 그 항목만 버린다. */
function parsePending(raw: string | null): PendingSecretBlast[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is PendingSecretBlast => {
    if (typeof item !== 'object' || item === null) return false;
    const blast = item as Partial<PendingSecretBlast>;
    return (
      typeof blast.roomId === 'string' &&
      blast.roomId !== '' &&
      typeof blast.peerUserId === 'string' &&
      blast.peerUserId !== '' &&
      typeof blast.ownerUsername === 'string' &&
      blast.ownerUsername !== '' &&
      typeof blast.createdAt === 'number' &&
      (blast.noRelation === undefined || typeof blast.noRelation === 'boolean')
    );
  });
}

/** 보관된 지시 전체. */
export async function loadPendingSecretBlasts(): Promise<PendingSecretBlast[]> {
  return parsePending(await SecureStore.getItemAsync(STORAGE_KEY));
}

/**
 * 보관 개수 힌트. 주기 재전송이 빈 목록을 매번 SecureStore 에서 읽지 않게 한다.
 * null 이면 아직 모른다(앱 시작 직후) — 그때는 한 번 읽는다.
 */
let pendingCountHint: number | null = null;

/**
 * 이번 앱 세션에서 취소된 방. 저장소 쓰기는 비동기라, 이미 목록을 읽고 돌고 있는 재전송이
 * 취소된 지시를 보내지 않도록 보내기 직전에 여기서 한 번 더 거른다.
 */
const cancelledRooms = new Set<string>();

/** 읽고-고치고-쓰기를 직렬화한다 — 보관 · 전달 완료 · 취소가 겹쳐도 서로를 덮지 않게. */
let writeChain: Promise<unknown> = Promise.resolve();

function mutatePending(
  change: (current: PendingSecretBlast[]) => PendingSecretBlast[],
): Promise<void> {
  const next = writeChain.then(async () => {
    const updated = change(await loadPendingSecretBlasts());
    if (updated.length === 0) await SecureStore.deleteItemAsync(STORAGE_KEY);
    else await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(updated));
    pendingCountHint = updated.length;
  });
  writeChain = next.catch(() => undefined);
  return next;
}

/** 전달되지 않은 지시를 보관한다. 같은 방의 옛 지시는 새 것으로 바꾼다. */
export function addPendingSecretBlast(blast: PendingSecretBlast): Promise<void> {
  cancelledRooms.delete(blast.roomId);
  return mutatePending((current) => [
    ...current.filter((item) => item.roomId !== blast.roomId),
    blast,
  ]);
}

/**
 * 그 방의 보관된 지시를 버린다 — 방장이 같은 방을 다시 열 때 부른다(파일 상단 ⚠️).
 * 보관된 것이 없으면 아무 일도 하지 않는다.
 */
export function cancelPendingSecretBlast(roomId: string): Promise<void> {
  if (roomId === '') return Promise.resolve();
  cancelledRooms.add(roomId);
  if (pendingCountHint === 0) return Promise.resolve();
  return mutatePending((current) => current.filter((item) => item.roomId !== roomId));
}

/**
 * 지금 로그인한 계정의 것이 아닌 지시를 지운다 — 이 폰에서 다른 계정이 로그인하면 이전
 * 계정의 지시는 남기지 않는다. 같은 계정이 다시 로그인한 경우에는 그대로 남아 계속 보낸다.
 */
export function dropPendingSecretBlastsNotOwnedBy(username: string): Promise<void> {
  if (username === '' || pendingCountHint === 0) return Promise.resolve();
  return mutatePending((current) =>
    current.filter((item) => isSameUser(item.ownerUsername, username)),
  );
}

let retryInFlight: Promise<number> | null = null;

export interface RetryPendingSecretBlastsOptions {
  /** 지금 로그인한 계정. 이 계정이 보낸 지시만 다시 보낸다. 비어 있으면 아무것도 안 한다. */
  ownerUsername: string;
  /** 주면 그 상대 몫만 다시 보낸다 — 그 상대가 접속했다는 신호를 받았을 때. */
  peerUserId?: string;
  /** 주기 재전송이면 true — 관계 없음(403)으로 거부된 지시는 건너뛴다. */
  periodic?: boolean;
  /** 테스트용 현재 시각. */
  now?: number;
}

/**
 * 보관된 지시를 다시 보낸다. 전달되면 지우고, 기한이 지난 것은 보내지 않고 지운다.
 * 네트워크 실패 등은 다음 기회로 넘긴다. 동시에 여러 번 불려도 한 번만 돈다.
 *
 * @returns 이번에 전달된 개수.
 */
export function retryPendingSecretBlasts(
  options: RetryPendingSecretBlastsOptions,
): Promise<number> {
  if (options.ownerUsername === '' || pendingCountHint === 0) return Promise.resolve(0);
  if (retryInFlight !== null) return retryInFlight;
  retryInFlight = (async () => {
    const now = options.now ?? Date.now();
    const pending = await loadPendingSecretBlasts();
    pendingCountHint = pending.length;
    let delivered = 0;
    for (const blast of pending) {
      if (!isSameUser(blast.ownerUsername, options.ownerUsername)) continue;
      if (cancelledRooms.has(blast.roomId)) continue;
      if (now - blast.createdAt > PENDING_SECRET_BLAST_TTL_MS) {
        await mutatePending((current) => current.filter((item) => item.roomId !== blast.roomId));
        continue;
      }
      if (options.peerUserId !== undefined && !isSameUser(blast.peerUserId, options.peerUserId)) {
        continue;
      }
      if (options.periodic === true && blast.noRelation === true) continue;
      let outcome: SecretBlastDelivery;
      try {
        outcome = await sendSecretBlastSignal(blast.roomId, blast.peerUserId);
      } catch {
        continue;
      }
      // 보내는 사이 같은 방이 다시 보관됐을 수 있다(방장이 다시 폭파) — 그때는 새 것이므로
      // 그대로 둔다. 지금 보낸 것과 같은 지시만 고친다.
      const isSame = (item: PendingSecretBlast) =>
        item.roomId === blast.roomId && item.createdAt === blast.createdAt;
      if (outcome === SECRET_BLAST_DELIVERY.delivered) {
        await mutatePending((current) => current.filter((item) => !isSame(item)));
        delivered += 1;
        continue;
      }
      const noRelation = outcome === SECRET_BLAST_DELIVERY.noRelation;
      if ((blast.noRelation === true) !== noRelation) {
        await mutatePending((current) =>
          current.map((item) => (isSame(item) ? { ...item, noRelation } : item)),
        );
      }
    }
    return delivered;
  })().finally(() => {
    retryInFlight = null;
  });
  return retryInFlight;
}

/**
 * 보관된 지시를 전달될 때까지 다시 보낸다. 인증된 앱 셸(`(app)/_layout`)에 한 번 마운트한다.
 *
 * 다시 보내는 때:
 *   - 마운트 직후 (앱 시작 · 로그인) — 먼저 다른 계정의 지시를 지운다
 *   - `/ws` 가 다시 열릴 때 (내 앱이 다시 온라인)
 *   - `restore_kauthor` 를 받았을 때 — 그 작성자(=상대)가 방금 접속했다
 *   - 보관된 것이 있는 동안 일정 간격으로 (위 신호를 놓쳐도 결국 전달되게 · 403 은 제외)
 *
 * 앱은 친구 접속(presence) 구독을 보내지 않으므로 `presence_change` 에는 기대지 않는다.
 */
export function usePendingSecretBlastRetry(): void {
  useEffect(() => {
    const retry = (options?: Omit<RetryPendingSecretBlastsOptions, 'ownerUsername'>) => {
      // 호출 시점의 계정을 읽는다 — 렌더 값을 닫아 두면 계정이 바뀐 뒤에도 옛 이름을 쓴다.
      const ownerUsername = useAuthStore.getState().username;
      void retryPendingSecretBlasts({ ...options, ownerUsername }).catch(() => undefined);
    };
    void dropPendingSecretBlastsNotOwnedBy(useAuthStore.getState().username)
      .catch(() => undefined)
      .then(() => retry());
    const offOpen = chatSocket.onType('ws_open', () => retry());
    const offRelay = kauthorRelaySocket.onFrame((frame) => {
      if (frame.kind !== 'restore_kauthor') return;
      retry({ peerUserId: frame.author_id });
    });
    const timer = setInterval(
      () => retry({ periodic: true }),
      PENDING_SECRET_BLAST_RETRY_INTERVAL_MS,
    );
    return () => {
      offOpen();
      offRelay();
      clearInterval(timer);
    };
  }, []);
}
