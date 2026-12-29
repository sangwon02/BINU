import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 공유 받기 플러그인 검사. **설치된 Expo 템플릿**의 MainActivity 에 실제로 패치를 건다 — Expo 를 올려
 * 템플릿이 바뀌면 여기서 먼저 깨진다.
 */

interface MainActivityMod {
  modResults: { language: string; contents: string };
  modRequest: { platform: string; projectRoot: string };
}

interface PluginConfig {
  name: string;
  slug: string;
  mods?: { android?: { mainActivity?: (config: MainActivityMod) => Promise<MainActivityMod> } };
}

type ConfigPlugin = (config: PluginConfig) => PluginConfig;

interface PatchPlugin extends ConfigPlugin {
  patchMainActivity(src: string): string;
}

/* eslint-disable @typescript-eslint/no-require-imports -- 플러그인은 prebuild 가 그대로 읽는 CommonJS 다 */
const shareIntake = require('../../plugins/withAndroidShareIntake') as PatchPlugin;
const backKeepsTask = require('../../plugins/withAndroidBackKeepsDeepLinkTask') as PatchPlugin;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, '..', '..');
// 패키지 exports 에 없는 파일이라 경로로 읽는다.
const SPLASH_PLUGIN = 'node_modules/expo-splash-screen/plugin/build/withAndroidSplashMainActivity';
const CAPTURE = 'com.binu.shareintake.ShareIntakeCapture.capture(this, intent)';
const STRIP = 'setIntent(Intent(intent).apply { replaceExtras(Bundle()) })';

function readAppJsonPlugins(): unknown[] {
  const json = JSON.parse(readFileSync(join(ROOT, 'app.json'), 'utf8')) as {
    expo: { plugins: unknown[] };
  };
  return json.expo.plugins;
}

/** node_modules/expo/template.tgz 안의 MainActivity.kt. */
function readTemplateMainActivity(): string {
  const tar = gunzipSync(readFileSync(join(ROOT, 'node_modules/expo/template.tgz')));
  const BLOCK = 512;
  for (let offset = 0; offset + BLOCK <= tar.length; ) {
    const name = tar.toString('utf8', offset, offset + 100).replace(/\0.*$/s, '');
    if (name === '') break;
    const size = parseInt(tar.toString('utf8', offset + 124, offset + 136).trim(), 8);
    if (name.endsWith('/MainActivity.kt')) {
      return tar.toString('utf8', offset + BLOCK, offset + BLOCK + size);
    }
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new Error('template.tgz 에서 MainActivity.kt 를 찾지 못했다');
}

function methodBody(src: string, signature: string): string {
  const start = src.indexOf(signature);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end);
}

/** prebuild 와 같은 체인 — 나중에 등록한 플러그인이 먼저 돈다. */
async function runMods(plugins: ConfigPlugin[], contents: string): Promise<string> {
  const config = plugins.reduce<PluginConfig>((next, plugin) => plugin(next), {
    name: 'BINU',
    slug: 'binu',
  });
  const mod = config.mods?.android?.mainActivity;
  if (mod === undefined) throw new Error('mainActivity mod 가 없다');
  const result = await mod({
    ...config,
    modResults: { language: 'kt', contents },
    modRequest: { platform: 'android', projectRoot: ROOT },
  });
  return result.modResults.contents;
}

