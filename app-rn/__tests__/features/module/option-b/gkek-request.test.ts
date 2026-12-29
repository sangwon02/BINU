/**
 * 멤버가 "내 GKEK 가 없다" 를 스스로 신고하고, **방장만** 재배포한다.
 *
 * ⚠️ 왜 만들었나 (2026-08-17 실기기 실측):
 * GKEK 배포는 방장 → 멤버 **단방향 relay** 이고 서버가 저장하지 않는다
 * (`POST /groups/{gid}/gkek_wrap` · `_push_to_recipient` fire-and-forget ·
 * 오프라인 큐 없음). 멤버가 그 순간 접속해 있지 않거나 모듈이 아직 안 붙었으면
 * 오퍼가 사라지는데, **달라고 요청할 방법이 하나도 없었다.**
 *
 * 증상: 그 방에서 발신이 영영 실패한다.
 *   [P2-E] self K_author relay · FAILED · unknown_room: mock: GKEK 없음
 *   [secret-group-e2ee] sendMessage failed · SecretGroupInsertError(kauthor_missing_self)
 *
 * 어제 SKDM 축에 같은 구멍을 메웠는데(`use-group-session-bootstrap`) GKEK 축에는
 * 그 대칭이 없었다.
 */

const mockApiRequest = jest.fn(async (..._args: unknown[]) => ({}) as unknown);
jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockApiRequest(...args) },
}));

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { onType: () => () => undefined },
}));

const mockGetOwnerPriv = jest.fn(async (..._args: unknown[]) => null as Uint8Array | null);
jest.mock('@/features/chats/group-master-key-store', () => ({
  getGroupOwnerPriv: (...args: unknown[]) => mockGetOwnerPriv(...args),
}));

const mockMintGkek = jest.fn(async (..._args: unknown[]) => undefined);
const mockWrapForPeer = jest.fn(async (..._args: unknown[]) => new Uint8Array(92));
jest.mock('@/features/module/option-b/group-secret-module-provider', () => ({
  getGroupSecretModuleClient: () => ({
    mintGkek: (...args: unknown[]) => mockMintGkek(...args),
    wrapGkekForPeer: (...args: unknown[]) => mockWrapForPeer(...args),
  }),
}));

const mockFetchModulePub = jest.fn(async (..._args: unknown[]) => new Uint8Array(32).fill(3));
jest.mock('@/features/module/option-b/module-identity-api', () => ({
  fetchModuleIdentityPub: (...args: unknown[]) => mockFetchModulePub(...args),
}));

// ⚠️ `postGkekWrap` 는 module-identity-api 가 아니라 여기서 온다.
const mockPostGkekWrap = jest.fn(async (..._args: unknown[]) => ({ status: 'ok', pushed: 1 }));
jest.mock('@/api/schemas/group-author-key', () => ({
  postGkekWrap: (...args: unknown[]) => mockPostGkekWrap(...args),
  relayGroupAuthorKey: jest.fn(async () => ({ status: 'ok', pushed: 0 })),
}));

import type { WsSignalEvent } from '@/api/ws/events';
import {
  __resetGkekFanoutDedup,
  handleGkekRequestSignal,
} from '@/features/module/option-b/app-gkek-request-handler';
import {
  __resetGkekRequestDedup,
  GKEK_REQUEST_SIGNAL,
  requestGkek,
} from '@/features/module/option-b/gkek-request-signal';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';

const GROUP = `sg_${'a'.repeat(64)}`;
const OWNER = 'uowner000001';
const MEMBER = 'umember00001';

function signal(roomId: string): WsSignalEvent {
  return {
    type: 'signal',
    signal_type: GKEK_REQUEST_SIGNAL,
    sender: MEMBER,
    room_id: roomId,
  } as unknown as WsSignalEvent;
}

