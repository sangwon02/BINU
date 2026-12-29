import { apiClient, getAuthToken, serverBaseUrl } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  completeMediaUploadResponseSchema,
  createMediaUploadResponseSchema,
  mediaDownloadUrlResponseSchema,
  type CompleteMediaUploadResponse,
  type CreateMediaUploadResponse,
  type MediaDownloadUrlResponse,
} from '@/api/schemas/media';
import { aesGcm } from '@/crypto/aes-gcm';
import {
  chunkCount,
  decryptChunk,
  encryptChunkDetached,
  encryptedSize,
  PLAIN_CHUNK_SIZE,
  plainSizeOfChunk,
  sealedSizeOfChunk,
} from '@/crypto/chunked-file-crypto';
import { translate } from '@/features/i18n/language-store';

import {
  LargeMediaBlocked,
  largeMediaCryptoDiagnostic,
  largeMediaReceiveBlocker,
  largeMediaSendBlocker,
  requiredFreeBytes,
} from './large-media-policy';
import {
  NORMAL_MEDIA_TMP_PREFIX,
  SECRET_MEDIA_TMP_PREFIX,
  SECRET_PDF_TMP_PREFIX,
  SECRET_VIDEO_TMP_PREFIX,
} from './media-file-naming';

/**
 * Large secret-media transfer (video > inline cap): disk→disk chunked
 * encryption and the presigned-upload/download REST surface.
 *
 * Send:    encryptFileToTemp → createMediaUpload → uploadEncryptedBlob →
 *          completeMediaUpload → (thread sends the tiny media_ref envelope)
 * Receive: getMediaDownloadUrl → downloadEncryptedBlob → decryptFileToTemp →
 *          (viewer plays the plaintext temp file, then deletes it)
 *
 * RAM stays O(chunk) end to end — the whole point of this path; the inline
 * `encryptBytes` route froze the app at 20 MB and can never carry 2 GB.
 *
 * 시작 전 게이트(`assertLargeMediaSendable` / `assertLargeMediaReceivable`)가
 * 크기 상한·네이티브 AES·디스크 여유를 확인한다 — GB급을 다 돌린 뒤 실패하는 것보다
 * 시작 전에 이유를 말하고 멈추는 편이 낫다.
 *
 * The pure stream cores (`encryptStream` / `decryptStream`) are injectable
 * (reader/writer callbacks) so Jest exercises the chunk framing without
 * native file handles; the `*ToTemp` wrappers wire them to expo-file-system.
 */

/**
 * 사용자가 뷰어를 닫아 전송을 끊었다 — **오류가 아니다.**
 *
 * 호출부는 이걸 보고 '동영상을 준비하지 못했습니다' 같은 실패 문구를 띄우지 않는다
 * (닫은 사람에게 실패를 알릴 이유가 없다). 네트워크 실패와 구분하려고 전용 타입을 둔다.
 */
/** 업로드 실패를 사용자에게 보여 줄 문장으로 (상태 코드는 로그에만). */
export function uploadFailureMessage(status: number | undefined): string {
  if (status === 413) {
    return translate(
      'The video is too large for the server to accept.',
      '동영상이 너무 커서 서버가 받지 못했어요.',
    );
  }
  if (status === 401 || status === 403) {
    return translate(
      'You don’t have permission to upload this video. Please sign in again.',
      '동영상을 올릴 권한이 없어요. 다시 로그인해 주세요.',
    );
  }
  return translate(
    'Couldn’t upload the video. Check your connection and send it again.',
    '동영상을 올리지 못했어요. 연결을 확인하고 다시 보내 주세요.',
  );
}

export class LargeMediaCancelled extends Error {
  constructor() {
    super('large media transfer cancelled');
    this.name = 'LargeMediaCancelled';
  }
}

// --- REST wrappers --------------------------------------------------------------

export async function createMediaUpload(
  conversationId: string,
  fileSize: number,
): Promise<CreateMediaUploadResponse> {
  return apiClient.request(endpoints.mediaUploads, {
    method: 'POST',
    body: { conversation_id: conversationId, file_size: fileSize },
    schema: createMediaUploadResponseSchema,
  });
}

export async function completeMediaUpload(mediaId: string): Promise<CompleteMediaUploadResponse> {
  return apiClient.request(endpoints.mediaUploadComplete(mediaId), {
    method: 'POST',
    schema: completeMediaUploadResponseSchema,
  });
}

export async function getMediaDownloadUrl(mediaId: string): Promise<MediaDownloadUrlResponse> {
  return apiClient.request(endpoints.mediaUploadDownloadUrl(mediaId), {
    schema: mediaDownloadUrlResponseSchema,
  });
}

// --- Pure stream cores (unit-testable) -------------------------------------------

/** Sequential reader: return up to `maxLen` bytes, or null at EOF. */
export type ByteReader = (maxLen: number) => Promise<Uint8Array | null>;
export type ByteWriter = (bytes: Uint8Array) => Promise<void>;
/** Progress in [0,1]; called after every chunk. */
export type ProgressFn = (fraction: number) => void;

/** Let UI/JS timers run between chunks — GCM over a chunk blocks the JS thread. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A yield that only hands control back to the event loop once `intervalMs` has
 * elapsed since the last real yield. A per-chunk `setTimeout(0)` added a full
 * macrotask hop to every one of a large video's hundreds of chunks; when native
 * AES seals a chunk in a few ms, that tax dominated the loop. Pacing the yield
 * keeps the progress UI repainting (~20fps) without paying it every chunk. When
 * crypto is slow (JS fallback, i.e. a chunk already takes >intervalMs) it still
 * yields every chunk — so there is no regression on the slow path.
 */
function createPacedYield(intervalMs = 50): () => Promise<void> {
  let last = Date.now();
  return async () => {
    if (Date.now() - last >= intervalMs) {
      await yieldToEventLoop();
      last = Date.now();
    }
  };
}

/**
 * Read exactly `length` bytes (accumulating short reads). Throws on early EOF.
 *
 * 첫 읽기가 요청한 만큼을 한 번에 주면 **그 버퍼를 그대로 돌려준다**. 예전에는
 * 무조건 `new Uint8Array(length)` 를 잡고 복사해 넣었는데, 파일 핸들은 거의 항상
 * 요청한 만큼을 한 번에 준다 — 즉 청크마다 16 MiB 할당 + 16 MiB 복사가 순수
 * 낭비였다. 상한인 2 GB 파일이면 그것만 2 GB 복사 + 128회 대형 할당(Hermes GC 압박)이다.
 */
async function readFull(read: ByteReader, length: number): Promise<Uint8Array> {
  const first = await read(length);
  if (first === null || first.length === 0) {
    throw new Error(`unexpected EOF: needed ${length}, got 0`);
  }
  if (first.length === length) return first; // 무복사 fast path
  if (first.length > length) {
    // 리더 계약 위반(요청보다 많이 줌). 잘라 버리면 스트림 위치가 어긋나 뒤가 통째로
    // 깨지므로 조용히 넘기지 않는다.
    throw new Error(`reader overran: asked ${length}, got ${first.length}`);
  }

  const out = new Uint8Array(length);
  out.set(first, 0);
  let filled = first.length;
  while (filled < length) {
    const piece = await read(length - filled);
    if (piece === null || piece.length === 0) {
      throw new Error(`unexpected EOF: needed ${length}, got ${filled}`);
    }
    out.set(piece, filled);
    filled += piece.length;
  }
  return out;
}

