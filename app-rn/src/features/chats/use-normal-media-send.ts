/**
 * useNormalMediaSend · Phase 1 M9 B5 (PROTOCOL_SPEC § 11).
 *
 * PickedFile → mediaSeal + upload_ticket + PUT → MediaBody (봉투 plaintext 로 · 삽입 준비).
 * 이 hook 은 · use-normal-conversation.ts 가 · adopt 하기 위한 · 재사용 unit.
 * (이번 슬라이스에서 · use-normal-conversation.ts 자체는 · 수정하지 · 않는다.)
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  MEDIA_MAX_TOTAL_BYTES,
  MediaSizeExceeded,
  THUMBNAIL_MAX_INLINE_BYTES,
  type MediaBody,
} from '@/crypto/normal/media';
import { INLINE_MEDIA_MAX_BYTES } from '@/crypto/normal/media/media';
import { randomBytes } from '@/crypto/normal/primitives';
import {
  MEDIA_PROGRESS_PHASE,
  newMediaSendProgressKey,
  useMediaProgressStore,
  useMediaSendProgressKey,
} from '@/features/media/media-progress-store';
import { mediaFileName } from '@/features/media/media-file-naming';
import type { PickedFile } from '@/features/media/normal-media-picker';
import { uploadNormalMedia } from '@/features/media/normal-media-upload';
import { protectDrmFile } from '@/features/media/drm-client';
import {
  assertDrmSize,
  DRM_MIME,
  drmFilename,
  isDrmSupportedFile,
  SECRET_DRM_MIME,
} from '@/features/media/drm-policy';
import type { SecretDrmContext } from '@/crypto/secret-drm-file';
import { translate } from '@/features/i18n/language-store';
import { assertSecretDrmAccess, protectSecretDrmBytes } from '@/features/media/secret-drm-access';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { useSecretVaultStore } from '@/features/module/option-b/secret-vault-store';

export interface EpochMediaContext {
  kind: 'epoch';
  conversationId: string;
  authorId: string;
  isOpen: () => boolean;
}

function assertSecretAccess(context: SecretDrmContext | EpochMediaContext | undefined): void {
  if (context === undefined) return;
  if (context.kind !== 'epoch') {
    assertSecretDrmAccess(context);
    return;
  }
  if (
    useSecretModuleStore.getState().phase !== 'ready' ||
    useSecretVaultStore.getState().phase !== 'open' ||
    !context.isOpen()
  )
    throw new Error(
      translate(
        'Connect your security module and unlock the secret chat.',
        '보안 모듈을 연결하고 비밀채팅 잠금을 해제해 주세요.',
      ),
    );
}

/** send 결과 · caller 가 · 봉투 · plaintext 로 · 넣기 직전 · 여기 · MediaBody 를 · 소비. */
export interface NormalMediaSendResult {
  mediaBody: MediaBody;
  /** 서버로 · 나간 · ciphertext · 대략 크기 · (originalSize + tag 16B, padding 무시). */
  ciphertextSize: number;
  /** 봉인이 · 사용한 · 16B messageId · 상위가 · outer envelope 에도 · 반드시 · 그대로 · 사용. */
  messageId: Uint8Array;
  /** DRM package name (<original>.binu), preserved in the encrypted message envelope. */
  fileName?: string;
}

/** hook 반환 · UI 가 · 구독. */
export interface UseNormalMediaSend {
  uploading: boolean;
  /** 마지막 upload 실패 시 · Error · 성공하면 · null. */
  error: Error | null;
  /**
   * 마지막 실패 원인을 **동기적으로** 읽는다.
   *
   * `error` state 는 `await sendMedia(...)` 가 돌아온 시점엔 아직 반영되지 않은
   * 렌더의 값이라, 호출부가 그 자리에서 읽으면 늘 null 이다. 그래서 원인을 잃고
   * "업로드 중 오류가 발생했습니다" 만 띄웠다 — 파일이 100MB 를 넘겨서 막힌
   * 경우에도 사용자는 이유를 알 수 없었다.
   */
  readLastError(): Error | null;
  /**
   * picked file · 을 · 봉인 · 업로드.
   * @returns 성공 시 · NormalMediaSendResult · 실패 시 · null (`readLastError()` 에 · 원인).
   */
  sendMedia(picked: PickedFile): Promise<NormalMediaSendResult | null>;
  /**
   * 파일 I/O 전에 **진행률 자리를 먼저 잡는다.**
   *
   * 인라인 경로는 `readPickedBytes` 가 파일 전체를 base64 로 읽어 디코드한 뒤에야
   * `sendMedia` 로 들어온다 — 40MB 짜리면 그 사이가 몇 초다. 그동안 화면에는 아무
   * 표시도 없어서 "전송 버튼을 눌렀는데 5초 뒤에야 로딩바가 뜬다" 가 됐다.
   *
   * 호출부는 파일을 읽기 **전에** 이걸 부르고, 뒤이어 `sendMedia` 를 부르면 된다.
   * `sendMedia` 는 새 키를 만드는 대신 여기서 잡아 둔 키를 그대로 이어 쓴다 —
   * 그래야 링이 중간에 다른 키로 갈아타며 깜빡이지 않는다.
   *
   * 읽기가 실패해 `sendMedia` 까지 못 가는 경우를 위해 {@link cancelPreflight} 가 있다.
   */
  beginPreflight(init: { label: string; bytesTotal: number; isVideo: boolean }): void;
  /** 위에서 잡아 둔 자리를 되돌린다 — `sendMedia` 를 부르지 못하고 끝날 때. */
  cancelPreflight(): void;

