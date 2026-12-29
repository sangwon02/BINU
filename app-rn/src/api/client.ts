import Constants from 'expo-constants';
import type { z } from 'zod';

/**
 * Typed REST client for the frozen contract.
 *
 * Design: a `createApiClient` factory (fully injectable → unit-testable without
 * the network or expo-constants) plus a default `apiClient` singleton wired to
 * `expo-constants` (`extra.serverBaseUrl`) and a settable auth-token getter. The
 * auth store, once it exists, calls `setAuthTokenGetter` / `setUnauthorizedHandler`
 * so the client stays decoupled from it.
 */

/** Thrown for any non-2xx response. Carries the FastAPI `{detail}` message. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`API ${status}: ${detail}`);
    this.name = 'ApiRequestError';
    this.status = status;
    this.detail = detail;
  }
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type QueryValue = string | number | boolean | undefined | null;

export interface RequestOptions<T> {
  method?: HttpMethod;
  body?: unknown;
  /** When supplied, the JSON response is validated + typed through this schema. */
  schema?: z.ZodType<T>;
  /** Attach the Bearer token (default true). Set false for `/login`, `/register`, `/health`. */
  auth?: boolean;
  query?: Record<string, QueryValue>;
  /**
   * 이 시간(ms) 안에 응답이 없으면 끊고 `ApiRequestError(0, 'request timed out')` 를 던진다.
   *
   * RN 의 fetch 는 안드로이드에서 기본 시간 제한이 없다 — 망이 반쯤 끊기면 요청이 영영
   * 돌아오지 않는다. 암호 상태를 잡고 있는 구간(메시지 봉인 · 전송)에서 그러면 그 상대와의
   * 송수신이 통째로 멈추므로, 그런 호출부는 반드시 지정한다. 미지정이면 예전처럼 제한 없음.
   */
  timeoutMs?: number;
  /**
   * 401 을 그대로 throw 하지만 전역 unauthorized handler (=signOut) 는 부르지 않는다.
   * 부트 시점의 crypto identity 등록처럼 JWT 저장 race 로 401 이 흔한 경로에서,
   * 실패는 로컬에서 backoff 재시도해야 하는데 전역 signOut 이 크립토 스토어를
   * 통째로 wipe 해버려 신규 회원가입 첫 채팅이 silent 실패하던 회귀 방지 (2026-08-02).
   */
  skipUnauthorizedHandler?: boolean;
  /** 이 요청에만 더 붙일 헤더(예: 인증문자 하루 한도용 기기 ID `X-Binu-Device`). */
  headers?: Record<string, string>;
}

/**
 * 토큰을 붙인 요청이 401 을 받았을 때 부른다. `token` 은 **그 요청에 실제로 붙였던** 토큰이다
 * (2026-10-27). 응답이 오는 사이 토큰이 갱신됐으면 그 401 은 옛 토큰의 것이라 지금 세션과
 * 무관하다 — 핸들러가 지금 토큰과 비교해 걸러 낸다. 인자 하나짜리 핸들러도 그대로 받는다.
 */
export type UnauthorizedHandler = (detail: string, token?: string) => void;

export interface ApiClientConfig {
  baseUrl: string;
  getToken?: () => string | null | undefined;
  onUnauthorized?: UnauthorizedHandler;
  /** `GET /me` 가 404 — 서버에 이 계정이 없다 (`isAccountGone` 주석 참고). */
  onAccountGone?: () => void;
}

/** Options for a multipart upload / binary download (no JSON body/parse). */
export interface BinaryRequestOptions<T> {
  /** When supplied, the JSON response is validated + typed through this schema. */
  schema?: z.ZodType<T>;
  /** Attach the Bearer token (default true). */
  auth?: boolean;
}

export interface ApiClient {
  request<T = unknown>(path: string, options?: RequestOptions<T>): Promise<T>;
  /**
   * `multipart/form-data` POST (media upload, 이슈 #10). The Content-Type header is
   * intentionally NOT set so fetch can attach the multipart boundary itself.
   */
  upload<T = unknown>(path: string, form: FormData, options?: BinaryRequestOptions<T>): Promise<T>;
  /**
   * Native multipart upload from a local URI. Preferred over `upload()` for
   * `expo-image-picker` / `expo-document-picker` results — the New Architecture
   * FormData rejects `{ uri, type, name }` shims.
   */
  uploadFileByUri<T = unknown>(
    path: string,
    uri: string,
    options?: BinaryRequestOptions<T> & { fieldName?: string; mimeType?: string },
  ): Promise<T>;
  /** Authenticated binary GET → raw bytes (media download, 이슈 #10). */
  requestBinary(path: string, options?: { auth?: boolean }): Promise<Uint8Array>;
}

