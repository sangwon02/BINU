/**
 * 저장된 초기화 코드 읽기 — v1 하이픈 형식 정규화 (2026-09-09).
 *
 * v1 은 앱이 만든 코드를 `ABCDE-23456` 처럼 **표시용 하이픈**과 함께 저장했다. 그런데
 * verifier 는 하이픈을 걷어낸 형태로 계산된다. v2 검증기(`validateResetCode`)가 하이픈을
 * 거부하게 되면서, 사용자가 저장해 둔 자기 코드를 [입력란에 넣기] 로 채워도 제출이
 * 막혔다 — 반대로 `submitReplace` 는 문자열 비교라 하이픈을 쳐야 통과했다. 한쪽은 빼야
 * 하고 한쪽은 넣어야 하는 상태였다(코드리뷰 지적).
 *
 * 읽는 지점에서 한 번 정규화해 두 경로가 같은 값을 보게 한다.
 */

const mockStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockStore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockStore.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockStore.delete(k);
  },
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'afterFirstUnlockThisDeviceOnly',
}));

// eslint-disable-next-line import/first
import { getStoredResetCode } from '@/features/module/option-b/reset-code-store';

const KEY = 'binu.module.reset.code.v1';
const PUB_HEX = 'ab'.repeat(32);

describe('getStoredResetCode · v1 하이픈 정규화', () => {
  beforeEach(() => {
    mockStore.clear();
  });

  it('v1 하이픈 코드는 하이픈을 걷어내고 돌려준다', async () => {
    mockStore.set(KEY, JSON.stringify({ code: 'ABCDE-23456', moduleIdentityPubHex: PUB_HEX }));

    const got = await getStoredResetCode();

    expect(got?.code).toBe('ABCDE23456');
  });

  it('v2 사용자 지정 코드는 그대로 둔다', async () => {
    // 검증기가 영숫자만 통과시키므로 정규화가 값을 바꿔선 안 된다.
    mockStore.set(KEY, JSON.stringify({ code: 'myPass123', moduleIdentityPubHex: PUB_HEX }));

    const got = await getStoredResetCode();

    expect(got?.code).toBe('myPass123');
  });

  it('저장된 값이 없으면 null', async () => {
    expect(await getStoredResetCode()).toBeNull();
  });

  it('깨진 JSON 은 null (예외를 밖으로 내지 않는다)', async () => {
    mockStore.set(KEY, '{ not json');

    expect(await getStoredResetCode()).toBeNull();
  });
});
