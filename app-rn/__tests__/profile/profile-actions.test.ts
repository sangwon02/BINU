import { ApiRequestError, type BinaryRequestOptions, type RequestOptions } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useLanguageStore } from '@/features/i18n/language-store';
import {
  changeBioAction,
  changeHandleAction,
  changeNicknameAction,
  checkUsernameAction,
  deleteProfileImageAction,
  getMeAction,
  handleCheckMessage,
  suggestHandleAction,
  uploadProfileImageAction,
  type ProfileClient,
} from '@/features/profile/profile-actions';

/**
 * 프로필 액션 계층 테스트 — Kotlin `MyProfileViewModelTest` + `RemoteProfileRepository`
 * 오류 매핑 등가. RN 은 액션+훅 분리 구조이므로 액션 함수를 직접 검증한다.
 */

type Handler = (
  path: string,
  options?: RequestOptions<unknown> | BinaryRequestOptions<unknown>,
) => Promise<unknown>;

function fakeClient(handlers: Record<string, Handler>): ProfileClient {
  return {
    async request<T>(path: string, options?: RequestOptions<T>): Promise<T> {
      const handler = handlers[path];
      if (!handler) throw new Error(`no handler for ${path}`);
      const raw = await handler(path, options as RequestOptions<unknown>);
      // 실제 apiClient 처럼 schema 가 있으면 parse 를 강제 — 검증 로직도 테스트한다.
      return options?.schema ? options.schema.parse(raw) : (raw as T);
    },
    async upload<T>(path: string, _form: FormData, options?: BinaryRequestOptions<T>): Promise<T> {
      const handler = handlers[path];
      if (!handler) throw new Error(`no upload handler for ${path}`);
      const raw = await handler(path, options as BinaryRequestOptions<unknown>);
      return options?.schema ? options.schema.parse(raw) : (raw as T);
    },
    async uploadFileByUri<T>(
      path: string,
      _uri: string,
      options?: BinaryRequestOptions<T> & { fieldName?: string; mimeType?: string },
    ): Promise<T> {
      const handler = handlers[path];
      if (!handler) throw new Error(`no uploadFileByUri handler for ${path}`);
      const raw = await handler(path, options as BinaryRequestOptions<unknown>);
      return options?.schema ? options.schema.parse(raw) : (raw as T);
    },
  };
}

describe('getMeAction', () => {
  it('validates the /me shape via zod', async () => {
    const client = fakeClient({
      [endpoints.me]: async () => ({
        username: 'alice',
        handle: 'alice',
        nickname: 'Alice',
        bio: 'hello',
        phone: '01012345678',
        profile_image_url: null,
        handle_changed_at: null,
      }),
    });
    const me = await getMeAction({ client });
    expect(me.username).toBe('alice');
    expect(me.handle).toBe('alice');
    expect(me.nickname).toBe('Alice');
    expect(me.bio).toBe('hello');
  });

  it('defaults bio/nickname to empty when server returns nothing', async () => {
    const client = fakeClient({
      // legacy 행: bio/nickname 필드가 아예 없어도 스키마가 default('') 로 채워야 한다.
      [endpoints.me]: async () => ({ username: 'legacy' }),
    });
    const me = await getMeAction({ client });
    expect(me.nickname).toBe('');
    expect(me.bio).toBe('');
  });
});

describe('changeHandleAction', () => {
  it('success returns response with updated handle', async () => {
    let body: unknown;
    const client = fakeClient({
      [endpoints.meHandle]: async (_path, options) => {
        body = (options as RequestOptions<unknown>).body;
        return { handle: 'brand_new', handle_changed_at: '2026-06-29T13:30:00Z' };
      },
    });
    const outcome = await changeHandleAction({ client }, 'brand_new');
    expect(outcome.kind).toBe('success');
    if (outcome.kind === 'success') {
      expect(outcome.response.handle).toBe('brand_new');
    }
    expect(body).toEqual({ handle: 'brand_new' });
  });

  it('maps 409 → conflict', async () => {
    const client = fakeClient({
      [endpoints.meHandle]: async () => {
        throw new ApiRequestError(409, 'handle already taken');
      },
    });
    const outcome = await changeHandleAction({ client }, 'taken');
    expect(outcome.kind).toBe('conflict');
  });

  // 서버 `validate_handle` 원문 — 영어 표시에서는 영문으로 바꾸고, 한국어 표시에서는 그대로 둔다.
  const serverDoubleDot = 'username 은 마침표를 연속으로 사용할 수 없습니다.';

  it('maps 400 → invalid with server detail (영어 표시는 영문으로)', async () => {
    const client = fakeClient({
      [endpoints.meHandle]: async () => {
        throw new ApiRequestError(400, serverDoubleDot);
      },
    });
    const outcome = await changeHandleAction({ client }, 'a..b');
    expect(outcome.kind).toBe('invalid');
    if (outcome.kind === 'invalid') {
      expect(outcome.message).toBe("An ID can't have two periods (.) in a row.");
    }
  });

  it('maps 400 → invalid with server detail (한국어 표시는 서버 원문 그대로)', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const client = fakeClient({
      [endpoints.meHandle]: async () => {
        throw new ApiRequestError(400, serverDoubleDot);
      },
    });
    const outcome = await changeHandleAction({ client }, 'a..b');
    expect(outcome.kind).toBe('invalid');
    if (outcome.kind === 'invalid') {
      expect(outcome.message).toBe(serverDoubleDot);
    }
  });

  it('표에 없는 한국어 서버 문구는 영어 표시에서 기본 문구로 떨어진다', async () => {
    const client = fakeClient({
      [endpoints.meHandle]: async () => {
        throw new ApiRequestError(400, '처음 보는 서버 문구예요.');
      },
    });
    const outcome = await changeHandleAction({ client }, 'a..b');
    expect(outcome.kind === 'invalid' && outcome.message).toBe('Enter a valid ID.');
  });

  it('network failure → failure kind', async () => {
    const client = fakeClient({
      [endpoints.meHandle]: async () => {
        throw new TypeError('Network request failed');
      },
    });
    const outcome = await changeHandleAction({ client }, 'new_handle');
    expect(outcome.kind).toBe('failure');
    if (outcome.kind === 'failure') {
      expect(outcome.message.toLowerCase()).toContain('network');
    }
  });
});

