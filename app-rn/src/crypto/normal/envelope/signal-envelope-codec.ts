/**
 * SignalEnvelopeCodec · 1:1 Signal Protocol wire codec (PROTOCOL_SPEC § 6 · § 8 · § 12.4).
 *
 * Ratchet + Sealed Sender + Wire codec 을 하나의 encode/decode API 로 묶는
 * 상위 어댑터. 상위 UI 층(send/receive)은 이 클래스만 부르면
 * X3DH → Double Ratchet → InnerEnvelope(one_to_one) → Sealed Sender wrap 이 한 번에 진행된다.
 *
 * Encode 파이프라인 (Alice → Bob):
 *   1. `ratchetSend(session, plaintext)` → { envelope: {header, ciphertext}, sessionNext }
 *   2. Ratchet envelope 를 · InnerEnvelope.one_to_one payload 로 직렬화 (§ 12.4)
 *   3. `recipientLookup(recipientId)` 로 Bob 의 identity_pub (Ed25519, 32B) 조회
 *   4. `identityProvider` 로 자기 identity_pub · 별도 훅으로 · identity_priv 조회
 *   5. `sealSender({...})` → OuterEnvelope 바이트 (첫 바이트 = WIRE_VERSION_V1)
 *   6. Return { wire, sessionNext }
 *
 * Decode 파이프라인 (Bob 수신):
 *   1. `unsealSender(wire, recipientIdentityPriv)` → { cert, innerEnvelopeBytes, ... }
 *   2. (옵션) senderCertValidator · 상위 정책 훅 (senderId 화이트리스트 · TTL 등)
 *   3. `decodeInnerEnvelope(innerEnvelopeBytes)` · one_to_one 존재 확인
 *   4. Ratchet `EncodedMessage` 재조립, `ratchetRecv(session, encoded)` 실행
 *   5. Return { plaintext, sessionNext }
 *
 * Fail-closed 예외 전파:
 *   - encode:
 *     - recipientLookup null → MissingRecipientIdentity
 *     - senderIdentityPrivProvider 없음 → EnvelopeCodecError
 *   - decode:
 *     - recipientPrivProvider 없음 → EnvelopeCodecError
 *     - Sealed Sender 실패 → SealedSenderInvalid (그대로 전파)
 *     - Outer/Inner wire 실패 → InvalidWireFormat (그대로 전파)
 *     - InnerEnvelope kind != one_to_one → InnerEnvelopeKindMismatch
 *     - Ratchet 실패 → DecryptFail · SessionCorrupt (그대로 전파)
 *
 * SessionState immutability:
 *   ratchetSend/ratchetRecv 가 clone 후 새 SessionState 를 반환 · 입력 미변경.
 *   Codec 은 · 그 계약을 · 그대로 relay.
 *
 * IdentityKeyProvider 와 · sealSender 의 · identity_priv 요구 사이의 간극:
 *   Sealed Sender 의 · low-level API (`sealSender` / `unsealSender`) 는 · Alice/Bob
 *   의 Ed25519 priv 를 · 직접 요구한다. Native 환경 (Android Keystore · iOS Keychain) 은
 *   · priv 를 · JS 로 · 노출하지 않는다. Phase 1 M9 refactor:
 *
 *     ✓ 기본 경로 = `identityProvider.sign` / `identityProvider.dh` 를 통해
 *       `sealSenderViaProvider` / `unsealSenderViaProvider` 를 호출.
 *       → Native / Mock 모두 동일 코드 · priv 노출 없음.
 *
 *     ⚠ 하위호환 훅 = `senderIdentityPrivProvider` / `recipientPrivProvider` 가
 *       주입되면 · 기존 raw-priv 경로를 그대로 사용 (Jest 골든 벡터 · legacy 테스트만).
 *       프로덕션 wiring 은 이 훅들을 · 절대 · 주입하지 않는다.
 */

