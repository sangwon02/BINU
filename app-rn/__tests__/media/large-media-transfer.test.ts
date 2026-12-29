import { encryptedSize, generateFileKey, GCM_TAG_BYTES } from '@/crypto/chunked-file-crypto';
import {
  decryptStream,
  encryptStream,
  LargeMediaCancelled,
  type ByteReader,
  type ByteWriter,
} from '@/features/media/large-media-transfer';

/**
 * Pure stream-core tests: the disk→disk chunk pipeline exercised with
 * in-memory reader/writer callbacks (no expo-file-system). Verifies the
 * framing the media_ref envelope carries and the fail-closed decrypt rules.
 */

/** In-memory sequential reader that returns ragged pieces (stress readFull). */
function readerOf(data: Uint8Array, pieceSize = 1000): ByteReader {
  let cursor = 0;
  return (maxLen) => {
    if (cursor >= data.length) return Promise.resolve(null);
    const len = Math.min(maxLen, pieceSize, data.length - cursor);
    const piece = data.slice(cursor, cursor + len);
    cursor += len;
    return Promise.resolve(piece);
  };
}

function collectorOf(parts: Uint8Array[]): ByteWriter {
  return (bytes) => {
    parts.push(bytes);
    return Promise.resolve();
  };
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.length;
  }
  return out;
}

const CHUNK = 4 * 1024; // test-sized chunks; framing math is size-agnostic

function makePlain(size: number): Uint8Array {
  const plain = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) plain[i] = (i * 131 + 17) & 0xff;
  return plain;
}

async function sealAll(plain: Uint8Array, fileKey: Uint8Array) {
  const parts: Uint8Array[] = [];
  const framing = await encryptStream({
    read: readerOf(plain),
    write: collectorOf(parts),
    fileKey,
    plainSize: plain.length,
    chunkSize: CHUNK,
  });
  return { blob: concat(parts), framing };
}

describe('encryptStream → decryptStream round-trip', () => {
  it.each([1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK + 5])(
    'round-trips a %d-byte file byte-for-byte',
    async (size) => {
      const fileKey = generateFileKey();
      const plain = makePlain(size);
      const { blob, framing } = await sealAll(plain, fileKey);
      expect(blob.length).toBe(encryptedSize(size, CHUNK));
      expect(framing.encryptedSize).toBe(blob.length);

      const out: Uint8Array[] = [];
      await decryptStream({
        read: readerOf(blob),
        write: collectorOf(out),
        fileKey,
        plainSize: size,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
      });
      expect(concat(out)).toEqual(plain);
    },
  );

  it('reports monotonic progress ending at 1', async () => {
    const fileKey = generateFileKey();
    const plain = makePlain(3 * CHUNK);
    const fractions: number[] = [];
    await encryptStream({
      read: readerOf(plain),
      write: collectorOf([]),
      fileKey,
      plainSize: plain.length,
      chunkSize: CHUNK,
      onProgress: (f) => fractions.push(f),
    });
    expect(fractions).toEqual([1 / 3, 2 / 3, 1]);
  });
});

describe('청크 루프의 복사 줄이기 — 최적화가 프레이밍을 바꾸지 않는다', () => {
  /**
   * 파일 핸들은 거의 항상 요청한 만큼을 한 번에 준다. 그 경우 readFull 은 버퍼를
   * 그대로 넘겨(무복사) 청크당 16 MiB 복사를 없앤다. 그 경로로도 결과 바이트열이
   * 조각조각 읽는 경로와 완전히 같아야 한다 — 여기서 그걸 못 박는다.
   */
  it('한 번에 다 주는 리더와 조각내 주는 리더가 같은 블롭을 만든다', async () => {
    const fileKey = generateFileKey();
    const plain = makePlain(3 * CHUNK + 7);

    const wholeParts: Uint8Array[] = [];
    await encryptStream({
      read: readerOf(plain, Number.MAX_SAFE_INTEGER), // 요청한 만큼 한 번에 → 무복사 경로
      write: collectorOf(wholeParts),
      fileKey,
      plainSize: plain.length,
      chunkSize: CHUNK,
    });

    const raggedParts: Uint8Array[] = [];
    await encryptStream({
      read: readerOf(plain, 999), // 짧은 읽기 누적 경로
      write: collectorOf(raggedParts),
      fileKey,
      plainSize: plain.length,
      chunkSize: CHUNK,
    });

    expect(concat(wholeParts)).toEqual(concat(raggedParts));
  });

  it('암호문과 태그를 나눠 쓰지만 붙여 놓으면 청크당 CHUNK+16 이다', async () => {
    const fileKey = generateFileKey();
    const parts: Uint8Array[] = [];
    await encryptStream({
      read: readerOf(makePlain(2 * CHUNK)),
      write: collectorOf(parts),
      fileKey,
      plainSize: 2 * CHUNK,
      chunkSize: CHUNK,
    });
    // 청크당 2번 쓴다(암호문, 태그) — 붙이기용 16 MiB 복사를 없앤 결과.
    expect(parts).toHaveLength(4);
    expect(parts.map((p) => p.length)).toEqual([CHUNK, GCM_TAG_BYTES, CHUNK, GCM_TAG_BYTES]);
  });

  it('요청보다 많이 주는 리더는 조용히 자르지 않고 실패한다', async () => {
    const overrun: ByteReader = (maxLen) => Promise.resolve(new Uint8Array(maxLen + 1));
    await expect(
      encryptStream({
        read: overrun,
        write: collectorOf([]),
        fileKey: generateFileKey(),
        plainSize: CHUNK,
        chunkSize: CHUNK,
      }),
    ).rejects.toThrow(/reader overran/);
  });
});

