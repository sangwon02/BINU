import { useCallback, useMemo, useRef, useState } from 'react';

import { generateFileKey, PLAIN_CHUNK_SIZE } from '@/crypto/chunked-file-crypto';
import {
  completeMediaUpload,
  createMediaUpload,
  encryptFileToTemp,
  deleteTempFile,
  uploadEncryptedBlob,
} from '@/features/media/large-media-transfer';
import { translate } from '@/features/i18n/language-store';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';
import {
  MEDIA_PROGRESS_PHASE,
  createProgressThrottle,
  newMediaSendProgressKey,
  useMediaProgressStore,
  useMediaSendProgressKey,
} from '@/features/media/media-progress-store';
import type { PickedVideoRef } from '@/features/media/normal-media-picker';

import type { MediaSendProgress } from './chat-room-model';
import { albumTagJson, type MediaAlbumTag } from './normal-media-body-codec';

/**
 * 큰 동영상 전송 — **청크 암호화 → 블롭 업로드 → 참조 한 줄 전송**.
 *
 * ## 왜 별도 경로인가
 *
 * 일반채팅의 기존 미디어 경로는 파일을 통째로 메모리에 올려 한 번에 봉인하고 한 번의
 * PUT 으로 올린다. 사진·짧은 영상에는 충분하지만 큰 동영상에서는 읽는 순간 앱이 죽고,
 * 무엇보다 **진행률을 만들 지점이 없다**(한 덩어리라 0% 아니면 100%).
 *
 * 그래서 큰 동영상만 비밀채팅 대용량 기능이 쓰던 청크 파이프라인(`large-media-transfer`)을
 * 그대로 태운다. RAM 은 청크 하나 크기로 일정하고, 암호화·업로드 각각에서 진행률이 나온다.
 * **기존 경로는 손대지 않는다** — 호출부가 파일 크기로 갈릴 뿐이다.
 *
 * 크기 상한(2GB)·저장공간·네이티브 AES 검사는 `encryptFileToTemp` 가 시작 전에 건다.
 * 여기서는 그 사유를 {@link UseNormalLargeVideoSend.failureReason} 로 흘려 줄 뿐이다 —
 * 게이트를 한 군데(공용 전송 모듈)에만 두어야 비밀채팅 경로와 규칙이 어긋나지 않는다.
 *
 * ## 메시지는 그대로 텍스트 경로다
 *
 * 업로드가 끝나면 파일키가 담긴 작은 JSON(`media_ref`)을 만들어 **평범한 텍스트 메시지로**
 * 보낸다. 파이프라인 입장에서는 그냥 문자열이라 E2EE 배관을 하나도 바꾸지 않는다.
 * 서버는 블롭 암호문과 이 봉투의 암호문만 본다 — 파일키는 E2E 본문 안에만 존재한다.
 */
export interface UseNormalLargeVideoSend {
  /**
   * 진행 중이면 단계, 아니면 null.
   *
   * ⚠️ `fraction` 은 **단계가 바뀔 때만** 갱신된다(그 단계의 시작값). 실시간 비율은
   * 이 state 가 아니라 진행률 스토어({@link progressKey})에 흐른다 — 예전엔 1% 마다
   * 이 state 를 갱신했고, 그러면 이 훅을 쓰는 **스레드 화면 전체**가 1% 마다 다시
   * 그려졌다(메시지 목록·입력창·헤더 전부). 이 필드는 이제 "전송 중인가"(첨부 잠금
   * `attachBusy`)와 단계 판정에만 쓴다.
   */
  progress: MediaSendProgress | null;
  /** 링이 구독할 진행률 스토어 키. 진행 중이 아니면 null. */
  progressKey: string | null;
  error: Error | null;
  /**
   * 마지막 실패의 **사용자에게 그대로 보여 줄 수 있는** 한국어 사유.
   * 크기 초과·저장공간 부족·네이티브 암호화 모듈 부재는 여기에 구체적으로 담긴다
   * (화면은 이 값이 있으면 그걸, 없으면 자기 기본 문구를 띄우면 된다).
   */
  failureReason: string | null;
  /**
   * 위 사유를 **지금 이 순간** 읽는다.
   *
   * ⚠️ `failureReason` 은 렌더 상태라 `await prepareLargeVideo(...)` 바로 뒤에서 읽으면
   * 아직 갱신 전 값(대개 null)이 잡힌다 — 호출부는 실패 사유를 못 보고 뭉뚱그린 기본
   * 문구만 띄우게 된다. 그래서 같은 값을 ref 로도 들고 읽기 함수를 노출한다
   * (`useNormalMediaSend.readLastError` 와 같은 규율).
   */
  readFailureReason(): string | null;
  /**
   * 암호화·업로드를 마치고 **보낼 본문 문자열**(media_ref 봉투)을 돌려준다.
   * 실패하면 null — 호출부는 아무 메시지도 보내지 않는다.
   */
  prepareLargeVideo: (
    conversationId: string,
    picked: PickedVideoRef,
    options?: PrepareLargeVideoOptions,
  ) => Promise<string | null>;
}

