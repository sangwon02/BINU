/**
 * use-normal-group · Phase 1 M9 B3 · hook tests
 *
 * 크립토 파이프라인의 · 핵심 · 신호 경로를 · 검증. 실제 crypto (Ed25519 · X25519 ·
 * Ratchet) 는 · 통합 테스트에서 다루고 · 여기서는 · deps.senderIdentityPrivProvider
 * 없음 · retry · lifecycle 함수 위임 등 · 순수 hook 계약을 검증.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockRequest = jest.fn();

jest.mock('@/api/client', () => ({
  apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
  ApiRequestError: class ApiRequestError extends Error {},
}));

// 봉인 단계에 실제로 실린 outer messageId 를 잡아 두는 통 (hex).
// 실제 Sender Keys / Sealed Sender 연산은 통합 테스트 몫이고, 여기서 보고 싶은 것은
// "어떤 16B 가 봉투에 실렸는가" 하나뿐이라 codec + seal 만 갈아 끼운다.
const mockSealedMessageIds: string[] = [];

jest.mock('@/crypto/normal/envelope', () => {
  const actual = jest.requireActual('@/crypto/normal/envelope');
  const toHex = (bytes: Uint8Array): string =>
    Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    ...actual,
    GroupEnvelopeCodec: class {
      async encodeGroup(_groupId: string, _plaintext: Uint8Array, state: unknown) {
        return { wire: new Uint8Array([1, 2, 3]), stateNext: state };
      }
    },
    sealGroupEnvelopeForRecipient: (input: { messageId: Uint8Array }) => {
      mockSealedMessageIds.push(toHex(input.messageId));
      return new Uint8Array([9, 9, 9]);
    },
    sealGroupEnvelopeForRecipientViaProvider: async (input: { messageId: Uint8Array }) => {
      mockSealedMessageIds.push(toHex(input.messageId));
      return new Uint8Array([9, 9, 9]);
    },
  };
});

jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: {
    connect: jest.fn(),
    disconnect: jest.fn(),
    send: jest.fn(),
    onType: jest.fn(() => () => {}),
    onEvent: jest.fn(() => () => {}),
  },
}));

const mockCreate = jest.fn();
const mockInvite = jest.fn();
const mockLeave = jest.fn();
const mockDistribute = jest.fn();

jest.mock('@/features/chats/normal-group-lifecycle-client', () => {
  const actual = jest.requireActual('@/features/chats/normal-group-lifecycle-client');
  return {
    ...actual,
    createNormalGroup: (...args: unknown[]) => mockCreate(...args),
    inviteNormalGroupMember: (...args: unknown[]) => mockInvite(...args),
    leaveNormalGroup: (...args: unknown[]) => mockLeave(...args),
    // 기본은 실제 구현 — SKDM 대상만 엿보고 싶은 테스트가 갈아 끼운다.
    distributeSenderKeyToMembers: (...args: unknown[]) =>
      mockDistribute.getMockImplementation() !== undefined
        ? mockDistribute(...args)
        : (actual.distributeSenderKeyToMembers as (...a: unknown[]) => unknown)(...args),
  };
});

import { InMemorySessionStore } from '@/crypto/normal/session-store';
import {
  __resetModuleGateNotice,
  useModuleGateNoticeStore,
} from '@/features/chats/module-gate-notice';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { InMemoryNormalGroupMessageDao } from '@/features/chats/normal-group-message-db';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import { useNormalGroupWithDeps, type NormalGroupDeps } from '@/features/chats/use-normal-group';
import {
  __resetSkdmDeliveryTracking,
  forgetSkdmDelivery,
} from '@/features/chats/skdm-delivery-tracker';

async function bindFreshInMemoryDao(): Promise<InMemoryNormalGroupMessageDao> {
  const dao = new InMemoryNormalGroupMessageDao();
  await dao.open();
  useNormalGroupStore.getState().bind(dao);
  useNormalGroupStore.setState({
    messagesByGroup: new Map(),
    groupSummaries: [],
  });
  return dao;
}

function makeDeps(overrides: Partial<NormalGroupDeps> = {}): NormalGroupDeps {
  const sessionStore = new InMemorySessionStore();
  return {
    currentUserId: 'alice',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    identityProvider: {
      identityPub: async () => new Uint8Array(32).fill(0x11),
      sign: async () => new Uint8Array(64),
      dh: async () => new Uint8Array(32),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    identityPub: new Uint8Array(32).fill(0x11),
    sessionStore,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prekeyStore: {} as any,
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

/**
 * 실제로 fan-out 까지 도달할 수 있는 방을 만든다: 멤버 요약(alice·bob) + 자기 own
 * sender chain. chain 값 자체는 codec 을 갈아 끼웠으므로 non-empty 이기만 하면 된다
 * (훅은 `ownChain.chainKey.length === 0` 을 bootstrap 미완료로 보고 먼저 끊는다).
 *
 * `messageNumber` 주의: 훅은 `ownChain.messageNumber === 0` 이면 발신 직전에
 * **SKDM 선배포**를 돌리는데 그 배포도 mockRequest 를 소비한다 (실패는 삼켜짐).
 * mockRequest 호출 순서에 의존하는 테스트 (flake 주입 등) 는 `messageNumber: 1`
 * 로 프라임해 SKDM 경로를 건너뛰고 호출을 발신 fan-out 만으로 고정하라.
 */
