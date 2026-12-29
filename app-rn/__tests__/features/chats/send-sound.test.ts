/**
 * 보내기 효과음 재생기 — 네이티브 오디오 없이 가짜 모듈로 규칙만 고정한다.
 *
 * - 부르는 그 차례에는 타이머만 건다 — 불러오기 · 플레이어 만들기는 다음 차례(보내기를 늦추지 않는다).
 * - 처음 소리를 낼 때 **한 번만** 불러온다. 무슨 일이 나도 던지지 않는다.
 * - 무음 모드면 울리지 않고 음악과 섞이는 세션으로 맞춘 **뒤에만** 낸다.
 * - iOS: 플레이어 하나를 계속 쓰고, 준비된 뒤 울린 적이 있을 때만 처음으로 되감는다.
 * - 안드로이드: 소리마다 새 플레이어 — 다 울리면(또는 대체 타이머) 버린다(MediaSession 이 미디어 버튼을
 *   가로채지 않게). 겹치지 않게 앞 플레이어는 새로 내기 전에 버린다.
 * - jest 에서는 실제 expo-audio 를 부르지도 않는다(아무 일도 안 한다).
 */

import {
  createSendSound,
  createThrottled,
  playAppSoundPreview,
  playReceiveSound,
  playSendSound,
  SEND_SOUND_AUDIO_MODE,
  SEND_SOUND_RELEASE_FALLBACK_MS,
  SEND_SOUND_VOLUME,
  type SendSoundAudio,
  type SendSoundDeps,
  type SendSoundPlayer,
  type SendSoundStatus,
} from '@/features/chats/send-sound';

// 실제 모듈은 불러오는 순간을 센다 — jest 에서는 한 번도 불리면 안 된다.
const mockExpoAudioLoaded = jest.fn();
jest.mock('expo-audio', () => {
  mockExpoAudioLoaded();
  return {
    createAudioPlayer: jest.fn(),
    setAudioModeAsync: jest.fn(async () => undefined),
  };
});

const SOURCE = 42;

interface FakePlayer extends SendSoundPlayer {
  isLoaded: boolean;
  currentTime: number;
  seekTo: jest.Mock<Promise<void>, [number, number?, number?]>;
  play: jest.Mock<void, []>;
  remove: jest.Mock<void, []>;
  release: jest.Mock<void, []>;
  /** 구독을 푼 횟수. */
  unsubscribed: jest.Mock<void, []>;
  /** 네이티브가 보내는 재생 상태 알림을 흉내 낸다. */
  emit: (status: SendSoundStatus) => void;
}

function makeFakePlayer(): FakePlayer {
  const listeners = new Set<(status: SendSoundStatus) => void>();
  const unsubscribed = jest.fn<void, []>();
  return {
    volume: 1,
    isLoaded: false,
    currentTime: 0,
    seekTo: jest.fn<Promise<void>, [number, number?, number?]>(async () => undefined),
    play: jest.fn<void, []>(),
    addListener: (_eventName, listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          unsubscribed();
          listeners.delete(listener);
        },
      };
    },
    remove: jest.fn<void, []>(),
    release: jest.fn<void, []>(),
    unsubscribed,
    emit: (status) => {
      for (const listener of [...listeners]) listener(status);
    },
  };
}

function fakeAudio() {
  const players: FakePlayer[] = [];
  const audio = {
    createAudioPlayer: jest.fn((_source: number, _options: unknown): SendSoundPlayer => {
      const player = makeFakePlayer();
      players.push(player);
      return player;
    }),
    setAudioModeAsync: jest.fn(async (_mode: unknown) => undefined),
  };
  return { audio, players };
}

function setup(over: Partial<SendSoundDeps> = {}) {
  const { audio, players } = fakeAudio();
  const deps = {
    loadAudio: jest.fn((): SendSoundAudio | null => audio),
    reapplyModeEachPlay: false,
    releaseAfterPlay: false,
    ...over,
  };
  const playRequest = createSendSound(deps);
  // 앱의 `playSendSound` 처럼 — 소리 파일은 낼 때마다 지금 테마로 고른다.
  let current = SOURCE;
  const loadSource = jest.fn(() => current);
  const play = (volume = SEND_SOUND_VOLUME) => playRequest({ source: loadSource, volume });
  const setSource = (next: number) => {
    current = next;
  };
  return { play, audio, players, loadAudio: deps.loadAudio, loadSource, setSource };
}

