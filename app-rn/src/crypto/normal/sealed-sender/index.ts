/**
 * Sealed Sender · barrel export (PROTOCOL_SPEC § 8).
 *
 * Consumers should import from `@/crypto/normal/sealed-sender` · never reach
 * into `sealed-sender.ts` directly.
 */

export {
  SealedSenderError,
  SealedSenderInvalid,
  sealSenderCert,
  sealSenderCertViaSign,
  eciesEncryptSenderCert,
  eciesDecryptSenderCert,
  eciesDecryptSenderCertViaDh,
  sealSender,
  sealSenderViaProvider,
  unsealSender,
  unsealSenderViaProvider,
  generateDeliveryToken,
} from './sealed-sender';

export type {
  SenderCert,
  SealSenderInput,
  SealSenderViaProviderInput,
  UnsealResult,
  DeliveryToken,
} from './sealed-sender';
