/**
 * Normal-chat media REST client · Phase 1 M9 B5 (PROTOCOL_SPEC § 11 · § 13.4).
 *
 * F1 서버 계약 (Phase 6 · 2026-08-03 · content_type 폐기):
 *   POST   /media/upload_ticket             body: { size }
 *                                            → { attachment_id, upload_url, ttl_seconds }
 *   PUT    {upload_url}                     body: ciphertext (raw bytes)
 *                                            → 200 OK (CDN 또는 로컬 relay)
 *   GET    /media/download/{attachment_id}  → 307 Redirect (CDN backend) 로
 *                                              signed URL 반환 · 또는
 *   GET    /media/blob/{attachment_id}      → 200 · ciphertext body (local backend)
 *   DELETE /media/{attachment_id}           → 200 OK · cleanup (best-effort)
 *
 * 이 모듈은 · 저수준 HTTP 만 · 담당 · snake_case wire ↔ camelCase interface 매핑.
 * Seal/Open/Padding 은 · `@/crypto/normal/media` · 상위 orchestrator 는 ·
 * `normal-media-upload.ts` · `normal-media-download.ts`.
 *
 * Backend detection (§ 13.4):
 *   - CDN 배포 · /media/download 는 · 307 signed URL redirect (fetch 이 · 자동 follow)
 *   - 로컬 backend · /media/blob 은 · Bearer + raw bytes (200)
 *   - `EXPO_PUBLIC_MEDIA_BACKEND=cdn|local` 로 · 강제 · 없으면 · CDN 을 · 우선 시도 ·
 *     404/404 시 · local 로 · fallback.
 */

import { apiClient, ApiRequestError, getAuthToken, serverBaseUrl } from '@/api/client';

/** 서버 REST 계약 (§ 13.4). */
export const NORMAL_MEDIA_ENDPOINTS = {
  uploadTicket: '/media/upload_ticket',
  download: (attachmentId: string) => `/media/download/${encodeURIComponent(attachmentId)}`,
  blob: (attachmentId: string) => `/media/blob/${encodeURIComponent(attachmentId)}`,
  delete: (attachmentId: string) => `/media/${encodeURIComponent(attachmentId)}`,
} as const;

/**
 * POST /media/upload_ticket · request payload · § 11.2 STEP 4.
 *
 * Phase 6 (2026-08-03) · `contentType` 필드 폐기. 평문 MIME 은 · 서버가 · 관찰할
 * 이유가 · 없다 · 봉인 MediaBody 안에만 · 존재. 호출부는 · 로컬 · UI · file-naming
 * 등에서 · contentType 을 · 여전히 · 다루되 · 티켓 body 에는 · 실지 · 않는다.
 */
export interface UploadTicketInput {
  size: number;
}

/** POST /media/upload_ticket · 성공 응답. */
export interface UploadTicket {
  attachmentId: string;
  /** Signed URL (TTL 5분) · absolute 이면 · 그대로 · 그렇지 않으면 · serverBaseUrl 로 · 해석. */
  uploadUrl: string;
  /** 서버가 · 통보한 · URL 수명 (seconds). */
  ttlSeconds?: number;
}

/**
 * `POST /media/upload_ticket` — CDN 서명 URL + attachment_id 발급.
 * 5xx · 네트워크 오류 → propagate (호출자 retry).
 */
export async function postUploadTicket(input: UploadTicketInput): Promise<UploadTicket> {
  const resp = await apiClient.request<{
    attachment_id: string;
    upload_url: string;
    ttl_seconds?: number;
  }>(NORMAL_MEDIA_ENDPOINTS.uploadTicket, {
    method: 'POST',
    // Phase 6 (2026-08-03) · content_type 필드 폐기 · size 만 전송.
    body: { size: input.size },
  });
  const ticket: UploadTicket = {
    attachmentId: resp.attachment_id,
    uploadUrl: resp.upload_url,
  };
  if (typeof resp.ttl_seconds === 'number') {
    ticket.ttlSeconds = resp.ttl_seconds;
  }
  return ticket;
}

