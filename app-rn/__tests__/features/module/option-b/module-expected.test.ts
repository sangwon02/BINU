/**
 * 모듈 스캔 게이트(`moduleExpected`)의 판정을 검증한다.
 *
 * 대부분의 사용자는 모듈 없이 일반 채팅만 쓰므로, 모듈을 등록한 사용자에게만 스캔·재시도
 * 루프를 돌린다. 판정 근거는 이 폰의 신뢰 앵커, 없으면 서버에 이 계정 이름으로 올라간
 * 모듈 공개키다 — 로그아웃은 앵커를 지우지만 서버 기록은 남아 재로그인 때 복구된다.
 */
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
}));

const mockFetchOwn = jest.fn<Promise<Uint8Array | null>, [string]>();
jest.mock('@/features/module/option-b/module-identity-api', () => ({
  ...jest.requireActual('@/features/module/option-b/module-identity-api'),
  fetchOwnModuleIdentityPub: (userId: string) => mockFetchOwn(userId),
}));

// eslint-disable-next-line import/first -- jest.mock 팩토리가 위에 와야 mock 으로 로드된다
import { bytesToHex } from '@noble/ciphers/utils.js';
// eslint-disable-next-line import/first
import { RealSecretModuleClient } from '@/features/module/option-b/real-secret-module-client';
// eslint-disable-next-line import/first
import { resolveModuleExpected } from '@/features/module/option-b/use-secret-module-bootstrap';

const SERVER_PUB = new Uint8Array(32).fill(0x5a);

function accountPubOf(client: RealSecretModuleClient): Uint8Array | null {
  return (client as unknown as { accountModuleIdentityPub: Uint8Array | null })
    .accountModuleIdentityPub;
}

describe('resolveModuleExpected · 모듈을 찾아야 하는 사용자인가', () => {
  beforeEach(() => {
    mockStore.clear();
    mockFetchOwn.mockReset();
  });

  it('모듈을 등록한 적이 없으면(앵커 없음 · 서버 404) 찾지 않는다', async () => {
    mockFetchOwn.mockResolvedValue(null);
    const client = new RealSecretModuleClient('alice');
    await expect(resolveModuleExpected(client, 'alice')).resolves.toEqual({
      expected: false,
      retryable: false,
    });
    expect(mockFetchOwn).toHaveBeenCalledWith('alice');
  });

  it('이 폰에 신뢰 앵커가 있으면 서버에 묻지 않고 찾는다', async () => {
    mockStore.set('binu.module.identity_pub.trusted.v1', bytesToHex(SERVER_PUB));
    const client = new RealSecretModuleClient('alice');
    await expect(resolveModuleExpected(client, 'alice')).resolves.toEqual({
      expected: true,
      retryable: false,
    });
    expect(mockFetchOwn).not.toHaveBeenCalled();
  });

  it('로그아웃으로 앵커가 지워졌어도 서버에 이 계정의 모듈이 있으면 찾고, 그 키를 대조용으로 넘긴다', async () => {
    mockFetchOwn.mockResolvedValue(SERVER_PUB);
    const client = new RealSecretModuleClient('alice');
    await expect(resolveModuleExpected(client, 'alice')).resolves.toEqual({
      expected: true,
      retryable: false,
    });
    expect(accountPubOf(client)).toEqual(SERVER_PUB);
  });

  it('서버 확인이 네트워크 오류면 이번엔 찾지 않고 나중에 다시 묻는다', async () => {
    mockFetchOwn.mockRejectedValue(new Error('network down'));
    const client = new RealSecretModuleClient('alice');
    await expect(resolveModuleExpected(client, 'alice')).resolves.toEqual({
      expected: false,
      retryable: true,
    });
  });
});