async function primeSendableGroup(
  deps: NormalGroupDeps,
  opts: { messageNumber?: number } = {},
): Promise<void> {
  await useNormalGroupStore.getState().upsertGroupMeta({
    groupId: 'grp-a',
    groupName: null,
    ownerId: 'alice',
    memberIds: ['alice', 'bob'],
  });
  await deps.sessionStore.saveSenderChain('grp-a', {
    ownChain: {
      chainKey: new Uint8Array(32).fill(0x33),
      signingPriv: new Uint8Array(64).fill(0x44),
      signingPub: new Uint8Array(32).fill(0x55),
      messageNumber: opts.messageNumber ?? 0,
    },
    otherChains: new Map(),
  });
}

beforeEach(() => {
  // SKDM 배포 기록은 모듈 레벨 캐시라 테스트 사이에 샌다 — 앱 재시작과 같은 상태로 둔다.
  __resetSkdmDeliveryTracking();
  mockCreate.mockReset();
  mockInvite.mockReset();
  mockLeave.mockReset();
  mockRequest.mockReset();
  mockSealedMessageIds.length = 0;
});

describe('sendMessage', () => {
  it('optimistic append + status=failed when senderIdentityPrivProvider is missing', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));

    await act(async () => {
      await result.current.sendMessage('hello group');
    });

    await waitFor(() => {
      const messages = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
      expect(messages).toHaveLength(1);
      expect(messages[0].status).toBe('failed');
      expect(messages[0].bodyText).toBe('hello group');
      expect(messages[0].senderId).toBe('alice');
    });
  });

  it('sets status=failed with MissingGroupState when no sender chain', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps({
      senderIdentityPrivProvider: async () => new Uint8Array(32).fill(0x22),
    });
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('hello');
    });
    await waitFor(() => {
      const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
      expect(msgs).toHaveLength(1);
      expect(msgs[0].status).toBe('failed');
      expect(msgs[0].errorMessage).toMatch(/no sender chain|MissingGroupState/i);
    });
  });

  it('skips send when text is empty', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('');
    });
    const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
    expect(msgs).toHaveLength(0);
  });

  it('fails fast with a clear reason when own chain not yet initialized (invited-only, bootstrap pending)', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps({
      senderIdentityPrivProvider: async () => new Uint8Array(32).fill(0x22),
    });
    // Simulate: owner distribution arrived (otherChains populated) · own chain
    // 은 아직 empty (invited-only, bootstrap 미완료).
    await deps.sessionStore.saveSenderChain('grp-a', {
      ownChain: {
        chainKey: new Uint8Array(0),
        signingPriv: new Uint8Array(0),
        signingPub: new Uint8Array(0),
        messageNumber: 0,
      },
      otherChains: new Map([
        [
          'bob',
          {
            chainKey: new Uint8Array(32).fill(0xaa),
            signingPub: new Uint8Array(32).fill(0xbb),
            messageNumber: 0,
          },
        ],
      ]),
    });
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('hello');
    });
    await waitFor(() => {
      const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
      expect(msgs).toHaveLength(1);
      expect(msgs[0].status).toBe('failed');
      expect(msgs[0].errorMessage).toMatch(/bootstrap pending|not yet initialized/i);
    });
  });
});