/**
 * `PUT {upload_url}` — CDN · 로컬 relay 에 · 봉인된 ciphertext 를 · raw 로 · 업로드.
 *
 * - upload_url 이 · 절대 URL 이면 · 그대로 · fetch (S3/GCS presigned · Bearer 미필요).
 * - 상대 경로면 · serverBaseUrl 로 · 해석 + Bearer 자동 부착 (local backend relay).
 * - Content-Type 은 · 'application/octet-stream'.
 */
export async function putCiphertext(uploadUrl: string, ciphertext: Uint8Array): Promise<void> {
  const isAbsolute = /^https?:\/\//i.test(uploadUrl);
  const url = isAbsolute ? uploadUrl : serverBaseUrl + uploadUrl;
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
  if (!isAbsolute) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: ciphertext as unknown as BodyInit,
  });
  if (!res.ok) {
    throw new ApiRequestError(res.status, `media upload failed: HTTP ${res.status}`);
  }
}

/**
 * `MediaDownloadBackend` — 실행 환경의 · media 다운로드 경로 선택.
 * 'auto' 는 · env 힌트가 없을 때의 · 기본값 · 아래 `fetchCiphertext` 가 · 결정.
 */
export type MediaDownloadBackend = 'cdn' | 'local' | 'auto';

/** 다운로드 진행 1프레임. 말풍선 링이 `fraction` 을, 보조 문구가 바이트를 쓴다. */
export interface MediaTransferProgress {
  /** [0,1]. */
  fraction: number;
  bytesDone: number;
  bytesTotal: number;
}

export type MediaTransferProgressFn = (progress: MediaTransferProgress) => void;

export interface FetchCiphertextOptions {
  /**
   * 진행률 콜백. **기기(네이티브 다운로드) 경로에서만 실측이 나온다** —
   * Jest/web 은 `fetch` 로 떨어지는데 RN fetch 에는 수신 진행률이 없다.
   * 콜백을 안 받은 경로는 조용히 아무것도 보고하지 않는다(가짜 값 금지).
   */
  onProgress?: MediaTransferProgressFn;
  /** 사용자가 링의 ✕ 를 눌렀을 때 — 네이티브 task 를 실제로 끊는다. */
  signal?: AbortSignal;
}

/** ENV hint · 없으면 · 'auto' (probe on first request). */
export function readMediaBackendHint(): MediaDownloadBackend {
  const raw = (process.env.EXPO_PUBLIC_MEDIA_BACKEND ?? '').toLowerCase();
  if (raw === 'cdn' || raw === 'local') return raw;
  return 'auto';
}

/**
 * 첫 다운로드에서 · 결정된 backend 를 · 세션 캐시로 · 저장.
 * (하나의 앱 세션이 · 두 backend 를 · 오가는 · 케이스가 · 없다고 · 가정.)
 */
let cachedBackend: MediaDownloadBackend | null = null;

/** 테스트 · 초기화 · reset. */
export function resetMediaBackendCache(): void {
  cachedBackend = null;
}

/**
 * `GET /media/download/{attachment_id}` (CDN · 307 redirect 자동 follow),
 * 또는 · `GET /media/blob/{attachment_id}` (local · Bearer · raw body).
 *
 * 반환값 = ciphertext raw bytes. 상위 (`downloadNormalMedia`) 가 · digest 검증 후 · 복호.
 *
 * Backend 결정 전략:
 *   1. EXPO_PUBLIC_MEDIA_BACKEND=cdn|local → 그대로 사용.
 *   2. 첫 요청은 · /media/download (fetch 은 · 307 을 · 자동 follow) 시도 →
 *      404 이면 · /media/blob 로 · fallback · 성공한 쪽을 · 세션 캐시.
 */