let warn: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  __resetGkekRequestDedup();
  __resetGkekFanoutDedup();
  useSelfSecretGroupsStore.setState({ groups: new Map() });
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('멤버 · GKEK 재배포 요청', () => {
  it('방 축 signal 로 보낸다 — 방장이 오프라인이어도 서버 큐에 남는다', () => {
    requestGkek(GROUP);

    expect(mockApiRequest).toHaveBeenCalledTimes(1);
    const [, opts] = mockApiRequest.mock.calls[0] as [string, { body: Record<string, unknown> }];
    expect(opts.body.type).toBe(GKEK_REQUEST_SIGNAL);
    // ⚠️ 최상위 room_id 여야 방 축으로 라우팅돼 큐에 담긴다. peer 축은 큐가 없어
    // 방장이 마침 접속 중이어야만 하고, 그러면 이 기능이 고치려는 문제가 반복된다.
    expect(opts.body.room_id).toBe(GROUP);
  });

  it('같은 방에 대해 짧은 시간 안에는 한 번만 보낸다', () => {
    requestGkek(GROUP);
    requestGkek(GROUP);
    requestGkek(GROUP);
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
  });

  it('다른 방은 따로 센다', () => {
    requestGkek(GROUP);
    requestGkek(`sg_${'b'.repeat(64)}`);
    expect(mockApiRequest).toHaveBeenCalledTimes(2);
  });
});

describe('방장 · GKEK 재배포 응답', () => {
  it('방장이면 mint + 멤버 전원에게 재배포한다', async () => {
    mockGetOwnerPriv.mockResolvedValue(new Uint8Array(32).fill(7));
    useSelfSecretGroupsStore.setState({ groups: new Map([[GROUP, [OWNER, MEMBER]]]) });

    const ran = await handleGkekRequestSignal(signal(GROUP), OWNER);

    expect(ran).toBe(true);
    expect(mockMintGkek).toHaveBeenCalledWith(GROUP);
    // 자기 자신은 제외하고 멤버에게만.
    expect(mockPostGkekWrap).toHaveBeenCalledTimes(1);
    const [gid, body] = mockPostGkekWrap.mock.calls[0] as [string, { recipient_id: string }];
    expect(gid).toBe(GROUP);
    expect(body.recipient_id).toBe(MEMBER);
  });

  it('방장이 아니면 아무것도 하지 않는다 — 신호는 방 전원에게 간다', async () => {
    mockGetOwnerPriv.mockResolvedValue(null);
    useSelfSecretGroupsStore.setState({ groups: new Map([[GROUP, [OWNER, MEMBER]]]) });

    const ran = await handleGkekRequestSignal(signal(GROUP), MEMBER);

    expect(ran).toBe(false);
    expect(mockMintGkek).not.toHaveBeenCalled();
    expect(mockPostGkekWrap).not.toHaveBeenCalled();
  });

  it('멤버가 여럿 동시에 요청해도 fanout 은 한 번만 돈다', async () => {
    mockGetOwnerPriv.mockResolvedValue(new Uint8Array(32).fill(7));
    useSelfSecretGroupsStore.setState({ groups: new Map([[GROUP, [OWNER, MEMBER]]]) });

    await handleGkekRequestSignal(signal(GROUP), OWNER);
    await handleGkekRequestSignal(signal(GROUP), OWNER);

    expect(mockMintGkek).toHaveBeenCalledTimes(1);
  });

  it('비밀 그룹이 아닌 방 id 는 무시한다', async () => {
    mockGetOwnerPriv.mockResolvedValue(new Uint8Array(32).fill(7));
    const ran = await handleGkekRequestSignal(signal('g_notsecret'), OWNER);
    expect(ran).toBe(false);
    expect(mockGetOwnerPriv).not.toHaveBeenCalled();
  });

  it('다른 signal_type 은 건드리지 않는다', async () => {
    const other = { ...signal(GROUP), signal_type: 'room_blast' } as unknown as WsSignalEvent;
    expect(await handleGkekRequestSignal(other, OWNER)).toBe(false);
  });

  it('멤버 목록을 모르면 fanout 하지 않는다 (수신자 0명 방지)', async () => {
    mockGetOwnerPriv.mockResolvedValue(new Uint8Array(32).fill(7));
    useSelfSecretGroupsStore.setState({ groups: new Map() });

    expect(await handleGkekRequestSignal(signal(GROUP), OWNER)).toBe(false);
    expect(mockPostGkekWrap).not.toHaveBeenCalled();
  });
});
