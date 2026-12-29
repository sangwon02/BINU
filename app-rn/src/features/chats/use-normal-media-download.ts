/**
 * useNormalMediaDownload · Phase 1 M9 B5 (PROTOCOL_SPEC § 11.3).
 *
 * MediaBody · outer messageId · 을 · 입력으로 · CDN 다운로드 · 복호 · plaintext 를 ·
 * expo-file-system 캐시에 · 저장 · 로컬 URI 를 · 노출. Image · Video · Audio · Document
 * 뷰어가 · uri 를 · 그대로 · 소비.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { MediaBody } from '@/crypto/normal/media/media';
import {
  NORMAL_MEDIA_TMP_PREFIX,
  SECRET_MEDIA_TMP_PREFIX,
  extensionForMime,
  mediaFileName,
} from '@/features/media/media-file-naming';
import {
  MEDIA_PROGRESS_PHASE,
  createProgressThrottle,
  mediaReceiveProgressKey,
  useMediaProgressStore,
} from '@/features/media/media-progress-store';
import { translate } from '@/features/i18n/language-store';
import { downloadNormalMedia } from '@/features/media/normal-media-download';
import { useSecretPlaintextCache } from '@/features/media/secret-plaintext-cache';

import { messageIdBytesToHex } from './normal-media-body-codec';

/** 다운로드 상태 · UI 이 · 그림. */
export type NormalMediaDownloadState = 'idle' | 'loading' | 'ready' | 'error';

export interface UseNormalMediaDownload {
  state: NormalMediaDownloadState;
  /** 성공 시 · file:// URI · 사용 완료 후 · UI 는 · deleteTempFile 로 · 정리 권장. */
  localUri: string | null;
  error: Error | null;
  /** 실제 다운로드 트리거 · (bubble tap · viewer mount 등). */
  download(): Promise<void>;
  /**
   * 사용자가 링의 ✕ 로 **직접 끊었다.** state 는 `idle` 로 돌아가지만 이것과는
   * 구분해야 한다 — 자동 다운로드(사진)는 `idle` 을 보면 곧바로 다시 받으므로,
   * 이 플래그가 없으면 ✕ 를 눌러도 즉시 재시작해 취소가 성립하지 않는다.
   * 다음 `download()` 호출에서 해제된다.
   */
  cancelled: boolean;
  /**
   * 진행률 스토어 키. 말풍선/뷰어가 이 키로 링을 구독한다 — 값 자체는 이 훅이 아니라
   * zustand 가 들고 있어서, 1% 마다 이 훅을 쓰는 컴포넌트가 다시 그려지지 않는다.
   * body/messageId 가 없으면 null.
   */
  progressKey: string | null;
}

/**
 * 받는 쪽 진행률 키 — 봉투 messageId 의 hex. 말풍선 row 의 `messageId` 와 같은 값이라
 * 스레드 말풍선과 (비밀방) 모달 뷰어가 같은 링을 본다.
 */
export function mediaDownloadProgressKey(messageId: Uint8Array): string {
  return mediaReceiveProgressKey(messageIdBytesToHex(messageId));
}

