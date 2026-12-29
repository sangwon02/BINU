import { encryptedSize } from '@/crypto/chunked-file-crypto';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cacheDirectory,
  deleteAsync,
  EncodingType,
  writeAsStringAsync,
} from 'expo-file-system/legacy';
import { useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import Pdf from 'react-native-pdf';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useSafeInsets } from '@/theme/use-safe-insets';

import { bytesToUtf8 } from '@noble/ciphers/utils.js';

import { ApiRequestError } from '@/api/client';
import { useMessageHistory } from '@/api/hooks/useMessages';
import { toBase64 } from '@/crypto/encoding';
import { decryptToBytes } from '@/crypto/message-crypto';
import { useViewerVideoProps } from '@/features/chats/components/screen-lock-cover';
import { secretMessageStore } from '@/features/chats/secret-message-store-instance';
import type { SecretInboundFrame } from '@/features/chats/secret-room-model';
import { LargeMediaBlocked } from '@/features/media/large-media-policy';
import {
  decryptFileToTemp,
  deleteTempFile,
  ensureEncryptedBlob,
  getMediaDownloadUrl,
  LargeMediaCancelled,
} from '@/features/media/large-media-transfer';
import {
  decodeMediaRefPayloadOrNull,
  decodeSecretMediaSnapshots,
  MEDIA_KIND,
  mediaRefFileKey,
  type MediaRefPayload,
  type MediaSnapshot,
} from '@/features/media/media-envelope';
import { translate, useT } from '@/features/i18n/language-store';
import { MediaProgressRing } from '@/features/media/components/media-progress-ring';
import {
  MEDIA_PROGRESS_PHASE,
  createProgressThrottle,
  mediaBlobProgressKey,
  type MediaProgressPhase,
  useMediaProgress,
  useMediaProgressStore,
} from '@/features/media/media-progress-store';
import {
  imageDataUri,
  isImageRenderable,
  mediaRenderPlaceholder,
} from '@/features/media/media-render';
import { SECRET_PDF_TMP_PREFIX, SECRET_VIDEO_TMP_PREFIX } from '@/features/media/media-file-naming';
import { saveFileUriToGallery } from '@/features/media/normal-media-transfer';
import { SECURE_MEDIA_CAPTURE_TAG } from '@/features/media/screen-capture-guard';
import { useScreenCaptureGuard } from '@/features/media/use-screen-capture-guard';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';
import {
  buildSecureMediaUiState,
  deriveMediaAccessStatus,
  isMediaViewable,
  MEDIA_ACCESS_STATUS,
  type MediaAccessStatus,
} from '@/features/media/secure-media-model';
import { useModuleStore } from '@/store/module-store';
import { palette } from '@/theme/colors';
import { useTheme } from '@/theme';
import { dsColor } from '@/theme/design-system';

/**
 * SecureMediaViewer — full-screen protected-media viewer (legacy
 * SecureMediaViewerScreen + the protected-media access state machine, docs §10).
 *
 * Security model (QA-3 acceptance):
 *  - Byte-render gates on the message frame's SERVER-confirmed `access_status`
 *    (`isMediaViewable(deriveMediaAccessStatus(...))`) — NEVER the route param.
 *  - Plaintext bytes live only in the RAM SecretMediaCache; this screen decrypts
 *    its one message (sender's room key) and decodes the envelope. On unmount, or
 *    when the context gate wipes the key/cache, the cache zero-fills the bytes and
 *    the viewer falls back to the locked state (auto-close).
 *  - FLAG_SECURE parity: block screen capture while focused (Android prevents,
 *    iOS detect-only).
 *  - Close-only; no save/share. Image renders RAM-only; video/PDF render is
 *    deferred to the Phase-4 native build (#62) — their bytes still decode/cache.
 */
export interface SecureMediaViewerScreenProps {
  messageId: string;
  conversationId: string;
  /** Non-authoritative seed for the gate UI before the messages query resolves. */
  initialStatus?: MediaAccessStatus;
  /** Debug demo opt-out of capture blocking (legacy BINU_ALLOW_SCREEN_CAPTURE). */
  allowScreenCapture?: boolean;
  /**
   * When true, the source of truth is the local encrypted-at-rest store, not the
   * server messages history (secret rooms are ephemeral relay on the server; the
   * sender owns their history). The server `access_status` gate is bypassed —
   * Phase 1 secret media is unconditionally viewable in-thread. Save-to-gallery
   * approval (Phase 2) will layer on top.
   */
  isSecretRoom?: boolean;
  /**
   * P2-CD 이후 · 비밀 1:1 · 서버 방 없음 · save-request signal · peer 축 · 발신.
   * 비밀 그룹은 · 서버 방 (secret_group) · 있으므로 · false (기본) · 로 · roomId 축.
   * 라우팅 (`/media/[messageId].tsx`) 에서 · 대화 타입 · 판정 후 · 전달.
   */
  isPeerAxis?: boolean;
}

