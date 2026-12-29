/**
 * BINU E2EE · Phase 1 wire format codec (PROTOCOL_SPEC § 12)
 *
 * ## protobufjs mode: runtime parsing (full `protobufjs`, not `light`)
 *
 * We embed the .proto schema as a string constant and load it at module init
 * via `protobuf.parse()`. `protobufjs/light` intentionally strips the .proto
 * parser (see node_modules/protobufjs/light.js) so we need the full module.
 *
 * Reasoning:
 * - No build step (`pbjs`/`pbts` codegen omitted) · simpler CI, single source
 *   of truth in `schemas.proto`.
 * - RN compatibility: the schema is a string literal (not a file read) so
 *   Metro bundles it directly · no fs / require of .proto assets on device.
 * - Parse cost is a one-time module-init tax (< 5ms) · encode/decode itself
 *   uses the same generated codegen path as static builds.
 *
 * If encode/decode perf ever becomes a bottleneck we can drop in
 * `protobufjs/light` + a `pbjs -t static-module` build without touching
 * callers · exported API remains stable.
 *
 * ## Version dispatch
 *
 * Per task spec (option 1): OuterEnvelope on the wire is a 1-byte version
 * prefix followed by the protobuf bytes.
 *
 *     wire := [WIRE_VERSION_V1 (1B)] || protobuf(OuterEnvelope)
 *
 * The protobuf-internal `version = 1` field is ALSO set to `WIRE_VERSION_V1`
 * (§ 12.3 explicitly requires the field · we keep it in sync). Decoders MUST
 * check both · the leading byte gates dispatch cheaply, the inner field
 * survives re-wrapping.
 *
 * Inner-envelope-only encoders (InnerEnvelope, PreKeyBundle, MediaBody,
 * SenderCert) return raw protobuf bytes without the version prefix · they
 * always ride inside an OuterEnvelope which already carries version metadata.
 */

import protobuf from 'protobufjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const WIRE_VERSION_V1 = 0x01 as const;

/** Fail-closed exception for any wire-format violation on encode or decode. */
export class InvalidWireFormat extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidWireFormat';
  }
}

// ---------------------------------------------------------------------------
// Public TypeScript interfaces (mirror schemas.proto)
// ---------------------------------------------------------------------------

export interface OuterEnvelope {
  version: number;
  recipientId: string;
  timestamp: number | bigint;
  messageId: Uint8Array;
  encryptedSenderCert: Uint8Array;
  innerEnvelope: Uint8Array;
  deliveryToken?: Uint8Array;
}

export interface OneToOnePayload {
  ekPub?: Uint8Array;
  oneTimePrekeyId?: number;
  dhPub: Uint8Array;
  previousCounter: number;
  messageNumber: number;
  ciphertext: Uint8Array;
}

export interface GroupPayload {
  groupId: string;
  senderId: string;
  messageNumber: number;
  ciphertext: Uint8Array;
  signature: Uint8Array;
}

export interface InnerEnvelope {
  oneToOne?: OneToOnePayload;
  group?: GroupPayload;
}

export interface PreKeyBundle {
  userId: string;
  identityPub: Uint8Array;
  signedPrekeyPub: Uint8Array;
  signedPrekeySignature: Uint8Array;
  oneTimePrekeyPub?: Uint8Array;
  oneTimePrekeyId?: number;
  signedPrekeyTimestamp: number | bigint;
}

export interface MediaThumbnail {
  inlineBlob: Uint8Array;
  width: number;
  height: number;
}

export interface MediaBody {
  contentType: string;
  originalSize: number | bigint;
  attachmentId: string;
  digest: Uint8Array;
  mediaKey: Uint8Array;
  mediaNonce: Uint8Array;
  thumbnail?: MediaThumbnail;
  caption?: string;
}

export interface SenderCert {
  senderId: string;
  senderIdentityPub: Uint8Array;
  timestamp: number | bigint;
  signature: Uint8Array;
}

// ---------------------------------------------------------------------------
// Embedded .proto schema
// ---------------------------------------------------------------------------

