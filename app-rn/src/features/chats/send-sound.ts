import { Platform } from 'react-native';

import type { AudioMode, AudioPlayerOptions } from 'expo-audio';

import { useAppSoundStore } from '@/features/notifications/app-sound-store';
import type { AppSoundId } from '@/features/notifications/app-sounds';

/**
 * 메시지를 보낼 때 · 받을 때 나는 작은 8비트 '뿅' 소리 — 설정의 '보낼 때 소리' · '받을 때 소리'(1번 ~
 * 6번, 기본 1번)를 따른다 (2026-10-30). 설정에서 소리를 미리 들려줄 때도 같은 재생기를 쓴다
 * ({@link playAppSoundPreview}).
 *
 * 소리(`assets/sounds/binu_sound_{1..6}.wav`)는 외부 음원 없이 직접 합성했다
 * (`tools/game_sounds_wav.py` — 게임 음원이 아니라 느낌만 살린 새 효과음 · 최고 크기 0.6). 보낼 때 ·
 * 받을 때는 앱이 재생 볼륨({@link SEND_SOUND_VOLUME})을 작게 곱한다.
 *
 * 지키는 것:
 *   - **보내기를 막지도 늦추지도 않는다.** 부르면 타이머 하나만 걸고 바로 돌아온다 — 모듈 불러오기 ·
 *     플레이어 만들기 같은 네이티브 일은 누름 처리가 끝난 **다음 차례**(`setTimeout 0`)에 한다
 *     (안드로이드는 플레이어를 만들 때 메인 스레드를 기다린다 — 첫 보내기가 그만큼 늦었다).
 *     부르는 쪽도 보내기를 먼저 시작하고 소리는 그 뒤에 부른다. 무슨 일이 나도 던지지 않는다.
 *   - **무음 모드면 울리지 않는다.** iOS 무음 스위치 · 안드로이드 무음/진동 모드 둘 다
 *     (`playsInSilentMode: false`).
 *   - **듣던 음악을 끊거나 줄이지 않는다** — 섞어서 낸다(`interruptionMode: 'mixWithOthers'`).
 *     안드로이드는 이 모드일 때 오디오 포커스를 아예 요청하지 않는다.
 *   - **겹치지 않는다.** 울리는 중에 또 부르면 **처음부터 다시** 낸다(건너뛰지 않는다 — 빠르게
 *     여러 번 보내도 누를 때마다 바로 들린다).
 *   - **안드로이드는 소리마다 플레이어를 새로 만들고, 다 울리면 바로 버린다.** expo-audio 는
 *     플레이어마다 Media3 MediaSession 을 만든다. 오래 살려 두면 '마지막으로 소리를 낸 앱' 이 된
 *     우리 세션이 이어폰 · 블루투스의 재생/일시정지 버튼을 가로챈다 — 음악 앱 대신 '뿅' 이 다시
 *     울리고(무음 확인도 건너뛴다) 음악은 멈추지 않는다. 버리면 세션도 함께 풀려 버튼이 음악 앱으로
 *     돌아간다. iOS 는 하나를 계속 쓴다 — 잠금화면 조작(`setActiveForLockScreen`)을 켜지 않는 한
 *     원격 명령을 등록하지 않아 이런 문제가 없고, 매번 만들면 소리 파일을 매번 다시 준비해야 한다.
 *   - 소리를 처음 낼 때 한 번만 불러온다(lazy). 방을 여는 경로에 오디오 모듈을 얹지 않는다.
 *   - 네이티브 모듈이 없으면(jest · expo-audio 가 들어가기 전 네이티브 빌드) 조용히 아무것도 안 한다.
 */

/** 보낼 때 · 받을 때 재생 볼륨(0~1) — 소리 파일은 알림용으로 크게(0.6) 만들었으니 여기서 작게 줄인다.
 *  곁들이는 소리라 작아야 한다. */
export const SEND_SOUND_VOLUME = 0.25;

