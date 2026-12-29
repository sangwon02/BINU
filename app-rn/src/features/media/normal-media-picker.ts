/**
 * Normal-chat media picker · Phase 1 M9 B5 (PROTOCOL_SPEC § 11.1).
 *
 * Thin wrappers · expo-image-picker · expo-document-picker · voice-recorder driver ·
import { Platform } from 'react-native';
 * over · 봉인 layer (`normal-media-upload.ts`) 로 · 밀어넣기 · 직전 · 통일 shape 반환.
 *
 * 반환 shape:
 *   { bytes, contentType, originalSize, thumbnail? }
 *
 * ⚠️ Voice recording · driver injection
 *   Expo SDK 56 · 오디오 녹음 module (expo-audio) 은 · 아직 · 이 프로젝트에 · 미의존
 *   상태 · (M9 B5 스코프 · scoping 결정) · 실제 · 녹음은 · `setNormalVoiceRecorderDriver`
 *   로 · 주입된 · 드라이버가 · 담당. 기본 드라이버는 · 명시적 오류 · fail-closed.
 *   테스트 · 상위 화면 · 각자 · driver 를 · 주입해 · 사용.
 */

import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import {
  MEDIA_MAX_SIZE,
  THUMBNAIL_MAX_INLINE_BYTES,
  type MediaThumbnailFormat,
} from '@/crypto/normal/media/media';

import { INLINE_MEDIA_MAX_BYTES } from '@/crypto/normal/media/media';

import { buildPickedThumbnail } from './media-thumbnail';
import { readPickedBytes } from './read-picked-bytes';
import { assertDrmSize, drmFilename, isDrmSupportedFile } from './drm-policy';

/** 봉인 layer 로 · 넘길 · 원본 파일 · 공통 shape. */
export interface PickedFile {
  bytes: Uint8Array;
  contentType: string;
  originalSize: number;
  /**
   * 사용자가 고른 원본 파일명(있을 때만).
   *
   * 문서에는 사실상 필수다 — MIME 만으로는 받는 쪽이 `📄 application/haansofthwp`
   * 밖에 못 그리고, 저장할 때 확장자를 붙일 근거도 사라진다. 예전엔 픽커가 이 값을
   * 버려서 봉투(sentinel JSON) 의 `filename` 칸이 늘 비어 있었다.
   */
  fileName?: string;
  /**
   * 봉투 안에 같이 실려 나갈 인라인 미리보기(§ 11.5).
   *
   * 이 칸은 예전부터 배선만 되어 있고 **아무도 채우지 않았다** — 그래서 받는 쪽
   * 말풍선은 미리보기가 없다고 판단하고 마운트 즉시 원본을 통째로 받았다(사진이
   * 많은 방을 열면 전부 다운로드). 이제 픽커가 여기를 채운다
   * ({@link buildPickedThumbnail}).
   */
  thumbnail?: {
    bytes: Uint8Array;
    width: number;
    height: number;
    format?: MediaThumbnailFormat;
    durationMs?: number;
  };
}

// ---------------------------------------------------------------------------
// Image
// ---------------------------------------------------------------------------

const IMAGE_PICKER_OPTIONS = {
  mediaTypes: ['images'],
  // quality 은 · 원본 · 압축 시 · 봉인 파일 크기가 · 줄어들 뿐 · 봉인 절차는 · 동일.
  quality: 0.9,
  // ⚠️ base64 는 받지 않는다. 예전 주석은 "inline thumbnail 을 base64 로 받는다"
  // 였지만 픽커의 base64 는 **원본 해상도** 그대로라 썸네일로 쓸 수 없다(수 MB).
  // 미리보기는 `buildPickedThumbnail` 이 따로 만든다.
  base64: false,
} satisfies ImagePicker.ImagePickerOptions;

/** 앨범에서 고른 사진 한 장 — 아직 파일을 읽지 않은 상태. */
export type PickedImageAsset = Pick<
  ImagePicker.ImagePickerAsset,
  'uri' | 'mimeType' | 'fileName' | 'fileSize' | 'width' | 'height'