// Kept identical to `schemas.proto` on disk · `schemas.proto` is the ground
// truth, this string mirrors it so RN bundlers don't need to load files.
const SCHEMA_SOURCE = `
syntax = "proto3";
package binu.e2ee.v1;

message OuterEnvelope {
  uint32 version = 1;
  string recipient_id = 2;
  uint64 timestamp = 3;
  bytes  message_id = 4;
  bytes  encrypted_sender_cert = 5;
  bytes  inner_envelope = 6;
  optional bytes delivery_token = 7;
}

message InnerEnvelope {
  oneof kind {
    OneToOnePayload one_to_one = 1;
    GroupPayload   group = 2;
  }
}

message OneToOnePayload {
  optional bytes  ek_pub = 1;
  optional uint32 one_time_prekey_id = 2;
  bytes  dh_pub = 3;
  uint32 previous_counter = 4;
  uint32 message_number = 5;
  bytes  ciphertext = 6;
}

message GroupPayload {
  string group_id = 1;
  string sender_id = 2;
  uint32 message_number = 3;
  bytes  ciphertext = 4;
  bytes  signature = 5;
}

message PreKeyBundle {
  string user_id = 1;
  bytes  identity_pub = 2;
  bytes  signed_prekey_pub = 3;
  bytes  signed_prekey_signature = 4;
  optional bytes  one_time_prekey_pub = 5;
  optional uint32 one_time_prekey_id = 6;
  uint64 signed_prekey_timestamp = 7;
}

message MediaBody {
  string content_type = 1;
  uint64 original_size = 2;
  string attachment_id = 3;
  bytes  digest = 4;
  bytes  media_key = 5;
  bytes  media_nonce = 6;
  optional MediaThumbnail thumbnail = 7;
  optional string caption = 8;
}

message MediaThumbnail {
  bytes  inline_blob = 1;
  uint32 width = 2;
  uint32 height = 3;
}

message SenderCert {
  string sender_id = 1;
  bytes  sender_identity_pub = 2;
  uint64 timestamp = 3;
  bytes  signature = 4;
}
`;

// ---------------------------------------------------------------------------
// Schema init · loaded once at module init
// ---------------------------------------------------------------------------

interface CompiledTypes {
  OuterEnvelope: protobuf.Type;
  InnerEnvelope: protobuf.Type;
  OneToOnePayload: protobuf.Type;
  GroupPayload: protobuf.Type;
  PreKeyBundle: protobuf.Type;
  MediaBody: protobuf.Type;
  MediaThumbnail: protobuf.Type;
  SenderCert: protobuf.Type;
}

const TYPES: CompiledTypes = (() => {
  // `keepCase: true` preserves the snake_case field names from the .proto so
  // we can write our own camelCase mapping deterministically instead of
  // relying on protobufjs's default lowerCamelCase conversion — this matches
  // the wire-level names in PROTOCOL_SPEC § 12.
  const parsed = protobuf.parse(SCHEMA_SOURCE, { keepCase: true });
  const root = parsed.root;
  return {
    OuterEnvelope: root.lookupType('binu.e2ee.v1.OuterEnvelope'),
    InnerEnvelope: root.lookupType('binu.e2ee.v1.InnerEnvelope'),
    OneToOnePayload: root.lookupType('binu.e2ee.v1.OneToOnePayload'),
    GroupPayload: root.lookupType('binu.e2ee.v1.GroupPayload'),
    PreKeyBundle: root.lookupType('binu.e2ee.v1.PreKeyBundle'),
    MediaBody: root.lookupType('binu.e2ee.v1.MediaBody'),
    MediaThumbnail: root.lookupType('binu.e2ee.v1.MediaThumbnail'),
    SenderCert: root.lookupType('binu.e2ee.v1.SenderCert'),
  };
})();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireBytes(value: unknown, name: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new InvalidWireFormat(`${name}: expected Uint8Array, got ${typeof value}`);
  }
  return value;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new InvalidWireFormat(`${name}: expected non-empty string`);
  }
  return value;
}

function toBytes(value: unknown): Uint8Array {
  // protobufjs may hand us Buffer (Node) or Uint8Array. Normalize.
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new InvalidWireFormat('expected bytes field');
}

function toNumber(value: unknown, name: string): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  // protobufjs Long
  if (
    typeof value === 'object' &&
    value !== null &&
    'low' in (value as Record<string, unknown>) &&
    'high' in (value as Record<string, unknown>)
  ) {
    const l = value as { low: number; high: number; unsigned?: boolean };
    // Assemble as unsigned 64-bit into Number (safe up to 2^53 · uint32/uint64 metadata fields fit).
    return l.high * 0x1_0000_0000 + (l.low >>> 0);
  }
  throw new InvalidWireFormat(`${name}: expected numeric field`);
}

