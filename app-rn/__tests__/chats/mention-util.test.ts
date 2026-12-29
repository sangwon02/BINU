import {
  buildMentionSegments,
  extractMentionQuery,
  replaceMentionToken,
} from '@/features/chats/mention-util';

describe('extractMentionQuery', () => {
  it('returns null when there is no @', () => {
    expect(extractMentionQuery('hello world')).toBeNull();
  });
  it('returns the empty query right after typing @', () => {
    expect(extractMentionQuery('hi @')).toBe('');
  });
  it('returns the partial query being typed', () => {
    expect(extractMentionQuery('hi @홍길')).toBe('홍길');
  });
  it('is active at the start of the draft', () => {
    expect(extractMentionQuery('@ka')).toBe('ka');
  });
  it('closes once whitespace follows the token', () => {
    expect(extractMentionQuery('@홍길동 안녕')).toBeNull();
  });
  it('ignores an @ glued to a preceding word (email-like)', () => {
    expect(extractMentionQuery('mail me a@b')).toBeNull();
  });
  it('tracks only the LAST @ token', () => {
    expect(extractMentionQuery('@a done @b')).toBe('b');
  });
});

describe('replaceMentionToken', () => {
  it('replaces the typed token with @nickname + trailing space', () => {
    expect(replaceMentionToken('hi @홍', '홍길동')).toBe('hi @홍길동 ');
  });
  it('replaces only the last token', () => {
    expect(replaceMentionToken('@a hi @b', '베베')).toBe('@a hi @베베 ');
  });
  it('appends when there is no @ (fallback)', () => {
    expect(replaceMentionToken('hello ', '길동')).toBe('hello @길동 ');
  });
});

describe('buildMentionSegments', () => {
  it('returns one plain segment when there is no mention', () => {
    expect(buildMentionSegments('just text')).toEqual([
      { text: 'just text', isMention: false, isViewer: false },
    ]);
  });
  it('splits plain / mention segments', () => {
    const segs = buildMentionSegments('안녕 @홍길동 반가워');
    expect(segs).toEqual([
      { text: '안녕 ', isMention: false, isViewer: false },
      { text: '@홍길동', isMention: true, isViewer: false },
      { text: ' 반가워', isMention: false, isViewer: false },
    ]);
  });
  it('flags the mention that targets the viewer', () => {
    const segs = buildMentionSegments('@나 여기 봐', '나');
    expect(segs[0]).toEqual({ text: '@나', isMention: true, isViewer: true });
  });
  it('handles a mention at the very end', () => {
    const segs = buildMentionSegments('불러 @막내');
    expect(segs[segs.length - 1]).toEqual({ text: '@막내', isMention: true, isViewer: false });
  });
});