export interface NormalMediaDownloadOptions {
  /**
   * 봉투에 실려 온 원본 파일명. 임시 파일을 **이 이름으로** 만든다.
   *
   * 임시 파일 이름이 곧 공유 시트/다른 앱이 보게 되는 이름이다. 예전엔 MIME 만으로
   * 이름을 지었고 문서 MIME 은 표에 없어서 전부 `normal-media-….bin` 이 됐다 —
   * 저장에 성공해도 한글·워드가 열 수 없는 파일이었다.
   */
  fileName?: string | undefined;
  /**
   * 비밀방 규율 (2026-08-06). true 면:
   *  - 평문 임시 파일 prefix 가 `secret-media-` 로 바뀌어 앱 시작 sweep 대상이 되고
   *  - 이 훅이 언마운트되는 순간(뷰어 닫힘) 임시 파일을 즉시 삭제한다.
   *
   * 일반방 기본값 false — 일반방은 Signal 과 같은 로컬 보관 UX 라 캐시를 남긴다.
   * 비밀방은 "평문은 뷰어 수명만큼만" 이 전제라, 이 옵션 없이는 K_author 회수가
   * 디스크의 평문 사본 앞에서 무력해진다.
   */
  secretRoom?: boolean;
  /**
   * 비밀방 RAM 평문 캐시의 **방 축**. `secretRoom` 과 함께 줄 때만 의미가 있다.
   *
   * 주면 복호된 바이트를 방 수명만큼 RAM 에 들고 있다가, 같은 미디어를 다시 열 때
   * 네트워크·복호 없이 임시 파일만 다시 쓴다. 방 폭파/나가기가 이 축으로 지운다
   * (`secret-room-purge` → `clearConversation`).
   *
   * ⚠️ 디스크 노출 창은 그대로다 — 임시 파일은 여전히 뷰어 수명만큼만 존재한다.
   * 안 주면 예전 동작(열 때마다 재다운로드)이라 안전한 쪽으로 떨어진다.
   */
  secretRoomId?: string;
}

/**
 * body/messageId 중 하나가 · null 이면 · idle 을 · 유지. 상위가 · 실제 · 값을 · 확보
 * 하는 · 즉시 · download() 호출.
 */
