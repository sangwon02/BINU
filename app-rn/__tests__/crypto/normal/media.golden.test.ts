/**
 * Media · golden test (PROTOCOL_SPEC § 11).
 *
 * 커버리지:
 *   1. mediaSeal/mediaOpen round-trip · 100B 파일
 *   2. Round-trip · 1MB 파일 (larger path)
 *   3. Round-trip with thumbnail + caption · 옵션 필드 보존
 *   4. Digest 검증 · 정상 → 통과
 *   5. Digest tamper · ciphertext bit flip → MediaDigestMismatch
 *   6. AD tamper · body.contentType 변경 → MediaDecryptFail
 *   7. Wrong media_key → MediaDecryptFail
 *   8. Bucket padding 경계 · 249/250/499/500 B
 *   9. Padding fail-closed · malformed padded blob → MediaInvalidPadding
 *  10. encodeMediaBody / decodeMediaBody round-trip · base64 경계
 *  11. Malformed JSON body → MediaInvalidBody
 *  12. Missing digest / mediaKey 필드 → MediaInvalidBody
 *  13. Thumbnail 크기 · 10KB 통과 · 10KB+1 거부
 *  14. zeroizeMediaBody · mediaKey/mediaNonce/digest .fill(0)
 */

import { randomBytes } from '@/crypto/normal/primitives';
import {
  MEDIA_BUCKET,
  MediaDecryptFail,
  MediaDigestMismatch,
  MediaInvalidBody,
  MediaInvalidPadding,
  THUMBNAIL_MAX_INLINE_BYTES,
  decodeMediaBody,
  encodeMediaBody,
  mediaOpen,
  mediaSeal,
  padMedia,
  unpadMedia,
  zeroizeMediaBody,
  type MediaBody,
  type MediaSealInput,
} from '@/crypto/normal/media';

// ─── helpers ────────────────────────────────────────────────────────

function bytesOf(len: number, seed = 0): Uint8Array {
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    b[i] = (seed + i * 7 + 3) & 0xff;
  }
  return b;
}

function newMessageId(): Uint8Array {
  return randomBytes(16);
}

function baseInput(fileBytes: Uint8Array, contentType = 'image/jpeg'): MediaSealInput {
  return {
    fileBytes,
    contentType,
    messageId: newMessageId(),
  };
}

// ─────────────────────────────────────────────────────────────────────