/**
 * 오디오 세션 설정. iOS 에서 `playsInSilentMode: false` + `mixWithOthers` 는 `.ambient` 카테고리다
 * (무음 스위치를 따르고 다른 앱 소리와 섞인다).
 */
export const SEND_SOUND_AUDIO_MODE: Partial<AudioMode> = {
  playsInSilentMode: false,
  interruptionMode: 'mixWithOthers',
  shouldPlayInBackground: false,
  allowsRecording: false,
  shouldRouteThroughEarpiece: false,
};

/**
 * 다 울렸다는 알림(`didJustFinish`)이 끝내 안 올 때 플레이어를 버리는 시각(ms, `play()` 부터).
 * 무음 모드라 아예 안 울렸거나(안드로이드는 `play()` 가 조용히 돌아온다) 불러오기가 실패한 경우다.
 * 소리는 100ms 지만 300ms 처럼 짧게 두지 않는다 — 이 타이머는 알림과 **함께** 돌아서, 소리 파일을
 * 늦게 불러오는 기기(첫 플레이어 · 개발 빌드는 Metro 에서 받는다)에서는 울리는 도중에 잘라 버린다.
 */
export const SEND_SOUND_RELEASE_FALLBACK_MS = 1000;

/** 재생 상태 알림 주기(ms). 끝남 알림은 주기와 상관없이 바로 오므로 길게 둔다. */
const STATUS_UPDATE_INTERVAL_MS = 1000;

/** expo-audio 재생 상태 중 여기서 보는 것. */
export interface SendSoundStatus {
  didJustFinish: boolean;
}

/** expo-audio 플레이어 중 여기서 쓰는 만큼만 — 테스트가 가짜를 넣는다. */
export interface SendSoundPlayer {
  volume: number;
  /** 소리 파일을 다 불러와 재생 준비가 됐는지. 준비 전 되감기는 iOS 에서 위험하다(아래 참고). */
  readonly isLoaded: boolean;
  /** 지금 위치(초). */
  readonly currentTime: number;
  seekTo: (
    seconds: number,
    toleranceMillisBefore?: number,
    toleranceMillisAfter?: number,
  ) => Promise<void>;
  play: () => void;
  addListener: (
    eventName: 'playbackStatusUpdate',
    listener: (status: SendSoundStatus) => void,
  ) => { remove: () => void };
  /** 모듈의 플레이어 목록에서 뺀다 — 안드로이드는 안 빼면 버린 플레이어가 목록에 쌓인다. */
  remove: () => void;
  /** 네이티브 플레이어(안드로이드는 MediaSession 까지)를 푼다. */
  release: () => void;
}

/** expo-audio 모듈 중 여기서 쓰는 만큼만. */
export interface SendSoundAudio {
  createAudioPlayer: (source: number, options: AudioPlayerOptions) => SendSoundPlayer;
  setAudioModeAsync: (mode: Partial<AudioMode>) => Promise<void>;
}

export interface SendSoundDeps {
  /** 오디오 모듈을 불러온다. 없으면 null(또는 던짐) — 그러면 이후로도 소리를 내지 않는다. */
  loadAudio: () => SendSoundAudio | null;
  /**
   * 소리를 낼 때마다 오디오 세션을 다시 맞춘다. iOS 는 켠다 — 동영상 뷰어(expo-video)가 열릴 때마다
   * 세션을 `.playback`(무음 스위치를 무시)으로 바꿔 두므로, 한 번만 맞추면 그 뒤로 무음 모드에서도 울린다.
   * 안드로이드는 끈다 — 세션 설정이 스피커폰 · 오디오 모드까지 건드려서 처음 한 번만 한다.
   */
  reapplyModeEachPlay: boolean;
  /**
   * 소리마다 플레이어를 새로 만들고 다 울리면 버린다. 안드로이드는 켠다(MediaSession 이 미디어 버튼을
   * 가로채지 않게 — 위 머리말). iOS 는 끈다(소리 파일마다 하나를 계속 쓰고 처음으로 되감아 다시 낸다).
   */
  releaseAfterPlay: boolean;
}

