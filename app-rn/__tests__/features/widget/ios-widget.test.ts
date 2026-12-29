import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  LIVE_ACTIVITY_LEAD_MS,
  LIVE_ACTIVITY_TAIL_MS,
  liveActivityEvent,
  type HomeWidgetEvent,
} from '@/features/widget/home-widget';
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';

/**
 * iOS 위젯(`targets/widget`)과 앱 모듈(`modules/binu-widget/ios`) 검사.
 *
 * Swift 는 여기서 돌릴 수 없다. 대신 **두 곳에 복사해 둔 파일이 같은지**를 본다 — 한쪽만 고치면
 * 위젯이 다른 대사를 하거나(대사 은행 · 글꼴), Live Activity 가 아예 뜨지 않는다(ActivityKit 은
 * 앱과 위젯의 attributes 타입을 이름 · 모양으로 맞춘다).
 */

const ROOT = join(__dirname, '..', '..', '..');

function read(path: string): Buffer {
  return readFileSync(join(ROOT, path));
}

describe('iOS widget copies stay identical', () => {
  it('Live Activity attributes are the same in the app module and the widget extension', () => {
    expect(read('modules/binu-widget/ios/BinuActivityAttributes.swift').toString('utf8')).toBe(
      read('targets/widget/_shared/BinuActivityAttributes.swift').toString('utf8'),
    );
  });

  it('the app module and the widget extension count letter Live Activities with the same rules', () => {
    expect(read('modules/binu-widget/ios/LetterActivityLetters.swift').toString('utf8')).toBe(
      read('targets/widget/LetterActivityLetters.swift').toString('utf8'),
    );
  });

  it('the widget bundles the shared line bank unchanged', () => {
    expect(read('targets/widget/Resources/masticon_lines.json').toString('utf8')).toBe(
      read('modules/binu-widget/shared/res/raw/masticon_lines.json').toString('utf8'),
    );
  });

  it.each([
    ['Galmuri11.ttf', 'widget_galmuri11_regular.ttf'],
    ['Galmuri11-Bold.ttf', 'widget_galmuri11_bold.ttf'],
  ])('font %s is the Android widget font', (ios, android) => {
    expect(
      read(`targets/widget/Resources/${ios}`).equals(
        read(`modules/binu-widget/android/src/main/res/font/${android}`),
      ),
    ).toBe(true);
  });

  it('every MasticonFrame the generator writes comes from an Android drawable', () => {
    const swift = read('targets/widget/MasticonFrames.swift').toString('utf8');
    expect(swift).toContain('gen_ios_masticon_frames.py');
    for (const frame of ['idleRight', 'idleLeft', 'sleep', 'sleepZ', 'alert', 'awake']) {
      expect(swift).toContain(`case .${frame}: return [CGRect(`);
    }
  });
});

describe('iOS widget mini-game', () => {
  // 규칙 자체는 맥에서 `tools/check_ios_invader_vectors.swift` 로 골든 벡터를 돌려 본다(README 계약 5).
  // 여기서는 Swift 를 돌릴 수 없으니 판 크기 · 저장 키처럼 어긋나면 조용히 깨지는 것만 본다.
  const game = read('targets/widget/InvaderGame.swift').toString('utf8');
  const store = read('targets/widget/GameStore.swift').toString('utf8');
  const module = read('modules/binu-widget/ios/BinuWidgetModule.swift').toString('utf8');
  const vectors = JSON.parse(
    read('modules/binu-widget/shared/game/invader_vectors.json').toString('utf8'),
  ) as { cols: number; rows: number; stepsPerRow: number };

  it('uses the same board size as the golden vectors', () => {
    expect(game).toContain(`static let cols = ${vectors.cols}`);
    expect(game).toContain(`static let rows = ${vectors.rows}`);
    expect(game).toContain(`static let stepsPerRow = ${vectors.stepsPerRow}`);
  });

  it('stores the board under the keys the app module wipes on sign-out', () => {
    const keys = ['game', 'gameActive', 'gameLastAt', 'gameHitRow', 'gameMenuAt'];
    for (const key of keys) expect(store).toContain(`= "${key}"`);
    expect(module).toContain(`static let gameKeys = [${keys.map((k) => `"${k}"`).join(', ')}]`);
  });

  it('draws every masticon character the app settings offer, in the app colour', () => {
    const swift = read('targets/widget/MasticonCharacters.swift').toString('utf8');
    expect(swift).toContain('gen_ios_masticon_characters.py');
    for (const [id, hex] of Object.entries(MASTICON_COLOR)) {
      expect(swift).toContain(`case .${id}: return [CGRect(`);
      expect(swift).toContain(`case .${id}: return 0x${hex.slice(1).toUpperCase()}`);
    }
  });

  it('draws every game sprite from an Android drawable', () => {
    const swift = read('targets/widget/GameSprites.swift').toString('utf8');
    expect(swift).toContain('gen_ios_masticon_frames.py');
    for (const sprite of ['bug', 'boom', 'shot', 'arrowLeft', 'arrowRight']) {
      expect(swift).toContain(`case .${sprite}: return [CGRect(`);
    }
  });
});

