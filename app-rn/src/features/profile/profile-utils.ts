import { serverBaseUrl } from '@/api/client';

/**
 * 서버가 돌려주는 profile_image_url 은 relative path(예: '/static/profiles/x.jpg?v=1').
 * <Image source={{ uri }}> 에 넣으려면 base URL 을 붙여 절대 URL 로 만들어야 한다.
 * 이미 절대 URL(http/https)이면 그대로 반환.
 */
export function resolveProfileImageUri(relOrAbs: string | null | undefined): string | null {
  if (!relOrAbs) return null;
  if (relOrAbs.startsWith('http://') || relOrAbs.startsWith('https://')) return relOrAbs;
  const base = serverBaseUrl.replace(/\/$/, '');
  const path = relOrAbs.startsWith('/') ? relOrAbs : `/${relOrAbs}`;
  return `${base}${path}`;
}

/**
 * 아바타 seed → 파스텔 배경색. 이니셜 아바타의 배경을 결정한다.
 * Kotlin `MyProfileScreen.avatarPalette` 와 동일한 팔레트/알고리즘(문자 code 합 %).
 */
const AVATAR_PALETTE = ['#D7E7FF', '#E3F4FF', '#DFF5EC', '#FFE7D9', '#E8E3FF'];

export function avatarPalette(seed: string): string {
  const safe = seed && seed.length > 0 ? seed : 'BINU';
  let acc = 0;
  for (const ch of safe) acc += ch.charCodeAt(0);
  return AVATAR_PALETTE[acc % AVATAR_PALETTE.length];
}

/** 이니셜 — 첫 2자를 대문자로. 인스타/Kotlin 참조 구현과 동일. */
export function initialsFromName(name: string, fallback = 'ME'): string {
  const clean = (name || '').trim();
  if (!clean) return fallback;
  return clean.slice(0, 2).toUpperCase();
}
