import { watchPcSettings } from '@/features/chats/pc-settings';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { syncPcSettings } from '@/features/linked-devices/phone-device-service';
import { useScheduleStore } from '@/features/schedule/schedule-store';
import { useAuthStore } from '@/store/auth-store';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('@/features/linked-devices/phone-device-service', () => ({ syncPcSettings: jest.fn() }));

const settle = () => new Promise((r) => setTimeout(r, 5));

it('tells my PC on start and on every real change, but not what sign-out wiped', async () => {
  const stop = watchPcSettings();
  await settle();
  expect(syncPcSettings).toHaveBeenCalledTimes(1);
  useModuleGateRoomStore.getState().setRoom('bobby', true);
  await settle();
  expect(syncPcSettings).toHaveBeenCalledTimes(2);
  useModuleGateRoomStore.getState().setRoom('bobby', true);
  await settle();
  expect(syncPcSettings).toHaveBeenCalledTimes(2);
  const startAt = Date.now() + 60_000;
  useScheduleStore.setState({
    events: [{ id: 'e1', title: '치과', startAt, endAt: startAt + 60_000, createdAt: 1 }],
  });
  await settle();
  expect(syncPcSettings).toHaveBeenCalledTimes(3);
  useAuthStore.setState({ signingOut: true });
  await useModuleGateRoomStore.getState().clearAll();
  useScheduleStore.setState({ events: [] });
  await settle();
  expect(syncPcSettings).toHaveBeenCalledTimes(3);
  stop();
});
