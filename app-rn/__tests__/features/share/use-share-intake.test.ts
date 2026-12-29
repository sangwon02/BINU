import { act, renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AppState, type AppStateStatus } from 'react-native';

import { SHARE_ROOM_KIND } from '@/features/share/share-intake-model';
import { useShareIntakeStore } from '@/features/share/share-intake-store';
import { leaveSharePicker, useShareIntake } from '@/features/share/use-share-intake';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import {
  addShareReceivedListener,
  deleteShareBatch,
  listPendingShares,
  type ShareBatch,
} from '../../../modules/binu-share-intake';

const mockCalls: string[] = [];
let mockCurrentRoute: { name: string } | undefined;
let mockReady = true;

jest.mock('expo-router', () => {
  // 실제 훅도 같은 객체를 돌려준다(`store.navigationRef`).
  const ref = {
    isReady: () => mockReady,
    getCurrentRoute: () => mockCurrentRoute,
  };
  return { router: { navigate: jest.fn() }, useNavigationContainerRef: () => ref };
});

jest.mock('../../../modules/binu-share-intake', () => ({
  listPendingShares: jest.fn(async () => {
    mockCalls.push('scan');
    return [];
  }),
  deleteShareBatch: jest.fn(async () => undefined),
  clearShares: jest.fn(async () => undefined),
  addShareReceivedListener: jest.fn(() => {
    mockCalls.push('subscribe');
    return { remove: () => mockCalls.push('unsubscribe') };
  }),
}));

const list = listPendingShares as jest.Mock;
const navigate = router.navigate as jest.Mock;
const subscribe = addShareReceivedListener as jest.Mock;

const batch = (id: string): ShareBatch => ({ id, createdAt: 1, skipped: 0, photos: [] });

function signIn(): void {
  useAuthStore.setState({
    status: AUTH_STATUS.authenticated,
    username: 'me',
    signingOut: false,
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCalls.length = 0;
  mockCurrentRoute = { name: 'chats' };
  mockReady = true;
  useShareIntakeStore.getState().reset();
  signIn();
});

describe('useShareIntake', () => {
  it('구독을 먼저 하고 스캔한다', async () => {
    await renderHook(() => useShareIntake());
    await flush();
    expect(mockCalls).toEqual(['subscribe', 'scan']);
  });

  it('로그인 전에는 구독도 스캔도 하지 않는다', async () => {
    useAuthStore.setState({ status: AUTH_STATUS.unauthenticated, username: '' });
    await renderHook(() => useShareIntake());
    await flush();
    expect(mockCalls).toEqual([]);
  });

  it('로그아웃을 시작하면 구독을 푼다', async () => {
    await renderHook(() => useShareIntake());
    await flush();
    await act(async () => useAuthStore.setState({ signingOut: true }));
    expect(mockCalls).toContain('unsubscribe');
  });

  it('묶음이 있으면 한 번만 연다', async () => {
    list.mockResolvedValue([batch('a')]);
    const view = await renderHook(() => useShareIntake());
    await flush();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/share');
    // 다시 앞으로 나오거나 다시 그려져도 같은 묶음이면 또 열지 않는다.
    await view.rerender({});
    await act(async () => {
      useShareIntakeStore.getState().offer([batch('a'), batch('b')]);
    });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('주소로 이미 공유 화면이 떠 있으면 열지 않는다', async () => {
    mockCurrentRoute = { name: 'share' };
    list.mockResolvedValue([batch('a')]);
    await renderHook(() => useShareIntake());
    await flush();
    expect(useShareIntakeStore.getState().batch?.id).toBe('a');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('내비게이터가 아직이면 현재 화면을 읽지 않고 대기열로 보낸다', async () => {
    mockReady = false;
    mockCurrentRoute = undefined;
    list.mockResolvedValue([batch('a')]);
    await renderHook(() => useShareIntake());
    await flush();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('방을 고른 묶음은 다시 열지 않는다', async () => {
    await renderHook(() => useShareIntake());
    await flush();
    await act(async () => {
      const store = useShareIntakeStore.getState();
      store.offer([batch('a')]);
      store.choose({ batchId: 'a', roomId: 'alice', kind: SHARE_ROOM_KIND.direct });
    });
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('안드로이드 도착 신호와 앱이 앞으로 나올 때 다시 찾는다', async () => {
    const appState = jest.spyOn(AppState, 'addEventListener');
    await renderHook(() => useShareIntake());
    await flush();
    list.mockClear();
    const received = subscribe.mock.calls[0]?.[0] as () => void;
    await act(async () => received());
    await flush();
    expect(list).toHaveBeenCalledTimes(1);

    const onChange = appState.mock.calls[0]?.[1] as (next: AppStateStatus) => void;
    await act(async () => onChange('background'));
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => onChange('active'));
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    appState.mockRestore();
  });
});

describe('leaveSharePicker', () => {
  beforeEach(() => useShareIntakeStore.getState().offer([batch('a')]));

  it('방을 고르지 않고 나가면 묶음을 지운다', () => {
    leaveSharePicker('a');
    expect(deleteShareBatch).toHaveBeenCalledWith('a');
  });

  it('방을 골랐으면 지우지 않는다', () => {
    useShareIntakeStore
      .getState()
      .choose({ batchId: 'a', roomId: 'alice', kind: SHARE_ROOM_KIND.direct });
    leaveSharePicker('a');
    expect(deleteShareBatch).not.toHaveBeenCalled();
  });

  it('로그아웃으로 끌려 나가면 건드리지 않는다', () => {
    useAuthStore.setState({ signingOut: true });
    leaveSharePicker('a');
    useAuthStore.setState({ signingOut: false, status: AUTH_STATUS.unauthenticated });
    leaveSharePicker('a');
    expect(deleteShareBatch).not.toHaveBeenCalled();
  });

  it('지금 묶음이 아니면 건드리지 않는다', () => {
    leaveSharePicker('other');
    expect(deleteShareBatch).not.toHaveBeenCalled();
  });
});