export async function fetchCiphertext(
  attachmentId: string,
  options?: FetchCiphertextOptions,
): Promise<Uint8Array> {
  const hint = readMediaBackendHint();
  const primary: Exclude<MediaDownloadBackend, 'auto'> =
    cachedBackend !== null && cachedBackend !== 'auto'
      ? cachedBackend
      : hint === 'auto'
        ? 'cdn'
        : hint;
  try {
    const bytes = await fetchViaBackend(primary, attachmentId, options);
    cachedBackend = primary;
    return bytes;
  } catch (err) {
    // 첫 시도 실패이고 · hint 가 · auto 이면 · 반대 backend 로 · 한 번 · fallback.
    // 단 **사용자가 취소한 경우는 재시도하지 않는다** — 끊었는데 반대 backend 로
    // 다시 받기 시작하면 취소가 취소가 아니게 된다.
    if (hint === 'auto' && cachedBackend === null && options?.signal?.aborted !== true) {
      const fallback: MediaDownloadBackend = primary === 'cdn' ? 'local' : 'cdn';
      try {
        const bytes = await fetchViaBackend(fallback, attachmentId, options);
        cachedBackend = fallback;
        return bytes;
      } catch {
        // Fallback 도 실패 → 원래 오류를 · propagate.
      }
    }
    throw err;
  }
}

/** 이 저장소 관용구 (aes-gcm.ts · diag-log.ts 참조) — Jest 감지. */
function underJest(): boolean {
  return typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;
}

/** 다운로드 임시 파일 prefix — finally 에서 자기 삭제하므로 sweep 대상 아님. */
const NORMAL_MEDIA_DL_TMP_PREFIX = 'normal-media-dl-';

/**
 * URL → 캐시 임시 파일로 **네이티브 다운로드** → 바이트 읽기 → 임시 파일 삭제.
 *
 * 왜 fetch().arrayBuffer() 가 아닌가: RN 의 그 경로는 응답 blob 전체를 base64
 * data-URL **문자열**로 만들어 브리지로 넘기고(FileReader.readAsDataURL) JS 가
 * 되돌린다 — 수십 MB 첨부면 순간 메모리 ~2.7× + JS 스레드 문자열 디코드 점유.
 * createDownloadResumable 은 네이티브가 파일에 직접 쓰고(리다이렉트 follow 포함),
 * File.readBytes 는 base64 없이 바이트를 돌려준다 (대용량 경로 B3/B5a 와 동일 패턴).
 */
async function downloadToTempAndRead(
  url: string,
  headers: Record<string, string>,
  options?: FetchCiphertextOptions,
): Promise<Uint8Array> {
  const { cacheDirectory, createDownloadResumable } = await import('expo-file-system/legacy');
  const target =
    `${cacheDirectory ?? ''}${NORMAL_MEDIA_DL_TMP_PREFIX}` +
    `${Date.now()}-${Math.floor(Math.random() * 1e6)}.bin`;
  let abortListener: (() => void) | null = null;
  try {
    // 4번째 인자가 진행률 콜백이다 — 이 자리는 오랫동안 비어 있었고, 그래서 인라인
    // 첨부는 받는 동안 스피너만 돌았다(바로 옆 대용량 경로는 처음부터 쓰고 있었다).
    const task = createDownloadResumable(url, target, { headers }, (p) => {
      if (p.totalBytesExpectedToWrite > 0) {
        options?.onProgress?.({
          fraction: p.totalBytesWritten / p.totalBytesExpectedToWrite,
          bytesDone: p.totalBytesWritten,
          bytesTotal: p.totalBytesExpectedToWrite,
        });
      }
    });
    const signal = options?.signal;
    if (signal !== undefined) {
      if (signal.aborted) throw new ApiRequestError(0, 'media download cancelled');
      // 네이티브 task 를 실제로 끊는다. 이게 없으면 ✕ 는 화면에서 링만 지우고
      // 수백 MB 는 계속 내려온다.
      abortListener = () => void task.cancelAsync().catch(() => {});
      signal.addEventListener('abort', abortListener);
    }
    const result = await task.downloadAsync();
    if (!result || result.status < 200 || result.status >= 300) {
      throw new ApiRequestError(
        result?.status ?? 0,
        `media download failed: HTTP ${result?.status ?? 'aborted'}`,
      );
    }
    const { File, FileMode } = await import('expo-file-system');
    const handle = new File(target).open(FileMode.ReadOnly);
    try {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const part = handle.readBytes(8 * 1024 * 1024);
        if (part.length === 0) break;
        chunks.push(part);
        total += part.length;
      }
      const single = chunks[0];
      if (chunks.length === 1 && single !== undefined) return single;
      const out = new Uint8Array(total);
      let offset = 0;
      for (const part of chunks) {
        out.set(part, offset);
        offset += part.length;
      }
      return out;
    } finally {
      handle.close();
    }
  } finally {
    if (abortListener !== null) options?.signal?.removeEventListener('abort', abortListener);
    // 임시 암호문 정리 — best-effort (크래시로 남아도 ciphertext 뿐이라 유출 없음).
    try {
      const { File } = await import('expo-file-system');
      new File(target).delete();
    } catch {
      // absent — fine
    }
  }
}

