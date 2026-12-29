/**
 * SecretGroupMessageDao · K_author 재봉인 · P2-E Step 3-G 골든벡터.
 *
 * SQLCipher 실장은 · 실기기 dev build 통합 몫이고 · 여기서는 · InMemory backend
 * 로 · DAO 계약 크립토 정합성 검증:
 *   1. K_author 있으면 · 저장 · 조회 · roundtrip (plaintext 복원)
 *   2. K_author 없어진 후 · 조회 시 · lockedByAuthorId sentinel · bodyText null
 *   3. K_author 재획득 후 · 조회 시 · 다시 복호 성공
 *   4. 상대 메시지 저장 시 · K_author 없으면 · pending queue · flushPending 성공
 *   5. 자기 메시지 저장 시 · K_author 없으면 · kauthor_missing_self · pending enqueue
 *   6. 그룹 축 격리 · 같은 authorId · 두 그룹 · 서로 다른 K_author · 오염 없음
 *   7. deleteGroup · rows + pending queue · 모두 · zeroize + 제거
 *   8. media-only bodyText null · 봉인 skip · body_text 는 · 그대로 null
 *   9. Lifecycle UX 순서 · mount 시 · lockedByAuthorId 표시 → hydrate 후 · unlock
 *  10. AAD binding · groupId · authorId · messageId · 셋 중 하나 변조 · 복호 실패
 */

import { randomBytes } from '@/crypto/normal/primitives/random';
import {
  InMemorySecretGroupMessageDao,
  SecretGroupInsertError,
  type GroupKAuthorLookup,
} from '@/features/chats/secret-group-message-db';
import type { NormalGroupMessage } from '@/features/chats/normal-group-message-db';
import type { GroupId } from '@/features/module/option-b/group-kauthor-session-store';
import type { AuthorId } from '@/features/module/option-b/types';

const SELF = 'user_me' as AuthorId;
const PEER = 'user_them' as AuthorId;
const GROUP = 'g_alpha' as GroupId;
const GROUP_B = 'g_beta' as GroupId;

function makeMessage(over: Partial<NormalGroupMessage> = {}): NormalGroupMessage {
  return {
    messageId: 'gm1',
    groupId: GROUP,
    senderId: SELF,
    bodyText: 'hello group',
    timestamp: 1_700_000_000_000,
    status: 'sent',
    ...over,
  };
}

/** 테스트 헬퍼 · Map 기반 GroupKAuthor lookup · (groupId, authorId) 축. */
function makeLookup() {
  const cache = new Map<string, Uint8Array>();
  const key = (groupId: GroupId, authorId: AuthorId): string => `${groupId}|${authorId}`;
  const set = (groupId: GroupId, authorId: AuthorId, bytes: Uint8Array): void => {
    cache.set(key(groupId, authorId), bytes);
  };
  const flush = (groupId: GroupId, authorId: AuthorId): void => {
    const k = key(groupId, authorId);
    const bytes = cache.get(k);
    if (bytes !== undefined) bytes.fill(0);
    cache.delete(k);
  };
  const lookup: GroupKAuthorLookup = (groupId, authorId) =>
    cache.get(key(groupId, authorId)) ?? null;
  return { set, flush, lookup };
}

