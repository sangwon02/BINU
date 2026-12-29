import { gcm } from '@noble/ciphers/aes.js';
import { equalBytes } from '@noble/ciphers/utils.js';
import { concatBytes, randomBytes } from '@noble/hashes/utils.js';

import { fixed, integer, Reader, textField, u64, validateIdentifier } from './encoding';
import { EPOCH_PROFILE, type EpochMessageHeader, type SealedBytes, validateHeader } from './types';

function headerFields(header: EpochMessageHeader): Uint8Array {
  validateHeader(header);
  return concatBytes(
    textField(header.profile),
    integer(header.scope, 1),
    integer(header.transportKind, 1),
    textField(header.roomId),
    textField(header.authorId),
    textField(header.recipientId),
    integer(header.secretVersion, 4),
    u64(header.membershipEpoch),
    u64(header.epochId),
    u64(header.sentAtMs),
    header.messageId,
    header.deliveryId,
  );
}

export function wireAad(header: EpochMessageHeader): Uint8Array {
  return concatBytes(textField('BINU/WIRE/v1-epoch'), headerFields(header));
}

export function localAad(header: EpochMessageHeader, storageRecipientId: string): Uint8Array {
  validateHeader(header);
  validateIdentifier(storageRecipientId);
  if (storageRecipientId !== header.authorId && storageRecipientId !== header.recipientId)
    throw new Error('Storage recipient is not a participant');
  return concatBytes(
    textField('BINU/LOCAL/v1-epoch'),
    textField(header.profile),
    integer(header.scope, 1),
    textField(header.roomId),
    textField(header.authorId),
    textField(storageRecipientId),
    integer(header.secretVersion, 4),
    u64(header.membershipEpoch),
    u64(header.epochId),
    u64(header.sentAtMs),
    header.messageId,
  );
}

/** Fresh CSPRNG nonce, rejecting any known nonce for this same message key. */
export function freshNonce(excludedNonces: readonly Uint8Array[] = []): Uint8Array {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const nonce = randomBytes(12);
    if (!excludedNonces.some((previous) => equalBytes(nonce, previous))) return nonce;
  }
  throw new Error('Unable to generate a fresh nonce');
}

export function encryptWire(
  messageKey: Uint8Array,
  header: EpochMessageHeader,
  signalBytes: Uint8Array,
  excludedNonces: readonly Uint8Array[] = [],
): Uint8Array {
  const aad = wireAad(header);
  const nonce = freshNonce(excludedNonces);
  const ciphertext = gcm(fixed(messageKey, 32), nonce, aad).encrypt(signalBytes);
  return concatBytes(textField('BINU/FRAME/v1-epoch'), headerFields(header), nonce, ciphertext);
}

export interface ParsedWire extends SealedBytes {
  header: EpochMessageHeader;
}

export function parseWire(frame: Uint8Array): ParsedWire {
  const reader = new Reader(frame);
  if (reader.text() !== 'BINU/FRAME/v1-epoch') throw new Error('Unsupported epoch frame');
  const profile = reader.text();
  const scope = reader.integer(1);
  const transportKind = reader.integer(1);
  if (
    profile !== EPOCH_PROFILE ||
    (scope !== 1 && scope !== 2) ||
    (scope === 1 && transportKind !== 1) ||
    (scope === 2 && transportKind !== 2 && transportKind !== 3)
  )
    throw new Error('Unsupported epoch profile');
  const header = {
    profile,
    scope,
    transportKind,
    roomId: reader.text(),
    authorId: reader.text(),
    recipientId: reader.text(),
    secretVersion: reader.integer(4),
    membershipEpoch: reader.u64(),
    epochId: reader.u64(),
    sentAtMs: reader.u64(),
    messageId: reader.take(16),
    deliveryId: reader.take(16),
  } as EpochMessageHeader;
  validateHeader(header);
  const nonce = reader.take(12);
  const ciphertext = reader.rest();
  if (ciphertext.length < 16) throw new Error('Missing authentication tag');
  return { header, nonce, ciphertext };
}

export function decryptWire(
  messageKey: Uint8Array,
  frame: Uint8Array,
): { header: EpochMessageHeader; plaintext: Uint8Array } {
  const parsed = parseWire(frame);
  return {
    header: parsed.header,
    plaintext: gcm(fixed(messageKey, 32), parsed.nonce, wireAad(parsed.header)).decrypt(
      parsed.ciphertext,
    ),
  };
}

/** Supply the received wire nonce and any previous local nonce for this K_msg. */
export function encryptLocal(
  messageKey: Uint8Array,
  header: EpochMessageHeader,
  storageRecipientId: string,
  innerBytes: Uint8Array,
  excludedNonces: readonly Uint8Array[] = [],
): SealedBytes {
  const aad = localAad(header, storageRecipientId);
  const nonce = freshNonce(excludedNonces);
  return { nonce, ciphertext: gcm(fixed(messageKey, 32), nonce, aad).encrypt(innerBytes) };
}

export function decryptLocal(
  messageKey: Uint8Array,
  header: EpochMessageHeader,
  storageRecipientId: string,
  record: SealedBytes,
): Uint8Array {
  return gcm(
    fixed(messageKey, 32),
    fixed(record.nonce, 12),
    localAad(header, storageRecipientId),
  ).decrypt(record.ciphertext);
}

function innerContext(header: EpochMessageHeader): Uint8Array {
  validateHeader(header);
  if (header.scope === 1)
    return concatBytes(
      textField('BINU/BODY/v1-epoch'),
      textField(header.roomId),
      textField(header.authorId),
      textField(header.recipientId),
      integer(header.secretVersion, 4),
      u64(header.membershipEpoch),
      u64(header.epochId),
      u64(header.sentAtMs),
      header.messageId,
    );
  // Group Sender Keys plaintext is shared. Recipient binding belongs to the
  // per-recipient Sealed Sender/K_msg outer layer, never the common body.
  return concatBytes(
    textField('BINU/BODY/v1-epoch'),
    integer(header.scope, 1),
    textField(header.roomId),
    textField(header.authorId),
    integer(header.secretVersion, 4),
    u64(header.membershipEpoch),
    u64(header.epochId),
    u64(header.sentAtMs),
    header.messageId,
  );
}

/** This result goes inside Signal, and is retained inside the local seal. */
export function encodeInnerBody(header: EpochMessageHeader, body: Uint8Array): Uint8Array {
  return concatBytes(innerContext(header), body);
}

export function decodeInnerBody(header: EpochMessageHeader, plaintext: Uint8Array): Uint8Array {
  const expected = innerContext(header);
  if (
    plaintext.length < expected.length ||
    !equalBytes(plaintext.subarray(0, expected.length), expected)
  )
    throw new Error('Inner/outer message context mismatch');
  return plaintext.slice(expected.length);
}