async function fetchViaBackend(
  backend: Exclude<MediaDownloadBackend, 'auto'>,
  attachmentId: string,
  options?: FetchCiphertextOptions,
): Promise<Uint8Array> {
  const path =
    backend === 'cdn'
      ? NORMAL_MEDIA_ENDPOINTS.download(attachmentId)
      : NORMAL_MEDIA_ENDPOINTS.blob(attachmentId);

  // 기기(네이티브)에서는 파일 직행 다운로드. Jest/web 은 네이티브 다운로드 모듈이
  // 없으므로 기존 fetch/requestBinary 경로 유지 — 테스트도 그 경로를 mock 으로 검증.
  if (!underJest()) {
    const headers: Record<string, string> = {};
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    return downloadToTempAndRead(serverBaseUrl + path, headers, options);
  }

  if (backend === 'cdn') {
    // /media/download 는 · 307 을 · Location 으로 · 돌려주고 · fetch 은 · 자동 · follow.
    // 서버가 · 직접 · 200 + body 로 · 돌려도 · 동일하게 · 동작.
    const url = serverBaseUrl + path;
    const headers: Record<string, string> = {};
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    // fetch 에는 수신 진행률이 없다 — 여기서는 취소(signal)만 걸 수 있고, 링은
    // 불확정으로 떨어진다. 기기에서는 위 네이티브 경로가 실측 %를 준다.
    const res = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      ...(options?.signal !== undefined && { signal: options.signal }),
    });
    if (!res.ok) {
      throw new ApiRequestError(res.status, `media download failed: HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }
  // local backend · Bearer + raw body.
  return apiClient.requestBinary(NORMAL_MEDIA_ENDPOINTS.blob(attachmentId));
}

/**
 * `DELETE /media/{attachment_id}` — 실패한 · 봉인 · CDN 자원 · cleanup.
 * Best-effort · 실패는 · 로그만 · 상위에 · throw 하지 · 않음.
 */
export async function deleteMedia(attachmentId: string): Promise<void> {
  try {
    await apiClient.request<void>(NORMAL_MEDIA_ENDPOINTS.delete(attachmentId), {
      method: 'DELETE',
    });
  } catch (err) {
    // Cleanup 실패는 · 상위 흐름에 · 영향 없음 (TTL 30일 만료로 · 결국 · 자동 정리).
    // 콘솔에만 · 남긴다 (T-APP-1 · fail-open on cleanup).
    console.warn('[normal-media-api] deleteMedia best-effort failed', attachmentId, err);
  }
}
