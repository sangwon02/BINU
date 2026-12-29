import { darkColors, lightColors, palette } from '@/theme/colors';
import { dsColor } from '@/theme/design-system';

/**
 * Visual-parity guard: these values are copied 1:1 from the legacy Android theme
 * (Color.kt / Theme.kt). If a refactor changes them, the RN app drifts from the
 * Android app — which the migration forbids. This test fails on any drift.
 *
 * 2026-11-02: 브랜드 라임 · 에러 빨강 · 다크 배경/서피스/글자는 디자인 시스템 값으로 옮겼다
 * (앱이 다크만 개발 중). 그 자리는 이제 "디자인 시스템 값을 가리키는지" 를 고정한다.
 */
describe('theme color tokens (legacy parity)', () => {
  it('brand primary is BinuLime in both schemes', () => {
    expect(palette.binuLime).toBe(dsColor.primary.p300);
    expect(lightColors.primary).toBe(dsColor.primary.p300);
    expect(darkColors.primary).toBe(dsColor.primary.p300);
    expect(lightColors.onPrimary).toBe('#111111');
    expect(darkColors.onPrimary).toBe('#111111');
  });

  it('light backgrounds/surfaces match Theme.kt LightColorScheme', () => {
    expect(lightColors.background).toBe('#F4F5F7');
    expect(lightColors.surface).toBe('#FFFFFF');
    expect(lightColors.onBackground).toBe('#111111');
    expect(lightColors.surfaceContainerLow).toBe('#F7F8FA');
    expect(lightColors.outline).toBe('#D9DCE3');
    expect(lightColors.error).toBe(dsColor.accent.red.a500);
  });

  it('dark backgrounds/surfaces follow the design system neutrals', () => {
    expect(darkColors.background).toBe(dsColor.neutral.n800);
    expect(darkColors.surface).toBe(dsColor.neutral.n700);
    expect(darkColors.onBackground).toBe(dsColor.neutral.n0);
    expect(darkColors.primaryContainer).toBe('#1C438E');
    expect(darkColors.outline).toBe(dsColor.neutral.n500);
  });

  it('dark error tokens follow legacy M3 dark (errorContainer not the light value)', () => {
    // Theme.kt DarkColorScheme overrides only `error`; the rest inherit M3 dark.
    expect(darkColors.error).toBe(dsColor.accent.red.a500); // BinuDanger override
    expect(darkColors.onError).toBe('#690005');
    expect(darkColors.errorContainer).toBe('#93000A');
    expect(darkColors.onErrorContainer).toBe('#FFDAD6');
    // ...and must NOT reuse the light errorContainer.
    expect(darkColors.errorContainer).not.toBe(lightColors.errorContainer);
  });

  it('exposes the Figma chat-list (다캡디) tokens used by ChatsHomeScreen', () => {
    expect(palette.binuChatDarkBg).toBe(dsColor.neutral.n800);
    expect(palette.binuChatStatusOnline).toBe(dsColor.primary.p300);
    expect(palette.binuChatDarkOutline).toBe(dsColor.neutral.n500);
  });

  it('ports the remaining Color.kt aliases 1:1 (no missing legacy tokens)', () => {
    expect(palette.lowYellow).toBe('#F2F7FF');
    expect(palette.lightGreen).toBe('#E8F8EC');
    expect(palette.pink80).toBe('#D7E7FF');
    expect(palette.pink40).toBe('#9FC3FF');
  });
});
