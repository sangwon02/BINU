/**
 * 앱 소리 고르기 (2026-10-30) — `app-sounds.ts` · `app-sound-store.ts`.
 *
 * 지키는 것: 소리는 1번 ~ 6번 · 기본은 알림음 · 보낼 때 · 받을 때 모두 1번 · 세 자리를 따로 바꾼다 ·
 * 저장값은 깨졌거나 모르는 번호면 1번으로 둔다 · 파일 이름은 `binu_sound_<번호>.wav`(서버 ·
 * 안드로이드 채널이 같은 이름을 쓴다).
 */
import { parseStoredAppSounds, useAppSoundStore } from '@/features/notifications/app-sound-store';
import {
  APP_SOUND_IDS,
  appSoundFile,
  appSoundLabel,
  isAppSoundId,
} from '@/features/notifications/app-sounds';

describe('앱 소리 1번 ~ 6번', () => {
  it('여섯 개이고 이름 · 파일이 번호를 따른다', () => {
    expect(APP_SOUND_IDS).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(appSoundLabel('3', (_en, ko) => ko)).toBe('3번');
    expect(appSoundFile('6')).toBe('binu_sound_6.wav');
    expect(isAppSoundId('7')).toBe(false);
    expect(isAppSoundId(1)).toBe(false);
  });

  it('기본은 세 자리 모두 1번이고, 자리마다 따로 바꾼다', () => {
    const state = useAppSoundStore.getState();
    expect([state.notify, state.send, state.receive]).toEqual(['1', '1', '1']);
    state.setSound('send', '4');
    state.setSound('receive', '6');
    const next = useAppSoundStore.getState();
    expect([next.notify, next.send, next.receive]).toEqual(['1', '4', '6']);
  });

  it('저장값 — 아는 자리 · 번호만 꺼낸다', () => {
    expect(parseStoredAppSounds(null)).toEqual({});
    expect(parseStoredAppSounds('not json')).toEqual({});
    expect(parseStoredAppSounds('{"notify":"2","send":"9","receive":3,"x":"1"}')).toEqual({
      notify: '2',
    });
  });

  it('보낼 때 소리 켜기/끄기 (2026-11-09) — 기본 켜짐 · 끄면 번호는 남는다 · 옛 저장본은 켜짐', () => {
    const store = useAppSoundStore.getState();
    expect(store.sendOn).toBe(true);
    store.setSound('send', '3');
    store.setSendOn(false);
    expect(useAppSoundStore.getState().sendOn).toBe(false);
    expect(useAppSoundStore.getState().send).toBe('3');
    store.setSendOn(true);
    expect(parseStoredAppSounds('{"send":"2","sendOn":false}')).toEqual({
      send: '2',
      sendOn: false,
    });
    expect(parseStoredAppSounds('{"send":"2"}')).toEqual({ send: '2' });
    expect(parseStoredAppSounds('{"sendOn":"no"}')).toEqual({});
  });
});

describe('번들 설정 (2026-10-30)', () => {
  it('app.json 의 알림음 목록이 1번 ~ 6번 파일과 같고 파일이 실제로 있다', () => {
    // 알림 소리는 네이티브 번들(아이폰) · res/raw(안드로이드)에 들어가야 울린다 — 목록이 어긋나면
    // prebuild 가 실패하거나(없는 파일) 그 번호의 알림이 기본음으로 떨어진다.
    /* eslint-disable @typescript-eslint/no-require-imports */
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const root = path.resolve(__dirname, '../..');
    const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')) as {
      expo: { plugins: unknown[] };
    };
    const plugin = appJson.expo.plugins.find(
      (p): p is [string, { sounds: string[] }] => Array.isArray(p) && p[0] === 'expo-notifications',
    );
    const sounds = plugin?.[1].sounds ?? [];
    expect(sounds).toEqual(APP_SOUND_IDS.map((id) => `./assets/sounds/${appSoundFile(id)}`));
    for (const file of sounds) expect(fs.existsSync(path.join(root, file))).toBe(true);
  });
});
