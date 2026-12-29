/**
 * Normal group lifecycle client · Phase 1 M9 B3 (PROTOCOL_SPEC § 7.2 · § 7.5 · § 13.3)
 *
 * Sender Keys 그룹 lifecycle 을 · 클라이언트에서 · orchestrate:
 *   • createNormalGroup  — 그룹 생성 → owner 자기 chain 초기화 → 초기 멤버들에게
 *                          · Sender Key seed 배포 (1:1 Signal 세션 · Sealed Sender).
 *   • inviteNormalGroupMember — 새 멤버에게 · 자기 현재 chain seed 만 배포
 *                                (기존 chain · unchanged · § 7.5 초대 규율).
 *   • leaveNormalGroup   — 자기 나감. 로컬 상태 · 메타 · 삭제. 자기 sender chain 도 삭제.
 *   • rekeyOnPeerLeft    — 다른 멤버가 · 나갔다는 · WS 이벤트 도착 시 ·
 *                          자기 own chain 을 · fresh 로 rotate · 남은 멤버들에게 · 재배포.
 *
 * ⚠️ crypto/normal 은 FROZEN — 이 파일이 · lifecycle helper 를 · 조합할 뿐 ·
 * crypto 규약을 · 다시 정의하지 않는다.
 *
 * fan-out 봉투 조립:
 *   `encodeSenderKeyDistribution(distribution)` → plaintext bytes.
 *   각 recipient 마다 · 1:1 SignalEnvelopeCodec.encode(recipientId, plaintext, session1v1)
 *   → OuterEnvelope wire bytes (Sealed Sender wrap 포함).
 *   base64 로 · POST /groups/sender_key_dist 에 · envelopes 배열로 · 실린다.
 *
 * 1:1 Signal 세션 확보 규율:
 *   B2 (`normal-session-bootstrap.ts`) 와 · 동일 — 세션 없으면 · X3DH init
 *   (prekey bundle 조회 + `initiateOutboundSession` + `encodeFirstEnvelope`).
 *   Distribution 은 · 텍스트 메시지와 · 동일한 · 1:1 파이프라인을 · 그대로 사용.
 *
 * Zeroize 규율:
 *   plaintext distribution 바이트 · senderIdentityPriv 사본 · 사용 후 fill(0).
 *   Sender chain seed 자체 (`chainKey`, `signingPriv`) 는 · sender-keys lifecycle
 *   내부에서 · 이미 · 안전히 관리 (crypto/normal 규율).
 */

import { isKAuthorGroupId } from '@/crypto/group/group-identity';
import { ed25519 } from '@noble/curves/ed25519.js';

import { postGkekWrap } from '@/api/schemas/group-author-key';
import { toBase64 } from '@/crypto/encoding';
import { SignalEnvelopeCodec } from '@/crypto/normal/envelope';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import {
  createGroup,
  encodeSenderKeyDistribution,
  envelopeBytesToBase64,
  initOwnSenderChain,
  inviteMember,
  leaveGroup,
  type SenderKeyDistribution,
  type SenderKeyDistributionEnvelope,
} from '@/crypto/normal/sender-keys';
import { copyOtherChain } from '@/crypto/normal/session-store/serialization';
import type { SenderChainState, SessionStore } from '@/crypto/normal/session-store/session-store';
import { getGroupSecretModuleClient } from '@/features/module/option-b/group-secret-module-provider';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { SecretModuleRequestError } from '@/features/module/option-b/types';
import { fetchModuleIdentityPub } from '@/features/module/option-b/module-identity-api';

import { fetchPrekeyBundle, fetchIdentityPub } from './normal-message-api';
import { encodeFirstEnvelope, initiateOutboundSession } from './normal-session-bootstrap';
import {
  fetchGroupMembers,
  postCreateGroup,
  postInviteMember,
  postLeaveGroup,
  postSenderKeyDist,
} from './normal-group-api';
import { withPeerSession, withSenderChain } from './crypto-state-lock';
import { createGroupState, getGroupState, updateGroupState } from './group-api';
import {
  deleteGroupMasterKey,
  getGroupMasterKey,
  getGroupOwnerPriv,
  saveGroupMasterKey,
  saveGroupOwnerPriv,
} from './group-master-key-store';
import {
  encodeGroupMasterKeyPayload,
  postMasterKeyDist,
  type MasterKeyDistEnvelope,
} from './group-master-key-dist';
import {
  generateGroupMasterKey,
  generateOwnerKeyPair,
  sealGroupState,
  signGroupState,
  unsealGroupState,
  type GroupStatePayload,
} from './group-state-crypto';

/**
 * Distribution 봉투 조립에 필요한 · 크립토 재료 (B2 훅과 · 동일 shape).
 * `useNormalGroup` · 상위 caller 가 · 크립토 store 에서 · 조립해 · 넘긴다.
 */
export interface NormalGroupLifecycleCryptoDeps {
  currentUserId: string;
  identityProvider: IdentityKeyProvider;
  identityPub: Uint8Array;
  sessionStore: SessionStore;
  prekeyStore: PrekeyStore;
  /**
   * 나 자신의 Ed25519 identity_priv 반환 (Sealed Sender wrap 필요).
   * Mock 환경 (Jest): 사본 반환 · caller 가 · zeroize.
   * Native 환경 (Keystore): 미제공 → distribution 실패 (throw).
   */
  senderIdentityPrivProvider?: () => Promise<Uint8Array>;
  /** 상대 identity_pub 조회 훅 (fetchIdentityPub 를 · 캐시로 감쌈). */
  identityLookup?: (userId: string) => Promise<Uint8Array | null>;
  now: () => number;
}

/**
 * `SenderKeyDistribution` 을 · 특정 recipient 를 위해 · 1:1 세션으로 · 봉인 →
 * `SenderKeyDistributionEnvelope` 로 · 반환. 필요 시 · X3DH init 을 · 자동 수행.
 */
