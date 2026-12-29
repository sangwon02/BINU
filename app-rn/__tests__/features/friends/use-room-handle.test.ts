/**
 * `useRoomHandle` — 단톡 멤버의 `@고유번호` 를 무엇으로 그릴지.
 *
 * ⚠️ 회귀 (2026-08-31 제보: "단톡방 정보 멤버에서 핸들이 이상하게 되어 있다"):
 * 화면이 `@{member.username}` 을 그대로 찍고 있었다. `username` 은 서버가 발급한
 * 난수(`uxe99po2s1p6x` 꼴)라 사람이 읽을 수 없다. 사용자가 보는 것은 `handle` 이다.
 *
 * 여기서 못박는 것은 **세 겹의 순서**다:
 *   1) **나 자신** — 세션 스토어의 handle. 친구 캐시로는 절대 못 찾는다(아래 참조).
 *   2) 방 멤버 명부의 handle — `GET /conversations/{id}/members` (2026-08-31 부터 실림)
 *   3) 친구 목록 캐시의 handle — 서버가 아직 안 주는 동안에도 내 친구는 제대로 보인다
 *   4) username — 다 없을 때만. 예전과 같은 상태다.
 *
 * ⚠️ 후속 제보: "상대방 것은 해결됐는데 **본인**은 아직 안 됐다." `GET /friends` 는
 * 내 친구들이지 **나를 포함하지 않아서**, 친구 캐시 폴백이 내 행에는 영영 안 걸린다.
 * 남들만 고쳐지고 내 것만 난수로 남는 비대칭 — 그래서 나 자신이 별도의 첫 층이다.
 *
 * 순서가 뒤집히면 조용히 틀린다: 친구 캐시가 먼저 오면 방에서 바꾼 값이 안 보이고,
 * username 이 먼저 오면 애초의 버그로 되돌아간다. 나 자신을 명부보다 뒤로 미루면
 * handle 을 방금 바꿨을 때 내 화면에만 옛 값이 남는다.
 */

const mockFriends = {
  data: undefined as { username: string; handle?: string | null; nickname?: string }[] | undefined,
};
const mockMembers = {
  data: undefined as { username: string; handle?: string | null; nickname?: string }[] | undefined,
};

jest.mock('@/api/hooks/useFriends', () => ({
  useFriends: () => mockFriends,
}));
jest.mock('@/api/hooks/useGroups', () => ({
  useGroupMembers: () => mockMembers,
}));

// eslint-disable-next-line import/first
import { renderHook } from '@testing-library/react-native';
// eslint-disable-next-line import/first
import { useRoomDisplayName, useRoomHandle } from '@/features/friends/use-display-name';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/store/auth-store';

const ROOM = 'g_abc';

/** 훅이 돌려주는 리졸버 하나를 꺼낸다. */
async function resolver(): Promise<(username: string) => string> {
  const view = await renderHook(() => useRoomHandle(ROOM));
  const fn = view.result.current;
  await view.unmount();
  return fn;
}

beforeEach(() => {
  mockFriends.data = undefined;
  mockMembers.data = undefined;
});

describe('useRoomHandle', () => {
  it('명부의 handle 을 친구 캐시보다 먼저 쓴다', async () => {
    mockMembers.data = [{ username: 'uxe99po2s1p6x', handle: 'from_roster' }];
    mockFriends.data = [{ username: 'uxe99po2s1p6x', handle: 'from_friends' }];

    expect((await resolver())('uxe99po2s1p6x')).toBe('from_roster');
  });

  // 서버가 아직 handle 을 안 실어 보내는 동안(배포 전 · 구버전 서버)에도 내 친구는
  // 제대로 보여야 한다 — 이 한 겹이 없으면 배포될 때까지 난수가 그대로 보인다.
  it('명부에 handle 이 없으면 친구 캐시로 폴백한다', async () => {
    mockMembers.data = [{ username: 'uxe99po2s1p6x' }];
    mockFriends.data = [{ username: 'uxe99po2s1p6x', handle: 'from_friends' }];

    expect((await resolver())('uxe99po2s1p6x')).toBe('from_friends');
  });

  it('둘 다 없으면 username 으로 떨어진다 (레거시 · 친구 아님)', async () => {
    mockMembers.data = [{ username: 'uxe99po2s1p6x', handle: null }];
    mockFriends.data = [];

    expect((await resolver())('uxe99po2s1p6x')).toBe('uxe99po2s1p6x');
  });

  it('공백뿐인 handle 은 없는 것으로 친다', async () => {
    mockMembers.data = [{ username: 'uxe99po2s1p6x', handle: '   ' }];
    mockFriends.data = [{ username: 'uxe99po2s1p6x', handle: '  ' }];

    expect((await resolver())('uxe99po2s1p6x')).toBe('uxe99po2s1p6x');
  });

  it('아직 아무 데이터도 없을 때 죽지 않는다', async () => {
    expect((await resolver())('uxe99po2s1p6x')).toBe('uxe99po2s1p6x');
  });
});