export function useNormalMediaDownload(
  body: MediaBody | null,
  messageId: Uint8Array | null,
  options?: NormalMediaDownloadOptions,
): UseNormalMediaDownload {
  const preferredName = options?.fileName;
  const secretRoom = options?.secretRoom === true;
  const secretRoomId = options?.secretRoomId;

  /**
   * 이미 받아 둔 파일이면 **첫 렌더부터** `ready` 로 시작한다.
   *
   * ⚠️ 회귀 (2026-08-30 실기기): 캐시 조회가 `download()` 안에만 있었다. 파일이
   * 디스크에 멀쩡히 있어도 이 훅은 `idle` 로 시작해서, 사용자는 다운로드를 **한 번
   * 더 눌러야** 볼 수 있었다. 방에 머무는 동안은 state 가 `ready` 로 남아 증상이
   * 안 보이다가, **방을 나갔다 오거나 앱을 껐다 켜면** 언마운트로 state 가 초기화돼
   * 다운로드 UI 가 다시 뜬다 — 사용자에게는 "받았는데 또 받으라고 한다" 로 보인다.
   *
   * effect 가 아니라 `useState` 초기화인 이유: 조회가 동기(`file.exists`)라 첫 렌더
   * 안에서 끝나고, effect 에서 setState 하면 연쇄 렌더가 된다(React Compiler 가
   * 막는다). 마운트 1회만 도는 것도 이 자리의 의미와 정확히 맞다.
   *
   * 네트워크는 타지 않는다. 비밀방은 제외 — 평문을 디스크에 재사용하지 않는 것이
   * 그쪽 전제다(`download()` 의 같은 분기 주석 참고).
   *
   * body/messageId 가 아직 null 이라 여기서 못 잡는 경우는 상위가 값을 확보한 뒤
   * 부르는 `download()` 가 같은 캐시 조회로 처리한다.
   */
  const [initialCachedUri] = useState<string | null>(() =>
    secretRoom || messageId === null || body === null
      ? null
      : findCachedNormalMedia(normalMediaCacheKey(messageId), body.contentType, preferredName),
  );
  const [state, setState] = useState<NormalMediaDownloadState>(
    initialCachedUri !== null ? 'ready' : 'idle',
  );
  const [localUri, setLocalUri] = useState<string | null>(initialCachedUri);
  const [error, setError] = useState<Error | null>(null);
  const [cancelled, setCancelled] = useState(false);

  // 비밀방 · 평문 임시 파일의 수명 = 이 훅(뷰어)의 수명. 언마운트 후 download 가
  // 늦게 완료되는 race 도 unmountedRef 로 잡는다 (파일을 만들자마자 지운다).
  const liveUriRef = useRef<string | null>(null);
  const unmountedRef = useRef(false);
  useEffect(() => {
    if (!secretRoom) return undefined;
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      const uri = liveUriRef.current;
      liveUriRef.current = null;
      if (uri !== null) void deleteNormalMediaTempFile(uri);
    };
  }, [secretRoom]);

  const progressKey = useMemo(
    () => (messageId === null ? null : mediaDownloadProgressKey(messageId)),
    [messageId],
  );

  /**
   * 진행 중인 다운로드의 취소 손잡이. **ref 로 들고 있어야** 언마운트 정리에서
   * 실제로 끊을 수 있다 — 예전엔 `download()` 지역 변수라, 방을 나가거나 뷰어를
   * 닫으면 스토어 엔트리만 지워지고 네이티브 다운로드는 수백 MB 를 끝까지 받았다
   * (사용자가 보는 것: 링 없음 = 아무 일도 안 함 / 실제: 전송 중).
   */
  const controllerRef = useRef<AbortController | null>(null);
  /**
   * **이 인스턴스가 실제로 download() 를 시작했는가.**
   *
   * 키(`recv:<hex>`)는 메시지에 고정이라 같은 메시지를 두 인스턴스가 함께 볼 수 있다 —
   * 비밀방이 정확히 그렇다(previewOnly 말풍선 + `SecretMediaModal` 이 같은 훅을
   * 같은 messageId 로 부른다). 그때 다운로드를 **하지 않는** 말풍선까지 언마운트 정리로
   * `clear` 를 부르면(FlatList 윈도우 밖으로 밀리는 순간) 모달이 받는 중이던 엔트리가
   * 사라지고, 이후 콜백은 `update` 의 부재 가드에 막혀 링이 영구히 증발한다.
   * 소유자만 정리한다.
   */
  const ownsProgressRef = useRef(false);

  // 진행률 엔트리는 **다운로드를 시작한** 인스턴스가 소유한다 — 언마운트 시 전송을
  // 실제로 끊고 엔트리를 지운다(누수 금지). 끊고 나서 지우는 순서가 중요하다:
  // 반대로 하면 abort 로 떨어지는 실패 콜백이 지워진 키에 다시 쓰려고 든다.
  useEffect(() => {
    if (progressKey === null) return undefined;
    return () => {
      if (!ownsProgressRef.current) return;
      ownsProgressRef.current = false;
      controllerRef.current?.abort();
      controllerRef.current = null;
      useMediaProgressStore.getState().clear(progressKey);
    };
  }, [progressKey]);

  const download = useCallback(async (): Promise<void> => {
    if (body === null || messageId === null) return;
    // 이미 받아 둔 파일이 있으면 **네트워크를 아예 타지 않는다.** 링도 띄우지
    // 않는다 — 진행률을 보여줄 진행이 없다. 비밀방은 건너뛴다(평문을 재사용하지
    // 않는 것이 그쪽 전제다).
    if (!secretRoom) {
      const cached = findCachedNormalMedia(
        normalMediaCacheKey(messageId),
        body.contentType,
        preferredName,
      );
      if (cached !== null) {
        setError(null);
        setCancelled(false);
        setLocalUri(cached);
        setState('ready');
        return;
      }
    }
    // 비밀방: 평문은 디스크에 재사용하지 않지만 **RAM 에는 방 수명만큼** 남아 있다.
    // 있으면 네트워크·복호를 건너뛰고 임시 파일만 다시 쓴다(로컬 쓰기 한 번).
    if (secretRoom && secretRoomId !== undefined && secretRoomId !== '') {
      const hot = useSecretPlaintextCache.getState().get(messageIdBytesToHex(messageId));
      if (hot !== undefined) {
        setError(null);
        setCancelled(false);
        setState('loading');
        try {
          const uri = await writeToTempFile(
            hot.bytes,
            hot.contentType,
            preferredName,
            SECRET_MEDIA_TMP_PREFIX,
          );
          if (unmountedRef.current) {
            void deleteNormalMediaTempFile(uri);
            return;
          }
          liveUriRef.current = uri;
          setLocalUri(uri);
          setState('ready');
          return;
        } catch {
          // 임시 파일을 못 썼다 — 아래 정상 경로로 떨어져 처음부터 받는다.
        }
      }
    }
    const key = mediaDownloadProgressKey(messageId);
    const store = useMediaProgressStore.getState();
    setState('loading');
    setError(null);
    setCancelled(false);
    // 다운로드 단계만 실제로 끊을 수 있다 — 복호는 시작되면 동기라 중단점이 없다.
    const controller = new AbortController();
    controllerRef.current = controller;
    ownsProgressRef.current = true;
    // 다운로드 시작 시점에는 총 바이트를 아직 모른다(서버 헤더가 알려 준다). 봉투가
    // 아는 **원본 크기**를 먼저 넣어 두면 링 밑 보조 문구가 처음부터 채워진다.
    store.start(key, MEDIA_PROGRESS_PHASE.downloading, {
      ratio: null,
      bytesDone: 0,
      bytesTotal: body.originalSize,
      cancellable: true,
    });
    store.registerCancel(key, () => controller.abort());
    // 2% · 100ms 게이트 — 네이티브 콜백은 초당 수십 번 온다.
    const gate = createProgressThrottle();
    // 복호로 넘어간 뒤 큐에 남아 있던 네이티브 progress 이벤트를 잘라 낸다.
    // 창은 실제로 열려 있다 — `downloadNormalMedia` 는 onDecryptStart 직후 한 프레임을
    // 양보하고(setTimeout 0), 그 사이 expo 콜백이 들어올 수 있다. 그대로 두면
    // `update` 가 phase 는 유지한 채 ratio 만 갈아 '푸는 중 100%' 라는, 있지도 않은
    // 진행률이 박힌 채 복호가 끝날 때까지 멈춰 있는다.
    let decryptStarted = false;
    try {
      const { bytes } = await downloadNormalMedia(body, messageId, {
        signal: controller.signal,
        onDownloadProgress: (p) => {
          if (decryptStarted) return;
          if (!gate(p.fraction)) return;
          useMediaProgressStore.getState().update(key, {
            phase: MEDIA_PROGRESS_PHASE.downloading,
            ratio: p.fraction,
            // ⚠️ 네이티브가 보고하는 total 은 **암호문** 크기(패딩+GCM 태그)라 봉투의
            // 원본 크기보다 크다. 그대로 쓰면 링 밑 문구가 전송 도중 '12.0MB' 에서
            // '12.3MB' 로 슬쩍 커진다. 총량은 봉투 값으로 고정하고 진행 바이트만
            // 비율로 환산한다(대용량 블롭 경로와 같은 규칙).
            bytesDone: Math.round(p.fraction * body.originalSize),
          });
        },
        onDecryptStart: () => {
          decryptStarted = true;
          const s = useMediaProgressStore.getState();
          // 복호는 못 끊는다 — ✕ 를 남겨 두면 눌러도 아무 일이 없다.
          s.registerCancel(key, null);
          // ratio: null = 불확정. mediaOpen 은 통짜 AES-GCM 1회라 중간 지점이 없다.
          // 바이트도 같이 비운다 — 안 그러면 '푸는 중' 밑에 이미 끝난 다운로드의
          // 바이트가 계속 찍혀 진행이 멈춘 것처럼 보인다.
          s.update(key, {
            phase: MEDIA_PROGRESS_PHASE.decrypting,
            ratio: null,
            bytesDone: undefined,
            bytesTotal: undefined,
          });
        },
      });
      if (secretRoom && secretRoomId !== undefined && secretRoomId !== '') {
        // ⚠️ 복사본을 넣는다. 아래 writeToTempFile 이 넘겨받은 배열을 그대로 쓰고,
        // 캐시는 zeroize 로 자기 배열을 0 으로 덮는다 — 같은 배열을 공유하면
        // 방을 나가는 순간 뷰어가 들고 있던 바이트까지 0 이 된다.
        useSecretPlaintextCache.getState().put(messageIdBytesToHex(messageId), {
          conversationId: secretRoomId,
          bytes: bytes.slice(),
          contentType: body.contentType,
        });
      }
      const uri = await writeToTempFile(
        bytes,
        body.contentType,
        preferredName,
        secretRoom ? SECRET_MEDIA_TMP_PREFIX : NORMAL_MEDIA_TMP_PREFIX,
        // 일반방만 경로를 고정한다 — 다음에 열 때 위 조회가 이 파일을 찾는다.
        // 비밀방은 시각+난수 그대로: 뷰어 언마운트에 삭제되므로 재사용이 없고,
        // 같은 메시지를 두 곳(말풍선+모달)에서 열 때 경로가 겹치면 한쪽의 삭제가
        // 다른 쪽의 파일을 지운다.
        secretRoom ? undefined : normalMediaCacheKey(messageId),
      );
      // 전송이 끝났다 — 더 이상 끊을 것도, 정리할 엔트리도 없다(소유권 반납).
      releaseOwnership(controllerRef, ownsProgressRef, controller);
      useMediaProgressStore.getState().clear(key);
      if (secretRoom && unmountedRef.current) {
        // 뷰어가 이미 닫혔다 — 평문을 디스크에 남기지 않는다.
        void deleteNormalMediaTempFile(uri);
        return;
      }
      if (secretRoom) liveUriRef.current = uri;
      setLocalUri(uri);
      setState('ready');
    } catch (e) {
      if (controller.signal.aborted) {
        // 사용자가 ✕ 로, 또는 언마운트 정리가 끊었다 — 오류가 아니다.
        // 다시 탭하면 처음부터 받는다.
        releaseOwnership(controllerRef, ownsProgressRef, controller);
        useMediaProgressStore.getState().clear(key);
        setCancelled(true);
        setState('idle');
        return;
      }
      const err = e instanceof Error ? e : new Error(String(e));
      // 끊을 것은 없어졌지만 **엔트리 소유권은 유지한다** — 링이 '받는 중 실패' 를
      // 그리고, 언마운트되면 그 실패 엔트리도 이 훅이 회수해야 한다(안 그러면 아무도
      // 못 지우는 유령 링이 된다). 다시 탭하면 `start` 가 덮어써서 처음부터 돈다.
      if (controllerRef.current === controller) controllerRef.current = null;
      useMediaProgressStore.getState().fail(key, describeDownloadFailure(err));
      setError(err);
      setState('error');
    }
  }, [body, messageId, preferredName, secretRoom, secretRoomId]);

  return { state, localUri, error, download, cancelled, progressKey };
}

