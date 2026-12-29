import { useLanguageStore } from '@/features/i18n/language-store';
import {
  NORMAL_MESSAGE_STATUS,
  formatNormalMessageTime,
  isMineNormal,
  messageOptions,
  sortNormalMessages,
  type NormalMessage,
} from '@/features/chats/normal-chat-model';

/**
 * Phase 1 M9 · B2 — pure normal-chat model 유닛 테스트.
 *
 * 컴포넌트 없이 검증할 수 있는 결정 로직만 대상 — hook/mock 필요 없이 순수
 * 함수 계약을 고정한다.
 */

function make(over: Partial<NormalMessage> = {}): NormalMessage {
  return {
    messageId: 'm-1',
    senderId: 'alice',
    senderLabel: 'Alice',
    bodyText: 'hi',
    timestamp: Date.UTC(2026, 5, 24, 10, 30),
    status: NORMAL_MESSAGE_STATUS.sent,
    ...over,
  };
}

describe('isMineNormal', () => {
  it('is true when the sender matches the self id (case-insensitive)', () => {
    expect(isMineNormal('alice', 'Alice')).toBe(true);
    expect(isMineNormal('Alice', 'alice')).toBe(true);
  });

  it('is false when either side is blank', () => {
    expect(isMineNormal('', 'alice')).toBe(false);
    expect(isMineNormal('alice', '')).toBe(false);
  });

  it('is false for a different sender', () => {
    expect(isMineNormal('bob', 'alice')).toBe(false);
  });
});

describe('messageOptions', () => {
  it('hides sender name and enables delete for my own message', () => {
    const opts = messageOptions(make({ senderId: 'alice' }), 'alice');
    expect(opts.showSenderName).toBe(false);
    expect(opts.canDelete).toBe(true);
  });

  it("shows sender name and disables delete for someone else's message", () => {
    const opts = messageOptions(make({ senderId: 'bob' }), 'alice');
    expect(opts.showSenderName).toBe(true);
    expect(opts.canDelete).toBe(false);
  });

  it("sets canRetry only when the status is 'failed'", () => {
    for (const status of ['pending', 'sent', 'delivered', 'read'] as const) {
      expect(messageOptions(make({ senderId: 'alice', status }), 'alice').canRetry).toBe(false);
    }
    expect(messageOptions(make({ senderId: 'alice', status: 'failed' }), 'alice').canRetry).toBe(
      true,
    );
  });

  it('showTimestamp is unconditionally true in Phase 1', () => {
    // Timestamp policy is a follow-up (per-room), so the pure model returns true
    // for every message today. Locking the invariant so a silent change goes RED.
    expect(messageOptions(make({ status: 'sent' }), 'alice').showTimestamp).toBe(true);
    expect(messageOptions(make({ status: 'failed' }), 'alice').showTimestamp).toBe(true);
  });
});

describe('formatNormalMessageTime', () => {
  it('returns "Just now" for a null/undefined timestamp', () => {
    expect(formatNormalMessageTime(null)).toBe('Just now');
    expect(formatNormalMessageTime(undefined)).toBe('Just now');
  });

  it('한국어 모드는 "방금 전" 그대로', () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      expect(formatNormalMessageTime(null)).toBe('방금 전');
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('returns an empty string for a NaN timestamp', () => {
    expect(formatNormalMessageTime(Number.NaN)).toBe('');
  });

  it('formats a valid timestamp to a clock label', () => {
    const label = formatNormalMessageTime(Date.now());
    // Format shape: "h:mm AM|PM" — regex is timezone-agnostic (h can be 1-12).
    expect(label).toMatch(/^\d{1,2}:\d{2} (AM|PM)$/);
  });
});

describe('sortNormalMessages', () => {
  it('sorts ascending by timestamp with messageId as a stable tie-break', () => {
    const messages: NormalMessage[] = [
      make({ messageId: 'b', timestamp: 20 }),
      make({ messageId: 'a', timestamp: 10 }),
      make({ messageId: 'c', timestamp: 10 }),
    ];
    const sorted = sortNormalMessages(messages);
    expect(sorted.map((m) => m.messageId)).toEqual(['a', 'c', 'b']);
  });

  it('does not mutate the input array', () => {
    const messages: NormalMessage[] = [
      make({ messageId: 'z', timestamp: 30 }),
      make({ messageId: 'a', timestamp: 10 }),
    ];
    const before = messages.slice();
    sortNormalMessages(messages);
    expect(messages).toEqual(before);
  });
});
