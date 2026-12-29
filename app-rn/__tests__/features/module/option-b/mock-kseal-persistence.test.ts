/**
 * mock 모듈의 K_seal 은 **일시적 오류로 새로 만들어지면 안 된다.**
 *
 * ⚠️ 회귀 방어 (2026-08-16):
 * 예전 코드는 `SecureStore.getItemAsync` 가 던지면 catch 에서 그냥 흘려보내 새 랜덤
 * K_seal 을 만들고 `setItemAsync` 로 **저장본까지 덮어썼다.** 주석은 "세션 한정으로
 * 동작" 이라고 했지만 실제로는 영구 파괴였다 — 그 순간 옛 K_seal 이 사라지고, 그
 * 키로 봉인돼 있던 비밀 vault(SQLCipher)가 영영 안 열린다. self-heal 이 vault 파일을
 * 지우면 그 안의 Signal 세션이 전부 사라지고, 상대가 보낸 메시지는 전부
 * `one_to_one.ek_pub required for X3DH respond` 로 버려진다.
 *
 * 읽기 실패는 "값이 없다" 와 다르다. 값이 정말 없을 때만 새로 만든다.
 */

import * as SecureStore from 'expo-secure-store';

import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';

const KEY = 'binu.optionb.mock.kseal.alice';

function makeClient() {
  return createMockSecretModuleClient({ autoConnect: true, selfUserId: 'alice' });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('mock K_seal 보존', () => {
  it('저장본이 있으면 그대로 쓴다 — 재시작해도 같은 값', async () => {
    const stored = 'ab'.repeat(32); // 64 hex chars
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(stored);
    const setSpy = jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValue(undefined);

    const a = await makeClient().getKSeal();
    const b = await makeClient().getKSeal();

    expect(Buffer.from(a.bytes).toString('hex')).toBe(stored);
    expect(Buffer.from(b.bytes).toString('hex')).toBe(stored);
    // 이미 있는데 덮어쓰지 않는다.
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('읽기가 실패하면 던진다 — 새 K_seal 을 만들지도, 저장본을 덮어쓰지도 않는다', async () => {
    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValue(new Error('keystore busy'));
    const setSpy = jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValue(undefined);

    await expect(makeClient().getKSeal()).rejects.toThrow(/K_seal 읽기 실패/);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('저장본이 정말 없을 때만 새로 만든다 (최초 1회)', async () => {
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(null);
    const setSpy = jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValue(undefined);

    const k = await makeClient().getKSeal();

    expect(k.bytes).toHaveLength(32);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0]?.[0]).toBe(KEY);
  });

  it('저장이 실패하면 던진다 — 보존 안 되는 키로 vault 를 열지 않는다', async () => {
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(null);
    jest.spyOn(SecureStore, 'setItemAsync').mockRejectedValue(new Error('disk full'));

    await expect(makeClient().getKSeal()).rejects.toThrow(/K_seal 저장 실패/);
  });

  it('길이가 깨진 저장본은 없는 것으로 보고 새로 만든다', async () => {
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue('deadbeef');
    const setSpy = jest.spyOn(SecureStore, 'setItemAsync').mockResolvedValue(undefined);

    const k = await makeClient().getKSeal();

    expect(k.bytes).toHaveLength(32);
    expect(setSpy).toHaveBeenCalledTimes(1);
  });
});
