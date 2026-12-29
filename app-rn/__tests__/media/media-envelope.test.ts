import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

import {
  MEDIA_KIND,
  classifyMediaMarker,
  classifyMediaMarkerBytes,
  decodeMediaBundleOrNull,
  decodeMediaPayloadOrNull,
  decodeMediaRefPayloadOrNull,
  decodeSecretMediaSnapshots,
  encodeMediaEnvelopeV1,
  encodeMediaRefPayload,
  mediaRefPreviewOf,
  mediaBundleToSnapshots,
  mediaKindOfType,
  mediaPayloadToSnapshot,
  mediaPreviewLabel,
  mediaRefFileKey,
} from '@/features/media/media-envelope';

/**
 * Golden vectors for the legacy media wire (MediaPayload.kt + MediaEnvelopeCodec).
 * Bytes generated to match the Kotlin framing exactly: magic ‖ 4B big-endian
 * length ‖ header/manifest JSON ‖ raw body. FROZEN — the app only decodes.
 */
// KLMD v1 single: image "a.png", body [01 02 03].
const KLMD_HEX =
  '4b4c4d44000000417b2276223a312c2274797065223a22696d616765222c226d696d65223a22696d6167652f706e67222c226e616d65223a22612e706e67222c2273697a65223a337d010203';
// KLM2 v2 multipart: image [01 02 03] + pdf [09 08].
const KLM2_HEX =
  '4b4c4d320000008d7b2276223a322c227061727473223a5b7b2274797065223a22696d616765222c226d696d65223a22696d6167652f706e67222c226e616d65223a22612e706e67222c2273697a65223a337d2c7b2274797065223a22706466222c226d696d65223a226170706c69636174696f6e2f706466222c226e616d65223a22622e706466222c2273697a65223a327d5d7d0102030908';
const PAYLOAD_JSON =
  '{"v":1,"kind":"media","type":"image","mime":"image/png","name":"a.png","size":3,"data":"AQID"}';

describe('decodeMediaPayloadOrNull (JSON envelope, base64 data)', () => {
  it('parses a valid media envelope', () => {
    const p = decodeMediaPayloadOrNull(PAYLOAD_JSON);
    expect(p).not.toBeNull();
    expect(p?.kind).toBe('media');
    expect(p?.type).toBe('image');
    expect(p?.mime).toBe('image/png');
    expect(p?.name).toBe('a.png');
    expect(p?.size).toBe(3);
    expect(p?.data).toBe('AQID');
  });

  it('returns null for plain text (not an envelope)', () => {
    expect(decodeMediaPayloadOrNull('hello world')).toBeNull();
    expect(decodeMediaPayloadOrNull('  not json ')).toBeNull();
  });

  it('returns null when JSON lacks a "kind" field', () => {
    expect(decodeMediaPayloadOrNull('{"type":"image","data":"AQID"}')).toBeNull();
  });

  it('returns null when kind is not "media"', () => {
    expect(decodeMediaPayloadOrNull('{"kind":"text","type":"image"}')).toBeNull();
  });

  it('returns null for malformed JSON', () => {
    expect(decodeMediaPayloadOrNull('{"kind":"media", broken')).toBeNull();
  });
});

describe('mediaPayloadToSnapshot', () => {
  it('decodes the base64 data into raw bytes with the right kind', () => {
    const p = decodeMediaPayloadOrNull(PAYLOAD_JSON);
    const snap = mediaPayloadToSnapshot(p!);
    expect(snap).not.toBeNull();
    expect(snap?.kind).toBe(MEDIA_KIND.image);
    expect(snap?.mime).toBe('image/png');
    expect(Array.from(snap!.bytes)).toEqual([1, 2, 3]);
  });

  it('returns null for an unrenderable/unknown type', () => {
    const snap = mediaPayloadToSnapshot({
      v: 1,
      kind: 'media',
      type: 'audio',
      mime: 'audio/mp3',
      name: 'x',
      size: 1,
      data: 'AQID',
    });
    expect(snap).toBeNull();
  });
});

