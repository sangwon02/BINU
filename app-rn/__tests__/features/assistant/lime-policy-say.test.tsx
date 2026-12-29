/**
 * 보안 말풍선 그리기 — 큰 글씨여도 라임이 줄을 넘지 않게 글씨 배율 상한을 주고, 라임이가 오른쪽으로 걸어간 좁은
 * 자리에서는 앞말 · "외 N개" 를 떼어 꼬리 말을 남긴다. (jest 의 글씨 배율은 2 — 상한까지만 따른다.)
 */
import { render, within } from '@testing-library/react-native';
import React from 'react';

import { HOME_X } from '@/features/assistant/companion/companion-model';
import {
  POLICY_SAY_MAX_SCALE,
  PolicySay,
  type LimeLine,
} from '@/features/assistant/companion/lime-policy-say';
import { policyLimeLine } from '@/features/policy/check/policy-copy';
import type { PolicyHit } from '@/features/policy/types';

const ko = (_en: string, k: string) => k;
const card = (n: number): PolicyHit => ({
  key: `card:my-0${n}`,
  kind: 'card',
  label: n === 1 ? '단속·감사·점검 일정' : `항목 ${n}`,
  origin: 'my',
});

function lineOf(hits: PolicyHit[]): LimeLine {
  const l = policyLimeLine(hits, ko);
  if (l === null) throw new Error('line');
  return l;
}

async function draw(line: LimeLine, limeX: number, stageWidth: number) {
  return render(
    <PolicySay
      line={line}
      label="보안 파일의 「단속·감사·점검 일정」에 해당할 수 있어요."
      limeX={limeX}
      stageWidth={stageWidth}
      folding={false}
      reduced
    />,
  );
}

it('글씨 배율은 줄 높이까지만 — 말풍선의 글 셋 모두', async () => {
  const view = await draw(lineOf([card(1)]), HOME_X, 390);
  try {
    const texts = within(view.getByTestId('companion-policy-say')).getAllByText(/./);
    expect(texts).toHaveLength(3);
    for (const t of texts) expect(t.props.maxFontSizeMultiplier).toBe(POLICY_SAY_MAX_SCALE);
  } finally {
    await view.unmount();
  }
});

it('집 자리에서는 다 쓴다', async () => {
  const view = await draw(lineOf([card(1)]), HOME_X, 390);
  try {
    expect(view.getByTestId('companion-policy-say')).toHaveTextContent(
      '보안 파일의 「단속·감사·점검 일정」에 해당해요',
    );
  } finally {
    await view.unmount();
  }
});

it('오른쪽 끝(x=150) · 360 — 앞말과 "외 N개" 를 떼고 꼬리 말은 남긴다(스크린리더 문장은 그대로)', async () => {
  const view = await draw(lineOf([card(1), card(2), card(3)]), 150, 360);
  try {
    const say = view.getByTestId('companion-policy-say');
    expect(say).toHaveTextContent('「단속·감사·점검 일정」에 해당해요');
    expect(within(say).queryByText(/보안 파일의/)).toBeNull();
    expect(say.props.accessibilityLabel).toBe(
      '보안 파일의 「단속·감사·점검 일정」에 해당할 수 있어요.',
    );
  } finally {
    await view.unmount();
  }
});
