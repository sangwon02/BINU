/**
 * 모듈 초기화는 방 목록을 남긴다 — 로그아웃은 지운다 (2026-09-09).
 *
 * 초기화가 로그아웃용 정리를 그대로 재사용하면서 방 목록까지 지웠다. 그런데 둘은
 * 위협 모델이 다르다:
 *
 *   로그아웃 — 다음 계정에게 이전 계정의 대화 상대가 보이면 안 된다  → 지운다
 *   초기화   — **같은 사용자**가 자기 모듈을 새로 등록하는 것뿐이다   → 남긴다
 *
 * 지우면 재등록 후 기존 비밀 채팅방이 통째로 사라져, 사용자는 대화가 없어진 것으로
 * 본다. 방 목록은 SecureStore 라 K_seal 회전과 무관하게 살아남으므로, 지우지만
 * 않으면 그대로다(메시지 본문은 암호화 DB 안이라 어차피 사라진다).
 */

import { purgeSecretSignalPersistence } from '@/features/chats/secret-signal-message-store-instance';
import { useSecretPeerConversationsStore } from '@/features/chats/secret-peer-conversations-store';

describe('purgeSecretSignalPersistence · 방 목록 보존', () => {
  let clearAll: jest.SpyInstance;

  beforeEach(() => {
    clearAll = jest
      .spyOn(useSecretPeerConversationsStore.getState(), 'clearAll')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    clearAll.mockRestore();
  });

  it('모듈 초기화(keepConversations) 는 방 목록을 지우지 않는다', async () => {
    await purgeSecretSignalPersistence({ keepConversations: true });

    expect(clearAll).not.toHaveBeenCalled();
  });

  it('로그아웃(기본값) 은 방 목록을 지운다', async () => {
    await purgeSecretSignalPersistence();

    expect(clearAll).toHaveBeenCalledTimes(1);
  });
});
