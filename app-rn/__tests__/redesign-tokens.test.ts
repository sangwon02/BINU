import { onboardingTokens } from '@/features/onboarding/onboarding-tokens';
import { palette } from '@/theme/colors';
import { redesignColors, redesignLayout, redesignRadius, redesignType } from '@/theme/redesign';
import { fontFamily } from '@/theme/typography';

/**
 * `@/theme/redesign` 은 팀원이 넣은 리디자인 정본(onboarding-tokens.ts,
 * welcome-view.tsx)의 값을 **복사**해 둔 공용 모듈이다. 정본을 안 건드리려고 일부러
 * 복사한 것이라 두 벌이 몰래 갈라질 수 있는데, 그러면 화면마다 라임이 미묘하게
 * 다른 최악의 상태가 된다. 여기서 두 벌을 맞대어 고정한다.
 *
 * 특히 라임이 두 개(리디자인 #D8F859 / 레거시 palette.binuLime #D6FE51)라 섞이기
 * 쉬운데, 섞이면 눈으로는 잘 안 보이고 스크린샷 대조에서야 드러난다.
 */
describe('redesign tokens', () => {
  // 2026-11-02 디자인 시스템 적용으로 라임이 하나(Primary 300)로 합쳐졌다.
  it('리디자인 라임과 레거시 palette.binuLime 이 같은 Primary 300 이다', () => {
    expect(redesignColors.lime).toBe('#D8F859');
    expect(palette.binuLime).toBe(redesignColors.lime);
    expect(redesignColors.ctaBackground).toBe(redesignColors.lime);
  });

  it('온보딩 정본 토큰과 값이 어긋나지 않는다', () => {
    expect(redesignColors.background).toBe(onboardingTokens.heroBackground);
    expect(redesignColors.lime).toBe(onboardingTokens.lime);
    expect(redesignColors.onDarkAccent).toBe(onboardingTokens.heroText);
    expect(redesignColors.onLimeHeadline).toBe(onboardingTokens.cardHeadline);
    expect(redesignColors.onLimeBody).toBe(onboardingTokens.cardBody);
    expect(redesignColors.ctaText).toBe(onboardingTokens.ctaText);
    expect(redesignColors.surface).toBe(onboardingTokens.markFill);
  });

  it('히어로/타이틀은 Michroma(display), 본문은 Pretendard 다', () => {
    expect(redesignType.displayHero.fontFamily).toBe(fontFamily.display);
    expect(redesignType.displayTitle.fontFamily).toBe(fontFamily.display);
    expect(redesignType.displayHero).toMatchObject({ fontSize: 40, lineHeight: 60 });
    expect(redesignType.displayTitle).toMatchObject({ fontSize: 56, lineHeight: 80 });
    expect(redesignType.headline).toMatchObject({ fontFamily: fontFamily.bold, fontSize: 26 });
    expect(redesignType.body).toMatchObject({ fontFamily: fontFamily.medium, fontSize: 20 });
  });

  it('반경/레이아웃은 디자인 시스템 값이다(2026-11-02)', () => {
    expect(redesignRadius.sm).toBe(8);
    expect(redesignRadius.cta).toBe(16);
    expect(redesignLayout.screenPaddingX).toBe(24);
    expect(redesignLayout.ctaHeight).toBe(54);
  });
});