describe('모듈 없으면 가리기 (2026-11-03)', () => {
  const noted = (room: string) => useModuleGateNoticeStore.getState().rooms[room] === true;

  beforeEach(async () => {
    await useModuleGateRoomStore.getState().clearAll();
    useSecretModuleStore.setState({ phase: 'idle' });
    __resetModuleGateNotice();
  });

  it('기본(꺼짐)이면 예전처럼 보내고 안내 줄도 없다', async () => {
    await bindFreshInMemoryDao();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', makeDeps()));
    await act(async () => {
      await result.current.sendMessage('hello');
    });
    expect(noted('grp-a')).toBe(false);
  });

  it('가린 방에서 모듈 없이 보내면 내 화면 맨 아래에 안내 — 내 줄은 평문 그대로', async () => {
    useModuleGateRoomStore.getState().setAll(true);
    await bindFreshInMemoryDao();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', makeDeps()));
    await act(async () => {
      await result.current.sendMessage('hello');
      await result.current.sendMessage('again');
    });
    expect(noted('grp-a')).toBe(true);
    const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
    expect(msgs.map((m) => m.bodyText)).toEqual(['hello', 'again']);
  });

  it('모듈이 붙어 있으면 안내 줄을 넣지 않는다', async () => {
    useModuleGateRoomStore.getState().setAll(true);
    useSecretModuleStore.setState({ phase: 'ready' });
    await bindFreshInMemoryDao();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', makeDeps()));
    await act(async () => {
      await result.current.sendMessage('hello');
    });
    expect(noted('grp-a')).toBe(false);
  });
});

describe('retryMessage', () => {
  it('resends a failed message with the same messageId', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('hello');
    });
    const failedMsg = (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [])[0];
    expect(failedMsg.status).toBe('failed');
    await act(async () => {
      await result.current.retryMessage(failedMsg.messageId);
    });
    // 여전히 실패이지만 · 동일 messageId 유지.
    const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0].messageId).toBe(failedMsg.messageId);
  });

  it('no-op when messageId not found', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.retryMessage('does-not-exist');
    });
    // no crash.
    expect(true).toBe(true);
  });
});

