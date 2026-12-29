/**
 * 내 PC 가 휴대폰에 부탁하는 일반 단톡 일(2026-12-10) — 단톡 열쇠 · 서명 열쇠가 이 휴대폰에만 있어서 여기서 한다.
 *
 * - 옛 앱 멤버는 기기 봉투를 못 받아 PC 가 직접 못 보낸다. PC 가 쓴 글을 그 사람들에게만 단톡 열쇠로 보낸다. 새 앱
 *   멤버에게는 PC 가 이미 보냈다. 같은 메시지 id 라 두 길로 받아도 한 줄이다.
 * - 단톡 만들기 · 초대 · 나가기.
 *
 * 연결 문제면 부르는 쪽(`phone-device-service` 의 보낼 목록)이 나중에 다시 한다. 그래서 모두 두 번 해도 된다.
 */

import { apiClient, ApiRequestError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { createGroupRequestSchema } from '@/api/schemas/group';
import { fromBase64 } from '@/crypto/encoding';
import { deriveGroupId } from '@/crypto/group/group-identity';
import type { DeviceRoomCommandBody } from '@/features/linked-devices/device-message-protocol';
import { queryClient } from '@/lib/query-client';

import { inSendLane } from './crypto-state-lock';
import { getGroupMasterKey, saveGroupMasterKey } from './group-master-key-store';
import { sealAndSendGroupRow } from './group-resend-on-key-request';
import { sendInviteNotice } from './invite-notice-signal';
import { leaveConversation } from './leave-conversation';
import { isEditBodyText } from './message-edit';
import { protectOutgoingIfRoomGated } from './normal-gate-outgoing';
import {
  createNormalGroup,
  distributeSenderKeyToMembers,
  joinNormalGroup,
  NormalGroupInviteError,
  type NormalGroupLifecycleCryptoDeps,
} from './normal-group-lifecycle-client';
import { messageIdHexToBytes } from './normal-media-body-codec';
import { fetchIdentityPub } from './normal-message-api';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';
import {
  loadSkdmDelivered,
  persistSkdmDelivered,
  seedSkdmDelivered,
} from './skdm-delivery-tracker';
import { inviteNoticeText, useSystemNoticeStore } from './system-notice-store';
import { exitRoomIfOpen } from './use-exit-on-blast';
import { inviteToNormalGroup } from './use-normal-group';

/** 연결 · 서버 문제라 나중에 다시 하면 될 수 있는가. 그 밖(권한 · 없는 사람 · 열쇠 문제)은 다시 해도 같다. */
function retryable(err: unknown): boolean {
  const cause = err instanceof NormalGroupInviteError ? err.underlying : err;
  if (cause instanceof ApiRequestError) {
    return cause.status === 0 || cause.status >= 500 || [401, 429].includes(cause.status);
  }
  return cause instanceof TypeError; // fetch 가 못 붙었다
}

/**
 * 이 사람들이 내 단톡 열쇠를 갖게 한다. 이 휴대폰에서 방을 연 적이 없어 열쇠가 없으면 만든다. 평소 발송
 * (`use-normal-group`)의 배포 규칙 그대로다 — 못 준 사람은 글을 받고 열쇠를 다시 달라고 한다.
 */
async function ensureMyGroupKey(
  groupId: string,
  memberIds: string[],
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<void> {
  await inSendLane(`group:${groupId}`, async () => {
    const state = await deps.sessionStore.loadSenderChain(groupId);
    const hasKey = state !== null && state.ownChain.chainKey.length > 0;
    const unused = !hasKey || state.ownChain.messageNumber === 0;
    let known = await loadSkdmDelivered(groupId);
    // 기록이 없는 옛 방 — 지금 멤버는 이미 받았다고 본다(평소 발송과 같은 가정).
    if (known === undefined && !unused) return;
    known ??= await seedSkdmDelivered(groupId, []);
    if (unused) known.clear();
    const have = known;
    const targets = memberIds.filter((id) => !have.has(id));
    if (hasKey && targets.length === 0) return;
    const { delivered } = hasKey
      ? await distributeSenderKeyToMembers(groupId, targets, state, deps)
      : await joinNormalGroup({ groupId, otherMemberIds: targets }, deps);
    for (const id of delivered) known.add(id);
    persistSkdmDelivered(groupId);
  });
}

/** 전달한 글이 이만큼 쌓일 때마다 새 앱 멤버에게도 지금 열쇠를 준다. 받는 쪽이 건너뛸 수 있는 한도는 1000칸이다. */
const SYNC_EVERY = 500;

/**
 * 내 PC 가 쓴 단톡 글을 `to`(옛 앱 멤버)에게만 보낸다. 연결 문제로 못 보낸 사람을 돌려준다 — 서버가 거절한 사람(차단 ·
 * 없는 계정)은 다시 해도 같아서 뺀다.
 */
export async function relayPcGroupText(
  m: { groupId: string; messageId: string; timestamp: number; text: string },
  to: string[],
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<string[]> {
  const messageId = messageIdHexToBytes(m.messageId);
  const others = to.filter((id) => id !== deps.currentUserId);
  if (messageId === null || others.length === 0) return [];
  try {
    await ensureMyGroupKey(m.groupId, others, deps);
  } catch (err) {
    console.warn(`[pc-room] 단톡 열쇠 준비 실패 · group=${m.groupId}:`, (err as Error).message);
    return others;
  }
  // 이 방이 '모듈 없으면 가리기' 면 휴대폰에서 쓴 글처럼 싼다.
  const body = await protectOutgoingIfRoomGated(m.text, deps.currentUserId, m.groupId);
  const row = { messageId, body, timestamp: m.timestamp, silent: isEditBodyText(m.text) };
  const failed: { id: string; error: unknown }[] = [];
  const recipients: { id: string; pub: Uint8Array }[] = [];
  for (const id of others) {
    try {
      const pub = await (deps.identityLookup ?? fetchIdentityPub)(id);
      if (pub !== null) recipients.push({ id, pub }); // null = 없는 계정
    } catch (error) {
      failed.push({ id, error });
    }
  }
  if (recipients.length > 0) {
    failed.push(...((await sealAndSendGroupRow(m.groupId, row, recipients, deps, null)) ?? []));
    await syncOtherMembers(m.groupId, others, deps);
  }
  for (const { id, error } of failed) {
    console.warn(
      `[pc-room] PC 글 전달 실패 · group=${m.groupId} · to=${id}:`,
      (error as Error).message,
    );
  }
  return failed.filter((f) => retryable(f.error)).map((f) => f.id);
}

/**
 * 새 앱 멤버는 PC 글을 기기 봉투로 받아서 내 단톡 열쇠가 제자리다. 전달만 오래 쌓이면 다음에 휴대폰에서 쓴 글을 못
 * 여니 가끔 지금 열쇠를 다시 준다. 500의 배수 번호를 평소 발송이 쓰면 그 글이 맞춰 주므로 여기서만 봐도 된다.
 */
async function syncOtherMembers(
  groupId: string,
  relayed: string[],
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<void> {
  await inSendLane(`group:${groupId}`, async () => {
    const state = await deps.sessionStore.loadSenderChain(groupId);
    if (state === null || state.ownChain.messageNumber % SYNC_EVERY !== 0) return;
    const rest = [...((await loadSkdmDelivered(groupId)) ?? [])].filter(
      (id) => !relayed.includes(id),
    );
    if (rest.length > 0) await distributeSenderKeyToMembers(groupId, rest, state, deps);
  }).catch((err: unknown) => {
    console.warn(`[pc-room] 단톡 열쇠 맞추기 실패 · group=${groupId}:`, (err as Error).message);
  });
}

/** PC 가 준 방 열쇠. 방 id 와 안 맞으면 버린다 — 만들 때 열쇠가 없어 실패로 알린다. */
export async function savePcRoomKey(room: string, key: string): Promise<void> {
  const masterKey = fromBase64(key);
  if (masterKey.length === 32 && deriveGroupId(masterKey, 'g') === room)
    await saveGroupMasterKey(room, masterKey);
}

/** 단톡 만들기 · 초대 · 나가기. */
export async function runPcRoomCommand(
  c: DeviceRoomCommandBody,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<{ ok: boolean; failed?: string[] }> {
  try {
    if (c.op === 'create') return await createRoom(c, deps);
    if (c.op === 'invite') return await inviteAll(c, deps);
    return await leaveRoom(c, deps.currentUserId);
  } catch (err) {
    if (retryable(err)) throw err;
    console.warn(`[pc-room] ${c.op} 못 함 · room=${c.room}:`, (err as Error).message);
    return { ok: false };
  }
}

async function createRoom(
  c: DeviceRoomCommandBody,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<{ ok: boolean }> {
  if ((await getGroupMasterKey(c.room)) === null) return { ok: false };
  const memberIds = (c.members ?? []).map((m) => m.id);
  try {
    await apiClient.request(endpoints.conversationsGroup, {
      method: 'POST',
      body: createGroupRequestSchema.parse({
        id: c.room,
        title: c.title,
        member_usernames: memberIds,
        max_members: null,
      }),
    });
  } catch (err) {
    // 409 = 같은 id 의 방이 있다 — 지난번에 여기까지 하고 끊겼다. 열쇠 나누기부터 잇는다.
    if (!(err instanceof ApiRequestError && err.status === 409)) throw err;
  }
  void queryClient.invalidateQueries({ queryKey: ['conversations'] });
  if ((await deps.sessionStore.loadSenderChain(c.room)) === null) {
    await createNormalGroup({ groupId: c.room, memberIds }, deps);
  }
  return { ok: true };
}

async function inviteAll(
  c: DeviceRoomCommandBody,
  deps: NormalGroupLifecycleCryptoDeps,
): Promise<{ ok: boolean; failed?: string[] }> {
  await ensureMyGroupKey(c.room, [], deps);
  const failed: string[] = [];
  for (const m of c.members ?? []) {
    try {
      const { delivered } = await inviteToNormalGroup(c.room, m.id, deps);
      if (delivered.includes(m.id)) {
        sendInviteNotice({ roomId: c.room, inviteeId: m.id, displayName: m.name });
        // 내 화면의 "초대되었습니다" 줄은 방 화면에서 초대할 때처럼 직접 남긴다(내 신호는 되돌아와도 무시된다).
        useSystemNoticeStore.getState().addOwn(c.room, {
          text: inviteNoticeText({ displayName: m.name }),
          ts: Date.now(),
          sortTs: Date.now(),
          byUserId: null,
        });
      }
    } catch (err) {
      // 방에는 들어갔고 열쇠만 못 갔다 — 다음에 글을 보낼 때 열쇠도 다시 간다.
      if (err instanceof NormalGroupInviteError && err.stage === 'key-distribution') continue;
      if (retryable(err)) throw err;
      failed.push(m.id);
    }
  }
  return { ok: failed.length === 0, ...(failed.length > 0 && { failed }) };
}

async function leaveRoom(c: DeviceRoomCommandBody, username: string): Promise<{ ok: boolean }> {
  const isGroup = c.room.startsWith('g_');
  if (!isGroup) {
    // PC 에서 나간 뒤 다시 주고받은 대화면 그대로 둔다 — 휴대폰이 늦게 열려 이 부탁을 이제 본 것이다.
    const rows = await useNormalSignalMessageStore.getState().dao?.loadByConversation(c.room);
    if ((rows ?? []).some((m) => m.timestamp > c.ts)) return { ok: true };
  }
  exitRoomIfOpen(c.room);
  const error = await leaveConversation({
    roomId: c.room,
    isSecret: false,
    isGroup,
    username,
    ...(!isGroup && { peerUserId: c.room }),
    queryClient,
  });
  // 서버에서 못 나갔으면 다시 한다. 거절(이미 멤버가 아님 등)은 나간 것으로 친다.
  if (error !== null && retryable(error)) throw error;
  return { ok: true };
}
