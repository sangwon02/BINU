import { router, Slot, Stack } from 'expo-router';
import { act, renderRouter } from 'expo-router/testing-library';
import { Text } from 'react-native';

import { conversationOpenRoute, CHATS_LIST_ROUTE } from '@/features/chats/entry-routes';

/**
 * `/share` 가 한 겹만 쌓이는가 — 대역 없이 실제 expo-router 로 본다.
 *
 * 아이폰 공유 시트의 `binu://share` 는 expo-router 가 직접 처리하고, 공유 훅은 `router.navigate` 로
 * 연다. 둘이 어떤 순서로 겹쳐도 화면이 하나여야 한다. 앱의 `(app)` 처럼 탭을 깔아 둔 스택으로 시험한다.
 */

interface NavState {
  routes: { name: string; state?: NavState }[];
}

// 앱이 떠 있을 때 들어오는 주소 — expo-router 의 `subscribe` 가 여기에 건다.
const mockLinkListeners: ((event: { url: string }) => void)[] = [];
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (path: string) => `binu://${path}`,
  resolveScheme: () => 'binu',
  addEventListener: (_type: string, listener: (event: { url: string }) => void) => {
    mockLinkListeners.push(listener);
    return { remove: () => undefined };
  },
}));

function fireLink(url: string): void {
  const listener = mockLinkListeners.at(-1);
  if (listener === undefined) throw new Error('expo-router 가 주소를 구독하지 않았다');
  listener({ url });
}

async function renderApp(initialUrl: string) {
  // 이 RNTL 의 render 는 promise 라서, 도우미 함수는 await 전의 값에 붙어 있다.
  const view = renderRouter(
    {
      _layout: () => <Stack screenOptions={{ headerShown: false }} />,
      '(app)/_layout': {
        unstable_settings: { initialRouteName: '(tabs)' },
        default: () => <Stack screenOptions={{ headerShown: false }} />,
      },
      '(app)/(tabs)/_layout': () => <Slot />,
      '(app)/(tabs)/chats': () => <Text>chats</Text>,
      '(app)/(tabs)/friends': () => <Text>friends</Text>,
      '(app)/chat/[conversationId]': () => <Text>room</Text>,
      '(app)/share': () => <Text>share</Text>,
      '(app)/settings': () => <Text>settings</Text>,
    },
    { initialUrl },
  );
  const { getPathname, getRouterState } = view as unknown as {
    getPathname(): string;
    getRouterState(): unknown;
  };
  await view;
  return { getPathname, getRouterState };
}

/** 지금 스택에 쌓인 `(app)` 화면 이름들. */
function appStack(state: NavState | undefined): string[] {
  for (const route of state?.routes ?? []) {
    if (route.name === '(app)') return (route.state?.routes ?? []).map((r) => r.name);
    const nested = appStack(route.state);
    if (nested.length > 0) return nested;
  }
  return [];
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('공유 화면은 한 겹만 쌓인다', () => {
  it('앱이 꺼져 있을 때 주소로 열리면 탭 위에 하나다', async () => {
    const view = await renderApp('/share');
    await settle();
    expect(view.getPathname()).toBe('/share');
    expect(appStack(view.getRouterState() as NavState)).toEqual(['(tabs)', 'share']);
  });

  it('주소가 먼저 와서 열렸으면 훅의 navigate 가 겹치지 않는다', async () => {
    const view = await renderApp('/chats');
    await settle();
    await act(async () => fireLink('binu://share'));
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual(['(tabs)', 'share']);
    await act(async () => router.navigate('/share'));
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual(['(tabs)', 'share']);
  });

  it('훅이 먼저 열었으면 뒤에 온 주소가 겹치지 않는다', async () => {
    const view = await renderApp('/chats');
    await settle();
    await act(async () => router.navigate('/share'));
    await settle();
    await act(async () => fireLink('binu://share'));
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual(['(tabs)', 'share']);
  });

  it('같은 틱에 둘이 겹쳐도 하나다', async () => {
    const view = await renderApp('/chats');
    await settle();
    await act(async () => {
      fireLink('binu://share');
      router.navigate('/share');
    });
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual(['(tabs)', 'share']);
  });

  it('방을 보던 중이면 방 위에 쌓이고, 공유 화면 위에 다른 화면이 있어도 주소가 또 쌓지 않는다', async () => {
    const view = await renderApp('/chats');
    await settle();
    await act(async () => router.push('/chat/alice'));
    await settle();
    await act(async () => router.navigate('/share'));
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual([
      '(tabs)',
      'chat/[conversationId]',
      'share',
    ]);
    await act(async () => router.push('/settings'));
    await settle();
    await act(async () => fireLink('binu://share'));
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual([
      '(tabs)',
      'chat/[conversationId]',
      'share',
    ]);
  });

  it('방으로 넘어가면 스택은 [목록, 방] 이고 공유 화면은 남지 않는다', async () => {
    const view = await renderApp('/chats');
    await settle();
    await act(async () => router.push('/chat/bob'));
    await settle();
    await act(async () => router.navigate('/share'));
    await settle();
    await act(async () => {
      router.dismissTo(CHATS_LIST_ROUTE);
      router.push(conversationOpenRoute('alice', false));
    });
    await settle();
    expect(appStack(view.getRouterState() as NavState)).toEqual([
      '(tabs)',
      'chat/[conversationId]',
    ]);
    expect(view.getPathname()).toBe('/chat/alice');
  });
});
