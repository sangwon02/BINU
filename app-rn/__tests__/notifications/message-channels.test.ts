/**
 * 안드로이드 메시지 채널 — 알림음(1번 ~ 6번)마다 따로인 채널 (2026-10-30 · 2026-10-31).
 *
 * 지키는 것:
 *   - 일반 · 비밀 채널을 고른 알림음(`binu_sound_<번호>.wav`)으로 만든다(기본 1번 · 저장된 알림음을 다
 *     읽은 뒤).
 *   - 예전 일반 채널 `binu_normal_messages` 는 **절대 지우지 않는다** — 옛 서버 · 알림음을 등록하지 않은
 *     토큰 행이 그 채널로 보낸다. 없으면 기본음으로 만들고, 있으면 이름만 다시 적는다.
 *   - 예전 비밀 채널은 설정을 옮긴 **뒤에** 지운다(원격 알림이 오지 않는다).
 *   - 앱을 켤 때 · 언어를 바꿀 때 · 알림음을 바꿀 때는 지난 번호 채널을 지우지 않는다. 지우는 것은 서버가
 *     새 알림음을 안 뒤(`pruneMessageChannels` — 등록 성공)뿐이다.
 *   - 새 채널은 쓰던 채널(지난 번호 → 예전 채널)의 중요도 · 진동 · 배지 · 잠금화면 표시를 옮긴다.
 *   - 지운 번호를 다시 골라 예전 설정(꺼 둠)이 되살아나면 알림음 시트 안내를 켠다.
 *   - iOS 에서는 아무것도 하지 않는다.
 */
import { Platform } from 'react-native';

import {
  __resetRevivedQuietChannels,
  ensureMessageChannels,
  inheritedImportance,
  pruneMessageChannels,
} from '@/features/notifications/chat-notifications';
import { useAppSoundStore } from '@/features/notifications/app-sound-store';
import { useLanguageStore } from '@/features/i18n/language-store';

// expo-notifications 의 실제 값 (NotificationChannelManager.types).
const IMPORTANCE = {
  UNKNOWN: 0,
  UNSPECIFIED: 1,
  NONE: 2,
  MIN: 3,
  LOW: 4,
  DEFAULT: 5,
  HIGH: 6,
  MAX: 7,
} as const;
const VISIBILITY = { UNKNOWN: 0, PUBLIC: 1, PRIVATE: 2, SECRET: 3 } as const;

interface FakeChannel {
  id: string;
  name: string;
  description?: string;
  importance: number;
  sound?: string;
  showBadge?: boolean;
  enableVibrate?: boolean;
  vibrationPattern?: number[];
  bypassDnd?: boolean;
  lockscreenVisibility?: number;
}

/**
 * 안드로이드 채널 흉내 — 같은 id 로 다시 만들면 이름 · 설명만 바꾸고(중요도는 낮추기만), 지운 id 를 다시
 * 만들면 지울 때의 설정(사용자가 바꿔 둔 것)을 되살린다.
 */
const channels = new Map<string, FakeChannel>();
const deleted = new Map<string, FakeChannel>();

const mockSet = jest.fn(async (id: string, input: Omit<FakeChannel, 'id'>) => {
  const existing = channels.get(id) ?? deleted.get(id);
  if (existing) {
    deleted.delete(id);
    const next = { ...existing, name: input.name, description: input.description };
    channels.set(id, next);
    return { ...next };
  }
  const created = { id, ...input };
  channels.set(id, created);
  return { ...created };
});
const mockGet = jest.fn(async (id: string) => {
  const channel = channels.get(id);
  return channel ? { ...channel } : null;
});
const mockDelete = jest.fn(async (id: string) => {
  const channel = channels.get(id);
  if (channel) deleted.set(id, channel);
  channels.delete(id);
});

jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: (id: string, channel: Omit<FakeChannel, 'id'>) =>
    mockSet(id, channel),
  getNotificationChannelAsync: (id: string) => mockGet(id),
  deleteNotificationChannelAsync: (id: string) => mockDelete(id),
  AndroidImportance: {
    UNKNOWN: 0,
    UNSPECIFIED: 1,
    NONE: 2,
    MIN: 3,
    LOW: 4,
    DEFAULT: 5,
    HIGH: 6,
    MAX: 7,
  },
  AndroidNotificationVisibility: { UNKNOWN: 0, PUBLIC: 1, PRIVATE: 2, SECRET: 3 },
}));

function seed(...list: (Partial<FakeChannel> & { id: string })[]) {
  for (const channel of list) {
    channels.set(channel.id, { name: 'old', importance: IMPORTANCE.HIGH, ...channel });
  }
}

const setIds = () => mockSet.mock.calls.map(([id]) => id);
const deletedIds = () => mockDelete.mock.calls.map(([id]) => id);

