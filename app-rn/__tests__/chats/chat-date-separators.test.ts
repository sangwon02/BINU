import {
  dateDividerLabel,
  messageDateKey,
  shouldShowDateDivider,
} from '@/features/chats/chat-date-separators';

// Build ISO timestamps from LOCAL date components (noon, to avoid TZ day-shift),
// so the round-trip ISO → millis → local Date is deterministic in any runner TZ.
const day1 = new Date(2026, 5, 24, 12).toISOString(); // 6/24 수
const day1Later = new Date(2026, 5, 24, 15).toISOString(); // same day
const day2 = new Date(2026, 5, 25, 9).toISOString(); // 6/25 목

describe('messageDateKey', () => {
  it('returns a local Y-M-D key, null for a message with no timestamp', () => {
    expect(messageDateKey(day1)).toBe(messageDateKey(day1Later)); // same calendar day
    expect(messageDateKey(day1)).not.toBe(messageDateKey(day2));
    expect(messageDateKey(null)).toBeNull();
    expect(messageDateKey(undefined)).toBeNull();
  });
});

describe('dateDividerLabel (2026-08 목업 "EEEE, MMMM d, yyyy")', () => {
  it('요일 · 월 이름 · 일 · 연도를 목업 형식으로 찍는다', () => {
    expect(dateDividerLabel(day1)).toBe('Wednesday, June 24, 2026');
    expect(dateDividerLabel(day2)).toBe('Thursday, June 25, 2026');
  });

  it('Intl 없이 표로 찍는다 — Hermes 기본 빌드에는 full-ICU 가 없다', () => {
    // 빈 문자열/`Invalid Date` 가 새어 나오면 여기서 걸린다.
    expect(dateDividerLabel(new Date(2026, 0, 1, 12).toISOString())).toBe(
      'Thursday, January 1, 2026',
    );
  });
});

describe('shouldShowDateDivider (legacy: divider before the first message of each day)', () => {
  it('shows for the very first message (no previous)', () => {
    expect(shouldShowDateDivider(day1, null)).toBe(true);
  });

  it('hides for a later message on the same day', () => {
    expect(shouldShowDateDivider(day1Later, day1)).toBe(false);
  });

  it('shows at a day boundary', () => {
    expect(shouldShowDateDivider(day2, day1Later)).toBe(true);
  });

  it('hides for a message with no timestamp (optimistic)', () => {
    expect(shouldShowDateDivider(null, day1)).toBe(false);
  });
});
