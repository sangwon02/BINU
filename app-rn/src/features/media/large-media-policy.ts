import { aesGcm, aesGcmFallbackReason } from '@/crypto/aes-gcm';
import { chunkCount, encryptedSize, PLAIN_CHUNK_SIZE } from '@/crypto/chunked-file-crypto';
import { translate } from '@/features/i18n/language-store';

/**
 * 대용량(블롭 경로) 미디어 전송의 **크기·환경 정책** — React 없는 순수 모듈.
 *
 * 이 규칙들이 한 군데 모여 있어야 하는 이유: 예전에는 picker(2GB), 서버(2GiB+슬랙),
 * 그리고 "일반채팅 큰 동영상" 경로(상한 없음)가 각자 다른 숫자를 들고 있었다. 어느
 * 하나만 어긋나도 사용자는 "고를 수는 있는데 보내면 실패하는" 파일을 만나게 된다.
 *
 * 여기서 강제하는 것 세 가지:
 *  1. 평문 상한 (2 GB) — 그리고 그 **암호문**이 S3 단일 PUT 한계를 넘지 않을 것.
 *  2. 임시 암호문 파일을 쓸 **디스크 여유 공간**.
 *  3. **네이티브 AES** 사용 여부 — 순수 JS AES 로 GB급을 돌리면 몇 분씩 걸린다.
 */

/**
 * S3 단일 PUT 의 하드 상한(5 GiB). 이걸 넘기려면 멀티파트 업로드가 필요한데,
 * 서버는 presigned **단일 PUT** 하나만 발급한다(`storage/s3.py: presign_put`).
 * 즉 이 값은 우리가 고를 수 있는 값이 아니라 AWS 가 정한 천장이다.
 */
export const SINGLE_PUT_MAX_BYTES = 5 * 1024 ** 3;

/**
 * 보낼 수 있는 **평문** 최대 크기 = 2 GiB.
 *
 * S3 단일 PUT 천장({@link SINGLE_PUT_MAX_BYTES})은 5 GiB 라 산술적으로는 그 바로
 * 아래까지 보낼 수 있다. 그런데 그건 "거절당하지 않는 최대치"일 뿐이고 실제로 쓸 수
 * 있는 크기는 아니다 — 10 Mbps 회선에서 5 GB 는 업로드만 70분이 넘고, 그 사이 한 번만
 * 끊겨도 처음부터 다시다(멀티파트가 아니라 단일 PUT 이라 이어받기가 없다). 게다가
 * 암호화 임시 파일까지 5 GB 를 캐시에 잡으므로 저장공간이 빠듯한 기기는 시작조차
 * 못 한다.
 *
 * 그래서 실사용 상한을 2 GiB 로 둔다. 암호문은 청크마다 16바이트 태그가 붙어 평문보다
 * 크지만(2 GiB → +2,048 B) 5 GiB 천장과는 두 배 넘는 여유가 있어, 예전처럼 슬랙을
 * 빼서 맞출 필요가 없다.
 */
export const LARGE_VIDEO_MAX_PLAIN_BYTES = 2 * 1024 ** 3;

/**
 * 순수 JS AES 로도 참아 줄 수 있는 평문 상한(256 MiB).
 *
 * @noble AES-GCM 은 Hermes 에서 대략 수십 MB/s 대다 — 256 MiB 면 십수 초 안쪽이라
 * 개발 환경에서 막을 이유가 없다. 그 위로는 GB당 분 단위가 되어, "느린 것"이 아니라
 * "안 되는 것"에 가깝다. 그래서 그 위는 조용히 느려지는 대신 명시적으로 거절한다.
 */
export const JS_CRYPTO_MAX_PLAIN_BYTES = 256 * 1024 * 1024;