describe('withAndroidShareIntake', () => {
  const template = readTemplateMainActivity();

  it('captures in onNewIntent before the extras are stripped', () => {
    const patched = shareIntake.patchMainActivity(template);
    const onNewIntent = methodBody(patched, 'override fun onNewIntent(intent: Intent)');
    const capture = onNewIntent.indexOf(CAPTURE);
    const strip = onNewIntent.indexOf(STRIP);
    expect(capture).toBeGreaterThanOrEqual(0);
    expect(strip).toBeGreaterThan(capture);
    expect(onNewIntent.indexOf('super.onNewIntent(intent)')).toBeGreaterThan(strip);
  });

  it('captures in onCreate only on a fresh launch', () => {
    const patched = shareIntake.patchMainActivity(template);
    const onCreate = methodBody(patched, 'override fun onCreate(savedInstanceState: Bundle?)');
    const guard = onCreate.indexOf('savedInstanceState == null &&');
    const history = onCreate.indexOf('Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0');
    const capture = onCreate.indexOf(CAPTURE);
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(history).toBeGreaterThan(guard);
    expect(capture).toBeGreaterThan(history);
    expect(onCreate.indexOf('super.onCreate(null)')).toBeGreaterThan(capture);
  });

  it('keeps everything the back plugin adds', () => {
    const patched = shareIntake.patchMainActivity(template);
    expect(patched).toContain('moveTaskToBack(false)');
    expect(patched).toContain('intent?.removeExtra("google.message_id")');
    expect(patched).toMatch(/^import android\.content\.Intent$/m);
  });

  it('gives the same result whichever patch runs first, and only patches once', () => {
    const shareFirst = backKeepsTask.patchMainActivity(shareIntake.patchMainActivity(template));
    const backFirst = shareIntake.patchMainActivity(backKeepsTask.patchMainActivity(template));
    expect(shareFirst).toBe(backFirst);
    expect(shareIntake.patchMainActivity(backFirst)).toBe(backFirst);
    expect(backFirst.split(CAPTURE)).toHaveLength(3);
    expect(backFirst.match(/override fun onNewIntent\(/g)).toHaveLength(1);
  });

  it('stops loudly when the template no longer has the anchors', () => {
    expect(() => shareIntake.patchMainActivity('class MainActivity')).toThrow(
      /withAndroidBackKeepsDeepLinkTask/,
    );
  });

  it('composes through the real mod chain in the order of app.json', async () => {
    const order = readAppJsonPlugins().filter(
      (entry): entry is string =>
        entry === './plugins/withAndroidBackKeepsDeepLinkTask' ||
        entry === './plugins/withAndroidShareIntake',
    );
    expect(order).toEqual([
      './plugins/withAndroidBackKeepsDeepLinkTask',
      './plugins/withAndroidShareIntake',
    ]);

    // eslint-disable-next-line @typescript-eslint/no-require-imports -- 위 SPLASH_PLUGIN 참고
    const { withAndroidSplashMainActivity } = require(join(ROOT, SPLASH_PLUGIN)) as {
      withAndroidSplashMainActivity: ConfigPlugin;
    };
    // app.json 에서 expo-splash-screen 은 두 플러그인 뒤에 있다.
    const inAppJsonOrder = [backKeepsTask, shareIntake, withAndroidSplashMainActivity];
    const swapped = [shareIntake, backKeepsTask, withAndroidSplashMainActivity];
    const result = await runMods(inAppJsonOrder, template);

    expect(await runMods(swapped, template)).toBe(result);
    const onNewIntent = methodBody(result, 'override fun onNewIntent(intent: Intent)');
    expect(onNewIntent.indexOf(CAPTURE)).toBeLessThan(onNewIntent.indexOf(STRIP));
    const onCreate = methodBody(result, 'override fun onCreate(savedInstanceState: Bundle?)');
    expect(onCreate).toContain('SplashScreenManager.registerOnActivity(this)');
    expect(onCreate.indexOf(CAPTURE)).toBeLessThan(onCreate.indexOf('super.onCreate(null)'));
  });
});

describe('share intake app config', () => {
  it('declares SEND and SEND_MULTIPLE for images', () => {
    const json = JSON.parse(readFileSync(join(ROOT, 'app.json'), 'utf8')) as {
      expo: { android: { intentFilters: unknown[] } };
    };
    expect(json.expo.android.intentFilters).toEqual([
      { action: 'SEND', category: 'DEFAULT', data: { mimeType: 'image/*' } },
      { action: 'SEND_MULTIPLE', category: 'DEFAULT', data: { mimeType: 'image/*' } },
    ]);
  });

  it('configures the iOS share target like the existing targets', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- prebuild 가 읽는 CommonJS 설정
    const target = require('../../targets/share/expo-target.config.js') as (config: {
      name: string;
      ios: { bundleIdentifier: string };
    }) => Record<string, unknown>;
    expect(
      target({ name: 'BINU Dev', ios: { bundleIdentifier: 'com.klstudio.binu.dev' } }),
    ).toEqual(
      expect.objectContaining({
        type: 'share',
        bundleIdentifier: '.share',
        deploymentTarget: '16.4',
        displayName: 'BINU Dev',
        entitlements: {
          'com.apple.security.application-groups': ['group.com.klstudio.binu.dev'],
        },
      }),
    );
  });

  it('limits the iOS share sheet to ten images and never ships TRUEPREDICATE', () => {
    const plist = readFileSync(join(ROOT, 'targets/share/Info.plist'), 'utf8');
    expect(plist).not.toContain('TRUEPREDICATE');
    expect(plist).toMatch(
      /<key>NSExtensionActivationSupportsImageWithMaxCount<\/key>\s*<integer>10<\/integer>/,
    );
    expect(plist).toContain('$(PRODUCT_MODULE_NAME).ShareViewController');
  });
});
