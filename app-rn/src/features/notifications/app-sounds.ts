import { translate, type Translate } from '@/features/i18n/language-store';

/**
 * 앱 소리 1번 ~ 6번 (2026-10-30) — 네이티브 모듈을 끌지 않는 순수 정의. 고른 값은
 * `app-sound-store.ts` 가 기기에 저장한다.
 *
 * 설정의 '알림' 에서 **알림음 · 보낼 때 소리 · 받을 때 소리**를 각각 이 여섯 중에서 고른다(기본은 모두
 * 1번). 고전 아케이드 세 갈래(인베이더 · 갤러그 · 너구리)의 긴 소리(1~3번)와 짧은 소리(4~6번)다 — 느낌만
 * 살린 새 8비트 효과음이다(게임 음원이 아니다 · `tools/game_sounds_wav.py`).
 *
 * 이 id 는 서버(`PUSH_NOTIFY_SOUNDS` — 원격 알림 소리 · 안드로이드 채널을 고른다) · 소리 파일 이름 ·
 * 안드로이드 채널 id 에 그대로 쓰인다. 바꾸거나 지우면 양쪽을 같이 바꾼다.
 */
export const APP_SOUND_IDS = ['1', '2', '3', '4', '5', '6'] as const;
export type AppSoundId = (typeof APP_SOUND_IDS)[number];

export const DEFAULT_APP_SOUND: AppSoundId = '1';

/** 소리를 고르는 자리 세 곳. */
export type AppSoundSlot = 'notify' | 'send' | 'receive';

/** 소리 이름 — "1번" · "Sound 1". */
export function appSoundLabel(id: AppSoundId, t: Translate = translate): string {
  return t(`Sound ${id}`, `${id}번`);
}

/**
 * 소리 한 줄 설명 — 고르기 전에 어떤 소리인지 글로 먼저 알려 준다(누르면 바로 들려준다). 알림음 · 보낼 때 ·
 * 받을 때 세 창이 같이 쓴다. 게임 이름(인베이더풍 등)은 넣지 않고 소리 느낌만 적는다 (2026-10-31 · 사용자 요청).
 */
export function appSoundDescription(id: AppSoundId, t: Translate = translate): string {
  switch (id) {
    case '2':
      return t('Rising chirp + flying warble', '띠리링 + 비행음');
    case '3':
      return t('Bouncy boing-boing', '통통 점프음');
    case '4':
      return t('Short zap', '짧은 퓽');
    case '5':
      return t('Short pip-pip', '짧은 삑삑');
    case '6':
      return t('Short boing', '짧은 뾰잉');
    default:
      return t('Low march + laser', '둥둥 + 레이저');
  }
}

export function isAppSoundId(value: unknown): value is AppSoundId {
  return typeof value === 'string' && (APP_SOUND_IDS as readonly string[]).includes(value);
}

/** 소리 파일 이름 — 아이폰 번들 · 안드로이드 res/raw(확장자 뺀 이름)에 이 이름으로 들어간다. */
export function appSoundFile(id: AppSoundId): string {
  return `binu_sound_${id}.wav`;
}