import { randomBytes } from '@/crypto/normal/primitives';
import { ratchetRecv, ratchetSend, type EncodedMessage } from '@/crypto/normal/ratchet';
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
import type { SessionState } from '@/crypto/normal/session-store/session-store';
import {
  decodeInnerEnvelope,
  encodeInnerEnvelope,
  type InnerEnvelope,
  type OneToOnePayload,
} from '@/crypto/normal/wire';

import type { DecodeResult, EncodeResult, EnvelopeCodec } from './envelope-codec';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class EnvelopeCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeCodecError';
  }
}

/** recipientLookup 이 null 을 반환했을 때 · 봉인 대상 identity_pub 을 찾을 수 없음. */
export class MissingRecipientIdentity extends EnvelopeCodecError {
  constructor(recipientId: string) {
    super(`MissingRecipientIdentity: no identity_pub for recipient=${recipientId}`);
    this.name = 'MissingRecipientIdentity';
  }
}

/** decode 시 · InnerEnvelope 가 · 기대한 kind (one_to_one) 이 아닐 때. */
export class InnerEnvelopeKindMismatch extends EnvelopeCodecError {
  constructor(expected: 'one_to_one' | 'group', got: string) {
    super(`InnerEnvelopeKindMismatch: expected ${expected}, got ${got}`);
    this.name = 'InnerEnvelopeKindMismatch';
  }
}

/**
 * decode 시 · 봉인해제된 SenderCert 를 · 상위 정책이 재검사 (선택).
 * Sealed Sender 는 서명 자체는 이미 검증하므로 · 이 훅은 senderId 화이트리스트 · TTL 등에.
 * throw 하면 · decode 는 · 그 예외를 그대로 전파.
 */