function buildQuery(query?: Record<string, QueryValue>): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * 응답 본문을 읽는 데도 시간 제한을 건다 (2026-10-22 · 5대 동시 전송 실측).
 *
 * RN 의 fetch 는 본문을 네이티브 Blob 으로 받아 두고 `res.json()` 이 따로 비동기로 읽는다.
 * 제한(`timeoutMs`)이 fetch 에만 걸려 있어서, 부하가 몰렸을 때 이 읽기가 끝나지 않으면 요청이
 * **무기한** 멈췄다 — 20초 제한을 건 전송이 343초째 안 끝나 그 그룹의 발신 줄 전체(뒤에 선 100여
 * 통)가 막혔다. 남은 시간 안에 못 읽으면 시간 초과로 던진다(일시 오류라 자동 재전송 대상).
 *
 * apiClient 를 거치지 않는 바이너리 요청(`drm-client` 의 보호 파일 만들기)도 같은 규율을 쓰도록 내보낸다.
 */
const BODY_READ_MIN_MS = 2_000;

export async function withinDeadline<T>(work: Promise<T>, deadline: number | null): Promise<T> {
  if (deadline === null) return work;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new ApiRequestError(0, 'request timed out')),
          Math.max(deadline - Date.now(), BODY_READ_MIN_MS),
        );
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function readErrorDetail(res: Response, deadline: number | null = null): Promise<string> {
  try {
    const body: unknown = await withinDeadline(res.json(), deadline);
    if (body && typeof body === 'object' && 'detail' in body) {
      const detail = (body as { detail: unknown }).detail;
      if (typeof detail === 'string') return detail;
    }
  } catch {
    // Non-JSON error body — fall through to the status text.
  }
  return res.statusText || 'request failed';
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  return {
    async request<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
      const {
        method = 'GET',
        body,
        schema,
        auth = true,
        query,
        skipUnauthorizedHandler = false,
        timeoutMs,
        headers: extraHeaders,
      } = options;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...extraHeaders,
      };
      let tokenAttached = false;
      let attachedToken: string | undefined;
      if (auth) {
        const token = config.getToken?.();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
          tokenAttached = true;
          attachedToken = token;
        }
      }

      const deadline = timeoutMs !== undefined ? Date.now() + timeoutMs : null;
      const abort = timeoutMs !== undefined ? new AbortController() : null;
      const timer = abort !== null ? setTimeout(() => abort.abort(), timeoutMs) : null;
      let res: Response;
      try {
        // 끊었는데도(abort) 요청이 안 끝나는 경우까지 막는다 — 보통은 위 abort 가 먼저 끝낸다.
        res = await withinDeadline(
          fetch(config.baseUrl + path + buildQuery(query), {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            ...(abort !== null && { signal: abort.signal }),
          }),
          deadline === null ? null : deadline + BODY_READ_MIN_MS,
        );
      } catch (err) {
        if (abort?.signal.aborted === true) throw new ApiRequestError(0, 'request timed out');
        throw err;
      } finally {
        if (timer !== null) clearTimeout(timer);
      }

      if (!res.ok) {
        const detail = await readErrorDetail(res, deadline);
        // Only an authenticated request's 401 means the session is stale and
        // should be wiped/redirected. A 401 from a public endpoint (login /
        // register) is just bad credentials — there is no session to clear.
        //
        // ⚠️ `auth` 만으로는 부족하다 — "엔드포인트가 인증 필요" 이지 "토큰을 실제로
        // 붙였다" 가 아니다. 로그인 전(토큰 null)에 나간 요청의 401(Bearer token
        // required)까지 onUnauthorized 를 발화시키면, signOut → sign-out-cleanup 이
        // **부팅 중인 크립토/DB 를 물리 삭제**해 이후 모든 DB 호출이 NPE 로 죽는
        // 폭주가 있었다(2026-08-05 에뮬 실측 · 11초간 cleanup 4회). 지울 세션 자체가
        // 없으면 조용히 실패만 전파한다.
        //
        // skipUnauthorizedHandler 는 부트 시점 · JWT 저장 race 로 401 을 흔하게
        // 맞는 crypto identity 등록 경로에서만 사용 · 401 을 던지되 전역 signOut
        // 은 우회한다 (Fix A retry backoff 가 자연 회복).
        if (res.status === 401 && tokenAttached && !skipUnauthorizedHandler) {
          config.onUnauthorized?.(detail, attachedToken);
        }
        if (tokenAttached && isAccountGone(path, res.status)) {
          config.onAccountGone?.();
        }
        throw new ApiRequestError(res.status, detail);
      }

      if (res.status === 204) return undefined as T;
      const json: unknown = await withinDeadline(res.json(), deadline);
      return schema ? schema.parse(json) : (json as T);
    },

    async upload<T>(
      path: string,
      form: FormData,
      options: BinaryRequestOptions<T> = {},
    ): Promise<T> {
      const { schema, auth = true } = options;
      const headers: Record<string, string> = {};
      let tokenAttached = false;
      let attachedToken: string | undefined;
      if (auth) {
        const token = config.getToken?.();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
          tokenAttached = true;
          attachedToken = token;
        }
      }
      // No Content-Type: fetch sets `multipart/form-data; boundary=…` from the FormData.
      const res = await fetch(config.baseUrl + path, { method: 'POST', headers, body: form });
      if (!res.ok) {
        const detail = await readErrorDetail(res);
        // 토큰을 실제로 붙였을 때만 세션 만료로 취급 (request() 의 주석 참조).
        if (res.status === 401 && tokenAttached) config.onUnauthorized?.(detail, attachedToken);
        throw new ApiRequestError(res.status, detail);
      }
      if (res.status === 204) return undefined as T;
      const json: unknown = await res.json();
      return schema ? schema.parse(json) : (json as T);
    },

    /**
     * Native file upload from a local URI (multipart/form-data). Uses
     * `expo-file-system` under the hood because RN New Architecture (bridgeless)
     * refuses the classic `{ uri, type, name }` FormData shim with
     * "Unsupported FormDataPart implementation".
     */
    async uploadFileByUri<T>(
      path: string,
      uri: string,
      options: BinaryRequestOptions<T> & { fieldName?: string; mimeType?: string } = {},
    ): Promise<T> {
      const { schema, auth = true, fieldName = 'file', mimeType } = options;
      const { FileSystemUploadType, uploadAsync } = await import('expo-file-system/legacy');
      const headers: Record<string, string> = {};
      let tokenAttached = false;
      let attachedToken: string | undefined;
      if (auth) {
        const token = config.getToken?.();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
          tokenAttached = true;
          attachedToken = token;
        }
      }
      const parameters: Record<string, string> = {};
      const res = await uploadAsync(config.baseUrl + path, uri, {
        httpMethod: 'POST',
        uploadType: FileSystemUploadType.MULTIPART,
        fieldName,
        mimeType,
        headers,
        parameters,
      });
      if (res.status < 200 || res.status >= 300) {
        let detail = res.body || `HTTP ${res.status}`;
        try {
          const j = JSON.parse(res.body);
          if (j && typeof j === 'object' && typeof j.detail === 'string') detail = j.detail;
        } catch {
          // body wasn't JSON — keep raw text as detail.
        }
        // 토큰을 실제로 붙였을 때만 세션 만료로 취급 (request() 의 주석 참조).
        if (res.status === 401 && tokenAttached) config.onUnauthorized?.(detail, attachedToken);
        throw new ApiRequestError(res.status, detail);
      }
      if (res.status === 204 || res.body.length === 0) return undefined as T;
      const json: unknown = JSON.parse(res.body);
      return schema ? schema.parse(json) : (json as T);
    },

    async requestBinary(path: string, options: { auth?: boolean } = {}): Promise<Uint8Array> {
      const { auth = true } = options;
      const headers: Record<string, string> = {};
      let tokenAttached = false;
      let attachedToken: string | undefined;
      if (auth) {
        const token = config.getToken?.();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
          tokenAttached = true;
          attachedToken = token;
        }
      }
      const res = await fetch(config.baseUrl + path, { method: 'GET', headers });
      if (!res.ok) {
        const detail = await readErrorDetail(res);
        // 토큰을 실제로 붙였을 때만 세션 만료로 취급 (request() 의 주석 참조).
        if (res.status === 401 && tokenAttached) config.onUnauthorized?.(detail, attachedToken);
        throw new ApiRequestError(res.status, detail);
      }
      const buffer = await res.arrayBuffer();
      return new Uint8Array(buffer);
    },
  };
}