/**
 * 일반채팅 동영상을 **한 덩어리(인라인)** 로 보내는 상한(8 MiB · 2026-10-21).
 *
 * 인라인 경로는 파일 전체를 base64 문자열로 읽어(`readPickedBytes`) JS 로 봉인한다.
 * 안드로이드는 그 문자열 하나가 원본의 약 2.7배 Java 힙을 잡아 46MB 영상에서
 * OutOfMemoryError("동영상을 읽지 못했어요") 로 끝났고(에뮬 실측 · 122MB 할당 실패),
 * 아이폰은 진행률 없는 "암호화 중" 에 수십 초 머물렀다 — "무한 로딩" 제보의 정체다.
 * 대용량 경로는 네이티브로 청크 암호화하고(71MB 0.6초 · 에뮬) 업로드 %도 보여 준다.
 * 그래서 이보다 큰 동영상은 그 경로로 보낸다. 작은 영상은 예전 그대로다.
 */
export const INLINE_VIDEO_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 암호문 임시 파일 외에 남겨 둘 여유(64 MiB).
 * 저장공간을 0까지 긁어 쓰면 앱 DB·로그 쓰기까지 같이 죽는다.
 */
export const DISK_HEADROOM_BYTES = 64 * 1024 * 1024;

/** 사람이 읽는 GB 표기 — "5.0GB" 대신 "5GB" 로 보이게 소수점을 정리한다. */
function gb(bytes: number): string {
  const rounded = Math.round((bytes / 1024 ** 3) * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}GB`;
}

/**
 * 이 평문을 암호화하려면 캐시에 필요한 바이트 수.
 * 암호문 임시 파일 전체 + 여유분.
 */
export function requiredFreeBytes(plainSize: number, chunkSize: number = PLAIN_CHUNK_SIZE): number {
  return encryptedSize(plainSize, chunkSize) + DISK_HEADROOM_BYTES;
}

/** 평문 크기가 정책 안인지 — 안내 문구, 통과면 null. */
export function largeVideoSizeBlocker(plainSize: number): string | null {
  if (!Number.isFinite(plainSize) || plainSize <= 0) {
    return unknownSizeMessage();
  }
  // Number 는 2^53 까지 정확하므로 2 GB 대에서 정밀도 문제는 없다. 다만 파일 크기가
  // 정수가 아니게 들어오면(플랫폼 버그) 청크 계산이 어긋나므로 여기서 막는다.
  if (!Number.isInteger(plainSize)) {
    return unknownSizeMessage();
  }
  if (plainSize > LARGE_VIDEO_MAX_PLAIN_BYTES) {
    return tooLargeMessage();
  }
  // 위 상한을 지키면 자동으로 참이지만, 상한을 누가 올릴 때 조용히 깨지지 않도록
  // 실제 암호문 크기로 한 번 더 확인한다(업로드 마지막에 S3 가 거절하는 걸 방지).
  if (encryptedSize(plainSize) > SINGLE_PUT_MAX_BYTES) {
    return tooLargeMessage();
  }
  return null;
}

function unknownSizeMessage(): string {
  return translate(
    'Couldn’t check the video size. Please choose it again.',
    '동영상 크기를 확인하지 못했어요. 다시 골라 주세요.',
  );
}

function tooLargeMessage(): string {
  const max = gb(LARGE_VIDEO_MAX_PLAIN_BYTES);
  return translate(`This video is too large (max ${max}).`, `동영상이 너무 커요 (최대 ${max}).`);
}

/**
 * 네이티브 AES 를 못 쓰는 빌드에서 GB급을 시도하는지 — 그렇다면 거절 사유.
 *
 * fail-closed 로 둔 이유: 이 앱은 Expo Go 로 못 돌고(BLE·Nitro·MMKV 네이티브 의존)
 * dev client 든 release 든 quick-crypto 가 항상 링크된다. 즉 여기서 JS 로 떨어졌다면
 * 그건 "환경이 원래 그런 것"이 아니라 **빌드가 깨진 것**이다. 그 상태로 2 GB 를
 * 진행시키면 사용자는 원인 모를 수 분간의 정지를 겪는다.
 */
export function nativeCryptoBlocker(plainSize: number): string | null {
  if (aesGcm.name === 'native') return null;
  if (plainSize <= JS_CRYPTO_MAX_PLAIN_BYTES) return null;
  return translate(
    'This build is missing the native encryption module, so large videos can’t be sent. ' +
      'Please reinstall the app (clean build).',
    '이 빌드에 네이티브 암호화 모듈이 없어 큰 동영상을 보낼 수 없어요. ' +
      '앱을 다시 설치(클린 빌드)해 주세요.',
  );
}

/** 디스크 여유가 모자라는지 — 그렇다면 거절 사유. `neededBytes` 는 여유분 포함값. */
export function diskSpaceBlocker(neededBytes: number, availableBytes: number): string | null {
  if (!Number.isFinite(availableBytes) || availableBytes <= 0) return null; // 못 재면 막지 않는다
  if (availableBytes >= neededBytes) return null;
  const needed = gb(neededBytes);
  const available = gb(availableBytes);
  return translate(
    `Not enough storage. About ${needed} is needed, but only ${available} is left.`,
    `저장공간이 부족해요. 약 ${needed} 가 필요한데 ${available} 남았어요.`,
  );
}

export interface LargeMediaPreflight {
  plainSize: number;
  /** 캐시 볼륨의 남은 바이트. 못 재면 생략(그 항목은 검사하지 않는다). */
  availableBytes?: number;
}

/**
 * 전송 전 한 번에 거는 게이트. 통과면 null, 아니면 **사용자에게 그대로 보여 줄**
 * 사유 한 줄(부르는 순간의 언어). 순서가 곧 우선순위다 — 크기 → 크립토 → 디스크.
 */
export function largeMediaSendBlocker(params: LargeMediaPreflight): string | null {
  const size = largeVideoSizeBlocker(params.plainSize);
  if (size !== null) return size;
  const crypto = nativeCryptoBlocker(params.plainSize);
  if (crypto !== null) return crypto;
  if (params.availableBytes !== undefined) {
    return diskSpaceBlocker(requiredFreeBytes(params.plainSize), params.availableBytes);
  }
  return null;
}

/**
 * 수신(복호) 전 게이트. 보낼 때와 다른 점 둘:
 *  - 크기 상한은 보지 않는다. 이미 보내진 파일이고, 상한을 나중에 낮췄다고 예전
 *    메시지를 못 열게 되면 안 된다.
 *  - 필요한 공간은 **평문 크기**다(암호문 블롭은 이미 캐시에 내려와 있다).
 */
export function largeMediaReceiveBlocker(params: LargeMediaPreflight): string | null {
  const crypto = nativeCryptoBlocker(params.plainSize);
  if (crypto !== null) {
    return translate(
      'This build is missing the native encryption module, so large videos can’t be opened. Please reinstall the app (clean build).',
      '이 빌드에 네이티브 암호화 모듈이 없어 큰 동영상을 열 수 없어요. 앱을 다시 설치(클린 빌드)해 주세요.',
    );
  }
  if (params.availableBytes !== undefined) {
    return diskSpaceBlocker(params.plainSize + DISK_HEADROOM_BYTES, params.availableBytes);
  }
  return null;
}

/**
 * 시작 전 게이트에 걸렸을 때 던지는 오류.
 *
 * 별도 타입인 이유: `message` 가 **이미 사용자에게 보여 줄 수 있는 한국어 문장**이라
 * 화면이 자기 기본 문구("동영상을 준비하지 못했습니다") 대신 그대로 띄워도 된다는
 * 신호가 필요하다. 일반 Error 는 네트워크·파서 오류라 그대로 노출하면 안 된다.
 */
export class LargeMediaBlocked extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'LargeMediaBlocked';
  }
}

/** 진단용 한 줄 — 실패 로그에 왜 느린/막힌 상태인지 남긴다. */
export function largeMediaCryptoDiagnostic(): string {
  return aesGcmFallbackReason === null
    ? 'crypto=native'
    : `crypto=js (native unavailable: ${aesGcmFallbackReason})`;
}

/** 2 GB 상한에서 나오는 최대 청크 수 — 테스트가 프레이밍 여유를 고정한다. */
export function maxChunkCount(chunkSize: number = PLAIN_CHUNK_SIZE): number {
  return chunkCount(LARGE_VIDEO_MAX_PLAIN_BYTES, chunkSize);
}