/** 한 번 낼 소리 — 소리 파일(`require` 한 에셋)을 부르는 함수와 재생 볼륨. */
export interface SoundRequest {
  /** 소리를 낼 때마다 부른다(테마가 바뀌면 다른 파일이다). 던지면 그 소리만 건너뛴다. */
  source: () => number;
  volume: number;
}

/**
 * 소리 재생기를 만든다. 앱은 아래 {@link playSendSound} · {@link playNotifySoundPreview} 만 쓰고,
 * 테스트는 가짜 오디오를 넣어 이 함수를 직접 검증한다.
 */
export function createSendSound(deps: SendSoundDeps): (request: SoundRequest) => void {
  // undefined = 아직 안 불러옴 · null = 이 기기에서는 못 낸다(모듈 없음 · 만들기 실패) — 다시 시도하지 않는다.
  let loaded: { audio: SendSoundAudio } | null | undefined;
  // 소리 파일마다 계속 쓰는 플레이어(iOS). 안드로이드는 쓰지 않는다. 파일은 6개뿐이다.
  const kept = new Map<number, SendSoundPlayer>();
  // 아직 안 버린 플레이어를 지금 버리는 함수(안드로이드) — 다음 소리가 겹치지 않게 먼저 부른다.
  let retireCurrent: (() => void) | null = null;
  // 한 번만 맞추는 플랫폼(안드로이드)의 세션 설정 — 빠르게 여러 번 보내도 한 번만 부른다. 실패하면 비워서
  // 다음 소리 때 다시 맞춘다.
  let modeOnce: Promise<void> | null = null;

  const applyMode = (audio: SendSoundAudio): Promise<void> => {
    if (deps.reapplyModeEachPlay) return audio.setAudioModeAsync(SEND_SOUND_AUDIO_MODE);
    modeOnce ??= audio.setAudioModeAsync(SEND_SOUND_AUDIO_MODE).catch((error: unknown) => {
      modeOnce = null;
      throw error;
    });
    return modeOnce;
  };

  const load = () => {
    if (loaded !== undefined) return loaded;
    loaded = null;
    try {
      const audio = deps.loadAudio();
      if (audio !== null) loaded = { audio };
    } catch {
      // 네이티브 모듈이 없는 빌드 등 — 소리 없이 지나간다.
    }
    return loaded;
  };

  /** 플레이어를 놓아 준다. 셋 다 따로 감싼다 — 하나가 던져도 나머지는 푼다. */
  const discard = (player: SendSoundPlayer, subscription: { remove: () => void } | null) => {
    try {
      subscription?.remove();
    } catch {
      // 이미 풀린 구독 등.
    }
    try {
      player.remove();
    } catch {
      // 이미 빠진 플레이어 등.
    }
    try {
      player.release();
    } catch {
      // 이미 푼 플레이어 등.
    }
  };

  /** 만들다 던지면 이후로 소리를 내지 않는다(모듈이 반쯤 깨진 빌드 — 매번 다시 던질 뿐이다). */
  const createPlayer = (audio: SendSoundAudio, source: number, volume: number): SendSoundPlayer => {
    let player: SendSoundPlayer | null = null;
    try {
      player = audio.createAudioPlayer(source, { updateInterval: STATUS_UPDATE_INTERVAL_MS });
      player.volume = volume;
      return player;
    } catch (error) {
      loaded = null;
      // 만든 뒤에 던졌으면(볼륨 등) 만든 것은 놓아 준다 — 안드로이드는 MediaSession 이 남는다.
      if (player !== null) discard(player, null);
      throw error;
    }
  };

  /** 안드로이드 — 새 플레이어로 한 번 내고, 다 울리면(또는 대체 타이머가 되면) 버린다. */
  const playFresh = (audio: SendSoundAudio, source: number, volume: number) => {
    // 아직 울리는 앞 소리는 지금 버린다 — 겹치지 않고 처음부터 새로 낸다.
    retireCurrent?.();
    const player = createPlayer(audio, source, volume);
    let retired = false;
    let subscription: { remove: () => void } | null = null;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const retire = () => {
      if (retired) return;
      retired = true;
      if (fallback !== undefined) clearTimeout(fallback);
      if (retireCurrent === retire) retireCurrent = null;
      discard(player, subscription);
    };
    fallback = setTimeout(retire, SEND_SOUND_RELEASE_FALLBACK_MS);
    retireCurrent = retire;
    try {
      subscription = player.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) retire();
      });
    } catch {
      // 끝남 알림을 못 받아도 대체 타이머가 버린다 — 소리는 낸다.
    }
    try {
      player.play();
    } catch (error) {
      retire();
      throw error;
    }
  };

  /** iOS — 소리 파일마다 하나를 계속 쓴다. 볼륨은 낼 때마다 맞추고, 울린 적이 있으면(준비된 뒤에만)
   *  처음으로 되감고 낸다. */
  const playKept = async (audio: SendSoundAudio, source: number, volume: number) => {
    let player = kept.get(source);
    if (player === undefined) {
      player = createPlayer(audio, source, volume);
      kept.set(source, player);
    }
    // 볼륨은 낼 때마다 다시 맞춘다 (2026-10-31). 설정의 미리듣기(1)와 보낼 때 · 받을 때(0.25)가 같은 소리
    // 파일이라 같은 플레이어를 쓴다 — 만들 때만 맞추면 먼저 낸 쪽 볼륨이 굳어서, 미리 들은 뒤로는 보낼 때 ·
    // 받을 때 소리가 네 배 크게 났다.
    try {
      player.volume = volume;
    } catch {
      // 볼륨을 못 바꿔도 소리는 낸다.
    }
    // 되감기는 필요할 때만, 준비된 뒤에만. 새 플레이어는 이미 0초라 되감을 게 없고, 준비 전 되감기는
    // 취소되거나(현재 iOS) 앱이 죽는다(옛 iOS · 'cannot service a seek request … until its status is
    // ReadyToPlay' — JS 가 못 잡는다). 허용 오차 0 — iOS 는 기본이 '근처면 됨'이다.
    if (player.isLoaded && player.currentTime > 0) await player.seekTo(0, 0, 0);
    player.play();
  };

  const run = async (request: SoundRequest) => {
    try {
      const ready = load();
      if (ready === null) return;
      const source = request.source();
      // 세션을 먼저 맞춘다 — 실패하면 울리지 않는다(안드로이드는 이 설정 없이 울리면 오디오 포커스를
      // 잡아 듣던 음악을 멈춘다).
      await applyMode(ready.audio);
      if (deps.releaseAfterPlay) playFresh(ready.audio, source, request.volume);
      else await playKept(ready.audio, source, request.volume);
    } catch {
      // 소리는 곁들이는 피드백이다 — 실패해도 조용히 넘어간다.
    }
  };

  return (request) => {
    // 못 내는 기기로 판명났으면 타이머도 걸지 않는다.
    if (loaded === null) return;
    try {
      // 누름 처리(보내기 시작 · 입력창 비우기 · 낙관적 말풍선 그리기)가 끝난 다음 차례에 한다.
      setTimeout(() => {
        void run(request);
      }, 0);
    } catch {
      // 타이머조차 못 거는 환경 — 소리 없이 지나간다.
    }
  };
}