>;

/**
 * 사진 고르기(최대 `limit` 장) — **고르기만** 한다. 파일은 보낼 차례가 오면
 * {@link readPickedImage} 로 한 장씩 읽는다(열 장을 한꺼번에 메모리에 올리지 않는다).
 * 취소 → null. 고른 순서를 지킨다(선택기에 1 · 2 · 3 번호가 붙는다).
 *
 * ⚠️ **권한을 묻지 않는다** (2026-08). 예전엔 `requestMediaLibraryPermissionsAsync()`
 * 로 먼저 물어보고 거부면 조용히 null 을 돌려줬는데, SDK 56 의
 * `launchImageLibraryAsync` 는 양쪽 플랫폼 모두 권한이 **필요 없다** — iOS 는
 * `PHPickerViewController`, 안드로이드는 시스템 Photo Picker 로 앱 밖에서 고르고
 * 고른 항목만 넘겨 준다(`ImagePickerModule.swift` · `ImagePickerModule.kt` 어디에도
 * 권한 검사가 없다). 그래서 그 물음은 **필요 없는 문 앞의 자물쇠**였고, 한 번
 * "허용 안 함" 을 누른 기기에서는 iOS 가 다시 묻지도 않아 사진 첨부가 영영
 * 아무 반응 없는 상태가 됐다(취소와 거부를 호출부가 구분하지 못한다).
 */
export async function pickNormalImages(limit: number): Promise<PickedImageAsset[] | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    ...IMAGE_PICKER_OPTIONS,
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
    orderedSelection: true,
  });
  if (result.canceled || result.assets.length === 0) return null;
  return result.assets.slice(0, limit);
}

/** 카메라 권한이 없을 때. 호출부가 설정으로 보내는 안내를 띄운다. */
export class CameraPermissionDenied extends Error {
  constructor() {
    super('camera permission denied');
    this.name = 'CameraPermissionDenied';
  }
}

/**
 * 카메라로 바로 찍은 사진 한 장 — {@link pickNormalImages} 와 같은 모양으로 돌려줘서
 * 이후 읽기 · 봉인 · 전송은 앨범 사진과 똑같은 길을 탄다. 취소 → null.
 *
 * ⚠️ 앨범과 달리 **권한을 묻는다.** 카메라는 시스템 피커가 아니라 앱이 직접 여는
 * 것이라 권한 없이는 `launchCameraAsync` 가 거부된다. 거부를 취소(null)와 섞으면
 * 눌러도 아무 일 없는 버튼이 되므로 {@link CameraPermissionDenied} 로 따로 알린다.
 */
export async function pickNormalCameraPhoto(): Promise<PickedImageAsset[] | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new CameraPermissionDenied();
  const result = await ImagePicker.launchCameraAsync(IMAGE_PICKER_OPTIONS);
  if (result.canceled || result.assets.length === 0) return null;
  return result.assets.slice(0, 1);
}

/**
 * 고른 사진 한 장을 읽어 봉인 준비를 한다 — 크기 검사 · 원본 바이트 · 인라인 미리보기.
 * 크기 초과 (§ 11.7) → MediaPickerTooLarge. DRM 형식 위반 → DrmPolicyError.
 */
