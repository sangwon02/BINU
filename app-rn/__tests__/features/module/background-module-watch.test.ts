import { act, renderHook } from '@testing-library/react-native';
import { AppState } from 'react-native';

import { apiClient } from '@/api/client';
import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { chatSocket } from '@/api/ws/socket-client';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { parkPhoneDeviceSocket } from '@/features/linked-devices/phone-device-service';
import { useBackgroundModuleWatch } from '@/features/module/background-module-watch';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';

const mockSetWatch = jest.fn();
// 훅보다 먼저 불리는 이 팩토리에서 네이티브 모듈도 심는다 — jest-expo 가 `globalThis.expo.modules` 를 본다.
jest.mock('@/api/client', () => {
  const { expo } = globalThis as unknown as { expo: { modules?: Record<string, object> } };
  (expo.modules ??= {}).BinuModuleWatch = {
    setWatch: (text: string | null) => mockSetWatch(text),
  };
  return { apiClient: { request: jest.fn(async () => undefined) } };
});
jest.mock('@/api/ws/socket-client', () => ({
  chatSocket: { quiet: jest.fn(), park: jest.fn(), unpark: jest.fn() },
}));
jest.mock('@/api/ws/normal-message-socket', () => ({
  normalMessageSocket: { park: jest.fn(), unpark: jest.fn() },
}));
jest.mock('@/features/linked-devices/phone-device-service', () => ({
  parkPhoneDeviceSocket: jest.fn(),
}));

type Change = (next: string) => void;
let listeners: Set<Change>;
const go = (next: string) =>
  act(async () => {
    AppState.currentState = next as typeof AppState.currentState;
    for (const fn of [...listeners]) fn(next);
  });

const live = new Set<(e: unknown) => void>();
const client = {
  onLivenessEvent: (fn: (e: unknown) => void) => {
    live.add(fn);
    return () => live.delete(fn);
  },
};
const emit = (kind: string) =>
  act(async () => {
    for (const fn of [...live]) fn({ kind });
  });
const sent = () =>
  (apiClient.request as jest.Mock).mock.calls.map(([path, o]) => [path, o.body.attached]);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  live.clear();
  listeners = new Set();
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, fn: Change) => {
    listeners.add(fn);
    return { remove: () => listeners.delete(fn) };
  }) as never);
  useModuleGateRoomStore.setState({ allOn: false, overrides: { bobby: true } });
  useSecretModuleStore.setState({
    client: client as never,
    phase: 'ready',
    enrollmentFlowActive: false,
    moduleExpected: true,
    errorKind: null,
  });
});
afterEach(() => jest.useRealTimers());

it('reports every 30 s from liveness pings, only in the background', async () => {
  await renderHook(() => useBackgroundModuleWatch(true));
  await emit('ping');
  expect(sent()).toEqual([]);
  await go('background');
  await emit('ping');
  await emit('ping');
  expect(sent()).toEqual([['/me/module-seen', true]]);
  jest.advanceTimersByTime(30_000);
  await emit('ping');
  expect(sent()).toHaveLength(2);
  await go('active');
  jest.advanceTimersByTime(60_000);
  await emit('ping');
  expect(sent()).toHaveLength(2);
});

it('reports a detach once, ignores late pings, and starts again after re-attach', async () => {
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  await emit('ping');
  await emit('detach_imminent');
  await emit('ping');
  await emit('disconnected');
  expect(sent().map((x) => x[1])).toEqual([true, false]);
  jest.advanceTimersByTime(2_000);
  await act(async () => useSecretModuleStore.setState({ phase: 'bootstrapping' }));
  await emit('ping'); // 아직 내 모듈로 확인되지 않았다
  expect(sent()).toHaveLength(2);
  await act(async () => useSecretModuleStore.setState({ phase: 'ready' }));
  await emit('ping');
  expect(sent().map((x) => x[1])).toEqual([true, false, true]);
});

it('keeps reporting when the module goes back on before the link drops', async () => {
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  await emit('ping');
  await emit('detach_imminent'); // 펌웨어가 끊기를 취소했다 — disconnected 가 오지 않는다
  jest.advanceTimersByTime(2_000);
  await emit('ping');
  expect(sent().map((x) => x[1])).toEqual([true, false, true]);
});

it('sends reports one at a time so a slow one cannot overtake the latest state', async () => {
  let land: () => void = () => undefined;
  (apiClient.request as jest.Mock).mockImplementationOnce(
    () => new Promise<void>((r) => (land = r)),
  );
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  await emit('ping'); // 아직 서버에 닿지 않았다
  await emit('detach_imminent');
  jest.advanceTimersByTime(2_000);
  await emit('ping'); // 다시 붙였다
  await go('active');
  expect(sent().map((x) => x[1])).toEqual([true]);
  await act(async () => land());
  expect(sent().map((x) => x[1])).toEqual([true, false, true]);
});

