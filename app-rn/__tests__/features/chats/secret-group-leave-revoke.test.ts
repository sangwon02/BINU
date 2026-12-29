/**
 * 비밀 그룹을 나가거나 폭파하면 **남은 멤버에게 회수 지시가 나가는지**.
 *
 * ## 무엇이 깨져 있었나 (2026-08-06 실기기)
 *
 * "비밀 그룹을 나갔는데 상대가 여전히 내 메시지를 본다."
 *
 * 나가기·폭파는 1:1 과 같은 `sendAuthorOffline(self)` 만 보냈다. 서버는 그 신호의
 * 수신자를 `RoomMember` 로 찾는데 P2-E 비밀 그룹에는 그 행이 없다 (방 상태가 봉인
 * blob 안에만 있어 서버는 참여자를 모른다). 그래서 **아무에게도 안 갔다.**
 *
 * 내 모듈 안의 K_author 는 지워졌지만, 상대 앱 RAM 에 있던 사본은 그대로였다.
 * 회수 fan-out 은 자석 뗌 경로에만 배선돼 있었다 — 같은 일을 하는 세 경로 중
 * 하나에만.
 */

import {
  listMySecretGroups,
  revokeMyGroupKAuthor,
} from '@/features/module/option-b/group-kauthor-revoke';
import { useSelfSecretGroupsStore } from '@/features/module/option-b/self-secret-groups-store';
import type { GroupId } from '@/features/module/option-b/group-kauthor-session-store';

const GROUP = 'sg_abc' as GroupId;
const SELF = 'alice';

const mockRevoke = jest.fn(async (_gid: string, _body: { recipient_ids: string[] }) => undefined);
const mockClearGroup = jest.fn();

jest.mock('@/api/schemas/group-author-key', () => ({
  revokeGroupAuthorKey: (gid: string, body: { recipient_ids: string[] }) => mockRevoke(gid, body),
}));
jest.mock('@/features/module/option-b/group-kauthor-wrap-cache', () => ({
  useGroupKAuthorWrapCacheStore: { getState: () => ({ clearGroup: mockClearGroup }) },
}));

/**
 * 대화 목록 **쿼리 캐시** — RAM 멤버가 비었을 때의 폴백 소스.
 *
 * 디스크 캐시(`conversations-cache-store`)가 아니라 여기인 이유: 그쪽은 무저장
 * 원칙에 따라 비밀방을 일부러 뺀다. sg_ 그룹은 거기서 영영 안 나온다.
 */
const mockCachedConversations: { conversation_id: string; participant_user_ids: string[] }[] = [];

jest.mock('@/lib/query-client', () => ({
  queryClient: {
    getQueryData: () => mockCachedConversations,
  },
}));

beforeEach(() => {
  mockRevoke.mockClear();
  mockClearGroup.mockClear();
  mockCachedConversations.length = 0;
  useSelfSecretGroupsStore.setState({ groups: new Map() } as never);
});