/** iOS 처럼: 세션은 매번 · 플레이어는 하나를 계속. */
const IOS: Partial<SendSoundDeps> = { reapplyModeEachPlay: true, releaseAfterPlay: false };
/** 안드로이드처럼: 세션은 한 번 · 플레이어는 소리마다 새로. */
const ANDROID: Partial<SendSoundDeps> = { reapplyModeEachPlay: false, releaseAfterPlay: true };

/** 재생은 fire-and-forget 이다 — 안쪽 await 들이 끝나도록 마이크로태스크를 비운다. */
async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** 미뤄 둔 차례(`setTimeout 0`)를 돌리고 안쪽 await 를 비운다. `ms` 만큼 시간을 더 흘릴 수 있다. */
async function settle(ms = 0) {
  jest.advanceTimersByTime(ms);
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('createSendSound — 보내기를 늦추지 않는다', () => {
  it('부르는 그 차례에는 불러오지도 만들지도 않는다 — 다음 차례에 한다', async () => {
    const { play, audio, loadAudio, loadSource } = setup();
    expect(play()).toBeUndefined();
    // 누름 처리 안에서는 네이티브 일을 하나도 하지 않는다(첫 보내기도 마찬가지).
    expect(loadAudio).not.toHaveBeenCalled();
    expect(loadSource).not.toHaveBeenCalled();
    expect(audio.createAudioPlayer).not.toHaveBeenCalled();
    expect(audio.setAudioModeAsync).not.toHaveBeenCalled();

    await settle();
    expect(loadAudio).toHaveBeenCalledTimes(1);
    expect(audio.createAudioPlayer).toHaveBeenCalledTimes(1);
  });

  it('두 번째부터도 부르는 차례에는 아무 네이티브 일도 하지 않는다', async () => {
    const { play, audio, players } = setup(IOS);
    play();
    await settle();
    players[0]!.isLoaded = true;
    players[0]!.currentTime = 0.1;
    const modeCalls = audio.setAudioModeAsync.mock.calls.length;

    play();
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(modeCalls);
    expect(players[0]!.seekTo).not.toHaveBeenCalled();
    expect(players[0]!.play).toHaveBeenCalledTimes(1);
  });
});

describe('createSendSound — 공통 규칙', () => {
  it('오디오 모듈은 처음 소리를 낼 때 한 번만 불러온다 — 소리 파일은 낼 때마다 지금 테마로 고른다', async () => {
    const { play, loadAudio, loadSource } = setup(IOS);
    expect(loadAudio).not.toHaveBeenCalled(); // 만들기만 해서는 불러오지 않는다(lazy).
    play();
    play();
    await settle();
    play();
    await settle();
    expect(loadAudio).toHaveBeenCalledTimes(1);
    expect(loadSource).toHaveBeenCalledTimes(3);
  });

  it('iOS — 테마(소리 파일)가 바뀌면 그 파일의 플레이어를 따로 만들고, 돌아오면 다시 쓴다', async () => {
    const { play, audio, players, setSource } = setup(IOS);
    play();
    await settle();
    setSource(SOURCE + 1);
    play(0.9);
    await settle();
    setSource(SOURCE);
    play();
    await settle();

    expect(audio.createAudioPlayer.mock.calls.map(([source]) => source)).toEqual([
      SOURCE,
      SOURCE + 1,
    ]);
    expect(players.map((p) => p.volume)).toEqual([SEND_SOUND_VOLUME, 0.9]);
    expect(players[0]!.play).toHaveBeenCalledTimes(2);
    expect(players[1]!.play).toHaveBeenCalledTimes(1);
  });

  it('안드로이드 — 소리마다 지금 파일 · 볼륨으로 새 플레이어를 만든다', async () => {
    const { play, audio, players, setSource } = setup(ANDROID);
    play();
    await settle();
    setSource(SOURCE + 2);
    play(1);
    await settle();
    expect(audio.createAudioPlayer.mock.calls.map(([source]) => source)).toEqual([
      SOURCE,
      SOURCE + 2,
    ]);
    expect(players.map((p) => p.volume)).toEqual([SEND_SOUND_VOLUME, 1]);
  });

  it('무음 모드에서는 울리지 않고 음악은 끊지 않는 세션으로 맞춘 뒤에 낸다', async () => {
    for (const platform of [IOS, ANDROID]) {
      const { play, audio, players } = setup(platform);
      play();
      await settle();

      expect(audio.setAudioModeAsync).toHaveBeenCalledWith(SEND_SOUND_AUDIO_MODE);
      expect(audio.setAudioModeAsync.mock.invocationCallOrder[0]!).toBeLessThan(
        players[0]!.play.mock.invocationCallOrder[0]!,
      );
    }
    expect(SEND_SOUND_AUDIO_MODE).toEqual(
      expect.objectContaining({
        playsInSilentMode: false,
        interruptionMode: 'mixWithOthers',
        shouldPlayInBackground: false,
        allowsRecording: false,
      }),
    );
  });

  it('세션 설정은 한 번만(안드로이드) — 빠르게 여러 번 불러도 한 번이다', async () => {
    const { play, audio, players } = setup(ANDROID);
    play();
    play();
    await settle();
    play();
    await settle();
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(1);
    expect(players).toHaveLength(3);
  });

  it('iOS 는 낼 때마다 세션을 다시 맞춘다(동영상 뷰어가 바꿔 놓을 수 있다)', async () => {
    const { play, audio } = setup(IOS);
    play();
    await settle();
    play();
    await settle();
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(2);
  });

  it('세션 설정이 실패하면 울리지 않고(음악을 멈출 수 있다) 다음에 다시 맞춘다', async () => {
    const { play, audio, players } = setup(ANDROID);
    audio.setAudioModeAsync.mockRejectedValueOnce(new Error('session busy'));
    play();
    await settle();
    // 안드로이드는 플레이어(= MediaSession)도 만들지 않는다.
    expect(players).toHaveLength(0);

    play();
    await settle();
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(2);
    expect(players).toHaveLength(1);
    expect(players[0]!.play).toHaveBeenCalledTimes(1);
  });

  it('모듈이 없으면(null) 아무 일도 안 하고, 다시 불러오려 하지 않고, 타이머도 걸지 않는다', async () => {
    const { play, loadAudio, loadSource } = setup({ loadAudio: jest.fn(() => null) });
    expect(() => play()).not.toThrow();
    await settle();
    expect(loadAudio).toHaveBeenCalledTimes(1);
    expect(loadSource).not.toHaveBeenCalled();

    play();
    expect(jest.getTimerCount()).toBe(0);
    await settle();
    expect(loadAudio).toHaveBeenCalledTimes(1);
  });

  it('불러오기 · 만들기 · 재생 · 되감기가 던져도 밖으로 새지 않는다', async () => {
    const throwingLoad = setup({
      loadAudio: jest.fn(() => {
        throw new Error('Cannot find native module ExpoAudio');
      }),
    });
    expect(() => throwingLoad.play()).not.toThrow();
    await settle();
    expect(() => throwingLoad.play()).not.toThrow();
    await settle();
    expect(throwingLoad.loadAudio).toHaveBeenCalledTimes(1);

    // 만들다 던지면 그 뒤로는 만들려 하지 않는다.
    const throwingCreate = setup(ANDROID);
    throwingCreate.audio.createAudioPlayer.mockImplementationOnce(() => {
      throw new Error('player init failed');
    });
    expect(() => throwingCreate.play()).not.toThrow();
    await settle();
    throwingCreate.play();
    await settle();
    expect(throwingCreate.audio.createAudioPlayer).toHaveBeenCalledTimes(1);

    const throwingPlay = setup(IOS);
    throwingPlay.play();
    await settle();
    const player = throwingPlay.players[0]!;
    player.isLoaded = true;
    player.currentTime = 0.1;
    player.play.mockImplementation(() => {
      throw new Error('play failed');
    });
    player.seekTo.mockRejectedValueOnce(new Error('seek failed'));
    expect(() => throwingPlay.play()).not.toThrow();
    expect(() => throwingPlay.play()).not.toThrow();
    await settle();
  });

  it('만든 뒤 볼륨 설정이 던지면 만든 플레이어는 놓아 준다(MediaSession 을 남기지 않는다)', async () => {
    const { play, audio } = setup(ANDROID);
    const broken = makeFakePlayer();
    Object.defineProperty(broken, 'volume', {
      set: () => {
        throw new Error('volume failed');
      },
    });
    audio.createAudioPlayer.mockImplementationOnce(() => broken);
    play();
    await settle();
    expect(broken.release).toHaveBeenCalledTimes(1);
    expect(broken.play).not.toHaveBeenCalled();
  });
});

describe('createSendSound — iOS: 하나를 계속 쓴다', () => {
  it('플레이어 하나를 낮은 볼륨으로 만들어 계속 쓰고, 버리지 않는다', async () => {
    const { play, audio, players } = setup(IOS);
    play();
    play();
    play();
    await settle();
    play();
    await settle(SEND_SOUND_RELEASE_FALLBACK_MS * 2);

    expect(audio.createAudioPlayer).toHaveBeenCalledTimes(1);
    expect(audio.createAudioPlayer).toHaveBeenCalledWith(SOURCE, expect.any(Object));
    expect(players).toHaveLength(1);
    expect(players[0]!.volume).toBe(SEND_SOUND_VOLUME);
    expect(SEND_SOUND_VOLUME).toBeLessThanOrEqual(0.5);
    expect(players[0]!.play).toHaveBeenCalledTimes(4);
    expect(players[0]!.release).not.toHaveBeenCalled();
  });

  it('같은 소리 파일을 다른 볼륨으로 내면 낼 때마다 그 볼륨으로 맞춘다 — 미리듣기 뒤에도 작게 (2026-10-31)', async () => {
    const { play, players } = setup(IOS);
    play(1); // 설정의 미리듣기
    await settle();
    expect(players[0]!.volume).toBe(1);

    play(SEND_SOUND_VOLUME); // 같은 파일로 보내기 소리
    await settle();
    expect(players).toHaveLength(1);
    expect(players[0]!.volume).toBe(SEND_SOUND_VOLUME);
    expect(players[0]!.play).toHaveBeenCalledTimes(2);
  });

  it('준비 전(첫 소리)에는 되감지 않고 바로 낸다', async () => {
    const { play, players } = setup(IOS);
    play();
    await settle();
    expect(players[0]!.seekTo).not.toHaveBeenCalled();
    expect(players[0]!.play).toHaveBeenCalledTimes(1);

    // 아직 준비가 안 됐으면 위치가 있어도 되감지 않는다(옛 iOS 는 여기서 앱이 죽었다).
    players[0]!.currentTime = 0.05;
    play();
    await settle();
    expect(players[0]!.seekTo).not.toHaveBeenCalled();
    expect(players[0]!.play).toHaveBeenCalledTimes(2);
  });

  it('준비됐지만 0초면(아직 안 울림) 되감지 않는다', async () => {
    const { play, players } = setup(IOS);
    play();
    await settle();
    players[0]!.isLoaded = true;
    players[0]!.currentTime = 0;
    play();
    await settle();
    expect(players[0]!.seekTo).not.toHaveBeenCalled();
    expect(players[0]!.play).toHaveBeenCalledTimes(2);
  });

  it('준비된 뒤 울린 적이 있으면 처음으로 되감고 낸다 — 겹치지 않고 다시 시작한다', async () => {
    const { play, players } = setup(IOS);
    play();
    await settle();
    const player = players[0]!;
    player.isLoaded = true;
    player.currentTime = 0.1; // 다 울려 끝에 멈춰 있다(또는 울리는 중).

    play();
    await settle();
    expect(player.seekTo).toHaveBeenCalledTimes(1);
    expect(player.seekTo).toHaveBeenCalledWith(0, 0, 0);
    expect(player.play).toHaveBeenCalledTimes(2);
    // 처음으로 돌린 **뒤에** 낸다.
    expect(player.seekTo.mock.invocationCallOrder[0]!).toBeLessThan(
      player.play.mock.invocationCallOrder[1]!,
    );
  });
});

describe('createSendSound — 안드로이드: 소리마다 새로 만들고 버린다', () => {
  it('다 울렸다는 알림이 오면 바로 버린다 — 목록에서 빼고 네이티브(MediaSession)까지 푼다', async () => {
    const { play, players } = setup(ANDROID);
    play();
    await settle();
    const player = players[0]!;
    expect(player.volume).toBe(SEND_SOUND_VOLUME);
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(player.seekTo).not.toHaveBeenCalled(); // 새 플레이어는 되감을 게 없다.
    expect(player.release).not.toHaveBeenCalled();

    player.emit({ didJustFinish: false }); // 중간 상태 알림은 무시한다.
    expect(player.release).not.toHaveBeenCalled();

    player.emit({ didJustFinish: true });
    expect(player.unsubscribed).toHaveBeenCalledTimes(1);
    expect(player.remove).toHaveBeenCalledTimes(1);
    expect(player.release).toHaveBeenCalledTimes(1);
    expect(player.remove.mock.invocationCallOrder[0]!).toBeLessThan(
      player.release.mock.invocationCallOrder[0]!,
    );
    // 대체 타이머도 함께 풀렸다 — 두 번 버리지 않는다.
    await settle(SEND_SOUND_RELEASE_FALLBACK_MS);
    expect(player.release).toHaveBeenCalledTimes(1);
  });

  it('알림이 끝내 안 오면(무음 모드라 안 울림 등) 대체 타이머가 버린다 — 그 전에는 버리지 않는다', async () => {
    const { play, players } = setup(ANDROID);
    play();
    await settle();
    const player = players[0]!;

    await settle(SEND_SOUND_RELEASE_FALLBACK_MS - 1);
    expect(player.release).not.toHaveBeenCalled(); // 늦게 불러온 소리를 울리는 도중에 자르지 않는다.

    await settle(1);
    expect(player.remove).toHaveBeenCalledTimes(1);
    expect(player.release).toHaveBeenCalledTimes(1);
    expect(player.unsubscribed).toHaveBeenCalledTimes(1);

    player.emit({ didJustFinish: true }); // 늦게 온 알림은 아무 일도 안 한다.
    expect(player.release).toHaveBeenCalledTimes(1);
  });

  it('울리는 중에 또 보내면 앞 플레이어를 먼저 버리고 새로 낸다 — 겹치지 않는다', async () => {
    const { play, audio, players } = setup(ANDROID);
    play();
    await settle();
    play();
    await settle();

    expect(audio.createAudioPlayer).toHaveBeenCalledTimes(2);
    const [first, second] = [players[0]!, players[1]!];
    expect(first.release).toHaveBeenCalledTimes(1);
    expect(first.release.mock.invocationCallOrder[0]!).toBeLessThan(
      second.play.mock.invocationCallOrder[0]!,
    );
    expect(second.play).toHaveBeenCalledTimes(1);
    expect(second.release).not.toHaveBeenCalled();

    // 앞 플레이어의 늦은 알림이 새 플레이어를 버리지 않는다.
    first.emit({ didJustFinish: true });
    expect(second.release).not.toHaveBeenCalled();
    second.emit({ didJustFinish: true });
    expect(second.release).toHaveBeenCalledTimes(1);
    expect(first.release).toHaveBeenCalledTimes(1);
  });

  it('재생이 던지면 만든 플레이어를 바로 버린다', async () => {
    const { play, audio } = setup(ANDROID);
    const broken = makeFakePlayer();
    broken.play.mockImplementation(() => {
      throw new Error('play failed');
    });
    audio.createAudioPlayer.mockImplementationOnce(() => broken);
    expect(() => play()).not.toThrow();
    await settle();
    expect(broken.release).toHaveBeenCalledTimes(1);
  });

  it('버리기가 던져도 밖으로 새지 않고, 나머지 정리는 마저 한다', async () => {
    const { play, players } = setup(ANDROID);
    play();
    await settle();
    const player = players[0]!;
    player.remove.mockImplementation(() => {
      throw new Error('already removed');
    });
    expect(() => player.emit({ didJustFinish: true })).not.toThrow();
    expect(player.release).toHaveBeenCalledTimes(1);
  });
});

describe('playSendSound (앱이 쓰는 것)', () => {
  it('jest 에서는 아무 일도 안 한다 — expo-audio 를 부르지도, 타이머를 걸지도 않는다', async () => {
    expect(() => playSendSound()).not.toThrow();
    expect(() => playSendSound()).not.toThrow();
    expect(() => playAppSoundPreview('3')).not.toThrow();
    expect(() => playReceiveSound()).not.toThrow();
    expect(jest.getTimerCount()).toBe(0);
    await settle();
    expect(mockExpoAudioLoaded).not.toHaveBeenCalled();
  });
});

describe('createThrottled (받을 때 소리 간격)', () => {
  it('간격 안에 다시 부르면 건너뛰고, 간격이 지나면 다시 낸다', () => {
    let now = 1000;
    const fn = jest.fn();
    const throttled = createThrottled(1500, fn, () => now);
    throttled();
    now += 200;
    throttled();
    now += 1299;
    throttled();
    expect(fn).toHaveBeenCalledTimes(1);
    now += 1;
    throttled();
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