// --- Default singleton --------------------------------------------------------

let tokenGetter: () => string | null | undefined = () => null;
let unauthorizedHandler: UnauthorizedHandler = () => {};
let accountGoneHandler: () => void = () => {};

/** Wire the client's Bearer source to the auth store (called once at app init). */
export function setAuthTokenGetter(getter: () => string | null | undefined): void {
  tokenGetter = getter;
}

/**
 * Read the current Bearer token. For callers that hit the server OUTSIDE the
 * apiClient (large-media relay upload/download via expo-file-system, which
 * needs raw headers) — presigned S3 URLs need no auth, so this is only used
 * when the server says `requires_auth: true` (local backend).
 */
export function getAuthToken(): string | null | undefined {
  return tokenGetter();
}

/**
 * 서버가 "이 토큰은 더 이상 최신 로그인이 아니다" 를 알릴 때 쓰는 401 detail.
 *
 * 단일 세션 정책(2026-09-08) — 다른 기기에서 로그인이 성사되면 서버가
 * `users.session_epoch` 를 올려 이전 토큰을 무효화하고, 그 401 에 이 문구를 싣는다
 * (서버: `binu_server/api/deps.py::SESSION_SUPERSEDED_DETAIL`). **두 쪽이 같은
 * 문자열이어야 하며**, 한쪽만 바꾸면 강제 로그아웃이 평범한 만료로 보여 사용자에게
 * 이유가 안 뜬다(동작 자체는 로그아웃이라 조용히 어긋난다).
 *
 * 만료(`Token expired`)와 나눠 두는 이유는 사용자에게 보여 줄 문구가 다르기 때문이다.
 */