/**
 * 전송이 끝난 뒤 취소 손잡이와 엔트리 소유권을 반납한다.
 *
 * ⚠️ **내가 시작한 전송이 아직 최신일 때만** 반납한다. 사용자가 ✕ → 다시 탭을 빠르게
 * 하면 이전 호출의 catch 가 새 호출의 controller 를 지워, 새 전송을 끊을 수단이
 * 사라진 채 링만 ✕ 를 그리게 된다.
 */
function releaseOwnership(
  controllerRef: { current: AbortController | null },
  ownsRef: { current: boolean },
  mine: AbortController,
): void {
  if (controllerRef.current !== mine) return;
  controllerRef.current = null;
  ownsRef.current = false;
}

/**
 * 링 밑에 그대로 찍히는 한 줄. 말풍선의 `formatError` 와 같은 규칙이다 —
 * MediaDigestMismatch/MediaDecryptFail 을 날것으로 흘리면 사용자에게 의미가 없다.
 */
function describeDownloadFailure(err: Error): string {
  if (err.name === 'MediaDigestMismatch') return translate('Integrity check failed', '무결성 실패');
  if (err.name === 'MediaDecryptFail') return translate('Decryption failed', '복호 실패');
  const msg = err.message.trim();
  return msg.length === 0 ? translate('Download failed', '받기 실패') : msg.slice(0, 40);
}

