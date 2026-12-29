import type { ConversationSummary } from '@/api/schemas/conversations';
import { forwardTargets } from '@/features/chats/forward';

function conv(id: string, type: string, title?: string): ConversationSummary {
  return {
    conversation_id: id,
    type,
    title: title ?? null,
    participant_user_ids: [],
    unread_count: 0,
  } as ConversationSummary;
}

const ROOMS = [
  conv('n1', 'normal', '일반1'),
  conv('g1', 'group', '단톡1'),
  conv('s1', 'secret'),
  conv('cur', 'normal', '현재'),
];

describe('forwardTargets', () => {
  it('from a non-secret room → non-secret targets, self excluded', () => {
    const t = forwardTargets(ROOMS, 'cur', false);
    expect(t.map((x) => x.id)).toEqual(['n1', 'g1']);
  });

  it('from a secret room → secret targets only', () => {
    const t = forwardTargets(ROOMS, 'cur', true);
    expect(t.map((x) => x.id)).toEqual(['s1']);
  });

  it('titles fall back to the id when blank', () => {
    const t = forwardTargets([conv('x', 'normal')], 'cur', false);
    expect(t[0]).toEqual({ id: 'x', title: 'x' });
  });
});