/**
 * Chunk-encrypt `plainSize` bytes from `read` into `write`.
 * Returns the framing the media_ref envelope must carry.
 */
export async function encryptStream(params: {
  read: ByteReader;
  write: ByteWriter;
  fileKey: Uint8Array;
  plainSize: number;
  chunkSize?: number;
  onProgress?: ProgressFn;
}): Promise<{ chunkCount: number; encryptedSize: number }> {
  const { read, write, fileKey, plainSize, chunkSize = PLAIN_CHUNK_SIZE, onProgress } = params;
  if (plainSize <= 0) throw new Error('plainSize must be positive');
  const count = chunkCount(plainSize, chunkSize);
  const pacedYield = createPacedYield();
  for (let i = 0; i < count; i += 1) {
    const plain = await readFull(read, plainSizeOfChunk(i, plainSize, chunkSize));
    // 암호문과 태그를 붙이지 않고 연달아 쓴다 — 붙이면 청크마다 16 MiB 를 새로
    // 할당해 통째로 복사하게 되고, 상한인 2 GB 파일이면 그 복사만 2 GB 다. 디스크에 남는
    // 바이트열은 완전히 동일하다(sealedᵢ = ciphertextᵢ‖tagᵢ).
    const sealed = encryptChunkDetached(fileKey, i, plain);
    await write(sealed.ciphertext);
    await write(sealed.tag);
    onProgress?.((i + 1) / count);
    await pacedYield();
  }
  return { chunkCount: count, encryptedSize: encryptedSize(plainSize, chunkSize) };
}

/**
 * Chunk-decrypt a sealed blob back to plaintext. `plainSize`/`chunkSize`/
 * `declaredChunkCount` come from the (authenticated, E2E) media_ref envelope.
 * Throws on framing mismatch or any failed chunk auth — a partial plaintext
 * must never be handed to the player as if it were the real file.
 */
export async function decryptStream(params: {
  read: ByteReader;
  write: ByteWriter;
  fileKey: Uint8Array;
  plainSize: number;
  chunkSize: number;
  declaredChunkCount: number;
  onProgress?: ProgressFn;
  /**
   * 뷰어가 닫히면 청크 루프를 끊는다. 청크 경계마다 검사하므로 실제 중단은 한 청크
   * (16 MiB) 안에서 일어난다. 던지면 호출부(`decryptFileToTemp`)의 `ok=false` 경로가
   * 반쯤 쓰인 **평문** 임시 파일을 지운다 — 중단이 평문을 남기면 안 된다(§S15).
   */
  signal?: AbortSignal;
}): Promise<void> {
  const { read, write, fileKey, plainSize, chunkSize, declaredChunkCount, onProgress, signal } =
    params;
  const count = chunkCount(plainSize, chunkSize);
  if (count !== declaredChunkCount) {
    throw new Error(
      `chunk_count mismatch: framing says ${count}, envelope says ${declaredChunkCount}`,
    );
  }
  const pacedYield = createPacedYield();
  for (let i = 0; i < count; i += 1) {
    if (signal?.aborted === true) throw new LargeMediaCancelled();
    const sealed = await readFull(read, sealedSizeOfChunk(i, plainSize, chunkSize));
    const plain = decryptChunk(fileKey, i, sealed);
    if (plain === null) throw new Error(`chunk ${i} failed authentication`);
    await write(plain);
    onProgress?.((i + 1) / count);
    await pacedYield();
  }
  const trailing = await read(1);
  if (trailing !== null && trailing.length > 0) {
    throw new Error('blob has trailing bytes beyond the declared framing');
  }
}

// --- expo-file-system wiring ------------------------------------------------------

/** Prefix for every temp file this path creates — the startup sweep matches it. */
export const LARGE_MEDIA_TMP_PREFIX = 'secret-large-';

async function openTempWriter(name: string): Promise<{
  uri: string;
  write: ByteWriter;
  close: () => void;
}> {
  const { File, FileMode, Paths } = await import('expo-file-system');
  const file = new File(Paths.cache, name);
  try {
    file.delete();
  } catch {
    // absent — fine
  }
  file.create({ overwrite: true, intermediates: true });
  const handle = file.open(FileMode.WriteOnly);
  return {
    uri: file.uri,
    write: (bytes) => {
      handle.writeBytes(bytes);
      return Promise.resolve();
    },
    close: () => handle.close(),
  };
}

async function openFileReader(uri: string): Promise<{ read: ByteReader; close: () => void }> {
  const { File, FileMode } = await import('expo-file-system');
  const handle = new File(uri).open(FileMode.ReadOnly);
  return {
    read: (maxLen) => {
      const bytes = handle.readBytes(maxLen);
      return Promise.resolve(bytes.length === 0 ? null : bytes);
    },
    close: () => handle.close(),
  };
}

/**
 * 여러 파일을 **하나의 연속된 바이트열처럼** 읽는다.
 *
 * 병렬 다운로드가 조각을 그대로 남기기 때문에 필요하다(합치는 복사를 없앴다 —
 * {@link downloadRanges} 주석). 복호기는 `read(maxLen)` 만 알면 되므로, 여기서
 * 파일 경계를 감춰 주면 복호 쪽은 바뀌지 않는다.
 *
 * ⚠️ 청크 경계와 조각 경계는 서로 맞지 않는다(16MiB 청크 vs 1/6 조각). 그래서 한
 * 번의 read 가 조각을 걸칠 수 있고, 이 함수는 **요청한 만큼 못 주면 그만큼만**
 * 돌려준다 — 나머지는 호출부(`readFull`)가 이어서 요청한다.
 */
async function openConcatReader(uris: string[]): Promise<{ read: ByteReader; close: () => void }> {
  const { File, FileMode } = await import('expo-file-system');
  let index = 0;
  let handle: { readBytes: (n: number) => Uint8Array; close: () => void } | null = null;
  const closeCurrent = (): void => {
    if (handle === null) return;
    try {
      handle.close();
    } catch {
      // 이미 닫혔으면 그만
    }
    handle = null;
  };
  return {
    read: (maxLen) => {
      for (;;) {
        const uri = uris[index];
        if (uri === undefined) return Promise.resolve(null);
        handle ??= new File(uri).open(FileMode.ReadOnly);
        const bytes = handle.readBytes(maxLen);
        if (bytes.length > 0) return Promise.resolve(bytes);
        // 이 조각을 다 읽었다 — 다음 조각으로 넘어간다.
        closeCurrent();
        index += 1;
      }
    },
    close: closeCurrent,
  };
}

/**
 * 캐시 볼륨의 남은 바이트. 못 재면 undefined — 못 잰다고 전송을 막지는 않는다.
 * (expo-file-system 의 `Paths.availableDiskSpace` 는 동기 getter라 네이티브가
 * 없는 환경/웹에서 throw 할 수 있어 try 로 감싼다.)
 */
