/**
 * GroupEnvelopeCodec · 그룹 Signal Protocol wire codec (PROTOCOL_SPEC § 7 · § 8 · § 12.4).
 *
 * Sender Keys + Sealed Sender + Wire codec 을 하나의 encode/decode API 로 묶는
 * 상위 어댑터.
 *
 * # Design decision · Option A (fan-out at caller)
 *
 * 그룹 메시지는 · 각 수신자마다 · Sealed Sender ECIES 봉인이 · recipient identity_pub
 * 로 · 다시 · 별도로 · 이뤄져야 한다. 따라서 · `encodeGroup(...)` 이 · 단일 wire 를
 * 리턴하고 · 상위 delivery 층이 · 이 하나의 wire 를 · 모든 recipient 에게 · 그대로 보내는 게
 * · 성립하지 않는다.
 *
 * 세 가지 옵션:
 *   A. encodeGroup 이 · Sender Keys ciphertext + signature 를 · InnerEnvelope bytes 로
 *      · packing 한 · **unsealed** wire (= InnerEnvelope bytes) 를 반환.
 *      caller 는 · 각 recipient 별로 · `sealGroupEnvelopeForRecipient(...)` 를 호출해
 *      · 개별 wire 를 · 생성 · 배송.
 *   B. encodeGroup 이 · recipient 목록을 받아 · 각 recipient 별 `sealed wire` 배열을 반환.
 *      · 한 번 호출로 · fan-out 이 · 완료되지만 · 시그니처가 · 상위 interface (반환 하나)
 *      · 와 맞지 않는다.
 *   C. multi-recipient sealed sender (Signal 최신 규격) · Phase 1 범위 밖.
 *
 * **Option A 채택.**
 *   - 이유 1 · 인터페이스 (`GroupEnvelopeCodec.encodeGroup`) 가 · `{ wire, stateNext }`
 *     · 단일 wire 를 · 반환하도록 FROZEN.
 *   - 이유 2 · fan-out (recipient 목록 · lookup · retry) 은 · delivery 계층 책임 · Codec
 *     이 · 알 필요 없음.
 *   - 이유 3 · Sender Keys ciphertext + signature 는 · 한 번 · 계산 · 이후 · recipient
 *     별 봉인은 · 저렴한 ECIES · 재계산.
 *
 *   따라서 · encodeGroup 은 · InnerEnvelope bytes 를 · wire 로 · 반환 (Sealed Sender 미적용).
 *   상위 caller 는 · `sealGroupEnvelopeForRecipient(wire, recipient, ...)` 를 · 각 member 별로
 *   · 호출해서 · 최종 wire (OuterEnvelope · Sealed Sender wrap 포함) 를 · 얻어 배송.
 *
 *   `decodeGroup` 은 · 봉인해제된 · InnerEnvelope bytes 만 받고 · Sender Keys 만 처리.
 *   Sealed Sender unwrap 은 · caller 가 · `unsealGroupEnvelope(...)` 를 · 미리 실행한다.
 *
 * # Encode 파이프라인 (Alice → Group)
 *
 *   Codec:
 *     1. `groupSend(state, groupId, senderId, plaintext)` → { envelope: {header, ciphertext, signature}, stateNext }
 *     2. InnerEnvelope.group payload 로 packing (§ 12.4)
 *     3. `wire = encodeInnerEnvelope(inner)` 반환 (아직 sealed sender 미적용)
 *
 *   Caller (fan-out):
 *     for each recipient in group members:
 *       sealed = sealGroupEnvelopeForRecipient(wire, recipient, pubLookup, senderConfig, messageId)
 *       deliver(recipient, sealed)
 *
 * # Decode 파이프라인 (Bob 수신)
 *
 *   Caller:
 *     unsealed = unsealGroupEnvelope(sealedWire, recipientPrivProvider)
 *     → InnerEnvelope bytes + sender cert
 *
 *   Codec:
 *     1. decodeInnerEnvelope(bytes) · group 존재 확인
 *     2. groupRecv(state, groupEncodedMessage) → { plaintext, stateNext }
 *
 * # Errors
 *   - UnknownSender · SignatureInvalid · Replay · DecryptFail (sender-keys) 그대로 전파
 *   - InvalidWireFormat (wire) 그대로 전파
 *   - SealedSenderInvalid (sealed-sender · helper 안) 그대로 전파
 *   - InnerEnvelopeKindMismatch (group 이 아님) · 자체 에러
 *   - MissingRecipientIdentity · helper 안
 *   - senderId 가 · InnerEnvelope.group.senderId 와 · SenderCert.senderId 가 · 다르면
 *     · SenderIdMismatch (자체 에러) throw · fail-closed
 */

