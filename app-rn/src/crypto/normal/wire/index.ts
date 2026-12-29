/**
 * BINU E2EE · Phase 1 wire format · barrel export.
 *
 * Consumers should import from `@/crypto/normal/wire` · never reach into
 * `codec.ts` or `schemas.proto` directly.
 */

export {
  WIRE_VERSION_V1,
  InvalidWireFormat,
  encodeOuterEnvelope,
  decodeOuterEnvelope,
  encodeInnerEnvelope,
  decodeInnerEnvelope,
  encodePreKeyBundle,
  decodePreKeyBundle,
  encodeMediaBody,
  decodeMediaBody,
  encodeSenderCert,
  decodeSenderCert,
} from './codec';

export type {
  OuterEnvelope,
  InnerEnvelope,
  OneToOnePayload,
  GroupPayload,
  PreKeyBundle,
  MediaBody,
  MediaThumbnail,
  SenderCert,
} from './codec';