export async function readPickedImage(
  asset: PickedImageAsset,
  protectWithDrm = false,
): Promise<PickedFile> {
  const contentType = asset.mimeType ?? 'image/jpeg';
  const drm = protectWithDrm && isDrmSupportedFile(asset.fileName ?? undefined, contentType);
  if (drm) {
    drmFilename(asset.fileName ?? undefined, contentType);
    assertDrmSize(asset.fileSize ?? 0);
  }
  enforceDeclaredSize('image', asset.fileSize, drm ? undefined : INLINE_MEDIA_MAX_BYTES);
  const bytes = await readPickedBytes(asset.uri);
  const originalSize = bytes.length;
  if (drm) assertDrmSize(originalSize);
  else enforceSize('image', originalSize, INLINE_MEDIA_MAX_BYTES);

  const picked: PickedFile = { bytes, contentType, originalSize };
  // 앨범 asset 이 파일명을 알려주면 같이 싣는다(없어도 사진 버블은 이름을 안 쓴다).
  if (asset.fileName) picked.fileName = asset.fileName;
  // 인라인 미리보기 — 실패해도 전송은 그대로 간다(fail-open).
  const thumbnail = await buildPickedThumbnail({
    uri: asset.uri,
    width: asset.width,
    height: asset.height,
  });
  if (thumbnail !== undefined) picked.thumbnail = thumbnail;
  return picked;
}

// ---------------------------------------------------------------------------
// Video
// ---------------------------------------------------------------------------

/**
 * 동영상 픽업 · 시스템 앨범 · 이미지와 같은 봉인 경로를 탄다.
 *
 * 이미지와 다른 점은 두 가지뿐이다:
 *   - `mediaTypes: ['videos']`
 *   - 크기 한도를 `video` 로 잰다 (`MEDIA_MAX_SIZE.video`)
 *
 * ⚠️ 압축은 하지 않는다(`videoQuality` 미지정). 봉인 대상 바이트를 앱이 임의로 줄이면
 * 원본과 다른 파일이 전달되는데, 사용자가 고른 그 파일이 그대로 가는 편이 예측 가능하다.
 * 큰 파일은 크기 한도로 막고, 한도 자체는 미디어 레이어가 정한다.
 *
 * ⚠️ 권한을 묻지 않는 이유는 {@link pickNormalImages} 주석에.
 */
export async function pickNormalVideo(): Promise<PickedFile | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['videos'],
    base64: false,
  });
  if (result.canceled || result.assets.length === 0) return null;

  const asset = result.assets[0];
  const contentType = asset.mimeType ?? 'video/mp4';
  enforceDeclaredSize('video', asset.fileSize);
  const bytes = await readPickedBytes(asset.uri);
  const originalSize = bytes.length;
  enforceSize('video', originalSize);

  const picked: PickedFile = { bytes, contentType, originalSize };
  if (asset.fileName) picked.fileName = asset.fileName;
  // 포스터 프레임 + 길이. Android 는 첫 프레임이 잡히고, 안 잡히는 기기/플랫폼에서는
  // 길이·비율만 있는 미리보기도 없이 재생 카드로 떨어진다 — 어느 쪽이든 전송은 진행.
  const thumbnail = await buildPickedThumbnail({
    uri: asset.uri,
    width: asset.width,
    height: asset.height,
    ...(typeof asset.duration === 'number' ? { durationMs: asset.duration } : {}),
  });
  if (thumbnail !== undefined) picked.thumbnail = thumbnail;
  return picked;
}

/**
 * 큰 동영상 전용 픽업 — **바이트를 읽지 않는다**.
 *
 * `pickNormalVideo` 는 파일을 통째로 JS 메모리에 올린 뒤에야 크기를 검사한다. 수백 MB
 * 동영상에서는 그 읽기 자체가 앱을 죽이므로, 큰 파일 경로는 파일 **uri 와 크기만** 들고
 * 간다(암호화·업로드는 청크 스트림이 파일에서 직접 읽는다 — `large-media-transfer`).
 * 그래서 여기엔 상한이 없다.
 *
 * 작은 동영상은 기존 인라인 경로가 그대로 담당한다 — 호출부가 크기로 갈린다.
 */
