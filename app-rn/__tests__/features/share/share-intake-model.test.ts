import type { ChatRow } from '@/features/chats/chats-model';
import {
  isSecretRoomId,
  sameShareRoom,
  searchShareRooms,
  shareRoomRows,
  sharedPhotoAsset,
  shareTargetOf,
  SHARE_ROOM_KIND,
} from '@/features/share/share-intake-model';

function row(over: Partial<ChatRow> & { id: string }): ChatRow {
  return {
    rowKey: `n:${over.id}`,
    title: over.id,
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret: false,
    isSecretGroup: false,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
    secretVisible: null,
    ...over,
  } as ChatRow;
}

describe('비밀방은 받는 방이 될 수 없다', () => {
  it.each(['sd_abc', 'sg_abc'])('%s 는 id 접두만으로 비밀방이다', (id) => {
    expect(isSecretRoomId(id)).toBe(true);
    expect(shareTargetOf('b1', row({ id }))).toBeNull();
  });

  it('표시가 비밀이면 id 가 평범해도 거절한다', () => {
    expect(shareTargetOf('b1', row({ id: 'alice', isSecret: true }))).toBeNull();
    expect(shareTargetOf('b1', row({ id: 'g_1', isSecretGroup: true }))).toBeNull();
  });

  it('목록에서도 빠진다', () => {
    const rows = [
      row({ id: 'alice' }),
      row({ id: 'g_1', isGroup: true }),
      row({ id: 'bob', isSecret: true }),
      row({ id: 'sg_1', isSecretGroup: true }),
      row({ id: 'sd_1' }),
    ];
    expect(shareRoomRows(rows).map((r) => r.id)).toEqual(['alice', 'g_1']);
  });
});

describe('보낼 곳', () => {
  it('1:1 과 단톡을 구분해 든다', () => {
    expect(shareTargetOf('b1', row({ id: 'alice' }))).toEqual({
      batchId: 'b1',
      roomId: 'alice',
      kind: SHARE_ROOM_KIND.direct,
    });
    expect(shareTargetOf('b1', row({ id: 'g_1', isGroup: true }))).toEqual({
      batchId: 'b1',
      roomId: 'g_1',
      kind: SHARE_ROOM_KIND.group,
    });
  });

  it('1:1 방 id 는 대소문자를 가리지 않는다', () => {
    const target = { batchId: 'b1', roomId: 'Alice', kind: SHARE_ROOM_KIND.direct };
    expect(sameShareRoom(target, SHARE_ROOM_KIND.direct, 'alice')).toBe(true);
    expect(sameShareRoom(target, SHARE_ROOM_KIND.direct, 'bob')).toBe(false);
  });

  it('단톡 요청은 같은 id 라도 1:1 화면의 것이 아니다', () => {
    const target = { batchId: 'b1', roomId: 'g_1', kind: SHARE_ROOM_KIND.group };
    expect(sameShareRoom(target, SHARE_ROOM_KIND.direct, 'g_1')).toBe(false);
    expect(sameShareRoom(target, SHARE_ROOM_KIND.group, 'g_1')).toBe(true);
    expect(sameShareRoom(target, SHARE_ROOM_KIND.group, 'G_1')).toBe(false);
  });
});

describe('찾기 · 모양 맞추기', () => {
  it('방 이름과 상대 아이디로 찾는다', () => {
    const rows = [
      row({ id: 'u1', title: '민수', peerUsername: 'u1' }),
      row({ id: 'g_1', title: '가족', isGroup: true }),
    ];
    expect(searchShareRooms(rows, ' 가족 ').map((r) => r.id)).toEqual(['g_1']);
    expect(searchShareRooms(rows, 'U1').map((r) => r.id)).toEqual(['u1']);
    expect(searchShareRooms(rows, '')).toBe(rows);
  });

  it('공유 사진을 첨부 사진 읽기가 받는 모양으로 바꾼다', () => {
    expect(
      sharedPhotoAsset({
        uri: 'file:///inbox/0.jpg',
        fileName: '0.jpg',
        mimeType: 'image/jpeg',
        fileSize: 10,
        width: 3,
        height: 4,
      }),
    ).toEqual({
      uri: 'file:///inbox/0.jpg',
      fileName: '0.jpg',
      mimeType: 'image/jpeg',
      fileSize: 10,
      width: 3,
      height: 4,
    });
  });
});
