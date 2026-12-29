import type { RequestOptions, BinaryRequestOptions } from '@/api/client';
import { ApiRequestError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  changeBioRequestSchema,
  changeBioResponseSchema,
  type ChangeBioResponse,
  changeHandleRequestSchema,
  changeHandleResponseSchema,
  type ChangeHandleResponse,
  changeNicknameRequestSchema,
  changeNicknameResponseSchema,
  type ChangeNicknameResponse,
  handleCheckResponseSchema,
  type HandleCheckResponse,
  handleSuggestResponseSchema,
  meResponseSchema,
  type MeResponse,
  profileImageResponseSchema,
  type ProfileImageResponse,
  usernameCheckResponseSchema,
} from '@/api/schemas/profile';
import { translate } from '@/features/i18n/language-store';

/**
 * 프로필 도메인의 순수 액션 함수들. Kotlin `RemoteProfileRepository` 등가.
 *
 * `apiClient` 를 직접 참조하지 않고 `ProfileClient` 인터페이스만 요구해 테스트에서
 * fake 로 대체 가능하도록 한다(`auth-actions.ts` 와 동일 패턴).
 */

export interface ProfileClient {
  request<T>(path: string, options?: RequestOptions<T>): Promise<T>;
  upload<T>(path: string, form: FormData, options?: BinaryRequestOptions<T>): Promise<T>;
  uploadFileByUri<T>(
    path: string,
    uri: string,
    options?: BinaryRequestOptions<T> & { fieldName?: string; mimeType?: string },
  ): Promise<T>;
}

/** `PATCH /me/handle` 결과의 코드화 — Kotlin `ChangeHandleResult` 등가. */
export type ChangeHandleOutcome =
  | { kind: 'success'; response: ChangeHandleResponse }
  | { kind: 'conflict' }
  | { kind: 'invalid'; message: string }
  | { kind: 'failure'; message: string };

export type ChangeNicknameOutcome =
  | { kind: 'success'; response: ChangeNicknameResponse }
  | { kind: 'invalid'; message: string }
  | { kind: 'failure'; message: string };

export type ChangeBioOutcome =
  | { kind: 'success'; response: ChangeBioResponse }
  | { kind: 'invalid'; message: string }
  | { kind: 'failure'; message: string };

export type ProfileImageOutcome =
  | { kind: 'success'; response: ProfileImageResponse }
  | { kind: 'invalid'; message: string }
  | { kind: 'failure'; message: string };

export type CheckUsernameOutcome =
  | { kind: 'available' }
  | { kind: 'empty' }
  | { kind: 'tooShort' }
  | { kind: 'taken' }
  /** 서버 정책 위반(대문자·허용문자·길이). `message` 는 서버가 준 구체 사유. */
  | { kind: 'invalid'; message: string | null }
  | { kind: 'failure'; message: string };

/**
 * 서버가 사유로 내려주는 한국어 원문 → 영문. 키는 서버 원문 그대로다
 * (`services/profile_validation.py` · `services/profile.py`). 서버 문구가 바뀌면 이 표에서
 * 빠질 뿐이고, 그때는 아래 {@link localizeProfileDetail} 이 영문 기본 문구로 떨어뜨린다.
 */
const SERVER_DETAIL_EN: Record<string, string> = {
  // validate_handle
  'username 은 필수입니다.': 'Please enter an ID.',
  '대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.':
    "Uppercase letters aren't allowed. Use lowercase letters only.",
  'username 은 1~30자, 영문 소문자/숫자/마침표/언더스코어만 허용됩니다.':
    'Use only lowercase letters, numbers, periods (.), and underscores (_) (1–30 characters).',
  'username 은 마침표로 시작하거나 끝날 수 없습니다.':
    "An ID can't start or end with a period (.).",
  'username 은 마침표를 연속으로 사용할 수 없습니다.': "An ID can't have two periods (.) in a row.",
  // validate_nickname
  '닉네임은 필수입니다.': 'Please enter a name.',
  '닉네임은 최대 30자입니다.': 'Names can be up to 30 characters.',
  // validate_bio
  '상태메시지는 최대 200자입니다.': 'Status messages can be up to 200 characters.',
  // 프로필 사진 업로드
  '허용되는 형식: image/jpeg, image/png, image/webp': 'Allowed formats: JPEG, PNG, WebP',
  '이미지는 500KB 이하만 허용됩니다.': 'Images must be 500 KB or smaller.',
  '이미지를 처리할 수 없습니다.': "This image couldn't be processed.",
};