export interface PickedVideoRef {
  uri: string;
  /** 원본(평문) 바이트 수. */
  size: number;
  mime: string;
  name: string;
  /**
   * 포스터 미리보기 — **작은 동영상 경로**가 봉투에 실어 보낸다.
   *
   * 여기서 같이 만들어 두는 이유: 이 픽커는 바이트를 안 읽지만 포스터 생성은 파일
   * uri 로 네이티브가 하는 일이라 파일 크기와 무관하게 싸다. 호출부가 크기로 길을
   * 가른 뒤 인라인 경로로 갈 때 그대로 실으면 된다. (큰 동영상은 `media_ref` 라는
   * 다른 봉투로 나가서 이 칸을 쓸 자리가 없다 — 그쪽은 이름·크기 카드다.)
   */
  /**
   * 미리보기 **약속**. 값이 아니라 promise 인 이유:
   *
   * 프레임 추출·JPEG 인코딩은 큰 영상에서 몇 초씩 걸린다. 예전엔 픽커가 그걸 끝까지
   * 기다린 뒤에야 결과를 돌려줘서, 사용자가 보기엔 **선택을 마치고 몇 초 동안 아무
   * 일도 안 일어났다** — 방 안 '보내는 중' 말풍선도 그만큼 늦게 떴다.
   *
   * 이제 픽커는 즉시 돌아오고, 호출부는 화면에 전송 표시를 먼저 띄운 다음 미리보기가
   * 실제로 필요한 자리(인라인 봉투 조립)에서만 이걸 await 한다. 대용량 경로는
   * 미리보기를 싣지 않으므로(`media_ref` 봉투에 칸이 없다) 끝까지 await 하지 않는다 —
   * 그래서 실패는 여기서 미리 삼켜 두었다(unhandled rejection 방지).
   *
   * 처음 읽는 순간에 만들기 시작한다 — 동영상 열 개를 골라도 미리보기는 자기 차례가 된 것만 돈다.
   * 고르자마자 열 개를 한꺼번에 돌리면 원본 크기로 디코딩하는 작업이 겹쳐 메모리가 바닥난다.
   */
  thumbnailTask: Promise<PickedFile['thumbnail']>;
  /** 픽커가 알려 준 길이(ms) · 가로 · 세로 — 미리보기를 못 만드는 큰 영상도 길이는 보인다. */
  durationMs?: number;
  width?: number;
  height?: number;
}

/**
 * 영상 미리보기를 기다리는 상한. iOS 는 동영상 파일의 미리보기를 못 만드는데 실패도 돌려주지 않아, 기다리면
 * '보내는 중' 에서 멈춘 채 서버 요청이 나가지 않는다. 미리보기는 장식이라 시간이 지나면 없이 보낸다.
 */
export const VIDEO_PREVIEW_WAIT_MS = 3000;

/** 작은 영상 경로가 봉투를 만들 때 쓴다 — 기다리는 시간이 자기 차례에 시작되도록 픽커가 아니라 호출부에서 건다. */
export function previewWithinWait<T>(task: Promise<T | undefined>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), VIDEO_PREVIEW_WAIT_MS);
  });
  return Promise.race([task, expired]).finally(() => clearTimeout(timer));
}

/**
 * 동영상 고르기 — 사진처럼 여러 개를 골라 `추가` 로 확정한다. 한 개만 골라도 확정 단계를 거치므로 누르는
 * 순간 바로 나가지 않는다. 취소하면 빈 목록. 권한을 묻지 않는 이유는 {@link pickNormalImages} 주석에.
 */
export async function pickNormalVideoRefs(limit: number): Promise<PickedVideoRef[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['videos'],
    base64: false,
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
    orderedSelection: true,
  });
  if (result.canceled) return [];
  return result.assets.slice(0, limit).map(pickedVideoRefOf);
}