/** jest 에는 네이티브 오디오가 없다 — 테스트 중에는 모듈을 부르지도, 타이머를 걸지도 않는다. */
function isJest(): boolean {
  return typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;
}

function loadExpoAudio(): SendSoundAudio | null {
  // 정적 import 를 피한 이유: expo-audio 는 불러오는 순간 네이티브 모듈을 찾고, 없으면 던진다.
  // 이 파일은 입력창이 끌고 오므로, 정적 import 면 expo-audio 가 들어가기 전 네이티브 빌드에서
  // 채팅방이 통째로 죽는다. 처음 소리를 낼 때만 불러오고, 던지면 소리 없이 지나간다.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-audio') as typeof import('expo-audio');
}

/**
 * 소리 파일. `require` 는 문자열을 조립할 수 없어(번들러가 정적으로 찾는다) 번호마다 적는다.
 * 소리를 낼 때만 부른다 — jest 는 wav 를 모른다.
 */
function appSoundSource(id: AppSoundId): number {
  switch (id) {
    case '2':
      return require('../../../assets/sounds/binu_sound_2.wav') as number;
    case '3':
      return require('../../../assets/sounds/binu_sound_3.wav') as number;
    case '4':
      return require('../../../assets/sounds/binu_sound_4.wav') as number;
    case '5':
      return require('../../../assets/sounds/binu_sound_5.wav') as number;
    case '6':
      return require('../../../assets/sounds/binu_sound_6.wav') as number;
    default:
      return require('../../../assets/sounds/binu_sound_1.wav') as number;
  }
}

