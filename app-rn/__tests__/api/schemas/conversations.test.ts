import { conversationSummarySchema } from '@/api/schemas/conversations';

import summaryFixture from '../fixtures/rest/conversation_summary.json';

describe('conversationSummarySchema', () => {
  it('1. parses the real /conversations item preserving types', () => {
    const parsed = conversationSummarySchema.parse(summaryFixture);
    expect(parsed.conversation_id).toBe('r_1a2b3c4d');
    expect(parsed.participant_user_ids).toEqual(['alice', 'bob']);
    expect(parsed.unread_count).toBe(0);
    expect(parsed.secret_visible).toBe(true);
    expect(parsed.last_message_at).toBe('2026-06-24T10:00:00+00:00');
  });

  it('2. applies defaults for an absent list / count and nullish optionals', () => {
    const parsed = conversationSummarySchema.parse({
      conversation_id: 'r_deadbeef',
      type: 'secret',
    });
    expect(parsed.participant_user_ids).toEqual([]);
    expect(parsed.unread_count).toBe(0);
    expect(parsed.title).toBeUndefined();
    expect(parsed.secret_visible).toBeUndefined();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = conversationSummarySchema.parse({ ...summaryFixture, server_extra: 1 });
    expect(parsed).not.toHaveProperty('server_extra');
  });

  it('4. rejects when the required conversation_id is missing', () => {
    const { conversation_id: _omit, ...rest } = summaryFixture;
    expect(() => conversationSummarySchema.parse(rest)).toThrow();
  });
});
