/**
 * P2-E · 비밀 그룹 K_author · 골든 벡터 · (docs/PHASE2_GOLDEN_VECTORS.md · § P2-E).
 *
 * 이 · 파일 · 은 · 세 · 구현 · (서버 · services/groups.py · 앱 · group-kauthor-
 * session-store.ts · 펌웨어 · Step 4 · TBD) · 의 · **CANONICAL · 계약** · 벡터
 * · 를 · 앱 · 사이드 · 에서 · 결정성 · 재현 · 검증.
 *
 * 참조:
 * - `docs/PHASE2E_GROUP_KAUTHOR.md` §5 · BLE opcodes (0x56 SEAL, 0x57 UNWRAP)
 * - `server/binu_server/services/groups.py::build_kauthor_signed_message`
 * - `app-rn/src/features/module/option-b/group-kauthor-session-store.ts`
 *
 * 검증 · 대상:
 *   Vector 1 · SEAL_KAUTHOR_UNDER_GKEK · AES-256-GCM(GKEK, nonce, empty AAD, K_author)
 *   Vector 2 · UNWRAP_KAUTHOR_UNDER_GKEK · 역방향
 *   Vector 3 · signed_msg · "P2E_KAUTHOR|" + gid + "|" + author_id + "|" + wrap
 *   Vector 4 · Ed25519.sign(seed=0x22*32, signed_msg) · 결정성 서명
 */

import { gcm } from '@noble/ciphers/aes.js';
import { ed25519 as nobleEd25519 } from '@noble/curves/ed25519.js';

// ---------------------------------------------------------------------------
// hex · helpers · 다른 · 골든 · 테스트 · 와 · 동일 · 스타일.
// ---------------------------------------------------------------------------