export type SenderCertValidator = (cert: {
  senderId: string;
  senderIdentityPub: Uint8Array;
  timestamp: number;
}) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface SignalEnvelopeCodecConfig {
  /** Alice 의 identity provider · identity_pub 조회에 사용. */
  identityProvider: IdentityKeyProvider;
  /** Alice 의 user_id (SenderCert 및 InnerEnvelope 에 포함). */
  senderId: string;
  /**
   * recipient user_id → recipient identity_pub (Ed25519 32B) 조회.
   * `null` 반환 시 · MissingRecipientIdentity throw.
   */
  recipientLookup: (recipientId: string) => Promise<Uint8Array | null>;
  /**
   * ms epoch 반환 · 테스트를 위해 주입.
   */
  now: () => number;
  /**
   * ⚠️ Legacy raw-priv hook · Jest 골든 벡터 · legacy 테스트 전용.
   * 프로덕션은 · 주입 금지 · `identityProvider.sign` 이 · 자동 사용된다.
   * 주입되면 · encode 는 · 이 훅이 반환한 · Ed25519 priv (32B) 로 · SenderCert 를 · 서명.
   */
  senderIdentityPrivProvider?: () => Promise<Uint8Array>;
  /**
   * ⚠️ Legacy raw-priv hook · Jest 골든 벡터 · legacy 테스트 전용.
   * 프로덕션은 · 주입 금지 · `identityProvider.dh` 가 · 자동 사용된다.
   * 주입되면 · decode 는 · 이 훅이 반환한 · Ed25519 priv (32B) 로 · Sealed Sender 복호.
   */
  recipientPrivProvider?: () => Promise<Uint8Array>;
  /** decode 시 · SenderCert 를 · 상위 정책이 재검사 (senderId 화이트리스트 등). */
  senderCertValidator?: SenderCertValidator;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * 16B random message_id (UUID-like) 생성.
 * Sealed Sender OuterEnvelope 의 message_id 필드에 필요.
 */
function makeMessageId(): Uint8Array {
  return randomBytes(16);
}

/**
 * Ratchet EncodedMessage → InnerEnvelope one_to_one payload 로 packing.
 *
 * Phase 1: ekPub, oneTimePrekeyId 는 X3DH 첫 메시지 전용 field 이나 · ratchet
 * 자체는 이 field 를 소비하지 않는다. 여기서는 · ratchet header 만 실어 보낸다.
 * X3DH bootstrap 은 별도 채널로 처리 (session 안에 pending X3DH 정보를 실어
 * codec 이 이 field 를 채우는 확장은 · Phase 1 범위 밖).
 */
function encodedMessageToOneToOne(env: EncodedMessage): OneToOnePayload {
  return {
    dhPub: env.header.dhPub,
    previousCounter: env.header.previousCounter,
    messageNumber: env.header.messageNumber,
    ciphertext: env.ciphertext,
  };
}

function oneToOneToEncodedMessage(p: OneToOnePayload): EncodedMessage {
  return {
    header: {
      dhPub: p.dhPub,
      previousCounter: p.previousCounter,
      messageNumber: p.messageNumber,
    },
    ciphertext: p.ciphertext,
  };
}

// ---------------------------------------------------------------------------
// SignalEnvelopeCodec
// ---------------------------------------------------------------------------

export class SignalEnvelopeCodec implements EnvelopeCodec {
  constructor(private readonly config: SignalEnvelopeCodecConfig) {
    if (typeof config.senderId !== 'string' || config.senderId.length === 0) {
      throw new EnvelopeCodecError('SignalEnvelopeCodec: senderId must be non-empty');
    }
  }

  /**
   * plaintext + 세션 상태 → wire bytes (Sealed Sender OuterEnvelope).
   *
   * conversationId 는 · 1:1 에서 · recipient user_id 로 간주.
   * `recipientLookup(conversationId)` 로 recipient identity_pub 조회.
   */
  async encode(
    conversationId: string,
    plaintext: Uint8Array,
    session: SessionState,
    options?: { messageId?: Uint8Array },
  ): Promise<EncodeResult> {
    if (typeof conversationId !== 'string' || conversationId.length === 0) {
      throw new EnvelopeCodecError('encode: conversationId must be non-empty');
    }
    if (options?.messageId !== undefined && options.messageId.length !== 16) {
      throw new EnvelopeCodecError(
        `encode: messageId must be 16B, got ${options.messageId.length}`,
      );
    }

    // 1. Ratchet send · session 미변경, sessionNext 반환
    const sendResult = await ratchetSend(session, plaintext);

    // 2. InnerEnvelope one_to_one payload 로 packing
    const inner: InnerEnvelope = {
      oneToOne: encodedMessageToOneToOne(sendResult.envelope),
    };
    const innerBytes = encodeInnerEnvelope(inner);

    // 3. recipient identity 조회 · null → MissingRecipientIdentity
    const recipientIdentityPub = await this.config.recipientLookup(conversationId);
    if (recipientIdentityPub === null) {
      throw new MissingRecipientIdentity(conversationId);
    }

    // 4. Alice identity_pub 조회
    const senderIdentityPub = await this.config.identityProvider.identityPub();

    // 5. sealSender: OuterEnvelope wire bytes (첫 바이트 = WIRE_VERSION_V1)
    //    · 기본 경로 = identityProvider.sign 을 통한 Keystore-safe sealSenderViaProvider.
    //    · Legacy 경로 = senderIdentityPrivProvider 훅이 · 주입되면 · 원본 sealSender 그대로.
    const now = this.config.now();
    const messageId = options?.messageId ?? makeMessageId();
    let wire: Uint8Array;
    if (this.config.senderIdentityPrivProvider !== undefined) {
      const senderIdentityPriv = await this.config.senderIdentityPrivProvider();
      const sealInput: SealSenderInput = {
        recipientId: conversationId,
        recipientIdentityPub,
        senderId: this.config.senderId,
        senderIdentityPub,
        senderIdentityPriv,
        innerEnvelopeBytes: innerBytes,
        timestamp: now,
        messageId,
      };
      try {
        wire = sealSender(sealInput);
      } finally {
        // 훅이 반환한 사본은 · 여기서 · zeroize (호출자 원본은 별도).
        senderIdentityPriv.fill(0);
      }
    } else {
      // Keystore-safe 기본 경로 · priv 이 · JS 로 · 나오지 않음.
      const provider = this.config.identityProvider;
      const sealInput: SealSenderViaProviderInput = {
        recipientId: conversationId,
        recipientIdentityPub,
        senderId: this.config.senderId,
        senderIdentityPub,
        senderSign: (msg) => provider.sign(msg),
        innerEnvelopeBytes: innerBytes,
        timestamp: now,
        messageId,
      };
      wire = await sealSenderViaProvider(sealInput);
    }

    return { wire, sessionNext: sendResult.sessionNext, messageId };
  }

  /**
   * wire bytes + 세션 상태 → plaintext.
   *
   * Sealed Sender 실패 (SealedSenderInvalid), Wire 실패 (InvalidWireFormat),
   * Ratchet 실패 (DecryptFail, SessionCorrupt) 는 그대로 propagate.
   */
  async decode(
    conversationId: string,
    wire: Uint8Array,
    session: SessionState,
  ): Promise<DecodeResult> {
    if (typeof conversationId !== 'string' || conversationId.length === 0) {
      throw new EnvelopeCodecError('decode: conversationId must be non-empty');
    }

    // 1. Sealed Sender unwrap · outer wire · sender cert 검증
    //    · 기본 경로 = identityProvider.dh 를 통한 Keystore-safe unsealSenderViaProvider.
    //    · Legacy 경로 = recipientPrivProvider 훅이 · 주입되면 · 원본 unsealSender 그대로.
    let unsealResult;
    if (this.config.recipientPrivProvider !== undefined) {
      const recipientPriv = await this.config.recipientPrivProvider();
      try {
        unsealResult = unsealSender(wire, recipientPriv);
      } finally {
        recipientPriv.fill(0);
      }
    } else {
      const provider = this.config.identityProvider;
      unsealResult = await unsealSenderViaProvider(wire, (peerPub) => provider.dh(peerPub));
    }

    return this.decodeUnsealed(conversationId, unsealResult, session);
  }

  /**
   * 이미 연 Sealed Sender 결과 + 세션 상태 → plaintext. `decode` 의 2~4 단계만 한다.
   *
   * 수신 경로(`normal-message-ws` · `normal-group-ws` 의 SKDM)는 보낸 사람을 알아야
   * 세션을 고를 수 있어서 바깥 봉투를 먼저 연다. 그 결과를 여기에 넘기면 같은 바이트를
   * 다시 열지 않는다 — 바깥 봉투 열기는 신원키 DH 한 번(Android 는 StrongBox 왕복
   * ≈94ms)이라, 다시 열면 메시지마다 그만큼 버린다. 같은 입력 · 같은 함수라 결과는
   * 똑같고, 인증서 서명 · AEAD 검증은 이미 그 열기에서 끝났다.
   *
   * ⚠️ `unsealed` 는 **반드시 같은 wire 를 연 결과**여야 한다. 신원키는 여전히 열 때마다
   * 키 저장소에서 쓰인다 — 여기서 보관하는 키는 없다.
   */
  async decodeUnsealed(
    conversationId: string,
    unsealResult: UnsealResult,
    session: SessionState,
  ): Promise<DecodeResult> {
    if (typeof conversationId !== 'string' || conversationId.length === 0) {
      throw new EnvelopeCodecError('decode: conversationId must be non-empty');
    }

    // 2. 상위 정책 훅 (선택) · sender cert 재검사
    if (this.config.senderCertValidator !== undefined) {
      await this.config.senderCertValidator({
        senderId: unsealResult.cert.senderId,
        senderIdentityPub: unsealResult.cert.senderIdentityPub,
        timestamp: unsealResult.cert.timestamp,
      });
    }

    // 3. InnerEnvelope decode · one_to_one 만 허용
    const inner = decodeInnerEnvelope(unsealResult.innerEnvelopeBytes);
    if (inner.oneToOne === undefined) {
      throw new InnerEnvelopeKindMismatch(
        'one_to_one',
        inner.group !== undefined ? 'group' : 'unknown',
      );
    }

    // 4. Ratchet recv
    const encoded = oneToOneToEncodedMessage(inner.oneToOne);
    const recvResult = await ratchetRecv(session, encoded);

    return {
      plaintext: recvResult.plaintext,
      sessionNext: recvResult.sessionNext,
    };
  }
}
