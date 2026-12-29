/**
 * K_author 재봉인 · roundtrip · Phase 2 (Option B).
 *
 * SQLCipher 실장은 · 실기기 dev build 통합 몫이고 · 여기서는 · InMemory backend
 * 로 · DAO 계약의 · 크립토 정합성만 검증:
 *   1. K_author 있으면 · 저장 · 조회 · roundtrip (plaintext 복원)
 *   2. K_author flush 후 · 조회 시 · locked sentinel · bodyText null
 *   3. K_author 재획득 후 · 조회 시 · 다시 복호 성공
 *   4. 상대 메시지 저장 시 · K_author 없으면 · pending queue · flushPending 성공
 *   5. 자기 메시지 저장 시 · K_author 없으면 · error 종류 판정
 */

import { randomBytes } from '@/crypto/normal/primitives/random';
import {
  InMemorySecretSignalMessageDao,
  SecretSignalInsertError,
  type KAuthorLookup,
} from '@/features/chats/secret-signal-message-db';
import type { NormalMessage } from '@/features/chats/normal-message-db';

const SELF = 'user_me';
const PEER = 'user_them';
const ROOM = 'room_alpha';

function makeMessage(over: Partial<NormalMessage> = {}): NormalMessage {
  return {
    messageId: 'm1',
    conversationId: ROOM,
    senderId: SELF,
    recipientId: PEER,
    bodyText: 'hello world',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...over,
  };
}

/** 테스트 헬퍼 · Map 기반 K_author lookup · flush 로 · 특정 author 키 제거. */
function makeLookup() {
  const cache = new Map<string, Uint8Array>();
  const set = (authorId: string, roomId: string, bytes: Uint8Array): void => {
    cache.set(`${authorId}|${roomId}`, bytes);
  };
  const flush = (authorId: string, roomId: string): void => {
    const key = `${authorId}|${roomId}`;
    const bytes = cache.get(key);
    if (bytes !== undefined) bytes.fill(0);
    cache.delete(key);
  };
  const lookup: KAuthorLookup = (authorId, roomId) => cache.get(`${authorId}|${roomId}`) ?? null;
  return { set, flush, lookup };
}

describe('InMemorySecretSignalMessageDao · K_author 재봉인', () => {
  it('K_author 있으면 · insert → load · plaintext 복원 (self)', async () => {
    const { set, lookup } = makeLookup();
    set(SELF, ROOM, randomBytes(32));
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: SELF,
      lookupKAuthor: lookup,
    });
    await dao.open();

    await dao.insertMessage(makeMessage({ messageId: 'm1', bodyText: 'hi from me' }));
    const rows = await dao.loadByConversation(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBe('hi from me');
    expect(rows[0].lockedByAuthorId).toBeUndefined();

    await dao.close();
  });

  it('K_author flush 후 · load · lockedByAuthorId 세팅 · bodyText null', async () => {
    const { set, flush, lookup } = makeLookup();
    // 스펙 § 3.3 · 상대 K_author 저장 축 · (author=PEER, peer=SELF).
    set(PEER, SELF, randomBytes(32));
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: SELF,
      lookupKAuthor: lookup,
    });
    await dao.open();
    await dao.insertMessage(
      makeMessage({ messageId: 'peer-1', senderId: PEER, bodyText: 'secret from peer' }),
    );

    // 세션 종료 · K_author flush · UI 는 여기서부터 "잠김".
    flush(PEER, SELF);

    const rows = await dao.loadByConversation(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBeNull();
    expect(rows[0].lockedByAuthorId).toBe(PEER);

    await dao.close();
  });

  it('K_author 재획득 후 · load · 다시 복호 성공 (같은 K_author bytes 여야 함)', async () => {
    const { set, flush, lookup } = makeLookup();
    const kAuthor = randomBytes(32);
    // Store 자체는 32B 원본을 · reference 로만 보관 · flush 이후 · 같은 32B 를
    // 다시 넣어야 · roundtrip 성공 (다른 K_author 로는 · GCM tag verify 실패).
    // 스펙 § 3.3 · 상대 K_author 저장 축 · (author=PEER, peer=SELF).
    set(PEER, SELF, new Uint8Array(kAuthor));
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: SELF,
      lookupKAuthor: lookup,
    });
    await dao.open();
    await dao.insertMessage(
      makeMessage({ messageId: 'peer-2', senderId: PEER, bodyText: 'unlock me' }),
    );

    flush(PEER, SELF);
    let rows = await dao.loadByConversation(ROOM);
    expect(rows[0].lockedByAuthorId).toBe(PEER);

    // 재획득 · 같은 32B 를 · 다시 · session 에 · 밀어넣음.
    set(PEER, SELF, new Uint8Array(kAuthor));
    rows = await dao.loadByConversation(ROOM);
    expect(rows[0].bodyText).toBe('unlock me');
    expect(rows[0].lockedByAuthorId).toBeUndefined();

    await dao.close();
  });

  it('상대 메시지 · K_author 없음 → kauthor_missing_remote error · pending 큐 저장 · flushPendingForAuthor 성공', async () => {
    const { set, lookup } = makeLookup();
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: SELF,
      lookupKAuthor: lookup,
    });
    await dao.open();

    const message = makeMessage({
      messageId: 'peer-3',
      senderId: PEER,
      bodyText: 'arriving before kauthor',
    });
    await expect(dao.insertMessage(message)).rejects.toBeInstanceOf(SecretSignalInsertError);
    expect(dao.pendingCountForAuthor(PEER)).toBe(1);

    // 아직 K_author 없음 → flush 시 0.
    expect(await dao.flushPendingForAuthor(PEER)).toBe(0);
    expect(dao.pendingCountForAuthor(PEER)).toBe(1);

    // K_author 획득 후 flush · 큐 비워지고 · DB 에 저장.
    // 스펙 § 3.3 · 상대 K_author 저장 축 · (author=PEER, peer=SELF).
    set(PEER, SELF, randomBytes(32));
    expect(await dao.flushPendingForAuthor(PEER)).toBe(1);
    expect(dao.pendingCountForAuthor(PEER)).toBe(0);

    const rows = await dao.loadByConversation(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBe('arriving before kauthor');

    await dao.close();
  });

  it('자기 메시지 · K_author 없음 → kauthor_missing_self error 종류 판정', async () => {
    const { lookup } = makeLookup();
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: SELF,
      lookupKAuthor: lookup,
    });
    await dao.open();

    try {
      await dao.insertMessage(makeMessage({ senderId: SELF, bodyText: 'self send' }));
      fail('expected SecretSignalInsertError');
    } catch (err) {
      expect(err).toBeInstanceOf(SecretSignalInsertError);
      expect((err as SecretSignalInsertError).kind).toBe('kauthor_missing_self');
    }

    await dao.close();
  });

  it('media-only 메시지 (bodyText=null) · K_author 없이도 저장 · 조회 성공', async () => {
    const { lookup } = makeLookup();
    const dao = new InMemorySecretSignalMessageDao({
      selfUserId: SELF,
      lookupKAuthor: lookup,
    });
    await dao.open();

    await dao.insertMessage(
      makeMessage({
        messageId: 'media-1',
        senderId: PEER,
        bodyText: null,
        mediaAttachmentId: 'att_1',
        mediaContentType: 'image/jpeg',
      }),
    );

    const rows = await dao.loadByConversation(ROOM);
    expect(rows[0].bodyText).toBeNull();
    expect(rows[0].lockedByAuthorId).toBeUndefined();
    expect(rows[0].mediaAttachmentId).toBe('att_1');

    await dao.close();
  });
});

