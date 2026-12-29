import { redesignColors, redesignLayout } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * Find(QR 친구 추가) 화면 색 · 치수 — 앱 리디자인 토큰(`@/theme/redesign`)과 같은 값을 쓴다.
 * 같은 친구 추가 흐름의 Add Contact · 확인 모달 · 내 프로필과 라임 색 · 버튼 모양 · 카드 모서리를
 * 맞춘다: 라임은 공용 `redesignColors.lime`, 버튼 · 카드 모서리 4, 하단 CTA 높이 56, 화면 여백 20.
 */
export const FIND_COLORS = {
  background: redesignColors.background,
  lime: redesignColors.lime,
  /** 라임 위 글자 · 아이콘 — 공용 CTA 글자색. */
  onLime: redesignColors.ctaText,
  /** QR 모듈 — 라임 위 글자(#111111)와 달리 인식률 때문에 순흑이다. */
  qrModule: '#000000',
  /** 검정 위 보조 버튼(스캔) — 내 프로필 `Sign Out` 과 같은 면. */
  secondary: redesignColors.surface,
  /** 비활성 CTA 바탕 · 글자 — 공용 CTA(`AuthPrimaryButton`)의 비활성 색. */
  disabled: dsColor.neutral.n400,
  onDisabled: '#000000',
  /** 레이더 링 — 라임 16%. */
  ring: 'rgba(216, 248, 89, 0.16)',
  /** 마스티콘 받침 원 — 라임 마스티콘이 라임 카드 · 라임 링에 묻히지 않게 한 단계 어둡게. */
  disc: redesignColors.surface,
  textPrimary: redesignColors.onDarkPrimary,
  textSecondary: redesignColors.onDarkSecondary,
} as const;

export const FIND_LAYOUT = {
  /** 화면 좌우 여백 — Add Contact 화면의 GUTTER 와 같다. */
  gutter: 20,
  /** 레이더 가운데 마스티콘 받침 원. */
  characterDisc: 128,
  ringRadii: [80, 108, 136, 164] as const,
  /** 하단 CTA 높이 — 공용 CTA. 스캔 버튼은 같은 길이의 정사각형이다. */
  ctaHeight: redesignLayout.ctaHeight,
  /** 버튼 · 카드 모서리 — 이 앱 CTA 의 정본 반경. */
  radius: 4,
} as const;