/**
 * ⚠️ 이 describe 가 이 파일의 존재 이유다 — 친구 캐시만 보던 시절에는 남들은 고쳐지고
 * **내 행만** 난수로 남았다. `GET /friends` 에 내가 없기 때문이다.
 */
describe('useRoomHandle · 나 자신', () => {
  const ME = 'uxe99po2s1p6x';

  beforeEach(() => {
    useAuthStore.setState({ username: ME, handle: 'my_id' });
  });

  it('친구 목록에 내가 없어도 내 handle 을 그린다', async () => {
    // 남들만 들어 있는 친구 캐시 — 실제와 같은 상태다.
    mockFriends.data = [{ username: 'bob', handle: 'bob_id' }];
    mockMembers.data = [{ username: ME }, { username: 'bob', handle: 'bob_id' }];

    const resolve = await resolver();

    expect(resolve(ME)).toBe('my_id');
    // 남의 행은 그대로 동작해야 한다(회귀 방지).
    expect(resolve('bob')).toBe('bob_id');
  });

  // 방금 handle 을 바꾸면 멤버 명부 쿼리는 아직 옛 값을 들고 있다 — 내 화면에서만
  // 옛 값이 보이면 "바꾼 게 안 됐다" 로 읽힌다.
  it('명부가 낡았어도 내 것은 세션 값이 이긴다', async () => {
    mockMembers.data = [{ username: ME, handle: 'old_id' }];

    expect((await resolver())(ME)).toBe('my_id');
  });

  it('내 handle 이 비어 있으면 username 으로 떨어진다', async () => {
    useAuthStore.setState({ username: ME, handle: '' });
    mockMembers.data = [{ username: ME }];

    expect((await resolver())(ME)).toBe(ME);
  });
});

/**
 * 표시명도 같은 비대칭을 갖고 있었다 — `useRoomDisplayName` 의 폴백 사슬에도 나는 없다.
 *
 * ⚠️ 이 창은 좁지 않다: `useGroupMembers` 는 방별 useQuery 이고 이 앱에는 그 쿼리를
 * 디스크에 남기는 퍼시스터가 없어서, **세션에서 그 방을 처음 열 때마다** 명부가 비어
 * 있다. 그 프레임에서 친구인 멤버는 닉네임이 나오고 나만 raw username 으로 떨어졌다.
 */
describe('useRoomDisplayName · 나 자신', () => {
  const ME = 'uxe99po2s1p6x';

  async function nameResolver(): Promise<(username: string) => string> {
    const view = await renderHook(() => useRoomDisplayName(ROOM));
    const fn = view.result.current;
    await view.unmount();
    return fn;
  }

  beforeEach(() => {
    useAuthStore.setState({ username: ME, nickname: '나' });
  });

  it('명부가 아직 안 왔어도 내 닉네임을 그린다', async () => {
    // 방에 처음 들어간 순간 — 명부는 비었고 친구 캐시만 워밍업돼 있다.
    mockMembers.data = undefined;
    mockFriends.data = [{ username: 'bob', nickname: '밥' }];

    const resolve = await nameResolver();

    expect(resolve(ME)).toBe('나');
    // 남은 예전처럼 친구 캐시로 풀린다(회귀 방지).
    expect(resolve('bob')).toBe('밥');
  });

  it('명부가 낡았어도 내 것은 세션 값이 이긴다', async () => {
    mockMembers.data = [{ username: ME, nickname: '옛닉' }];

    expect((await nameResolver())(ME)).toBe('나');
  });

  it('내 닉네임이 비어 있으면 username 으로 떨어진다', async () => {
    useAuthStore.setState({ username: ME, nickname: '' });
    mockMembers.data = undefined;

    expect((await nameResolver())(ME)).toBe(ME);
  });
});