describe('mediaKindOfType', () => {
  it('maps the four legacy kinds (image/video/pdf/document)', () => {
    expect(mediaKindOfType('image')).toBe(MEDIA_KIND.image);
    expect(mediaKindOfType('video')).toBe(MEDIA_KIND.video);
    expect(mediaKindOfType('pdf')).toBe(MEDIA_KIND.pdf);
    expect(mediaKindOfType('document')).toBe(MEDIA_KIND.document);
  });
  it('returns null for anything else', () => {
    expect(mediaKindOfType('audio')).toBeNull();
    expect(mediaKindOfType('')).toBeNull();
  });
});

describe('decodeMediaBundleOrNull (KLMD/KLM2 binary)', () => {
  it('decodes a KLMD single envelope', () => {
    const bundle = decodeMediaBundleOrNull(hexToBytes(KLMD_HEX));
    expect(bundle).not.toBeNull();
    expect(bundle?.parts).toHaveLength(1);
    expect(bundle?.parts[0].header.type).toBe('image');
    expect(bundle?.parts[0].header.size).toBe(3);
    expect(Array.from(bundle!.parts[0].bytes)).toEqual([1, 2, 3]);
  });

  it('decodes a KLM2 multipart bundle in order', () => {
    const bundle = decodeMediaBundleOrNull(hexToBytes(KLM2_HEX));
    expect(bundle?.parts).toHaveLength(2);
    expect(bundle?.parts[0].header.type).toBe('image');
    expect(Array.from(bundle!.parts[0].bytes)).toEqual([1, 2, 3]);
    expect(bundle?.parts[1].header.type).toBe('pdf');
    expect(bundle?.parts[1].header.mime).toBe('application/pdf');
    expect(Array.from(bundle!.parts[1].bytes)).toEqual([9, 8]);
  });

  it('returns null for non-magic / too-short bytes', () => {
    expect(decodeMediaBundleOrNull(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(decodeMediaBundleOrNull(new Uint8Array(0))).toBeNull();
    expect(decodeMediaBundleOrNull(hexToBytes('deadbeef00000001ff'))).toBeNull();
  });

  it('returns null when the manifest size-sum exceeds the body (truncation/tamper)', () => {
    const full = hexToBytes(KLM2_HEX);
    // Drop the final body byte → declared sizes (3+2) no longer fit.
    expect(decodeMediaBundleOrNull(full.slice(0, full.length - 1))).toBeNull();
  });
});

describe('mediaBundleToSnapshots', () => {
  it('maps each part to a renderable snapshot', () => {
    const bundle = decodeMediaBundleOrNull(hexToBytes(KLM2_HEX))!;
    const snaps = mediaBundleToSnapshots(bundle);
    expect(snaps).toHaveLength(2);
    expect(snaps[0].kind).toBe(MEDIA_KIND.image);
    expect(snaps[1].kind).toBe(MEDIA_KIND.pdf);
    expect(Array.from(snaps[1].bytes)).toEqual([9, 8]);
  });
});

describe('decodeSecretMediaSnapshots (unified bytes → snapshots)', () => {
  it('decodes binary KLM2 bytes', () => {
    const snaps = decodeSecretMediaSnapshots(hexToBytes(KLM2_HEX));
    expect(snaps).toHaveLength(2);
    expect(snaps[0].kind).toBe(MEDIA_KIND.image);
  });

  it('falls back to JSON MediaPayload bytes', () => {
    const snaps = decodeSecretMediaSnapshots(utf8ToBytes(PAYLOAD_JSON));
    expect(snaps).toHaveLength(1);
    expect(snaps[0].kind).toBe(MEDIA_KIND.image);
    expect(Array.from(snaps[0].bytes)).toEqual([1, 2, 3]);
  });

  it('returns [] for a plain-text (non-media) body', () => {
    expect(decodeSecretMediaSnapshots(utf8ToBytes('hello there'))).toEqual([]);
  });
});

describe('encodeMediaEnvelopeV1 (KLMD binary encode — Kotlin parity)', () => {
  it('encodes byte-for-byte to the frozen KLMD golden vector', () => {
    const out = encodeMediaEnvelopeV1(
      { type: 'image', mime: 'image/png', name: 'a.png', size: 3 },
      new Uint8Array([1, 2, 3]),
    );
    expect(bytesToHex(out)).toBe(KLMD_HEX);
  });

  it('round-trips through the decoder (video, raw bytes preserved)', () => {
    const body = new Uint8Array([9, 8, 7, 6, 5]);
    const out = encodeMediaEnvelopeV1(
      { type: 'video', mime: 'video/mp4', name: 'clip.mp4', size: body.length },
      body,
    );
    const bundle = decodeMediaBundleOrNull(out);
    expect(bundle?.parts).toHaveLength(1);
    expect(bundle?.parts[0].header.type).toBe('video');
    expect(bundle?.parts[0].header.mime).toBe('video/mp4');
    expect(bundle?.parts[0].header.name).toBe('clip.mp4');
    expect(Array.from(bundle!.parts[0].bytes)).toEqual([9, 8, 7, 6, 5]);
  });

  it('produces an empty body envelope decodable to zero bytes', () => {
    const out = encodeMediaEnvelopeV1(
      { type: 'image', mime: 'image/png', name: 'x.png', size: 0 },
      new Uint8Array(0),
    );
    const bundle = decodeMediaBundleOrNull(out);
    expect(bundle?.parts[0].bytes).toHaveLength(0);
  });
});

describe('classifyMediaMarkerBytes (bytes → thread marker, binary + JSON)', () => {
  it('classifies a binary KLMD video envelope by kind + name', () => {
    const body = new Uint8Array([1, 2, 3, 4]);
    const out = encodeMediaEnvelopeV1(
      { type: 'video', mime: 'video/mp4', name: 'v.mp4', size: body.length },
      body,
    );
    expect(classifyMediaMarkerBytes(out)).toEqual({ kind: MEDIA_KIND.video, name: 'v.mp4' });
  });

  it('classifies the first part of a KLM2 multipart bundle', () => {
    expect(classifyMediaMarkerBytes(hexToBytes(KLM2_HEX))).toEqual({
      kind: MEDIA_KIND.image,
      name: 'a.png',
    });
  });

  it('falls back to the JSON MediaPayload form (photo)', () => {
    expect(classifyMediaMarkerBytes(utf8ToBytes(PAYLOAD_JSON))).toEqual({
      kind: MEDIA_KIND.image,
      name: 'a.png',
    });
  });

  it('returns null for a plain-text body', () => {
    expect(classifyMediaMarkerBytes(utf8ToBytes('just a message'))).toBeNull();
  });
});

describe('classifyMediaMarker / mediaPreviewLabel (thread label)', () => {
  it('classifies a JSON media envelope by kind + name', () => {
    const marker = classifyMediaMarker(PAYLOAD_JSON);
    expect(marker).toEqual({ kind: MEDIA_KIND.image, name: 'a.png' });
  });

  it('returns null for plain text', () => {
    expect(classifyMediaMarker('just a message')).toBeNull();
  });

  it('renders preview labels with kind-specific emoji + filename for docs', () => {
    expect(mediaPreviewLabel({ kind: MEDIA_KIND.image, name: 'a.png' })).toBe('🖼️ 사진');
    expect(mediaPreviewLabel({ kind: MEDIA_KIND.video, name: 'v.mp4' })).toBe('🎬 동영상');
    expect(mediaPreviewLabel({ kind: MEDIA_KIND.pdf, name: 'b.pdf' })).toBe('📕 b.pdf');
    expect(mediaPreviewLabel({ kind: MEDIA_KIND.document, name: 'r.hwp' })).toBe('📄 r.hwp');
  });
});

// --- MediaRefPayload (v2, large-video blob reference) ---------------------------

describe('MediaRefPayload v2 (media_ref envelope)', () => {
  const fileKey = new Uint8Array(32).map((_, i) => i);
  const encoded = encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name: 'trip.mp4',
    size: 1_987_654_321,
    mediaId: 'a'.repeat(32),
    fileKey,
    chunkSize: 8 * 1024 * 1024,
    chunkCount: 237,
  });

  it('encode → decode round-trips every field', () => {
    const ref = decodeMediaRefPayloadOrNull(encoded);
    expect(ref).not.toBeNull();
    expect(ref).toMatchObject({
      v: 2,
      kind: 'media_ref',
      type: 'video',
      mime: 'video/mp4',
      name: 'trip.mp4',
      size: 1_987_654_321,
      media_id: 'a'.repeat(32),
      chunk_size: 8 * 1024 * 1024,
      chunk_count: 237,
    });
  });

  it('mediaRefFileKey recovers the exact 32-byte key', () => {
    const ref = decodeMediaRefPayloadOrNull(encoded);
    expect(mediaRefFileKey(ref!)).toEqual(fileKey);
  });

  it('mediaRefFileKey rejects a wrong-length or malformed key', () => {
    const ref = decodeMediaRefPayloadOrNull(encoded)!;
    expect(mediaRefFileKey({ ...ref, file_key: 'AAAA' })).toBeNull(); // 3 bytes
    expect(mediaRefFileKey({ ...ref, file_key: '!!!not-base64!!!' })).toBeNull();
  });

  it('returns null for plain text, v1 MediaPayload, and missing fields', () => {
    expect(decodeMediaRefPayloadOrNull('hello')).toBeNull();
    expect(
      decodeMediaRefPayloadOrNull(
        JSON.stringify({
          v: 1,
          kind: 'media',
          type: 'image',
          mime: 'image/png',
          name: 'a',
          size: 1,
          data: '',
        }),
      ),
    ).toBeNull();
    const missing = JSON.parse(encoded);
    delete missing.file_key;
    expect(decodeMediaRefPayloadOrNull(JSON.stringify(missing))).toBeNull();
  });

  it('classifyMediaMarker labels a media_ref as its kind (thread bubble)', () => {
    expect(classifyMediaMarker(encoded)).toEqual({ kind: MEDIA_KIND.video, name: 'trip.mp4' });
  });

  it('classifyMediaMarkerBytes reaches media_ref through the UTF-8 fallback', () => {
    expect(classifyMediaMarkerBytes(utf8ToBytes(encoded))).toEqual({
      kind: MEDIA_KIND.video,
      name: 'trip.mp4',
    });
  });

  it('decodeSecretMediaSnapshots ignores media_ref (no inline bytes to render)', () => {
    expect(decodeSecretMediaSnapshots(utf8ToBytes(encoded))).toEqual([]);
  });
});

