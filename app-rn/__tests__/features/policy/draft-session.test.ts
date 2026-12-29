/**
 * 초안 하나 동안의 알림 규칙 — 진동은 초안당 한 번, 같은 방의 같은 것은 안내만, 같은 글 다시 SEND 는 보낸다.
 */
import {
  feedbackOnCleared,
  feedbackOnHits,
  feedbackOnSend,
  initialDraftFeedback,
} from '@/features/policy/check/draft-session';
import type { PolicyHit } from '@/features/policy/types';

const rrn: PolicyHit = {
  key: 'format:rrn',
  kind: 'format',
  label: '주민등록번호',
  origin: 'builtin',
};
const card: PolicyHit = { key: 'card:my-01', kind: 'card', label: '시험 카드', origin: 'my' };
const NONE: ReadonlySet<string> = new Set();

describe('입력 중', () => {
  it('처음 걸리면 진동 한 번, 다음 결과에는 없다(초안당 한 번)', () => {
    const first = feedbackOnHits(initialDraftFeedback(), [rrn], NONE);
    expect(first.haptic).toBe(true);
    expect(first.newlySeen).toEqual(['format:rrn']);
    const second = feedbackOnHits(first.next, [rrn, card], new Set(['format:rrn']));
    expect(second.haptic).toBe(false);
    expect(second.newlySeen).toEqual(['card:my-01']);
  });

  it('이 방에서 이미 알린 것이면 안내만(진동 없음)', () => {
    const r = feedbackOnHits(initialDraftFeedback(), [rrn], new Set(['format:rrn']));
    expect(r.haptic).toBe(false);
    expect(r.newlySeen).toEqual([]);
    expect(r.next.hapticGiven).toBe(false);
  });

  it('걸린 게 없으면 아무 일도 없다', () => {
    const s = initialDraftFeedback();
    expect(feedbackOnHits(s, [], NONE)).toEqual({ haptic: false, newlySeen: [], next: s });
  });
});

describe('SEND', () => {
  it('걸린 게 없으면 보낸다', () => {
    expect(feedbackOnSend(initialDraftFeedback(), '안녕', [], NONE)).toEqual({ action: 'send' });
  });

  it('입력 중 진동을 줬으면 카드는 진동 없이', () => {
    const typed = feedbackOnHits(initialDraftFeedback(), [rrn], NONE);
    const r = feedbackOnSend(typed.next, '번호 900101-1234567', [rrn], new Set(['format:rrn']));
    expect(r).toMatchObject({ action: 'card', haptic: false });
  });

  it('입력 중 진동이 없었고 처음 걸린 것이면 카드 + 진동', () => {
    const r = feedbackOnSend(initialDraftFeedback(), 'x', [rrn], NONE);
    expect(r).toMatchObject({ action: 'card', haptic: true, newlySeen: ['format:rrn'] });
  });

  it('같은 방에서 이미 알린 것이면 카드는 띄우되 진동은 없다', () => {
    const r = feedbackOnSend(initialDraftFeedback(), 'x', [rrn], new Set(['format:rrn']));
    expect(r).toMatchObject({ action: 'card', haptic: false });
  });

  it('카드를 본 같은 글로 다시 SEND 하면 보낸다 — 글이 바뀌면 다시 묻는다', () => {
    const r = feedbackOnSend(initialDraftFeedback(), 'x', [rrn], NONE);
    if (r.action !== 'card') throw new Error('card expected');
    expect(r.next.cardShownFor).toBe('x');
    expect(feedbackOnSend(r.next, 'x', [rrn], new Set(['format:rrn']))).toEqual({
      action: 'send',
    });
    expect(feedbackOnSend(r.next, 'x 고침', [rrn], new Set(['format:rrn'])).action).toBe('card');
  });
});

it('초안을 비우면 새 초안 — 진동 · 본 카드가 처음으로', () => {
  const typed = feedbackOnHits(initialDraftFeedback(), [rrn], NONE);
  const sent = feedbackOnSend(typed.next, 'x', [rrn], NONE);
  if (sent.action !== 'card') throw new Error('card expected');
  const cleared = feedbackOnCleared(sent.next);
  expect(cleared).toEqual({ epoch: sent.next.epoch + 1, hapticGiven: false, cardShownFor: null });
  expect(feedbackOnHits(cleared, [card], NONE).haptic).toBe(true);
});