function pickedVideoRefOf(asset: ImagePicker.ImagePickerAsset): PickedVideoRef {
  const size = typeof asset.fileSize === 'number' ? asset.fileSize : 0;
  let preview: PickedVideoRef['thumbnailTask'] | null = null;
  const picked = {
    uri: asset.uri,
    size,
    mime: asset.mimeType ?? 'video/mp4',
    name: asset.fileName ?? '동영상.mp4',
    ...(typeof asset.duration === 'number' && asset.duration > 0 && { durationMs: asset.duration }),
    ...(asset.width > 0 && asset.height > 0 && { width: asset.width, height: asset.height }),
  };
  // 읽어도 await 하지 않는 자리가 있다 — 위 `thumbnailTask` 주석 참조.
  //
  // ⚠️ 위 객체 안에 `get` 으로 쓰면 안 된다. Babel 이 `...` 을 풀면서 값을 읽어 버려 고르는 순간 전부 돈다.
  //
  // ⚠️ 스트리밍 경로로 갈 크기면 **아예 만들지 않는다.** `media_ref` 봉투에는
  // 썸네일 칸이 없어서 만들어도 버려지는데, `MediaMetadataRetriever` 가 큰 영상에서
  // 파일을 통째로 Java 힙에 올리려다 OutOfMemoryError 를 던진다 (2026-09-03 실측:
  // 798MB 영상에서 798021455 바이트 할당 시도 2회). 삼켜지긴 하지만, 하필
  // 청크 암호화가 도는 동안 힙을 바닥까지 긁어서 전송 전체를 위태롭게 만든다.
  // iOS 는 동영상 미리보기를 못 만들고 실패도 돌려주지 않는다(`VIDEO_PREVIEW_WAIT_MS`) — 기다리지 않는다.
  return Object.defineProperty(picked, 'thumbnailTask', {
    enumerable: true,
    get: () => {
      preview ??=
        size > INLINE_MEDIA_MAX_BYTES || Platform.OS === 'ios'
          ? Promise.resolve(undefined)
          : buildPickedThumbnail({
              uri: asset.uri,
              width: asset.width,
              height: asset.height,
              ...(typeof asset.duration === 'number' ? { durationMs: asset.duration } : {}),
            }).catch(() => undefined);
      return preview;
    },
  }) as PickedVideoRef;
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

// Android's document picker often labels videos/audio as octet-stream. Without
// this small suffix fallback, an allowed MP4 selected via "파일" becomes a
// generic document card instead of opening the existing video player.
const mediaMimeByExtension: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  opus: 'audio/opus',
  ogg: 'audio/ogg',
  gif: 'image/gif',
  heic: 'image/heic',
};

function pickedDocumentMime(name: string, mime: string | null | undefined): string {
  const normalized = (mime ?? '').split(';')[0]?.trim().toLowerCase();
  if (normalized && normalized !== 'application/octet-stream') return normalized;
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  return mediaMimeByExtension[extension] ?? 'application/octet-stream';
}

/**
 * 문서 픽업 · 시스템 · getDocumentAsync 그대로 · MIME 은 · 시스템 응답 우선 ·
 * 없으면 · 확장자 fallback (기존 `media-picker.ts` 규율과 동일).
 * 취소 → null. 크기 초과 → MediaPickerTooLarge.
 *
 * ⚠️ `asset.name` 을 반드시 실어 보낸다. 문서는 이름이 곧 내용의 단서라, 이걸
 * 버리면 받는 쪽 버블이 `(파일)` 한 줄로 끝나고 저장할 때 붙일 확장자도 없어진다.
 * MIME 이 `application/octet-stream` 으로만 오는 기기(HWP 가 흔하다)에서는 이름의
 * 확장자가 유일한 단서다.
 */
export async function pickNormalDocument(protectWithDrm = false): Promise<PickedFile | null> {
  const assets = await pickNormalDocuments(1);
  const [asset] = assets ?? [];
  return asset === undefined ? null : readPickedDocument(asset, protectWithDrm);
}

/** 문서 피커가 돌려준 파일 하나 — 아직 바이트를 읽지 않았다(`readPickedDocument` 가 읽는다). */
export type PickedDocumentAsset = Pick<
  DocumentPicker.DocumentPickerAsset,
  'uri' | 'name' | 'size' | 'mimeType'
>;

