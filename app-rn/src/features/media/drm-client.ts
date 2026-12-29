import Constants from 'expo-constants';
import { z } from 'zod';

import { ApiRequestError, getAuthToken, serverBaseUrl, withinDeadline } from '@/api/client';
import { isSameLoginSession } from '@/api/jwt-claims';
import { translate } from '@/features/i18n/language-store';
import { drmBusyMessage, drmServerTooLargeMessage } from './drm-policy';

/**
 * 보호 파일 만들기(`POST /drm/files`) 한 번을 기다리는 상한(ms).
 *
 * 왜 필요한가 — RN 의 fetch 는 안드로이드에서 시간 제한이 없다(OkHttp connect·read·write 0).
 * 망이 반쯤 끊기면 이 요청은 영영 돌아오지 않고, 그동안 '암호화 중' 링과 첨부 잠금
 * (`useNormalMediaSend.uploading`)이 풀리지 않아 비밀방에서 아무것도 보낼 수 없었다.
 *
 * 값은 서버 상한에서 잡는다. BINU 중계(`server/binu_server/api/routers/drm.py` 의
 * `RELAY_TIMEOUT` 300초)가 중계 자리 대기 · 업로드 수신 · 변환 자리 대기(Office 90초) ·
 * LibreOffice 변환(60초)을 한 번에 묶어, 그 안에 보호 파일이든 503 이든 스스로 답한다.
 * 그러니 서버가 끝낼 수 있는 변환은 이 제한에 걸리지 않는다 — 1분이든 4분이든 그대로 성공한다.
 * 여기에 여유 60초를 두고, 올리고 내려받는 시간은 크기에 비례해 더한다(보호 파일은 원본 +
 * Office 미리보기라 원본의 약 2배까지 → 왕복 3배, 느린 망 약 64KB/s 기준).
 *
 * ⚠️ 서버 `RELAY_TIMEOUT` 을 올리면 여기도 같이 올려야 한다 — 낮으면 서버가 끝낼 변환을 앱이 먼저 끊는다.
 */
const DRM_RELAY_TIMEOUT_MS = 300_000;
const DRM_PROTECT_MARGIN_MS = 60_000;
const DRM_SLOW_LINK_BYTES_PER_MS = 64;
/** 끊었는데도(abort) 요청이 안 끝날 때의 보루 — abort 가 먼저 끊도록 조금 늦게 건다(apiClient 와 같은 규율). */
const DRM_ABORT_GRACE_MS = 2_000;

export function drmProtectTimeoutMs(size: number): number {
  return (
    DRM_RELAY_TIMEOUT_MS +
    DRM_PROTECT_MARGIN_MS +
    Math.ceil((size * 3) / DRM_SLOW_LINK_BYTES_PER_MS)
  );
}

export const drmBaseUrl = (
  process.env.EXPO_PUBLIC_DRM_BASE_URL ??
  (Constants.expoConfig?.extra?.drmBaseUrl as string | undefined) ??
  'http://127.0.0.1:18080'
).replace(/\/$/, '');

const viewerSchema = z.object({
  viewer_id: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  page_transport: z.literal('native-encrypted-v1'),
  expires: z.number().finite(),
  name: z.string(),
  pages: z.number().int().positive(),
});
export type DrmViewer = z.infer<typeof viewerSchema>;

export function validateDrmViewer(value: unknown): DrmViewer {
  const viewer = viewerSchema.parse(value);
  if (viewer.expires <= Date.now() / 1000) {
    throw new Error(
      translate('Viewing time for this file has expired.', '파일 열람 시간이 만료되었습니다.'),
    );
  }
  return viewer;
}

async function request(
  path: string,
  method: string,
  bytes?: Uint8Array,
  token = getAuthToken(),
  readers?: string[],
  signal?: AbortSignal,
  viewerKey?: string,
) {
  if (!token) throw new Error(translate('Please sign in.', '로그인이 필요합니다.'));
  const response = await fetch(serverBaseUrl + '/drm' + path, {
    method,
    credentials: 'omit',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      ...(readers ? { 'X-DRM-Readers': JSON.stringify(readers) } : {}),
      ...(viewerKey ? { 'X-DRM-Viewer-Key': viewerKey } : {}),
    },
    ...(bytes !== undefined && { body: bytes as unknown as BodyInit }),
  });
  if (!response.ok) {
    const message =
      response.status === 413
        ? drmServerTooLargeMessage()
        : response.status === 429
          ? drmBusyMessage()
          : response.status === 415 || response.status === 422
            ? translate(
                'This file is unsupported or damaged.',
                '지원되지 않거나 손상된 파일입니다.',
              )
            : response.status === 404 && path.startsWith('/files?')
              ? translate(
                  'File upload isn’t available. Please check the server status.',
                  '파일 업로드 기능을 사용할 수 없습니다. 서버 상태를 확인해 주세요.',
                )
              : response.status === 401 || response.status === 403 || response.status === 404
                ? translate(
                    'Please check your permission to view this file, or your sign-in status.',
                    '파일 열람 권한 또는 로그인 상태를 확인해 주세요.',
                  )
                : translate(
                    'Couldn’t reach the file server. Please check your connection.',
                    '파일 서버에 연결할 수 없습니다. 연결 상태를 확인해 주세요.',
                  );
    throw new Error(message);
  }
  return response;
}