function verifyOrThrow(type: protobuf.Type, plain: Record<string, unknown>, label: string): void {
  const err = type.verify(plain);
  if (err !== null) {
    throw new InvalidWireFormat(`${label}: ${err}`);
  }
}

// ---------------------------------------------------------------------------
// OuterEnvelope
// ---------------------------------------------------------------------------

interface OuterEnvelopeWireObject {
  version: number;
  recipient_id: string;
  timestamp: number | bigint | string;
  message_id: Uint8Array;
  encrypted_sender_cert: Uint8Array;
  inner_envelope: Uint8Array;
  delivery_token?: Uint8Array;
}

/**
 * Encode OuterEnvelope · prepends the 1-byte WIRE_VERSION_V1 marker.
 *
 * Callers MUST pass `version = WIRE_VERSION_V1` — the codec refuses to encode
 * anything else so that we never accidentally emit v2 bytes from Phase 1 code.
 */
export function encodeOuterEnvelope(msg: OuterEnvelope): Uint8Array {
  if (msg.version !== WIRE_VERSION_V1) {
    throw new InvalidWireFormat(
      `OuterEnvelope.version: expected ${WIRE_VERSION_V1}, got ${msg.version}`,
    );
  }
  requireString(msg.recipientId, 'recipient_id');
  requireBytes(msg.messageId, 'message_id');
  requireBytes(msg.encryptedSenderCert, 'encrypted_sender_cert');
  requireBytes(msg.innerEnvelope, 'inner_envelope');
  if (msg.deliveryToken !== undefined) {
    requireBytes(msg.deliveryToken, 'delivery_token');
  }

  const plain: OuterEnvelopeWireObject = {
    version: msg.version,
    recipient_id: msg.recipientId,
    timestamp: msg.timestamp as number | bigint,
    message_id: msg.messageId,
    encrypted_sender_cert: msg.encryptedSenderCert,
    inner_envelope: msg.innerEnvelope,
    ...(msg.deliveryToken !== undefined && { delivery_token: msg.deliveryToken }),
  };
  verifyOrThrow(TYPES.OuterEnvelope, plain as unknown as Record<string, unknown>, 'OuterEnvelope');

  const pb = TYPES.OuterEnvelope.encode(plain as unknown as Record<string, unknown>).finish();
  // Prepend 1-byte version marker.
  const out = new Uint8Array(pb.length + 1);
  out[0] = WIRE_VERSION_V1;
  out.set(pb, 1);
  return out;
}

export function decodeOuterEnvelope(bytes: Uint8Array): OuterEnvelope {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2) {
    throw new InvalidWireFormat('OuterEnvelope: wire bytes too short');
  }
  const versionByte = bytes[0];
  if (versionByte !== WIRE_VERSION_V1) {
    throw new InvalidWireFormat(
      `OuterEnvelope: unknown wire version 0x${(versionByte ?? 0).toString(16).padStart(2, '0')}`,
    );
  }
  const pb = bytes.subarray(1);

  let decoded: protobuf.Message<Record<string, unknown>>;
  try {
    decoded = TYPES.OuterEnvelope.decode(pb) as protobuf.Message<Record<string, unknown>>;
  } catch (e) {
    throw new InvalidWireFormat(`OuterEnvelope: protobuf decode failed: ${(e as Error).message}`);
  }

  const obj = TYPES.OuterEnvelope.toObject(decoded, {
    bytes: Uint8Array,
    defaults: false,
    longs: Number,
  }) as OuterEnvelopeWireObject;

  // Required field checks (proto3 permits absent scalars — we enforce them).
  if (typeof obj.recipient_id !== 'string' || obj.recipient_id.length === 0) {
    throw new InvalidWireFormat('OuterEnvelope: missing recipient_id');
  }
  const innerVersion = toNumber(obj.version, 'version');
  if (innerVersion !== WIRE_VERSION_V1) {
    throw new InvalidWireFormat(
      `OuterEnvelope: inner version mismatch (got ${innerVersion}, want ${WIRE_VERSION_V1})`,
    );
  }
  if (!(obj.message_id instanceof Uint8Array) || obj.message_id.length === 0) {
    throw new InvalidWireFormat('OuterEnvelope: missing message_id');
  }
  if (!(obj.encrypted_sender_cert instanceof Uint8Array)) {
    throw new InvalidWireFormat('OuterEnvelope: missing encrypted_sender_cert');
  }
  if (!(obj.inner_envelope instanceof Uint8Array)) {
    throw new InvalidWireFormat('OuterEnvelope: missing inner_envelope');
  }

  const out: OuterEnvelope = {
    version: innerVersion,
    recipientId: obj.recipient_id,
    timestamp: toNumber(obj.timestamp, 'timestamp'),
    messageId: obj.message_id,
    encryptedSenderCert: obj.encrypted_sender_cert,
    innerEnvelope: obj.inner_envelope,
  };
  if (obj.delivery_token !== undefined) {
    out.deliveryToken = toBytes(obj.delivery_token);
  }
  return out;
}