describe('changeNicknameAction', () => {
  it('success updates nickname', async () => {
    const client = fakeClient({
      [endpoints.meNickname]: async () => ({ nickname: '새이름' }),
    });
    const outcome = await changeNicknameAction({ client }, '새이름');
    expect(outcome.kind).toBe('success');
    if (outcome.kind === 'success') {
      expect(outcome.response.nickname).toBe('새이름');
    }
  });

  it('400 → invalid with detail', async () => {
    const client = fakeClient({
      [endpoints.meNickname]: async () => {
        throw new ApiRequestError(400, '닉네임은 최대 30자입니다.');
      },
    });
    const outcome = await changeNicknameAction({ client }, 'a'.repeat(200));
    expect(outcome.kind).toBe('invalid');
  });
});

describe('changeBioAction', () => {
  it('success', async () => {
    const client = fakeClient({
      [endpoints.meBio]: async () => ({ bio: 'hello' }),
    });
    const outcome = await changeBioAction({ client }, 'hello');
    expect(outcome.kind).toBe('success');
  });

  it('empty string clears (server returns empty)', async () => {
    let body: unknown;
    const client = fakeClient({
      [endpoints.meBio]: async (_p, options) => {
        body = (options as RequestOptions<unknown>).body;
        return { bio: '' };
      },
    });
    await changeBioAction({ client }, '');
    expect(body).toEqual({ bio: '' });
  });
});

describe('suggestHandleAction', () => {
  it('returns the handle from server', async () => {
    let calledWithAuth: boolean | undefined = undefined;
    const client = fakeClient({
      [endpoints.handleSuggest]: async (_p, options) => {
        calledWithAuth = (options as RequestOptions<unknown>).auth;
        return { handle: 'user_a7b3k9' };
      },
    });
    const result = await suggestHandleAction({ client });
    expect(result).toBe('user_a7b3k9');
    // spec §3.2: public endpoint — 반드시 auth:false 로 호출.
    expect(calledWithAuth).toBe(false);
  });

  it('network error → null (UI 는 helper 문구를 유지)', async () => {
    const client = fakeClient({
      [endpoints.handleSuggest]: async () => {
        throw new TypeError('Network request failed');
      },
    });
    expect(await suggestHandleAction({ client })).toBeNull();
  });
});

