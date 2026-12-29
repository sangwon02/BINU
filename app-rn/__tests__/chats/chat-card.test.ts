import {
  buildContactCardBody,
  buildFriendCardBody,
  buildSecretShortcutCardBody,
  parseBubblePayload,
  buildFriendCardBodyFromSummary,
} from '@/features/chats/chat-card';

describe('parseBubblePayload', () => {
  it('returns plain for ordinary text', () => {
    expect(parseBubblePayload('hello there')).toEqual({ kind: 'plain' });
  });

  it('parses a friend card', () => {
    const body =
      '[[BINU_FRIEND]]\nusername=alice\nnickname=앨리스\nhandle=al\nimageUrl=https://x/y.png\n';
    expect(parseBubblePayload(body)).toEqual({
      kind: 'friend',
      username: 'alice',
      nickname: '앨리스',
      handle: 'al',
      imageUrl: 'https://x/y.png',
      bio: null,
    });
  });

  it('falls back nickname/handle to username and imageUrl to null', () => {
    expect(parseBubblePayload('[[BINU_FRIEND]]\nusername=bob\n')).toEqual({
      kind: 'friend',
      username: 'bob',
      nickname: 'bob',
      handle: null,
      imageUrl: null,
      bio: null,
    });
  });

  it('degrades a friend card with no username to plain', () => {
    expect(parseBubblePayload('[[BINU_FRIEND]]\nnickname=x\n')).toEqual({ kind: 'plain' });
  });

  it('parses a contact card with and without phone', () => {
    expect(parseBubblePayload('[[BINU_CONTACT]]\nname=엄마\nphone=010-1\n')).toEqual({
      kind: 'contact',
      name: '엄마',
      phone: '010-1',
    });
    expect(parseBubblePayload('[[BINU_CONTACT]]\nname=엄마\n')).toEqual({
      kind: 'contact',
      name: '엄마',
      phone: null,
    });
  });

  it('tolerates leading whitespace before the tag', () => {
    expect(parseBubblePayload('  [[BINU_FRIEND]]\nusername=a\n').kind).toBe('friend');
  });
});

describe('build*CardBody round-trips through parseBubblePayload', () => {
  it('friend card', () => {
    const body = buildFriendCardBody({
      username: 'alice',
      nickname: '앨리스',
      handle: 'al',
      imageUrl: 'https://x/y.png',
      bio: '안녕\n  반가워',
    });
    expect(parseBubblePayload(body)).toEqual({
      kind: 'friend',
      username: 'alice',
      nickname: '앨리스',
      handle: 'al',
      imageUrl: 'https://x/y.png',
      // 줄바꿈은 key=value 한 줄을 깨므로 공백으로 펴서 싣는다.
      bio: '안녕 반가워',
    });
  });

  it('friend card without image omits the imageUrl line', () => {
    const body = buildFriendCardBody({ username: 'bob' });
    expect(body).not.toContain('imageUrl=');
    expect(body).not.toContain('bio=');
    expect(parseBubblePayload(body)).toMatchObject({ nickname: 'bob', handle: 'bob' });
  });

  it('contact card', () => {
    const body = buildContactCardBody('엄마', '010-1234');
    expect(parseBubblePayload(body)).toEqual({ kind: 'contact', name: '엄마', phone: '010-1234' });
  });

  it('contact card blank name → 이름 없음', () => {
    expect(parseBubblePayload(buildContactCardBody('', null))).toEqual({
      kind: 'contact',
      name: '이름 없음',
      phone: null,
    });
  });

  it('secret shortcut card round-trips with default and custom label', () => {
    expect(parseBubblePayload(buildSecretShortcutCardBody())).toEqual({
      kind: 'secret_shortcut',
      label: '🔒 비밀채팅으로 이동',
    });
    expect(parseBubblePayload(buildSecretShortcutCardBody({ label: '여기서 비밀대화' }))).toEqual({
      kind: 'secret_shortcut',
      label: '여기서 비밀대화',
    });
  });

  it('secret shortcut tag with no label falls back to the default label', () => {
    expect(parseBubblePayload('[[BINU_SECRET_CHAT]]\n')).toEqual({
      kind: 'secret_shortcut',
      label: '🔒 비밀채팅으로 이동',
    });
  });

  // Step 5 (2026-08-03) · P2-CD · `roomId` 필드 · 제거. 카드는 · label · 만 · 담는다 ·
  // 탭 시 · 봉투 · 발신자 · 를 · peer · 로 삼아 · 대화 · 진입. 구버전 · 카드 · (room= 줄)
  // · 은 · parse · 시 · 무시.
  it('secret shortcut card does not carry roomId (Step 5)', () => {
    const body = buildSecretShortcutCardBody();
    expect(body).not.toContain('room=');
    expect(parseBubblePayload(body)).toEqual({
      kind: 'secret_shortcut',
      label: '🔒 비밀채팅으로 이동',
    });
  });

  it('구버전 카드 (room=/owner= 줄) 는 parse 시 · 무시 (하위 호환)', () => {
    // 구버전 (또는 · 조작된) 카드 · 에 · 어떤 · 값이 · 실려도 · payload · 에는 · label · 만
    // · 남는다 · roomId · 필드 · 자체가 · 없어졌으므로 · 정보 · 노출 · 없음.
    expect(parseBubblePayload('[[BINU_SECRET_CHAT]]\nroom=r_x\nowner=mallory\n')).toEqual({
      kind: 'secret_shortcut',
      label: '🔒 비밀채팅으로 이동',
    });
  });
});

describe('buildFriendCardBodyFromSummary — 채팅 Share Friend', () => {
  // 2026-09-29 버그: 호출부가 handle 자리에 username(서버 난수 아이디)을 넣어, 공유된 카드의
  // 이름 아래에 엉뚱한 @핸들이 찍혔다.
  it('핸들은 친구의 handle 이다 — username 이 아니다', () => {
    const body = buildFriendCardBodyFromSummary({
      username: 'uxe99po2s1p6x',
      nickname: '민재',
      handle: 'minjae',
      profile_image_url: null,
    });
    const card = parseBubblePayload(body);
    expect(card.kind).toBe('friend');
    if (card.kind !== 'friend') return;
    expect(card.username).toBe('uxe99po2s1p6x');
    expect(card.nickname).toBe('민재');
    expect(card.handle).toBe('minjae');
  });

  it('핸들이 없는 옛 계정만 username 으로 떨어진다', () => {
    const card = parseBubblePayload(
      buildFriendCardBodyFromSummary({ username: 'legacy01', nickname: 'Old', handle: null }),
    );
    expect(card.kind === 'friend' && card.handle).toBe('legacy01');
  });
});