// ---------------------------------------------------------------------------
// expo-file-system helpers
// ---------------------------------------------------------------------------

/**
 * Prefix · 재기동시 · sweep 이 · 걸어잠글 수 있게 · normal-media 로 · 통일.
 * 정의는 `media-file-naming` 에 있다 — sweep 이 이 훅 모듈을 import 하지 않게 하기
 * 위해서다. 기존 import 경로를 지키려고 여기서 재수출한다.
 */
export { NORMAL_MEDIA_TMP_PREFIX };

/**
 * plaintext bytes → expo-file-system cache 파일 · uri 반환.
 * 뷰어(expo-image / expo-video) 는 · uri 만 · 소비 · Bytes 는 · 이 함수 종료 후 · GC.
 *
 * Note: 정적 · 임포트 (dynamic `await import()` 는 · jest 의 · `--experimental-vm-modules`
 * 없이는 · 실패). RN 은 · 정적 · 임포트도 · 동일하게 · 동작.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
type ExpoFileSystem = typeof import('expo-file-system');
let fsMod: ExpoFileSystem | null = null;
function getFs(): ExpoFileSystem {
  if (fsMod === null) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    fsMod = require('expo-file-system') as ExpoFileSystem;
  }
  return fsMod;
}

/**
 * @param preferredName 봉투에 실려 온 원본 파일명. 주면 **하위 디렉터리를 하나 파서**
 *   그 이름 그대로 저장한다 — 공유 시트에 뜨는 이름이 곧 이 파일명이라, prefix 를
 *   붙여 `normal-media-…-계약서.hwp` 로 만들면 상대가 받은 이름과 달라진다. 디렉터리
 *   이름에 prefix 를 두어 재기동 sweep 대상은 그대로 유지한다.
 * @param prefix 파일/디렉터리 prefix. 일반방 `normal-media-` (영속 캐시) · 비밀방
 *   `secret-media-` (시작 sweep + 뷰어 언마운트 삭제 대상).
 * @param stableKey 주면 시각+난수 대신 **이 값으로 경로를 고정한다**. 같은 메시지가
 *   항상 같은 파일에 떨어져야 `findCachedNormalMedia` 가 찾을 수 있다. 비밀방은
 *   주지 않는다 — 그쪽 평문은 재사용 대상이 아니라 즉시 삭제 대상이다.
 */