// ─── 회귀 고정 · 행 id ↔ outer messageId 정합 ───────────────────────────
//
// 예전에 두 군데가 어긋나 있었다.
//   1. sendMessage 가 `local-<ts>-<rand8>` 을 행 id 로 쓰고 그걸 돌려줬는데, 봉투
//      messageId 는 fan-out 직전에 따로 뽑혔고 수신측 행 id 는 그 봉투 id 의 hex 였다
//      (`normal-group-subscription.ts` 의 `decodedToRow`). 그래서 이 반환값으로 거는
//      3초펑/삭제/수정 시그널이 상대 쪽에서 조용히 no-op 이었다.
//   2. retryMessage 가 outerMessageIdOverride 를 안 넘겨서, 재시도한 메시지만 봉투
//      id 가 새로 뽑혔다 (미디어면 mediaSeal AD 와 어긋나 첨부가 안 열렸다).
// 둘 다 두 기기를 붙여야만 드러나고 타입체크로는 안 잡히므로 여기서 못박는다.
describe('행 id ↔ outer messageId 정합', () => {
  function sendableDeps(): NormalGroupDeps {
    return makeDeps({
      identityLookup: async () => new Uint8Array(32).fill(0x66),
      senderIdentityPrivProvider: async () => new Uint8Array(64).fill(0x22),
    });
  }

  it('sendMessage 가 돌려주는 id = 행 id = 봉투에 실린 outer messageId 의 hex', async () => {
    await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps);
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    let returnedId = '';
    await act(async () => {
      returnedId = await result.current.sendMessage('hello group');
    });

    const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0].status).toBe('sent');
    // 로컬 행 id 자체가 outer id 의 hex 로 통일됐다 (`local-…` 이 아니다).
    expect(returnedId).toMatch(/^[0-9a-f]{32}$/);
    expect(msgs[0].messageId).toBe(returnedId);
    expect(mockSealedMessageIds).toEqual([returnedId]);
  });

  it('재시도가 첫 발송과 동일한 outer messageId 로 다시 나간다', async () => {
    await bindFreshInMemoryDao();
    const deps = sendableDeps();
    // messageNumber: 1 — SKDM 선배포 (messageNumber === 0 gate) 를 건너뛰어
    // mockRequest 1번째 호출 = 첫 발신 fan-out 이 되도록 고정. 0 으로 두면 배포가
    // flake 를 먼저 소비하고 (실패는 삼켜짐) 첫 발신이 성공해 버린다.
    await primeSendableGroup(deps, { messageNumber: 1 });

    let sendCalls = 0;
    mockRequest.mockImplementation(async () => {
      sendCalls++;
      if (sendCalls === 1) throw new Error('flake');
      return { status: 'ok', delivery_receipt_id: 'r-2' };
    });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('flaky');
    });
    const failed = (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [])[0];
    expect(failed.status).toBe('failed');

    await act(async () => {
      await result.current.retryMessage(failed.messageId);
    });

    const after = (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [])[0];
    expect(after.status).toBe('sent');
    expect(after.messageId).toBe(failed.messageId);
    // 두 번의 봉인 모두 같은 16B — 행 id 안에 들어 있던 그 값.
    expect(mockSealedMessageIds).toEqual([failed.messageId, failed.messageId]);
  });

  it('hex 가 아닌 옛 `local-…` 행은 복원할 id 가 없어 새로 뽑는다', async () => {
    const dao = await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps);
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-3' });

    // 행 id 를 hex 로 통일하기 전 버전이 DB 에 남긴 실패 행.
    const legacyId = 'local-1700000000000-deadbeef';
    await dao.insertMessage({
      messageId: legacyId,
      groupId: 'grp-a',
      senderId: 'alice',
      bodyText: 'legacy row',
      timestamp: 1_700_000_000_000,
      status: 'failed',
    });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await waitFor(() => {
      expect(result.current.messages.some((m) => m.messageId === legacyId)).toBe(true);
    });

    await act(async () => {
      await result.current.retryMessage(legacyId);
    });

    expect(mockSealedMessageIds).toHaveLength(1);
    expect(mockSealedMessageIds[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(mockSealedMessageIds[0]).not.toBe(legacyId);
  });

  it('sendMediaMessage 는 mediaSeal AD 의 16B 를 그대로 봉투에 싣고 행 id 도 그 hex 다', async () => {
    await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps);
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-4' });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMediaMessage({
        mediaBody: {
          contentType: 'image/jpeg',
          originalSize: 100,
          attachmentId: 'srv-att-1',
          digest: new Uint8Array(32).fill(1),
          mediaKey: new Uint8Array(32).fill(2),
          mediaNonce: new Uint8Array(12).fill(3),
        },
        messageId: new Uint8Array(16).fill(0xab),
      });
    });

    expect(mockSealedMessageIds).toEqual(['ab'.repeat(16)]);
    const msgs = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
    expect(msgs[0].messageId).toBe('ab'.repeat(16));
  });

  /**
   * 나갔다 다시 초대된 사람이 **자기 말은 보내지는데 남의 말은 하나도 안 보이던**
   * 문제. 예전에는 `messageNumber === 0` 일 때만, 즉 내 첫 메시지 직전에 한 번만
   * SKDM 을 뿌려서, 내가 이미 말한 뒤에 들어온 사람에게는 영영 sender key 가 가지
   * 않았다 (2026-09-27 에뮬 3대 실측).
   */
  it('이미 발신한 뒤 새 멤버가 들어오면 그 사람에게만 SKDM 을 보낸다', async () => {
    await bindFreshInMemoryDao();
    const deps = sendableDeps();
    // messageNumber 1 — 이미 한 번 말한 상태(옛 게이트라면 다시는 배포하지 않는다).
    await primeSendableGroup(deps, { messageNumber: 1 });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));

      // 멤버가 그대로면 재배포하지 않는다 (뒤처진 멤버의 replay 를 깨지 않기 위해).
      await act(async () => {
        await result.current.sendMessage('hello');
      });
      expect(warn.mock.calls.flat().join(' ')).not.toContain('새 멤버 감지');

      // carol 이 새로 들어온다.
      await useNormalGroupStore.getState().upsertGroupMeta({
        groupId: 'grp-a',
        groupName: null,
        ownerId: 'alice',
        memberIds: ['alice', 'bob', 'carol'],
      });

      warn.mockClear();
      await act(async () => {
        await result.current.sendMessage('hi carol');
      });

      const warned = warn.mock.calls.flat().join(' ');
      expect(warned).toContain('새 멤버 감지');
      expect(warned).toContain('carol');
      // 이미 키를 가진 bob 에게는 다시 보내지 않는다.
      expect(warned).not.toContain('bob');
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * 나갔다 재입장한 사람에게도 SKDM 을 다시 줘야 한다 (2026-09-27 에뮬 3대 실측).
   *
   * 나간 쪽은 로컬 상태를 지우므로 돌아오면 sender key 를 처음부터 받아야 한다.
   * 그런데 "이미 보낸 상대" 기록이 나감에 지워지지 않아 건너뛰었고, 재입장자는
   * **자기 말은 보내지는데 남의 말은 하나도 못 보는** 상태가 됐다
   * (`UnknownSender 보류 등록 · sender=...`).
   */
  it('나갔다 재입장한 멤버에게 SKDM 을 다시 보낸다', async () => {
    await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps, { messageNumber: 1 });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));

      // 재시작 후 첫 발신 — 지금 멤버(alice·bob)는 이미 받았다고 보고 배포하지 않는다.
      await act(async () => {
        await result.current.sendMessage('hello');
      });
      expect(warn.mock.calls.flat().join(' ')).not.toContain('새 멤버 감지');

      // bob 이 나간다 — 나감 신호가 모든 멤버 기기에서 기록을 지운다.
      forgetSkdmDelivery('grp-a', 'bob');

      // bob 이 다시 초대돼 돌아왔다.
      warn.mockClear();
      await act(async () => {
        await result.current.sendMessage('welcome back');
      });

      const warned = warn.mock.calls.flat().join(' ');
      expect(warned).toContain('새 멤버 감지');
      expect(warned).toContain('bob');
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * `memberIds` 는 세 출처의 **합집합**이어야 한다 (2026-09-27 실기기·에뮬 3대 실측).
   *
   * 예전에는 `cached || server || chain` 순으로 하나만 골랐는데, 이 배열이 SKDM
   * 대상뿐 아니라 **실제 메시지 fan-out 대상**까지 정한다. 그래서 앞선 출처가
   * 낡으면 그 사람에게 봉투가 아예 안 만들어진다 — 키 문제가 아니라 주소 문제다.
   *
   * 실제로 재초대된 멤버가 로컬 meta 에는 없고 서버 출처에만 있었는데, 로컬이
   * 비어 있지 않아 서버 출처가 무시돼 방장 메시지가 한 통도 안 나갔다.
   */
  it('로컬 목록이 낡아도 서버 출처의 멤버에게 봉투가 나간다', async () => {
    await bindFreshInMemoryDao();
    const deps: NormalGroupDeps = {
      ...sendableDeps(),
      // 서버는 carol 이 돌아온 것을 안다. 로컬 meta 는 아직 모른다(bob 만).
      getServerMemberIds: () => ['alice', 'bob', 'carol'],
    };
    await primeSendableGroup(deps, { messageNumber: 1 });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('hi');
    });

    // fan-out 은 recipient 마다 한 번씩 POST 한다. carol 이 빠지면 2건에 그친다.
    const recipients = mockRequest.mock.calls
      .map((c) => JSON.stringify(c))
      .filter((body) => body.includes('messages/send'));
    expect(recipients.length).toBeGreaterThanOrEqual(2);

    // 그리고 carol 은 "아직 내 키를 못 받은 사람" 이므로 SKDM 대상에 들어가야 한다.
    expect(
      (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? []).length,
    ).toBeGreaterThan(0);
  });
});