export async function availableCacheBytes(): Promise<number | undefined> {
  try {
    const { Paths } = await import('expo-file-system');
    const free = Paths.availableDiskSpace;
    return typeof free === 'number' && Number.isFinite(free) && free > 0 ? free : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 전송 시작 전 게이트: 크기 상한 · 네이티브 AES 존재 · 디스크 여유.
 *
 * 왜 여기(공용 모듈)인가: 비밀채팅·일반채팅 두 발신 경로가 모두 이 함수를 지나므로
 * 한쪽만 검사가 빠지는 일이 없다. 실패하면 **사용자에게 그대로 보여 줄 수 있는**
 * 한국어 메시지를 담은 Error 를 던진다 — 상한인 2 GB 를 다 암호화한 뒤 마지막에
 * 원인 모를 실패를 내는 것보다 시작 전에 이유를 말하고 멈추는 편이 낫다.
 */
export async function assertLargeMediaSendable(plainSize: number): Promise<void> {
  const blocker = largeMediaSendBlocker({
    plainSize,
    availableBytes: await availableCacheBytes(),
  });
  if (blocker !== null) {
    console.warn(
      `[large-media] refused before start: ${blocker} ` +
        `(plainSize=${plainSize}, need=${requiredFreeBytes(plainSize)}, ${largeMediaCryptoDiagnostic()})`,
    );
    throw new LargeMediaBlocked(blocker);
  }
}

/** 수신(복호) 전 게이트 — 네이티브 AES 부재 · 평문을 풀어 놓을 공간. */
export async function assertLargeMediaReceivable(plainSize: number): Promise<void> {
  const blocker = largeMediaReceiveBlocker({
    plainSize,
    availableBytes: await availableCacheBytes(),
  });
  if (blocker !== null) {
    console.warn(`[large-media] decrypt refused: ${blocker} (${largeMediaCryptoDiagnostic()})`);
    throw new LargeMediaBlocked(blocker);
  }
}

/** Best-effort delete of a temp file created by this module. */
export async function deleteTempFile(uri: string): Promise<void> {
  try {
    const { File } = await import('expo-file-system');
    new File(uri).delete();
  } catch {
    // already gone / never created — fine
  }
}

/**
 * Encrypt a picked local file into an app-cache temp blob (disk→disk).
 * Caller MUST `deleteTempFile(uri)` after the upload (finally-block).
 */
export async function encryptFileToTemp(
  srcUri: string,
  plainSize: number,
  fileKey: Uint8Array,
  onProgress?: ProgressFn,
): Promise<{ uri: string; encryptedSize: number; chunkCount: number }> {
  // 파일 핸들을 열기 전에 막는다 — 상한 초과·저장공간 부족·네이티브 AES 부재는
  // 어차피 실패할 일이고, 임시 파일을 만들기 전에 끝내야 뒤처리가 없다.
  await assertLargeMediaSendable(plainSize);
  const src = await openFileReader(srcUri);
  const dest = await openTempWriter(`${LARGE_MEDIA_TMP_PREFIX}enc-${Date.now()}.bin`);
  try {
    const startedAt = Date.now();
    const framing = await encryptStream({
      read: src.read,
      write: dest.write,
      fileKey,
      plainSize,
      onProgress,
    });
    const seconds = (Date.now() - startedAt) / 1000;
    console.log(
      `[large-media] encrypted ${(plainSize / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)}s` +
        ` (${(plainSize / 1e6 / Math.max(seconds, 0.001)).toFixed(1)} MB/s, crypto=${aesGcm.name})`,
    );
    return { uri: dest.uri, ...framing };
  } catch (err) {
    dest.close();
    src.close();
    await deleteTempFile(dest.uri);
    throw err;
  } finally {
    // close() is idempotent-unsafe on some platforms — guard with try.
    try {
      dest.close();
    } catch {
      /* already closed on the error path */
    }
    try {
      src.close();
    } catch {
      /* already closed on the error path */
    }
  }
}

/**
 * Decrypt a downloaded sealed blob into a playable plaintext temp file.
 * Framing inputs come from the E2E media_ref envelope. Caller deletes both
 * files when the viewer closes.
 */
export async function decryptFileToTemp(
  /** 암호문이 놓인 파일(들). 병렬로 받은 조각은 여러 개이고 **순서가 곧 바이트 순서**다. */
  encUri: string | string[],
  params: { plainSize: number; chunkSize: number; chunkCount: number; fileKey: Uint8Array },
  onProgress?: ProgressFn,
  signal?: AbortSignal,
): Promise<{ uri: string }> {
  // 평문을 통째로 캐시에 풀어 놓는 경로다 — 2 GB 짜리면 2 GB 가 더 필요하다.
  // 공간이 없으면 반쯤 쓰다 실패하느니 시작 전에 이유를 말하고 멈춘다.
  await assertLargeMediaReceivable(params.plainSize);
  const src = Array.isArray(encUri) ? await openConcatReader(encUri) : await openFileReader(encUri);
  const dest = await openTempWriter(`${LARGE_MEDIA_TMP_PREFIX}plain-${Date.now()}.mp4`);
  let ok = false;
  try {
    const startedAt = Date.now();
    await decryptStream({
      read: src.read,
      write: dest.write,
      fileKey: params.fileKey,
      plainSize: params.plainSize,
      chunkSize: params.chunkSize,
      declaredChunkCount: params.chunkCount,
      onProgress,
      ...(signal !== undefined && { signal }),
    });
    const seconds = (Date.now() - startedAt) / 1000;
    console.log(
      `[large-media] decrypted ${(params.plainSize / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)}s` +
        ` (${(params.plainSize / 1e6 / Math.max(seconds, 0.001)).toFixed(1)} MB/s, crypto=${aesGcm.name})`,
    );
    ok = true;
    return { uri: dest.uri };
  } finally {
    try {
      dest.close();
    } catch {
      /* noop */
    }
    try {
      src.close();
    } catch {
      /* noop */
    }
    if (!ok) await deleteTempFile(dest.uri);
  }
}

/**
 * PUT the encrypted temp blob to the upload destination. Streams from disk
 * (BINARY_CONTENT) — never loads the blob into JS memory. Presigned S3 URLs
 * are absolute + unauthenticated; the local-backend relay is relative +
 * Bearer-authenticated.
 */
export async function uploadEncryptedBlob(
  dest: { url: string; headers?: Record<string, string> | null; requires_auth: boolean },
  fileUri: string,
  onProgress?: ProgressFn,
): Promise<void> {
  const { FileSystemUploadType, createUploadTask } = await import('expo-file-system/legacy');
  const url = dest.url.startsWith('http') ? dest.url : serverBaseUrl + dest.url;
  const headers: Record<string, string> = { ...(dest.headers ?? {}) };
  if (dest.requires_auth) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const task = createUploadTask(
    url,
    fileUri,
    { httpMethod: 'PUT', uploadType: FileSystemUploadType.BINARY_CONTENT, headers },
    (p) => {
      if (p.totalBytesExpectedToSend > 0) {
        onProgress?.(p.totalBytesSent / p.totalBytesExpectedToSend);
      }
    },
  );
  // 처리량을 남긴다 — 암호화(`encryptFileToTemp`)는 이미 재고 있는데 업로드는 재는
  // 곳이 없어, 큰 동영상이 느릴 때 **암호화가 느린 건지 회선이 느린 건지** 구분할
  // 방법이 없었다. 최적화는 이 둘의 비율을 봐야 어디를 만질지 정할 수 있다.
  const startedAt = Date.now();
  const res = await task.uploadAsync();
  if (!res || res.status < 200 || res.status >= 300) {
    // 화면에는 사람이 읽을 사유를, 로그에는 상태 코드를 남긴다 (2026-10-21). 예전엔
    // "blob upload failed: HTTP 413" 가 그대로 전송 실패 창에 떴다.
    console.warn(`[large-media] blob upload failed: HTTP ${res?.status ?? 'aborted'}`);
    throw new Error(uploadFailureMessage(res?.status));
  }
  const seconds = (Date.now() - startedAt) / 1000;
  const sent = await fileSizeOrZero(fileUri);
  console.log(
    `[large-media] uploaded ${(sent / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)}s` +
      ` (${(sent / 1e6 / Math.max(seconds, 0.001)).toFixed(1)} MB/s)`,
  );
}

/**
 * 병렬 Range 다운로드의 연결 수.
 *
 * ⚠️ 왜 병렬인가 — 실측(2026-09-02 · 798MB · 노트8→에뮬):
 *
 *   업로드    65.0s (12.3 MB/s)
 *   다운로드 161.1s ( 5.0 MB/s)   ← 같은 회선인데 2.5배 느리다
 *
 * 단일 연결이 회선을 다 못 쓰는 전형적인 모습이다(TCP 창·서버측 연결당 제한).
 * S3 는 Range 를 지원하므로 구간을 나눠 동시에 받으면 그만큼 메워진다.
 *
 * 6 으로 둔다. 늘릴수록 무조건 빨라지지는 않는다 — 연결마다 핸드셰이크·혼잡제어
 * 비용이 붙고, 서버가 연결당 제한을 걸어 두면 어느 지점부터는 오히려 느려진다.
 * 실측으로 조정할 값이라 상수로 뽑아 둔다 (로그의 `parallel×N` 으로 비교하면 된다).
 */
const DOWNLOAD_PARTS = 6;

/**
 * 조각 파일 이름 접미사 — `<blob>.part0` … 형태. blob 캐시 이름 뒤에 붙이므로
 * TTL·sweep 규칙(`LARGE_MEDIA_BLOB_PREFIX` 로 시작)이 조각에도 그대로 적용된다.
 */
const BLOB_PART_SUFFIX = '.part';

/** 조각 파일이 디스크를 마지막 한 뼘까지 채우지 않도록 남겨 두는 여유. */
const PARALLEL_DISK_HEADROOM_BYTES = 256 * 1024 * 1024;

/**
 * 이 크기 아래는 나누지 않는다 — 구간당 왕복 비용이 이득보다 크다.
 * (4 조각으로 나눌 값어치가 있으려면 조각 하나가 최소 몇 MB 는 돼야 한다.)
 */
const PARALLEL_DOWNLOAD_MIN_BYTES = 32 * 1024 * 1024;

/** 로그용 파일 크기 — 못 재면 0 (측정 실패가 전송을 막으면 안 된다). */
async function fileSizeOrZero(uri: string): Promise<number> {
  try {
    const { File } = await import('expo-file-system');
    const size = new File(uri).size;
    return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 0;
  } catch {
    return 0;
  }
}

/**
 * Download the sealed blob to an app-cache temp file (resumable — S3 serves
 * Range). Returns the local uri; caller feeds it to `decryptFileToTemp`. Pass
 * `destUri` to download to a specific path (the blob cache); otherwise a fresh
 * `dl-<ts>` temp is used.
 */
/**
 * 원격 blob 의 바이트 수 — `Range: bytes=0-0` 응답의 `Content-Range` 에서 읽는다.
 *
 * HEAD 를 쓰지 않는 이유: presigned URL 은 서명이 **메서드에 묶여 있어** GET 으로
 * 서명된 URL 에 HEAD 를 보내면 403 이 난다. 1바이트 GET 은 같은 메서드라 안전하고,
 * 동시에 "이 서버가 Range 를 실제로 지원하는지" 까지 한 번에 확인된다.
 *
 * 총 크기를 모르거나 Range 를 못 쓰면 null — 호출부가 단일 스트림으로 떨어진다.
 */
async function probeRangeSupport(
  url: string,
  headers: Record<string, string>,
): Promise<number | null> {
  try {
    const res = await fetch(url, { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' } });
    // 206 이 아니면 서버가 Range 를 무시한 것이다 — 나눠 받으면 같은 데이터를
    // 네 번 받게 되므로 반드시 단일 스트림으로 떨어져야 한다.
    if (res.status !== 206) return null;
    const contentRange = res.headers.get('content-range');
    if (contentRange === null) return null;
    const total = Number(contentRange.split('/')[1]);
    return Number.isFinite(total) && total > 0 ? total : null;
  } catch {
    return null;
  }
}

/**
 * 구간을 나눠 동시에 받아 **하나의 파일에 제자리로** 쓴다.
 *
 * 조각 파일을 따로 만들고 이어 붙이지 않는다 — 그러면 798MB 한 벌이 더 필요하고
 * (받는 쪽은 이미 암호문 + 평문 두 벌을 쓴다) 전체를 한 번 더 복사하는 시간까지
 * 든다. `FileHandle.offset` 으로 각 조각을 자기 자리에 바로 쓰면 둘 다 없다.
 */
/**
 * 구간 병렬 다운로드 — **JS 힙을 쓰지 않는다.**
 *
 * ## 왜 fetch 로는 안 되는가 (2026-09-03 회귀)
 *
 * 처음엔 조각마다 `fetch(...).arrayBuffer()` 로 받아 파일에 썼다. 그런데
 * `expo.modules.fetch` 는 응답 본문을 **전부 힙에 모은 뒤** JS 로 넘긴다
 * (NativeResponse.pumpResponseBodyStream → okio `Buffer.readByteArray`), 게다가
 * okio 버퍼 → byte[] → JS ArrayBuffer 로 복사가 겹친다. 조각을 아무리 잘게 잘라도
 * **동시에 받는 수만큼** 그 비용이 곱해져서, 안드로이드 200MB 힙에서
 * OutOfMemoryError 로 앱이 통째로 죽었다.
 *
 * 그래서 받는 일은 네이티브 다운로더에게 넘긴다 — `createDownloadResumable` 은
 * 소켓에서 파일로 바로 흘리므로 JS 힙에 아무것도 올라오지 않는다. 조각마다 임시
 * 파일로 받고, 다 받으면 순서대로 이어 붙인다. 이어 붙일 때만 작은 버퍼를 쓴다.
 *
 * 대가는 디스크다 — 조각 파일 + 합본이 잠시 공존한다(암호문 크기의 2배). 그래서
 * 호출부가 여유 공간을 먼저 재고, 모자라면 단일 스트림으로 간다.
 */
/**
 * 구간 병렬 다운로드 — **JS 힙도 쓰지 않고, 이어 붙이지도 않는다.**
 *
 * ## 왜 fetch 가 아닌가 (2026-09-03)
 *
 * `expo.modules.fetch` 는 응답 본문을 **전부 힙에 모은 뒤** JS 로 넘긴다
 * (NativeResponse.pumpResponseBodyStream → okio `Buffer.readByteArray`). 조각을
 * 잘게 썰어도 동시 수신 수만큼 곱해져서, 안드로이드 200MB 힙에서 OutOfMemoryError
 * 로 앱이 통째로 죽었다. 그래서 받는 일은 네이티브 다운로더에게 넘긴다 —
 * 소켓에서 파일로 바로 흘러 JS 힙에 아무것도 올라오지 않는다.
 *
 * ## 왜 합치지 않는가
 *
 * 처음엔 조각을 받아 한 파일로 이어 붙였는데, 798MB 기준 **추가로 1.6GB 를 읽고
 * 쓰는** 일이라 다운로드 자체(14초)보다 이어 붙이기가 더 오래 걸렸다. 복호기는
 * `read(maxLen)` 만 알면 되므로, 조각을 그대로 두고 **여러 파일을 하나처럼 읽는**
 * 리더({@link openConcatReader})를 쓰면 복사가 통째로 사라진다.
 *
 * 그래서 이 함수는 조각 파일 목록을 돌려주고, 그 목록이 곧 blob 캐시다.
 */
async function downloadRanges(
  url: string,
  headers: Record<string, string>,
  target: string,
  totalBytes: number,
  onProgress?: ProgressFn,
  signal?: AbortSignal,
): Promise<string[]> {
  const { createDownloadResumable, getInfoAsync, deleteAsync } =
    await import('expo-file-system/legacy');
  const partUri = (i: number): string => `${target}${BLOB_PART_SUFFIX}${i}`;
  const partSize = Math.ceil(totalBytes / DOWNLOAD_PARTS);
  const partCount = Math.min(DOWNLOAD_PARTS, Math.max(1, Math.ceil(totalBytes / partSize)));

  // 조각별 수신량 — 진행률은 이 합으로 낸다(조각이 제각각 끝나므로 순서 무관).
  const done = new Array<number>(partCount).fill(0);
  const emit = (): void => {
    let sum = 0;
    for (const n of done) sum += n;
    onProgress?.(Math.min(1, sum / totalBytes));
  };

  const tasks: { cancelAsync: () => Promise<unknown> }[] = [];
  let abortListener: (() => void) | null = null;
  if (signal !== undefined) {
    if (signal.aborted) throw new LargeMediaCancelled();
    abortListener = () => {
      for (const t of tasks) void t.cancelAsync().catch(() => {});
    };
    signal.addEventListener('abort', abortListener);
  }

  let ok = false;
  try {
    await Promise.all(
      Array.from({ length: partCount }, async (_unused, i) => {
        const start = i * partSize;
        const end = Math.min(start + partSize, totalBytes) - 1;
        const task = createDownloadResumable(
          url,
          partUri(i),
          { headers: { ...headers, Range: `bytes=${start}-${end}` } },
          (progress) => {
            done[i] = progress.totalBytesWritten;
            emit();
          },
        );
        tasks.push(task);
        const res = await task.downloadAsync();
        if (signal?.aborted === true) throw new LargeMediaCancelled();
        // 206 이어야 한다. 200 이면 서버가 Range 를 무시하고 전체를 보낸 것이라,
        // 그대로 이어 읽으면 조각마다 전체 파일이 들어간 쓰레기가 된다.
        if (!res || res.status !== 206) {
          throw new Error(`range download failed: HTTP ${res ? res.status : 'none'}`);
        }
        // 받은 조각이 요청한 구간과 같은 길이인지 본다. 여기서 막지 않으면 잘린
        // 조각이 캐시에 남아, 이후 재생이 매번 같은 복호 실패를 반복한다.
        const want = end - start + 1;
        const info = await getInfoAsync(partUri(i));
        const got = info.exists ? (info.size ?? 0) : 0;
        if (got !== want) {
          throw new Error(`part ${i} size mismatch: got ${got}, want ${want}`);
        }
      }),
    );
    ok = true;
    return Array.from({ length: partCount }, (_unused, i) => partUri(i));
  } finally {
    if (abortListener !== null) signal?.removeEventListener('abort', abortListener);
    if (!ok) {
      // 실패하면 조각을 남기지 않는다 — 반쪽짜리 캐시가 남으면 스스로 낫지 않는다.
      for (let i = 0; i < partCount; i += 1) {
        try {
          await deleteAsync(partUri(i), { idempotent: true });
        } catch {
          // 없으면 그만
        }
      }
    }
  }
}

export async function downloadEncryptedBlob(
  src: { download_url: string; requires_auth: boolean },
  onProgress?: ProgressFn,
  destUri?: string,
  signal?: AbortSignal,
  /**
   * 받은 blob 이 놓인 파일들. 병렬 경로는 조각을 합치지 않으므로 **여러 개**이고,
   * 단일 스트림은 하나다. 순서가 곧 바이트 순서다 — 섞지 마라.
   */
): Promise<{ uris: string[] }> {
  const { cacheDirectory, createDownloadResumable } = await import('expo-file-system/legacy');
  const url = src.download_url.startsWith('http')
    ? src.download_url
    : serverBaseUrl + src.download_url;
  const headers: Record<string, string> = {};
  if (src.requires_auth) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  const target = destUri ?? `${cacheDirectory ?? ''}${LARGE_MEDIA_TMP_PREFIX}dl-${Date.now()}.bin`;

  // ─── 병렬 Range 우선 ────────────────────────────────────────────────
  // 단일 연결이 회선을 다 못 쓴다(실측: 업로드 12.3 MB/s vs 다운로드 5.0 MB/s).
  // 서버가 Range 를 주면 나눠 받고, 아니면 아래 단일 스트림으로 그대로 떨어진다 —
  // 폴백이 있어야 로컬 백엔드·프록시처럼 Range 를 안 주는 환경에서 안 깨진다.
  const parallelStartedAt = Date.now();
  const totalBytes = await probeRangeSupport(url, headers);
  // 조각을 합치지 않으므로 필요한 공간은 암호문 크기 그대로다(예전엔 합본까지 2배가
  // 필요했다). 그래도 마지막 한 뼘까지 채우지는 않는다.
  const freeBytes = await availableCacheBytes();
  const diskOkForParts =
    totalBytes !== null &&
    (freeBytes === undefined || freeBytes > totalBytes + PARALLEL_DISK_HEADROOM_BYTES);
  // 경로 선택을 **항상** 남긴다 — 어느 쪽으로 갔는지 모르면 느림·실패 제보를 볼 수 없다.
  console.log(
    `[large-media] download plan · size=${totalBytes === null ? 'unknown' : `${(totalBytes / 1e6).toFixed(1)}MB`}` +
      ` · free=${freeBytes === undefined ? 'unknown' : `${(freeBytes / 1e6).toFixed(0)}MB`}` +
      ` · parts=${totalBytes !== null && totalBytes >= PARALLEL_DOWNLOAD_MIN_BYTES && diskOkForParts ? DOWNLOAD_PARTS : 1}`,
  );
  if (totalBytes !== null && totalBytes >= PARALLEL_DOWNLOAD_MIN_BYTES && diskOkForParts) {
    try {
      const uris = await downloadRanges(url, headers, target, totalBytes, onProgress, signal);
      const seconds = (Date.now() - parallelStartedAt) / 1000;
      console.log(
        `[large-media] downloaded ${(totalBytes / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)}s` +
          ` (${(totalBytes / 1e6 / Math.max(seconds, 0.001)).toFixed(1)} MB/s, parallel×${DOWNLOAD_PARTS})`,
      );
      return { uris };
    } catch (err) {
      if (err instanceof LargeMediaCancelled) {
        await deleteTempFile(target);
        throw err;
      }
      // 조각 받기가 실패하면 부분 파일을 지우고 단일 스트림으로 다시 받는다 —
      // 반쯤 쓰인 파일을 남기면 다음 열람이 그걸 완성본으로 오인한다.
      console.warn('[large-media] 병렬 다운로드 실패 · 단일 스트림으로 재시도:', String(err));
      await deleteTempFile(target);
    }
  }

  const task = createDownloadResumable(url, target, { headers }, (p) => {
    if (p.totalBytesExpectedToWrite > 0) {
      onProgress?.(p.totalBytesWritten / p.totalBytesExpectedToWrite);
    }
  });
  // 뷰어를 닫으면 **네이티브 task 를 실제로 끊는다.** 이게 없으면 모달을 닫아도 GB 급
  // 다운로드가 끝까지 돌면서 사용자에게는 아무 표시도 남지 않는다(링은 이미 사라진 뒤다).
  let abortListener: (() => void) | null = null;
  if (signal !== undefined) {
    if (signal.aborted) throw new LargeMediaCancelled();
    abortListener = () => void task.cancelAsync().catch(() => {});
    signal.addEventListener('abort', abortListener);
  }
  // 업로드와 같은 이유로 처리량을 남긴다 — 복호는 이미 재고 있어서, 이 값까지
  // 있어야 "받기가 느린 건지 복호가 느린 건지" 가 갈린다.
  const startedAt = Date.now();
  let result: Awaited<ReturnType<typeof task.downloadAsync>>;
  try {
    result = await task.downloadAsync();
  } finally {
    if (abortListener !== null) signal?.removeEventListener('abort', abortListener);
  }
  if (result && result.status >= 200 && result.status < 300) {
    const seconds = (Date.now() - startedAt) / 1000;
    const got = await fileSizeOrZero(target);
    console.log(
      `[large-media] downloaded ${(got / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)}s` +
        ` (${(got / 1e6 / Math.max(seconds, 0.001)).toFixed(1)} MB/s)`,
    );
  }
  if (signal?.aborted === true) {
    // 부분 파일은 남기지 않는다 — 다음 열람이 그걸 완성된 blob 캐시로 오인한다.
    await deleteTempFile(target);
    throw new LargeMediaCancelled();
  }
  if (!result || result.status < 200 || result.status >= 300) {
    await deleteTempFile(target);
    throw new Error(`blob download failed: HTTP ${result?.status ?? 'aborted'}`);
  }
  return { uris: [target] };
}

/** Filesystem-safe cache filename for a media's sealed blob. */
/**
 * 암호문 blob 캐시 prefix. `LARGE_MEDIA_TMP_PREFIX` 의 하위이지만 **수명 규칙이
 * 다르다** — sweep 이 매번 지우는 대신 `BLOB_CACHE_TTL_MS` 로 관리한다.
 */
export const LARGE_MEDIA_BLOB_PREFIX = `${LARGE_MEDIA_TMP_PREFIX}blob-`;

function blobCacheName(mediaId: string): string {
  return `${LARGE_MEDIA_BLOB_PREFIX}${mediaId.replace(/[^a-zA-Z0-9_-]/g, '_')}.bin`;
}

/**
 * Download the sealed blob for `mediaId` ONCE and keep it in the app cache, so
 * re-opening the same secret video (view or save) does not re-download it. The
 * blob is pure ciphertext — the file key lives only inside the E2E media_ref
 * envelope, never on disk — so caching it leaks nothing. Cleared by the startup
 * sweep (its name carries the swept `secret-large-` prefix). Callers must NOT
 * delete the returned uri; it is the cache.
 */
export async function ensureEncryptedBlob(
  mediaId: string,
  src: { download_url: string; requires_auth: boolean },
  onProgress?: ProgressFn,
  signal?: AbortSignal,
  /**
   * 이 blob 이 **정확히 몇 바이트여야 하는가**(암호문 기준). 봉투가 평문 크기와 청크
   * 크기를 들고 있으므로 호출부가 `encryptedSize()` 로 계산해 넘긴다. 없으면 크기
   * 검증을 건너뛴다 — 되도록 넘겨라(아래 주석 참조).
   */
  expectedBytes?: number,
): Promise<{ uris: string[]; cached: boolean }> {
  const { cacheDirectory, getInfoAsync, deleteAsync } = await import('expo-file-system/legacy');
  const destUri = `${cacheDirectory ?? ''}${blobCacheName(mediaId)}`;

  // 새 blob 을 받기(또는 캐시 히트) 전에 TTL 지난 다른 blob 들을 걷어낸다.
  // 지금 쓰려는 파일과 그 조각(`.partN`)은 이름 접두어로 제외한다.
  // 왜 여기냐는 `evictStaleBlobCaches` 주석 참조.
  await evictStaleBlobCaches(blobCacheName(mediaId));

  // 캐시는 단일 파일이거나(단일 스트림) 조각 여러 개다(병렬). 둘 다 찾아본다.
  const candidates: string[] = [];
  let total = 0;
  const single = await getInfoAsync(destUri);
  if (single.exists && (single.size ?? 0) > 0) {
    candidates.push(destUri);
    total = single.size ?? 0;
  } else {
    for (let i = 0; i < DOWNLOAD_PARTS; i += 1) {
      const uri = `${destUri}${BLOB_PART_SUFFIX}${i}`;
      const info = await getInfoAsync(uri);
      if (!info.exists || (info.size ?? 0) === 0) break;
      candidates.push(uri);
      total += info.size ?? 0;
    }
  }

  if (candidates.length > 0) {
    // ⚠️ "파일이 있고 0바이트가 아니다" 만으로는 부족하다 (2026-09-03).
    //
    // 다운로드가 중간에 죽으면(예전 OOM 크래시) **잘린 파일**이 이 자리에 그대로
    // 남는다. 그러면 다음 재생은 그 반쪽짜리를 완성본으로 믿고 복호하다가
    // `unexpected EOF` 나 `chunk 0 failed authentication` 으로 실패했고, 캐시가
    // 지워지지 않으니 **몇 번을 다시 열어도 영원히 같은 실패**였다 — 사용자에겐
    // "동영상을 준비하지 못했습니다" 만 보였다.
    if (expectedBytes === undefined || total === expectedBytes) {
      onProgress?.(1);
      return { uris: candidates, cached: true };
    }
    console.warn(
      `[large-media] blob 캐시 크기 불일치 · 버리고 다시 받는다 · got=${total} want=${expectedBytes}`,
    );
    for (const uri of candidates) {
      try {
        await deleteAsync(uri, { idempotent: true });
      } catch {
        // 못 지워도 아래 다운로드가 덮어쓴다
      }
    }
  }

  return downloadEncryptedBlob(src, onProgress, destUri, signal).then((dl) => ({
    uris: dl.uris,
    cached: false,
  }));
}

/**
 * 시작 sweep 삭제 대상 판정 (순수 함수 · 단위 테스트 대상).
 *
 * `secret-large-*` (대용량 임시/blob) 와 `secret-media-*` (비밀방 인라인 평문) 만
 * 지운다. `normal-media-*` 는 일부러 남긴다 — 일반방은 Signal 과 같은 로컬 보관
 * UX 이고, CDN TTL(30일) 이후엔 재다운로드가 불가해 캐시가 곧 히스토리다.
 */
export function isSweptTempName(name: string): boolean {
  // ⚠️ blob 캐시는 예외다 — 아래 `isStaleBlobCache` 가 TTL 로 따로 관리한다.
  if (name.startsWith(LARGE_MEDIA_BLOB_PREFIX)) return false;
  return (
    name.startsWith(LARGE_MEDIA_TMP_PREFIX) ||
    name.startsWith(SECRET_MEDIA_TMP_PREFIX) ||
    // 보안 뷰어가 전체화면용으로 푸는 평문. 뷰어가 언마운트에서 스스로 지우지만
    // 크래시·강제종료면 남는다 — 그런데 이 두 접두어가 어느 판정에도 없어서
    // **어느 경로로도 회수되지 않는 평문**이었다 (2026-09-13).
    name.startsWith(SECRET_PDF_TMP_PREFIX) ||
    name.startsWith(SECRET_VIDEO_TMP_PREFIX)
  );
}

/**
 * 대용량 미디어 **암호문** blob 캐시를 얼마나 들고 있을 것인가.
 *
 * ⚠️ 회귀 (2026-08-19): `blobCacheName` 은 mediaId 로 이름이 **고정**이라 한 세션
 * 안에서는 재사용됐지만, 시작 sweep 이 `secret-large-*` 를 **전부** 지워서 앱을 껐다
 * 켜면 같은 영상을 처음부터 다시 받았다 — 제보: "영상 처음에 다운 받으면 1시간
 * 이내로 다시 열면 다시 다운 받을 필요 없이 바로 열리게".
 *
 * 이 파일은 **평문이 아니라 암호문**이다 — CDN 이 가진 것과 같은 바이트다. 지워도
 * 보안 이득이 없고(열쇠는 봉투에 있지 파일에 없다), K_author 회수도 무력화하지
 * 않는다. 반대로 지우면 대용량 재다운로드만 강제한다. 그래서 sweep 의 "평문은 뷰어
 * 수명만큼만" 규율에서 **분리**한다.
 *
 * 평문 쪽(`secret-large-plain-*` · `secret-large-enc-*` · `secret-large-dl-*`)은
 * 규율 그대로 매 시작 삭제된다.
 *
 * 6시간은 요청받은 1시간을 여유 있게 덮으면서, 디스크가 "최근에 본 영상" 이상으로
 * 늘어나지 않는 선이다.
 */
export const BLOB_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/** 이름이 blob 캐시이고 TTL 을 넘겼는가 (순수 함수 · 단위 테스트 대상). */
export function isStaleBlobCache(
  name: string,
  modificationTimeMs: number | undefined,
  nowMs: number,
  ttlMs: number = BLOB_CACHE_TTL_MS,
): boolean {
  if (!name.startsWith(LARGE_MEDIA_BLOB_PREFIX)) return false;
  // 시각을 모르면 남긴다 — 이름이 고정이라 다음 다운로드가 어차피 덮어쓴다.
  // 모른다고 지우면 방금 받은 영상을 지울 수 있다.
  if (modificationTimeMs === undefined) return false;
  return nowMs - modificationTimeMs > ttlMs;
}

/**
 * **버려진** 일반방 미디어 파일인가 — 옛 난수 이름만 참.
 *
 * ⚠️ 배경 (2026-08-18): `writeToTempFile` 이 열 때마다 `Date.now()-난수` 로 새
 * 파일을 만들었고, 일반방 파일은 시작 sweep 대상이 아니라 아무도 안 지웠다. 같은
 * 사진을 열 때마다 사본이 하나씩 쌓였고, 실기기·에뮬 저장소가 그렇게 찼다
 * (에뮬은 /data 가 94% 까지 차서 APK 설치가 실패했다).
 *
 * 지금은 경로를 messageId hex 로 고정하므로 재다운로드해도 같은 파일을 덮어쓴다.
 * 그래서 **난수 이름을 가진 파일은 전부 과거의 고아**다 — 어떤 코드도 그 이름을
 * 다시 계산해 낼 수 없어 영원히 못 찾는다.
 *
 * ⛔ 고정 이름(`normal-media-<hex>`)은 절대 건드리지 않는다. 일반방 캐시는
 * `isSweptTempName` 주석대로 **곧 히스토리다** — CDN TTL(30일)이 지나면 재다운로드가
 * 불가하다. 그래서 나이나 총량이 아니라 **이름 모양**으로만 가른다: 지워도 잃을
 * 것이 없는 것만 지운다.
 *
 *   지운다:  normal-media-1723980000000-482913.jpg   (시각-난수)
 *            normal-media-1723980000000-482913        (원본 이름용 디렉터리)
 *   남긴다:  normal-media-ab12…cd.jpg                 (messageId hex · 32자)
 *            normal-media-ab12…cd                     (원본 이름용 디렉터리)
 */
const LEGACY_RANDOM_NORMAL_MEDIA = /^\d+-\d+(\..+)?$/;

export function isOrphanedNormalMediaName(name: string): boolean {
  if (!name.startsWith(NORMAL_MEDIA_TMP_PREFIX)) return false;
  return LEGACY_RANDOM_NORMAL_MEDIA.test(name.slice(NORMAL_MEDIA_TMP_PREFIX.length));
}

/**
 * TTL 이 지난 **암호문 blob 캐시**를 걷어낸다 — 앱 시작 밖에서도 돈다.
 *
 * `BLOB_CACHE_TTL_MS` 주석은 "디스크가 '최근에 본 영상' 이상으로 늘어나지 않는 선"
 * 이라고 선언하지만, 그 판정을 실제로 돌리는 곳은 `sweepLargeMediaTempFiles` 하나뿐이고
 * 그건 **앱 시작 시 한 번만** 돈다. 그래서 앱을 죽이지 않고 계속 쓰면 6시간이 한참 지난
 * blob 도 그대로 남아, 본 영상 수만큼 원본 크기 암호문이 쌓인다 — 주석이 약속한 상한이
 * 실제로는 없었다(2026-09-08). 새 blob 을 잡기 직전에 여기서 한 번 걷어내, 코드가 그
 * 주석대로 동작하게 한다.
 *
 * 판정은 시작 sweep 과 **같은 순수 함수**(`isStaleBlobCache`)를 쓴다 — 두 경로가 다른
 * 규칙으로 갈리면 "시작할 땐 지워지는데 돌다가는 안 지워지는" 식의 차이가 또 생긴다.
 *
 * 평문(`secret-large-plain-*` 등)과 일반방 캐시는 건드리지 않는다. 그쪽 수명 규칙은
 * `isSweptTempName` · `isOrphanedNormalMediaName` 주석에 따로 적혀 있다.
 *
 * @param keepPrefix 지금 쓰려는 blob 과 그 조각들의 파일명 접두어. 절대 지우지 않는다 —
 *   캐시 히트로 방금 고른 파일을 스스로 지워 버리면 그대로 재다운로드다.
 */
/**
 * 이 항목을 blob 캐시 정리 대상으로 볼 것인가 (순수 함수 · 단위 테스트 대상).
 *
 * `isStaleBlobCache` 에 "지금 쓰는 것은 건드리지 않는다" 한 겹만 얹는다. 이걸 분리해 둔
 * 이유는 정리 루프가 `await import('expo-file-system')` 를 쓰는데 jest 에서는 그 동적
 * import 가 그대로 남아 던지기 때문이다(앱에서는 Metro 가 require 로 바꿔 정상 동작).
 * 그래서 판정만 떼어 여기서 못 박고, 루프는 얇게 유지한다.
 */
export function shouldEvictBlobCache(
  name: string,
  modificationTimeMs: number | undefined,
  nowMs: number,
  keepPrefix?: string,
  ttlMs: number = BLOB_CACHE_TTL_MS,
): boolean {
  // 캐시 히트로 방금 고른 파일(과 그 `.partN` 조각)을 스스로 지우면 그대로 재다운로드다.
  if (keepPrefix !== undefined && name.startsWith(keepPrefix)) return false;
  return isStaleBlobCache(name, modificationTimeMs, nowMs, ttlMs);
}

export async function evictStaleBlobCaches(keepPrefix?: string): Promise<void> {
  try {
    const { Directory, Paths } = await import('expo-file-system');
    const now = Date.now();
    for (const entry of new Directory(Paths.cache).list()) {
      const mtime = (entry as { modificationTime?: number }).modificationTime;
      if (!shouldEvictBlobCache(entry.name, mtime, now, keepPrefix)) continue;
      try {
        entry.delete();
      } catch {
        // locked/already gone — best-effort
      }
    }
  } catch {
    // 캐시 디렉터리를 못 읽어도 다운로드 자체를 막지는 않는다.
  }
}

/**
 * 로그아웃 삭제 대상 판정 (순수 함수 · 단위 테스트 대상).
 *
 * 시작 sweep 과 **기준이 다르다.** 시작 sweep 은 "지워도 잃을 것이 없는가" 를 묻고,
 * 그래서 일반방 캐시(`normal-media-<messageId hex>`)를 일부러 남긴다 — 그건 곧
 * 히스토리이고 CDN TTL(30일)이 지나면 되찾을 수 없기 때문이다.
 *
 * 로그아웃은 그 질문 자체가 다르다. **"이 폰에서 이 계정의 흔적을 지우는" 시점**이라
 * 잃을 것이 있어도 지우는 게 맞다. 남겨 봐야 다음에 로그인하는 사람이 이전 사람의
 * 사진을 보게 될 뿐이다 — 이 파일들은 **평문이라 키가 필요 없어서**, 로그아웃 정리가
 * 열쇠를 다 지워도 파일이 남아 있으면 그대로 열린다.
 *
 * ⚠️ **되돌릴 수 없는 삭제다.** 일반방 캐시는 CDN TTL(30일)이 지나면 재다운로드가
 * 안 되므로, 여기서 지우면 그 사진은 영영 사라진다. 그런데 이 경로는 자발적
 * 로그아웃만 타는 게 아니라 **다른 기기에서 로그인해 튕긴 경우**(같은 사용자다)도
 * 탄다. 그 사용자는 자기 폰에서 나가지도 않았는데 오래된 사진을 잃는다.
 *
 * 그럼에도 지우는 쪽을 택한 이유: 남기면 **폰을 잃어버렸을 때** 주운 사람이 이전
 * 계정의 사진을 그대로 본다. 단일 세션 정책 자체가 그 상황을 위한 것이라, 여기서
 * 남기면 정책이 막으려는 바로 그 구멍이 열린다. 히스토리 보존이 더 중요하다고
 * 판단되면 자발적 로그아웃과 강제 로그아웃을 갈라야 한다 — 지금은 구분이 없다.
 */
export function isSignOutPurgedMediaName(name: string): boolean {
  return (
    name.startsWith(LARGE_MEDIA_TMP_PREFIX) ||
    name.startsWith(SECRET_MEDIA_TMP_PREFIX) ||
    name.startsWith(NORMAL_MEDIA_TMP_PREFIX) ||
    name.startsWith(SECRET_PDF_TMP_PREFIX) ||
    name.startsWith(SECRET_VIDEO_TMP_PREFIX)
  );
}

/**
 * 로그아웃 시 캐시 디렉터리의 미디어 잔존물을 전부 지운다.
 *
 * `sweepLargeMediaTempFiles` 로는 부족하다 — 그쪽은 일반방 평문을 남기도록 되어 있고,
 * 그게 로그아웃 후에도 디스크에 그대로 남는 유일한 평문이었다.
 */
export async function purgeMediaCacheForSignOut(): Promise<void> {
  try {
    const { Directory, Paths } = await import('expo-file-system');
    for (const entry of new Directory(Paths.cache).list()) {
      if (!isSignOutPurgedMediaName(entry.name)) continue;
      try {
        entry.delete();
      } catch {
        // locked/already gone — best-effort
      }
    }
  } catch {
    // cache dir unreadable — 로그아웃을 막지 않는다
  }
}

/**
 * Startup hygiene: remove any swept-prefix temp files a previous session left
 * behind (crash mid-transfer, viewer killed before its unmount cleanup).
 * Plaintext must never outlive its viewer.
 */
export async function sweepLargeMediaTempFiles(): Promise<void> {
  try {
    const { Directory, Paths } = await import('expo-file-system');
    const now = Date.now();
    const entries = new Directory(Paths.cache).list();
    for (const entry of entries) {
      // 세 축이 다르다: 비밀/대용량 평문은 **평문이라** 지우고, 일반방 난수 이름은
      // **고아라서** 지우고, 암호문 blob 캐시는 **오래돼서** 지운다. 일반방의 살아
      // 있는 캐시와 아직 신선한 blob 은 여기서 절대 건드리지 않는다.
      const mtime = (entry as { modificationTime?: number }).modificationTime;
      if (
        isSweptTempName(entry.name) ||
        isOrphanedNormalMediaName(entry.name) ||
        isStaleBlobCache(entry.name, mtime, now)
      ) {
        try {
          entry.delete();
        } catch {
          // locked/already gone — best-effort
        }
      }
    }
  } catch {
    // cache dir unreadable — never block app start on hygiene
  }
}
