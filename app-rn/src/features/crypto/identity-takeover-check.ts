/**
 * 서버 identity 를 덮어쓰기 직전에, 그 사이 **같은 계정의 다른 설치본**이 쓰였는지 확인한다.
 *
 * 한 계정을 두 기기에서 번갈아 쓰면, 다른 기기가 새 체인을 배포한 뒤 상대들은 그 기기의 서명키만
 * 쥐고 있다. 돌아온 이 기기는 자기 체인과 "이미 줬다" 기록이 그대로라 아무것도 배포하지 않고,
 * 다음 메시지는 전원에게 SignatureInvalid 로 버려진다. 등록하고 나면 서버 키가 내 것이 되어
 * 알아챌 수 없으므로 **등록 전에** 본다.
 *
 * 메시지 기록 · 상대 체인(otherChains) · 비밀 그룹(sg_) 상태는 건드리지 않는다. 1:1 세션은 지우지
 * 않고 "다음 발신은 새 X3DH" 표시만 남긴다. 비밀 1:1 세션은 vault 쪽이라 이 저장소에 없다.
 */
import * as SecureStore from 'expo-secure-store';

import { toBase64 } from '@/crypto/encoding';
import type { SenderChainState, SessionStore } from '@/crypto/normal/session-store';
import { withPeerSession, withSenderChain } from '@/features/chats/crypto-state-lock';
import { loadSkdmDelivered, persistSkdmDelivered } from '@/features/chats/skdm-delivery-tracker';

// 이번 로그인에서 서버 키를 이미 확인했다는 표시 — 앱을 켤 때마다 조회하지 않게 한다.
// 다른 설치본은 로그인해야 끼어들 수 있으므로 로그아웃 때 지운다.
const CHECKED_MARKER_KEY = 'binu.identity.server_checked';

let ownChainResetEpoch = 0;
// 로그아웃마다 오른다 — 그 전 로그인에서 끝낸 확인은 재시도에 재사용하면 안 된다.
let signOutGeneration = 0;

/** 내 체인을 비울 때마다 오른다 — 이미 열려 있는 방의 부트스트랩이 다시 돌게 하는 신호. */
export function getOwnChainResetEpoch(): number {
  return ownChainResetEpoch;
}