/**
 * 문서 여러 개 고르기 (2026-11-07) — 사진처럼 한 번에 여러 개를 골라 묶어 보낸다. 고르기만 하고 읽지는
 * 않는다: 열 개를 한꺼번에 읽으면 전부가 동시에 메모리에 올라간다. 읽기 · 크기 · DRM 검사는 보낼 차례가
 * 된 파일만 `readPickedDocument` 가 한다. 취소 → null. 한도를 넘게 골랐으면 앞에서부터 한도까지.
 */
export async function pickNormalDocuments(limit: number): Promise<PickedDocumentAsset[] | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: true,
    multiple: limit > 1,
  });
  if (result.canceled || result.assets.length === 0) return null;
  return result.assets.slice(0, Math.max(limit, 1));
}

/**
 * 고른 문서 하나를 읽어 보낼 파일로 만든다. 크기 초과 → MediaPickerTooLarge, DRM 형식 위반 →
 * DrmPolicyError. MIME 은 시스템 응답 우선, 없으면 확장자 fallback (기존 `media-picker.ts` 규율과 동일).
 *
 * ⚠️ `asset.name` 을 반드시 실어 보낸다. 문서는 이름이 곧 내용의 단서라, 이걸
 * 버리면 받는 쪽 버블이 `(파일)` 한 줄로 끝나고 저장할 때 붙일 확장자도 없어진다.
 * MIME 이 `application/octet-stream` 으로만 오는 기기(HWP 가 흔하다)에서는 이름의
 * 확장자가 유일한 단서다.
 */
export async function readPickedDocument(
  asset: PickedDocumentAsset,
  protectWithDrm = false,
): Promise<PickedFile> {
  const contentType = pickedDocumentMime(asset.name, asset.mimeType);
  const drm = protectWithDrm && isDrmSupportedFile(asset.name, contentType);
  if (drm) {
    drmFilename(asset.name, contentType);
    assertDrmSize(asset.size ?? 0);
  }
  // ⚠️ 읽기 **전에** 크기를 본다. `readPickedBytes` 는 파일을 base64 문자열로 통째로
  // 올린 뒤 디코딩해서 원본의 2배 이상을 순간적으로 쓴다. 나중에 검사하면 500MB
  // 문서를 고른 순간 앱이 OOM 으로 죽고, 사용자에겐 "문서를 고르면 앱이 꺼진다" 로만
  // 보인다 — 한도 검사가 막으라고 있는 바로 그 경우를 못 막고 있었다.
  enforceDeclaredSize('document', asset.size, drm ? undefined : INLINE_MEDIA_MAX_BYTES);
  const bytes = await readPickedBytes(asset.uri);
  const originalSize = bytes.length;
  if (drm) assertDrmSize(originalSize);
  else enforceSize('document', originalSize, INLINE_MEDIA_MAX_BYTES);

  const picked: PickedFile = { bytes, contentType, originalSize };
  if (asset.name) picked.fileName = asset.name;
  return picked;
}

// ---------------------------------------------------------------------------
// Voice · driver injection
// ---------------------------------------------------------------------------

/**
 * 오디오 녹음 · 드라이버 · shape. 상위 화면이 · 실제 · expo-audio (SDK 56) 또는
 * 커스텀 모듈에 · 어댑팅해 · 주입한다.
 *
 * 계약:
 *   - `record()` 는 · UI 가 · "녹음 시작 → 중지" 인터랙션을 · 감쌌다는 · 가정.
 *     반환 시 · 이미 · 파일 · flushed. `contentType` 은 · 실제 · 컨테이너 MIME.
 *   - 취소되면 · null.
 */
export interface NormalVoiceRecorderDriver {
  record(): Promise<{
    /** 로컬 · 임시 파일 URI · 이 함수 종료 후 · picker 가 · 바이트로 · 읽는다. */
    uri: string;
    contentType: string;
  } | null>;
}

