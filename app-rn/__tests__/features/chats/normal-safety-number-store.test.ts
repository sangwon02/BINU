/**
 * NormalSafetyNumberStore · Phase 1 M9 · B4
 *
 * store 계약을 검증한다:
 *   1. loadForConversation · Safety Number + QR payload 계산 · persist
 *   2. markVerified · lastVerifiedAt 세팅 · isVerified 반영
 *   3. invalidate · lastVerifiedAt=null · changedAt 세팅
 *   4. deleteRecord · in-memory + SecureStore 정리
 *   5. identity 변경 감지 · loadForConversation 재실행 시 · 자동 invalidate
 */

// ── expo-secure-store fake: key → value map. persist/read/delete 모두 · 매핑.
// jest.mock factory 는 · 스코프 외부 변수 참조 금지 → 팩토리 안에서 · Map 을
// · 캡슐화하고 · store 접근용 헬퍼(mockSecureStore) 를 · 노출한다.
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key: string) => {
      store.delete(key);
    }),
    AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  };
});

// eslint-disable-next-line @typescript-eslint/no-var-requires
const secureStore: Map<string, string> = (
  require('expo-secure-store') as { __store: Map<string, string> }
).__store;

import { computeQrPayload, computeSafetyNumber } from '@/crypto/normal/safety-number';
import { createNormalSafetyNumberStore } from '@/features/chats/normal-safety-number-store';

const MY_PUB = new Uint8Array(32).fill(0x01);
const THEIR_PUB = new Uint8Array(32).fill(0x02);
const THEIR_PUB_ROTATED = new Uint8Array(32).fill(0x03);
const CONVERSATION_ID = 'peer_user_id_alpha';

beforeEach(() => {
  secureStore.clear();
});

describe('NormalSafetyNumberStore', () => {
  it('loadForConversation computes and persists a record', async () => {
    const store = createNormalSafetyNumberStore();
    const record = await store
      .getState()
      .loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 1_000);

    expect(record.conversationId).toBe(CONVERSATION_ID);
    expect(record.safetyNumber).toBe(computeSafetyNumber(MY_PUB, THEIR_PUB));
    expect(record.qrPayloadB64).toBe(computeQrPayload(MY_PUB, THEIR_PUB));
    expect(record.lastVerifiedAt).toBeNull();
    expect(record.changedAt).toBeNull();

    // in-memory map 에도 · 저장됐는지.
    expect(store.getState().records.get(CONVERSATION_ID)?.safetyNumber).toBe(record.safetyNumber);

    // SecureStore 에도 · persist 됐는지.
    expect(secureStore.size).toBe(1);
  });

  it('markVerified sets lastVerifiedAt · persists', async () => {
    const store = createNormalSafetyNumberStore();
    await store.getState().loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 1_000);
    await store.getState().markVerified(CONVERSATION_ID, 2_000);

    const record = store.getState().records.get(CONVERSATION_ID);
    expect(record?.lastVerifiedAt).toBe(2_000);
    expect(record?.changedAt).toBeNull();

    // Persisted 값도 · 같은지 · 다시 · 새 store 로 · reload 해서 · 검증.
    const store2 = createNormalSafetyNumberStore();
    const reloaded = await store2
      .getState()
      .loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 3_000);
    expect(reloaded.lastVerifiedAt).toBe(2_000);
  });

  it('invalidate resets lastVerifiedAt and sets changedAt', async () => {
    const store = createNormalSafetyNumberStore();
    await store.getState().loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 1_000);
    await store.getState().markVerified(CONVERSATION_ID, 2_000);
    await store.getState().invalidate(CONVERSATION_ID, 3_000);

    const record = store.getState().records.get(CONVERSATION_ID);
    expect(record?.lastVerifiedAt).toBeNull();
    expect(record?.changedAt).toBe(3_000);
  });

  it('deleteRecord removes from memory and SecureStore', async () => {
    const store = createNormalSafetyNumberStore();
    await store.getState().loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 1_000);
    expect(secureStore.size).toBe(1);

    await store.getState().deleteRecord(CONVERSATION_ID);
    expect(store.getState().records.get(CONVERSATION_ID)).toBeUndefined();
    expect(secureStore.size).toBe(0);
  });

  it('detects identity change on reload and auto-invalidates', async () => {
    // 첫 로드 · 사용자 확인 표시.
    const store = createNormalSafetyNumberStore();
    await store.getState().loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 1_000);
    await store.getState().markVerified(CONVERSATION_ID, 2_000);

    // 새 store 로 · reload · 상대 pub 이 회전.
    const store2 = createNormalSafetyNumberStore();
    const record = await store2
      .getState()
      .loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB_ROTATED, 5_000);

    // Safety Number 는 · 새 값.
    expect(record.safetyNumber).toBe(computeSafetyNumber(MY_PUB, THEIR_PUB_ROTATED));
    // 재확인 필요 · lastVerifiedAt 리셋 · changedAt = 5000.
    expect(record.lastVerifiedAt).toBeNull();
    expect(record.changedAt).toBe(5_000);
  });

  it('preserves lastVerifiedAt when nothing changed', async () => {
    const store = createNormalSafetyNumberStore();
    await store.getState().loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 1_000);
    await store.getState().markVerified(CONVERSATION_ID, 2_000);

    const store2 = createNormalSafetyNumberStore();
    const record = await store2
      .getState()
      .loadForConversation(CONVERSATION_ID, MY_PUB, THEIR_PUB, 5_000);

    expect(record.lastVerifiedAt).toBe(2_000);
    expect(record.changedAt).toBeNull();
  });
});
