/**
 * Sender Keys · Server API Contract (PROTOCOL_SPEC § 13.3)
 *
 * REST payload types + encode/decode helpers for the group management API:
 *   POST /groups/create
 *   POST /groups/invite
 *   POST /groups/leave
 *   POST /groups/sender_key_dist
 *   GET  /groups/{group_id}/members
 *
 * The server is REST/JSON, so encoders go string ↔ object and validators
 * fail-closed. Binary blobs (the 1:1 envelope wrapping a
 * `SenderKeyDistribution`) are transported as base64 opaque bytes — the
 * server cannot decode them (E2EE preserved).
 *
 * ⚠️ HTTP transport (fetch, retries, auth headers) is a HIGHER LAYER
 * concern (see `src/api/`). This module is contract-only.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

import { InvalidGroupOp } from './lifecycle';

// ─── POST /groups/create ─────────────────────────────────────────────────────

export interface CreateGroupRequest {
  type: 'normal_group';
  ownerId: string;
  initialMembers: string[];
  /**
   * Optional · client-supplied group id (예: legacy `conversation_id` reuse).
   * When present, the server uses this id verbatim instead of allocating a
   * fresh `g_<hex>`. Idempotent on double-create with the same owner. See
   * `docs/PROTOCOL_SPEC.md` § 13.3 and the server `GroupCreateReq.group_id`
   * field for the wire-level rule.
   */
  groupId?: string;
}

export interface CreateGroupResponse {
  groupId: string;
}

/**
 * Design decision: empty `initialMembers` is ALLOWED · the owner may create
 * the group first and invite later. See task spec test #12.
 */
export function encodeCreateGroupRequest(req: CreateGroupRequest): string {
  if (req.type !== 'normal_group') {
    throw new InvalidGroupOp('encodeCreateGroupRequest: type must be "normal_group"');
  }
  if (typeof req.ownerId !== 'string' || req.ownerId.length === 0) {
    throw new InvalidGroupOp('encodeCreateGroupRequest: ownerId missing');
  }
  if (!Array.isArray(req.initialMembers)) {
    throw new InvalidGroupOp('encodeCreateGroupRequest: initialMembers must be an array');
  }
  for (const m of req.initialMembers) {
    if (typeof m !== 'string' || m.length === 0) {
      throw new InvalidGroupOp(
        'encodeCreateGroupRequest: initialMembers entries must be non-empty strings',
      );
    }
  }
  if (req.groupId !== undefined) {
    if (typeof req.groupId !== 'string' || req.groupId.length === 0) {
      throw new InvalidGroupOp(
        'encodeCreateGroupRequest: groupId, if present, must be a non-empty string',
      );
    }
  }
  // 서버 계약은 · snake_case (schemas/normal_e2ee.py) — group_id 로 직렬화.
  const payload: {
    type: string;
    owner_id: string;
    initial_members: string[];
    group_id?: string;
  } = {
    type: req.type,
    owner_id: req.ownerId,
    initial_members: req.initialMembers,
  };
  if (req.groupId !== undefined) payload.group_id = req.groupId;
  return JSON.stringify(payload);
}

export function decodeCreateGroupRequest(json: string): CreateGroupRequest {
  const parsed = safeParse(json, 'decodeCreateGroupRequest');
  const type = parsed.type;
  // 호환: 이전 · encoder 는 · camelCase (ownerId · initialMembers) 로 · 직렬화했다.
  // 새 encoder 는 · snake_case 로 · 직렬화 (서버 계약). decode 는 · 둘 다 · 수용해
  // 라운드트립 테스트와 · 이전 저장 payload 하위 호환을 · 유지.
  const ownerId = parsed.ownerId ?? parsed.owner_id;
  const initialMembers = parsed.initialMembers ?? parsed.initial_members;
  const rawGroupId = parsed.groupId ?? parsed.group_id;
  if (type !== 'normal_group') {
    throw new InvalidGroupOp('decodeCreateGroupRequest: type must be "normal_group"');
  }
  if (typeof ownerId !== 'string' || ownerId.length === 0) {
    throw new InvalidGroupOp('decodeCreateGroupRequest: ownerId missing');
  }
  if (!Array.isArray(initialMembers)) {
    throw new InvalidGroupOp('decodeCreateGroupRequest: initialMembers must be an array');
  }
  const members: string[] = [];
  for (const m of initialMembers) {
    if (typeof m !== 'string' || m.length === 0) {
      throw new InvalidGroupOp(
        'decodeCreateGroupRequest: initialMembers entries must be non-empty strings',
      );
    }
    members.push(m);
  }
  const result: CreateGroupRequest = { type, ownerId, initialMembers: members };
  if (rawGroupId !== undefined && rawGroupId !== null) {
    if (typeof rawGroupId !== 'string' || rawGroupId.length === 0) {
      throw new InvalidGroupOp(
        'decodeCreateGroupRequest: groupId, if present, must be a non-empty string',
      );
    }
    result.groupId = rawGroupId;
  }
  return result;
}