export async function protectDrmFile(filename: string, bytes: Uint8Array, readers: string[]) {
  const token = getAuthToken();
  const recipients = [...new Set(readers)];
  if (
    recipients.length === 0 ||
    recipients.length > 100 ||
    recipients.some((id) => !/^[A-Za-z0-9_-]{1,64}$/.test(id))
  ) {
    throw new Error(
      translate('Couldn’t verify the file’s recipients.', '파일 수신자 목록을 확인할 수 없습니다.'),
    );
  }
  // 시간 제한은 업로드부터 보호 파일 읽기까지 한 번에 건다 — RN fetch 는 응답 본문을 다 받은
  // 뒤에야 돌아오고, 그 본문(Blob)을 읽는 `arrayBuffer()` 도 부하가 몰리면 멈춘다
  // (`withinDeadline` 주석). 넘기면 시간 초과(ApiRequestError 0)로 던진다 — 호출부
  // (`useNormalMediaSend`)가 링과 첨부 잠금을 풀고 '서버와 통신하지 못했습니다' 를 띄운다.
  const timeoutMs = drmProtectTimeoutMs(bytes.length);
  const deadline = Date.now() + timeoutMs;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let response: Response;
  try {
    response = await withinDeadline(
      request(
        `/files?filename=${encodeURIComponent(filename)}`,
        'POST',
        bytes,
        token,
        recipients,
        abort.signal,
      ),
      deadline + DRM_ABORT_GRACE_MS,
    );
  } catch (error) {
    if (abort.signal.aborted) throw new ApiRequestError(0, 'request timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const id = z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .parse(response.headers.get('x-document-id'));
  const encrypted = new Uint8Array(await withinDeadline(response.arrayBuffer(), deadline));
  if (
    response.headers.get('x-drm-format') !== 'binu-file-v2' ||
    encrypted.length < 40 ||
    ![66, 73, 78, 85, 0, 0, 0, 2].every((value, i) => encrypted[i] === value)
  ) {
    encrypted.fill(0);
    throw new Error(
      translate(
        'The file server didn’t return a valid protected file.',
        '파일 서버가 올바른 보호 파일을 반환하지 않았습니다.',
      ),
    );
  }
  // 같은 로그인의 토큰 갱신(2026-10-27)은 세션이 바뀐 것이 아니다 — 로그아웃 · 계정 전환만 막는다.
  if (!isSameLoginSession(getAuthToken(), token)) {
    encrypted.fill(0);
    throw new Error(translate('Your sign-in session changed.', '로그인 세션이 변경되었습니다.'));
  }
  return { id, bytes: encrypted };
}

export async function openDrmViewer(bytes: Uint8Array, token: string, viewerKey: string) {
  if (!/^[A-Za-z0-9_-]{87}$/.test(viewerKey))
    throw new Error(
      translate(
        'The protected viewer’s device key is invalid.',
        '보호 뷰어 기기 키가 올바르지 않습니다.',
      ),
    );
  const response = await request('/viewers', 'POST', bytes, token, undefined, undefined, viewerKey);
  const raw: unknown = await response.json();
  try {
    return validateDrmViewer(raw);
  } catch (error) {
    const parsed = viewerSchema.safeParse(raw);
    if (parsed.success) await closeDrmViewer(parsed.data.viewer_id, token).catch(() => {});
    throw error;
  }
}

export async function closeDrmViewer(id: string, token: string) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(id)) return;
  await request(`/viewers/${id}`, 'DELETE', undefined, token);
}

export async function renderDrmPage(
  id: string,
  page: number,
  bytes: Uint8Array,
  token: string,
  signal: AbortSignal,
) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(id) || !Number.isInteger(page) || page < 1 || page > 10000)
    throw new Error(translate('Invalid page request.', '페이지 요청이 올바르지 않습니다.'));
  const response = await request(
    `/viewers/${id}/pages/${page}`,
    'POST',
    bytes,
    token,
    undefined,
    signal,
  );
  if (response.headers.get('content-type')?.split(';')[0] !== 'application/vnd.binu.drm-page')
    throw new Error(translate('Invalid page response.', '페이지 응답이 올바르지 않습니다.'));
  const encrypted = new Uint8Array(await response.arrayBuffer());
  if (
    encrypted.length < 102 ||
    encrypted.length > 25 * 1024 * 1024 ||
    ![66, 73, 78, 85, 80, 71, 48, 49].every((value, i) => encrypted[i] === value)
  ) {
    encrypted.fill(0);
    throw new Error(translate('Invalid page response.', '페이지 응답이 올바르지 않습니다.'));
  }
  return encrypted;
}
