import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import { homeWidgetLetter, homeWidgetSyncPayload } from '@/features/widget/home-widget';

function row(
  id: string,
  unreadCount: number,
  kind: { isSecret?: boolean; isSecretGroup?: boolean; isGroup?: boolean } = {},
): ChatRow {
  const isSecret = kind.isSecret ?? false;
  const isSecretGroup = kind.isSecretGroup ?? false;
  const isGroup = kind.isGroup ?? false;
  return {
    id,
    rowKey: chatRowKey({ id, isSecret, isSecretGroup, isGroup }),
    title: id,
    preview: '',
    timeLabel: '',
    unreadCount,
    isSecret,
    isSecretGroup,
    isGroup,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
  };
}

describe('homeWidgetSyncPayload', () => {
  it('counts only normal rooms — secret 1:1 and secret groups never reach the widget', () => {
    const payload = homeWidgetSyncPayload(
      [
        row('alice', 2),
        row('g_team', 3, { isGroup: true }),
        row('sd_hash', 5, { isSecret: true }),
        row('sg_room', 7, { isSecretGroup: true }),
      ],
      {},
      [],
    );
    expect(payload.letters).toBe(5);
    expect(payload.unreadKeys).toEqual(['alice', 'g_team']);
  });

  it('lists only rooms that still have unread, so a read room drops its letter', () => {
    const payload = homeWidgetSyncPayload([row('alice', 0), row('bob', 1)], {}, []);
    expect(payload.unreadKeys).toEqual(['bob']);
    expect(payload.letters).toBe(1);
  });

  it('uses the same max(server, local) rule as the chat list badge', () => {
    // 로컬 버킷은 접두 없는 방 id — `unread-store` 규칙.
    const payload = homeWidgetSyncPayload([row('alice', 1)], { alice: 4 }, []);
    expect(payload.letters).toBe(4);
  });

  it('passes muted normal rooms but never a secret room id', () => {
    const payload = homeWidgetSyncPayload([], {}, ['bob', 'sd_x', 'sg_y', 'alice']);
    expect(payload.mutedKeys).toEqual(['alice', 'bob']);
    expect(payload.signedIn).toBe(true);
  });
});

describe('homeWidgetLetter', () => {
  it('carries who and when — no message body field exists', () => {
    const letter = homeWidgetLetter('alice', '민지', 1_000);
    expect(letter).toEqual({ name: '민지', key: 'alice', openPath: '/chat/alice', at: 1_000 });
    expect(Object.keys(letter ?? {}).sort()).toEqual(['at', 'key', 'name', 'openPath']);
  });

  it('refuses secret rooms by id prefix', () => {
    expect(homeWidgetLetter('sd_hash', '민지', 1)).toBeNull();
    expect(homeWidgetLetter('sg_room', '민지', 1)).toBeNull();
    expect(homeWidgetLetter('', '민지', 1)).toBeNull();
  });

  it('escapes the room id in the open path', () => {
    expect(homeWidgetLetter('g_a b', 'x', 1)?.openPath).toBe('/chat/g_a%20b');
  });
});
