/**
 * `crypto/normal/sender-keys` · 진입점
 *
 * Sender Keys · 그룹 메시지 (PROTOCOL_SPEC § 7 · § 13.3).
 *
 * Split:
 *   • `sender-keys.ts`  — chain init · per-message encrypt/decrypt (§ 7.1-7.4)
 *   • `lifecycle.ts`    — create · invite · leave · seed distribution (§ 7.2 · § 7.5)
 *   • `server-api.ts`   — REST contract types + encoders (§ 13.3)
 */

// ── Per-message crypto (C1 · sender-keys.ts) ─────────────────────────────────
export {
  DecryptFail,
  groupRecv,
  groupSend,
  initOwnSenderChain,
  installSenderChainSeed,
  Replay,
  SenderKeysError,
  SignatureInvalid,
  UnknownSender,
} from './sender-keys';
export type {
  GroupEncodedMessage,
  GroupHeader,
  GroupRecvResult,
  GroupSendResult,
  SenderKeyDistribution,
} from './sender-keys';

// ── Lifecycle (M5 · lifecycle.ts) ────────────────────────────────────────────
export {
  createGroup,
  decodeSenderKeyDistribution,
  encodeSenderKeyDistribution,
  InvalidDistribution,
  InvalidGroupOp,
  inviteMember,
  leaveGroup,
  LifecycleError,
  MemberNotFound,
  receiveSeed,
} from './lifecycle';
export type {
  CreateGroupInput,
  CreateGroupResult,
  InviteMemberInput,
  InviteMemberResult,
  LeaveGroupInput,
  LeaveGroupResult,
  ReceiveSeedInput,
} from './lifecycle';

// ── Server API contract (M5 · server-api.ts · § 13.3) ────────────────────────
export {
  decodeCreateGroupRequest,
  decodeCreateGroupResponse,
  decodeGroupMembersResponse,
  decodeInviteMemberRequest,
  decodeInviteMemberResponse,
  decodeLeaveGroupRequest,
  decodeLeaveGroupResponse,
  decodeSenderKeyDistributionRequest,
  decodeSenderKeyDistributionResponse,
  encodeCreateGroupRequest,
  encodeCreateGroupResponse,
  encodeGroupMembersResponse,
  encodeInviteMemberRequest,
  encodeInviteMemberResponse,
  encodeLeaveGroupRequest,
  encodeLeaveGroupResponse,
  encodeSenderKeyDistributionRequest,
  encodeSenderKeyDistributionResponse,
  envelopeBase64ToBytes,
  envelopeBytesToBase64,
} from './server-api';
export type {
  CreateGroupRequest,
  CreateGroupResponse,
  GroupMembersResponse,
  InviteMemberRequest,
  InviteMemberResponse,
  LeaveGroupRequest,
  LeaveGroupResponse,
  SenderKeyDistributionEnvelope,
  SenderKeyDistributionRequest,
  SenderKeyDistributionResponse,
} from './server-api';