export async function writeToTempFile(
  bytes: Uint8Array,
  contentType: string,
  preferredName?: string | undefined,
  prefix: string = NORMAL_MEDIA_TMP_PREFIX,
  stableKey?: string | undefined,
): Promise<string> {
  const { Directory, File, FileMode, Paths } = getFs();
  const unique =
    stableKey !== undefined && stableKey.length > 0
      ? stableKey
      : `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  let file: InstanceType<ExpoFileSystem['File']>;
  if (preferredName !== undefined && preferredName.length > 0) {
    const named = mediaFileName({ filename: preferredName, contentType });
    const dir = new Directory(Paths.cache, `${prefix}${unique}`);
    try {
      dir.create({ intermediates: true, idempotent: true });
    } catch {
      // 이미 있으면 그대로 쓴다.
    }
    file = new File(dir, named);
  } else {
    // 이름이 없으면 예전 규율 그대로 — 시각+난수로 유일성을 만들고 확장자만 MIME 에서.
    file = new File(Paths.cache, `${prefix}${unique}.${extensionForMime(contentType)}`);
  }
  try {
    file.delete();
  } catch {
    // absent — fine
  }
  file.create({ overwrite: true, intermediates: true });
  const handle = file.open(FileMode.WriteOnly);
  try {
    handle.writeBytes(bytes);
  } finally {
    try {
      handle.close();
    } catch {
      /* noop */
    }
  }
  return file.uri;
}

/**
 * 일반방 캐시 파일의 **고정 이름**. 같은 메시지는 언제 열어도 같은 경로다.
 *
 * 진행률 키와 같은 축(봉투 messageId 의 hex)을 쓴다 — 파일명에 그대로 넣어도
 * 안전한 hex 라 별도 정규화가 필요 없다.
 */
export function normalMediaCacheKey(messageId: Uint8Array): string {
  return messageIdBytesToHex(messageId);
}

/**
 * 이미 받아 둔 일반방 미디어의 로컬 uri. 없으면 null.
 *
 * ⚠️ 회귀 (2026-08-18): 이 조회가 **아예 없었다.** `writeToTempFile` 이 매번
 * `Date.now()-난수` 로 새 파일을 만들었기 때문에, 파일은 캐시에 남는데(일반방은
 * 시작 sweep 대상이 아니다) 아무도 다시 찾아 읽지 않았다. 결과는 두 가지였다 —
 * 같은 사진을 열 때마다 CDN 재다운로드 + 재복호가 돌았고(사용자 제보: "나갔다가
 * 다시 누르면 다시 다운받으면서 다시 로딩"), 열 때마다 사본이 하나씩 쌓여
 * 아무도 지우지 않는 채로 디스크가 늘었다.
 *
 * `writeToTempFile` 과 **경로 계산 규칙이 반드시 같아야 한다** — 갈라지면 조회는
 * 늘 빗나가고 증상은 고치기 전과 똑같아진다(그리고 조용하다).
 */
export function findCachedNormalMedia(
  stableKey: string,
  contentType: string,
  preferredName?: string | undefined,
  prefix: string = NORMAL_MEDIA_TMP_PREFIX,
): string | null {
  if (stableKey.length === 0) return null;
  try {
    const { Directory, File, Paths } = getFs();
    const file =
      preferredName !== undefined && preferredName.length > 0
        ? new File(
            new Directory(Paths.cache, `${prefix}${stableKey}`),
            mediaFileName({ filename: preferredName, contentType }),
          )
        : new File(Paths.cache, `${prefix}${stableKey}.${extensionForMime(contentType)}`);
    return file.exists ? file.uri : null;
  } catch {
    // 캐시 조회 실패는 캐시 미스와 같다 — 받으면 된다.
    return null;
  }
}

/**
 * Best-effort · 뷰어 unmount 시 · 정리.
 *
 * 원본 이름을 살리려고 `normal-media-<unique>/계약서.hwp` 처럼 디렉터리를 하나 파므로,
 * 파일만 지우면 빈 디렉터리가 캐시에 쌓인다. 부모 이름이 우리 prefix 로 시작할 때만
 * 디렉터리까지 지운다(캐시 루트를 건드리지 않기 위한 조건).
 */
export async function deleteNormalMediaTempFile(uri: string): Promise<void> {
  const { File } = getFs();
  let parent: { name: string; delete(): void } | null = null;
  try {
    const file = new File(uri);
    parent = file.parentDirectory;
    file.delete();
  } catch {
    // already gone — fine
  }
  if (parent === null) return;
  try {
    if (
      parent.name.startsWith(NORMAL_MEDIA_TMP_PREFIX) ||
      parent.name.startsWith(SECRET_MEDIA_TMP_PREFIX)
    ) {
      parent.delete();
    }
  } catch {
    // 비어 있지 않거나 이미 사라졌다 — 다음 sweep 이 처리한다.
  }
}