  /**
   * 진행 중인 전송의 진행률 스토어 키(없으면 null). 화면은 이 키로 링을 구독한다 —
   * 진행 **값**은 zustand 가 들고 있어서 단계가 바뀔 때만 이 훅이 리렌더를 낸다.
   */
  progressKey: string | null;
}

/** Readers are the peer username or the current group's canonical member usernames. */
export function useNormalMediaSend(
  readers: string[] = [],
  secret?: SecretDrmContext | EpochMediaContext,
  scope?: string,
): UseNormalMediaSend {
  const readersRef = useRef(readers);
  const secretRef = useRef(secret);
  useEffect(() => {
    readersRef.current = readers;
    secretRef.current = secret;
  }, [readers, secret]);
  const [error, setError] = useState<Error | null>(null);
  const [localKey, setLocalKey] = useState<string | null>(null);
  const sendScope = scope === undefined ? undefined : `${scope}:inline`;
  const progressKey = useMediaSendProgressKey(sendScope, localKey);
  const uploading = progressKey !== null;
  // state 와 같은 값을 ref 로도 들고 있는다 — 위 `readLastError` 주석 참조.
  const lastErrorRef = useRef<Error | null>(null);
  // beginPreflight 가 잡아 둔 키 — sendMedia 가 이어받는다(위 주석 참조).
  const preflightKeyRef = useRef<string | null>(null);
  // 업로드는 화면 밖에서도 계속된다. 진행률도 작업이 끝날 때만 정리한다.

  const beginPreflight = useCallback(
    (init: { label: string; bytesTotal: number; isVideo: boolean }) => {
      const key = newMediaSendProgressKey();
      preflightKeyRef.current = key;
      setLocalKey(key);
      useMediaProgressStore.getState().start(key, MEDIA_PROGRESS_PHASE.encrypting, {
        sendScope,
        ratio: null,
        bytesTotal: init.bytesTotal,
        label: init.label,
        isVideo: init.isVideo,
      });
    },
    [sendScope],
  );

  const cancelPreflight = useCallback(() => {
    const key = preflightKeyRef.current;
    preflightKeyRef.current = null;
    if (key === null) return;
    useMediaProgressStore.getState().clear(key);
    setLocalKey((current) => (current === key ? null : current));
  }, []);

  const sendMedia = useCallback(
    async (picked: PickedFile): Promise<NormalMediaSendResult | null> => {
      setError(null);
      lastErrorRef.current = null;
      // 전송 1건당 로컬 키. 서버 messageId 는 아직 없고(봉인 전이다), 인라인 경로가
      // 만드는 16B messageId 를 써도 되지만 대용량 경로와 키 규약을 하나로 맞춘다.
      // 호출부가 파일을 읽기 전에 자리를 잡아 뒀으면 그 키를 이어 쓴다.
      const key = preflightKeyRef.current ?? newMediaSendProgressKey();
      preflightKeyRef.current = null;
      const store = useMediaProgressStore.getState();
      setLocalKey(key);
      // ratio: null — 봉인·업로드 둘 다 진행률을 낼 수 없다(§ UploadNormalMediaHooks).
      //
      // ⚠️ 이 시점은 아직 봉인 전이다. `uploadNormalMedia` 는 먼저 upload_ticket 을
      // 받아 오므로(네트워크 왕복) 그 구간까지 '암호화 중' 으로 덮인다. 티켓 발급은
      // 사용자에게 설명할 이름이 없는 준비 구간이라 별도 단계를 만들지 않고, 대신
      // **실제 봉인이 시작될 때** 아래 `onSealStart` 가 같은 단계를 다시 찍어 준다 —
      // 그래야 `normal-media-upload` 의 "봉인 직전 한 프레임 양보" 가 실제로 돈다.
      store.start(key, MEDIA_PROGRESS_PHASE.encrypting, {
        sendScope,
        ratio: null,
        bytesTotal: picked.bytes.length,
        label: mediaFileName({ filename: picked.fileName, contentType: picked.contentType }),
        // 방 안 '보내는 중' 말풍선은 동영상에만 뜬다 — 이 경로는 사진·문서도 탄다.
        isVideo: picked.contentType.startsWith('video/'),
      });
      let protectedFile: Awaited<ReturnType<typeof protectDrmFile>> | undefined;
      let secretBytes: Uint8Array | undefined;
      try {
        const context = secretRef.current;
        // 일반 1:1·그룹은 기존 E2EE 첨부를 보낸다. 비밀방만 DRM + K_author.
        const drm =
          context !== undefined && isDrmSupportedFile(picked.fileName, picked.contentType);
        const filename = drm
          ? drmFilename(picked.fileName, picked.contentType)
          : mediaFileName({ filename: picked.fileName, contentType: picked.contentType });
        if (drm) assertDrmSize(picked.bytes.length);
        else if (picked.bytes.length > INLINE_MEDIA_MAX_BYTES)
          throw new MediaSizeExceeded(picked.bytes.length, INLINE_MEDIA_MAX_BYTES);
        // MEDIA_MAX_TOTAL_BYTES · 단일 · 게이트. 초과 시 · MediaSizeExceeded · 서버 ·
        // Pydantic Field · 2차 · 게이트가 · 있어도 · 여기서 · 먼저 · 리젝트하면 · 업로드
        // · 네트워크 · 낭비 · 없음. (숫자를 · 주석에 · 박지 · 않는다 — 상한이 · 바뀔 때마다
        // 주석만 · 옛 값으로 · 남는다.)
        if (picked.bytes.length > MEDIA_MAX_TOTAL_BYTES) {
          throw new MediaSizeExceeded(picked.bytes.length);
        }
        const messageId = randomBytes(16);
        assertSecretAccess(context);
        // DRM-capable formats must not silently downgrade on a failed DRM request.
        // Other formats retain the original end-to-end media envelope and viewer.
        if (drm) {
          protectedFile = await protectDrmFile(filename, picked.bytes, readersRef.current);
          // Recheck the live key after network I/O: never downgrade if the module detached.
          assertSecretAccess(context);
          if (context && context.kind !== 'epoch')
            secretBytes = protectSecretDrmBytes(context, messageId, protectedFile.bytes);
        }
        const thumbnail = picked.thumbnail;
        const body = await uploadNormalMedia(
          {
            fileBytes: drm ? (secretBytes ?? protectedFile!.bytes) : picked.bytes,
            contentType: drm
              ? context?.kind === 'epoch'
                ? DRM_MIME
                : SECRET_DRM_MIME
              : picked.contentType,
            messageId,
            ...(!drm && thumbnail && thumbnail.bytes.length <= THUMBNAIL_MAX_INLINE_BYTES
              ? {
                  thumbnail: {
                    inlineBlob: thumbnail.bytes,
                    width: thumbnail.width,
                    height: thumbnail.height,
                    ...(thumbnail.format ? { format: thumbnail.format } : {}),
                    ...(thumbnail.durationMs ? { durationMs: thumbnail.durationMs } : {}),
                  },
                }
              : {}),
          },
          {
            // 티켓 발급이 끝나고 **진짜 봉인이 시작되는** 지점. 이 훅이 없으면
            // `uploadNormalMedia` 의 프레임 양보 블록이 통째로 죽은 코드가 되고,
            // mediaSeal 이 JS 스레드를 잡는 동안 '암호화 중' 링은 그려질 기회를
            // 얻지 못한다.
            onSealStart: () =>
              useMediaProgressStore
                .getState()
                .update(key, { phase: MEDIA_PROGRESS_PHASE.encrypting, ratio: null }),
            onUploadStart: () =>
              useMediaProgressStore
                .getState()
                .update(key, { phase: MEDIA_PROGRESS_PHASE.uploading, ratio: null }),
          },
        );
        if (context?.kind === 'epoch') assertSecretAccess(context);
        // AES-GCM tag 16B · padding 은 · 여기서는 · 무시 (§ 11.2 STEP 2 padding 규모는 · 250B bucket).
        const ciphertextSize = body.originalSize + 16;
        const result: NormalMediaSendResult = { mediaBody: body, ciphertextSize, messageId };
        result.fileName = drm ? filename + '.binu' : filename;
        return result;
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        lastErrorRef.current = err;
        setError(err);
        return null;
      } finally {
        protectedFile?.bytes.fill(0);
        secretBytes?.fill(0);
        // 성공이든 실패든 링은 여기서 사라진다. 전송 실패는 호출부가 `readLastError()`
        // 로 사유를 읽어 Alert 를 띄우는 기존 규율 그대로다 — 스토어에 실패 엔트리를
        // 남겨 두면 (되돌릴 재시도 동작이 없는 자리라) 지울 사람이 없어 누수가 된다.
        useMediaProgressStore.getState().clear(key);
        setLocalKey((current) => (current === key ? null : current));
      }
    },
    [sendScope],
  );

  const readLastError = useCallback((): Error | null => lastErrorRef.current, []);

  return {
    uploading,
    error,
    readLastError,
    sendMedia,
    beginPreflight,
    cancelPreflight,
    progressKey,
  };
}
