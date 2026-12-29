/**
 * `/me` 쿼리 키. useProfile.ts 가 다시 내보낸다. auth 스토어를 import 하는 useProfile.ts 와
 * 떼어 두어, 키만 쓰는 곳이 auth 스토어까지 끌어오지 않게 한다.
 */
export const profileKeys = {
  me: () => ['profile', 'me'] as const,
};
