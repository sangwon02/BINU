/**
 * mock 모듈 클라이언트는 **빈 username 으로 만들어지면 안 된다.**
 *
 * ⚠️ 회귀 방어 (2026-08-16 실측 재현):
 * mock 의 K_seal 은 `binu.optionb.mock.kseal.{selfUserId}` 에 저장된다. auth hydrate
 * 가 끝나기 전에는 username 이 `''` 인데, `?? 'default'` 는 nullish 만 보므로 빈
 * 문자열을 못 걸러낸다. 그래서 `…kseal.` 이라는 별개 네임스페이스로 K_seal 이
 * 만들어지고, 나중에 로그인된 username 으로 클라이언트가 다시 만들어지면 K_seal 이
 * 달라진다. 그 키로 비밀 vault(SQLCipher)를 열려다 HMAC 불일치가 나면 self-heal 이
 * `binu-secret-sessions.db` 를 **통째로 삭제**하고, 그 안의 Signal 세션이 전부
 * 사라져 상대 메시지가 전부 `one_to_one.ek_pub required for X3DH respond` 로
 * 버려진다. 화면에는 아무것도 안 뜬다.
 *
 * device 축 키로 바꾸는 회피는 쓰지 않는다 — 한 기기에서 계정을 바꾸면 앞 계정의
 * vault 가 열려 버린다. 계정 분리를 지키고 호출 시점을 늦추는 쪽이 맞다.
 */

import { useAuthStore } from '@/store/auth-store';
import {
  __resetSecretModuleProvider,
  getSecretModuleClient,
} from '@/features/module/option-b/secret-module-provider';

beforeEach(() => {
  __resetSecretModuleProvider();
  useAuthStore.setState({ username: '', nickname: '', handle: '', token: null });
});

afterEach(() => {
  __resetSecretModuleProvider();
});

describe('getSecretModuleClient · username 스코프', () => {
  it('username 이 비면 만들지 않고 던진다 — 조용히 다른 K_seal 을 만들지 않는다', () => {
    expect(() => getSecretModuleClient()).toThrow(/빈 username/);
  });

  it('공백뿐인 username 도 비어 있는 것으로 본다', () => {
    useAuthStore.setState({ username: '   ' });
    expect(() => getSecretModuleClient()).toThrow(/빈 username/);
  });

  it('던진 뒤에도 캐시가 오염되지 않는다 — 이후 정상 username 으로 만들어진다', () => {
    expect(() => getSecretModuleClient()).toThrow();

    useAuthStore.setState({ username: 'uxe99po2s1p6x' });
    const client = getSecretModuleClient();
    expect(client).not.toBeNull();
    // 같은 인스턴스가 재사용된다(캐시).
    expect(getSecretModuleClient()).toBe(client);
  });
});