describe('decryptStream fail-closed rules', () => {
  it('rejects a chunk_count mismatch before reading anything', async () => {
    const fileKey = generateFileKey();
    const { blob, framing } = await sealAll(makePlain(2 * CHUNK), fileKey);
    await expect(
      decryptStream({
        read: readerOf(blob),
        write: collectorOf([]),
        fileKey,
        plainSize: 2 * CHUNK,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount + 1,
      }),
    ).rejects.toThrow(/chunk_count mismatch/);
  });

  it('rejects a tampered blob (single flipped bit)', async () => {
    const fileKey = generateFileKey();
    const plain = makePlain(2 * CHUNK);
    const { blob, framing } = await sealAll(plain, fileKey);
    blob[CHUNK + GCM_TAG_BYTES + 10] ^= 0x01; // inside chunk 1
    await expect(
      decryptStream({
        read: readerOf(blob),
        write: collectorOf([]),
        fileKey,
        plainSize: plain.length,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
      }),
    ).rejects.toThrow(/failed authentication/);
  });

  it('rejects a truncated blob (early EOF)', async () => {
    const fileKey = generateFileKey();
    const plain = makePlain(2 * CHUNK);
    const { blob, framing } = await sealAll(plain, fileKey);
    await expect(
      decryptStream({
        read: readerOf(blob.slice(0, blob.length - 5)),
        write: collectorOf([]),
        fileKey,
        plainSize: plain.length,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
      }),
    ).rejects.toThrow(/unexpected EOF/);
  });

  it('rejects trailing garbage beyond the declared framing', async () => {
    const fileKey = generateFileKey();
    const plain = makePlain(CHUNK);
    const { blob, framing } = await sealAll(plain, fileKey);
    const padded = concat([blob, new Uint8Array([1, 2, 3])]);
    await expect(
      decryptStream({
        read: readerOf(padded),
        write: collectorOf([]),
        fileKey,
        plainSize: plain.length,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
      }),
    ).rejects.toThrow(/trailing bytes/);
  });

  it('rejects the wrong file key', async () => {
    const { blob, framing } = await sealAll(makePlain(CHUNK), generateFileKey());
    await expect(
      decryptStream({
        read: readerOf(blob),
        write: collectorOf([]),
        fileKey: generateFileKey(),
        plainSize: CHUNK,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
      }),
    ).rejects.toThrow(/failed authentication/);
  });
});

/**
 * 뷰어를 닫으면 청크 루프가 **실제로 멈춘다.**
 *
 * 회귀 배경: 대용량 동영상 모달을 닫아도 `cancelled` 플래그는 setState 만 막았고
 * 다운로드/복호는 끝까지 돌았다 — 사용자가 보는 것(링 없음 = 아무 일도 안 함)과
 * 실제(GB 급 전송 진행 중)가 어긋났고, 뒤늦게 만들어진 평문 임시 파일은 뷰어 수명을
 * 넘겨 디스크에 남았다(§S15 위반).
 */
describe('decryptStream · 취소', () => {
  it('abort 하면 다음 청크 경계에서 멈추고 LargeMediaCancelled 로 던진다', async () => {
    const fileKey = generateFileKey();
    const plain = makePlain(4 * CHUNK);
    const { blob, framing } = await sealAll(plain, fileKey);
    const controller = new AbortController();
    const out: Uint8Array[] = [];

    await expect(
      decryptStream({
        read: readerOf(blob),
        write: (bytes) => {
          out.push(bytes);
          // 첫 청크를 쓰자마자 사용자가 닫았다.
          controller.abort();
          return Promise.resolve();
        },
        fileKey,
        plainSize: plain.length,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(LargeMediaCancelled);

    // 4청크짜리인데 1청크만 쓰고 멈춰야 한다 — 끝까지 돌면 취소가 이름뿐이다.
    expect(out.length).toBe(1);
  });

  it('이미 abort 된 signal 이면 첫 청크도 읽지 않는다', async () => {
    const fileKey = generateFileKey();
    const { blob, framing } = await sealAll(makePlain(CHUNK), fileKey);
    const controller = new AbortController();
    controller.abort();
    let reads = 0;
    const counting: ByteReader = (maxLen) => {
      reads += 1;
      return readerOf(blob)(maxLen);
    };

    await expect(
      decryptStream({
        read: counting,
        write: collectorOf([]),
        fileKey,
        plainSize: CHUNK,
        chunkSize: CHUNK,
        declaredChunkCount: framing.chunkCount,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(LargeMediaCancelled);
    expect(reads).toBe(0);
  });
});