describe('iOS notification service extension (widget letters while the app is killed)', () => {
  // `@bacons/apple-targets` 가 prebuild 때 읽는 타깃 설정 — 앱 config 를 받아 객체를 돌려준다.
  interface TargetConfig {
    type: string;
    name: string;
    bundleIdentifier: string;
    deploymentTarget: string;
    frameworks: string[];
    entitlements: Record<string, string[]>;
  }
  const targetFor = (dir: string, bundleIdentifier: string): TargetConfig => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const make = require(join(ROOT, `targets/${dir}/expo-target.config.js`)) as (config: {
      ios: { bundleIdentifier: string };
    }) => TargetConfig;
    return make({ ios: { bundleIdentifier } });
  };
  const GROUPS = 'com.apple.security.application-groups';
  const nse = read('targets/notification-service/NotificationService.swift').toString('utf8');
  const letterPush = read('targets/notification-service/LetterPush.swift').toString('utf8');
  const plist = read('targets/notification-service/Info.plist').toString('utf8');

  it.each(['com.klstudio.binu', 'com.klstudio.binu.dev'])(
    'is a notification-service target in the same App Group as the widget (%s)',
    (bundleId) => {
      const target = targetFor('notification-service', bundleId);
      const widget = targetFor('widget', bundleId);
      expect(target.type).toBe('notification-service');
      expect(target.entitlements[GROUPS]).toEqual([`group.${bundleId}`]);
      expect(target.entitlements[GROUPS]).toEqual(widget.entitlements[GROUPS]);
      expect(target.frameworks).toEqual(expect.arrayContaining(['UserNotifications', 'WidgetKit']));
      // apple-targets 기본값은 18.0 — 앱(16.4)보다 높으면 그 아래 기기에서 extension 이 돌지 않는다.
      expect(target.deploymentTarget).toBe('16.4');
      expect(target.name).not.toBe(widget.name);
    },
  );

  it('finds the App Group from its own bundle suffix', () => {
    const { bundleIdentifier } = targetFor('notification-service', 'com.klstudio.binu');
    expect(bundleIdentifier).toBe('.notification-service');
    expect(letterPush).toContain(`static let bundleSuffix = "${bundleIdentifier}"`);
  });

  it('is the principal class the Info.plist names', () => {
    expect(plist).toContain('<string>com.apple.usernotifications.service</string>');
    expect(plist).toContain('<string>$(PRODUCT_MODULE_NAME).NotificationService</string>');
    expect(nse).toContain('final class NotificationService: UNNotificationServiceExtension');
    expect(nse).toContain('override func serviceExtensionTimeWillExpire()');
  });

  it('writes the snapshot and game keys the app module and the widget read', () => {
    const module = read('modules/binu-widget/ios/BinuWidgetModule.swift').toString('utf8');
    const widgetStore = read('targets/widget/WidgetStore.swift').toString('utf8');
    const gameStore = read('targets/widget/GameStore.swift').toString('utf8');
    expect(letterPush).toContain('static let keySnapshot = "snapshot"');
    expect(module).toContain('static let keySnapshot = "snapshot"');
    expect(widgetStore).toContain('static let keySnapshot = "snapshot"');
    expect(letterPush).toContain('static let keyGameActive = "gameActive"');
    expect(gameStore).toContain('static let keyActive = "gameActive"');
    expect(module).toContain('defaults?.set(false, forKey: "gameActive")');
  });

  it('never touches secret rooms and never rewrites the notification', () => {
    expect(letterPush).toContain('id.hasPrefix("sd_") || id.hasPrefix("sg_")');
    // 알림 내용은 받은 그대로 돌려준다 — 제목 · 본문 · 숫자 · 소리를 고치지 않는다.
    expect(nse).not.toMatch(/mutableCopy|\.(title|subtitle|body|badge|sound|userInfo)\s*=[^=]/);
    expect(nse).toContain('deliver(request.content)');
  });
});