// ---------------------------------------------------------------------------
// InnerEnvelope
// ---------------------------------------------------------------------------

interface OneToOneWireObject {
  ek_pub?: Uint8Array;
  one_time_prekey_id?: number;
  dh_pub: Uint8Array;
  previous_counter: number;
  message_number: number;
  ciphertext: Uint8Array;
}

interface GroupWireObject {
  group_id: string;
  sender_id: string;
  message_number: number;
  ciphertext: Uint8Array;
  signature: Uint8Array;
}

interface InnerWireObject {
  one_to_one?: OneToOneWireObject;
  group?: GroupWireObject;
}

function toOneToOneWire(p: OneToOnePayload): OneToOneWireObject {
  requireBytes(p.dhPub, 'dh_pub');
  requireBytes(p.ciphertext, 'ciphertext');
  const out: OneToOneWireObject = {
    dh_pub: p.dhPub,
    previous_counter: p.previousCounter,
    message_number: p.messageNumber,
    ciphertext: p.ciphertext,
  };
  if (p.ekPub !== undefined) {
    out.ek_pub = requireBytes(p.ekPub, 'ek_pub');
  }
  if (p.oneTimePrekeyId !== undefined) {
    out.one_time_prekey_id = p.oneTimePrekeyId;
  }
  return out;
}

function toGroupWire(p: GroupPayload): GroupWireObject {
  requireString(p.groupId, 'group_id');
  requireString(p.senderId, 'sender_id');
  requireBytes(p.ciphertext, 'ciphertext');
  requireBytes(p.signature, 'signature');
  return {
    group_id: p.groupId,
    sender_id: p.senderId,
    message_number: p.messageNumber,
    ciphertext: p.ciphertext,
    signature: p.signature,
  };
}

export function encodeInnerEnvelope(msg: InnerEnvelope): Uint8Array {
  if ((msg.oneToOne === undefined) === (msg.group === undefined)) {
    throw new InvalidWireFormat('InnerEnvelope: exactly one of {one_to_one, group} must be set');
  }
  const plain: InnerWireObject = {};
  if (msg.oneToOne !== undefined) {
    plain.one_to_one = toOneToOneWire(msg.oneToOne);
  }
  if (msg.group !== undefined) {
    plain.group = toGroupWire(msg.group);
  }
  verifyOrThrow(TYPES.InnerEnvelope, plain as unknown as Record<string, unknown>, 'InnerEnvelope');
  return TYPES.InnerEnvelope.encode(plain as unknown as Record<string, unknown>).finish();
}