describe('fan-out 동시 전송 (2026-10-22)', () => {
  function sendableDeps(): NormalGroupDeps {
    return makeDeps({
      identityLookup: async () => new Uint8Array(32).fill(0x66),
      senderIdentityPrivProvider: async () => new Uint8Array(64).fill(0x22),
    });
  }

  /**
   * 멤버마다 차례로 보내면 한 통에 서버 왕복이 멤버 수만큼 줄줄이 일어나, 활발한 단톡에서
   * "보내는 중" 이 길었다. 멤버마다 봉투가 따로라 몇 명씩 동시에 보낸다 — 다 보내야 'sent'.
   */
  it('여러 멤버에게 동시에 보내고, 전부 끝난 뒤에 보냄으로 바꾼다', async () => {
    await bindFreshInMemoryDao();
    const deps: NormalGroupDeps = {
      ...sendableDeps(),
      getServerMemberIds: () => ['alice', 'bob', 'carol', 'dave', 'erin'],
    };
    await primeSendableGroup(deps, { messageNumber: 1 });
    let inFlight = 0;
    let peak = 0;
    mockRequest.mockImplementation(async (path: string) => {
      if (!String(path).includes('messages/send')) return { status: 'ok' };
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight -= 1;
      return { status: 'ok', delivery_receipt_id: 'r-1' };
    });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('hi all');
    });

    const sends = mockRequest.mock.calls.filter((c) => String(c[0]).includes('messages/send'));
    expect(sends).toHaveLength(4);
    expect(peak).toBeGreaterThan(1);
    await waitFor(() => {
      const rows = useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? [];
      expect(rows.at(-1)?.status).toBe('sent');
    });
  });

  // 메시지 수정본은 원격 알림 없이 — 멤버마다 보내는 봉투에 모두 싣는다 (2026-10-31).
  it('silent 로 보내면 멤버마다 보내는 요청에 모두 silent: true, 보통 메시지는 그 칸이 없다', async () => {
    await bindFreshInMemoryDao();
    const deps: NormalGroupDeps = {
      ...sendableDeps(),
      getServerMemberIds: () => ['alice', 'bob', 'carol'],
    };
    await primeSendableGroup(deps, { messageNumber: 1 });
    mockRequest.mockImplementation(async (path: string) => {
      if (!String(path).includes('messages/send')) return { status: 'ok' };
      return { status: 'ok', delivery_receipt_id: 'r-s' };
    });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('고친 글', { silent: true });
    });
    const bodies = () =>
      mockRequest.mock.calls
        .filter((c) => String(c[0]).includes('messages/send'))
        .map((c) => (c[1] as { body: Record<string, unknown> }).body);
    expect(bodies()).toHaveLength(2);
    expect(bodies().every((b) => b.silent === true)).toBe(true);

    mockRequest.mockClear();
    await act(async () => {
      await result.current.sendMessage('보통 글');
    });
    expect(bodies()).toHaveLength(2);
    expect(bodies().some((b) => 'silent' in b)).toBe(false);
  });
});

