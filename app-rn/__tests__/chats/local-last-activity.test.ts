import { act, renderHook } from '@testing-library/react-native';

import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { sortChatRowsByRecent } from '@/features/chats/chats-selectors';
import { useNormalGroupStore } from '@/features/chats/normal-group-store-instance';
import type { NormalGroupSummary } from '@/features/chats/normal-group-message-db';
import { useSecretGroupMessageStore } from '@/features/chats/secret-group-message-store-instance';
import {
  buildLocalActivityLookup,
  useLocalLastActivity,
} from '@/features/chats/use-local-last-activity';

/**
 * 회귀: **같은 상대**와의 일반방과 비밀방이 목록에서 한 덩어리로 같이 움직였다.
 *
 * 원인은 조회 맵을 하나로 합쳐 놓고 상대 user_id 로 먼저 찾은 것. 일반 1:1 만 상대
 * user_id 로 저장되고 비밀 1:1 은 방 id 로 저장되는데, 비밀방이 상대 키로 찾다가
 * 같은 상대의 **일반방 시각**을 집어갔다. 둘은 서로 다른 대화이므로 순서도 따로 가야 한다.
 */

function row(over: Partial<ChatRow> & { id: string }): ChatRow {
  const base = {
    title: over.id,
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
    ...over,
  };
  return { ...base, rowKey: over.rowKey ?? chatRowKey(base) };
}

const NORMAL_WITH_BOB = row({ id: 'r_normal', peerUsername: 'bob' });
const SECRET_WITH_BOB = row({ id: 'r_secret', peerUsername: 'bob', isSecret: true });

describe('buildLocalActivityLookup — 일반/비밀은 상대가 같아도 따로 본다', () => {
  it('일반방에서만 대화하면 같은 상대의 비밀방은 움직이지 않는다', () => {
    const at = buildLocalActivityLookup({
      normal: [{ conversationId: 'bob', lastMessageAt: 9000 }],
      secret: [],
      groups: [],
    });

    expect(at(NORMAL_WITH_BOB)).toBe(9000);
    expect(at(SECRET_WITH_BOB)).toBeNull();
  });

  it('비밀방에서만 대화하면 같은 상대의 일반방은 움직이지 않는다', () => {
    const at = buildLocalActivityLookup({
      normal: [],
      secret: [{ conversationId: 'r_secret', lastMessageAt: 9000 }],
      groups: [],
    });

    expect(at(SECRET_WITH_BOB)).toBe(9000);
    expect(at(NORMAL_WITH_BOB)).toBeNull();
  });

  it('각자 자기 시각을 갖고 독립적으로 정렬된다', () => {
    const at = buildLocalActivityLookup({
      normal: [{ conversationId: 'bob', lastMessageAt: 1000 }],
      secret: [{ conversationId: 'r_secret', lastMessageAt: 5000 }],
      groups: [],
    });

    expect(sortChatRowsByRecent([NORMAL_WITH_BOB, SECRET_WITH_BOB], at).map((r) => r.id)).toEqual([
      'r_secret',
      'r_normal',
    ]);

    const at2 = buildLocalActivityLookup({
      normal: [{ conversationId: 'bob', lastMessageAt: 7000 }],
      secret: [{ conversationId: 'r_secret', lastMessageAt: 5000 }],
      groups: [],
    });
    expect(sortChatRowsByRecent([SECRET_WITH_BOB, NORMAL_WITH_BOB], at2).map((r) => r.id)).toEqual([
      'r_normal',
      'r_secret',
    ]);
  });

  it('상대가 같은 비밀방이 여러 개여도 방마다 따로 센다', () => {
    const a = row({ id: 'r_s1', peerUsername: 'bob', isSecret: true });
    const b = row({ id: 'r_s2', peerUsername: 'bob', isSecret: true });
    const at = buildLocalActivityLookup({
      normal: [],
      secret: [
        { conversationId: 'r_s1', lastMessageAt: 100 },
        { conversationId: 'r_s2', lastMessageAt: 800 },
      ],
      groups: [],
    });

    expect(sortChatRowsByRecent([a, b], at).map((r) => r.id)).toEqual(['r_s2', 'r_s1']);
  });

  it('단톡(일반·비밀)은 방 id 로 본다 — 상대 키와 섞이지 않는다', () => {
    const normalGroup = row({ id: 'g_1', isGroup: true });
    const secretGroup = row({ id: 'g_2', isSecretGroup: true });
    const at = buildLocalActivityLookup({
      normal: [{ conversationId: 'bob', lastMessageAt: 9999 }],
      secret: [],
      groups: [
        { groupId: 'g_1', lastMessageAt: 100 },
        { groupId: 'g_2', lastMessageAt: 200 },
      ],
    });

    expect(at(normalGroup)).toBe(100);
    expect(at(secretGroup)).toBe(200);
  });
});

