import { act, cleanup, fireEvent, render, within } from '@testing-library/react-native';
import React from 'react';
import { Dimensions, Keyboard, Platform, StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { FriendGroupsScreen } from '@/features/friends/components/friend-groups-screen';
import { useFriendGroupsStore } from '@/features/friends/friend-groups-store';
import { useLanguageStore } from '@/features/i18n/language-store';

jest.mock('expo-router', () => ({ router: { back: jest.fn() } }));

const mockPeople: { current: { username: string }[] } = { current: [] };
jest.mock('@/features/friends/use-added-people', () => ({
  useAddedPeople: () => ({ people: mockPeople.current }),
}));

const names = () => useFriendGroupsStore.getState().groups.map((g) => g.name);

beforeEach(async () => {
  mockPeople.current = [];
  useLanguageStore.setState({ language: 'ko' });
  await act(async () => {
    useFriendGroupsStore.getState().clear();
  });
});
afterEach(async () => {
  await cleanup();
  useLanguageStore.setState({ language: 'en' });
});

describe('그룹 관리 화면', () => {
  it('만들고, 순서를 바꾼다', async () => {
    const view = await render(<FriendGroupsScreen />);
    for (const name of ['가족', '회사']) {
      await fireEvent.changeText(view.getByTestId('friend-groups-new'), name);
      await fireEvent.press(view.getByTestId('friend-groups-add'));
    }
    expect(names()).toEqual(['가족', '회사']);

    await fireEvent.press(view.getByTestId('friend-groups-down-0'));
    expect(names()).toEqual(['회사', '가족']);
    await fireEvent.press(view.getByTestId('friend-groups-up-1'));
    expect(names()).toEqual(['가족', '회사']);
  });

  it('같은 이름은 안내한다', async () => {
    const view = await render(<FriendGroupsScreen />);
    for (let i = 0; i < 2; i += 1) {
      await fireEvent.changeText(view.getByTestId('friend-groups-new'), '가족');
      await fireEvent.press(view.getByTestId('friend-groups-add'));
    }
    expect(names()).toEqual(['가족']);
    expect(view.getByText('같은 이름의 그룹이 있어요.')).toBeTruthy();
  });

  it('맨 위는 위로, 맨 아래는 아래로 갈 수 없다', async () => {
    await act(async () => {
      useFriendGroupsStore.getState().create('가족');
    });
    const view = await render(<FriendGroupsScreen />);
    expect(view.getByTestId('friend-groups-up-0').props.accessibilityState.disabled).toBe(true);
    expect(view.getByTestId('friend-groups-down-0').props.accessibilityState.disabled).toBe(true);
  });

  const makeGroups = async (view: Awaited<ReturnType<typeof render>>, list: string[]) => {
    for (const name of list) {
      await fireEvent.changeText(view.getByTestId('friend-groups-new'), name);
      await fireEvent.press(view.getByTestId('friend-groups-add'));
    }
  };

  it('끊은 친구는 인원수에 넣지 않는다', async () => {
    mockPeople.current = [{ username: 'alice' }];
    const view = await render(<FriendGroupsScreen />);
    await makeGroups(view, ['가족']);
    const [group] = useFriendGroupsStore.getState().groups;
    await act(async () => {
      useFriendGroupsStore.getState().setMember(group?.id ?? '', 'alice', true);
      useFriendGroupsStore.getState().setMember(group?.id ?? '', 'bob', true);
    });
    expect(useFriendGroupsStore.getState().groups[0]?.members).toHaveLength(2);
    expect(within(view.getByTestId('friend-groups-name-0')).getByText('1')).toBeTruthy();
  });

  it('이름을 고치다 다른 그룹을 눌러도 고친 이름이 남는다', async () => {
    const view = await render(<FriendGroupsScreen />);
    await makeGroups(view, ['가족', '회사']);
    await fireEvent.press(view.getByTestId('friend-groups-name-0'));
    await fireEvent.changeText(view.getByTestId('friend-groups-rename'), '우리 집');
    await fireEvent.press(view.getByTestId('friend-groups-name-1'));

    expect(names()).toEqual(['우리 집', '회사']);
    expect(view.getByTestId('friend-groups-rename').props.value).toBe('회사');
  });

  it('고친 이름이 겹치면 그 줄에 남아 안내한다', async () => {
    const view = await render(<FriendGroupsScreen />);
    await makeGroups(view, ['가족', '회사']);
    await fireEvent.press(view.getByTestId('friend-groups-name-0'));
    await fireEvent.changeText(view.getByTestId('friend-groups-rename'), '회사');
    await fireEvent.press(view.getByTestId('friend-groups-name-1'));

    expect(names()).toEqual(['가족', '회사']);
    expect(view.getByTestId('friend-groups-rename').props.value).toBe('회사');
    expect(view.getByText('같은 이름의 그룹이 있어요.')).toBeTruthy();
  });

  it('이름을 고치다 이전을 눌러도 저장한다', async () => {
    const view = await render(<FriendGroupsScreen />);
    await makeGroups(view, ['가족']);
    await fireEvent.press(view.getByTestId('friend-groups-name-0'));
    await fireEvent.changeText(view.getByTestId('friend-groups-rename'), '우리 집');
    await fireEvent.press(view.getByTestId('friend-groups-back'));
    expect(names()).toEqual(['우리 집']);
  });

  describe('안드로이드 자판', () => {
    const original = Platform.OS;
    beforeAll(() => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
    });
    afterAll(() => {
      Object.defineProperty(Platform, 'OS', { configurable: true, get: () => original });
    });

    it('자판 높이만큼 비워 두고 내려가면 걷는다', async () => {
      const handlers: Record<string, ((event?: unknown) => void)[]> = {};
      const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
        event: string,
        cb: (event?: unknown) => void,
      ) => {
        (handlers[event] ??= []).push(cb);
        return { remove: jest.fn() };
      }) as unknown as typeof Keyboard.addListener);
      const emit = (event: string, payload?: unknown) =>
        act(async () => handlers[event]?.forEach((cb) => cb(payload)));
      const view = await render(
        <SafeAreaInsetsContext.Provider value={{ top: 24, right: 0, bottom: 48, left: 0 }}>
          <FriendGroupsScreen />
        </SafeAreaInsetsContext.Provider>,
      );
      const body = () => StyleSheet.flatten(view.getByTestId('friend-groups-body').props.style);
      expect(body().paddingBottom ?? 0).toBe(0);

      const height = Dimensions.get('screen').height;
      await emit('keyboardDidShow', { endCoordinates: { screenY: height - 336, height: 336 } });
      expect(body().paddingBottom).toBe(336 - 48);

      await emit('keyboardDidHide');
      expect(body().paddingBottom ?? 0).toBe(0);
      spy.mockRestore();
    });
  });
});