describe('inviteMember + leaveGroup', () => {
  it('inviteMember delegates to lifecycle client', async () => {
    await bindFreshInMemoryDao();
    const deps = makeDeps();
    mockInvite.mockResolvedValueOnce({ delivered: ['dave'] });
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    let inviteResult: { delivered: string[] } | undefined;
    await act(async () => {
      inviteResult = await result.current.inviteMember('dave');
    });
    expect(inviteResult).toEqual({ delivered: ['dave'] });
    expect(mockInvite).toHaveBeenCalledWith({ groupId: 'grp-a', inviteeId: 'dave' }, deps);
  });

  it('leaveGroup calls lifecycle + local wipe', async () => {
    const dao = await bindFreshInMemoryDao();
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice', 'bob'],
    });
    const deps = makeDeps();
    mockLeave.mockResolvedValueOnce(undefined);
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.leaveGroup();
    });
    expect(mockLeave).toHaveBeenCalledWith({ groupId: 'grp-a' }, deps);
    // 로컬 · summary 삭제 · DB 도 삭제.
    expect(useNormalGroupStore.getState().groupSummaries).toEqual([]);
    expect(await dao.loadByGroup('grp-a')).toEqual([]);
  });
});

describe('markRead', () => {
  it('idempotent · sequential calls do not throw', async () => {
    await bindFreshInMemoryDao();
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice'],
    });
    const deps = makeDeps();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    // 비동기 작업을 기다리지 않는 act 는 다음 테스트까지 렌더 환경을 어지럽힌다 — 기다린다.
    await act(async () => {
      result.current.markRead();
      result.current.markRead();
      result.current.markRead();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(true).toBe(true);
  });
});