/**
 * 대용량 미디어 (media_ref) 도 · 텍스트와 같은 봉인을 받는가 · 2026-08-06.
 *
 * 대용량 동영상은 blob 을 따로 올리고 · **파일키가 담긴 media_ref JSON 을 메시지
 * 본문으로** 보낸다 (`use-normal-large-video-send` → `sendCardBody` → sendMessage).
 * 즉 전용 미디어 경로가 아니라 텍스트 경로를 그대로 탄다. 이 테스트는 그 계약이
 * 유지되는지 고정한다 — 만약 누가 media_ref 를 평문 컬럼으로 빼내는 "최적화" 를
 * 하면 파일키가 SQLCipher 한 겹만 남고 K_author 층이 사라진다 (옵션 A 붕괴).
 *
 * 범위: InMemory backend 라 "평문이 디스크에 안 남는가" 는 여기서 볼 수 없다.
 * 그건 SQLite 경로의 `body_text` NULL 강제가 담당하며 실기기 검증 몫이다
 * (docs/REAL_DEVICE_TEST_2026-08-06.md 항목 9 · sqlcipher CLI 로 opaque 확인).
 * 여기서는 봉인/복호 계약과 잠금 동작만 고정한다.
 */
describe('대용량 media_ref · K_author 봉인 계약', () => {
  const MEDIA_REF_BODY = JSON.stringify({
    v: 2,
    kind: 'media_ref',
    type: 'video',
    mime: 'video/mp4',
    name: 'clip.mp4',
    size: 200 * 1024 * 1024,
    media_id: 'srv-media-1',
    file_key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', // 32B base64
    chunk_size: 16 * 1024 * 1024,
    chunk_count: 13,
  });

  it('media_ref 본문 · K_author roundtrip (봉인 → 복호) 통과', async () => {
    const { set, lookup } = makeLookup();
    set(SELF, ROOM, randomBytes(32));
    const dao = new InMemorySecretSignalMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(makeMessage({ messageId: 'lv-1', bodyText: MEDIA_REF_BODY }));

    // K_author 있으면 media_ref JSON (파일키 포함) 이 그대로 복원된다.
    // 이 값이 UI 의 decodeMediaRefPayloadOrNull 로 들어가 재생 카드가 된다.
    const rows = await dao.loadByConversation(ROOM);
    expect(rows[0].bodyText).toBe(MEDIA_REF_BODY);

    await dao.close();
  });

  it('K_author 회수 후 · media_ref 도 잠긴다 (파일키 획득 불가)', async () => {
    const { set, flush, lookup } = makeLookup();
    // peer 축 규칙 (deriveKAuthorPeerId): 상대가 작성자면 peerId 는 나 자신이다.
    set(PEER, SELF, randomBytes(32));
    const dao = new InMemorySecretSignalMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(
      makeMessage({ messageId: 'lv-2', senderId: PEER, bodyText: MEDIA_REF_BODY }),
    );
    expect((await dao.loadByConversation(ROOM))[0].bodyText).toBe(MEDIA_REF_BODY);

    // 상대가 자석을 떼면 그 작성자 K_author 가 사라진다.
    flush(PEER, SELF);

    const locked = await dao.loadByConversation(ROOM);
    expect(locked[0].bodyText).toBeNull();
    expect(locked[0].lockedByAuthorId).toBe(PEER);
    // UI 는 bodyText null → 🔒 로 그린다. media_ref 파싱 자체에 도달하지 않으므로
    // 파일키를 꺼낼 수 없고 · 서버 blob 은 opaque 인 채로 남는다.

    await dao.close();
  });
});