beforeEach(() => {
  channels.clear();
  deleted.clear();
  mockSet.mockClear();
  mockGet.mockClear();
  mockDelete.mockClear();
  __resetRevivedQuietChannels();
  jest.replaceProperty(Platform, 'OS', 'android');
  useAppSoundStore.setState({ notify: '1', send: '1', receive: '1', notifyChannelQuieted: null });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ensureMessageChannels · 알림음 채널', () => {
  it('새 설치 — 1번 채널 둘을 그 소리 · HIGH 로, 예전 일반 채널을 기본음으로 만들고 아무것도 지우지 않는다', async () => {
    await ensureMessageChannels();
    expect(setIds()).toEqual([
      'binu_normal_messages_1',
      'binu_secret_messages_1',
      'binu_normal_messages',
    ]);
    expect(channels.get('binu_normal_messages_1')).toMatchObject({
      importance: IMPORTANCE.HIGH,
      sound: 'binu_sound_1.wav',
    });
    expect(channels.get('binu_secret_messages_1')).toMatchObject({
      importance: IMPORTANCE.HIGH,
      sound: 'binu_sound_1.wav',
    });
    // 옛 서버가 보내는 채널 — 기본음(소리를 정하지 않는다) · HIGH.
    const legacy = channels.get('binu_normal_messages');
    expect(legacy).toMatchObject({
      importance: IMPORTANCE.HIGH,
      name: 'General chat messages (default sound)',
    });
    expect(legacy?.sound).toBeUndefined();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('예전 채널에서 옮기기 — 일반 예전 채널은 남기고, 비밀 예전 채널은 설정을 옮긴 뒤 지운다', async () => {
    useAppSoundStore.setState({ notify: '5' });
    seed(
      { id: 'binu_normal_messages', importance: IMPORTANCE.HIGH },
      {
        id: 'binu_secret_messages',
        importance: IMPORTANCE.LOW,
        lockscreenVisibility: VISIBILITY.SECRET,
        enableVibrate: true,
        vibrationPattern: [0, 100],
        showBadge: false,
        bypassDnd: false,
      },
    );
    await ensureMessageChannels();

    expect(channels.get('binu_normal_messages_5')).toMatchObject({
      importance: IMPORTANCE.HIGH,
      sound: 'binu_sound_5.wav',
    });
    // 무음(LOW)으로 해 둔 비밀 채널은 새 채널도 무음 · 잠금화면 숨김 · 진동 · 배지 그대로.
    expect(channels.get('binu_secret_messages_5')).toMatchObject({
      importance: IMPORTANCE.LOW,
      lockscreenVisibility: VISIBILITY.SECRET,
      enableVibrate: true,
      vibrationPattern: [0, 100],
      showBadge: false,
      sound: 'binu_sound_5.wav',
    });
    expect(deletedIds()).toEqual(['binu_secret_messages']);
    expect(channels.has('binu_normal_messages')).toBe(true);
    // 예전 일반 채널은 이름만 다시 적는다 — 중요도는 지금 값 그대로 넘긴다.
    const legacyCall = mockSet.mock.calls.find(([id]) => id === 'binu_normal_messages');
    expect(legacyCall?.[1]).toMatchObject({
      name: 'General chat messages (default sound)',
      importance: IMPORTANCE.HIGH,
    });
    // 지우기 전에 새 비밀 채널부터.
    const createdSecretAt =
      mockSet.mock.invocationCallOrder[setIds().indexOf('binu_secret_messages_5')] ?? 0;
    expect(createdSecretAt).toBeLessThan(mockDelete.mock.invocationCallOrder[0] ?? 0);
  });

  it('잠금화면 표시를 모르면(UNKNOWN) 옮기지 않는다 — expo 가 공개로 바꾼다', async () => {
    seed({
      id: 'binu_secret_messages',
      importance: IMPORTANCE.HIGH,
      lockscreenVisibility: VISIBILITY.UNKNOWN,
    });
    await ensureMessageChannels();
    const call = mockSet.mock.calls.find(([id]) => id === 'binu_secret_messages_1');
    expect(call?.[1]).not.toHaveProperty('lockscreenVisibility');
  });

  it('앱을 켤 때 · 언어를 바꿀 때는 binu_normal_messages 도, 지난 번호 채널도 지우지 않는다', async () => {
    useAppSoundStore.setState({ notify: '5' });
    seed(
      { id: 'binu_normal_messages' },
      { id: 'binu_normal_messages_2' },
      { id: 'binu_secret_messages_2' },
      { id: 'binu_normal_messages_5', importance: IMPORTANCE.LOW },
      { id: 'binu_secret_messages_5' },
    );
    await ensureMessageChannels();
    expect(mockDelete).not.toHaveBeenCalled();
    // 이미 있는 지금 채널은 이름만 — 사용자가 낮춘 중요도를 그대로 넘긴다.
    expect(mockSet.mock.calls.find(([id]) => id === 'binu_normal_messages_5')?.[1]).toMatchObject({
      importance: IMPORTANCE.LOW,
    });

    mockSet.mockClear();
    useLanguageStore.setState({ language: 'ko' });
    await ensureMessageChannels({ renameOnly: true });
    expect(mockDelete).not.toHaveBeenCalled();
    // 있는 채널만 이름을 다시 적는다 — 새로 만들지 않는다.
    expect(setIds().sort()).toEqual(
      [
        'binu_normal_messages',
        'binu_normal_messages_2',
        'binu_normal_messages_5',
        'binu_secret_messages_2',
        'binu_secret_messages_5',
      ].sort(),
    );
    expect(channels.get('binu_normal_messages_5')?.name).toBe('일반 채팅 메시지');
    expect(channels.get('binu_normal_messages')?.name).toBe('일반 채팅 메시지 (기본음)');
  });

  it('알림음을 바꾸면 지난 번호의 설정을 옮겨 새 채널을 만들고, 등록 전에 다시 켜도 지난 채널은 남는다', async () => {
    seed(
      { id: 'binu_normal_messages' },
      { id: 'binu_normal_messages_2', importance: IMPORTANCE.LOW },
      { id: 'binu_secret_messages_2', importance: IMPORTANCE.NONE },
    );
    useAppSoundStore.setState({ notify: '5' });
    await ensureMessageChannels({ sound: '5', previous: '2' });
    expect(channels.get('binu_normal_messages_5')?.importance).toBe(IMPORTANCE.LOW);
    expect(channels.get('binu_secret_messages_5')?.importance).toBe(IMPORTANCE.NONE);
    expect(channels.has('binu_normal_messages_2')).toBe(true);

    // 등록이 끝나기 전에 앱을 다시 켰다 — 서버는 아직 2번 채널로 보낼 수 있다.
    await ensureMessageChannels();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(channels.has('binu_normal_messages_2')).toBe(true);
    expect(channels.has('binu_secret_messages_2')).toBe(true);
  });

  it('iOS 에서는 아무것도 하지 않는다 — 채널 API 를 부르지도 않는다', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    await ensureMessageChannels();
    await ensureMessageChannels({ renameOnly: true });
    await pruneMessageChannels('1');
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockSet).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe('pruneMessageChannels · 등록이 성공한 뒤', () => {
  it('등록한 알림음만 남기고 다른 번호 채널을 지운다 — 예전 일반 채널은 남긴다', async () => {
    useAppSoundStore.setState({ notify: '5' });
    seed(
      { id: 'binu_normal_messages' },
      { id: 'binu_normal_messages_2' },
      { id: 'binu_secret_messages_2' },
      { id: 'binu_normal_messages_5' },
      { id: 'binu_secret_messages_5' },
    );
    await pruneMessageChannels('5');
    expect(deletedIds().sort()).toEqual(['binu_normal_messages_2', 'binu_secret_messages_2']);
    expect([...channels.keys()].sort()).toEqual([
      'binu_normal_messages',
      'binu_normal_messages_5',
      'binu_secret_messages_5',
    ]);
  });

  it('그 사이 알림음을 또 바꿨으면 아무것도 지우지 않는다', async () => {
    useAppSoundStore.setState({ notify: '6' });
    seed({ id: 'binu_normal_messages_2' }, { id: 'binu_normal_messages_5' });
    await pruneMessageChannels('5');
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe('되살아난 채널 안내 (지운 번호를 다시 고를 때)', () => {
  it('예전에 꺼 둔 채널이 되살아나면 알림음 시트 안내를 켠다', async () => {
    // 3번 채널을 꺼 둔 채로 5번으로 바꿨고(5번도 꺼 둠을 옮겨 받는다), 사용자가 설정에서 5번을 다시 켰다.
    // 등록이 성공해 3번이 지워졌다. 이제 3번을 다시 고른다 — 넘기는 값(HIGH)보다 조용하게 되살아난다.
    seed({ id: 'binu_normal_messages_3', importance: IMPORTANCE.NONE });
    await mockDelete('binu_normal_messages_3');
    mockDelete.mockClear();
    seed({ id: 'binu_normal_messages_5' }, { id: 'binu_secret_messages_5' });

    useAppSoundStore.setState({ notify: '3' });
    await ensureMessageChannels({ sound: '3', previous: '5' });
    expect(channels.get('binu_normal_messages_3')?.importance).toBe(IMPORTANCE.NONE);
    expect(useAppSoundStore.getState().notifyChannelQuieted).toBe('3');

    // 다시 맞출 때 그대로면(이미 있는 채널) 안내는 내린다 — 새로 되살아난 경우만 알린다.
    await ensureMessageChannels();
    expect(useAppSoundStore.getState().notifyChannelQuieted).toBeNull();
  });

  it('만든 채널을 다시 읽어 NONE 이면(만들기가 채널을 돌려주지 않아도) 안내를 켠다', async () => {
    useAppSoundStore.setState({ notify: '4' });
    seed({ id: 'binu_normal_messages_1' }, { id: 'binu_secret_messages_1' });
    mockSet.mockImplementationOnce(async (id, input) => {
      channels.set(id, { id, ...input, importance: IMPORTANCE.NONE });
      return null as unknown as FakeChannel;
    });
    await ensureMessageChannels({ sound: '4', previous: '1' });
    expect(useAppSoundStore.getState().notifyChannelQuieted).toBe('4');
  });

  it('쓰던 채널을 꺼 뒀으면(NONE 을 넘겼으면) 안내하지 않는다 — 사용자가 정한 대로다', async () => {
    useAppSoundStore.setState({ notify: '4' });
    seed(
      { id: 'binu_normal_messages_1', importance: IMPORTANCE.NONE },
      { id: 'binu_secret_messages_1' },
    );
    await ensureMessageChannels({ sound: '4', previous: '1' });
    expect(channels.get('binu_normal_messages_4')?.importance).toBe(IMPORTANCE.NONE);
    expect(useAppSoundStore.getState().notifyChannelQuieted).toBeNull();
  });
});

describe('되살아나 조용해진 채널의 설정은 옮기지 않는다', () => {
  async function reviveQuiet3() {
    seed({ id: 'binu_normal_messages_3', importance: IMPORTANCE.NONE });
    await mockDelete('binu_normal_messages_3');
    mockDelete.mockClear();
    seed({ id: 'binu_normal_messages_5' }, { id: 'binu_secret_messages_5' });
    useAppSoundStore.setState({ notify: '3' });
    await ensureMessageChannels({ sound: '3', previous: '5' });
    expect(useAppSoundStore.getState().notifyChannelQuieted).toBe('3');
  }

  it('그대로 두고 다른 번호(4번)를 고르면 예전 채널 설정을 옮긴다 — 되살아난 꺼 둠을 퍼뜨리지 않는다', async () => {
    await reviveQuiet3();
    useAppSoundStore.setState({ notify: '4' });
    await ensureMessageChannels({ sound: '4', previous: '3' });
    // 예전 일반 채널을 따른다 — 그 채널도 되살아난 3번이 아닌 기본값(HIGH)으로 만들어졌다.
    expect(channels.get('binu_normal_messages')?.importance).toBe(IMPORTANCE.HIGH);
    expect(channels.get('binu_normal_messages_4')?.importance).toBe(IMPORTANCE.HIGH);
    expect(useAppSoundStore.getState().notifyChannelQuieted).toBeNull();
  });

  it('사용자가 설정에서 다시 켰으면 그 채널 설정을 옮긴다', async () => {
    await reviveQuiet3();
    const revived = channels.get('binu_normal_messages_3');
    if (revived) channels.set(revived.id, { ...revived, importance: IMPORTANCE.LOW });
    useAppSoundStore.setState({ notify: '4' });
    await ensureMessageChannels({ sound: '4', previous: '3' });
    // LOW 는 앱이 넘긴 HIGH 보다 조용하지만, 되살아난 뒤 사용자가 손댄 값(NONE → LOW)이라 지금 뜻으로 본다.
    expect(channels.get('binu_normal_messages_4')?.importance).toBe(IMPORTANCE.LOW);
  });
});

describe('inheritedImportance', () => {
  it('꺼 둠 · 무음은 그대로, 모름 · 더 높음은 HIGH', () => {
    expect(inheritedImportance(undefined)).toBe(IMPORTANCE.HIGH);
    expect(inheritedImportance(IMPORTANCE.UNKNOWN)).toBe(IMPORTANCE.HIGH);
    expect(inheritedImportance(IMPORTANCE.UNSPECIFIED)).toBe(IMPORTANCE.HIGH);
    expect(inheritedImportance(IMPORTANCE.NONE)).toBe(IMPORTANCE.NONE);
    expect(inheritedImportance(IMPORTANCE.MIN)).toBe(IMPORTANCE.MIN);
    expect(inheritedImportance(IMPORTANCE.LOW)).toBe(IMPORTANCE.LOW);
    expect(inheritedImportance(IMPORTANCE.DEFAULT)).toBe(IMPORTANCE.DEFAULT);
    expect(inheritedImportance(IMPORTANCE.MAX)).toBe(IMPORTANCE.HIGH);
  });
});
