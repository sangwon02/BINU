import {
  SECRET_CHAT_CAPTURE_TAG,
  SECURE_MEDIA_CAPTURE_TAG,
  shouldPreventScreenCapture,
} from '@/features/media/screen-capture-guard';

/**
 * 2026-09-04 정책 뒤집기: 화면 캡처는 **기본 허용**이다.
 *
 * 예전엔 기본이 차단이고 `.env`/설정 스위치로 열었는데, `.env` 는 EAS 빌드에 올라가지
 * 않아 설치된 빌드에서 먹지 않았고 설정 스위치는 캡처할 때마다 켰다 꺼야 해서 결국
 * 켜 둔 채 잊혔다. 이제 잠그는 쪽이 opt-in 이다
 * (`EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE=1` 로 빌드).
 */
describe('shouldPreventScreenCapture (기본 허용)', () => {
  it('플래그 없는 기본 빌드에서는 아무것도 막지 않는다', () => {
    expect(shouldPreventScreenCapture()).toBe(false);
    expect(shouldPreventScreenCapture(false)).toBe(false);
    expect(shouldPreventScreenCapture(undefined)).toBe(false);
    expect(shouldPreventScreenCapture(true)).toBe(false);
  });

  it('exposes a stable non-empty tag for prevent/allow pairing', () => {
    expect(typeof SECURE_MEDIA_CAPTURE_TAG).toBe('string');
    expect(SECURE_MEDIA_CAPTURE_TAG.length).toBeGreaterThan(0);
    expect(typeof SECRET_CHAT_CAPTURE_TAG).toBe('string');
    expect(SECRET_CHAT_CAPTURE_TAG.length).toBeGreaterThan(0);
  });

  it('uses distinct tags per screen so nested guards do not clear each other', () => {
    // Opening the media viewer from inside a secret room nests the two guards;
    // a shared tag would let the viewer's blur release the room's capture block.
    expect(SECRET_CHAT_CAPTURE_TAG).not.toBe(SECURE_MEDIA_CAPTURE_TAG);
  });
});

/**
 * 다시 잠그는 경로(`EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE`)가 살아 있는지 — 차단 배선을
 * 지우지 않고 남겨 둔 이유가 이것이다. 플래그 하나로 비밀 스레드·보안 뷰어의
 * FLAG_SECURE 가 전부 되살아나야 한다.
 *
 * 모듈 최상위에서 env 를 한 번만 읽으므로(핫패스에서 매번 읽지 않는다) 값을 바꾼 뒤
 * `jest.resetModules()` + 재-require 로 다시 평가시킨다.
 */
describe('EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE (다시 잠그는 스위치)', () => {
  const original = process.env.EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE;

  afterEach(() => {
    if (original === undefined) delete process.env.EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE;
    else process.env.EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE = original;
    jest.resetModules();
  });

  function loadGuard(value: string | undefined) {
    if (value === undefined) delete process.env.EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE;
    else process.env.EXPO_PUBLIC_BLOCK_SCREEN_CAPTURE = value;
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@/features/media/screen-capture-guard') as {
      shouldPreventScreenCapture: (o?: boolean) => boolean;
    };
  }

  it("'1' 이면 차단이 돌아온다", () => {
    expect(loadGuard('1').shouldPreventScreenCapture()).toBe(true);
    expect(loadGuard('1').shouldPreventScreenCapture(false)).toBe(true);
  });

  it('잠긴 빌드에서도 호출부의 명시적 허용 override 는 통한다 (레거시 데모 경로)', () => {
    expect(loadGuard('1').shouldPreventScreenCapture(true)).toBe(false);
  });

  it("'1' 이 아닌 값('0' · 'true' · 빈 문자열 · 미설정)은 잠그지 않는다", () => {
    expect(loadGuard('0').shouldPreventScreenCapture()).toBe(false);
    expect(loadGuard('true').shouldPreventScreenCapture()).toBe(false);
    expect(loadGuard('').shouldPreventScreenCapture()).toBe(false);
    expect(loadGuard(undefined).shouldPreventScreenCapture()).toBe(false);
  });
});