describe('media · seal/open round-trip', () => {
  it('100B 파일 · round-trip 성공', () => {
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'attach-1');

    expect(body.contentType).toBe('image/jpeg');
    expect(body.originalSize).toBe(100);
    expect(body.attachmentId).toBe('attach-1');
    expect(body.digest.length).toBe(32);
    expect(body.mediaKey.length).toBe(32);
    expect(body.mediaNonce.length).toBe(12);

    const recovered = mediaOpen(body, ciphertext, input.messageId);
    expect(Array.from(recovered)).toEqual(Array.from(file));
  });

  it('1MB 파일 · round-trip 성공', () => {
    const file = bytesOf(1024 * 1024, 42);
    const input = baseInput(file, 'video/mp4');
    const { body, ciphertext } = mediaSeal(input, 'attach-big');

    expect(body.originalSize).toBe(1024 * 1024);
    // ciphertext = padded (250 배수) + AES-GCM tag 16B.
    expect((ciphertext.length - 16) % MEDIA_BUCKET).toBe(0);

    const recovered = mediaOpen(body, ciphertext, input.messageId);
    expect(recovered.length).toBe(file.length);
    expect(Array.from(recovered.slice(0, 32))).toEqual(Array.from(file.slice(0, 32)));
    expect(Array.from(recovered.slice(-32))).toEqual(Array.from(file.slice(-32)));
  });

  it('thumbnail + caption 옵션 · round-trip 보존', () => {
    const file = bytesOf(500, 7);
    const thumb = new Uint8Array(4096).fill(0xab);
    const input: MediaSealInput = {
      fileBytes: file,
      contentType: 'image/png',
      messageId: newMessageId(),
      thumbnail: {
        inlineBlob: thumb,
        width: 96,
        height: 128,
      },
      caption: '안녕하세요 · caption test',
    };
    const { body, ciphertext } = mediaSeal(input, 'attach-2');

    expect(body.thumbnail).toBeDefined();
    expect(body.thumbnail?.width).toBe(96);
    expect(body.thumbnail?.height).toBe(128);
    expect(Array.from(body.thumbnail!.inlineBlob)).toEqual(Array.from(thumb));
    expect(body.caption).toBe('안녕하세요 · caption test');

    const recovered = mediaOpen(body, ciphertext, input.messageId);
    expect(Array.from(recovered)).toEqual(Array.from(file));
  });

  it('빈 파일 · 0B → 250B bucket · round-trip', () => {
    const file = new Uint8Array(0);
    const input = baseInput(file, 'application/octet-stream');
    const { body, ciphertext } = mediaSeal(input, 'attach-empty');

    expect(body.originalSize).toBe(0);
    expect(ciphertext.length).toBe(MEDIA_BUCKET + 16); // 250B + GCM tag

    const recovered = mediaOpen(body, ciphertext, input.messageId);
    expect(recovered.length).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · digest 검증 (§ 11.3 STEP 3)', () => {
  it('정상 ciphertext → digest 일치 · 통과', () => {
    const file = bytesOf(200, 5);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    expect(() => mediaOpen(body, ciphertext, input.messageId)).not.toThrow();
  });

  it('ciphertext 1 바이트 flip → MediaDigestMismatch', () => {
    const file = bytesOf(200, 5);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    const tampered = new Uint8Array(ciphertext);
    tampered[10] ^= 0x01;

    expect(() => mediaOpen(body, tampered, input.messageId)).toThrow(MediaDigestMismatch);
  });

  it('ciphertext truncation → MediaDigestMismatch', () => {
    const file = bytesOf(200, 5);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    const truncated = ciphertext.slice(0, ciphertext.length - 1);
    expect(() => mediaOpen(body, truncated, input.messageId)).toThrow(MediaDigestMismatch);
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · AEAD 실패 경로 (§ 11.3 STEP 4)', () => {
  it('AD tamper · body.contentType 변경 → MediaDecryptFail', () => {
    const file = bytesOf(300, 9);
    const input = baseInput(file, 'image/jpeg');
    const { body, ciphertext } = mediaSeal(input, 'a');

    // digest 는 통과되도록 · body 만 조작.
    const tampered: MediaBody = { ...body, contentType: 'image/png' };
    expect(() => mediaOpen(tampered, ciphertext, input.messageId)).toThrow(MediaDecryptFail);
  });

  it('AD tamper · originalSize 변경 → MediaDecryptFail', () => {
    const file = bytesOf(300, 9);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    const tampered: MediaBody = { ...body, originalSize: body.originalSize + 1 };
    expect(() => mediaOpen(tampered, ciphertext, input.messageId)).toThrow(MediaDecryptFail);
  });

  it('AD tamper · messageId 변경 → MediaDecryptFail', () => {
    const file = bytesOf(300, 9);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    const wrongMsgId = newMessageId();
    expect(() => mediaOpen(body, ciphertext, wrongMsgId)).toThrow(MediaDecryptFail);
  });

  it('Wrong media_key → MediaDecryptFail', () => {
    const file = bytesOf(300, 9);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    const wrongKey = randomBytes(32);
    // digest 검증 통과를 위해 digest 는 그대로.
    const tampered: MediaBody = { ...body, mediaKey: wrongKey };
    expect(() => mediaOpen(tampered, ciphertext, input.messageId)).toThrow(MediaDecryptFail);
  });

  it('Wrong media_nonce → MediaDecryptFail', () => {
    const file = bytesOf(300, 9);
    const input = baseInput(file);
    const { body, ciphertext } = mediaSeal(input, 'a');

    const wrongNonce = randomBytes(12);
    const tampered: MediaBody = { ...body, mediaNonce: wrongNonce };
    expect(() => mediaOpen(tampered, ciphertext, input.messageId)).toThrow(MediaDecryptFail);
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · 250B bucket padding 경계 (§ 11.2)', () => {
  it('249B → padded 250B (bucket 1개)', () => {
    const file = bytesOf(249, 1);
    const padded = padMedia(file);
    expect(padded.length).toBe(250);
    expect(padded[249]).toBe(0x80);
  });

  it('250B → padded 500B (bucket 2개 · terminator 를 위해 넘김)', () => {
    const file = bytesOf(250, 1);
    const padded = padMedia(file);
    expect(padded.length).toBe(500);
    expect(padded[250]).toBe(0x80);
    for (let i = 251; i < 500; i += 1) {
      expect(padded[i]).toBe(0x00);
    }
  });

  it('499B → padded 500B (bucket 2개)', () => {
    const file = bytesOf(499, 1);
    const padded = padMedia(file);
    expect(padded.length).toBe(500);
    expect(padded[499]).toBe(0x80);
  });

  it('500B → padded 750B (bucket 3개)', () => {
    const file = bytesOf(500, 1);
    const padded = padMedia(file);
    expect(padded.length).toBe(750);
    expect(padded[500]).toBe(0x80);
  });

  it('0B → padded 250B (bucket 1개 · terminator + 249 zero)', () => {
    const padded = padMedia(new Uint8Array(0));
    expect(padded.length).toBe(250);
    expect(padded[0]).toBe(0x80);
  });

  it('round-trip · pad → unpad · 다양한 경계 크기', () => {
    for (const len of [0, 1, 7, 249, 250, 251, 499, 500, 501, 1249, 1250]) {
      const file = bytesOf(len, len);
      const padded = padMedia(file);
      expect(padded.length % MEDIA_BUCKET).toBe(0);
      const recovered = unpadMedia(padded);
      expect(Array.from(recovered)).toEqual(Array.from(file));
    }
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · padding fail-closed', () => {
  it('빈 입력 → MediaInvalidPadding', () => {
    expect(() => unpadMedia(new Uint8Array(0))).toThrow(/MediaInvalidPadding/);
  });

  it('길이 · 250 배수 아님 → MediaInvalidPadding', () => {
    const bad = new Uint8Array(100);
    bad[99] = 0x80;
    expect(() => unpadMedia(bad)).toThrow(/MediaInvalidPadding/);
  });

  it('terminator (0x80) 없음 → MediaInvalidPadding', () => {
    const bad = new Uint8Array(250); // 전부 0x00
    expect(() => unpadMedia(bad)).toThrow(/MediaInvalidPadding/);
  });

  it('terminator 뒤 non-zero 있음 → MediaInvalidPadding (역스캔)', () => {
    const bad = new Uint8Array(250);
    bad[10] = 0x80;
    bad[249] = 0xff;
    expect(() => unpadMedia(bad)).toThrow(/MediaInvalidPadding/);
  });

  it('mediaOpen · padded blob 이 250 배수 아니면 · AEAD 통과 후 MediaInvalidPadding', () => {
    // 봉인 후 AEAD 는 통과하지만 · plaintext 가 250 배수 아닌 케이스는 · 정상 경로에서
    // 발생 불가 · 직접 padMedia 인터페이스로 unpad 만 fail-closed 를 확인.
    const bad = new Uint8Array(249); // 250 배수 아님
    bad[248] = 0x80;
    expect(() => unpadMedia(bad)).toThrow(/MediaInvalidPadding/);
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · encodeMediaBody / decodeMediaBody', () => {
  it('round-trip · thumbnail + caption 없이', () => {
    const file = bytesOf(500, 3);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'attach-x');

    const encoded = encodeMediaBody(body);
    expect(encoded).toBeInstanceOf(Uint8Array);
    const decoded = decodeMediaBody(encoded);

    expect(decoded.contentType).toBe(body.contentType);
    expect(decoded.originalSize).toBe(body.originalSize);
    expect(decoded.attachmentId).toBe(body.attachmentId);
    expect(Array.from(decoded.digest)).toEqual(Array.from(body.digest));
    expect(Array.from(decoded.mediaKey)).toEqual(Array.from(body.mediaKey));
    expect(Array.from(decoded.mediaNonce)).toEqual(Array.from(body.mediaNonce));
    expect(decoded.thumbnail).toBeUndefined();
    expect(decoded.caption).toBeUndefined();
  });

  it('round-trip · thumbnail + caption 있는 경우', () => {
    const file = bytesOf(500, 3);
    const thumb = bytesOf(5000, 8);
    const input: MediaSealInput = {
      fileBytes: file,
      contentType: 'image/webp',
      messageId: newMessageId(),
      thumbnail: { inlineBlob: thumb, width: 120, height: 80 },
      caption: 'hello · 세계',
    };
    const { body } = mediaSeal(input, 'attach-y');

    const encoded = encodeMediaBody(body);
    const decoded = decodeMediaBody(encoded);

    expect(decoded.thumbnail).toBeDefined();
    expect(decoded.thumbnail?.width).toBe(120);
    expect(decoded.thumbnail?.height).toBe(80);
    expect(Array.from(decoded.thumbnail!.inlineBlob)).toEqual(Array.from(thumb));
    expect(decoded.caption).toBe('hello · 세계');
  });

  it('round-trip → mediaOpen 을 decoded body 로 · 정상 복호', () => {
    const file = bytesOf(1000, 21);
    const input = baseInput(file, 'audio/opus');
    const { body, ciphertext } = mediaSeal(input, 'attach-vm');

    const encoded = encodeMediaBody(body);
    const decoded = decodeMediaBody(encoded);
    const recovered = mediaOpen(decoded, ciphertext, input.messageId);

    expect(Array.from(recovered)).toEqual(Array.from(file));
  });

  it('malformed JSON → MediaInvalidBody', () => {
    const garbage = new TextEncoder().encode('{not valid json');
    expect(() => decodeMediaBody(garbage)).toThrow(MediaInvalidBody);
  });

  it('빈 바이트 → MediaInvalidBody', () => {
    expect(() => decodeMediaBody(new Uint8Array(0))).toThrow(MediaInvalidBody);
  });

  it('JSON 이 배열 · null · number → MediaInvalidBody', () => {
    for (const s of ['[]', 'null', '42', '"str"']) {
      const bytes = new TextEncoder().encode(s);
      expect(() => decodeMediaBody(bytes)).toThrow(MediaInvalidBody);
    }
  });

  it('digest 필드 누락 → MediaInvalidBody', () => {
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'a');
    const encoded = encodeMediaBody(body);
    const j = JSON.parse(new TextDecoder().decode(encoded));
    delete j.digest;
    const bad = new TextEncoder().encode(JSON.stringify(j));
    expect(() => decodeMediaBody(bad)).toThrow(MediaInvalidBody);
  });

  it('mediaKey 필드 누락 → MediaInvalidBody', () => {
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'a');
    const encoded = encodeMediaBody(body);
    const j = JSON.parse(new TextDecoder().decode(encoded));
    delete j.mediaKey;
    const bad = new TextEncoder().encode(JSON.stringify(j));
    expect(() => decodeMediaBody(bad)).toThrow(MediaInvalidBody);
  });

  it('mediaNonce 필드 누락 → MediaInvalidBody', () => {
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'a');
    const encoded = encodeMediaBody(body);
    const j = JSON.parse(new TextDecoder().decode(encoded));
    delete j.mediaNonce;
    const bad = new TextEncoder().encode(JSON.stringify(j));
    expect(() => decodeMediaBody(bad)).toThrow(MediaInvalidBody);
  });

  it('digest 길이 오류 (예: 16B) → MediaInvalidBody', () => {
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'a');
    const encoded = encodeMediaBody(body);
    const j = JSON.parse(new TextDecoder().decode(encoded));
    // 32B → 16B 로 자름 · base64 로 다시 넣기.
    const shortDigest = new Uint8Array(16);
    // 간단히 base64: 16 zero bytes = 'AAAAAAAAAAAAAAAAAAAAAA==' (16B → 22자)
    // 코딩 안 하고 · toBase64 없이 간단히: 편의상 잘못된 base64 넣어도 length 검증 실패.
    // shortDigest 를 utf8 로 넣으면 오히려 base64 파싱 실패 → 여전히 MediaInvalidBody
    void shortDigest;
    j.digest = 'AAAAAAAAAAAAAAAAAAAAAA==';
    const bad = new TextEncoder().encode(JSON.stringify(j));
    expect(() => decodeMediaBody(bad)).toThrow(MediaInvalidBody);
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · thumbnail 크기 제한 (§ 11.5)', () => {
  it(`10KB thumbnail · encode/decode 통과`, () => {
    const file = bytesOf(100, 1);
    const thumb = new Uint8Array(THUMBNAIL_MAX_INLINE_BYTES).fill(0x55);
    const input: MediaSealInput = {
      fileBytes: file,
      contentType: 'image/jpeg',
      messageId: newMessageId(),
      thumbnail: { inlineBlob: thumb, width: 1, height: 1 },
    };
    const { body } = mediaSeal(input, 'a');
    const encoded = encodeMediaBody(body);
    const decoded = decodeMediaBody(encoded);
    expect(decoded.thumbnail?.inlineBlob.length).toBe(THUMBNAIL_MAX_INLINE_BYTES);
  });

  it(`10KB + 1B thumbnail · mediaSeal 거부 (MediaInvalidBody)`, () => {
    const file = bytesOf(100, 1);
    const thumb = new Uint8Array(THUMBNAIL_MAX_INLINE_BYTES + 1).fill(0x55);
    const input: MediaSealInput = {
      fileBytes: file,
      contentType: 'image/jpeg',
      messageId: newMessageId(),
      thumbnail: { inlineBlob: thumb, width: 1, height: 1 },
    };
    expect(() => mediaSeal(input, 'a')).toThrow(MediaInvalidBody);
  });

  it(`10KB + 1B thumbnail · decodeMediaBody 도 거부`, () => {
    // encode 로 만든 정상 body 에서 · JSON 직접 조작해 큰 thumbnail 삽입.
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'a');
    const encoded = encodeMediaBody(body);
    const j = JSON.parse(new TextDecoder().decode(encoded));
    // 10KB+1 바이트 · base64 삽입.
    const big = new Uint8Array(THUMBNAIL_MAX_INLINE_BYTES + 1).fill(0x77);
    // 간단 base64 (Node Buffer 없이 · 유효 인코딩 확보 위해 encoding helper 사용):
    // 여기서는 프로덕션 base64 를 재사용.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { toBase64 } = require('@/crypto/encoding');
    j.thumbnail = { inlineBlob: toBase64(big), width: 1, height: 1 };
    const bad = new TextEncoder().encode(JSON.stringify(j));
    expect(() => decodeMediaBody(bad)).toThrow(MediaInvalidBody);
  });
});

// ─────────────────────────────────────────────────────────────────────

describe('media · zeroizeMediaBody', () => {
  it('mediaKey / mediaNonce / digest / thumbnail.inlineBlob 를 .fill(0)', () => {
    const file = bytesOf(200, 1);
    const thumb = bytesOf(1024, 5);
    const input: MediaSealInput = {
      fileBytes: file,
      contentType: 'image/jpeg',
      messageId: newMessageId(),
      thumbnail: { inlineBlob: thumb, width: 10, height: 10 },
    };
    const { body } = mediaSeal(input, 'a');

    // 사전조건 · 랜덤이므로 · 전부 0 일 확률 사실상 0.
    expect(body.mediaKey.some((b) => b !== 0)).toBe(true);
    expect(body.mediaNonce.some((b) => b !== 0)).toBe(true);
    expect(body.digest.some((b) => b !== 0)).toBe(true);
    expect(body.thumbnail!.inlineBlob.some((b) => b !== 0)).toBe(true);

    zeroizeMediaBody(body);

    expect(body.mediaKey.every((b) => b === 0)).toBe(true);
    expect(body.mediaNonce.every((b) => b === 0)).toBe(true);
    expect(body.digest.every((b) => b === 0)).toBe(true);
    expect(body.thumbnail!.inlineBlob.every((b) => b === 0)).toBe(true);
  });

  it('thumbnail 없어도 안전하게 실행', () => {
    const file = bytesOf(100, 1);
    const input = baseInput(file);
    const { body } = mediaSeal(input, 'a');
    expect(() => zeroizeMediaBody(body)).not.toThrow();
    expect(body.mediaKey.every((b) => b === 0)).toBe(true);
  });
});
