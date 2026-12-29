/**
 * SPK 업로드 자가복구 — 서버 identity 와 서명이 어긋나면 스스로 고친다 (2026-09-08).
 *
 * ## 배경
 *
 * 한 계정을 여러 기기에서 쓰면 서버의 identity 가 다른 기기 것으로 바뀔 수 있다. 이
 * 기기는 자기 identity 를 이미 등록했다고 여겨 재등록을 건너뛴 채 **옛 키로 서명한**
 * SPK 를 올린다. 서버는 이제 그 업로드를 400 으로 거절한다.
 *
 * 거절만 하면 사용자는 로그아웃/재로그인을 해야 풀린다. 그래서 400 을 만나면 identity 를
 * 먼저 맞추고 한 번 다시 올린다.
 *
 * ## 여기서 못 박는 것
 *
 * 재시도는 **한 번뿐**이고, **이 사유일 때만** 돈다. identity 재등록은 identity 가 실제로
 * 바뀌면 서버의 prekey 를 cascade 삭제하므로, 아무 400 에나 돌리면 멀쩡한 번들을 날린다.
 */

import { ApiRequestError } from '@/api/client';
import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import { InMemoryPrekeyStore } from '@/crypto/normal/prekeys';

const mockUploadPrekeys = jest.fn();

jest.mock('@/features/crypto/prekey-api', () => {
  // 실제 모듈을 그대로 쓰고 업로드만 스텁한다 — 판별(`isSignedPrekeyIdentityMismatch`)을
  // 흉내내면 서버와의 계약이 테스트에서만 맞는 상태가 된다.
  const actual = jest.requireActual<typeof import('@/features/crypto/prekey-api')>(
    '@/features/crypto/prekey-api',
  );
  return {
    ...actual,
    uploadPrekeys: (...args: unknown[]) => mockUploadPrekeys(...args),
  };
});

// eslint-disable-next-line import/first
import { initializeInitialPrekeys } from '@/features/crypto/prekey-lifecycle';

const MISMATCH = new ApiRequestError(
  400,
  'signed prekey signature does not verify against the registered identity',
);

async function config(repairIdentity?: () => Promise<void>) {
  return {
    identityProvider: await MockIdentityKeyProvider.generate(),
    store: new InMemoryPrekeyStore(),
    now: () => 1_700_000_000_000,
    ...(repairIdentity !== undefined ? { repairIdentity } : {}),
  };
}

describe('SPK 업로드 · identity 자가복구', () => {
  beforeEach(() => {
    mockUploadPrekeys.mockReset();
  });

  it('identity 불일치 400 이면 재등록 후 한 번 다시 올린다', async () => {
    const repair = jest.fn(async () => {});
    mockUploadPrekeys.mockRejectedValueOnce(MISMATCH).mockResolvedValueOnce({ ok: true });

    await initializeInitialPrekeys(await config(repair));

    expect(repair).toHaveBeenCalledTimes(1);
    expect(mockUploadPrekeys).toHaveBeenCalledTimes(2);
  });

  it('재시도도 실패하면 그대로 던진다 (루프 금지)', async () => {
    const repair = jest.fn(async () => {});
    mockUploadPrekeys.mockRejectedValue(MISMATCH);

    await expect(initializeInitialPrekeys(await config(repair))).rejects.toThrow(ApiRequestError);

    // 복구는 한 번만 — 재등록은 서버 prekey 를 지우므로 반복하면 번들 공백만 커진다.
    expect(repair).toHaveBeenCalledTimes(1);
    expect(mockUploadPrekeys).toHaveBeenCalledTimes(2);
  });

  it('다른 사유의 400 에는 재등록하지 않는다', async () => {
    const repair = jest.fn(async () => {});
    mockUploadPrekeys.mockRejectedValue(new ApiRequestError(400, 'malformed key_id'));

    await expect(initializeInitialPrekeys(await config(repair))).rejects.toThrow(ApiRequestError);

    expect(repair).not.toHaveBeenCalled();
    expect(mockUploadPrekeys).toHaveBeenCalledTimes(1);
  });

  it('복구 콜백이 없으면 오류를 그대로 올린다', async () => {
    mockUploadPrekeys.mockRejectedValue(MISMATCH);

    await expect(initializeInitialPrekeys(await config())).rejects.toThrow(ApiRequestError);

    expect(mockUploadPrekeys).toHaveBeenCalledTimes(1);
  });
});