export function sealSenderKeyDistributionFor(
  recipientId: string,
  distribution: SenderKeyDistribution,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<SenderKeyDistributionEnvelope> {
  // 이 상대와의 1:1 세션을 읽고-고치고-쓰는 구간 (`crypto-state-lock.ts`). 같은 상대와의
  // 채팅 송수신과 겹치면 한쪽이 다른 쪽 저장을 덮어 카운터가 뒤로 돌아간다.
  return withPeerSession(deps.sessionStore, recipientId, () =>
    sealSenderKeyDistributionUnlocked(recipientId, distribution, deps),
  );
}

async function sealSenderKeyDistributionUnlocked(
  recipientId: string,
  distribution: SenderKeyDistribution,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<SenderKeyDistributionEnvelope> {
  const plaintext = encodeSenderKeyDistribution(distribution);
  const lookup = deps.identityLookup ?? fetchIdentityPub;

  try {
    // 1. 1:1 session 조회 · 없으면 · X3DH init + first envelope.
    let session = await deps.sessionStore.loadSession(recipientId);
    // 다른 설치본이 쓰인 뒤면 옛 세션으로 봉인한 SKDM 을 상대가 못 연다 — 새로 맺는다.
    if (session?.reinitOnNextSend === true) session = null;
    if (session === null) {
      const bundle = await fetchPrekeyBundle(recipientId);
      if (bundle === null) {
        throw new Error(
          `sealSenderKeyDistributionFor: peer ${recipientId} prekey bundle unavailable`,
        );
      }
      const boot = await initiateOutboundSession({
        bundle,
        identityProvider: deps.identityProvider,
        identityPub: deps.identityPub,
      });
      const recipientPub = (await lookup(recipientId)) ?? bundle.identityPub;

      // Legacy raw-priv (Jest) vs Keystore-safe provider path.
      let first;
      if (deps.senderIdentityPrivProvider !== undefined) {
        const senderPriv = await deps.senderIdentityPrivProvider();
        try {
          first = await encodeFirstEnvelope({
            session: boot.session,
            plaintext,
            ekPub: boot.ekPub,
            usedOneTimePrekeyId: boot.usedOneTimePrekeyId,
            senderId: deps.currentUserId,
            senderIdentityPub: deps.identityPub,
            senderIdentityPriv: senderPriv,
            recipientId,
            recipientIdentityPub: recipientPub,
            timestamp: deps.now(),
          });
        } finally {
          senderPriv.fill(0);
        }
      } else {
        first = await encodeFirstEnvelope({
          session: boot.session,
          plaintext,
          ekPub: boot.ekPub,
          usedOneTimePrekeyId: boot.usedOneTimePrekeyId,
          senderId: deps.currentUserId,
          senderIdentityPub: deps.identityPub,
          senderIdentityProvider: deps.identityProvider,
          recipientId,
          recipientIdentityPub: recipientPub,
          timestamp: deps.now(),
        });
      }
      await deps.sessionStore.saveSession(recipientId, first.sessionNext);
      return {
        recipientId,
        envelope: envelopeBytesToBase64(first.wire),
      };
    }

    // 2. 이후 봉투는 · SignalEnvelopeCodec 그대로.
    //    Codec 은 · senderIdentityPrivProvider 있으면 · 그 경로 · 없으면 · identityProvider.sign.
    const codec = new SignalEnvelopeCodec({
      identityProvider: deps.identityProvider,
      senderId: deps.currentUserId,
      recipientLookup: lookup,
      now: deps.now,
      ...(deps.senderIdentityPrivProvider !== undefined && {
        senderIdentityPrivProvider: deps.senderIdentityPrivProvider,
      }),
    });
    const enc = await codec.encode(recipientId, plaintext, session);
    await deps.sessionStore.saveSession(recipientId, enc.sessionNext);
    return {
      recipientId,
      envelope: envelopeBytesToBase64(enc.wire),
    };
  } finally {
    plaintext.fill(0);
  }
}

export interface CreateNormalGroupInput {
  /** UI 표시 이름 (nullable). 봉인 GroupState blob 안에만 · 존재 · 서버는 알지 못한다. */
  name?: string;
  /** 초대할 · 초기 멤버 user_id 배열 (자기 제외). */
  memberIds: string[];
  /**
   * P2-B Step 2 이후 · **필수**. caller (UI · 예 · new-group 화면) 가 · 이미
   * · 발급한 · conversation_id 를 · 그대로 · 봉인 GroupState 의 · id 로 · 재사용.
   * 서버는 · id 형식 (`^(g|sg)_[0-9a-f]{8,62}$`) 만 · 검증.
   */
  groupId: string;
}

export interface CreateNormalGroupResult {
  groupId: string;
  ownerState: SenderChainState;
  /**
   * 모든 · master key + SKDM 봉투가 · 성공 배포된 · recipient user_id 목록.
   * SKDM 이 · 실패하면 · WS · `UnknownGroup` 자동 · 재요청으로 · 자연 복구.
   */
  delivered: string[];
  /** 봉인 단계에서 빠진 recipient 와 그 사유. 비어 있으면 전원 성공. */
  failed: KeyDistributionFailure[];
}

/**
 * 키 배포가 **특정 recipient 한 명분만** 실패했을 때의 사유.
 *
 * ⚠️ 왜 타입까지 만들었나 (2026-08-16 운영 실측):
 * 예전에는 이 실패들이 전부 빈 `catch {}` 로 사라졌다. 방장 화면에는
 * `delivered=1/2` 라는 숫자만 남았고, **빠진 한 명이 누구인지도 왜인지도**
 * 코드상 복원이 불가능했다. 실제 원인은 그 사람의 서버 prekey 번들이 404
 * 였던 것이고(재로그인 중 재업로드 유실), 그 사람 폰에서는 비밀 그룹 발신이
 * `MissingGroupState` 로 죽는데 어느 화면에도 연결 고리가 없었다.
 */
export interface KeyDistributionFailure {
  recipientId: string;
  reason: string;
  /**
   * 상대 서버 prekey 번들이 없어 **봉투를 만들 수조차 없었다**. 이 경우는
   * 재시도해도 낫지 않는다 — 상대 앱이 prekey 를 다시 올려야 한다.
   */
  missingPrekeyBundle: boolean;
}

/** 실패 하나를 분류 + 로깅하고 구조화해 돌려준다. 절대 조용히 넘기지 않는다. */
function recordDistributionFailure(
  what: string,
  groupId: string,
  recipientId: string,
  err: unknown,
): KeyDistributionFailure {
  const reason = err instanceof Error ? err.message : String(err);
  const missingPrekeyBundle = reason.includes('prekey bundle unavailable');
  console.warn(
    `[normal-group-lifecycle] ${what} 봉인 실패 · group=${groupId} · recipient=${recipientId} · ` +
      (missingPrekeyBundle
        ? '상대의 서버 prekey 번들이 없다(404) — 그 사람 앱이 prekey 를 다시 올려야 하고, ' +
          '그때까지 그 사람은 이 방에서 발신도 수신도 못 한다'
        : reason),
  );
  return { recipientId, reason, missingPrekeyBundle };
}

/**
 * 그룹 owner 로서 · 새 그룹을 생성 · P2-B Step 2 (봉인 GroupState) 통합.
 *
 * 절차:
 *   1. Owner Ed25519 keypair + group master key (32B) 생성. priv 는 SecureStore.
 *   2. 초기 GroupStatePayload 조립 · master key 로 봉인 · owner priv 로 서명.
 *   3. `POST /groups/create` · 서버 · pinned pub 저장 + blob signature verify.
 *   4. 각 초기 · 멤버에게 · X3DH 1:1 로 · master key 배포 (`sealSenderKeyDistributionFor`
 *      · 재사용 · plaintext 만 · master key payload).
 *   5. `POST /groups/{gid}/master_key_dist` · fanout.
 *   6. 기존 · Sender Chain (SKDM) 배포:
 *      6a. `createGroup` 로 · owner chain 초기화 · saveSenderChain.
 *      6b. 각 멤버에게 · SKDM 봉투 · fan-out (POST /groups/sender_key_dist).
 *
 * 부분 실패:
 *   3 실패 → 즉시 throw (그룹 존재 안 함 · 정합성 · 무결).
 *   4-5 · master key 배포 · 부분 실패 · 해당 recipient 는 · 다음 · master key
 *     · 재배포 · 시점까지 · state · 못 열음 (자동 · 재시도 스텝은 · 후속).
 *   6 · SKDM 배포 · 실패 · 이미 · 기존 · UnknownGroup · 재요청 · 자동 복구 경로
 *     · 존재 (변경 없음).
 */
export async function createNormalGroup(
  input: CreateNormalGroupInput,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<CreateNormalGroupResult> {
  const { groupId } = input;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new Error('createNormalGroup: groupId is required after P2-B Step 2');
  }
  const memberIds = input.memberIds.filter(
    (id) => typeof id === 'string' && id.length > 0 && id !== deps.currentUserId,
  );

  // 1. Owner keypair + master key.
  const ownerKp = generateOwnerKeyPair();
  const masterKey = generateGroupMasterKey();

  try {
    // 2. 봉인 GroupState payload.
    const includingSelf = [...memberIds];
    if (!includingSelf.includes(deps.currentUserId)) includingSelf.push(deps.currentUserId);
    const now = new Date(deps.now()).toISOString();
    const payload: GroupStatePayload = {
      version: 1,
      ownerId: deps.currentUserId,
      members: includingSelf,
      name: input.name ?? null,
      description: null,
      imageRef: null,
      epoch: 1,
      updatedAt: now,
    };
    const sealed = sealGroupState(payload, masterKey, ownerKp.pub);
    const signature = signGroupState(sealed.encryptedBlob, ownerKp.priv);

    // 3. 서버 create. 성공 시 로컬 · SecureStore 에 · master key + owner priv 저장.
    await createGroupState({
      id: groupId,
      roomType: 'group',
      pinnedOwnerPubKey: ownerKp.pub,
      encryptedStateBlob: sealed.encryptedBlob,
      stateSignature: signature,
    });
    await saveGroupOwnerPriv(groupId, ownerKp.priv);
    await saveGroupMasterKey(groupId, masterKey);

    // 4-5. 각 · member 에게 · master key 배포 (best-effort).
    const failed: KeyDistributionFailure[] = [];
    if (memberIds.length > 0) {
      const mk = await _sealMasterKeyForMembers(groupId, masterKey, memberIds, deps);
      failed.push(...mk.failures);
      if (mk.envelopes.length > 0) {
        await postMasterKeyDist(groupId, mk.envelopes);
      }
    }

    // 6. 기존 · SKDM (Sender Chain seed) 배포. lifecycle 계약 · 그대로 · 유지.
    //    postCreateGroup 은 · P2-B Step 2 이후 · no-op stub · 상위 계약 · 보존용.
    await postCreateGroup({
      ownerId: deps.currentUserId,
      initialMembers: memberIds,
      groupId,
    });
    const { ownerState, ownerDistribution } = createGroup({
      ownerId: deps.currentUserId,
      memberIds,
      groupId,
    });
    await deps.sessionStore.saveSenderChain(groupId, ownerState);

    const skdmEnvelopes: SenderKeyDistributionEnvelope[] = [];
    for (const memberId of memberIds) {
      try {
        const env = await sealSenderKeyDistributionFor(memberId, ownerDistribution, deps);
        skdmEnvelopes.push(env);
      } catch (err) {
        // 부분 실패 · 그 recipient 는 · UnknownGroup 자동 복구로 · 다음 · 재요청.
        // ⚠️ 단, prekey 번들 404 는 자동 복구로 낫지 않는다 — 상대가 prekey 를
        // 다시 올리기 전에는 몇 번을 재시도해도 같은 자리에서 실패한다.
        failed.push(recordDistributionFailure('SKDM', groupId, memberId, err));
      }
    }
    let delivered: string[] = [];
    if (skdmEnvelopes.length > 0) {
      const result = await postSenderKeyDist(groupId, skdmEnvelopes);
      delivered = result.delivered;
    }

    // Path 2a-create · sg_ · 방장 · 초기 멤버 · GKEK · fanout (2026-08-05 · Gap A 수정).
    // createNormalGroup · 자체 · SKDM · master_key · 배포는 · 위에서 · 완결. sg_ 그룹은
    // · 추가로 · owner · module · GKEK · mint · idempotent + 각 · 초기 · 멤버 · module
    // · identity_pub · 로 · wrapGkekForPeer · 후 · postGkekWrap · relay.
    //
    // 이 · 없이는 · 초기 · 멤버 · 첫 · sg_ · 진입 시 · GKEK · 없어서 · Alice K_author
    // · unwrap · 실패 · 잠금. hydration · 층 · owner · mintGkek · idempotent · 은 · 방장
    // · 자기 module · slot · 확보만 · 담당 · 멤버 · 배포 · 별도 필요.
    if (isKAuthorGroupId(groupId) && memberIds.length > 0) {
      try {
        const moduleClient = getGroupSecretModuleClient();
        // 3.5.a · GKEK · idempotent · mint · (hydration · 도 · mint · 하지만 · 이 시점
        // · 이후 · wrap · 이 · 반드시 · 필요하므로 · 여기서 · 명시적 mint).
        try {
          await moduleClient.mintGkek(groupId);
        } catch (err) {
          if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.warn(
                `[P2-E create] mintGkek · module not wired · gid=${groupId} · GKEK 배포 skip`,
              );
            }
          } else {
            console.warn(`[P2-E create] mintGkek · FAILED · gid=${groupId} ·`, err);
          }
          // mint 실패 · wrap 도 실패 확정 · GKEK 배포 skip. hydration · 재시도 · 자연 복구.
          throw err;
        }

        // 3.5.b · 초기 · 멤버 · 각각 · wrap + relay (best-effort · 실패 · 시 · 그 멤버만 skip).
        for (const memberId of memberIds) {
          try {
            const peerModulePub = await fetchModuleIdentityPub(memberId);
            if (peerModulePub === null) {
              if (typeof __DEV__ !== 'undefined' && __DEV__) {
                console.warn(
                  `[P2-E create] peer module_pub · 미등록 · gid=${groupId} member=${memberId} · GKEK 배포 skip`,
                );
              }
              continue;
            }
            if (peerModulePub.length !== 32) {
              console.warn(
                `[P2-E create] peer module_pub · 길이 오류 · got=${peerModulePub.length} · skip`,
              );
              continue;
            }
            const peerX25519Pub = ed25519.utils.toMontgomery(peerModulePub);
            const wrappedGkek = await moduleClient.wrapGkekForPeer(groupId, peerX25519Pub);
            await postGkekWrap(groupId, {
              recipient_id: memberId,
              wrapped_gkek_base64: toBase64(wrappedGkek),
            });
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.log(
                `[P2-E create] GKEK · wrap+relay · success · gid=${groupId} member=${memberId}`,
              );
            }
          } catch (err) {
            console.warn(
              `[P2-E create] GKEK · wrap+relay · FAILED (per-member · non-fatal) · gid=${groupId} member=${memberId} ·`,
              err,
            );
          }
        }
      } catch (err) {
        // mintGkek · 실패는 이미 위에서 · try 안에서 · rethrow · 여기서 · 다시 · catch · 최종
        // · fanout · fatal · 하지 · 않음 (SKDM + master_key · 이미 · 성공 · 방 · 유효 · hydration
        // · 재시도 · 로 · 자연 복구).
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn(`[P2-E create] GKEK · fanout · outer · FAILED · gid=${groupId} ·`, err);
        }
      }
    }

    if (failed.length > 0) {
      console.warn(
        `[normal-group-lifecycle] 그룹 생성 · 키 배포 부분 실패 · group=${groupId} · ` +
          `성공=${delivered.length}/${memberIds.length} · ` +
          `실패=[${failed.map((f) => f.recipientId).join(', ')}]`,
      );
    }
    return { groupId, ownerState, delivered, failed };
  } finally {
    // priv/master key 사본 zeroize · SecureStore 에 · 이미 · 저장됐고 · 반환 값
    // 에는 · 실리지 · 않는다.
    ownerKp.priv.fill(0);
    masterKey.fill(0);
  }
}