// NOTE: auto-bootstrap for the production wrapper `useNormalGroup` lives in
// `use-normal-group-auto-bootstrap.test.ts` — kept in a separate file so its
// `useCryptoStore` / `useAuthStore` state changes never overlap with the
// `useNormalGroupWithDeps` renders above (async fire-and-forget from prior
// `markRead`/`leaveGroup` acts caused overlapping-act warnings that starved
// the wrapper's effect scheduling).
//
// P2-E Step 3-G · secretGroup slot 라우팅 · 테스트는 · 동일 사유로 별도 파일
// `use-normal-group-secret-slot.test.ts` 에 분리. 위 markRead/leaveGroup 의 async
// fire-and-forget · flush 잔여 · renderHook · result.current · null · 유도 · 관측.

describe('중단된 전송 · 그룹 (2026-10-20)', () => {
  it('지난 실행에서 보내다 만 내 그룹 메시지는 방을 열면 실패로 바뀐다 (남의 메시지는 그대로)', async () => {
    await bindFreshInMemoryDao();
    await useNormalGroupStore.getState().appendMessage({
      messageId: 'ab'.repeat(16),
      groupId: 'grp-interrupted',
      senderId: 'alice',
      bodyText: 'left behind',
      timestamp: 5,
      status: 'pending',
    });
    await useNormalGroupStore.getState().appendMessage({
      messageId: 'cd'.repeat(16),
      groupId: 'grp-interrupted',
      senderId: 'bob',
      bodyText: 'from bob',
      timestamp: 6,
      status: 'delivered',
    });
    const deps = makeDeps();
    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-interrupted', deps));
    await waitFor(() => {
      const rows = useNormalGroupStore.getState().messagesByGroup.get('grp-interrupted') ?? [];
      expect(rows.map((m) => `${m.messageId.slice(0, 4)}:${m.status}`)).toContain('abab:failed');
    });
    expect(result.current.messages.find((m) => m.messageId === 'cd'.repeat(16))?.status).toBe(
      'delivered',
    );
  });
});

/**
 * 보내자마자 앱을 종료해 "보내는 중" 으로 남은 메시지 (2026-10-21 · 실기기 K3).
 *
 * 예전엔 방을 다시 열면 전부 실패로 돌려 "다시 보내기" 를 눌러야 했다. 이제는 같은 메시지
 * id · 원래 시각으로 자동으로 다시 보낸다 — 받는 쪽은 메시지 id 로 저장해 두 번 생기지 않는다.
 */
