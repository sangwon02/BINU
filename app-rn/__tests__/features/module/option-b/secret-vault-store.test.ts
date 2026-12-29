/**
 * SecretVaultStore · unit tests. 실제 SQLCipher · 안 여는 · fake opener 로 · 계
 * 약만 검증.
 */

import type { PrekeyStore } from '@/crypto/normal/prekeys';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';

import { deriveAllVaultKeys } from '@/features/module/option-b/k-seal-vault';
import type {
  OpenedSecretVault,
  SecretVaultOpener,
} from '@/features/module/option-b/secret-vault-opener';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';

const K_SEAL = new Uint8Array(32).fill(0x77);

function makeFakeOpener(): {
  opener: SecretVaultOpener;
  closeCalls: number;
} {
  let closeCalls = 0;
  const opener: SecretVaultOpener = async (_keys) => {
    const sessionStore = {
      loadSession: jest.fn(),
      saveSession: jest.fn(),
      deleteSession: jest.fn(),
      loadSenderChain: jest.fn(),
      saveSenderChain: jest.fn(),
      deleteSenderChain: jest.fn(),
      clear: jest.fn(),
    } as unknown as SessionStore;
    const prekeyStore: PrekeyStore = new InMemoryPrekeyStore();
    const opened: OpenedSecretVault = {
      sessionStore,
      prekeyStore,
      async close(): Promise<void> {
        closeCalls++;
      },
    };
    return opened;
  };
  return {
    opener,
    get closeCalls() {
      return closeCalls;
    },
  } as { opener: SecretVaultOpener; closeCalls: number };
}

beforeEach(async () => {
  await useSecretVaultStore.getState().close();
});

describe('SecretVaultStore · initial state', () => {
  it('starts closed · no stores · no error', () => {
    const s = useSecretVaultStore.getState();
    expect(s.phase).toBe('closed');
    expect(s.sessionStore).toBeNull();
    expect(s.prekeyStore).toBeNull();
    expect(s.error).toBeNull();
  });
});

describe('SecretVaultStore · open', () => {
  it('open (fake opener) · phase → opening → open · stores published', async () => {
    const { opener } = makeFakeOpener();
    const vaultKeys = deriveAllVaultKeys(K_SEAL);
    const result = await useSecretVaultStore.getState().open(vaultKeys, opener);
    const s = useSecretVaultStore.getState();
    expect(s.phase).toBe('open');
    expect(s.sessionStore).toBe(result.sessionStore);
    expect(s.prekeyStore).toBe(result.prekeyStore);
    expect(s.error).toBeNull();
  });

  it('idempotent · repeated open · returns same stores · no re-invoke of opener', async () => {
    const opener = jest.fn(async () => ({
      sessionStore: {} as SessionStore,
      prekeyStore: new InMemoryPrekeyStore(),
      close: async () => undefined,
    }));
    const vaultKeys = deriveAllVaultKeys(K_SEAL);
    const first = await useSecretVaultStore.getState().open(vaultKeys, opener);
    const second = await useSecretVaultStore.getState().open(vaultKeys, opener);
    expect(opener).toHaveBeenCalledTimes(1);
    expect(second.sessionStore).toBe(first.sessionStore);
    expect(second.prekeyStore).toBe(first.prekeyStore);
  });

  it('propagates opener error · phase = error', async () => {
    const opener: SecretVaultOpener = async () => {
      throw new Error('SQLCipher not available');
    };
    const vaultKeys = deriveAllVaultKeys(K_SEAL);
    await expect(useSecretVaultStore.getState().open(vaultKeys, opener)).rejects.toThrow(
      /SQLCipher not available/,
    );
    const s = useSecretVaultStore.getState();
    expect(s.phase).toBe('error');
    expect(s.error).toMatch(/SQLCipher/);
    expect(s.sessionStore).toBeNull();
  });
});

describe('SecretVaultStore · close', () => {
  it('invokes opener close · resets state', async () => {
    let closeCalls = 0;
    const opener: SecretVaultOpener = async () => ({
      sessionStore: {} as SessionStore,
      prekeyStore: new InMemoryPrekeyStore(),
      async close(): Promise<void> {
        closeCalls++;
      },
    });
    const vaultKeys = deriveAllVaultKeys(K_SEAL);
    await useSecretVaultStore.getState().open(vaultKeys, opener);
    await useSecretVaultStore.getState().close();
    expect(closeCalls).toBe(1);
    const s = useSecretVaultStore.getState();
    expect(s.phase).toBe('closed');
    expect(s.sessionStore).toBeNull();
    expect(s.prekeyStore).toBeNull();
  });

  it('is idempotent · close on already closed · noop', async () => {
    await expect(useSecretVaultStore.getState().close()).resolves.toBeUndefined();
    expect(useSecretVaultStore.getState().phase).toBe('closed');
  });
});

describe('SecretVaultStore · clearError', () => {
  it('moves error → closed', async () => {
    const opener: SecretVaultOpener = async () => {
      throw new Error('boom');
    };
    const vaultKeys = deriveAllVaultKeys(K_SEAL);
    await expect(useSecretVaultStore.getState().open(vaultKeys, opener)).rejects.toThrow();
    expect(useSecretVaultStore.getState().phase).toBe('error');
    useSecretVaultStore.getState().clearError();
    expect(useSecretVaultStore.getState().phase).toBe('closed');
    expect(useSecretVaultStore.getState().error).toBeNull();
  });
});