export interface PrepareLargeVideoOptions {
  /**
   * 봉투에 말풍선 미리보기(포스터 · 길이)를 싣는다 — **일반채팅만** (2026-10-21).
   * 비밀채팅은 미리보기가 잠금 없이 말풍선에 보이면 안 되므로 싣지 않는다.
   */
  includePreview?: boolean;
  /** 여러 개를 한 번에 보낸 동영상 묶음 표식 — 봉투의 `album` 칸에 싣는다(2026-11-07). */
  album?: MediaAlbumTag;
}

/** 포스터를 기다리는 상한 — 미리보기 때문에 전송이 멈추면 안 된다. 늦으면 길이만 싣는다. */
export const LARGE_VIDEO_PREVIEW_WAIT_MS = 3000;

async function previewWithin(
  task: Promise<PickedVideoRef['thumbnailTask'] extends Promise<infer T> ? T : never>,
  ms: number,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      task.catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function useNormalLargeVideoSend(scope?: string): UseNormalLargeVideoSend {
  const [localKey, setLocalKey] = useState<string | null>(null);
  const sendScope = scope === undefined ? undefined : `${scope}:video`;
  const progressKey = useMediaSendProgressKey(sendScope, localKey);
  const phase = useMediaProgressStore((s) =>
    progressKey === null ? null : (s.byKey.get(progressKey)?.phase ?? null),
  );
  const progress = useMemo<MediaSendProgress | null>(
    () => (phase === 'encrypting' || phase === 'uploading' ? { phase, fraction: 0 } : null),
    [phase],
  );
  const [error, setError] = useState<Error | null>(null);
  const [failureReason, setFailureReason] = useState<string | null>(null);
  // state 와 같은 값을 ref 로도 들고 있는다 — 이유는 readFailureReason 주석 참조.
  const failureReasonRef = useRef<string | null>(null);
  const rememberFailure = useCallback((reason: string | null) => {
    failureReasonRef.current = reason;
    setFailureReason(reason);
  }, []);
  // 방을 나가도 업로드와 진행률은 유지하고, 재진입한 화면이 같은 키를 구독한다.

  const prepareLargeVideo = useCallback(
    async (
      conversationId: string,
      picked: PickedVideoRef,
      options: PrepareLargeVideoOptions = {},
    ): Promise<string | null> => {
      setError(null);
      rememberFailure(null);
      const key = newMediaSendProgressKey();
      setLocalKey(key);
      // 대용량 경로는 두 단계 모두 **실측 진행률이 있다** — 청크 루프(암호화)와
      // 네이티브 업로드 태스크가 각각 콜백을 준다. 인라인 경로와 달리 불확정이 아니다.
      useMediaProgressStore.getState().start(key, MEDIA_PROGRESS_PHASE.encrypting, {
        sendScope,
        // 이 경로는 정의상 동영상만 탄다(대용량 스트리밍 전송).
        isVideo: true,
        ratio: 0,
        bytesTotal: picked.size,
        label: picked.name.length > 0 ? picked.name : translate('Video', '동영상'),
      });
      let encryptedUri: string | null = null;
      try {
        const fileKey = generateFileKey();
        // 2% · 100ms 게이트로 스토어에만 흘린다. 컴포넌트 state(`progress`)는 단계가
        // 바뀔 때만 건드린다 — 예전엔 여기서 1% 마다 setState 해서 스레드 전체가
        // 다시 그려졌다.
        const makePhaseSink = (phase: MediaSendProgress['phase']) => {
          const gate = createProgressThrottle();
          return (fraction: number) => {
            if (!gate(fraction)) return;
            useMediaProgressStore.getState().update(key, {
              phase,
              ratio: fraction,
              bytesDone: Math.round(fraction * picked.size),
            });
          };
        };

        // 포스터는 여기서 만들기 시작해 암호화 · 업로드와 나란히 돈다 — 끝난 뒤에는 짧게만 기다린다.
        const previewTask = options.includePreview === true ? picked.thumbnailTask : undefined;

        const enc = await encryptFileToTemp(
          picked.uri,
          picked.size,
          fileKey,
          makePhaseSink('encrypting'),
        );
        encryptedUri = enc.uri;

        useMediaProgressStore
          .getState()
          .update(key, { phase: MEDIA_PROGRESS_PHASE.uploading, ratio: 0, bytesDone: 0 });
        const created = await createMediaUpload(conversationId, enc.encryptedSize);
        await uploadEncryptedBlob(created.upload, enc.uri, makePhaseSink('uploading'));
        await completeMediaUpload(created.media_id);

        // 미리보기 — 픽커가 미리 만들어 둔 포스터(작은 영상만)와 길이. 기다리는 시간은
        // 묶어 둔다: 포스터가 안 와도 동영상은 그대로 보낸다.
        const thumb =
          previewTask !== undefined
            ? await previewWithin(previewTask, LARGE_VIDEO_PREVIEW_WAIT_MS)
            : undefined;
        const durationMs =
          options.includePreview === true ? (thumb?.durationMs ?? picked.durationMs) : undefined;

        return encodeMediaRefPayload({
          ...(durationMs !== undefined && { durationMs }),
          ...(thumb !== undefined && {
            preview: {
              bytes: thumb.bytes,
              ...(thumb.format !== undefined && { format: thumb.format }),
              width: thumb.width,
              height: thumb.height,
            },
          }),
          ...(options.album !== undefined && { album: albumTagJson(options.album) }),
          type: 'video',
          mime: picked.mime,
          name: picked.name,
          size: picked.size,
          mediaId: created.media_id,
          fileKey,
          chunkSize: PLAIN_CHUNK_SIZE,
          chunkCount: enc.chunkCount,
        });
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        // ⚠️ release 에서도 남긴다. 예전엔 여기서 조용히 삼켜서, 사용자에게는 Alert 만
        // 뜨고 **로그에는 아무 흔적이 없었다** — 큰 동영상이 왜 안 갔는지 기기 로그로
        // 되짚을 방법이 없었다(2026-09-02 노트8: 암호화까지 성공한 뒤 여기서 끊겼는데
        // logcat 이 조용해 원인 추적에 시간을 태웠다).
        console.warn('[large-media] 전송 실패:', err.message, err.stack ?? '');
        setError(err);
        rememberFailure(err.message.length > 0 ? err.message : null);
        return null;
      } finally {
        // 암호문 임시 파일은 업로드 성공/실패와 무관하게 지운다 — 캐시에 원본 크기의
        // 사본이 남으면 저장공간이 조용히 찬다.
        if (encryptedUri !== null) await deleteTempFile(encryptedUri).catch(() => {});
        // 성공/실패 모두 링을 거둔다. 실패 사유는 호출부가 `readFailureReason()` 으로
        // 읽어 Alert 로 띄우는 기존 규율 그대로다(전송 실패에는 되돌릴 재시도 동작이
        // 아직 없어, 스토어에 실패 엔트리를 남기면 지울 사람이 없다).
        useMediaProgressStore.getState().clear(key);
        setLocalKey((current) => (current === key ? null : current));
      }
    },
    [rememberFailure, sendScope],
  );

  const readFailureReason = useCallback((): string | null => failureReasonRef.current, []);

  return { progress, progressKey, error, failureReason, readFailureReason, prepareLargeVideo };
}