it('drops a report still waiting in line when the account signs out, so it cannot go out as the next one', async () => {
  let land: () => void = () => undefined;
  (apiClient.request as jest.Mock).mockImplementationOnce(
    () => new Promise<void>((r) => (land = r)),
  );
  const hook = await renderHook((p: { on: boolean }) => useBackgroundModuleWatch(p.on), {
    initialProps: { on: true },
  });
  await go('background');
  await emit('ping'); // 서버 답이 늦다
  jest.advanceTimersByTime(30_000);
  await emit('ping'); // 줄에서 기다린다
  await go('active');
  await act(async () => hook.rerender({ on: false }));
  await act(async () => hook.rerender({ on: true })); // 다른 계정으로 로그인
  await act(async () => land());
  expect(sent()).toEqual([['/me/module-seen', true]]);
});

it('does not take another module on the registration screen for mine', async () => {
  await renderHook(() => useBackgroundModuleWatch(true));
  await act(async () => useSecretModuleStore.setState({ enrollmentFlowActive: true }));
  await go('background');
  await emit('ping');
  expect(sent()).toEqual([]);
});

it('does nothing when no room hides', async () => {
  useModuleGateRoomStore.setState({ allOn: false, overrides: { bobby: false } });
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  await emit('ping');
  expect(sent()).toEqual([]);
  expect(mockSetWatch).toHaveBeenLastCalledWith(null);
});

it('keeps the Android service while detached in the background, drops it in front or at sign-out', async () => {
  const hook = await renderHook((p: { on: boolean }) => useBackgroundModuleWatch(p.on), {
    initialProps: { on: true },
  });
  expect(mockSetWatch).toHaveBeenLastCalledWith(expect.any(String));
  await go('background');
  mockSetWatch.mockClear();
  await act(async () => useSecretModuleStore.setState({ phase: 'idle' }));
  expect(mockSetWatch).not.toHaveBeenCalled();
  await go('active');
  expect(mockSetWatch).toHaveBeenLastCalledWith(expect.any(String)); // 뗀 채 나가도 기다린다
  await go('background');
  await act(async () => hook.rerender({ on: false }));
  expect(mockSetWatch).toHaveBeenLastCalledWith(null);
});

it('arms the Android service for a registered module even while detached, not while registering', async () => {
  useSecretModuleStore.setState({ phase: 'error', moduleExpected: null });
  await renderHook(() => useBackgroundModuleWatch(true));
  expect(mockSetWatch).toHaveBeenLastCalledWith(null); // 등록 여부를 아직 모른다
  await act(async () => useSecretModuleStore.setState({ moduleExpected: false }));
  expect(mockSetWatch).toHaveBeenLastCalledWith(null);
  await act(async () => useSecretModuleStore.setState({ moduleExpected: true }));
  expect(mockSetWatch).toHaveBeenLastCalledWith(expect.any(String));
  await act(async () => useSecretModuleStore.setState({ enrollmentFlowActive: true }));
  expect(mockSetWatch).toHaveBeenLastCalledWith(null);
});

it('drops the Android service, even in the background, once there is nothing left to wait for', async () => {
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  mockSetWatch.mockClear();
  // 뒤에서 붙은 것이 남의 모듈이었다 — 앱은 다시 찾지 않는다.
  await act(async () => useSecretModuleStore.setState({ phase: 'error', errorKind: 'not_owner' }));
  expect(mockSetWatch).toHaveBeenLastCalledWith(null);
  await go('active');
  expect(mockSetWatch).toHaveBeenLastCalledWith(null);
  await act(async () => useSecretModuleStore.setState({ errorKind: 'timeout' }));
  expect(mockSetWatch).toHaveBeenLastCalledWith(expect.any(String));
});

it('reports once the module connects after the app left without it', async () => {
  useSecretModuleStore.setState({ phase: 'error' });
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  expect(sent()).toEqual([]);
  await act(async () => useSecretModuleStore.setState({ phase: 'ready' }));
  await emit('ping');
  expect(sent()).toEqual([['/me/module-seen', true]]);
});

it('parks every socket after 25 s, unless the app came back', async () => {
  await renderHook(() => useBackgroundModuleWatch(true));
  await go('background');
  expect(chatSocket.quiet).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(25_000);
  for (const s of [chatSocket, normalMessageSocket]) expect(s.park).toHaveBeenCalledTimes(1);
  expect(parkPhoneDeviceSocket).toHaveBeenCalledTimes(1);
  await go('active');
  await go('background');
  await go('active');
  jest.advanceTimersByTime(60_000);
  expect(chatSocket.park).toHaveBeenCalledTimes(1);
});

it('rests when sign-in was restored in the background, and frees the sockets at sign-out', async () => {
  AppState.currentState = 'background';
  const hook = await renderHook((p: { on: boolean }) => useBackgroundModuleWatch(p.on), {
    initialProps: { on: true },
  });
  expect(chatSocket.quiet).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(25_000);
  expect(chatSocket.park).toHaveBeenCalledTimes(1);
  await act(async () => hook.rerender({ on: false }));
  for (const s of [chatSocket, normalMessageSocket]) expect(s.unpark).toHaveBeenCalledTimes(1);
});