/** `GET /handle/check` 의 `reason` → 영문. 서버 `message` 대신 사유 코드로 고른다. */
const HANDLE_CHECK_REASON_EN: Record<string, string> = {
  TAKEN: 'This ID is already taken.',
};

const HANGUL = /[\u3131-\u318E\uAC00-\uD7A3]/;

/**
 * 서버 원문 사유 → 지금 언어의 문구. 한국어 표시는 서버 원문 그대로다(예전과 같다).
 * 영어 표시는 아는 문구를 영문으로 바꾸고, 표에 없는 한국어 문구는 `fallbackEn` 으로
 * 떨어뜨린다 — 영어 화면에 한국어가 새지 않게. 영문 원문은 그대로 둔다.
 */
function localizeProfileDetail(detail: string, fallbackEn: string): string {
  const en = SERVER_DETAIL_EN[detail.trim()] ?? (HANGUL.test(detail) ? fallbackEn : detail);
  return translate(en, detail);
}

/**
 * 고유번호 사전 중복확인 결과의 안내 문구. 사유 코드(`reason`)가 있으면 그걸로 고르고,
 * 형식 위반(`INVALID`)처럼 서버가 구체 사유를 실어 보낸 경우엔 그 원문을 바꾼다.
 */
export function handleCheckMessage(res: HandleCheckResponse): string {
  const fallbackKo = '이미 사용 중인 고유번호예요.';
  const ko = res.message ?? fallbackKo;
  const byReason = res.reason ? HANDLE_CHECK_REASON_EN[res.reason] : undefined;
  if (byReason) return translate(byReason, ko);
  return localizeProfileDetail(ko, 'This ID is already taken.');
}

/** 서버 사유가 있으면 그것을(언어에 맞춰), 없으면 기본 문구를. */
function detailOr(detail: string, en: string, ko: string): string {
  return detail ? localizeProfileDetail(detail, en) : translate(en, ko);
}

function toDetail(error: unknown, en: string, ko: string): string {
  if (__DEV__) console.warn('[profile] action failure:', error);
  if (error instanceof ApiRequestError) return detailOr(error.detail, en, ko);
  return translate(
    'Could not reach the server. Check your network connection.',
    '서버에 연결할 수 없어요. 네트워크를 확인해 주세요.',
  );
}

export async function getMeAction(deps: { client: ProfileClient }): Promise<MeResponse> {
  return deps.client.request(endpoints.me, { schema: meResponseSchema });
}

export async function changeHandleAction(
  deps: { client: ProfileClient },
  newHandle: string,
): Promise<ChangeHandleOutcome> {
  try {
    const response = await deps.client.request(endpoints.meHandle, {
      method: 'PATCH',
      body: changeHandleRequestSchema.parse({ handle: newHandle }),
      schema: changeHandleResponseSchema,
    });
    return { kind: 'success', response };
  } catch (error) {
    if (error instanceof ApiRequestError) {
      if (error.status === 409) return { kind: 'conflict' };
      if (error.status === 400) {
        return {
          kind: 'invalid',
          message: detailOr(error.detail, 'Enter a valid ID.', '올바른 아이디를 입력해 주세요.'),
        };
      }
    }
    return {
      kind: 'failure',
      message: toDetail(error, "Couldn't change your ID.", '아이디 변경에 실패했어요.'),
    };
  }
}

export async function changeNicknameAction(
  deps: { client: ProfileClient },
  newNickname: string,
): Promise<ChangeNicknameOutcome> {
  try {
    const response = await deps.client.request(endpoints.meNickname, {
      method: 'PATCH',
      body: changeNicknameRequestSchema.parse({ nickname: newNickname }),
      schema: changeNicknameResponseSchema,
    });
    return { kind: 'success', response };
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 400) {
      return {
        kind: 'invalid',
        message: detailOr(error.detail, 'Enter a valid name.', '올바른 닉네임을 입력해 주세요.'),
      };
    }
    return {
      kind: 'failure',
      message: toDetail(error, "Couldn't change your name.", '닉네임 변경에 실패했어요.'),
    };
  }
}

export async function changeBioAction(
  deps: { client: ProfileClient },
  newBio: string,
): Promise<ChangeBioOutcome> {
  try {
    const response = await deps.client.request(endpoints.meBio, {
      method: 'PATCH',
      body: changeBioRequestSchema.parse({ bio: newBio }),
      schema: changeBioResponseSchema,
    });
    return { kind: 'success', response };
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 400) {
      return {
        kind: 'invalid',
        message: detailOr(
          error.detail,
          'Enter a valid status message.',
          '올바른 상태메시지를 입력해 주세요.',
        ),
      };
    }
    return {
      kind: 'failure',
      message: toDetail(
        error,
        "Couldn't change your status message.",
        '상태메시지 변경에 실패했어요.',
      ),
    };
  }
}