describe('iOS letter Live Activity → widget letters (iOS 17.2+, app killed)', () => {
  // push-to-start 토큰이 있으면 서버는 편지를 alert 대신 Live Activity 로 알린다 — 알림 서비스 extension 이 돌지 않는다.
  // 그래서 위젯 extension 이 Live Activity 를 그릴 때 · 앱이 볼 때 같은 규칙(`LetterActivityLetters`)으로 센다.
  // 규칙 자체는 맥 검사(`tools/check_ios_letter_push.swift`)가 돌려 본다.
  const rules = read('targets/widget/LetterActivityLetters.swift').toString('utf8');
  const liveActivity = read('targets/widget/BinuLiveActivity.swift').toString('utf8');
  const module = read('modules/binu-widget/ios/BinuWidgetModule.swift').toString('utf8');
  const widgetStore = read('targets/widget/WidgetStore.swift').toString('utf8');

  it('writes the same snapshot and game keys the widget reads', () => {
    expect(rules).toContain('static let keySnapshot = "snapshot"');
    expect(widgetStore).toContain('static let keySnapshot = "snapshot"');
    expect(rules).toContain('static let keyGameActive = "gameActive"');
    expect(read('targets/widget/GameStore.swift').toString('utf8')).toContain(
      'static let keyActive = "gameActive"',
    );
  });

  it('is counted from both the lock-screen view and the Dynamic Island of the widget extension', () => {
    const calls = liveActivity.match(/LetterActivityWidgetNote\.note\(context\)/g) ?? [];
    expect(calls).toHaveLength(2);
    expect(liveActivity).toContain('activityId: context.activityID');
    expect(liveActivity).toContain('defaults: BinuAppGroup.defaults');
  });

  it('is counted by the app when the system wakes it for a new letter Live Activity', () => {
    expect(module).toContain(
      'Self.noteWidget(activity.id, roomKey: activityId, state: activity.content.state)',
    );
    expect(module).toContain('for await content in activity.contentUpdates');
    expect(module).toContain('defaults: SharedWidgetStore.defaults');
  });

  it('never touches secret rooms and only counts letters once per Live Activity', () => {
    expect(rules).toContain('roomKey.hasPrefix("sd_") || roomKey.hasPrefix("sg_")');
    expect(rules).toContain('guard kind == "letter"');
    expect(rules).toContain('guard count > counted else { return false }');
  });

  it('keeps the counted record when the widget rewrites the snapshot ("나중에")', () => {
    expect(rules).toContain('static let keySeen = "letterActivities"');
    expect(widgetStore).toContain('for (key, value) in old where !knownKeys.contains(key)');
    expect(widgetStore).not.toMatch(/knownKeys: Set<String> = \[[^\]]*letterActivities/);
  });
});

describe('liveActivityEvent', () => {
  const now = Date.UTC(2026, 9, 23, 5, 0, 0);
  const event = (id: string, startInMin: number): HomeWidgetEvent => ({
    id,
    title: id,
    startAt: now + startInMin * 60_000,
    endAt: now + (startInMin + 60) * 60_000,
  });

  it('is null when nothing starts within the hour', () => {
    expect(liveActivityEvent([event('later', 61)], now)).toBeNull();
  });

  it('picks an event exactly one hour out', () => {
    expect(liveActivityEvent([event('meeting', LIVE_ACTIVITY_LEAD_MS / 60_000)], now)?.id).toBe(
      'meeting',
    );
  });

  it('keeps an event that started less than 30 minutes ago, then drops it', () => {
    expect(liveActivityEvent([event('now', -29)], now)?.id).toBe('now');
    expect(liveActivityEvent([event('gone', -(LIVE_ACTIVITY_TAIL_MS / 60_000))], now)).toBeNull();
  });

  it('chooses the earliest event in the window', () => {
    const picked = liveActivityEvent([event('b', 40), event('a', 10), event('c', 90)], now);
    expect(picked?.id).toBe('a');
  });
});