/** 설정에서 미리 들려줄 때의 볼륨 — 실제 알림처럼 들리게 줄이지 않는다(무음 모드면 울리지 않는 건 같다). */
export const SOUND_PREVIEW_VOLUME = 1;

/**
 * 받을 때 소리를 다시 내기까지의 최소 간격(ms). 앱을 열 때 밀린 메시지가 한꺼번에 들어오거나 단톡이
 * 몰아칠 때 소리가 줄줄이 이어지지 않게 — 그 사이에 온 메시지는 조용히 지나간다.
 */
export const RECEIVE_SOUND_MIN_INTERVAL_MS = 1500;

const playSound: (request: SoundRequest) => void = isJest()
  ? () => undefined
  : createSendSound({
      loadAudio: loadExpoAudio,
      reapplyModeEachPlay: Platform.OS === 'ios',
      releaseAfterPlay: Platform.OS === 'android',
    });

/**
 * 메시지 보내기 소리를 낸다 — 사용자가 보내기를 누른 그 순간(서버 응답을 기다리지 않는다).
 * 소리는 설정의 '보낼 때 소리' 다. 보내기를 **먼저** 시작한 뒤에 부른다. 자동 재전송 · 받은 메시지에는
 * 부르지 않는다. 부르면 바로 돌아오고 절대 던지지 않는다. jest 에서는 아무것도 안 한다.
 */
export function playSendSound(): void {
  // 설정에서 보낼 때 소리를 껐다 (2026-11-09).
  if (!useAppSoundStore.getState().sendOn) return;
  playSound({
    source: () => appSoundSource(useAppSoundStore.getState().send),
    volume: SEND_SOUND_VOLUME,
  });
}

/**
 * 받을 때 소리 — 앱을 보고 있을 때 새 메시지가 오면 작게 낸다(설정의 '받을 때 소리'). 앱이 뒤에 있으면
 * OS 알림이 알림음을 내므로 부르는 쪽이 앞에 있을 때만 부른다(`chat-notifications.ts`).
 * {@link RECEIVE_SOUND_MIN_INTERVAL_MS} 안에 또 부르면 건너뛴다. 던지지 않는다.
 */
export const playReceiveSound: () => void = createThrottled(RECEIVE_SOUND_MIN_INTERVAL_MS, () =>
  playSound({
    source: () => appSoundSource(useAppSoundStore.getState().receive),
    volume: SEND_SOUND_VOLUME,
  }),
);

/** 설정에서 소리를 고를 때 그 소리를 한 번 들려준다. 던지지 않는다. */
export function playAppSoundPreview(id: AppSoundId): void {
  playSound({ source: () => appSoundSource(id), volume: SOUND_PREVIEW_VOLUME });
}

/** `intervalMs` 안에 다시 부르면 건너뛰는 함수 — 받을 때 소리용. 테스트는 시계를 넘긴다. */
export function createThrottled(
  intervalMs: number,
  fn: () => void,
  now: () => number = () => Date.now(),
): () => void {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    const at = now();
    if (at - last < intervalMs) return;
    last = at;
    fn();
  };
}