export async function suggestHandleAction(deps: { client: ProfileClient }): Promise<string | null> {
  try {
    const response = await deps.client.request(endpoints.handleSuggest, {
      auth: false,
      schema: handleSuggestResponseSchema,
    });
    return response.handle;
  } catch {
    return null;
  }
}

export async function checkUsernameAction(
  deps: { client: ProfileClient },
  username: string,
): Promise<CheckUsernameOutcome> {
  try {
    const response = await deps.client.request(endpoints.usernameCheck, {
      auth: false,
      query: { username },
      schema: usernameCheckResponseSchema,
    });
    if (response.available) return { kind: 'available' };
    switch (response.reason) {
      case 'EMPTY':
        return { kind: 'empty' };
      case 'TOO_SHORT':
        return { kind: 'tooShort' };
      case 'INVALID':
        return { kind: 'invalid', message: response.message ?? null };
      case 'TAKEN':
      default:
        return { kind: 'taken' };
    }
  } catch (error) {
    return {
      kind: 'failure',
      message: toDetail(error, "Couldn't check availability.", '중복확인에 실패했어요.'),
    };
  }
}

/**
 * 프로필 사진 업로드 — multipart. 클라이언트에서도 크기·MIME 를 사전 검증(500KB, JPEG/PNG/WebP).
 * `uri` 는 expo-image-picker 가 돌려주는 로컬 URI 를 그대로 전달한다.
 */
export interface UploadProfileImageInput {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
}

const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function uploadProfileImageAction(
  deps: { client: ProfileClient },
  input: UploadProfileImageInput,
): Promise<ProfileImageOutcome> {
  const mime = (input.mimeType || 'image/jpeg').toLowerCase();
  if (!ALLOWED_IMAGE_MIME.has(mime)) {
    return {
      kind: 'invalid',
      message: translate('Allowed formats: JPEG, PNG, WebP', '허용되는 형식: JPEG, PNG, WebP'),
    };
  }
  if (input.fileSize != null && input.fileSize > 500 * 1024) {
    return {
      kind: 'invalid',
      message: translate('Images must be 500 KB or smaller.', '이미지는 500KB 이하만 허용됩니다.'),
    };
  }
  // RN New Architecture(bridgeless) 는 { uri, type, name } FormData 파트를 거절
  // ("Unsupported FormDataPart implementation").  expo-file-system 의 uploadAsync
  // 로 네이티브 multipart 를 만들어 우회한다.
  try {
    const response = await deps.client.uploadFileByUri(endpoints.meProfileImage, input.uri, {
      schema: profileImageResponseSchema,
      fieldName: 'file',
      mimeType: mime,
    });
    return { kind: 'success', response };
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 400) {
      return {
        kind: 'invalid',
        message: detailOr(
          error.detail,
          "This image couldn't be processed.",
          '이미지를 처리할 수 없습니다.',
        ),
      };
    }
    return {
      kind: 'failure',
      message: toDetail(
        error,
        "Couldn't upload your profile photo.",
        '프로필 사진 업로드에 실패했어요.',
      ),
    };
  }
}

export async function deleteProfileImageAction(deps: {
  client: ProfileClient;
}): Promise<ProfileImageOutcome> {
  try {
    const response = await deps.client.request(endpoints.meProfileImage, {
      method: 'DELETE',
      schema: profileImageResponseSchema,
    });
    return { kind: 'success', response };
  } catch (error) {
    return {
      kind: 'failure',
      message: toDetail(
        error,
        "Couldn't remove your profile photo.",
        '프로필 사진 삭제에 실패했어요.',
      ),
    };
  }
}
/**
 * @핸들 사전 중복확인. 입력 중에 부르는 조회라 **던지지 않는다** — 네트워크가 끊겨도
 * 입력이 막히면 안 되므로, 실패는 "판정 못 함"(null)으로 돌려주고 화면은 조용히 넘어간다.
 * 실제 방어는 제출 시점의 409 다(이건 편의 기능이다).
 */
export async function checkHandleAction(
  deps: { client: ProfileClient },
  handle: string,
): Promise<HandleCheckResponse | null> {
  const trimmed = handle.trim();
  if (trimmed.length === 0) return null;
  try {
    return await deps.client.request(
      `${endpoints.handleCheck}?handle=${encodeURIComponent(trimmed)}`,
      { schema: handleCheckResponseSchema },
    );
  } catch (error) {
    if (__DEV__) console.warn('[profile] handle check failed:', error);
    return null;
  }
}