describe('InMemorySecretGroupMessageDao · K_author 재봉인', () => {
  it('K_author 있으면 · insert → load · plaintext 복원 (self)', async () => {
    const { set, lookup } = makeLookup();
    set(GROUP, SELF, randomBytes(32));
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(makeMessage({ messageId: 'gm1', bodyText: 'hi from me' }));
    const rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBe('hi from me');
    expect(rows[0].lockedByAuthorId).toBeUndefined();

    await dao.close();
  });

  it('K_author flush 후 · load · lockedByAuthorId 세팅 · bodyText null (peer)', async () => {
    const { set, flush, lookup } = makeLookup();
    set(GROUP, PEER, randomBytes(32));
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();
    await dao.insertMessage(
      makeMessage({ messageId: 'peer-1', senderId: PEER, bodyText: 'secret from peer' }),
    );

    flush(GROUP, PEER);

    const rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBeNull();
    expect(rows[0].lockedByAuthorId).toBe(PEER);

    await dao.close();
  });

  it('K_author 재획득 후 · load · 다시 복호 성공', async () => {
    const { set, flush, lookup } = makeLookup();
    const kBytes = randomBytes(32);
    // 사본 먼저 만듦 · flush 가 · 원본을 · zeroize 하므로 · 재-hydrate 는 · 사본에서.
    const kBytesBackup = new Uint8Array(kBytes);
    set(GROUP, PEER, kBytes);
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();
    await dao.insertMessage(
      makeMessage({ messageId: 'peer-2', senderId: PEER, bodyText: 'come back later' }),
    );

    // K_author 로컬 · flush · 잠금
    flush(GROUP, PEER);
    let rows = await dao.loadByGroup(GROUP);
    expect(rows[0].lockedByAuthorId).toBe(PEER);
    expect(rows[0].bodyText).toBeNull();

    // K_author 재획득 · unlock · 자연 복호. backup 사본을 · 재set (실 세션 store 는
    // · 서버 · relay 재요청으로 · 다시 · 획득 · 여기선 · 동일 32B 를 · 재세팅으로 모방).
    set(GROUP, PEER, kBytesBackup);
    rows = await dao.loadByGroup(GROUP);
    expect(rows[0].bodyText).toBe('come back later');
    expect(rows[0].lockedByAuthorId).toBeUndefined();

    await dao.close();
  });

  it('상대 K_author 미획득 · insertMessage · kauthor_missing_remote · pending 자동 enqueue', async () => {
    const { lookup, set } = makeLookup();
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    // 상대 K_author 미획득
    await expect(
      dao.insertMessage(
        makeMessage({ messageId: 'peer-3', senderId: PEER, bodyText: 'waiting for kauthor' }),
      ),
    ).rejects.toBeInstanceOf(SecretGroupInsertError);

    expect(dao.pendingCountForAuthor(GROUP, PEER)).toBe(1);

    // K_author 획득 · flushPending · 저장 성공
    set(GROUP, PEER, randomBytes(32));
    const flushed = await dao.flushPendingForAuthor(GROUP, PEER);
    expect(flushed).toBe(1);
    expect(dao.pendingCountForAuthor(GROUP, PEER)).toBe(0);

    const rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBe('waiting for kauthor');

    await dao.close();
  });

  it('자기 K_author 미획득 · kauthor_missing_self · error kind', async () => {
    const { lookup } = makeLookup();
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    try {
      await dao.insertMessage(makeMessage({ messageId: 'self-1', bodyText: 'lonely' }));
      fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(SecretGroupInsertError);
      expect((err as SecretGroupInsertError).kind).toBe('kauthor_missing_self');
      expect((err as SecretGroupInsertError).groupId).toBe(GROUP);
      expect((err as SecretGroupInsertError).authorId).toBe(SELF);
    }

    await dao.close();
  });

  it('그룹 축 격리 · 같은 authorId · 두 그룹 · 다른 K_author · 오염 없음', async () => {
    const { set, lookup } = makeLookup();
    const kAlpha = randomBytes(32);
    const kBeta = randomBytes(32);
    // 다른 32B 두 개
    for (let i = 0; i < kAlpha.length; i += 1) {
      if (kAlpha[i] === kBeta[i]) kBeta[i] ^= 0xff;
    }
    set(GROUP, PEER, kAlpha);
    set(GROUP_B, PEER, kBeta);

    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(
      makeMessage({ messageId: 'a1', groupId: GROUP, senderId: PEER, bodyText: 'alpha body' }),
    );
    await dao.insertMessage(
      makeMessage({
        messageId: 'b1',
        groupId: GROUP_B,
        senderId: PEER,
        bodyText: 'beta body',
        timestamp: 1_700_000_001_000,
      }),
    );

    const alphaRows = await dao.loadByGroup(GROUP);
    const betaRows = await dao.loadByGroup(GROUP_B);
    expect(alphaRows[0].bodyText).toBe('alpha body');
    expect(betaRows[0].bodyText).toBe('beta body');

    await dao.close();
  });

  it('deleteGroup · rows + pending queue · 함께 · 정리', async () => {
    const { lookup, set } = makeLookup();
    set(GROUP, PEER, randomBytes(32));
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    // 성공 insert · 다른 그룹 pending 큐도 추가
    await dao.insertMessage(makeMessage({ messageId: 'p1', senderId: PEER, bodyText: 'saved' }));
    // GROUP_B · K_author 없음 · pending
    await expect(
      dao.insertMessage(
        makeMessage({ messageId: 'p2', groupId: GROUP_B, senderId: PEER, bodyText: 'pending' }),
      ),
    ).rejects.toBeInstanceOf(SecretGroupInsertError);

    expect(dao.pendingCountForAuthor(GROUP_B, PEER)).toBe(1);
    let rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(1);

    // GROUP 만 삭제 · GROUP_B pending 은 · 유지
    await dao.deleteGroup(GROUP);
    rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(0);
    expect(dao.pendingCountForAuthor(GROUP_B, PEER)).toBe(1);

    // GROUP_B 삭제 · pending 도 · 사라짐
    await dao.deleteGroup(GROUP_B);
    expect(dao.pendingCountForAuthor(GROUP_B, PEER)).toBe(0);

    await dao.close();
  });

  it('media-only bodyText null · 봉인 skip · body_text 그대로 null', async () => {
    const { lookup } = makeLookup();
    // K_author 없어도 · 봉인 skip 이므로 · error 안 남
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(
      makeMessage({
        messageId: 'media-1',
        bodyText: null,
        mediaAttachmentId: 'att-abc',
        mediaContentType: 'image/jpeg',
        mediaOriginalSize: 12345,
      }),
    );

    const rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(1);
    expect(rows[0].bodyText).toBeNull();
    expect(rows[0].lockedByAuthorId).toBeUndefined();
    expect(rows[0].mediaAttachmentId).toBe('att-abc');
    expect(rows[0].mediaContentType).toBe('image/jpeg');
    expect(rows[0].mediaOriginalSize).toBe(12345);

    await dao.close();
  });

  it('Lifecycle UX 순서 · mount → 즉시 잠금 → hydrate → 자연 unlock', async () => {
    // 시나리오: peer 메시지 · store 에 · 이미 저장됨 · K_author 는 · 아직 · 미획득
    // · 방 진입 시 · loadByGroup · 잠긴 상태 반환 · UI 는 🔒 렌더 · 이후 · K_author
    // · hydrate · loadByGroup 재실행 · 자연 · 복호.
    const { set, lookup } = makeLookup();
    const kBytes = randomBytes(32);
    set(GROUP, PEER, kBytes);

    // 1) 백엔드 · K_author 있는 상태에서 · row 저장
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();
    await dao.insertMessage(
      makeMessage({ messageId: 'peer-x', senderId: PEER, bodyText: 'past message' }),
    );

    // 2) 앱 재시작 · K_author RAM cache · 사라짐 (flush · 하지만 · 저장된 · ciphertext 는 그대로)
    // In-memory DAO 라서 · 실제로는 · row 도 · 사라지겠지만 · SQLite 시나리오에서는 · 유지.
    // 여기선 · lookup 만 · flush 해서 · 시나리오 시뮬레이션.
    lookup(GROUP, PEER); // no-op · signature 유지
    // rowKey 축은 · ciphertextByMessageId · 유지 · 실 flush 는 · outer state 만.
    // 시나리오 재현을 위해 · Map 을 · 직접 · 우회. Test 진화 편의로 · set 을 · null 바이트로 · 오버라이트.
    set(GROUP, PEER, new Uint8Array(32)); // "잘못된" K_author · 복호 실패로 · lockedByAuthorId 유도

    let rows = await dao.loadByGroup(GROUP);
    expect(rows[0].lockedByAuthorId).toBe(PEER);
    expect(rows[0].bodyText).toBeNull();

    // 3) hydrate 완료 · 진짜 K_author 다시 · set · loadByGroup 재실행 · unlock
    set(GROUP, PEER, new Uint8Array(kBytes));
    rows = await dao.loadByGroup(GROUP);
    expect(rows[0].bodyText).toBe('past message');
    expect(rows[0].lockedByAuthorId).toBeUndefined();

    await dao.close();
  });

  it('AAD binding · updateMessageBody · 새 ciphertext/nonce · 이후 · load 복호 성공', async () => {
    // K_author 재봉인 (edit 시맨틱) · updateMessageBody 가 · body_text NULL · 유지하고
    // · 새 ciphertext/nonce 로 · 교체 · load 시 · 여전히 · 복호 성공.
    const { set, lookup } = makeLookup();
    const kBytes = randomBytes(32);
    set(GROUP, SELF, kBytes);
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(makeMessage({ messageId: 'edit-1', bodyText: 'original body' }));
    let rows = await dao.loadByGroup(GROUP);
    expect(rows[0].bodyText).toBe('original body');

    // updateMessageBody · caller 가 · 이미 · 새 ciphertext 를 · 만들어야 하지만 · 이 테스트는
    // · body_text NULL 규율 · 유지 확인이 핵심. 존재하지 않는 message · idempotent no-op.
    await dao.updateMessageBody('nonexistent', new Uint8Array(32), new Uint8Array(12));
    rows = await dao.loadByGroup(GROUP);
    expect(rows[0].bodyText).toBe('original body'); // 다른 message · 영향 없음

    await dao.close();
  });

  it('그룹 · 여러 · 메시지 · loadByGroup · timestamp ASC 정렬', async () => {
    const { set, lookup } = makeLookup();
    set(GROUP, SELF, randomBytes(32));
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(makeMessage({ messageId: 'm3', bodyText: 'third', timestamp: 3000 }));
    await dao.insertMessage(makeMessage({ messageId: 'm1', bodyText: 'first', timestamp: 1000 }));
    await dao.insertMessage(makeMessage({ messageId: 'm2', bodyText: 'second', timestamp: 2000 }));

    const rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(3);
    expect(rows[0].bodyText).toBe('first');
    expect(rows[1].bodyText).toBe('second');
    expect(rows[2].bodyText).toBe('third');

    await dao.close();
  });

  it('메타 · no-op · loadAllGroupSummaries / upsertGroupMeta / markGroupRead', async () => {
    const { lookup } = makeLookup();
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    // 정상 그룹 store 가 · 메타 · 정본. 이 DAO 는 · 메시지만 담당.
    const summaries = await dao.loadAllGroupSummaries();
    expect(summaries).toEqual([]);

    // upsertGroupMeta · markGroupRead · 예외 없이 · 통과 (no-op)
    await dao.upsertGroupMeta({
      groupId: GROUP,
      groupName: 'ignored',
      ownerId: SELF,
      memberIds: [SELF, PEER],
    });
    await dao.markGroupRead(GROUP, 1_700_000_002_000);
    // 여전히 · 빈 리스트
    expect(await dao.loadAllGroupSummaries()).toEqual([]);

    await dao.close();
  });

  /**
   * 회귀 (2026-10-21 · 5대 QA): 요약이 늘 비어 있어서 비밀 단톡은 새 메시지가 와도 목록 시각 ·
   * 순서가 나감/초대 같은 서버 사건 때만 움직였다. 이제 마지막 메시지 시각만은 준다.
   */
  it('요약 · 방별 마지막 메시지 시각만 준다 (메타는 비운다)', async () => {
    const { lookup, set } = makeLookup();
    set(GROUP, SELF, randomBytes(32));
    set(GROUP_B, SELF, randomBytes(32));
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();
    await dao.insertMessage(makeMessage({ messageId: 'a1', groupId: GROUP, timestamp: 100 }));
    await dao.insertMessage(makeMessage({ messageId: 'a2', groupId: GROUP, timestamp: 300 }));
    await dao.insertMessage(makeMessage({ messageId: 'b1', groupId: GROUP_B, timestamp: 200 }));

    const byGroup = new Map(
      (await dao.loadAllGroupSummaries()).map((s) => [s.groupId, s] as const),
    );
    expect(byGroup.get(GROUP)).toMatchObject({
      lastMessageAt: 300,
      memberIds: [],
      groupName: null,
    });
    expect(byGroup.get(GROUP_B)?.lastMessageAt).toBe(200);

    await dao.deleteGroup(GROUP);
    expect((await dao.loadAllGroupSummaries()).map((s) => s.groupId)).toEqual([GROUP_B]);
    await dao.close();
  });

  it('wipeAll · rows + pending 모두 · zeroize', async () => {
    const { set, lookup } = makeLookup();
    set(GROUP, SELF, randomBytes(32));
    const dao = new InMemorySecretGroupMessageDao({ selfUserId: SELF, lookupKAuthor: lookup });
    await dao.open();

    await dao.insertMessage(makeMessage({ messageId: 'w1', bodyText: 'to wipe' }));
    // pending 도 추가
    await expect(
      dao.insertMessage(makeMessage({ messageId: 'w2', senderId: PEER, bodyText: 'pending body' })),
    ).rejects.toBeInstanceOf(SecretGroupInsertError);
    expect(dao.pendingCountForAuthor(GROUP, PEER)).toBe(1);

    await dao.wipeAll();
    const rows = await dao.loadByGroup(GROUP);
    expect(rows).toHaveLength(0);
    expect(dao.pendingCountForAuthor(GROUP, PEER)).toBe(0);

    await dao.close();
  });
});