interface ViewerFrame {
  ciphertextBody: string;
  bodyNonce: string;
  senderUserId: string;
  accessStatus?: string | null;
  requiresSenderApproval?: boolean;
  expiresAt?: string | null;
}

function isExpired(expiresAt: string | null | undefined): boolean {
  if (!expiresAt) return false;
  const millis = Date.parse(expiresAt);
  return !Number.isNaN(millis) && millis <= Date.now();
}

export function SecureMediaViewerScreen({
  messageId,
  conversationId,
  initialStatus,
  allowScreenCapture,
  isSecretRoom = false,
}: SecureMediaViewerScreenProps) {
  const t = useT();
  const theme = useTheme();
  const router = useRouter();
  const queryClient = useQueryClient();
  // 뷰어 상태의 루트는 맨 `View` 라 상단 인셋이 붙지 않는다 — 그대로 두면 상단바
  // (✕ · 저장)가 상태바 밑으로 파고들어 시계·배터리와 겹친다. 하단은 손대지
  // 않는다(사진·버튼 위치는 기존 그대로).
  const insets = useSafeInsets();

  // Normal chats: the server messages history is the source of truth
  // (server_confirmed `access_status`, ciphertext, sender).
  const messagesQuery = useMessageHistory(isSecretRoom ? '' : conversationId);
  // Secret chats: the local ciphertext-at-rest store is the source of truth —
  // the server keeps only ephemeral relay so a POST /messages GET returns
  // nothing meaningful for secret rooms. Load the frame from SQLCipher.
  const secretFrameQuery = useQuery({
    queryKey: ['secret-frame-viewer', conversationId, messageId],
    queryFn: async () => {
      const frames = await secretMessageStore.loadRoom(conversationId);
      return frames.find((f) => f.id === messageId) ?? null;
    },
    // Fast path: the thread already loaded the whole room into
    // `['secret-persisted', roomId]` — reuse it so the viewer doesn't wait a
    // second SQLCipher round-trip. Falls back to `queryFn` only for cold
    // opens (deep-link, viewer opened before the thread renders).
    initialData: () => {
      const cached = queryClient.getQueryData<SecretInboundFrame[]>([
        'secret-persisted',
        conversationId,
      ]);
      if (!cached) return undefined;
      // "Not found in room cache" is DIFFERENT from "no frame exists" — a
      // freshly sent / received frame is in SQLCipher but not yet in the
      // thread's query cache. Return undefined so the queryFn runs and hits
      // the store instead of caching a false-negative.
      return cached.find((f) => f.id === messageId) ?? undefined;
    },
    staleTime: Infinity,
    // 로컬(SQLCipher) 읽기 — 오프라인에도 프레임이 뜨게 온라인 게이팅에서 분리한다
    // (스레드의 persisted 쿼리와 동일 규율). 네트워크 의존 없음.
    networkMode: 'always',
    enabled: isSecretRoom && conversationId.length > 0 && messageId.length > 0,
  });

  const frame = useMemo<ViewerFrame | null>(() => {
    if (isSecretRoom) {
      const f = secretFrameQuery.data;
      if (!f) return null;
      return {
        ciphertextBody: f.ciphertextBody,
        bodyNonce: f.bodyNonce,
        senderUserId: f.senderUserId,
      };
    }
    const m = messagesQuery.data?.find((mm) => mm.message_id === messageId);
    if (!m || !m.ciphertext_body || !m.body_nonce) return null;
    return {
      ciphertextBody: m.ciphertext_body,
      bodyNonce: m.body_nonce,
      senderUserId: m.sender_user_id,
      accessStatus: m.access_status,
      requiresSenderApproval: m.requires_sender_approval,
      expiresAt: m.expires_at,
    };
  }, [isSecretRoom, secretFrameQuery.data, messagesQuery.data, messageId]);

  // Server-confirmed access state — the ONLY thing that may unlock bytes for
  // NORMAL rooms. Secret rooms bypass this gate (Phase 1: unconditional inline
  // preview; Phase 2 layers save-to-gallery approval separately).
  const serverStatus = deriveMediaAccessStatus({
    messageAccessStatus: frame?.accessStatus,
    protectedMedia: frame?.requiresSenderApproval,
    expired: isExpired(frame?.expiresAt),
  });
  const viewableByServer = isSecretRoom
    ? frame != null
    : frame != null && isMediaViewable(serverStatus);

  // Is the sender's room key resident? (context gate wipes it on module-off.)
  const senderKeyPresent = useModuleStore((s) =>
    frame ? s.getSenderRoomKey(conversationId, frame.senderUserId) !== null : false,
  );
  const getSenderRoomKey = useModuleStore((s) => s.getSenderRoomKey);

  const putMedia = useSecretMediaCache((s) => s.put);
  const removeMedia = useSecretMediaCache((s) => s.remove);
  const snapshots = useSecretMediaCache((s) => s.entries.get(messageId)?.snapshots);
  // LARGE video (media_ref envelope): the body carries only a blob reference +
  // file key — bytes never enter the RAM cache; LargeVideoContent streams them
  // through temp files instead.
  const [mediaRef, setMediaRef] = useState<MediaRefPayload | null>(null);

  useScreenCaptureGuard(SECURE_MEDIA_CAPTURE_TAG, allowScreenCapture);

  // Decrypt + decode this message's media into the RAM cache once viewable.
  // Runs in an async continuation (PdfContent/VideoContent pattern) so the
  // GCM work and the media_ref setState stay out of the synchronous effect body.
  useEffect(() => {
    if (!viewableByServer || !frame) return undefined;
    if (snapshots || mediaRef) return undefined; // already decoded
    let cancelled = false;
    void (async () => {
      const key = getSenderRoomKey(conversationId, frame.senderUserId);
      if (!key) return;
      const bytes = decryptToBytes(frame.ciphertextBody, frame.bodyNonce, key);
      if (!bytes || cancelled) return;
      const decoded = decodeSecretMediaSnapshots(bytes);
      if (decoded.length > 0) {
        putMedia(messageId, conversationId, decoded);
        return;
      }
      // Not an inline envelope — try the v2 media_ref (large video blob).
      let text: string | null = null;
      try {
        text = bytesToUtf8(bytes);
      } catch {
        text = null;
      }
      const ref = text === null ? null : decodeMediaRefPayloadOrNull(text);
      if (ref && !cancelled) setMediaRef(ref);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    viewableByServer,
    senderKeyPresent,
    snapshots,
    mediaRef,
    frame,
    conversationId,
    messageId,
    getSenderRoomKey,
    putMedia,
  ]);

  // Context gate (§S15): the sender's key was wiped mid-view (module-off / peer-off
  // / room leave). Fail closed — zero-fill this message's plaintext and auto-close.
  // The media_ref path holds no RAM bytes, but the file key came from the same
  // wiped context → drop it and close; LargeVideoContent's unmount deletes files.
  useEffect(() => {
    if (frame != null && viewableByServer && !senderKeyPresent && (snapshots || mediaRef)) {
      if (snapshots) removeMedia(messageId);
      // mediaRef needs no explicit reset: router.back() unmounts this screen
      // (state dies) and LargeVideoContent's unmount deletes its temp files.
      router.back();
    }
  }, [
    frame,
    viewableByServer,
    senderKeyPresent,
    snapshots,
    mediaRef,
    messageId,
    removeMedia,
    router,
  ]);

  // Wipe (zero-fill) this message's plaintext when leaving the viewer.
  useEffect(() => () => removeMedia(messageId), [messageId, removeMedia]);

  const onClose = useCallback(() => router.back(), [router]);

  // --- Secret-room loading: SQLCipher loadRoom + envelope decode happens off the
  // main thread. Show a neutral spinner so the misleading `보호 미디어` gated UI
  // (server access-status text) never flashes for secret rooms — they have no
  // server access gate.
  if (isSecretRoom && secretFrameQuery.isLoading) {
    return (
      <View style={[styles.viewerRoot, { paddingTop: insets.top }]}>
        <View style={styles.topBar}>
          <View />
          <View style={styles.topButtons}>
            <CloseButton onPress={onClose} />
          </View>
        </View>
        <View style={styles.frame}>
          <ActivityIndicator color={palette.binuLime} />
          <Text style={styles.frameNote}>{t('Preparing media…', '미디어 준비 중…')}</Text>
        </View>
      </View>
    );
  }

  // --- Viewable: render from RAM (image now; video/PDF placeholder → #62) -------
  if (viewableByServer) {
    return (
      <View style={[styles.viewerRoot, { paddingTop: insets.top }]}>
        <View style={styles.topBar}>
          {snapshots && snapshots.length > 1 ? (
            <Text style={styles.pageLabel}>{`1 / ${snapshots.length}`}</Text>
          ) : (
            <View />
          )}
          <View style={styles.topButtons}>
            <CloseButton onPress={onClose} />
          </View>
        </View>
        <View style={styles.frame}>
          {mediaRef ? (
            <LargeVideoContent refPayload={mediaRef} keyPresent={senderKeyPresent} />
          ) : (
            <MediaContent snapshots={snapshots} keyPresent={senderKeyPresent} />
          )}
        </View>
      </View>
    );
  }

  // --- Gated: server says not-yet-approved → show state + (re)request -----------
  const ui = buildSecureMediaUiState({
    messageId,
    status: frame ? serverStatus : (initialStatus ?? serverStatus),
  });
  const waiting = ui.status === MEDIA_ACCESS_STATUS.waitingApproval;

  return (
    <SafeAreaView style={[styles.gateRoot, { backgroundColor: theme.colors.background }]}>
      <View style={styles.gateContent}>
        <Text style={styles.lock}>🔒</Text>
        <Text style={[styles.gateTitle, { color: theme.colors.onBackground }]}>{ui.title}</Text>
        <Text style={[styles.gateCaption, { color: theme.colors.onSurfaceVariant }]}>
          {ui.caption}
        </Text>

        {waiting ? <ActivityIndicator color={palette.binuLime} /> : null}

        {/* [열람 요청] 버튼을 제거했다 (2026-08-09).
            그 버튼은 `useRequestMediaAccess` 를 불렀는데, 그 훅은 Phase 6 에서 서버
            경로(`POST /media/{id}/request-access`)가 폐기되면서 **무조건 throw 하는
            shim** 이 됐다. 누르면 요청은 나가지 않고 스피너만 돌다가 mutation 이 에러
            상태로 주저앉는다 — 사용자는 요청이 갔다고 믿고 영영 기다린다.

            살아 있는 승인 축(`features/media/save-request-store.ts`)으로 갈아끼우지
            않은 이유: 그쪽은 **갤러리 저장** 승인이고(뷰어 상단 [저장] 버튼이 이미
            그 축을 탄다), 여기 게이트는 **열람** 승인이다. 뜻이 다른 두 승인을 한
            버튼에 묶으면 "저장을 허용했더니 열람까지 열렸다" 가 된다. 열람 승인 축이
            서버에 다시 생기기 전까지는 상태를 정직하게 안내만 한다. */}
        {ui.canRequest ? (
          <Text
            testID="media-gate-no-request"
            style={[styles.gateCaption, { color: theme.colors.onSurfaceVariant }]}
          >
            {t(
              'The sender has to allow this before you can view it. Ask them in the chat.',
              '보낸 사람이 허용해야 볼 수 있어요. 대화방에서 직접 요청해 주세요.',
            )}
          </Text>
        ) : null}

        <Pressable onPress={onClose} accessibilityRole="button">
          <Text style={[styles.leave, { color: theme.colors.onSurfaceVariant }]}>
            {t('Close', '닫기')}
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

interface MediaContentProps {
  snapshots: MediaSnapshot[] | undefined;
  keyPresent: boolean;
}

function MediaContent({ snapshots, keyPresent }: MediaContentProps) {
  const t = useT();
  // Key wiped by the context gate (module-off / leave) → plaintext is gone.
  if (!keyPresent) {
    return (
      <Text style={styles.frameNote}>
        {t('This media is no longer available', '미디어가 더 이상 표시되지 않습니다')}
      </Text>
    );
  }
  if (!snapshots || snapshots.length === 0) {
    return <ActivityIndicator color={palette.binuLime} />;
  }
  const first = snapshots[0];
  if (isImageRenderable(first.kind)) {
    return (
      <Image source={{ uri: imageDataUri(first) }} style={styles.image} resizeMode="contain" />
    );
  }
  if (first.kind === MEDIA_KIND.pdf) {
    return <PdfContent snapshot={first} />;
  }
  if (first.kind === MEDIA_KIND.video) {
    return <VideoContent snapshot={first} />;
  }
  if (first.kind === MEDIA_KIND.document) {
    return <DocumentCard snapshot={first} />;
  }
  return <Text style={styles.frameNote}>{mediaRenderPlaceholder(first.kind)}</Text>;
}

/**
 * Inline PDF viewer via `react-native-pdf` (pdfium under the hood — same
 * renderer family as the Kotlin `PdfRenderer` path). RN's react-native-pdf
 * cannot render straight from a base64 data URI on Android (PdfRenderer needs
 * a ParcelFileDescriptor), so we write the plaintext bytes to an app-private
 * cache file, hand the file URI to `<Pdf/>`, and delete it on unmount. The
 * file lives strictly inside the app sandbox — no other app can read it —
 * and its lifetime is scoped to the viewer mount (§S15 fail-closed on leave).
 */
function PdfContent({ snapshot }: { snapshot: MediaSnapshot }) {
  const t = useT();
  const [fileUri, setFileUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const safeName = snapshot.name.length > 0 ? snapshot.name : 'secret.pdf';
    // Suffix keeps concurrent viewers from clobbering each other.
    const path = `${cacheDirectory ?? ''}${SECRET_PDF_TMP_PREFIX}${Date.now()}-${safeName}`;
    void (async () => {
      try {
        await writeAsStringAsync(path, toBase64(snapshot.bytes), {
          encoding: EncodingType.Base64,
        });
        if (!cancelled) setFileUri(path);
      } catch {
        if (!cancelled)
          setError(translate('Couldn’t prepare the PDF.', 'PDF 를 준비하지 못했습니다.'));
      }
    })();
    return () => {
      cancelled = true;
      void deleteAsync(path, { idempotent: true });
    };
  }, [snapshot]);

  if (error) return <Text style={styles.frameNote}>{error}</Text>;
  if (!fileUri) {
    return (
      <View style={styles.pdfLoading}>
        <ActivityIndicator color={palette.binuLime} />
        <Text style={styles.frameNote}>{t('Preparing PDF…', 'PDF 준비 중…')}</Text>
      </View>
    );
  }
  return (
    <Pdf
      source={{ uri: fileUri, cache: false }}
      style={styles.pdf}
      trustAllCerts={false}
      renderActivityIndicator={() => <ActivityIndicator color={palette.binuLime} size="large" />}
      onError={() => setError(t('Couldn’t display the PDF.', 'PDF 렌더에 실패했습니다.'))}
    />
  );
}

/**
 * Inline video player via `expo-video`. Like PdfContent, expo-video needs a URI
 * source (no ByteArray / data-URI), so the decrypted plaintext is written to an
 * app-private cache file, the file URI handed to <VideoView>, and the file
 * deleted on unmount. The temp file lives strictly inside the app sandbox and
 * its lifetime is scoped to the viewer mount — the module-off / leave context
 * gate unmounts this viewer (§S15 fail-closed), so no plaintext video survives
 * module removal. Reused download-approval path saves the plaintext separately.
 */
function VideoContent({ snapshot }: { snapshot: MediaSnapshot }) {
  const t = useT();
  const [fileUri, setFileUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const safeName = snapshot.name.length > 0 ? snapshot.name : 'secret.mp4';
    // Suffix keeps concurrent viewers from clobbering each other.
    const path = `${cacheDirectory ?? ''}${SECRET_VIDEO_TMP_PREFIX}${Date.now()}-${safeName}`;
    void (async () => {
      try {
        await writeAsStringAsync(path, toBase64(snapshot.bytes), {
          encoding: EncodingType.Base64,
        });
        if (!cancelled) setFileUri(path);
      } catch {
        if (!cancelled) {
          setError(translate('Couldn’t prepare the video.', '동영상을 준비하지 못했습니다.'));
        }
      }
    })();
    return () => {
      cancelled = true;
      void deleteAsync(path, { idempotent: true });
    };
  }, [snapshot]);

  // null source until the temp file is ready; expo-video replaces on change.
  const player = useVideoPlayer(fileUri, (instance) => {
    instance.loop = false;
  });

  if (error) return <Text style={styles.frameNote}>{error}</Text>;
  if (!fileUri) {
    return (
      <View style={styles.pdfLoading}>
        <ActivityIndicator color={palette.binuLime} />
        <Text style={styles.frameNote}>{t('Preparing video…', '동영상 준비 중…')}</Text>
      </View>
    );
  }
  return <VideoView player={player} style={styles.video} contentFit="contain" nativeControls />;
}

/**
 * LARGE video via the media_ref blob path: presigned download of the sealed
 * blob → chunked decrypt to a playable plaintext temp file → expo-video.
 * RAM stays O(chunk); both temp files live strictly inside the app cache and
 * are deleted on unmount (and swept at app start after a crash). Same §S15
 * posture as VideoContent — the context gate unmounts this component, so no
 * plaintext survives module removal.
 */
/**
 * media_ref(대용량 동영상) 재생 — 다운로드 → 청크 복호 → 재생을 한 컴포넌트가 맡는다.
 * 라이브 일반채팅 스레드도 같은 봉투를 받으므로 그대로 재사용한다(중복 구현 금지).
 */
export function LargeVideoContent({
  refPayload,
  keyPresent,
  allowSave = false,
}: {
  refPayload: MediaRefPayload;
  keyPresent: boolean;
  /** 일반방에서만 true. 비밀방은 승인 없는 저장을 허용하지 않는다. */
  allowSave?: boolean;
}) {
  const t = useT();
  const [fileUri, setFileUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const viewerVideoProps = useViewerVideoProps();
  const saveInFlight = useRef<Promise<boolean> | null>(null);
  // 인라인 첨부와 **같은 스토어·같은 링**을 쓴다. 예전엔 이 화면만 `"복호화 중 70%"`
  // 문자열 한 줄이었고, 말풍선 쪽은 그 값을 볼 방법이 아예 없었다.
  const progressKey = mediaBlobProgressKey(refPayload.media_id);
  const progress = useMediaProgress(progressKey);

  useEffect(() => {
    let cancelled = false;
    /**
     * 복호된 **평문** 임시 파일. cleanup 이 나중에 읽어야 하므로 effect 지역 변수가
     * 아니라 컨테이너에 담는다.
     *
     * 예전엔 `let plainUri` 였는데, 값이 채워지는 시점은 `decryptFileToTemp` 가 **끝난
     * 뒤**다. 복호 도중 모달/뷰어를 닫으면 cleanup 은 그때의 스냅샷(null)만 보고 지나가고,
     * 뒤늦게 만들어진 최대 2GB 짜리 평문 mp4 가 캐시에 그대로 남았다 — 이 컴포넌트가
     * 보장한다고 적어 둔 "no plaintext outlives the viewer"(§S15)가 깨진 자리다.
     */
    const live: { uri: string | null } = { uri: null };
    // 닫으면 **전송을 실제로 끊는다.** 예전엔 `cancelled` 가 setState 만 막아서, 모달을
    // 닫아도 GB 급 다운로드/복호가 끝까지 돌면서 화면에는 아무 표시도 남지 않았다.
    const controller = new AbortController();
    const key = mediaBlobProgressKey(refPayload.media_id);
    const store = useMediaProgressStore.getState();
    // 대용량은 두 단계 모두 실측이다 — 다운로드는 네이티브 task, 복호는 16MiB 청크 루프.
    store.start(key, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0, bytesTotal: refPayload.size });
    // 지금 어느 단계인가. 복호로 넘어간 뒤 큐에 남아 있던 다운로드 프레임이 도착하면
    // 단계가 '받는 중' 으로 되감기므로, 자기 단계가 끝난 sink 는 조용히 버린다.
    let stage: MediaProgressPhase = MEDIA_PROGRESS_PHASE.downloading;
    const phaseSink = (phase: MediaProgressPhase) => {
      const gate = createProgressThrottle();
      return (fraction: number) => {
        if (cancelled || stage !== phase || !gate(fraction)) return;
        useMediaProgressStore.getState().update(key, {
          phase,
          ratio: fraction,
          bytesDone: Math.round(fraction * refPayload.size),
        });
      };
    };
    void (async () => {
      try {
        const fileKey = mediaRefFileKey(refPayload);
        if (!fileKey) throw new Error('media_ref file key malformed');
        const src = await getMediaDownloadUrl(refPayload.media_id);
        // Cached ciphertext blob — a re-open reuses it instead of re-downloading.
        // 캐시 히트면 `ensureEncryptedBlob` 이 곧바로 fraction=1 을 보고한다.
        const blob = await ensureEncryptedBlob(
          refPayload.media_id,
          src,
          phaseSink(MEDIA_PROGRESS_PHASE.downloading),
          controller.signal,
          // 잘린 캐시를 완성본으로 믿지 않도록 기대 크기를 넘긴다(§ ensureEncryptedBlob).
          encryptedSize(refPayload.size, refPayload.chunk_size),
        );
        if (cancelled) return;
        stage = MEDIA_PROGRESS_PHASE.decrypting;
        useMediaProgressStore
          .getState()
          .update(key, { phase: MEDIA_PROGRESS_PHASE.decrypting, ratio: 0, bytesDone: 0 });
        const dec = await decryptFileToTemp(
          blob.uris,
          {
            plainSize: refPayload.size,
            chunkSize: refPayload.chunk_size,
            chunkCount: refPayload.chunk_count,
            fileKey,
          },
          phaseSink(MEDIA_PROGRESS_PHASE.decrypting),
          controller.signal,
        );
        useMediaProgressStore.getState().clear(key);
        if (cancelled) {
          // 이미 닫혔다 — cleanup 은 이 파일을 볼 수 없었으므로 **여기서 직접** 지운다.
          // (복호가 청크 경계에서 끊기면 `decryptFileToTemp` 이 스스로 지우지만,
          //  마지막 청크 직후에 닫히는 창은 여기서 막는다.)
          void deleteTempFile(dec.uri);
          return;
        }
        live.uri = dec.uri;
        setFileUri(dec.uri);
      } catch (err) {
        useMediaProgressStore.getState().clear(key);
        // 사용자가 닫아서 끊긴 것은 실패가 아니다 — 볼 사람도 없는 화면에 오류를 쓰지 않는다.
        if (!cancelled && !(err instanceof LargeMediaCancelled)) {
          // ⚠️ 원인을 반드시 남긴다. 예전엔 여기서 조용히 삼키고 화면에만 "동영상을
          // 준비하지 못했습니다" 를 띄워서, 제보를 받아도 로그에 아무 단서가 없었다.
          console.warn('[secure-media] 재생 준비 실패 ·', String(err));
          // 30-day blob TTL: an expired/removed blob comes back 404.
          const gone = err instanceof ApiRequestError && (err.status === 404 || err.status === 410);
          // 시작 전 게이트(저장공간 부족·네이티브 암호화 모듈 부재)는 사용자가 직접
          // 고칠 수 있는 문제다 — "준비하지 못했습니다" 로 뭉개면 원인을 알 수 없다.
          if (gone) {
            setError(
              translate('This video is past its storage period.', '보관 기간이 지난 동영상입니다.'),
            );
          } else if (err instanceof LargeMediaBlocked) setError(err.message);
          else setError(translate('Couldn’t prepare the video.', '동영상을 준비하지 못했습니다.'));
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      // 재생 진행률 엔트리는 이 화면이 소유한다 — 중간에 닫히면 회수한다(누수 금지).
      // 저장([저장] 버튼) 진행률은 **다른 키**(`mediaBlobSaveProgressKey`)라 여기서
      // 건드리지 않는다 — 예전엔 같은 키를 공유해 재생을 닫는 것만으로 아직 몇 분
      // 남은 저장의 링까지 사라졌다.
      useMediaProgressStore.getState().clear(key);
      // Keep the cached ciphertext blob for a fast re-open; only the plaintext
      // temp is wiped on close (§S15 — no plaintext outlives the viewer).
      // 아직 복호가 도는 중이라 파일이 없을 수도 있다 — 그 경우는 위 async 쪽이
      // `cancelled` 를 보고 자기가 만든 파일을 스스로 지운다.
      if (live.uri !== null) {
        const uri = live.uri;
        const pending = saveInFlight.current;
        if (pending)
          void pending.then(
            () => deleteTempFile(uri),
            () => deleteTempFile(uri),
          );
        else void deleteTempFile(uri);
      }
    };
  }, [refPayload]);

  // null source until the plaintext temp file is ready (mirrors VideoContent).
  const player = useVideoPlayer(fileUri, (instance) => {
    instance.loop = false;
  });

  if (!keyPresent) {
    return (
      <Text style={styles.frameNote}>
        {t('This media is no longer available', '미디어가 더 이상 표시되지 않습니다')}
      </Text>
    );
  }
  if (error) return <Text style={styles.frameNote}>{error}</Text>;
  if (!fileUri) {
    return (
      <View style={styles.pdfLoading}>
        {progress !== null ? (
          <MediaProgressRing progress={progress} size={72} strokeWidth={5} />
        ) : (
          <>
            <ActivityIndicator color={palette.binuLime} />
            <Text style={styles.frameNote}>{t('Preparing download…', '다운로드 준비 중…')}</Text>
          </>
        )}
      </View>
    );
  }
  const save = async (): Promise<void> => {
    if (!allowSave || !fileUri || saveInFlight.current) return;
    const pending = saveFileUriToGallery(fileUri);
    saveInFlight.current = pending;
    setSaving(true);
    try {
      const saved = await pending;
      Alert.alert(
        saved ? translate('Saved', '저장 완료') : translate('Can’t Save', '저장 불가'),
        saved
          ? translate('Saved to your device.', '기기에 저장했습니다.')
          : translate('Check the storage permission.', '저장 권한을 확인해 주세요.'),
      );
    } catch {
      Alert.alert(
        translate('Save Failed', '저장 실패'),
        translate('Couldn’t save the video.', '동영상을 저장하지 못했습니다.'),
      );
    } finally {
      saveInFlight.current = null;
      setSaving(false);
    }
  };
  return (
    <View style={styles.largeVideoContainer}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="contain"
        nativeControls
        {...viewerVideoProps}
      />
      {allowSave ? (
        <Pressable
          onPress={() => void save()}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel={t('Save video', '동영상 저장')}
          testID="large-video-save"
          style={styles.largeVideoSave}
        >
          <Text style={styles.largeVideoSaveLabel}>
            {saving ? t('Saving…', '저장 중…') : t('Save', '저장')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Non-preview document card (HWP / Word / Excel / …). Modern RN has no
 * in-process renderer for these formats — the viewer shows the filename +
 * size and directs the receiver to hit [저장] and open the file in an
 * external app after the sender approves.
 */
function DocumentCard({ snapshot }: { snapshot: MediaSnapshot }) {
  const t = useT();
  const kb = Math.max(1, Math.round(snapshot.bytes.length / 1024));
  const displaySize = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
  return (
    <View style={styles.docCard}>
      <Text style={styles.docIcon}>📄</Text>
      <Text style={styles.docName} numberOfLines={2}>
        {snapshot.name || t('Document', '문서')}
      </Text>
      <Text style={styles.docMeta}>{displaySize}</Text>
      <Text style={styles.frameNote}>{mediaRenderPlaceholder(snapshot.kind)}</Text>
    </View>
  );
}

function CloseButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={styles.closeBtn}>
      <Text style={styles.closeGlyph}>✕</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  viewerRoot: { flex: 1, backgroundColor: '#000000' },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 12,
  },
  pageLabel: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  frame: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  image: { width: '100%', height: '100%' },
  pdf: { flex: 1, width: '100%', backgroundColor: '#000000' },
  video: { flex: 1, width: '100%', backgroundColor: '#000000' },
  largeVideoContainer: { flex: 1, width: '100%' },
  largeVideoSave: {
    alignSelf: 'center',
    paddingHorizontal: 24,
    paddingVertical: 10,
    marginBottom: 12,
    borderRadius: 8,
    backgroundColor: palette.binuLime,
  },
  largeVideoSaveLabel: { color: dsColor.neutral.n800, fontSize: 14, fontWeight: '700' },
  pdfLoading: { alignItems: 'center', gap: 10 },
  docCard: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 24,
  },
  docIcon: { fontSize: 56 },
  docName: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  docMeta: { color: dsColor.neutral.n300, fontSize: 13 },
  frameNote: { color: 'rgba(255,255,255,0.85)', fontSize: 14, textAlign: 'center' },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  closeGlyph: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  topButtons: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  gateRoot: { flex: 1 },
  gateContent: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 32,
  },
  lock: { fontSize: 44 },
  gateTitle: { fontSize: 17, fontWeight: '600' },
  gateCaption: { fontSize: 14, textAlign: 'center' },
  leave: { fontSize: 14, paddingVertical: 4 },
});
