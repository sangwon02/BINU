/**
 * 안읽음 배지가 **검정 화면 배경 위에서 보이는가**.
 *
 * 이 파일은 같은 버그를 두 번 잡는다:
 *
 * ⚠️ 회귀 1 (2026-08-17): 색이 `onLimeHeadline`(#111111) 하나로 고정돼 있었다. 그건
 * 배지를 **내 라임 말풍선에만** 그리던 시절의 선택인데, 남의 메시지에도 배지를 켜면서
 * 그 검정이 상대의 어두운 말풍선 위로 올라가 안 보이게 됐다. 그때 `mine` 으로 표면을
 * 갈랐다.
 *
 * ⚠️ 회귀 2 (2026-08-31): 목업 적용으로 시각·상태 열이 말풍선 **바깥**
 * (`BubbleMetaColumn`)으로 나오면서 배지도 같이 나왔다. 바깥은 라임이 아니라 검정
 * 화면 배경이라, `mine` 분기의 잉크색이 **다시** 검정 위 검정이 됐다 — 1:1 에서
 * 상대가 안 읽어도 시간 옆에 아무것도 안 보였다(사용자 제보).
 *
 * 그래서 표면 분기를 아예 지웠다. 호출부 여섯 곳이 전부 바깥 열이라 표면이 하나다.
 * 여기서 못박는 것은 **"어떤 호출 방식으로도 어두운 배경에 묻히는 색이 나오지
 * 않는다"** 이다 — 표면 prop 을 되살리는 편집이 이 테스트를 깨야 한다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { UnreadCountBadge } from '@/features/chats/components/unread-count-badge';
// 2026-11-03: 채팅방 강조색 = 고른 마스티콘 색(기본 라임 #E0EC63, 내 말풍선과 같은 색).
import { MASTICON_COLOR } from '@/features/chats/veil-masticon';
import { redesignColors } from '@/theme/redesign';

/**
 * RN 스타일은 배열로 합쳐지므로 평탄화해서 color 를 읽는다.
 * 뒤에 오는 스타일이 이기므로 **뒤에서부터** 찾는다.
 */
function colorOf(node: { props: Record<string, unknown> }): string | undefined {
  const flat = ([] as unknown[]).concat((node.props.style ?? []) as unknown[]);
  for (let i = flat.length - 1; i >= 0; i--) {
    const s = flat[i] as { color?: string } | null | undefined;
    if (s && typeof s.color === 'string') return s.color;
  }
  return undefined;
}

describe('UnreadCountBadge · 검정 배경 위 가시성', () => {
  it('라임 액센트로 그린다 — 접속 배지와 같은 "주목" 색', async () => {
    const view = await render(<UnreadCountBadge count={1} />);

    expect(colorOf(view.getByTestId('unread-count-1'))).toBe(MASTICON_COLOR.lime);

    await view.unmount();
  });

  it('어두운 배경에 묻히는 색을 쓰지 않는다 (회귀 지점 둘)', async () => {
    const view = await render(<UnreadCountBadge count={2} />);
    const color = colorOf(view.getByTestId('unread-count-2'));

    // 회귀 1·2 의 색 — 검정 화면/어두운 말풍선 위에서 안 보인다.
    expect(color).not.toBe(redesignColors.onLimeHeadline);
    // 같은 열의 시각(onDarkSecondary)과도 갈려야 묻히지 않는다.
    expect(color).not.toBe(redesignColors.onDarkSecondary);

    await view.unmount();
  });

  it('1:1 에서 상대가 안 읽었으면 숫자 1 이 뜬다', async () => {
    const view = await render(<UnreadCountBadge count={1} />);

    expect(view.getByText('1')).toBeTruthy();
    // 스크린리더에도 숫자만 읽히지 않게 뜻을 붙인다.
    expect(view.getByTestId('unread-count-1').props.accessibilityLabel).toBe('1 unread');

    await view.unmount();
  });

  it('0 이면 아무것도 그리지 않는다 — 다 읽으면 사라진다', async () => {
    const view = await render(<UnreadCountBadge count={0} />);

    expect(view.queryByTestId('unread-count-0')).toBeNull();

    await view.unmount();
  });
});