export const SESSION_SUPERSEDED_DETAIL = 'session superseded';

/**
 * 토큰 수명이 다했을 때의 401 detail (서버: `binu_server/api/deps.py::verify_token`).
 *
 * 강제 로그아웃 안내창이 이 문자열로 "로그인 시간이 만료됐다" 를 고른다(2026-10-27). 서버와
 * 문구가 어긋나도 로그아웃 자체는 그대로 되고, 안내창만 안 뜬다.
 */
export const TOKEN_EXPIRED_DETAIL = 'Token expired';

/**
 * 서버에 내 계정이 더 이상 없다 — **`GET /me` 가 404** 일 때만 성립한다.
 *
 * 토큰은 멀쩡한데 계정 행이 사라진 경우가 있다(운영 DB 초기화 · 계정 삭제). 이때
 * 서버는 **401 을 내지 않는다** — 인증 단계에서 계정 유무로 401 을 가르면 토큰 하나로
 * "이 아이디가 존재하는가" 를 캐낼 수 있는 신탁이 되기 때문이다
 * (`binu_server/api/deps.py::require_current_session` 주석). 그래서 앱은 아무 일 없다는
 * 듯 로그인 상태로 남고, 화면만 텅 빈 채 영원히 돈다.
 *
 * ⚠️ **404 의 detail 문구로 판단하면 안 된다.** `"User not found"` 는 남의 프로필 ·
 * 그룹 초대 대상 조회 등에도 쓰여서, 상대 한 명이 탈퇴한 것만으로 **내가** 로그아웃된다.
 * 판정 기준은 **경로**다 — `/me` 는 언제나 나 자신이라 모호할 여지가 없다.
 */
const SELF_PROFILE_PATH = '/me';

function isAccountGone(path: string, status: number): boolean {
  return status === 404 && path === SELF_PROFILE_PATH;
}

/** Wire the 401 handler (e.g. clear session + route to login). */
export function setUnauthorizedHandler(handler: UnauthorizedHandler): void {
  unauthorizedHandler = handler;
}

/** Wire the "서버에 계정이 없다" 핸들러 — 전면 삭제 + 로그아웃. */
export function setAccountGoneHandler(handler: () => void): void {
  accountGoneHandler = handler;
}

const baseUrl =
  (process.env.EXPO_PUBLIC_SERVER_BASE_URL as string | undefined) ??
  (Constants.expoConfig?.extra?.serverBaseUrl as string | undefined) ??
  'http://localhost:5000';

/** Exported so relative URLs from the server (예: `/static/profiles/...`) can be
 *  resolved to a fetchable absolute URL by the UI. */
export const serverBaseUrl: string = baseUrl;

export const apiClient = createApiClient({
  baseUrl,
  getToken: () => tokenGetter(),
  onUnauthorized: (detail, token) => unauthorizedHandler(detail, token),
  onAccountGone: () => accountGoneHandler(),
});