describe('checkUsernameAction', () => {
  it('available', async () => {
    const client = fakeClient({
      [endpoints.usernameCheck]: async () => ({ available: true }),
    });
    const outcome = await checkUsernameAction({ client }, 'alice');
    expect(outcome.kind).toBe('available');
  });

  it('taken', async () => {
    const client = fakeClient({
      [endpoints.usernameCheck]: async () => ({ available: false, reason: 'TAKEN' }),
    });
    const outcome = await checkUsernameAction({ client }, 'alice');
    expect(outcome.kind).toBe('taken');
  });

  it('empty / tooShort', async () => {
    const c1 = fakeClient({
      [endpoints.usernameCheck]: async () => ({ available: false, reason: 'EMPTY' }),
    });
    const c2 = fakeClient({
      [endpoints.usernameCheck]: async () => ({ available: false, reason: 'TOO_SHORT' }),
    });
    expect((await checkUsernameAction({ client: c1 }, '')).kind).toBe('empty');
    expect((await checkUsernameAction({ client: c2 }, 'ab')).kind).toBe('tooShort');
  });

  // 실서버는 대문자/허용문자/길이 위반에 reason:'INVALID' + 한국어 message 를 준다.
  // 이 사유가 스키마에 없던 시절엔 parse 가 터져 catch 로 흘렀고, 결과가 'failure' 라
  // 가입 화면이 그냥 통과시켜 register 400 → "Something went wrong." 토스트만 떴다.
  it('INVALID → invalid (서버 message 를 함께 돌려준다)', async () => {
    const client = fakeClient({
      [endpoints.usernameCheck]: async () => ({
        available: false,
        reason: 'INVALID',
        message: '아이디에 대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.',
      }),
    });
    const outcome = await checkUsernameAction({ client }, 'Alice');
    expect(outcome.kind).toBe('invalid');
    if (outcome.kind === 'invalid') expect(outcome.message).toContain('대문자');
  });

  it('network error → failure', async () => {
    const client = fakeClient({
      [endpoints.usernameCheck]: async () => {
        throw new TypeError('Network request failed');
      },
    });
    const outcome = await checkUsernameAction({ client }, 'alice');
    expect(outcome.kind).toBe('failure');
  });
});

describe('uploadProfileImageAction — 사전 검증', () => {
  it('rejects unsupported mime types locally', async () => {
    // 서버 호출 없이 클라이언트에서 미리 거부.
    const client = fakeClient({});
    const outcome = await uploadProfileImageAction(
      { client },
      { uri: 'file://a.gif', mimeType: 'image/gif', fileSize: 100 },
    );
    expect(outcome.kind).toBe('invalid');
  });

  it('rejects files over 500KB locally', async () => {
    const client = fakeClient({});
    const outcome = await uploadProfileImageAction(
      { client },
      { uri: 'file://a.jpg', mimeType: 'image/jpeg', fileSize: 600 * 1024 },
    );
    expect(outcome.kind).toBe('invalid');
  });

  it('success on server 200', async () => {
    const client = fakeClient({
      [endpoints.meProfileImage]: async () => ({
        profile_image_url: '/static/profiles/alice.jpg?v=1',
      }),
    });
    const outcome = await uploadProfileImageAction(
      { client },
      { uri: 'file://a.jpg', mimeType: 'image/jpeg', fileSize: 100 * 1024 },
    );
    expect(outcome.kind).toBe('success');
    if (outcome.kind === 'success') {
      expect(outcome.response.profile_image_url).toContain('profiles');
    }
  });

  it('server 400 → invalid with detail', async () => {
    const client = fakeClient({
      [endpoints.meProfileImage]: async () => {
        throw new ApiRequestError(400, '이미지를 처리할 수 없습니다.');
      },
    });
    const outcome = await uploadProfileImageAction(
      { client },
      { uri: 'file://a.jpg', mimeType: 'image/jpeg', fileSize: 100 * 1024 },
    );
    expect(outcome.kind).toBe('invalid');
  });
});

describe('deleteProfileImageAction', () => {
  it('success returns null profile_image_url', async () => {
    const client = fakeClient({
      [endpoints.meProfileImage]: async () => ({ profile_image_url: null }),
    });
    const outcome = await deleteProfileImageAction({ client });
    expect(outcome.kind).toBe('success');
    if (outcome.kind === 'success') {
      expect(outcome.response.profile_image_url).toBeNull();
    }
  });

  it('server error → failure', async () => {
    const client = fakeClient({
      [endpoints.meProfileImage]: async () => {
        throw new ApiRequestError(500, 'server error');
      },
    });
    const outcome = await deleteProfileImageAction({ client });
    expect(outcome.kind).toBe('failure');
  });
});

describe('handleCheckMessage — 고유번호 사전 중복확인 안내', () => {
  it('영어 표시는 사유 코드(TAKEN)로 문구를 고른다', () => {
    expect(
      handleCheckMessage({
        available: false,
        reason: 'TAKEN',
        message: '이미 사용 중인 고유번호예요.',
      }),
    ).toBe('This ID is already taken.');
  });

  it('INVALID 는 서버가 실은 사유를 영문으로 바꾼다', () => {
    expect(
      handleCheckMessage({
        available: false,
        reason: 'INVALID',
        message: '대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.',
      }),
    ).toBe("Uppercase letters aren't allowed. Use lowercase letters only.");
  });

  it('한국어 표시는 서버 문구 그대로 · 없으면 예전 기본 문구', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(
      handleCheckMessage({
        available: false,
        reason: 'TAKEN',
        message: '이미 사용 중인 고유번호예요.',
      }),
    ).toBe('이미 사용 중인 고유번호예요.');
    expect(handleCheckMessage({ available: false, reason: 'TAKEN', message: null })).toBe(
      '이미 사용 중인 고유번호예요.',
    );
  });
});