import { randomBytes } from '@/crypto/normal/primitives';
import { groupRecv, groupSend, type GroupEncodedMessage } from '@/crypto/normal/sender-keys';
import {
  sealSender,
  sealSenderViaProvider,
  unsealSender,
  unsealSenderViaProvider,
  type SealSenderInput,
  type SealSenderViaProviderInput,
  type UnsealResult,
} from '@/crypto/normal/sealed-sender';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import type { SenderChainState } from '@/crypto/normal/session-store/session-store';
import {
  decodeInnerEnvelope,
  encodeInnerEnvelope,
  type GroupPayload,
  type InnerEnvelope,
} from '@/crypto/normal/wire';

import type { GroupEnvelopeCodec as IGroupEnvelopeCodec } from './envelope-codec';
import {
  EnvelopeCodecError,
  InnerEnvelopeKindMismatch,
  MissingRecipientIdentity,
} from './signal-envelope-codec';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * decode 시 · SenderCert 안 senderId 와 · InnerEnvelope.group.senderId 가 다르면 발생.
 * (Sealed Sender wrap 층과 · Sender Keys ciphertext 안 senderId 가 · 다른 사람으로
 * · 위조된 경우 · fail-closed.)
 */
export class SenderIdMismatch extends EnvelopeCodecError {
  constructor(certSenderId: string, payloadSenderId: string) {
    super(
      `SenderIdMismatch: sender_cert.sender_id=${certSenderId} · payload.sender_id=${payloadSenderId}`,
    );
    this.name = 'SenderIdMismatch';
  }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface GroupEnvelopeCodecConfig {
  /** Alice 의 identity provider (senderCert 서명 조회에 사용 · helper). */
  identityProvider: IdentityKeyProvider;
  /** Alice 의 user_id (SenderCert 및 InnerEnvelope 에 포함). */
  senderId: string;
  /**
   * recipient user_id → recipient identity_pub (Ed25519 32B) 조회 helper.
   * `null` 반환 시 · MissingRecipientIdentity throw.
   */
  recipientLookup: (recipientId: string) => Promise<Uint8Array | null>;
  /** ms epoch 반환 · 테스트를 위해 주입. */
  now: () => number;
  /**
   * encode fan-out helper 를 위해 · Alice 자기 자신의 Ed25519 priv (32B) 를 · 반환.
   * SealSender API 가 · identityPriv 를 · 직접 요구.
   */
  senderIdentityPrivProvider?: () => Promise<Uint8Array>;
  /**
   * decode helper 를 위해 · recipient 자기 자신의 Ed25519 priv (32B) 를 · 반환.
   */
  recipientPrivProvider?: () => Promise<Uint8Array>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMessageId(): Uint8Array {
  return randomBytes(16);
}

function groupEnvelopeToPayload(env: GroupEncodedMessage): GroupPayload {
  return {
    groupId: env.header.groupId,
    senderId: env.header.senderId,
    messageNumber: env.header.messageNumber,
    ciphertext: env.ciphertext,
    signature: env.signature,
  };
}

function groupPayloadToEnvelope(p: GroupPayload): GroupEncodedMessage {
  return {
    header: {
      groupId: p.groupId,
      senderId: p.senderId,
      messageNumber: p.messageNumber,
    },
    ciphertext: p.ciphertext,
    signature: p.signature,
  };
}

// ---------------------------------------------------------------------------
// GroupEnvelopeCodec
// ---------------------------------------------------------------------------

export class GroupEnvelopeCodec implements IGroupEnvelopeCodec {
  constructor(private readonly config: GroupEnvelopeCodecConfig) {
    if (typeof config.senderId !== 'string' || config.senderId.length === 0) {
      throw new EnvelopeCodecError('GroupEnvelopeCodec: senderId must be non-empty');
    }
  }

  /**
   * `wire` 는 · Sealed Sender wrap **없는** InnerEnvelope 바이트.
   * fan-out 은 · caller 가 · `sealGroupEnvelopeForRecipient(...)` 로 처리.
   */
  async encodeGroup(
    groupId: string,
    plaintext: Uint8Array,
    state: SenderChainState,
  ): Promise<{ wire: Uint8Array; stateNext: SenderChainState }> {
    if (typeof groupId !== 'string' || groupId.length === 0) {
      throw new EnvelopeCodecError('encodeGroup: groupId must be non-empty');
    }

    // 1. Sender Keys · group send · state 미변경, stateNext 반환
    const sendResult = await groupSend(state, groupId, this.config.senderId, plaintext);

    // 2. InnerEnvelope.group 로 packing
    const inner: InnerEnvelope = {
      group: groupEnvelopeToPayload(sendResult.envelope),
    };
    const innerBytes = encodeInnerEnvelope(inner);

    return { wire: innerBytes, stateNext: sendResult.stateNext };
  }

  /**
   * `wire` 는 · Sealed Sender 언랩 후의 · InnerEnvelope bytes.
   * caller 가 미리 `unsealGroupEnvelope(...)` 로 언랩해 두어야 한다.
   *
   * senderId 파라미터는 · sender chain 조회에 사용 (state.otherChains.get(senderId)).
   * InnerEnvelope.group.senderId 와 · 일치해야 함 · 아니면 SenderIdMismatch.
   */
  async decodeGroup(
    groupId: string,
    senderId: string,
    wire: Uint8Array,
    state: SenderChainState,
  ): Promise<{ plaintext: Uint8Array; stateNext: SenderChainState }> {
    if (typeof groupId !== 'string' || groupId.length === 0) {
      throw new EnvelopeCodecError('decodeGroup: groupId must be non-empty');
    }
    if (typeof senderId !== 'string' || senderId.length === 0) {
      throw new EnvelopeCodecError('decodeGroup: senderId must be non-empty');
    }

    // 1. InnerEnvelope decode · group 만 허용
    const inner = decodeInnerEnvelope(wire);
    if (inner.group === undefined) {
      throw new InnerEnvelopeKindMismatch(
        'group',
        inner.oneToOne !== undefined ? 'one_to_one' : 'unknown',
      );
    }

    // 2. groupId · senderId 일치 검증 (payload vs caller 지정)
    if (inner.group.groupId !== groupId) {
      throw new EnvelopeCodecError(
        `decodeGroup: groupId mismatch (payload=${inner.group.groupId}, expected=${groupId})`,
      );
    }
    if (inner.group.senderId !== senderId) {
      throw new SenderIdMismatch(senderId, inner.group.senderId);
    }

    // 3. Sender Keys recv (Signature verify · Replay 방어 · KDF forward)
    const encoded = groupPayloadToEnvelope(inner.group);
    const recvResult = await groupRecv(state, encoded);

    return {
      plaintext: recvResult.plaintext,
      stateNext: recvResult.stateNext,
    };
  }
}

// ---------------------------------------------------------------------------
// Fan-out / seal helpers (Option A)
// ---------------------------------------------------------------------------

export interface SealGroupEnvelopeForRecipientInput {
  /** encodeGroup 이 반환한 · InnerEnvelope bytes (Sealed Sender 미적용). */
  innerEnvelopeBytes: Uint8Array;
  /** 이 fan-out 사본의 recipient user_id. */
  recipientId: string;
  /** 이 recipient 의 identity_pub (Ed25519 32B). */
  recipientIdentityPub: Uint8Array;
  /** OuterEnvelope 의 timestamp (ms epoch) — 모든 fan-out 사본에서 동일하게 사용 권장. */
  timestamp: number;
  /** OuterEnvelope 의 message_id (16B UUID) — 모든 fan-out 사본에서 · 동일하게 사용. */
  messageId: Uint8Array;
  /** Alice user_id (SenderCert 안). */
  senderId: string;
  /** Alice Ed25519 pub. */
  senderIdentityPub: Uint8Array;
  /** Alice Ed25519 priv · SenderCert 서명 · legacy raw-priv 경로 (Jest 전용). */
  senderIdentityPriv: Uint8Array;
  /** optional delivery token. */
  deliveryToken?: Uint8Array;
}

/** Provider-based fan-out input · Keystore-safe (priv is never in JS). */
export interface SealGroupEnvelopeForRecipientViaProviderInput {
  innerEnvelopeBytes: Uint8Array;
  recipientId: string;
  recipientIdentityPub: Uint8Array;
  timestamp: number;
  messageId: Uint8Array;
  senderId: string;
  senderIdentityPub: Uint8Array;
  /** Signs the SenderCert canonical body · usually `identityProvider.sign.bind(identityProvider)`. */
  senderSign: (message: Uint8Array) => Promise<Uint8Array>;
  deliveryToken?: Uint8Array;
}

/**
 * encodeGroup 이 반환한 · InnerEnvelope bytes 를 · 특정 recipient 를 위해 · Sealed Sender
 * 로 봉인 · OuterEnvelope wire bytes 를 · 반환.
 *
 * fan-out 시 · 모든 recipient 에게 · 동일한 messageId · timestamp 를 · 사용하는 것을 권장
 * (서버가 · 다른 사본을 · 같은 message 로 · 인식할 수 있도록).
 */
export function sealGroupEnvelopeForRecipient(
  input: SealGroupEnvelopeForRecipientInput,
): Uint8Array {
  const sealInput: SealSenderInput = {
    recipientId: input.recipientId,
    recipientIdentityPub: input.recipientIdentityPub,
    senderId: input.senderId,
    senderIdentityPub: input.senderIdentityPub,
    senderIdentityPriv: input.senderIdentityPriv,
    innerEnvelopeBytes: input.innerEnvelopeBytes,
    timestamp: input.timestamp,
    messageId: input.messageId,
  };
  if (input.deliveryToken !== undefined) {
    sealInput.deliveryToken = input.deliveryToken;
  }
  return sealSender(sealInput);
}

/** Provider-based fan-out · Keystore-safe (priv never in JS). */
export async function sealGroupEnvelopeForRecipientViaProvider(
  input: SealGroupEnvelopeForRecipientViaProviderInput,
): Promise<Uint8Array> {
  const sealInput: SealSenderViaProviderInput = {
    recipientId: input.recipientId,
    recipientIdentityPub: input.recipientIdentityPub,
    senderId: input.senderId,
    senderIdentityPub: input.senderIdentityPub,
    senderSign: input.senderSign,
    innerEnvelopeBytes: input.innerEnvelopeBytes,
    timestamp: input.timestamp,
    messageId: input.messageId,
  };
  if (input.deliveryToken !== undefined) {
    sealInput.deliveryToken = input.deliveryToken;
  }
  return sealSenderViaProvider(sealInput);
}

/**
 * 편의 함수 · GroupEnvelopeCodecConfig 를 · 사용해 · fan-out sealed wire 생성.
 * (recipientId → identity_pub lookup · senderPriv 훅 · timestamp · messageId 자동 준비)
 *
 * 반환값은 · 개별 recipient 를 위해 · Sealed Sender 로 봉인된 · OuterEnvelope wire bytes.
 */
export async function sealGroupEnvelopeForRecipientViaConfig(
  innerEnvelopeBytes: Uint8Array,
  recipientId: string,
  config: GroupEnvelopeCodecConfig,
  options?: { messageId?: Uint8Array; timestamp?: number; deliveryToken?: Uint8Array },
): Promise<Uint8Array> {
  const recipientIdentityPub = await config.recipientLookup(recipientId);
  if (recipientIdentityPub === null) {
    throw new MissingRecipientIdentity(recipientId);
  }
  const senderIdentityPub = await config.identityProvider.identityPub();
  const timestamp = options?.timestamp ?? config.now();
  const messageId = options?.messageId ?? makeMessageId();

  // Legacy raw-priv path · Jest-only.
  if (config.senderIdentityPrivProvider !== undefined) {
    const senderIdentityPriv = await config.senderIdentityPrivProvider();
    try {
      const seal: SealGroupEnvelopeForRecipientInput = {
        innerEnvelopeBytes,
        recipientId,
        recipientIdentityPub,
        timestamp,
        messageId,
        senderId: config.senderId,
        senderIdentityPub,
        senderIdentityPriv,
      };
      if (options?.deliveryToken !== undefined) {
        seal.deliveryToken = options.deliveryToken;
      }
      return sealGroupEnvelopeForRecipient(seal);
    } finally {
      senderIdentityPriv.fill(0);
    }
  }

  // Keystore-safe default · via identityProvider.sign.
  const provider = config.identityProvider;
  const seal: SealGroupEnvelopeForRecipientViaProviderInput = {
    innerEnvelopeBytes,
    recipientId,
    recipientIdentityPub,
    timestamp,
    messageId,
    senderId: config.senderId,
    senderIdentityPub,
    senderSign: (msg) => provider.sign(msg),
  };
  if (options?.deliveryToken !== undefined) {
    seal.deliveryToken = options.deliveryToken;
  }
  return sealGroupEnvelopeForRecipientViaProvider(seal);
}

/**
 * Sealed Sender wrap 된 · 그룹 wire 를 · recipient 자기 priv 로 언랩.
 * decode 전 · 반드시 · 이 함수를 · 먼저 호출.
 *
 * Legacy raw-priv path · Jest-only.
 */
export async function unsealGroupEnvelope(
  wire: Uint8Array,
  recipientPrivProvider: () => Promise<Uint8Array>,
): Promise<UnsealResult> {
  const priv = await recipientPrivProvider();
  try {
    return unsealSender(wire, priv);
  } finally {
    priv.fill(0);
  }
}

/**
 * Provider-based unseal · Keystore-safe (priv is never in JS).
 * `dh(peerPub)` MUST implement `x25519(recipient_ed_to_x_priv, peerPub)` —
 * exactly the operation exposed by BinuIdentity native module's `computeDh`.
 */
export async function unsealGroupEnvelopeViaProvider(
  wire: Uint8Array,
  dh: (peerPub: Uint8Array) => Promise<Uint8Array>,
): Promise<UnsealResult> {
  return unsealSenderViaProvider(wire, dh);
}
