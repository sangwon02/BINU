import { useEffect, useMemo } from 'react';
import { drmPhotoName, isDrmMedia, SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { useKAuthorSessionStore } from '../k-author-session-store';
import { useGroupKAuthorSessionStore } from '../group-kauthor-session-store';
import { DrmViewerModal } from '@/features/media/drm-viewer-modal';
import { useSecretModuleStore } from '../secret-module-store';
import { useSecretVaultStore } from '../secret-vault-store';
import type { MediaBody } from '@/crypto/normal/media';
import { mediaPreviewSourceOf } from '@/features/media/media-preview-model';
import { MediaPreviewOverlay } from '@/features/media/media-preview-overlay';
import { useNormalMediaDownload } from '@/features/chats/use-normal-media-download';
import { useT } from '@/features/i18n/language-store';

/**
 * 비밀방 signal 라우팅 축. 비밀 1:1 은 서버 방 개념이 없어 `peerUserId` 로,
 * 비밀 그룹은 `roomId` 로 relay 된다 (`usePostSignal` 계약 · 서버 라우팅 규칙과 일치).
 */
export type SecretSignalAxis = 'peer' | 'room';

export interface SecretMediaModalProps {
  /** Current message authorization, rechecked when author keys/room state change. */
  accessAllowed?: boolean;
  body: MediaBody;
  messageIdBytes: Uint8Array;
  messageIdHex: string;
  senderId: string;
  /** 봉투에 실려 온 원본 파일명. 문서는 이게 있어야 제목·저장 이름이 제대로 나온다. */
  filename?: string;
  conversationId: string;
  selfId: string;
  /** 저장 승인 signal 을 어느 축으로 보낼지 · 1:1 'peer' · 그룹 'room'. */
  signalAxis: SecretSignalAxis;
  /**
   * 라우팅 슬롯에 실을 값 — 미지정이면 `conversationId`.
   *
   * 비밀 1:1 은 방장별 방 분리 이후 `conversationId` 가 방 id(`sd_…`)라 서버가 모른다.
   * 상대 username 을 여기로 따로 받아 peer 축으로 보낸다.
   */
  signalTargetId?: string;
  onClose: () => void;
}

/** 비밀방 첨부를 키·모듈 접근 검사 후 앱 내부 뷰어로 연다. */
export function SecretMediaModal(props: SecretMediaModalProps) {
  const { onClose } = props;
  const modulePhase = useSecretModuleStore((s) => s.phase);
  const vaultPhase = useSecretVaultStore((s) => s.phase);
  const directKey = useKAuthorSessionStore((s) =>
    s.cache.get(props.senderId)?.get(props.conversationId),
  );
  const groupKey = useGroupKAuthorSessionStore((s) =>
    s.cache.get(props.conversationId)?.get(props.senderId),
  );
  const missingFileKey =
    props.body.contentType === SECRET_DRM_MIME &&
    !(props.signalAxis === 'room' ? groupKey : directKey);
  // Non-DRM fallbacks (video, audio, unsupported documents) must not bypass the
  // same secret-room gate merely because their MIME is not DRM.
  const blocked =
    props.accessAllowed !== true ||
    missingFileKey ||
    modulePhase !== 'ready' ||
    vaultPhase !== 'open';
  useEffect(() => {
    if (blocked) onClose();
  }, [blocked, onClose]);
  return blocked ? null : <SecretMediaModalContent {...props} />;
}

function SecretMediaModalContent({
  body,
  messageIdBytes,
  senderId,
  filename,
  conversationId,
  signalAxis,
  onClose,
}: SecretMediaModalProps) {
  const secretFile = useMemo(
    () =>
      body.contentType === SECRET_DRM_MIME
        ? {
            context: {
              kind: signalAxis === 'room' ? ('group' as const) : ('direct' as const),
              conversationId,
              authorId: senderId,
            },
            messageId: messageIdBytes,
          }
        : undefined,
    [body.contentType, signalAxis, conversationId, senderId, messageIdBytes],
  );
  const { state, localUri, error, download, cancelled, progressKey } = useNormalMediaDownload(
    body,
    messageIdBytes,
    {
      fileName: filename,
      // 비밀방 규율 · 평문 임시 파일은 이 모달 수명만큼만 (언마운트 즉시 삭제 + 시작 sweep).
      secretRoom: true,
      // 복호된 바이트는 방 수명만큼 RAM 에 남는다 — 같은 미디어를 다시 열 때
      // 재다운로드·재복호를 건너뛴다. 디스크 창은 위 규율 그대로다.
      secretRoomId: conversationId,
    },
  );
  const preview = useMemo(() => mediaPreviewSourceOf(body), [body]);
  const t = useT();

  useEffect(() => {
    // `cancelled` 를 같이 봐야 한다 — 사용자가 링의 ✕ 로 끊으면 state 는 `idle` 로
    // 돌아가는데, state 만 보면 그 자리에서 곧바로 다시 받아 취소가 성립하지 않는다
    // (말풍선 쪽 자동 다운로드가 이미 같은 규율을 쓴다 · normal-media-message-bubble).
    if (state === 'idle' && !cancelled) void download();
  }, [state, cancelled, download]);

  if (isDrmMedia(body.contentType)) {
    // 사진은 일반방 사진 뷰어와 같은 상단 줄(파일명 · ✕)로, 문서는 예전 그대로(아래 [닫기]).
    const photo = drmPhotoName(filename);
    return (
      <DrmViewerModal
        {...(photo !== null && { title: photo, subtitle: t('Photo', '사진') })}
        {...(secretFile ? { secret: secretFile } : {})}
        localUri={localUri}
        error={error?.message}
        onRetry={() => void download()}
        onClose={onClose}
      />
    );
  }

  return (
    <MediaPreviewOverlay
      visible
      onClose={onClose}
      contentType={body.contentType}
      {...(filename !== undefined && { filename })}
      sizeBytes={body.originalSize}
      localUri={localUri}
      state={state}
      error={error}
      onRetry={() => void download()}
      preview={preview}
      {...(progressKey !== null && { progressKey })}
    />
  );
}
