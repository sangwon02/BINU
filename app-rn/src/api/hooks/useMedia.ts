import { useMutation } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  mediaUploadResponseSchema,
  type MediaAccessDecisionPayload,
  type MediaAccessRequestPayload,
  type MediaAccessRequestResponse,
  type MediaUploadResponse,
} from '@/api/schemas/media';

/**
 * Phase 6 (2026-08-03) · 서버 사이드 인라인 미디어 라우터 폐기.
 *
 * 폐기된 · REST · 라우터 5개:
 *   - POST   /media                            (multipart 인라인 업로드)
 *   - GET    /media/{media_id}                 (인라인 다운로드)
 *   - POST   /media/{message_id}/request-access
 *   - POST   /media/{message_id}/approve
 *   - POST   /media/{message_id}/deny
 *
 * 대체 · 정상채팅 미디어는 · Signal 봉투 + presigned CDN 로 · 완전 전환됐다:
 *   - POST /media/upload_ticket  (`normal-media-api.ts::postUploadTicket`)
 *   - PUT  /media/upload/{id}    (`normal-media-api.ts::putCiphertext`)
 *   - GET  /media/download/{id}  (`normal-media-api.ts::fetchCiphertext`)
 *   - Signal envelope (`/messages/send` · message_kind="media-ref").
 *
 * 승인 워크플로우는 · 앱 · 로컬 · 저장 승인 UI (Task 107 · 비밀 채팅 · 미디어
 * placeholder) 로 · 이전됐다 · 서버가 · 상태를 · 관찰할 이유가 없다.
 *
 * 아래 hooks 는 · 옛 · 컴포넌트 (`normal-chat-thread.tsx` · `normal-e2e-chat-
 * thread.tsx` · `secure-media-viewer-screen.tsx`) 가 · 컴파일 · 유지되도록 ·
 * shim 만 · 남겨두었다. 실 · 호출 시 · 서버는 · 404 를 · 돌려주고 · UI · 흐름
 * 은 · 실패한다 · 이 · 컴포넌트들은 · normal-media-upload.ts · 로 · 마이그레이션
 * 되는 · 중이다.
 */

export interface MediaRequestVars {
  messageId: string;
  body?: MediaAccessRequestPayload;
}

export interface MediaDecisionVars {
  messageId: string;
  body?: MediaAccessDecisionPayload;
}

export interface UploadMediaVars {
  uri: string;
  name: string;
  mime: string;
}

/**
 * @deprecated Phase 6 · 서버 · POST /media · 폐기 · normal-media-upload.ts 로 · 이전.
 * 이 shim 은 · 컴파일 · 유지 · 목적. 호출 시 · 서버 404.
 */
export function useUploadMedia() {
  return useMutation<MediaUploadResponse, Error, UploadMediaVars>({
    mutationFn: (vars) =>
      apiClient.uploadFileByUri(endpoints.mediaUpload, vars.uri, {
        fieldName: 'file',
        mimeType: vars.mime,
        schema: mediaUploadResponseSchema,
      }),
  });
}

/** @deprecated Phase 6 · 서버 · POST /media/{id}/request-access · 폐기. */
export function useRequestMediaAccess() {
  return useMutation<MediaAccessRequestResponse, Error, MediaRequestVars>({
    mutationFn: async () => {
      throw new Error('useRequestMediaAccess · Phase 6 폐기 · 앱 로컬 저장 승인 UI 로 이전');
    },
  });
}

/** @deprecated Phase 6 · 서버 · POST /media/{id}/approve · 폐기. */
export function useApproveMediaAccess() {
  return useMutation<MediaAccessRequestResponse, Error, MediaDecisionVars>({
    mutationFn: async () => {
      throw new Error('useApproveMediaAccess · Phase 6 폐기 · 앱 로컬 저장 승인 UI 로 이전');
    },
  });
}

/** @deprecated Phase 6 · 서버 · POST /media/{id}/deny · 폐기. */
export function useDenyMediaAccess() {
  return useMutation<MediaAccessRequestResponse, Error, MediaDecisionVars>({
    mutationFn: async () => {
      throw new Error('useDenyMediaAccess · Phase 6 폐기 · 앱 로컬 저장 승인 UI 로 이전');
    },
  });
}