/** Fail-closed · 기본 드라이버 · 호출자가 · 명시적으로 · 주입하지 않으면 · throw. */
class UnconfiguredVoiceRecorderDriver implements NormalVoiceRecorderDriver {
  record(): Promise<null> {
    return Promise.reject(
      new Error(
        'normal-media-picker: voice recorder driver not set — call setNormalVoiceRecorderDriver(driver) at app init',
      ),
    );
  }
}

let voiceRecorderDriver: NormalVoiceRecorderDriver = new UnconfiguredVoiceRecorderDriver();

/**
 * 앱 부트스트랩에서 · 1회 · 호출 · expo-audio 또는 · 커스텀 · Opus 녹음기 어댑터 주입.
 * 테스트도 · 이 함수를 · 통해 · fake driver 를 · 주입.
 */
export function setNormalVoiceRecorderDriver(driver: NormalVoiceRecorderDriver): void {
  voiceRecorderDriver = driver;
}

/** 테스트 후 · 리셋. */
export function resetNormalVoiceRecorderDriver(): void {
  voiceRecorderDriver = new UnconfiguredVoiceRecorderDriver();
}

/**
 * Voice message 녹음 (§ 11.6) · driver 가 · 세션을 · 감싸 · Opus/M4A 반환 · 여기선
 * 바이트 · 읽고 · 정책 검증. driver 취소 → null. 크기 초과 → MediaPickerTooLarge.
 */
export async function recordNormalVoiceMessage(): Promise<PickedFile | null> {
  const rec = await voiceRecorderDriver.record();
  if (rec === null) return null;
  const bytes = await readPickedBytes(rec.uri);
  const originalSize = bytes.length;
  enforceSize('audio', originalSize);
  return { bytes, contentType: rec.contentType || 'audio/opus', originalSize };
}

// ---------------------------------------------------------------------------
// Size policy
// ---------------------------------------------------------------------------

/** § 11.7 초과 시 · UI 로 · 전달할 · 명시적 · 오류. */
export class MediaPickerTooLarge extends Error {
  readonly kind: keyof typeof MEDIA_MAX_SIZE;
  readonly size: number;
  readonly limit: number;
  constructor(kind: keyof typeof MEDIA_MAX_SIZE, size: number, limit: number) {
    super(`media too large: ${kind} · ${size}B > ${limit}B`);
    this.name = 'MediaPickerTooLarge';
    this.kind = kind;
    this.size = size;
    this.limit = limit;
  }
}

function enforceSize(kind: keyof typeof MEDIA_MAX_SIZE, size: number, cap?: number): void {
  const limit = Math.min(MEDIA_MAX_SIZE[kind], cap ?? MEDIA_MAX_SIZE[kind]);
  if (size > limit) throw new MediaPickerTooLarge(kind, size, limit);
}

/**
 * 픽커가 알려준 **선언 크기**로 미리 거른다 — 바이트를 읽기 전에.
 *
 * 시스템이 크기를 안 주는 경우(undefined/0)가 있어 이것만으로 끝내지 않고, 읽은 뒤
 * `enforceSize` 로 한 번 더 잰다. 두 번 재는 게 중복처럼 보이지만, 앞의 것은 OOM
 * 방지고 뒤의 것은 정확성(선언 크기가 거짓일 수 있다) 담당이다.
 */
function enforceDeclaredSize(
  kind: keyof typeof MEDIA_MAX_SIZE,
  declared: number | undefined,
  cap?: number,
): void {
  if (typeof declared !== 'number' || !Number.isFinite(declared) || declared <= 0) return;
  enforceSize(kind, declared, cap);
}

// ---------------------------------------------------------------------------
// Utility · re-exports for tests / callers
// ---------------------------------------------------------------------------

/** Thumbnail size 상한 (§ 11.5) · re-export · UI 가 · 참조. */
export const NORMAL_MEDIA_THUMBNAIL_MAX_BYTES = THUMBNAIL_MAX_INLINE_BYTES;