function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
function concat(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 공통 · 결정성 · 입력 · (docs · § P2-E · 공통 · 입력 · 표 · 와 · 바이트 · 동일).
// ---------------------------------------------------------------------------

const K_AUTHOR = new Uint8Array(32).fill(0x11);
const GKEK = new Uint8Array(32).fill(0xaa);
const NONCE = new Uint8Array(12);
for (let i = 0; i < 12; i++) NONCE[i] = i + 1;

const GID = 'sg_00000001';
const AUTHOR_ID = 'alice';

const IDENTITY_SEED = new Uint8Array(32).fill(0x22);

// AAD 는 · 비어있음 · 서버 · 라우터 · 도 · aad=b"".
const AAD_EMPTY = new Uint8Array(0);

// ---------------------------------------------------------------------------
// 기대 · 출력 · docs · § P2-E · Vector 1-4 · hex · 원문 · 그대로.
// ---------------------------------------------------------------------------

const EXPECTED_CIPHERTEXT_HEX =
  'b3296d5a29ac47ac087a49a189f02f97' + '7d10c0a4fb761ac41183f232a474afe0';
const EXPECTED_TAG_HEX = 'ca54a47a311c5b070c99e63c849ad3d7';
const EXPECTED_WRAP_HEX = '0102030405060708090a0b0c' + EXPECTED_CIPHERTEXT_HEX + EXPECTED_TAG_HEX;

const EXPECTED_SIGNED_MSG_HEX =
  // "P2E_KAUTHOR|sg_00000001|alice|"  (30B · ASCII prefix)
  '5032455f4b415554484f527c73675f30303030303030317c616c6963657c' +
  // wrap · 60B (nonce || ct || tag)
  EXPECTED_WRAP_HEX;

const EXPECTED_IDENTITY_PUB_HEX =
  'a09aa5f47a6759802ff955f8dc2d2a14' + 'a5c99d23be97f864127ff9383455a4f0';

const EXPECTED_SIGNATURE_HEX =
  '7a371b8fc8a9a1575506053b8e8a0411' +
  '73cf244f7ff4914c273c89df0de37e85' +
  '04bb6cce9fe49e87daf110fcc6c49dbe' +
  '7ba3c11909a70195ef6824eb81efa309';

// ---------------------------------------------------------------------------
// 로컬 · 재현 · buildSignedMessage · 서버 · services/groups.py · 와 · 동일.
// (앱 · 헬퍼 · buildGroupKAuthorSignatureMsg · 는 · 파일 · private · 이라 · 직접 ·
//  import · 불가 · 아래 · replica · 는 · 원본 · 라인 · 296-300 · 과 · 동일 · 서명
//  형식. Cross-check · 는 · 하단 · test.skip · 참고.)
// ---------------------------------------------------------------------------

function buildSignedMessage(gid: string, authorId: string, wrap: Uint8Array): Uint8Array {
  const prefix = new TextEncoder().encode(`P2E_KAUTHOR|${gid}|${authorId}|`);
  const out = new Uint8Array(prefix.length + wrap.length);
  out.set(prefix, 0);
  out.set(wrap, prefix.length);
  return out;
}

// ---------------------------------------------------------------------------
// Vectors.
// ---------------------------------------------------------------------------

describe('P2-E · 비밀 그룹 K_author · 골든 벡터', () => {
  // -------------------------------------------------------------------------
  // Vector 1 · SEAL_KAUTHOR_UNDER_GKEK · opcode 0x56.
  // 입력: K_author (0x11*32), GKEK (0xAA*32), nonce (0x01..0x0C), AAD (empty).
  // 기대: wrap = nonce (12B) || ciphertext (32B) || tag (16B) = 60B.
  // -------------------------------------------------------------------------
  describe('Vector 1 · SEAL_KAUTHOR_UNDER_GKEK (0x56)', () => {
    it('AES-256-GCM(GKEK, nonce, empty AAD).encrypt(K_author) · 48B ct||tag · 일치', () => {
      const ctAndTag = gcm(GKEK, NONCE, AAD_EMPTY).encrypt(K_AUTHOR);
      expect(ctAndTag.length).toBe(48);
      expect(toHex(ctAndTag)).toBe(EXPECTED_CIPHERTEXT_HEX + EXPECTED_TAG_HEX);
    });

    it('wrap · (nonce || ct || tag) · 60B · byte-for-byte · 일치', () => {
      const ctAndTag = gcm(GKEK, NONCE, AAD_EMPTY).encrypt(K_AUTHOR);
      const wrap = concat(NONCE, ctAndTag);
      expect(wrap.length).toBe(60);
      expect(toHex(wrap)).toBe(EXPECTED_WRAP_HEX);
    });
  });

  // -------------------------------------------------------------------------
  // Vector 2 · UNWRAP_KAUTHOR_UNDER_GKEK · opcode 0x57.
  // 입력: GKEK, wrap (60B · Vector 1 · 출력).
  // 기대: plaintext == K_author (0x11*32).
  // -------------------------------------------------------------------------
  describe('Vector 2 · UNWRAP_KAUTHOR_UNDER_GKEK (0x57)', () => {
    it('AES-256-GCM(GKEK, nonce, empty AAD).decrypt(wrap[12..]) · = · K_author', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const wrapNonce = wrap.slice(0, 12);
      const wrapCtTag = wrap.slice(12);
      expect(toHex(wrapNonce)).toBe('0102030405060708090a0b0c');
      const pt = gcm(GKEK, wrapNonce, AAD_EMPTY).decrypt(wrapCtTag);
      expect(pt.length).toBe(32);
      expect(toHex(pt)).toBe('11'.repeat(32));
    });

    it('tampering · wrap · 1B · 플립 · → · GCM · tag · verify · 실패', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const tampered = new Uint8Array(wrap);
      // ciphertext · 앞바이트 (offset 12) · 1 비트 · 플립.
      tampered[12] ^= 0x01;
      const tCtTag = tampered.slice(12);
      expect(() => gcm(GKEK, NONCE, AAD_EMPTY).decrypt(tCtTag)).toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Vector 3 · signed_msg · "P2E_KAUTHOR|" + gid + "|" + author_id + "|" + wrap.
  // 총 · 90B · = · 12 (tag) + 11 (gid) + 1 (|) + 5 (author) + 1 (|) + 60 (wrap).
  // -------------------------------------------------------------------------
  describe('Vector 3 · signed_msg 조립', () => {
    it('signed_msg · 90B · byte-for-byte · 일치', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const signed = buildSignedMessage(GID, AUTHOR_ID, wrap);
      expect(signed.length).toBe(90);
      expect(toHex(signed)).toBe(EXPECTED_SIGNED_MSG_HEX);
    });

    it('prefix · 30B · ASCII · "P2E_KAUTHOR|sg_00000001|alice|" · 동일', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const signed = buildSignedMessage(GID, AUTHOR_ID, wrap);
      const prefix = signed.slice(0, 30);
      const asStr = new TextDecoder().decode(prefix);
      expect(asStr).toBe('P2E_KAUTHOR|sg_00000001|alice|');
    });

    it('wrap · 부 · (offset 30..90) · = · Vector 1 · wrap · 동일', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const signed = buildSignedMessage(GID, AUTHOR_ID, wrap);
      expect(toHex(signed.slice(30))).toBe(EXPECTED_WRAP_HEX);
    });
  });

  // -------------------------------------------------------------------------
  // Vector 4 · Ed25519.sign(seed, signed_msg) · 결정성 · 서명.
  // seed · 0x22*32 · @noble/curves · ed25519.getPublicKey(seed) · sign(msg, seed).
  // -------------------------------------------------------------------------
  describe('Vector 4 · Ed25519 · 서명', () => {
    it('identity_pub · = · getPublicKey(seed) · 32B · 일치', () => {
      const pub = nobleEd25519.getPublicKey(IDENTITY_SEED);
      expect(pub.length).toBe(32);
      expect(toHex(pub)).toBe(EXPECTED_IDENTITY_PUB_HEX);
    });

    it('signature · = · sign(signed_msg, seed) · raw · 64B (r||s) · byte 일치', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const signed = buildSignedMessage(GID, AUTHOR_ID, wrap);
      const sig = nobleEd25519.sign(signed, IDENTITY_SEED);
      expect(sig.length).toBe(64);
      expect(toHex(sig)).toBe(EXPECTED_SIGNATURE_HEX);
    });

    it('verify · sig · valid · = · true', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const signed = buildSignedMessage(GID, AUTHOR_ID, wrap);
      const pub = hex(EXPECTED_IDENTITY_PUB_HEX);
      const sig = hex(EXPECTED_SIGNATURE_HEX);
      expect(nobleEd25519.verify(sig, signed, pub)).toBe(true);
    });

    it('verify · signed_msg · 1B · 변조 · → · false', () => {
      const wrap = hex(EXPECTED_WRAP_HEX);
      const signed = buildSignedMessage(GID, AUTHOR_ID, wrap);
      const pub = hex(EXPECTED_IDENTITY_PUB_HEX);
      const sig = hex(EXPECTED_SIGNATURE_HEX);
      const tampered = new Uint8Array(signed);
      tampered[0] ^= 0x01;
      expect(nobleEd25519.verify(sig, tampered, pub)).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Cross-check · 앱 · 헬퍼 · 와 · 동일성.
  //
  // `group-kauthor-session-store.ts::buildGroupKAuthorSignatureMsg` · 는 · file-
  // private · 함수 · (export · 아님). `use-group-kauthor-hydration.ts::
  // buildSignedMessage` · 도 · 마찬가지. 두 · 지점 · 모두 · 이 · 테스트 · 파일 ·
  // 상단 · replica · 와 · 문자열 · 리터럴 · 동일 · (grep · 확인 · 완료 · 2026-08-03).
  //
  // 향후 · buildSignedMessage · 를 · public · export · 로 · 뽑으면 · skip · 해제.
  // -------------------------------------------------------------------------
  test.skip('cross-check · buildGroupKAuthorSignatureMsg (앱 헬퍼) · private · export 후 확인', () => {
    // 현재는 · 앱 · 두 · 지점 · 모두 · file-private · function · 이라 · import · 불가.
    // Replica · (로컬 · buildSignedMessage) · 결과가 · 서버 · services/groups.py ·
    // build_kauthor_signed_message · 와 · byte-for-byte · 동일함을 · Vector 3 · 검증.
  });
});