export function encodeCreateGroupResponse(res: CreateGroupResponse): string {
  if (typeof res.groupId !== 'string' || res.groupId.length === 0) {
    throw new InvalidGroupOp('encodeCreateGroupResponse: groupId missing');
  }
  return JSON.stringify({ groupId: res.groupId });
}

export function decodeCreateGroupResponse(json: string): CreateGroupResponse {
  const parsed = safeParse(json, 'decodeCreateGroupResponse');
  // 서버 응답은 · snake_case ({"group_id": "..."}). 하위 호환으로 · camelCase 도 수용.
  const groupId = parsed.groupId ?? parsed.group_id;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new InvalidGroupOp('decodeCreateGroupResponse: groupId missing');
  }
  return { groupId };
}

// ─── POST /groups/invite ─────────────────────────────────────────────────────

export interface InviteMemberRequest {
  groupId: string;
  inviteeId: string;
}

export interface InviteMemberResponse {
  ok: true;
}

export function encodeInviteMemberRequest(req: InviteMemberRequest): string {
  if (typeof req.groupId !== 'string' || req.groupId.length === 0) {
    throw new InvalidGroupOp('encodeInviteMemberRequest: groupId missing');
  }
  if (typeof req.inviteeId !== 'string' || req.inviteeId.length === 0) {
    throw new InvalidGroupOp('encodeInviteMemberRequest: inviteeId missing');
  }
  // 서버 계약: snake_case (schemas/normal_e2ee.py :: GroupInviteReq).
  return JSON.stringify({ group_id: req.groupId, invitee_id: req.inviteeId });
}

export function decodeInviteMemberRequest(json: string): InviteMemberRequest {
  const parsed = safeParse(json, 'decodeInviteMemberRequest');
  const groupId = parsed.groupId ?? parsed.group_id;
  const inviteeId = parsed.inviteeId ?? parsed.invitee_id;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new InvalidGroupOp('decodeInviteMemberRequest: groupId missing');
  }
  if (typeof inviteeId !== 'string' || inviteeId.length === 0) {
    throw new InvalidGroupOp('decodeInviteMemberRequest: inviteeId missing');
  }
  return { groupId, inviteeId };
}

export function encodeInviteMemberResponse(res: InviteMemberResponse): string {
  if (res.ok !== true) {
    throw new InvalidGroupOp('encodeInviteMemberResponse: ok must be true');
  }
  return JSON.stringify({ ok: true });
}

export function decodeInviteMemberResponse(json: string): InviteMemberResponse {
  const parsed = safeParse(json, 'decodeInviteMemberResponse');
  // 서버 응답은 · {"status": "ok"} 또는 · {"status": "already_member"} 로 · 성공을 표기.
  // 하위 호환으로 · legacy · {"ok": true} 도 · 그대로 수용.
  const okAlias = parsed.ok === true;
  const status = typeof parsed.status === 'string' ? parsed.status : null;
  const statusOk = status === 'ok' || status === 'already_member';
  if (!okAlias && !statusOk) {
    throw new InvalidGroupOp('decodeInviteMemberResponse: not a success response');
  }
  return { ok: true };
}

// ─── POST /groups/leave ──────────────────────────────────────────────────────

export interface LeaveGroupRequest {
  groupId: string;
}

export interface LeaveGroupResponse {
  ok: true;
}

export function encodeLeaveGroupRequest(req: LeaveGroupRequest): string {
  if (typeof req.groupId !== 'string' || req.groupId.length === 0) {
    throw new InvalidGroupOp('encodeLeaveGroupRequest: groupId missing');
  }
  // 서버 계약: snake_case (schemas/normal_e2ee.py :: GroupLeaveReq).
  return JSON.stringify({ group_id: req.groupId });
}

export function decodeLeaveGroupRequest(json: string): LeaveGroupRequest {
  const parsed = safeParse(json, 'decodeLeaveGroupRequest');
  const groupId = parsed.groupId ?? parsed.group_id;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new InvalidGroupOp('decodeLeaveGroupRequest: groupId missing');
  }
  return { groupId };
}