describe('media_ref 미리보기 칸 (2026-10-21 · 일반채팅 동영상)', () => {
  const base = {
    type: 'video',
    mime: 'video/mp4',
    name: 'clip.mp4',
    size: 70_000_000,
    mediaId: 'm-1',
    fileKey: new Uint8Array(32).fill(7),
    chunkSize: 1024,
    chunkCount: 3,
  };

  it('길이 · 포스터를 실어도 옛 디코더가 그대로 읽는다(필수 칸만 본다)', () => {
    const json = encodeMediaRefPayload({
      ...base,
      durationMs: 14_000,
      preview: { bytes: new Uint8Array([9, 8, 7]), width: 720, height: 1280 },
    });
    const payload = decodeMediaRefPayloadOrNull(json);
    expect(payload?.media_id).toBe('m-1');
    const preview = mediaRefPreviewOf(payload!);
    expect(preview.durationMs).toBe(14_000);
    expect(preview.thumbnail).toEqual({
      inlineBlob: new Uint8Array([9, 8, 7]),
      width: 720,
      height: 1280,
      format: 'image',
    });
  });

  it('칸을 안 주면 봉투는 예전과 똑같다', () => {
    const parsed = JSON.parse(encodeMediaRefPayload(base)) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(
      [
        'chunk_count',
        'chunk_size',
        'file_key',
        'kind',
        'media_id',
        'mime',
        'name',
        'size',
        'type',
        'v',
      ].sort(),
    );
  });

  it('10KB 를 넘는 포스터는 싣지 않는다 (봉투가 커지지 않게)', () => {
    const json = encodeMediaRefPayload({
      ...base,
      preview: { bytes: new Uint8Array(10 * 1024 + 1), width: 10, height: 10 },
    });
    expect(decodeMediaRefPayloadOrNull(json)?.preview).toBeUndefined();
  });

  it('형식이 틀린 미리보기 칸은 버리고 동영상은 그대로 쓴다', () => {
    const json = JSON.stringify({
      ...JSON.parse(encodeMediaRefPayload(base)),
      duration_ms: 'x',
      preview: { thumb: '@@@', width: -1, height: 5 },
    });
    const payload = decodeMediaRefPayloadOrNull(json);
    expect(payload).not.toBeNull();
    expect(mediaRefPreviewOf(payload!)).toEqual({});
  });
});
