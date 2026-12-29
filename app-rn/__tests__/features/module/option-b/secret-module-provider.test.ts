/**
 * SecretModuleProvider · 팩토리 · unit tests — 앱은 언제나 실 BLE 클라이언트다 (2026-11-12 목업 삭제).
 */

import {
  __resetSecretModuleProvider,
  getSecretModuleClient,
} from '@/features/module/option-b/secret-module-provider';
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
import { useAuthStore } from '@/store/auth-store';

beforeEach(() => {
  __resetSecretModuleProvider();
  useAuthStore.setState({ username: 'alice' });
});

describe('getSecretModuleClient', () => {
  it('returns same instance on repeated calls', () => {
    const a = getSecretModuleClient();
    const b = getSecretModuleClient();
    expect(a).toBe(b);
  });

  it('언제나 실 BLE 클라이언트 — 모듈이 붙기 전에는 ready 가 아니다', () => {
    const client = getSecretModuleClient();
    expect(client).toBeInstanceOf(RealSecretModuleClient);
    expect(client.status()).not.toBe('ready');
  });

  it('reset provider · yields fresh instance', () => {
    const a = getSecretModuleClient();
    __resetSecretModuleProvider();
    const b = getSecretModuleClient();
    expect(a).not.toBe(b);
  });

  it('빈 username 으로는 만들지 않는다', () => {
    useAuthStore.setState({ username: '' });
    expect(() => getSecretModuleClient()).toThrow();
  });
});