/**
 * 각 recipient 에게 · master key 를 · X3DH 1:1 로 · 개별 봉인. SKDM 배포와 ·
 * 완전히 · 같은 · 1:1 파이프라인을 · 재사용 (plaintext 만 다름 · payload =
 * · master key blob).
 */
async function _sealMasterKeyForMembers(
  groupId: string,
  masterKey: Uint8Array,
  memberIds: string[],
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<{ envelopes: MasterKeyDistEnvelope[]; failures: KeyDistributionFailure[] }> {
  const envelopes: MasterKeyDistEnvelope[] = [];
  const failures: KeyDistributionFailure[] = [];
  for (const memberId of memberIds) {
    try {
      const env = await _sealMasterKeyFor(memberId, groupId, masterKey, deps);
      envelopes.push(env);
    } catch (err) {
      // 특정 recipient 실패는 · 그 recipient 만 · skip · 사유는 반드시 남긴다.
      failures.push(recordDistributionFailure('마스터키', groupId, memberId, err));
    }
  }
  return { envelopes, failures };
}

/**
 * 단일 recipient 를 위한 · master key 봉투. SKDM 봉인 helper 를 · 재사용하되 ·
 * distribution 이 아니라 · master key payload 를 · 넣는다.
 *
 * 구현 재사용을 위해 · `sealSenderKeyDistributionFor` 의 · shape (recipient +
 * plaintext → OuterEnvelope) 만 · 그대로 · 흉내내고 · plaintext 를 · master
 * key payload 로 · 만든다.
 */
async function _sealMasterKeyFor(
  recipientId: string,
  groupId: string,
  masterKey: Uint8Array,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<MasterKeyDistEnvelope> {
  // sealSenderKeyDistributionFor 를 · 그대로 · 쓰지 못하는 이유 · plaintext 를
  // · distribution 이 아니라 · master key payload 로 · 넣어야 함. 대신 · 1:1
  // · session 로직은 · sender key dist 함수의 · 세션 파트를 · 그대로 · 참조.
  // 여기서는 · 동일 · 1:1 파이프라인을 · 다시 · 조립하지 않고 · plaintext ·
  // 만 · 감싼 · 헬퍼 · distribution 을 · 만들어 · 재사용한다.
  const payload = encodeGroupMasterKeyPayload(groupId, masterKey);
  try {
    const wrapped = await _sealPlaintextFor(recipientId, payload, deps);
    return { recipientId, envelope: wrapped };
  } finally {
    payload.fill(0);
  }
}

/**
 * plaintext bytes → OuterEnvelope wire (X3DH 1:1 · Sealed Sender). SKDM · master
 * key 배포 · 공용. lifecycle 재사용 · 로직은 · `sealSenderKeyDistributionFor` 와
 * · 동일하지만 · 반환 값이 · 봉투 자체 · bytes (base64 아님) 이라 · 별도 · 헬퍼.
 */
function _sealPlaintextFor(
  recipientId: string,
  plaintext: Uint8Array,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<Uint8Array> {
  // 1:1 세션 구간 — `sealSenderKeyDistributionFor` 와 같은 열쇠.
  return withPeerSession(deps.sessionStore, recipientId, () =>
    _sealPlaintextForUnlocked(recipientId, plaintext, deps),
  );
}

async function _sealPlaintextForUnlocked(
  recipientId: string,
  plaintext: Uint8Array,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<Uint8Array> {
  const lookup = deps.identityLookup ?? fetchIdentityPub;

  let session = await deps.sessionStore.loadSession(recipientId);
  // 위 SKDM 봉인과 같은 이유다.
  if (session?.reinitOnNextSend === true) session = null;
  if (session === null) {
    const bundle = await fetchPrekeyBundle(recipientId);
    if (bundle === null) {
      throw new Error(`_sealPlaintextFor: peer ${recipientId} prekey bundle unavailable`);
    }
    const boot = await initiateOutboundSession({
      bundle,
      identityProvider: deps.identityProvider,
      identityPub: deps.identityPub,
    });
    const recipientPub = (await lookup(recipientId)) ?? bundle.identityPub;

    let first;
    if (deps.senderIdentityPrivProvider !== undefined) {
      const senderPriv = await deps.senderIdentityPrivProvider();
      try {
        first = await encodeFirstEnvelope({
          session: boot.session,
          plaintext,
          ekPub: boot.ekPub,
          usedOneTimePrekeyId: boot.usedOneTimePrekeyId,
          senderId: deps.currentUserId,
          senderIdentityPub: deps.identityPub,
          senderIdentityPriv: senderPriv,
          recipientId,
          recipientIdentityPub: recipientPub,
          timestamp: deps.now(),
        });
      } finally {
        senderPriv.fill(0);
      }
    } else {
      first = await encodeFirstEnvelope({
        session: boot.session,
        plaintext,
        ekPub: boot.ekPub,
        usedOneTimePrekeyId: boot.usedOneTimePrekeyId,
        senderId: deps.currentUserId,
        senderIdentityPub: deps.identityPub,
        senderIdentityProvider: deps.identityProvider,
        recipientId,
        recipientIdentityPub: recipientPub,
        timestamp: deps.now(),
      });
    }
    await deps.sessionStore.saveSession(recipientId, first.sessionNext);
    return first.wire;
  }

  const codec = new SignalEnvelopeCodec({
    identityProvider: deps.identityProvider,
    senderId: deps.currentUserId,
    recipientLookup: lookup,
    now: deps.now,
    ...(deps.senderIdentityPrivProvider !== undefined && {
      senderIdentityPrivProvider: deps.senderIdentityPrivProvider,
    }),
  });
  const enc = await codec.encode(recipientId, plaintext, session);
  await deps.sessionStore.saveSession(recipientId, enc.sessionNext);
  return enc.wire;
}

export interface InviteNormalGroupMemberInput {
  groupId: string;
  inviteeId: string;
  /**
   * 서버 멤버 추가(① `POST /groups/invite`)는 이미 끝났고 **키 배포만** 다시 하려는
   * 재시도. 키 배포에서 실패한 초대를 사용자가 다시 누른 경우에 쓴다 — 이 플래그가
   * 없으면 같은 사람을 서버에 한 번 더 초대하게 되고, 서버 쪽 멤버 추가 이벤트가
   * 두 번 나가 다른 참가자 화면에 "누가 들어왔다" 가 중복으로 뜬다.
   */
  keyDistributionOnly?: boolean;
}

export interface InviteNormalGroupMemberResult {
  /** sender key 배포 봉투가 실제로 큐에 들어간 recipient 목록. */
  delivered: string[];
  /** 이번 호출이 ① 서버 멤버 추가를 실제로 수행했는지 (키 배포 재시도면 false). */
  serverInvited: boolean;
}

/**
 * 초대가 **어느 단계에서** 실패했는지. 이게 갈려야 사용자에게 할 말이 갈린다.
 *
 *   • `not-ready`        — 서버를 부르기 **전에** 막혔다(내 sender chain 이 없다).
 *                          서버 상태는 그대로 · 그 사람은 방에 안 들어갔다.
 *   • `server-invite`    — ① `POST /groups/invite` 자체가 실패. 역시 안 들어갔다.
 *   • `key-distribution` — ①은 성공했고 ②봉인/③배포에서 실패. **그 사람은 이미
 *                          서버 방 멤버**인데 키가 없다. "초대 실패" 라고 말하면
 *                          사용자는 안 들어갔다고 믿는데 실제로는 "방엔 있고 키는
 *                          없는 유령 멤버" 가 남는다 — 여기를 뭉개면 안 된다.
 */
export type NormalGroupInviteStage = 'not-ready' | 'server-invite' | 'key-distribution';

/**
 * 초대 실패를 단계와 함께 나르는 에러.
 *
 * `message` 는 원인 그대로 둔다(로그·기존 테스트가 그 문구를 본다). 화면에 그대로
 * 띄우라는 뜻이 아니다 — UI 는 `stage` 로 문구를 고르고, 원문은 개발자용으로만 쓴다.
 */
export class NormalGroupInviteError extends Error {
  readonly stage: NormalGroupInviteStage;
  readonly groupId: string;
  readonly inviteeId: string;
  /** 원인 예외 원문 (개발자용 · Alert 에 그대로 노출하지 마라). */
  readonly underlying: unknown;

  constructor(
    stage: NormalGroupInviteStage,
    groupId: string,
    inviteeId: string,
    underlying: unknown,
  ) {
    super(underlying instanceof Error ? underlying.message : String(underlying));
    this.name = 'NormalGroupInviteError';
    this.stage = stage;
    this.groupId = groupId;
    this.inviteeId = inviteeId;
    this.underlying = underlying;
  }
}

/**
 * 기존 그룹에 · 새 참가자 초대 · P2-B Step 2 (봉인 GroupState) 통합.
 *
 * 절차:
 *   0. 자기 sender chain 로드 · 없으면 · 그룹에 참여 안 함 → `not-ready` 로 fail.
 *   ①. 서버 멤버 추가:
 *      • Owner 폰 (owner priv + master key 보유) — 기존 봉인 state fetch · unseal
 *        · members 추가 · epoch++ · seal · sign · PUT. 이어서 `postInviteMember`
 *        (상위 계약 보존 · 서버 라우터 no-op stub).
 *      • Owner 아님 — 봉인 state 는 owner 만 update 할 수 있으므로 건너뛰고
 *        `postInviteMember` 만 부른다 (서버가 idempotent 하게 멤버 목록 갱신).
 *   ②③. 키 배포:
 *      • Owner 폰 — invitee 에게 master key 배포 (X3DH 1:1 · master_key_dist).
 *      • 공통 — `inviteMember` 로 자기 chain distribution → SKDM 배포.
 *      • sg_ — GKEK wrap + relay (best-effort · 실패 non-fatal).
 *
 * ⚠️ 0. 을 **①보다 먼저** 두는 것은 의도다. 순서를 바꾸면 그룹 멤버도 아닌 사람이
 * 초대를 눌렀을 때 서버에는 초대가 들어가고 키는 절대 못 가는, 되돌릴 방법 없는
 * 유령 멤버가 생긴다. 서버를 건드리기 전에 막을 수 있는 것은 먼저 막는다.
 *
 * ⚠️ 초대는 · 자기 · own chain 은 · 미변경 (§ 7.5 규율). 초대 이전 · 자기 발송
 * 메시지는 · 재전송 · 대상이 아니다.
 *
 * ⚠️ 이 함수는 **로컬 group meta 를 건드리지 않는다.** fan-out 대상(store 의
 * `memberIds`) 갱신은 훅 계층(`use-normal-group.ts` 의 `inviteMember` 래퍼)이 한다 —
 * `createNormalGroupAndPersist` 가 store 를 갱신하는 계층과 같은 자리다. 이 파일은
 * REST + crypto orchestration 만 하고 zustand 싱글턴을 import 하지 않는다(그래야
 * DAO 를 bind 하지 않은 테스트에서도 그대로 돌고, 비밀 그룹 훅도 같은 함수를 쓴다).
 */
export async function inviteNormalGroupMember(
  input: InviteNormalGroupMemberInput,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<InviteNormalGroupMemberResult> {
  const { groupId, inviteeId } = input;
  const keyDistributionOnly = input.keyDistributionOnly === true;

  // 0. 서버를 건드리기 전 · 되돌릴 수 없는 상태를 만들지 않도록 · 선검사.
  const state = await deps.sessionStore.loadSenderChain(groupId);
  if (state === null) {
    throw new NormalGroupInviteError(
      'not-ready',
      groupId,
      inviteeId,
      new Error(`inviteNormalGroupMember: no sender chain for group ${groupId} (not a member?)`),
    );
  }

  // Owner 재료 로드 (P2-B). 세 경우로 갈린다:
  //   • ownerPriv + masterKey 둘 다 있음 — owner 폰. 봉인 state update + master
  //     key 배포까지 전부 수행.
  //   • masterKey 만 있음 — **방장이 아닌 멤버 폰** (2026-10-21). 일반 단톡은 멤버
  //     누구나, 비밀 단톡은 부방장이 초대할 수 있다(권한은 서버가 `POST /members` 에서
  //     본다). 봉인 state 는 방장 키로만 서명되므로 여기서는 건너뛰고, 방장 기기가 초대
  //     알림을 받는 순간 대신 채운다(`addMemberToGroupState`). 서버 멤버 추가 ·
  //     마스터키 · SKDM 은 이 폰이 직접 보낸다 — 마스터키는 이 폰에도 있다.
  //   • 둘 다 없음 — 이 폰에 P2-B 재료가 없는 방 (구식 방 · 테스트 환경). 봉인
  //     state 유지 관리는 건너뛰고 서버 초대 + SKDM 만 수행.
  // SecureStore 자체를 못 읽으면 어느 쪽도 증명할 수 없다 — 재료 없음으로 취급.
  let ownerPriv: Uint8Array | null = null;
  let masterKey: Uint8Array | null = null;
  try {
    ownerPriv = await getGroupOwnerPriv(groupId);
    masterKey = await getGroupMasterKey(groupId);
  } catch {
    if (ownerPriv !== null) ownerPriv.fill(0);
    ownerPriv = null;
    masterKey = null;
  }
  if (ownerPriv !== null && masterKey === null) {
    // Owner priv 는 있는데 master key 가 없다 — owner state 가 깨졌다. 서버를
    // 건드리기 전이므로 not-ready 로 끊는다 (그 사람은 방에 안 들어갔다).
    ownerPriv.fill(0);
    throw new NormalGroupInviteError(
      'not-ready',
      groupId,
      inviteeId,
      new Error(`inviteNormalGroupMember: no master key for ${groupId} (owner state broken)`),
    );
  }
  try {
    // ①. 서버 멤버 추가. 재시도(keyDistributionOnly)면 건너뛴다 — 이미 멤버다.
    if (!keyDistributionOnly) {
      try {
        if (ownerPriv !== null && masterKey !== null) {
          // Owner — 기존 봉인 state 에 invitee 를 추가해 PUT (P2-B Step 2).
          const server = await getGroupState(groupId);
          if (server === null) {
            throw new Error(`inviteNormalGroupMember: group ${groupId} not found on server`);
          }
          const priorPayload = unsealGroupState(
            server.encryptedStateBlob,
            masterKey,
            server.pinnedOwnerPubKey,
          );
          if (priorPayload === null) {
            throw new Error(`inviteNormalGroupMember: unseal failed (bad master key?)`);
          }
          if (priorPayload.members.includes(inviteeId)) {
            // 이미 · 멤버 · state 는 · 그대로 · 아래 키 배포만 재실행 (idempotent).
          } else {
            const nextMembers = [...priorPayload.members, inviteeId];
            const nextPayload: GroupStatePayload = {
              ...priorPayload,
              members: nextMembers,
              epoch: priorPayload.epoch + 1,
              updatedAt: new Date(deps.now()).toISOString(),
            };
            const sealed = sealGroupState(nextPayload, masterKey, server.pinnedOwnerPubKey);
            const sig = signGroupState(sealed.encryptedBlob, ownerPriv);
            await updateGroupState({
              groupId,
              encryptedStateBlob: sealed.encryptedBlob,
              stateSignature: sig,
            });
          }
        }

        // 서버 방 멤버 등록 (`POST /conversations/{id}/members`).
        //
        // ⚠️ 이 호출은 오래 **no-op stub** 이었다. 봉인 GroupState 가 멤버의 정본인
        // 것은 맞지만 **채팅 목록은 그 정본을 안 본다** — `GET /conversations` 는
        // 서버 RoomMember 행으로 만들어진다. 그래서 초대받은 사람은 마스터키와
        // SKDM 을 다 받고도 방이 목록에 안 떴다(2026-08-19 실기기 확인).
        //
        // 서버가 idempotent 하다(이미 멤버면 건너뛴다) — 재초대에도 언제나 부른다.
        await postInviteMember(groupId, inviteeId);
      } catch (err) {
        throw new NormalGroupInviteError('server-invite', groupId, inviteeId, err);
      }
    }

    // ②③. 여기서부터의 실패는 "서버 방엔 들어갔는데 키가 없다" 다.
    try {
      // Master key 배포 · invitee 1명 (owner 폰 전용 · 멤버 폰은 배포할 키가 없고
      // invitee 는 owner 의 다음 재배포 · hydration 경로로 받는다).
      if (masterKey !== null) {
        const mk = await _sealMasterKeyForMembers(groupId, masterKey, [inviteeId], deps);
        if (mk.envelopes.length > 0) {
          await postMasterKeyDist(groupId, mk.envelopes);
        }
        // 실패 사유는 `_sealMasterKeyForMembers` 안에서 이미 로깅됐다. 여기서는
        // 초대 자체를 막지 않는다 — SKDM 봉인이 아래에서 다시 시도되고, 그쪽이
        // 같은 이유로 실패하면 NormalGroupInviteError 로 상위에 올라간다.
      }

      const { distribution } = inviteMember({
        state,
        callerId: deps.currentUserId,
        newMemberId: inviteeId,
        groupId,
      });
      const env = await sealSenderKeyDistributionFor(inviteeId, distribution, deps);
      const result = await postSenderKeyDist(groupId, [env]);

      // Path 2a (2026-08-05) · 비밀 그룹 · sg_ · 초대 · GKEK · wrap + relay push.
      // 방장 · module · WRAP_GKEK_FOR_PEER (0x51) · 초대자 · module identity_pub (Ed25519 →
      // X25519 birational) · 로 · 봉인. 서버 · relay · `POST /groups/{gid}/gkek_wrap`.
      // 참여자 · WSS · `group_gkek_wrap_offered` · 수신 · installGkek · (use-group-kauthor-hydration).
      //
      // best-effort · 실패해도 · Signal transport · SKDM 은 · 이미 성공. 참여자는 · 다음
      // · 방장 재-mount · 또는 · 초대 재시도 · 시 · 자연 · 복구 (mintGkek · idempotent).
      if (isKAuthorGroupId(groupId)) {
        try {
          const peerModulePub = await fetchModuleIdentityPub(inviteeId);
          if (peerModulePub === null) {
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.warn(
                `[P2-E invite] peer module_identity_pub · 미등록 · gid=${groupId} invitee=${inviteeId} · GKEK 배포 skip`,
              );
            }
          } else if (peerModulePub.length !== 32) {
            console.warn(
              `[P2-E invite] peer module_pub · 길이 오류 · got=${peerModulePub.length} · skip`,
            );
          } else {
            // Ed25519 pub → X25519 pub · 표준 birational · RFC 7748 · @noble/curves.
            const peerX25519Pub = ed25519.utils.toMontgomery(peerModulePub);
            const moduleClient = getGroupSecretModuleClient();
            const wrappedGkek = await moduleClient.wrapGkekForPeer(groupId, peerX25519Pub);
            await postGkekWrap(groupId, {
              recipient_id: inviteeId,
              wrapped_gkek_base64: toBase64(wrappedGkek),
            });
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.log(
                `[P2-E invite] GKEK · wrap + relay · success · gid=${groupId} invitee=${inviteeId}`,
              );
            }
          }
        } catch (err) {
          if (err instanceof SecretModuleRequestError && err.kind === 'not_connected') {
            if (typeof __DEV__ !== 'undefined' && __DEV__) {
              console.warn(
                `[P2-E invite] GKEK · module not wired · gid=${groupId} invitee=${inviteeId}`,
              );
            }
          } else {
            console.warn(
              `[P2-E invite] GKEK · wrap+relay · FAILED (non-fatal) · gid=${groupId} invitee=${inviteeId} ·`,
              err,
            );
          }
        }
      }

      // delivered 가 비어 있어도 throw 하지 않는다 — 부분 성공은 부분 성공대로
      // 상위에 그대로 드러내고(호출부가 `delivered` 를 본다), 서버 멤버 추가라는
      // 사실은 지워지지 않아야 한다.
      return { delivered: result.delivered, serverInvited: !keyDistributionOnly };
    } catch (err) {
      throw new NormalGroupInviteError('key-distribution', groupId, inviteeId, err);
    }
  } finally {
    if (ownerPriv !== null) ownerPriv.fill(0);
    if (masterKey !== null) masterKey.fill(0);
  }
}

export interface LeaveNormalGroupInput {
  groupId: string;
}

/**
 * 나 자신이 · 방을 · 떠남 · P2-B Step 2 (봉인 GroupState) 통합.
 *
 * 절차:
 *   1. Owner priv 확인. Owner 인 경우 · 봉인 state 를 · self remove 하여 · PUT
 *      · (남은 · 멤버들이 · 여전히 · 봉인 · blob 열 수 있어야 · 함 · master key
 *      · 그대로 · 유지 · 이후 · P2-B 후속 · rotate 스텝에서 · 강퇴/이양 시 · master
 *      · key rotation).
 *   2. 로컬 · sender chain · master key · owner priv 삭제 (fail-closed · zeroize).
 *   3. 상위 계약 · 보존 · postLeaveGroup no-op stub.
 *
 * 남은 참가자 · SKDM rekey 는 · WS · member_left · 이벤트로 · 각자 · 처리
 * (`rekeyOnPeerLeft`). 방 폭파 (owner 가 · 전원 제거) 는 · 상위 UI · 별도 · 액션.
 */
export async function leaveNormalGroup(
  input: LeaveNormalGroupInput,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<void> {
  const { groupId } = input;
  const ownerPriv = await getGroupOwnerPriv(groupId);
  const masterKey = await getGroupMasterKey(groupId);

  try {
    if (ownerPriv !== null && masterKey !== null) {
      // Owner · 자기 · state 에서 · self 제거 · PUT. 실패해도 · 로컬 · 정리는 진행.
      try {
        const server = await getGroupState(groupId);
        if (server !== null) {
          const priorPayload = unsealGroupState(
            server.encryptedStateBlob,
            masterKey,
            server.pinnedOwnerPubKey,
          );
          if (priorPayload !== null && priorPayload.members.includes(deps.currentUserId)) {
            const nextMembers = priorPayload.members.filter((id) => id !== deps.currentUserId);
            const nextPayload: GroupStatePayload = {
              ...priorPayload,
              members: nextMembers,
              epoch: priorPayload.epoch + 1,
              updatedAt: new Date(deps.now()).toISOString(),
            };
            const sealed = sealGroupState(nextPayload, masterKey, server.pinnedOwnerPubKey);
            const sig = signGroupState(sealed.encryptedBlob, ownerPriv);
            await updateGroupState({
              groupId,
              encryptedStateBlob: sealed.encryptedBlob,
              stateSignature: sig,
            });
          }
        }
      } catch {
        // best-effort · 서버 · 실패해도 · 로컬 정리는 · 계속.
      }
    }
  } finally {
    if (ownerPriv !== null) ownerPriv.fill(0);
    if (masterKey !== null) masterKey.fill(0);
  }

  await postLeaveGroup(groupId);
  await deps.sessionStore.deleteSenderChain(groupId);
  await deleteGroupMasterKey(groupId);

  // Path 4 (2026-08-05) · 비밀 그룹 · sg_ · destroyGkek + destroyGroupKAuthor + 캐시 flush.
  // 방 · 완전 · 이탈 · 이후 · module NVS · GKEK · K_author · 유지 이유 없음 · zeroize.
  // 세션 스토어 · RAM cache · flushGroup · 32B 사본 · 즉시 · zeroize (다음 · re-join 시
  // · WSS · hydration · 새로 · 채워짐). destroyGkek/destroyGroupKAuthor · idempotent.
  if (isKAuthorGroupId(groupId)) {
    try {
      const moduleClient = getGroupSecretModuleClient();
      // K_author · GKEK · 두 · zeroize · 서로 · 독립 · 각각 · try (하나 실패해도 · 다른
      // · 하나는 · 계속). module not_connected · 조용히 skip (다음 · 재부착 · 시나리오는
      // · leave · 재실행 없음 · slot · module 소유자만 zeroize 가능 · 이 폰 · 자기 module).
      try {
        await moduleClient.destroyGroupKAuthor(groupId);
      } catch (err) {
        if (!(err instanceof SecretModuleRequestError && err.kind === 'not_connected')) {
          console.warn(`[P2-E leave] destroyGroupKAuthor · non-fatal · gid=${groupId} ·`, err);
        }
      }
      try {
        await moduleClient.destroyGkek(groupId);
      } catch (err) {
        if (!(err instanceof SecretModuleRequestError && err.kind === 'not_connected')) {
          console.warn(`[P2-E leave] destroyGkek · non-fatal · gid=${groupId} ·`, err);
        }
      }
    } catch {
      // getGroupSecretModuleClient · 자체 · 실패 · 극히 · 드묾. best-effort.
    }
    // 세션 스토어 RAM cache · 32B 사본 · zeroize · Map 항목 · 제거.
    try {
      useGroupKAuthorSessionStore.getState().flushGroup(groupId);
    } catch (err) {
      console.warn(`[P2-E leave] flushGroup · non-fatal · gid=${groupId} ·`, err);
    }
  }
}

export interface RekeyOnPeerLeftInput {
  groupId: string;
  leavingMemberId: string;
}

export interface RekeyOnPeerLeftResult {
  newState: SenderChainState;
  /** 새 seed 를 · 성공 배포한 · recipient user_id 목록. */
  delivered: string[];
  /** rekey 후 · 남은 멤버 목록 (자기 포함). */
  remainingMemberIds: string[];
}

/**
 * 다른 멤버가 · 방을 · 떠났다는 · WS `member_left` 이벤트 도착 시 · 남은 참가자
 * 각자 · 실행. 절차 (§ 7.5):
 *   1. 자기 own state 로드 · 없으면 · no-op (더 이상 · 멤버가 아님).
 *   2. 서버로부터 · 남은 · 최신 멤버 목록 fetch (GET /groups/{id}/members).
 *   3. `leaveGroup(...)` → 새 own chain · leaver drop · new distribution.
 *   4. saveSenderChain · new state.
 *   5. 남은 각 멤버에게 · 새 distribution 봉인 → POST /groups/sender_key_dist.
 *
 * ⚠️ 이 함수는 · 남은 참가자 · 자기 로컬 rekey 만 담당. 서버 상태 자체는 ·
 * `POST /groups/leave` 를 · 떠난 사람이 · 이미 호출해 · 갱신됨.
 */
export async function rekeyOnPeerLeft(
  input: RekeyOnPeerLeftInput,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<RekeyOnPeerLeftResult | null> {
  // 체인을 읽고-고치고-쓰는 구간 (`crypto-state-lock.ts`) — 같은 그룹의 수신 복호 · 내
  // 발신과 겹치면 한쪽이 다른 쪽 저장을 덮는다. 봉인(아래)은 1:1 세션 구간이라 밖에서 한다.
  const rekeyed = await withSenderChain(deps.sessionStore, input.groupId, async () => {
    const state = await deps.sessionStore.loadSenderChain(input.groupId);
    if (state === null) return null; // not a member anymore

    const members = await fetchGroupMembers(input.groupId);
    const remainingMemberIds = members.filter(
      (id) => id !== input.leavingMemberId && id !== deps.currentUserId,
    );

    const { newState, newDistribution } = leaveGroup({
      state,
      callerId: deps.currentUserId,
      leavingMemberId: input.leavingMemberId,
      remainingMemberIds,
      groupId: input.groupId,
    });

    await deps.sessionStore.saveSenderChain(input.groupId, newState);
    return { newState, remainingMemberIds, newDistribution };
  });
  if (rekeyed === null) return null;
  const { newState, remainingMemberIds, newDistribution } = rekeyed;

  const envelopes: SenderKeyDistributionEnvelope[] = [];
  for (const memberId of remainingMemberIds) {
    try {
      const env = await sealSenderKeyDistributionFor(memberId, newDistribution, deps);
      envelopes.push(env);
    } catch {
      // best-effort · 실패 recipient 는 · 상위에서 · retry 결정.
    }
  }

  let delivered: string[] = [];
  if (envelopes.length > 0) {
    const result = await postSenderKeyDist(input.groupId, envelopes);
    delivered = result.delivered;
  }

  // 자기 포함 · 남은 멤버 목록을 · store 로 · 갱신할 수 있도록 · 반환.
  const includingSelf = [...remainingMemberIds];
  if (!includingSelf.includes(deps.currentUserId)) includingSelf.push(deps.currentUserId);
  return { newState, delivered, remainingMemberIds: includingSelf };
}

export interface JoinNormalGroupInput {
  groupId: string;
  /** 다른 멤버 user_id (자기 제외 · 자기 포함되면 · 자동 필터). */
  otherMemberIds: string[];
}

export interface JoinNormalGroupResult {
  newState: SenderChainState;
  /** 자기 chain seed 를 · 성공 배포한 · recipient user_id 목록. */
  delivered: string[];
}

/**
 * 초대만 받은 (owner 아님) 참가자가 · 자기 · own Sender Chain 을 · 처음 · 만들고
 * · 다른 멤버들에게 · 배포. `sessionStore.loadSenderChain(groupId)` 가 · 이미 ·
 * · non-null 이지만 · `ownChain.chainKey.length === 0` (owner 배포 수신만 됨) 인
 * · 경우에 · 호출한다. 절차:
 *
 *   1. 기존 · state (otherChains 유지) 로드. null 이면 · empty state 로 시작
 *      (owner 배포가 · 아직 · 안 도착한 · 상태에서도 · 이 함수는 · 자기 chain 을
 *      · 만들어 두는 · 것으로 · 동작 · 이후 · 배포 수신 시 · otherChains 채워짐).
 *   2. `initOwnSenderChain()` 로 · 새 own chain (chainKey + Ed25519 keypair).
 *   3. 새 state 저장 (otherChains 는 · 그대로 · deep-copy 유지).
 *   4. distribution = { groupId, senderId=self, chainKey, signingPub, messageNumber=0 }.
 *   5. 각 · other member 에게 · 봉인 → `POST /groups/sender_key_dist`.
 *
 * ⚠️ 이 함수는 · 서버 · POST /groups/create · POST /groups/invite 를 · 부르지
 *   않는다 · 서버 상태 (멤버 목록) 는 · 이미 · owner 가 · invite 로 · 갱신했음.
 */
export async function joinNormalGroup(
  input: JoinNormalGroupInput,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<JoinNormalGroupResult> {
  const others = input.otherMemberIds.filter(
    (id) => typeof id === 'string' && id.length > 0 && id !== deps.currentUserId,
  );

  // 1~3 · 체인을 읽고-고치고-쓰는 구간 (`crypto-state-lock.ts`).
  const { own, newState } = await withSenderChain(deps.sessionStore, input.groupId, async () => {
    // 1. 기존 state (otherChains) 유지.
    const prior = await deps.sessionStore.loadSenderChain(input.groupId);
    const otherChains: SenderChainState['otherChains'] = new Map();
    if (prior !== null) {
      for (const [memberId, chain] of prior.otherChains.entries()) {
        // 보관 키까지 옮긴다 (2026-11-11 · `copyOtherChain`).
        otherChains.set(memberId, copyOtherChain(chain));
      }
    }

    // 2. Mint own chain.
    const minted = initOwnSenderChain();
    const newState: SenderChainState = {
      ownChain: {
        chainKey: new Uint8Array(minted.chainKey),
        signingPriv: new Uint8Array(minted.signingPriv),
        signingPub: new Uint8Array(minted.signingPub),
        messageNumber: minted.messageNumber,
      },
      otherChains,
    };

    // 3. Persist first · 배포 실패해도 · state 는 · forward.
    await deps.sessionStore.saveSenderChain(input.groupId, newState);
    return { own: minted, newState };
  });

  const distribution: SenderKeyDistribution = {
    groupId: input.groupId,
    senderId: deps.currentUserId,
    chainKey: new Uint8Array(own.chainKey),
    signingPub: new Uint8Array(own.signingPub),
    messageNumber: own.messageNumber,
  };

  // Scratch buffers 는 · 새 state / distribution 이 · copy 를 · 이미 · 갖고 있음.
  own.chainKey.fill(0);
  own.signingPriv.fill(0);
  own.signingPub.fill(0);

  // 5. 배포 fan-out (best-effort · 실패한 recipient 는 · 다음 send 실패에서 재시도).
  const envelopes: SenderKeyDistributionEnvelope[] = [];
  for (const memberId of others) {
    try {
      const env = await sealSenderKeyDistributionFor(memberId, distribution, deps);
      envelopes.push(env);
    } catch {
      // best-effort
    }
  }

  let delivered: string[] = [];
  if (envelopes.length > 0) {
    const result = await postSenderKeyDist(input.groupId, envelopes);
    delivered = result.delivered;
  }
  return { newState, delivered };
}

/**
 * 현재 own Sender Chain 상태를 그대로 지정 멤버들에게 배포한다 (chain 재생성 없음).
 *
 * ## 왜 필요
 *
 * Signal Sender Keys 는 SKDM 을 **그 체인으로 첫 메시지를 보내기 전에** 배포해야
 * 한다. 늦게 배포하면 SKDM 의 `messageNumber` 가 이미 진행된 값이라 수신자가
 * 그보다 앞선 메시지를 복호할 수 없다 — chain key 는 되돌릴 수 없기 때문이다
 * (forward secrecy). 실기기에서 정확히 이 증상이었다:
 *
 *   보류 재처리 실패 · 'Replay: header.messageNumber=0 < chain.messageNumber=1'
 *
 * 초대받은 쪽이 방에 들어갈 때 멤버 목록이 비어 있어 SKDM 이 아무에게도 안 나갔고,
 * 부트스트랩은 완료로 표시했다. 그 뒤 상대가 재요청해서야 배포됐는데 그때는 이미
 * 체인이 1 로 진행된 뒤라 **첫 답장만 영영 안 보였다** (두 번째부터는 정상).
 *
 * `joinNormalGroup` 과 달리 체인을 새로 만들지 않으므로 발신 직전에 호출해도
 * 안전하다. 이미 SKDM 을 받은 멤버가 다시 받아도 무해하다 (같은 상태 재설치).
 *
 * @returns 서버가 배포에 성공한 recipient 목록 + 봉인에서 빠진 recipient 와 사유
 */
export async function distributeSenderKeyToMembers(
  groupId: string,
  memberIds: string[],
  state: SenderChainState,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<{ delivered: string[]; failed: KeyDistributionFailure[] }> {
  const others = memberIds.filter(
    (id) => typeof id === 'string' && id.length > 0 && id !== deps.currentUserId,
  );
  if (others.length === 0) return { delivered: [], failed: [] };

  const distribution: SenderKeyDistribution = {
    groupId,
    senderId: deps.currentUserId,
    chainKey: new Uint8Array(state.ownChain.chainKey),
    signingPub: new Uint8Array(state.ownChain.signingPub),
    messageNumber: state.ownChain.messageNumber,
  };

  const envelopes: SenderKeyDistributionEnvelope[] = [];
  const failed: KeyDistributionFailure[] = [];
  for (const memberId of others) {
    try {
      envelopes.push(await sealSenderKeyDistributionFor(memberId, distribution, deps));
    } catch (err) {
      // best-effort · 실패한 recipient 는 다음 발신에서 재시도된다.
      // 단 prekey 번들 404 는 재시도로 낫지 않으므로 사유를 반드시 올려보낸다.
      failed.push(recordDistributionFailure('SKDM', groupId, memberId, err));
    }
  }
  if (envelopes.length === 0) return { delivered: [], failed };
  const result = await postSenderKeyDist(groupId, envelopes);
  return { delivered: result.delivered, failed };
}