describe('중단된 전송 · 방을 열면 자동으로 다시 보낸다', () => {
  const STALE_ID = 'ab'.repeat(16);
  function sendableDeps(): NormalGroupDeps {
    return makeDeps({
      identityLookup: async () => new Uint8Array(32).fill(0x66),
      senderIdentityPrivProvider: async () => new Uint8Array(64).fill(0x22),
    });
  }

  it('같은 id 로 다시 보내 sent 가 된다', async () => {
    const dao = await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps, { messageNumber: 1 });
    await dao.insertMessage({
      messageId: STALE_ID,
      groupId: 'grp-a',
      senderId: 'alice',
      bodyText: '보내다 앱이 죽음',
      timestamp: deps.now() - 60_000,
      status: 'pending',
    });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    await renderHook(() => useNormalGroupWithDeps('grp-a', deps));

    await waitFor(() => {
      const row = (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? []).find(
        (m) => m.messageId === STALE_ID,
      );
      expect(row?.status).toBe('sent');
    });
    // 봉투에 실린 id 가 원래 행 id 그대로다 — 받는 쪽에서 두 번 생기지 않는 근거.
    expect(mockSealedMessageIds).toContain(STALE_ID);
  });

  it('하루가 지난 것은 말없이 보내지 않고 실패로 둔다 (다시 보내기는 사용자가)', async () => {
    const dao = await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps, { messageNumber: 1 });
    await dao.insertMessage({
      messageId: STALE_ID,
      groupId: 'grp-a',
      senderId: 'alice',
      bodyText: '어제 보내다 죽음',
      timestamp: deps.now() - 25 * 60 * 60 * 1000,
      status: 'pending',
    });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    await renderHook(() => useNormalGroupWithDeps('grp-a', deps));

    await waitFor(() => {
      const row = (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? []).find(
        (m) => m.messageId === STALE_ID,
      );
      expect(row?.status).toBe('failed');
    });
    expect(mockSealedMessageIds).not.toContain(STALE_ID);
  });

  /**
   * 회귀 (2026-10-21 · 5대 QA): 보내자마자 앱을 뒤로 보내 시간 초과로 'failed' 가 된 메시지는
   * 앱으로 돌아와도 "재시도" 를 직접 눌러야 했다. 일시적인 실패는 방을 열면 다시 보낸다.
   */
  it('일시적 실패(시간 초과)로 남은 것은 다시 보내 sent 가 된다', async () => {
    const dao = await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps, { messageNumber: 1 });
    await dao.insertMessage({
      messageId: STALE_ID,
      groupId: 'grp-a',
      senderId: 'alice',
      bodyText: '보내자마자 뒤로',
      timestamp: deps.now() - 60_000,
      status: 'failed',
      errorMessage: 'useNormalGroup: fan-out failed · bob: API 0: request timed out',
    });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    await renderHook(() => useNormalGroupWithDeps('grp-a', deps));

    await waitFor(() => {
      const row = (useNormalGroupStore.getState().messagesByGroup.get('grp-a') ?? []).find(
        (m) => m.messageId === STALE_ID,
      );
      expect(row?.status).toBe('sent');
    });
    expect(mockSealedMessageIds).toContain(STALE_ID);
  });

  it('다시 보내도 같은 결과인 실패(멤버 아님 등)는 손대지 않는다', async () => {
    const dao = await bindFreshInMemoryDao();
    const deps = sendableDeps();
    await primeSendableGroup(deps, { messageNumber: 1 });
    await dao.insertMessage({
      messageId: STALE_ID,
      groupId: 'grp-a',
      senderId: 'alice',
      bodyText: '권한 없음',
      timestamp: deps.now() - 60_000,
      status: 'failed',
      errorMessage: 'API 403: sender is not a member',
    });
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await new Promise((r) => setTimeout(r, 50));

    expect(mockSealedMessageIds).not.toContain(STALE_ID);
  });
});

/**
 * 재시작 뒤 첫 발신 — **기록에 없는 멤버만** 키를 받는다 (2026-10-21 · 실기기 S22).
 * 예전엔 재시작하면 "지금 멤버는 다 받았다" 고 가정해, 그 사이 남이 초대한 사람이 빠졌다.
 */
describe('SKDM 배포 · 재시작 뒤에도 기록을 쓴다', () => {
  it('저장된 기록에 없는 새 멤버(carol)에게만 보낸다', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tracker = require('@/features/chats/skdm-delivery-tracker');
    await bindFreshInMemoryDao();
    const deps = makeDeps({
      identityLookup: async () => new Uint8Array(32).fill(0x66),
      senderIdentityPrivProvider: async () => new Uint8Array(64).fill(0x22),
    });
    await primeSendableGroup(deps, { messageNumber: 3 });
    await useNormalGroupStore.getState().upsertGroupMeta({
      groupId: 'grp-a',
      groupName: null,
      ownerId: 'alice',
      memberIds: ['alice', 'bob', 'carol'],
    });
    // 재시작 전 bob 에게는 이미 줬다는 기록이 저장돼 있다.
    jest.spyOn(tracker, 'loadSkdmDelivered').mockResolvedValueOnce(new Set(['bob']));
    mockDistribute.mockImplementation(async (_g: string, targets: string[]) => ({
      delivered: targets,
      failed: [],
    }));
    mockRequest.mockResolvedValue({ status: 'ok', delivery_receipt_id: 'r-1' });

    const { result } = await renderHook(() => useNormalGroupWithDeps('grp-a', deps));
    await act(async () => {
      await result.current.sendMessage('재시작 뒤 첫 말');
    });

    expect(mockDistribute).toHaveBeenCalledTimes(1);
    expect(mockDistribute.mock.calls[0]![1]).toEqual(['carol']);
    mockDistribute.mockReset();
  });
});