describe('revokeMyGroupKAuthor', () => {
  it('나를 뺀 멤버 전원에게 회수 지시를 보낸다', async () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF, 'bobb', 'carol']);

    await revokeMyGroupKAuthor(GROUP, SELF);

    expect(mockRevoke).toHaveBeenCalledWith(GROUP, { recipient_ids: ['bobb', 'carol'] });
  });

  it('로컬 wrap 캐시도 지운다 — 남기면 다음 hydration 이 옛 wrap 을 도로 배급한다', async () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF, 'bobb']);

    await revokeMyGroupKAuthor(GROUP, SELF);

    expect(mockClearGroup).toHaveBeenCalledWith(GROUP);
  });

  it('보낼 상대가 없으면 요청하지 않고 경고를 남긴다', async () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF]);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await revokeMyGroupKAuthor(GROUP, SELF);

    // 0명 relay 는 서버가 200 을 준다 — 성공처럼 보이지만 아무 일도 안 일어난다.
    expect(mockRevoke).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('수신자 0명'));
    warn.mockRestore();
  });

  it('빈 멤버 목록이 이미 아는 멤버를 덮지 않는다', async () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF, 'bobb']);
    // 방 화면 첫 mount 는 멤버가 안 풀린 채 addGroup 을 부른다. 덮어쓰면 그
    // 한 번이 회수 대상을 지워 상대 화면에서 내 메시지가 안 잠긴다.
    useSelfSecretGroupsStore.getState().addGroup(GROUP, []);

    await revokeMyGroupKAuthor(GROUP, SELF);

    expect(mockRevoke).toHaveBeenCalledWith(GROUP, { recipient_ids: ['bobb'] });
  });

  it('실제 멤버 변경은 setGroupMembers 가 그대로 반영한다', () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF, 'bobb']);
    useSelfSecretGroupsStore.getState().setGroupMembers(GROUP, []);

    const entry = useSelfSecretGroupsStore
      .getState()
      .snapshot()
      .find(([gid]) => gid === GROUP);
    expect(entry?.[1]).toEqual([]);
  });

  it('참여 목록에 없는 그룹도 조용히 죽지 않는다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(revokeMyGroupKAuthor(GROUP, SELF)).resolves.toBeUndefined();

    expect(mockRevoke).not.toHaveBeenCalled();
    expect(mockClearGroup).toHaveBeenCalledWith(GROUP);
    warn.mockRestore();
  });

  it('RAM 멤버가 비면 대화 목록 캐시에서 채운다', async () => {
    // 방 화면이 뜨기 전이면 멤버가 안 풀린 채로 등록된다 (봉인 GroupState 복호는
    // 모듈 상태에 의존). 그때 회수가 아무에게도 안 가면 상대 화면에서 내 메시지가
    // 그대로 읽힌다 — 2026-08-07 실기기 로그에 세 그룹이 연달아 0명으로 찍혔다.
    useSelfSecretGroupsStore.getState().addGroup(GROUP, []);
    mockCachedConversations.push({
      conversation_id: GROUP,
      participant_user_ids: [SELF, 'bobb', 'carol'],
    });

    await revokeMyGroupKAuthor(GROUP, SELF);

    expect(mockRevoke).toHaveBeenCalledWith(GROUP, { recipient_ids: ['bobb', 'carol'] });
  });

  it('RAM 멤버가 있으면 캐시를 보지 않는다 — 최신값이 RAM 쪽이다', async () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF, 'bobb']);
    mockCachedConversations.push({
      conversation_id: GROUP,
      participant_user_ids: [SELF, 'stale1', 'stale2'],
    });

    await revokeMyGroupKAuthor(GROUP, SELF);

    expect(mockRevoke).toHaveBeenCalledWith(GROUP, { recipient_ids: ['bobb'] });
  });

  it('양쪽 다 비면 조용히 넘기지 않고 경고한다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    useSelfSecretGroupsStore.getState().addGroup(GROUP, []);

    await revokeMyGroupKAuthor(GROUP, SELF);

    expect(mockRevoke).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('수신자 0명'));
    warn.mockRestore();
  });
});

describe('listMySecretGroups', () => {
  it('화면을 한 번도 안 연 방도 포함한다', () => {
    // 자석 뗌 fan-out 이 참여 store 만 돌던 시절엔, 앱을 켜고 그 방을 안 열었으면
    // 목록에 아예 없어서 회수가 나가지 않았다 — 방을 열었는지가 잠금을 좌우하면
    // 안 된다.
    mockCachedConversations.push({
      conversation_id: 'sg_never_opened',
      participant_user_ids: [SELF, 'bobb'],
    });

    expect(listMySecretGroups()).toEqual(['sg_never_opened']);
  });

  it('참여 store 와 대화 목록을 합치고 중복은 하나로 둔다', () => {
    useSelfSecretGroupsStore.getState().addGroup(GROUP, [SELF, 'bobb']);
    mockCachedConversations.push(
      { conversation_id: GROUP, participant_user_ids: [SELF, 'bobb'] },
      { conversation_id: 'sg_other', participant_user_ids: [SELF, 'carol'] },
    );

    expect(listMySecretGroups().sort()).toEqual([GROUP, 'sg_other'].sort());
  });

  it('일반 방은 섞이지 않는다 — 판정은 id 접두가 정본', () => {
    mockCachedConversations.push(
      { conversation_id: 'g_normal_group', participant_user_ids: [SELF, 'bobb'] },
      { conversation_id: 'bobb', participant_user_ids: [SELF, 'bobb'] },
    );

    expect(listMySecretGroups()).toEqual([]);
  });
});