export function decodeInnerEnvelope(bytes: Uint8Array): InnerEnvelope {
  if (!(bytes instanceof Uint8Array)) {
    throw new InvalidWireFormat('InnerEnvelope: expected Uint8Array');
  }
  let decoded: protobuf.Message<Record<string, unknown>>;
  try {
    decoded = TYPES.InnerEnvelope.decode(bytes) as protobuf.Message<Record<string, unknown>>;
  } catch (e) {
    throw new InvalidWireFormat(`InnerEnvelope: protobuf decode failed: ${(e as Error).message}`);
  }
  const obj = TYPES.InnerEnvelope.toObject(decoded, {
    bytes: Uint8Array,
    defaults: false,
    longs: Number,
  }) as InnerWireObject;

  const hasOne = obj.one_to_one !== undefined;
  const hasGrp = obj.group !== undefined;
  if (hasOne === hasGrp) {
    throw new InvalidWireFormat('InnerEnvelope: oneof `kind` must resolve to exactly one payload');
  }

  const out: InnerEnvelope = {};
  if (obj.one_to_one !== undefined) {
    const p = obj.one_to_one;
    if (!(p.dh_pub instanceof Uint8Array) || p.dh_pub.length === 0) {
      throw new InvalidWireFormat('OneToOnePayload: missing dh_pub');
    }
    if (!(p.ciphertext instanceof Uint8Array)) {
      throw new InvalidWireFormat('OneToOnePayload: missing ciphertext');
    }
    const one: OneToOnePayload = {
      dhPub: p.dh_pub,
      previousCounter: toNumber(p.previous_counter ?? 0, 'previous_counter'),
      messageNumber: toNumber(p.message_number ?? 0, 'message_number'),
      ciphertext: p.ciphertext,
    };
    if (p.ek_pub !== undefined) one.ekPub = toBytes(p.ek_pub);
    if (p.one_time_prekey_id !== undefined) {
      one.oneTimePrekeyId = toNumber(p.one_time_prekey_id, 'one_time_prekey_id');
    }
    out.oneToOne = one;
  }
  if (obj.group !== undefined) {
    const g = obj.group;
    if (typeof g.group_id !== 'string' || g.group_id.length === 0) {
      throw new InvalidWireFormat('GroupPayload: missing group_id');
    }
    if (typeof g.sender_id !== 'string' || g.sender_id.length === 0) {
      throw new InvalidWireFormat('GroupPayload: missing sender_id');
    }
    if (!(g.ciphertext instanceof Uint8Array)) {
      throw new InvalidWireFormat('GroupPayload: missing ciphertext');
    }
    if (!(g.signature instanceof Uint8Array) || g.signature.length === 0) {
      throw new InvalidWireFormat('GroupPayload: missing signature');
    }
    out.group = {
      groupId: g.group_id,
      senderId: g.sender_id,
      messageNumber: toNumber(g.message_number ?? 0, 'message_number'),
      ciphertext: g.ciphertext,
      signature: g.signature,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// PreKeyBundle
// ---------------------------------------------------------------------------

interface PreKeyBundleWireObject {
  user_id: string;
  identity_pub: Uint8Array;
  signed_prekey_pub: Uint8Array;
  signed_prekey_signature: Uint8Array;
  one_time_prekey_pub?: Uint8Array;
  one_time_prekey_id?: number;
  signed_prekey_timestamp: number | bigint;
}

export function encodePreKeyBundle(msg: PreKeyBundle): Uint8Array {
  requireString(msg.userId, 'user_id');
  requireBytes(msg.identityPub, 'identity_pub');
  requireBytes(msg.signedPrekeyPub, 'signed_prekey_pub');
  requireBytes(msg.signedPrekeySignature, 'signed_prekey_signature');

  const plain: PreKeyBundleWireObject = {
    user_id: msg.userId,
    identity_pub: msg.identityPub,
    signed_prekey_pub: msg.signedPrekeyPub,
    signed_prekey_signature: msg.signedPrekeySignature,
    signed_prekey_timestamp: msg.signedPrekeyTimestamp as number | bigint,
  };
  if (msg.oneTimePrekeyPub !== undefined) {
    plain.one_time_prekey_pub = requireBytes(msg.oneTimePrekeyPub, 'one_time_prekey_pub');
  }
  if (msg.oneTimePrekeyId !== undefined) {
    plain.one_time_prekey_id = msg.oneTimePrekeyId;
  }
  verifyOrThrow(TYPES.PreKeyBundle, plain as unknown as Record<string, unknown>, 'PreKeyBundle');
  return TYPES.PreKeyBundle.encode(plain as unknown as Record<string, unknown>).finish();
}

export function decodePreKeyBundle(bytes: Uint8Array): PreKeyBundle {
  if (!(bytes instanceof Uint8Array)) {
    throw new InvalidWireFormat('PreKeyBundle: expected Uint8Array');
  }
  let decoded: protobuf.Message<Record<string, unknown>>;
  try {
    decoded = TYPES.PreKeyBundle.decode(bytes) as protobuf.Message<Record<string, unknown>>;
  } catch (e) {
    throw new InvalidWireFormat(`PreKeyBundle: protobuf decode failed: ${(e as Error).message}`);
  }
  const obj = TYPES.PreKeyBundle.toObject(decoded, {
    bytes: Uint8Array,
    defaults: false,
    longs: Number,
  }) as PreKeyBundleWireObject;

  if (typeof obj.user_id !== 'string' || obj.user_id.length === 0) {
    throw new InvalidWireFormat('PreKeyBundle: missing user_id');
  }
  if (!(obj.identity_pub instanceof Uint8Array) || obj.identity_pub.length === 0) {
    throw new InvalidWireFormat('PreKeyBundle: missing identity_pub');
  }
  if (!(obj.signed_prekey_pub instanceof Uint8Array) || obj.signed_prekey_pub.length === 0) {
    throw new InvalidWireFormat('PreKeyBundle: missing signed_prekey_pub');
  }
  if (
    !(obj.signed_prekey_signature instanceof Uint8Array) ||
    obj.signed_prekey_signature.length === 0
  ) {
    throw new InvalidWireFormat('PreKeyBundle: missing signed_prekey_signature');
  }

  const out: PreKeyBundle = {
    userId: obj.user_id,
    identityPub: obj.identity_pub,
    signedPrekeyPub: obj.signed_prekey_pub,
    signedPrekeySignature: obj.signed_prekey_signature,
    signedPrekeyTimestamp: toNumber(obj.signed_prekey_timestamp, 'signed_prekey_timestamp'),
  };
  if (obj.one_time_prekey_pub !== undefined) {
    out.oneTimePrekeyPub = toBytes(obj.one_time_prekey_pub);
  }
  if (obj.one_time_prekey_id !== undefined) {
    out.oneTimePrekeyId = toNumber(obj.one_time_prekey_id, 'one_time_prekey_id');
  }
  return out;
}

// ---------------------------------------------------------------------------
// MediaBody
// ---------------------------------------------------------------------------

interface MediaThumbnailWireObject {
  inline_blob: Uint8Array;
  width: number;
  height: number;
}

interface MediaBodyWireObject {
  content_type: string;
  original_size: number | bigint;
  attachment_id: string;
  digest: Uint8Array;
  media_key: Uint8Array;
  media_nonce: Uint8Array;
  thumbnail?: MediaThumbnailWireObject;
  caption?: string;
}

export function encodeMediaBody(msg: MediaBody): Uint8Array {
  requireString(msg.contentType, 'content_type');
  requireString(msg.attachmentId, 'attachment_id');
  requireBytes(msg.digest, 'digest');
  requireBytes(msg.mediaKey, 'media_key');
  requireBytes(msg.mediaNonce, 'media_nonce');

  const plain: MediaBodyWireObject = {
    content_type: msg.contentType,
    original_size: msg.originalSize as number | bigint,
    attachment_id: msg.attachmentId,
    digest: msg.digest,
    media_key: msg.mediaKey,
    media_nonce: msg.mediaNonce,
  };
  if (msg.thumbnail !== undefined) {
    requireBytes(msg.thumbnail.inlineBlob, 'thumbnail.inline_blob');
    plain.thumbnail = {
      inline_blob: msg.thumbnail.inlineBlob,
      width: msg.thumbnail.width,
      height: msg.thumbnail.height,
    };
  }
  if (msg.caption !== undefined) {
    plain.caption = msg.caption;
  }
  verifyOrThrow(TYPES.MediaBody, plain as unknown as Record<string, unknown>, 'MediaBody');
  return TYPES.MediaBody.encode(plain as unknown as Record<string, unknown>).finish();
}

export function decodeMediaBody(bytes: Uint8Array): MediaBody {
  if (!(bytes instanceof Uint8Array)) {
    throw new InvalidWireFormat('MediaBody: expected Uint8Array');
  }
  let decoded: protobuf.Message<Record<string, unknown>>;
  try {
    decoded = TYPES.MediaBody.decode(bytes) as protobuf.Message<Record<string, unknown>>;
  } catch (e) {
    throw new InvalidWireFormat(`MediaBody: protobuf decode failed: ${(e as Error).message}`);
  }
  const obj = TYPES.MediaBody.toObject(decoded, {
    bytes: Uint8Array,
    defaults: false,
    longs: Number,
  }) as MediaBodyWireObject;

  if (typeof obj.content_type !== 'string' || obj.content_type.length === 0) {
    throw new InvalidWireFormat('MediaBody: missing content_type');
  }
  if (typeof obj.attachment_id !== 'string' || obj.attachment_id.length === 0) {
    throw new InvalidWireFormat('MediaBody: missing attachment_id');
  }
  if (!(obj.digest instanceof Uint8Array) || obj.digest.length === 0) {
    throw new InvalidWireFormat('MediaBody: missing digest');
  }
  if (!(obj.media_key instanceof Uint8Array) || obj.media_key.length === 0) {
    throw new InvalidWireFormat('MediaBody: missing media_key');
  }
  if (!(obj.media_nonce instanceof Uint8Array) || obj.media_nonce.length === 0) {
    throw new InvalidWireFormat('MediaBody: missing media_nonce');
  }

  const out: MediaBody = {
    contentType: obj.content_type,
    originalSize: toNumber(obj.original_size, 'original_size'),
    attachmentId: obj.attachment_id,
    digest: obj.digest,
    mediaKey: obj.media_key,
    mediaNonce: obj.media_nonce,
  };
  if (obj.thumbnail !== undefined) {
    const th = obj.thumbnail;
    if (!(th.inline_blob instanceof Uint8Array)) {
      throw new InvalidWireFormat('MediaThumbnail: missing inline_blob');
    }
    out.thumbnail = {
      inlineBlob: th.inline_blob,
      width: toNumber(th.width ?? 0, 'thumbnail.width'),
      height: toNumber(th.height ?? 0, 'thumbnail.height'),
    };
  }
  if (obj.caption !== undefined) {
    out.caption = obj.caption;
  }
  return out;
}

// ---------------------------------------------------------------------------
// SenderCert
// ---------------------------------------------------------------------------

interface SenderCertWireObject {
  sender_id: string;
  sender_identity_pub: Uint8Array;
  timestamp: number | bigint;
  signature: Uint8Array;
}

export function encodeSenderCert(msg: SenderCert): Uint8Array {
  requireString(msg.senderId, 'sender_id');
  requireBytes(msg.senderIdentityPub, 'sender_identity_pub');
  requireBytes(msg.signature, 'signature');

  const plain: SenderCertWireObject = {
    sender_id: msg.senderId,
    sender_identity_pub: msg.senderIdentityPub,
    timestamp: msg.timestamp as number | bigint,
    signature: msg.signature,
  };
  verifyOrThrow(TYPES.SenderCert, plain as unknown as Record<string, unknown>, 'SenderCert');
  return TYPES.SenderCert.encode(plain as unknown as Record<string, unknown>).finish();
}

export function decodeSenderCert(bytes: Uint8Array): SenderCert {
  if (!(bytes instanceof Uint8Array)) {
    throw new InvalidWireFormat('SenderCert: expected Uint8Array');
  }
  let decoded: protobuf.Message<Record<string, unknown>>;
  try {
    decoded = TYPES.SenderCert.decode(bytes) as protobuf.Message<Record<string, unknown>>;
  } catch (e) {
    throw new InvalidWireFormat(`SenderCert: protobuf decode failed: ${(e as Error).message}`);
  }
  const obj = TYPES.SenderCert.toObject(decoded, {
    bytes: Uint8Array,
    defaults: false,
    longs: Number,
  }) as SenderCertWireObject;

  if (typeof obj.sender_id !== 'string' || obj.sender_id.length === 0) {
    throw new InvalidWireFormat('SenderCert: missing sender_id');
  }
  if (!(obj.sender_identity_pub instanceof Uint8Array) || obj.sender_identity_pub.length === 0) {
    throw new InvalidWireFormat('SenderCert: missing sender_identity_pub');
  }
  if (!(obj.signature instanceof Uint8Array) || obj.signature.length === 0) {
    throw new InvalidWireFormat('SenderCert: missing signature');
  }

  return {
    senderId: obj.sender_id,
    senderIdentityPub: obj.sender_identity_pub,
    timestamp: toNumber(obj.timestamp, 'timestamp'),
    signature: obj.signature,
  };
}
