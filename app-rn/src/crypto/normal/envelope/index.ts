/**
 * `crypto/normal/envelope` · 진입점
 *
 * Signal Envelope Codec (§ 14.3). Ratchet + Sender Keys + Sealed Sender + Wire
 * codec 을 · 상위 UI 층 (send/receive) 에서 · 하나로 쓰는 · encode/decode API.
 */

// ── Public interfaces (§ 14.3 · FROZEN) ─────────────────────────────────────
export type {
  DecodeResult,
  EncodeResult,
  EnvelopeCodec,
  GroupEnvelopeCodec as GroupEnvelopeCodecInterface,
} from './envelope-codec';

// ── 1:1 Signal Envelope Codec ───────────────────────────────────────────────
export {
  EnvelopeCodecError,
  InnerEnvelopeKindMismatch,
  MissingRecipientIdentity,
  SignalEnvelopeCodec,
} from './signal-envelope-codec';
export type { SenderCertValidator, SignalEnvelopeCodecConfig } from './signal-envelope-codec';

// ── Group Envelope Codec ────────────────────────────────────────────────────
export {
  GroupEnvelopeCodec,
  SenderIdMismatch,
  sealGroupEnvelopeForRecipient,
  sealGroupEnvelopeForRecipientViaProvider,
  sealGroupEnvelopeForRecipientViaConfig,
  unsealGroupEnvelope,
  unsealGroupEnvelopeViaProvider,
} from './group-envelope-codec';
export type {
  GroupEnvelopeCodecConfig,
  SealGroupEnvelopeForRecipientInput,
  SealGroupEnvelopeForRecipientViaProviderInput,
} from './group-envelope-codec';

// ── Phase D · ct_double (K_author wire wrap) ────────────────────────────────
export {
  AUTHOR_ID_MAX_LEN,
  ROOM_ID_MAX_LEN,
  CT_DOUBLE_VERSION,
  CT_DOUBLE_VERSION_V3,
  CtDoubleCodecError,
  decodeCtDouble,
  encodeCtDouble,
  peekAuthorIdFromCtDouble,
  peekCtDoubleHeader,
} from './ct-double-codec';
export type { CtDoubleDecoded, CtDoubleEncoded } from './ct-double-codec';