export function encodeLeaveGroupResponse(res: LeaveGroupResponse): string {
  if (res.ok !== true) {
    throw new InvalidGroupOp('encodeLeaveGroupResponse: ok must be true');
  }
  return JSON.stringify({ ok: true });
}

export function decodeLeaveGroupResponse(json: string): LeaveGroupResponse {
  const parsed = safeParse(json, 'decodeLeaveGroupResponse');
  // 서버 응답: {"status": "ok"}. 하위 호환으로 · legacy · {"ok": true} 도 · 수용.
  const okAlias = parsed.ok === true;
  const statusOk = parsed.status === 'ok';
  if (!okAlias && !statusOk) {
    throw new InvalidGroupOp('decodeLeaveGroupResponse: not a success response');
  }
  return { ok: true };
}

// ─── POST /groups/sender_key_dist ────────────────────────────────────────────

/**
 * Bundles multiple 1:1 envelopes carrying a `SenderKeyDistribution` inner
 * plaintext (PROTOCOL_SPEC § 7.2 · § 13.3). The `envelope` field is opaque
 * base64 — the server cannot decode it (E2EE preserved).
 */
export interface SenderKeyDistributionEnvelope {
  recipientId: string;
  /** base64 opaque bytes · 1:1 signal envelope wrapping the distribution */
  envelope: string;
}

export interface SenderKeyDistributionRequest {
  groupId: string;
  envelopes: SenderKeyDistributionEnvelope[];
}

export interface SenderKeyDistributionResponse {
  ok: true;
  /** recipientIds successfully queued for delivery. */
  delivered: string[];
}

export function encodeSenderKeyDistributionRequest(req: SenderKeyDistributionRequest): string {
  if (typeof req.groupId !== 'string' || req.groupId.length === 0) {
    throw new InvalidGroupOp('encodeSenderKeyDistributionRequest: groupId missing');
  }
  if (!Array.isArray(req.envelopes)) {
    throw new InvalidGroupOp('encodeSenderKeyDistributionRequest: envelopes must be an array');
  }
  // 서버 계약: snake_case (schemas/normal_e2ee.py :: SenderKeyDistReq / SenderKeyDistItem).
  const envelopes: { recipient_id: string; envelope_base64: string }[] = [];
  for (const e of req.envelopes) {
    if (
      e === null ||
      typeof e !== 'object' ||
      typeof e.recipientId !== 'string' ||
      e.recipientId.length === 0
    ) {
      throw new InvalidGroupOp('encodeSenderKeyDistributionRequest: envelope.recipientId missing');
    }
    if (typeof e.envelope !== 'string' || e.envelope.length === 0) {
      throw new InvalidGroupOp('encodeSenderKeyDistributionRequest: envelope.envelope missing');
    }
    // Validate base64 · fail-closed. We don't care about decoded length here
    // (opaque · length depends on 1:1 wire format).
    try {
      fromBase64(e.envelope);
    } catch {
      throw new InvalidGroupOp(
        'encodeSenderKeyDistributionRequest: envelope.envelope must be valid base64',
      );
    }
    envelopes.push({ recipient_id: e.recipientId, envelope_base64: e.envelope });
  }
  return JSON.stringify({ group_id: req.groupId, envelopes });
}

export function decodeSenderKeyDistributionRequest(json: string): SenderKeyDistributionRequest {
  const parsed = safeParse(json, 'decodeSenderKeyDistributionRequest');
  const groupId = parsed.groupId ?? parsed.group_id;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new InvalidGroupOp('decodeSenderKeyDistributionRequest: groupId missing');
  }
  if (!Array.isArray(parsed.envelopes)) {
    throw new InvalidGroupOp('decodeSenderKeyDistributionRequest: envelopes must be an array');
  }
  const envelopes: SenderKeyDistributionEnvelope[] = [];
  for (const e of parsed.envelopes as unknown[]) {
    if (e === null || typeof e !== 'object') {
      throw new InvalidGroupOp('decodeSenderKeyDistributionRequest: envelope entry not an object');
    }
    const entry = e as Record<string, unknown>;
    const recipientId = (entry.recipientId ?? entry.recipient_id) as unknown;
    const envelope = (entry.envelope ?? entry.envelope_base64) as unknown;
    if (typeof recipientId !== 'string' || recipientId.length === 0) {
      throw new InvalidGroupOp('decodeSenderKeyDistributionRequest: envelope.recipientId missing');
    }
    if (typeof envelope !== 'string' || envelope.length === 0) {
      throw new InvalidGroupOp('decodeSenderKeyDistributionRequest: envelope.envelope missing');
    }
    try {
      fromBase64(envelope);
    } catch {
      throw new InvalidGroupOp(
        'decodeSenderKeyDistributionRequest: envelope.envelope must be valid base64',
      );
    }
    envelopes.push({ recipientId, envelope });
  }
  return { groupId, envelopes };
}

