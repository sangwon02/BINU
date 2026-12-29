/**
 * 그룹 메시지 1건 삭제 — 롱프레스 [삭제] 와 3초펑이 함께 쓰는 바닥.
 *
 * ## 왜 신설인가
 *
 * 그룹 DAO 에는 `deleteGroup`(방 통째) 밖에 없었다. 그래서:
 *   - 롱프레스 삭제가 그룹 두 방에 아예 없었고
 *   - 사라지는 메시지를 켜도 **신호만 나가고 지워지는 행이 없었다**
 *     (`deleteDisappearedMessage` 가 1:1 스토어만 안다)
 *
 * 비밀 그룹은 봉인 행이라 암호문·nonce·pending 평문 사본까지 함께 지워야 한다 —
 * pending 을 남기면 K_author 가 도착할 때 **지워진 메시지가 되살아난다.**
 */

import {
  InMemoryNormalGroupMessageDao,
  type NormalGroupMessage,
} from '@/features/chats/normal-group-message-db';
import {
  InMemorySecretGroupMessageDao,
  type GroupKAuthorLookup,
} from '@/features/chats/secret-group-message-db';
import type { GroupId } from '@/features/module/option-b/group-kauthor-session-store';
import type { AuthorId } from '@/features/module/option-b/types';

const GROUP = 'g_alpha';
const SECRET_GROUP = 'sg_alpha' as GroupId;
const SELF = 'alice' as AuthorId;
const PEER = 'bobb' as AuthorId;

function msg(over: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: 'm1',
    groupId: GROUP,
    senderId: SELF,
    bodyText: '안녕',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...over,
  };
}

describe('일반 그룹 · 메시지 1건 삭제', () => {
  it('그 메시지만 지우고 나머지는 남긴다', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    await dao.insertMessage(msg({ messageId: 'm1' }));
    await dao.insertMessage(msg({ messageId: 'm2' }));

    await dao.deleteMessage(GROUP, 'm1');

    const rows = await dao.loadByGroup(GROUP);
    expect(rows.map((m) => m.messageId)).toEqual(['m2']);
  });

  it('없는 id 는 조용히 넘어간다 — 양쪽이 동시에 지워도 안전해야 한다', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    await dao.insertMessage(msg());

    await expect(dao.deleteMessage(GROUP, '없는id')).resolves.toBeUndefined();
    expect((await dao.loadByGroup(GROUP)).length).toBe(1);
  });

  it('다른 방 id 로는 못 지운다 — 원격 disappear 시그널의 방 범위 강제', async () => {
    const dao = new InMemoryNormalGroupMessageDao();
    await dao.open();
    await dao.insertMessage(msg({ messageId: 'm1' }));

    await dao.deleteMessage('다른방', 'm1');
    expect((await dao.loadByGroup(GROUP)).map((m) => m.messageId)).toEqual(['m1']);
  });
});

describe('비밀 그룹 · 메시지 1건 삭제', () => {
  const keys = new Map<string, Uint8Array>();
  const lookup: GroupKAuthorLookup = (gid, author) => keys.get(`${gid}|${author}`) ?? null;

  function secretMsg(over: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
    return { ...msg({ groupId: SECRET_GROUP, ...over }) };
  }

  beforeEach(() => {
    keys.clear();
    keys.set(`${SECRET_GROUP}|${SELF}`, new Uint8Array(32).fill(1));
  });

  it('봉인 행을 지우면 조회에서 사라진다', async () => {
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();
    await dao.insertMessage(secretMsg({ messageId: 'm1' }));
    await dao.insertMessage(secretMsg({ messageId: 'm2' }));

    await dao.deleteMessage(SECRET_GROUP, 'm1');

    const rows = await dao.loadByGroup(SECRET_GROUP);
    expect(rows.map((m) => m.messageId)).toEqual(['m2']);
  });

  it('pending 큐의 평문 사본까지 지운다 — 안 지우면 K_author 도착 시 되살아난다', async () => {
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    // 상대 K_author 미획득 → pending 에 쌓인다.
    await expect(
      dao.insertMessage(secretMsg({ messageId: 'm9', senderId: PEER })),
    ).rejects.toThrow();
    expect(dao.pendingCountForAuthor(SECRET_GROUP, PEER)).toBe(1);

    await dao.deleteMessage(SECRET_GROUP, 'm9');
    expect(dao.pendingCountForAuthor(SECRET_GROUP, PEER)).toBe(0);

    // 이제 키가 와도 되살아나지 않는다.
    keys.set(`${SECRET_GROUP}|${PEER}`, new Uint8Array(32).fill(2));
    expect(await dao.flushPendingForAuthor(SECRET_GROUP, PEER)).toBe(0);
    expect((await dao.loadByGroup(SECRET_GROUP)).length).toBe(0);
  });
});