/** 로그아웃 — 다음 로그인 첫 등록에서 다시 확인하게 한다. */
export async function clearIdentityCheckMarker(): Promise<void> {
  signOutGeneration += 1;
  await SecureStore.deleteItemAsync(CHECKED_MARKER_KEY);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** 항목 하나의 실패가 나머지를 막지 않게 한다 — 여기서 던지면 등록까지 멈춘다. */
async function bestEffort(label: string, task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch (err) {
    console.warn(`[identity-takeover] ${label} 실패:`, (err as Error).message);
  }
}

async function clearOwnChain(store: SessionStore, groupId: string): Promise<void> {
  await withSenderChain(store, groupId, async () => {
    const state = await store.loadSenderChain(groupId);
    if (state === null || state.ownChain.chainKey.length === 0) return;
    // 행을 지우지 않고 내 체인만 비운다 — 상대 체인이 있어야 그 사람들 메시지를 계속 연다.
    const next: SenderChainState = {
      ownChain: {
        chainKey: new Uint8Array(0),
        signingPriv: new Uint8Array(0),
        signingPub: new Uint8Array(0),
        messageNumber: 0,
      },
      otherChains: state.otherChains,
    };
    await store.saveSenderChain(groupId, next);
  });
  // 빈 집합으로 남긴다 — 기록을 없애면 "옛 설치본" 으로 읽혀 전원이 받은 것으로 시드된다.
  const delivered = await loadSkdmDelivered(groupId);
  if (delivered !== undefined) {
    delivered.clear();
    persistSkdmDelivered(groupId);
  }
}

async function resetOwnSenderState(store: SessionStore): Promise<void> {
  await bestEffort('그룹 체인 정리', async () => {
    const groupIds = (await store.listSenderChainGroupIds?.()) ?? [];
    for (const groupId of groupIds) {
      // 비밀 그룹 체인도 이 저장소에 있지만 복구 경로가 따로 있다.
      if (groupId.startsWith('sg_')) continue;
      await bestEffort(`체인 비우기 ${groupId}`, () => clearOwnChain(store, groupId));
    }
  });
  await bestEffort('1:1 세션 표시', async () => {
    // 다른 설치본이 어느 상대와 세션을 새로 맺었는지 알 수 없어 전부 표시한다. SKDM 도 1:1 세션으로
    // 봉인되므로 그대로 두면 새 체인이 상대에게 열리지 않는다. 지우면 서버 큐에 밀린 메시지와
    // 제어 프레임을 영영 못 열고, 신원 연속성 검사도 비교 대상을 잃는다.
    const peerIds = (await store.listSessionIds?.()) ?? [];
    for (const peerId of peerIds) {
      await bestEffort(`세션 표시 ${peerId}`, () =>
        withPeerSession(store, peerId, async () => {
          const session = await store.loadSession(peerId);
          if (session !== null) {
            await store.saveSession(peerId, { ...session, reinitOnNextSend: true });
          }
        }),
      );
    }
  });
  ownChainResetEpoch += 1;
}

export interface IdentityUploadGuardParams {
  userId: string;
  identityPub: Uint8Array;
  sessionStore: SessionStore | null;
  /** 서버가 지금 든 identity. 없으면(404) null, 조회 실패는 throw. */
  lookup: (userId: string) => Promise<Uint8Array | null>;
  /** 표시를 무시하고 조회한다 — 서버 키가 달라졌다는 증거가 이미 있는 복구 경로용. */
  ignoreMarker?: boolean;
}

export interface IdentityUploadGuard {
  beforeUpload(): Promise<void>;
  afterUpload(): Promise<void>;
}

/**
 * 등록 한 건에 하나씩 만든다. 재시도로 `beforeUpload` 가 여러 번 불려도 같은 로그인에서 조회가
 * 끝난 뒤로는 다시 보지 않는다 — 그사이 새로 만든 체인까지 지우면 안 된다.
 * 조회 실패는 아무것도 하지 않고 넘어가며, 재시도 때 다시 본다.
 */
export function createIdentityUploadGuard(params: IdentityUploadGuardParams): IdentityUploadGuard {
  const { userId, identityPub, sessionStore, lookup, ignoreMarker = false } = params;
  const marker = `${userId}:${toBase64(identityPub)}`;
  // 조회 응답을 받은 로그인 회차. 재시도 타이머는 로그아웃을 넘겨 살아남으므로 회차로 묶는다.
  let settledIn: number | null = null;
  let answered = false;

  return {
    async beforeUpload() {
      const generation = signOutGeneration;
      if (settledIn === generation) return;
      answered = false;
      try {
        // 표시 적중은 확인 완료가 아니다 — 재시도 때 로그아웃으로 지워졌으면 조회를 타야 한다.
        if (!ignoreMarker && (await SecureStore.getItemAsync(CHECKED_MARKER_KEY)) === marker) {
          return;
        }
        const serverPub = await lookup(userId);
        settledIn = generation;
        answered = true;
        if (serverPub === null || sameBytes(serverPub, identityPub)) return;
        console.warn(
          `[identity-takeover] 다른 설치본이 쓰였다 · 내 체인과 세션을 비운다 · ${userId}`,
        );
        if (sessionStore !== null) await resetOwnSenderState(sessionStore);
      } catch (err) {
        console.warn('[identity-takeover] 서버 키 확인 건너뜀:', (err as Error).message);
      }
    },
    async afterUpload() {
      if (!answered) return;
      await SecureStore.setItemAsync(CHECKED_MARKER_KEY, marker).catch(() => undefined);
    },
  };
}

/**
 * SPK 서명 불일치(400) 복구용 재등록. 이 경로의 재등록도 서버 키를 덮어쓰므로 먼저 확인하고,
 * 불일치 자체가 다른 설치본의 증거라 표시와 상관없이 조회한다.
 */
export async function reRegisterIdentityCheckingTakeover(
  params: Omit<IdentityUploadGuardParams, 'ignoreMarker'>,
  upload: () => Promise<void>,
): Promise<void> {
  const guard = createIdentityUploadGuard({ ...params, ignoreMarker: true });
  await guard.beforeUpload();
  await upload();
  await guard.afterUpload();
}