export function encodeSenderKeyDistributionResponse(res: SenderKeyDistributionResponse): string {
  if (res.ok !== true) {
    throw new InvalidGroupOp('encodeSenderKeyDistributionResponse: ok must be true');
  }
  if (!Array.isArray(res.delivered)) {
    throw new InvalidGroupOp('encodeSenderKeyDistributionResponse: delivered must be an array');
  }
  for (const id of res.delivered) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new InvalidGroupOp(
        'encodeSenderKeyDistributionResponse: delivered entries must be non-empty strings',
      );
    }
  }
  return JSON.stringify({ ok: true, delivered: res.delivered });
}

export function decodeSenderKeyDistributionResponse(json: string): SenderKeyDistributionResponse {
  const parsed = safeParse(json, 'decodeSenderKeyDistributionResponse');
  // 서버 응답: {"status": "ok", "fanout_count": N, "delivered": [...]}. 하위 호환으로
  // · legacy · {"ok": true, "delivered": [...]} 도 · 수용.
  const okAlias = parsed.ok === true;
  const statusOk = parsed.status === 'ok';
  if (!okAlias && !statusOk) {
    throw new InvalidGroupOp('decodeSenderKeyDistributionResponse: not a success response');
  }
  if (!Array.isArray(parsed.delivered)) {
    throw new InvalidGroupOp('decodeSenderKeyDistributionResponse: delivered must be an array');
  }
  const delivered: string[] = [];
  for (const id of parsed.delivered as unknown[]) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new InvalidGroupOp(
        'decodeSenderKeyDistributionResponse: delivered entries must be non-empty strings',
      );
    }
    delivered.push(id);
  }
  return { ok: true, delivered };
}

// ─── GET /groups/{group_id}/members ──────────────────────────────────────────

export interface GroupMembersResponse {
  groupId: string;
  members: string[];
}

export function encodeGroupMembersResponse(res: GroupMembersResponse): string {
  if (typeof res.groupId !== 'string' || res.groupId.length === 0) {
    throw new InvalidGroupOp('encodeGroupMembersResponse: groupId missing');
  }
  if (!Array.isArray(res.members)) {
    throw new InvalidGroupOp('encodeGroupMembersResponse: members must be an array');
  }
  for (const m of res.members) {
    if (typeof m !== 'string' || m.length === 0) {
      throw new InvalidGroupOp(
        'encodeGroupMembersResponse: members entries must be non-empty strings',
      );
    }
  }
  return JSON.stringify({ groupId: res.groupId, members: res.members });
}

export function decodeGroupMembersResponse(json: string): GroupMembersResponse {
  const parsed = safeParse(json, 'decodeGroupMembersResponse');
  // 서버 응답: {"group_id": "...", "members": [...]}. 하위 호환으로 · camelCase 도 수용.
  const groupId = parsed.groupId ?? parsed.group_id;
  if (typeof groupId !== 'string' || groupId.length === 0) {
    throw new InvalidGroupOp('decodeGroupMembersResponse: groupId missing');
  }
  if (!Array.isArray(parsed.members)) {
    throw new InvalidGroupOp('decodeGroupMembersResponse: members must be an array');
  }
  const members: string[] = [];
  for (const m of parsed.members as unknown[]) {
    if (typeof m !== 'string' || m.length === 0) {
      throw new InvalidGroupOp(
        'decodeGroupMembersResponse: members entries must be non-empty strings',
      );
    }
    members.push(m);
  }
  return { groupId, members };
}

// ─── helpers ─────────────────────────────────────────────────────────────────

/**
 * Utility for encoders that need to package raw bytes as a base64 envelope
 * field · so callers don't have to import `@/crypto/encoding` directly.
 */
export function envelopeBytesToBase64(bytes: Uint8Array): string {
  return toBase64(bytes);
}

export function envelopeBase64ToBytes(b64: string): Uint8Array {
  try {
    return fromBase64(b64);
  } catch (e) {
    throw new InvalidGroupOp(`envelopeBase64ToBytes: not valid base64 (${(e as Error).message})`);
  }
}

function safeParse(json: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new InvalidGroupOp(`${label}: not valid JSON (${(e as Error).message})`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidGroupOp(`${label}: JSON root must be an object`);
  }
  return parsed as Record<string, unknown>;
}
