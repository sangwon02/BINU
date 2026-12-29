import {
  SEND_SOUND_AUDIO_MODE,
  type SendSoundAudio,
  type SendSoundPlayer,
} from '@/features/chats/send-sound';

/**
 * 채팅 게임 효과음 — 아케이드 느낌의 8비트 '뿅 · 퍽'. 소리는 직접 합성했다
 * (`tools/chat_game_sounds_wav.py` → `assets/sounds/game_*.wav`).
 *
 * ## 게임은 플레이어를 미리 만들어 두고 다시 쓴다 (2026-11-03)
 *
 * 처음엔 보내기 소리 재생기(`createSendSound`)를 그대로 썼다 — 안드로이드는 소리마다 플레이어를 새로
 * 만들고, iOS 는 소리마다 오디오 세션을 다시 맞춘다. 보내기처럼 가끔 나는 소리엔 맞지만 게임은 Bug 총알만
 * 0.28초마다 난다 — 그때마다 네이티브 일이 끼어 화면이 멈칫했다(아이폰 실기기 렉).
 *
 * 그래서 게임 화면이 열릴 때({@link openGameSounds}) 세션을 **한 번** 맞추고 소리마다 플레이어를 하나씩
 * 만들어 두고, 낼 때는 처음으로 되감아 다시 낸다. 닫을 때({@link closeGameSounds}) 전부 놓아 준다 —
 * 안드로이드 플레이어는 MediaSession 을 잡아 이어폰 버튼을 가로채므로(`send-sound.ts` 머리말) 게임
 * 화면 밖으로 들고 나가지 않는다. 무음 모드면 울리지 않고 듣던 음악은 끊지 않는다(같은 세션 설정).
 */
export const GAME_SOUND = {
  start: 'start',
  jump: 'jump',
  shot: 'shot',
  flap: 'flap',
  pop: 'pop',
  star: 'star',
  hurt: 'hurt',
  clear: 'clear',
  over: 'over',
  win: 'win',
  lose: 'lose',
} as const;
export type GameSoundId = (typeof GAME_SOUND)[keyof typeof GAME_SOUND];

const GAME_SOUND_IDS = Object.values(GAME_SOUND);

/** 게임 소리 크기 — 보내기 소리(0.25)보다 조금 크게. 게임은 소리를 기대하고 하는 화면이다. */
export const GAME_SOUND_VOLUME = 0.4;
/** 총알은 계속 나간다 — 묻히지 않을 만큼만 작게. */
const SHOT_VOLUME = 0.22;

/** `require` 는 문자열을 조립할 수 없다(번들러가 정적으로 찾는다) — 소리마다 적는다. */
function gameSoundSource(id: GameSoundId): number {
  switch (id) {
    case 'start':
      return require('../../../assets/sounds/game_start.wav') as number;
    case 'shot':
      return require('../../../assets/sounds/game_shot.wav') as number;
    case 'jump':
      return require('../../../assets/sounds/game_jump.wav') as number;
    case 'flap':
      return require('../../../assets/sounds/game_flap.wav') as number;
    case 'pop':
      return require('../../../assets/sounds/game_pop.wav') as number;
    case 'star':
      return require('../../../assets/sounds/game_star.wav') as number;
    case 'hurt':
      return require('../../../assets/sounds/game_hurt.wav') as number;
    case 'clear':
      return require('../../../assets/sounds/game_clear.wav') as number;
    case 'over':
      return require('../../../assets/sounds/game_over.wav') as number;
    case 'win':
      return require('../../../assets/sounds/game_win.wav') as number;
    default:
      return require('../../../assets/sounds/game_lose.wav') as number;
  }
}

export interface GameSoundDeps {
  /** 오디오 모듈. 없으면 null(또는 던짐) — 소리 없이 지나간다. */
  loadAudio: () => SendSoundAudio | null;
  source: (id: GameSoundId) => number;
}

/** 열고 · 내고 · 닫는 한 벌. 앱은 아래 함수들만 쓰고, 테스트는 가짜 오디오로 이걸 검증한다. */
export function createGameSounds(deps: GameSoundDeps) {
  let players: Map<GameSoundId, SendSoundPlayer> | null = null;
  const played = new Set<GameSoundId>();

  const close = () => {
    const open = players;
    players = null;
    played.clear();
    if (!open) return;
    for (const p of open.values()) {
      // 하나가 던져도 나머지는 푼다.
      try {
        p.remove();
      } catch {
        // 이미 빠진 플레이어.
      }
      try {
        p.release();
      } catch {
        // 이미 푼 플레이어.
      }
    }
  };

  const open = () => {
    if (players) return;
    let audio: SendSoundAudio | null = null;
    try {
      audio = deps.loadAudio();
    } catch {
      audio = null;
    }
    if (!audio) return;
    const made = new Map<GameSoundId, SendSoundPlayer>();
    players = made;
    // 세션은 한 번만 — 실패하면 소리 없이 지나간다(그대로 울리면 안드로이드가 음악을 멈춘다).
    audio.setAudioModeAsync(SEND_SOUND_AUDIO_MODE).catch(() => {
      if (players === made) close();
    });
    for (const id of GAME_SOUND_IDS) {
      try {
        // `keepAudioSessionActive` — 없으면 iOS 가 소리가 끝날 때마다 세션을 끄고 다음 소리에 다시 켠다
        // (총알마다 메인 · JS 스레드가 멈칫, 2026-11-13). 세션은 mixWithOthers 라 켜 둬도 다른 소리를 안 막는다.
        const p = audio.createAudioPlayer(deps.source(id), {
          updateInterval: 1000,
          keepAudioSessionActive: true,
        });
        p.volume = id === 'shot' ? SHOT_VOLUME : GAME_SOUND_VOLUME;
        made.set(id, p);
      } catch {
        // 그 소리만 빠진다.
      }
    }
  };

  const play = (id: GameSoundId) => {
    const p = players?.get(id);
    if (!p) return;
    try {
      // 되감기는 울린 적 있고 준비된 뒤에만 — 준비 전 되감기는 옛 iOS 에서 앱이 죽는다(`send-sound.ts`
      // 의 같은 자리). `currentTime` 은 읽지 않는다 — 네이티브까지 다녀오는 값이라 총알마다 읽으면 멈칫한다.
      if (played.has(id) && p.isLoaded) void p.seekTo(0, 0, 0).catch(() => undefined);
      played.add(id);
      p.play();
    } catch {
      // 소리는 곁들이는 것 — 조용히 넘어간다.
    }
  };

  return { open, play, close };
}

function loadExpoAudio(): SendSoundAudio | null {
  // 정적 import 를 피한다 — `send-sound.ts` 의 같은 자리 주석(네이티브 모듈이 없는 빌드에서 죽지 않게).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-audio') as typeof import('expo-audio');
}

const isJest = typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;

const sounds = isJest
  ? { open: () => undefined, play: () => undefined, close: () => undefined }
  : createGameSounds({ loadAudio: loadExpoAudio, source: gameSoundSource });

/** 게임 화면이 열릴 때 — 플레이어를 미리 만든다. 던지지 않는다. */
export const openGameSounds: () => void = sounds.open;
/** 게임 화면이 닫힐 때 — 전부 놓아 준다. 던지지 않는다. */
export const closeGameSounds: () => void = sounds.close;
/** 게임 소리를 낸다. 열려 있지 않으면 아무것도 안 한다. 던지지 않는다. */
export const playGameSound: (id: GameSoundId) => void = sounds.play;