/**
 * 회귀(머지): 단톡 store 는 **둘**이다 — P2-E 가 비밀 단톡 메시지를
 * `useSecretGroupMessageStore` 로 분리했는데, main 에서 온 이 훅은
 * `useNormalGroupStore` 만 구독해 비밀 단톡(sg_) 방의 로컬 최근활동이 항상
 * miss 났다(내가 방금 보내도 방이 목록 위로 안 올라옴). 훅이 두 store 를
 * 모두 구독하는지를 여기서 고정한다 — 순수 함수 테스트로는 못 잡는 배선이다.
 */
describe('useLocalLastActivity — 비밀 단톡은 분리된 store 에서 읽는다', () => {
  function groupSummary(groupId: string, lastMessageAt: number | null): NormalGroupSummary {
    return {
      groupId,
      groupName: null,
      ownerId: 'me',
      memberIds: ['me'],
      lastMessagePreview: null,
      lastMessageAt,
      unreadCount: 0,
    };
  }

  /** 이 스택에서는 첫 렌더가 한 tick 뒤에 커밋된다 — 읽기 전에 비워 준다. */
  async function mount() {
    const view = await renderHook(() => useLocalLastActivity());
    await act(async () => {});
    return view;
  }

  afterEach(async () => {
    await act(async () => {
      useNormalGroupStore.setState({ groupSummaries: [] });
      useSecretGroupMessageStore.setState({ groupSummaries: [] });
    });
  });

  it('비밀 단톡(sg_) 행은 useSecretGroupMessageStore 의 시각으로 조회된다', async () => {
    const { result } = await mount();
    const secretGroupRow = row({ id: 'sg_1', isSecretGroup: true });
    expect(result.current(secretGroupRow)).toBeNull();

    await act(async () => {
      useSecretGroupMessageStore.setState({ groupSummaries: [groupSummary('sg_1', 4242)] });
    });

    expect(result.current(secretGroupRow)).toBe(4242);
  });

  it('일반/비밀 단톡이 각자 자기 store 를 따라 독립적으로 정렬된다', async () => {
    const { result } = await mount();
    const normalGroupRow = row({ id: 'g_1', isGroup: true });
    const secretGroupRow = row({ id: 'sg_1', isSecretGroup: true });

    await act(async () => {
      useNormalGroupStore.setState({ groupSummaries: [groupSummary('g_1', 100)] });
      useSecretGroupMessageStore.setState({ groupSummaries: [groupSummary('sg_1', 200)] });
    });

    expect(result.current(normalGroupRow)).toBe(100);
    expect(result.current(secretGroupRow)).toBe(200);
    expect(
      sortChatRowsByRecent([normalGroupRow, secretGroupRow], result.current).map((r) => r.id),
    ).toEqual(['sg_1', 'g_1']);
  });
});

/**
 * 회귀 (2026-10-21 · 아이폰17 재시작 실측): 목록이 저장소보다 먼저 뜨면 요약을 못 불러오고
 * 끝났다 — 메시지는 다 저장돼 있는데 단톡 미리보기가 "그룹이 생성되었습니다" 로 돌아갔다.
 */
describe('useLocalLastActivity — 저장소가 늦게 열려도 요약을 불러온다', () => {
  afterEach(async () => {
    await act(async () => {
      useNormalGroupStore.setState({ dao: null, groupSummaries: [] });
    });
  });

  it('목록이 먼저 떠도 저장소가 열리는 순간 단톡 요약을 채운다', async () => {
    const summary: NormalGroupSummary = {
      groupId: 'g_late',
      groupName: null,
      ownerId: 'me',
      memberIds: ['me'],
      lastMessagePreview: '꺼진 사이 온 메시지',
      lastMessageAt: 777,
      unreadCount: 1,
    };
    const loadAllGroupSummaries = jest.fn(async () => [summary]);
    useNormalGroupStore.setState({ dao: null, groupSummaries: [] });

    const { result } = await renderHook(() => useLocalLastActivity());
    await act(async () => {});
    const groupRow = row({ id: 'g_late', isGroup: true });
    expect(result.current(groupRow)).toBeNull();

    await act(async () => {
      useNormalGroupStore.getState().bind({ loadAllGroupSummaries } as never);
    });

    expect(loadAllGroupSummaries).toHaveBeenCalledTimes(1);
    expect(useNormalGroupStore.getState().groupSummaries[0]?.lastMessagePreview).toBe(
      '꺼진 사이 온 메시지',
    );
    expect(result.current(groupRow)).toBe(777);
  });
});
