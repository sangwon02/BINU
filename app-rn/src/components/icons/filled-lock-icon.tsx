import Svg, { Path } from 'react-native-svg';

/**
 * 속이 찬 자물쇠 + 동그란 열쇠구멍 — 2026-09-29 채팅 목록 목업의 "비밀번호가 걸린 방"
 * 표식(회색). 모양은 lucide `lock-keyhole` 을 그대로 따르고 몸통만 채웠다(2026-10-15).
 *
 * `UiIcon`(선 아이콘 세트)에 넣지 않은 이유: 그 세트는 전부 stroke 로만 그리는데, 목업의
 * 이 표식은 몸통이 **채워져** 있고 열쇠구멍이 뚫려 있다. `LucideIcon` 에 `fill` 만 주면
 * 안 된다 — lucide 열쇠구멍은 같은 색 stroke 원이라 채운 몸통에 묻혀 사라진다.
 * 선 자물쇠(`lock`)는 이미 비밀방 표식(라임)으로 쓰이고 있어서, 모양까지 같으면 두 표식이 색으로만 갈린다.
 */
export function FilledLockIcon({
  size = 15,
  color,
  testID,
}: {
  size?: number;
  color: string;
  testID?: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" testID={testID}>
      {/* 고리 — lucide `lock-keyhole` 의 path 그대로. */}
      <Path d="M7 10V7a5 5 0 0 1 10 0v3" stroke={color} strokeWidth={2} strokeLinecap="round" />
      {/* 몸통 — lucide 의 rect(3,10,18×12,rx2)를 채우고, 열쇠구멍(cx12 cy16)은 evenodd 로
        뚫는다. lucide 원본은 r1 + stroke2 라 눈에 보이는 지름이 4 — 뚫는 구멍도 r2 로 맞췄다. */}
      <Path
        fillRule="evenodd"
        clipRule="evenodd"
        fill={color}
        d="M5 10h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM12 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"
      />
    </Svg>
  );
}
