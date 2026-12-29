/**
 * K_author delivery · **골든 벡터** · 앱 ↔ 펌웨어 바이트 계약 고정.
 *
 * ## 왜 있나 (2026-08-09)
 *
 * 실기기(진짜 nRF52840) ↔ 에뮬(mock) 사이 비밀 1:1 이 양방향으로 안 됐다. 릴레이는
 * 왕복하는데 `kauthorAccept` 이 `GCM decrypt failed · tag or aad mismatch` 로 떨어졌다.
 * 원인은 HKDF info **1바이트**: 펌웨어는 C 문자열 리터럴을 `sizeof`(=27B, 종단 NUL
 * 포함) 만큼 복사해 43B info 를 만드는데, mock 은 26B 만 넣어 42B 를 만들었다.
 * session_key 가 갈리니 태그가 안 맞는다.
 *
 * 이 파일이 **없어서** 못 잡았다. 기존 `mock-kauthor-delivery.test.ts` 는 아이러니하게도
 * 펌웨어와 같은 43B info 를 만들어 놓고 `toHaveLength(32)` 로 길이만 봤을 뿐,
 * mock 이 실제로 쓴 바이트와 대조하지 않아 통과했다.
 *
 * ## 무엇을 고정하나
 *
 * 1. **고정 벡터** — 펌웨어 `k_author.c` 레이아웃에서 직접 뽑은 입력/출력 hex. 앱
 *    구현을 참조하지 않고 만든 값이라, 앱이 바뀌면 즉시 깨진다.
 * 2. **펌웨어 소스 대조** — `firmware_optb/src/k_author.c` 의 `HKDF_INFO_KAUTHOR_BASE`
 *    / `_LEN` 를 파싱해 `memcpy` 가 실제로 복사하는 바이트를 재구성하고 앱 상수와
 *    비교. 한쪽만 바뀌면 CI 가 잡는다. (펌웨어 트리가 없는 체크아웃에서는 skip.)
 * 3. **양방향 상호운용** — mock 을 수신자/작성자로 두고, 반대편을 "펌웨어처럼"
 *    독립 구현해 실제로 K_author 가 열리는지 확인.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';
import {
  KAUTHOR_AAD_LEN,
  KAUTHOR_HKDF_INFO_BASE,
  KAUTHOR_HKDF_INFO_BASE_LEN,
  KAUTHOR_HKDF_INFO_BASE_TEXT,
  KAUTHOR_HKDF_INFO_LEN,
  KAUTHOR_SIG_MSG_LEN,
  hashPeerId,
  kauthorAad,
  kauthorHkdfInfo,
  kauthorSessionKey,
  kauthorSigMsg,
  u64le,
} from '@/features/module/option-b/kauthor-wire-format';

function hex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function unhex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * 고정 벡터 · `firmware_optb/src/k_author.c` 의 레이아웃을 그대로 옮겨 계산한 값.
 *
 *   info        = "binu_ob_kauthor_peer_v2___"(26) || 0x00 || nonce(16)          = 43B
 *   aad         = SHA-256(peer_user_id)(32) || ts u64 LE(8)                      = 40B
 *   session_key = HKDF-SHA256(ikm=X25519(E_A_priv, E_R_pub), salt=0^32, info, 32)
 *   wrapped     = AES-256-GCM(session_key, iv=0^12, aad).encrypt(K_author)       = 48B
 *   sig_msg     = E_A_pub(32) || E_R_pub(32) || nonce(16) || ts u64 LE(8)        = 88B
 *
 * ⚠️ 이 값들을 "테스트가 깨졌으니" 갱신하지 말 것. 펌웨어 wire 를 의도적으로 바꾼 게
 * 아니라면, 깨졌다는 건 앱이 실기기와 더 이상 말이 안 통한다는 뜻이다.
 */
const VECTOR = {
  conversationId: 'test1',
  timestamp: 1754697600000,
  nonce: 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf',
  eRPriv: '1112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f30',
  eAPriv: '5152535455565758595a5b5c5d5e5f606162636465666768696a6b6c6d6e6f70',
  ikPriv: '9192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeafb0',
  eRPub: '4d27bcee3135c4944b28d27dd809b07be10c35160d20131caa7e85575498d07c',
  eAPub: '0233f006ef4bed144ea0a5bb46c7067c7c2acec5f8cc811f3df59fdcd5ac7614',
  ikPub: 'ba3c735cdbe4235e6cadf81c412b883a3472d1045faea189f584f8beca46e343',
  kAuthor: '030a11181f262d343b424950575e656c737a81888f969da4abb2b9c0c7ced5dc',
  peerIdHash: '1b4f0e9851971998e732078544c96b36c3d01cedf7caa332359d6f1d83567014',
  info:
    '62696e755f6f625f6b617574686f725f706565725f76325f5f5f00' + 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf',
  aad: '1b4f0e9851971998e732078544c96b36c3d01cedf7caa332359d6f1d83567014008c208c98010000',
  shared: '251bf5f657b0927b141770fba88ba0af083a108b570def29c1fd04f052332c48',
  sessionKey: 'e7ffdb1dca15b3b60e87492b67e7e0bb3fd823ebddee01847938244ecdfd4aed',
  wrapped:
    '51137f11e7f70b9b65dbdb60cdaefd42cf6c4d04f19f23b80f5ab6ba56ffcf8a' +
    '878f4ad90389f7225ac76d25856828e3',
  sigMsg:
    '0233f006ef4bed144ea0a5bb46c7067c7c2acec5f8cc811f3df59fdcd5ac7614' +
    '4d27bcee3135c4944b28d27dd809b07be10c35160d20131caa7e85575498d07c' +
    'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf008c208c98010000',
  signature:
    'f0085e0c1f2787f8310680f32c5e7088caa0c3877b771c90a9e3b8a0f68d7def' +
    'a2c6090a7929b57e4105283834813e1167ad9083a596789d9194e34291cc2700',
} as const;

/** 펌웨어처럼 KAUTHOR_SERVE 를 만드는 독립 구현 (앱 헬퍼를 쓰지 않는다). */
function firmwareStyleServe(params: {
  eAPriv: Uint8Array;
  ikPriv: Uint8Array;
  remoteEphemeralPub: Uint8Array;
  nonce: Uint8Array;
  timestamp: number;
  conversationId: string;
  kAuthor: Uint8Array;
}): { ephemeralPub: Uint8Array; wrapped: Uint8Array; signature: Uint8Array } {
  const info = new Uint8Array(27 + 16);
  info.set(new TextEncoder().encode('binu_ob_kauthor_peer_v2___'), 0);
  info[26] = 0x00; // C 문자열 종단자 — 펌웨어 memcpy(.., LEN=27) 가 함께 복사한다.
  info.set(params.nonce, 27);

  const ts = new Uint8Array(8);
  let n = BigInt(params.timestamp);
  for (let i = 0; i < 8; i++) {
    ts[i] = Number(n & 0xffn);
    n >>= 8n;
  }

  const aad = new Uint8Array(40);
  aad.set(sha256(new TextEncoder().encode(params.conversationId)), 0);
  aad.set(ts, 32);

  const ephemeralPub = x25519.getPublicKey(params.eAPriv);
  const shared = x25519.getSharedSecret(params.eAPriv, params.remoteEphemeralPub);
  const sessionKey = hkdf(sha256, shared, new Uint8Array(32), info, 32);
  const wrapped = gcm(sessionKey, new Uint8Array(12), aad).encrypt(params.kAuthor);

  const sigMsg = new Uint8Array(88);
  sigMsg.set(ephemeralPub, 0);
  sigMsg.set(params.remoteEphemeralPub, 32);
  sigMsg.set(params.nonce, 64);
  sigMsg.set(ts, 80);

  return { ephemeralPub, wrapped, signature: ed25519.sign(sigMsg, params.ikPriv) };
}

describe('K_author 골든 벡터 · 앱 ↔ 펌웨어 바이트 계약', () => {
  describe('HKDF info base (2026-08-09 off-by-one 회귀 지점)', () => {
    it('base 는 26글자 ASCII + 종단 NUL = 27B 다', () => {
      expect(KAUTHOR_HKDF_INFO_BASE_TEXT).toHaveLength(26);
      expect(KAUTHOR_HKDF_INFO_BASE_LEN).toBe(27);
      expect(KAUTHOR_HKDF_INFO_BASE).toHaveLength(27);
      // 마지막 바이트가 NUL 이어야 한다 — 여기가 42B/43B 를 가르는 유일한 지점.
      expect(KAUTHOR_HKDF_INFO_BASE[26]).toBe(0x00);
      expect(hex(KAUTHOR_HKDF_INFO_BASE)).toBe(
        '62696e755f6f625f6b617574686f725f706565725f76325f5f5f00',
      );
    });

    it('info = base(27) || nonce(16) = 43B · nonce 는 오프셋 27 에서 시작한다', () => {
      const info = kauthorHkdfInfo(unhex(VECTOR.nonce));
      expect(KAUTHOR_HKDF_INFO_LEN).toBe(43);
      expect(info).toHaveLength(43);
      expect(info[26]).toBe(0x00);
      expect(info[27]).toBe(0xa0); // nonce[0] — 26 에 있으면 옛 버그다.
      expect(hex(info)).toBe(VECTOR.info);
    });
  });

  describe('고정 벡터', () => {
    it('peer_id_hash = SHA-256(peer_user_id) · 32B', () => {
      expect(hex(hashPeerId(VECTOR.conversationId))).toBe(VECTOR.peerIdHash);
    });

    it('AAD = peer_id_hash(32) || ts u64 LE(8) = 40B · length prefix 없음', () => {
      expect(KAUTHOR_AAD_LEN).toBe(40);
      expect(hex(kauthorAad(VECTOR.conversationId, VECTOR.timestamp))).toBe(VECTOR.aad);
      expect(hex(u64le(VECTOR.timestamp))).toBe('008c208c98010000');
    });

    it('X25519 공개키 · shared secret 이 벡터와 같다', () => {
      expect(hex(x25519.getPublicKey(unhex(VECTOR.eRPriv)))).toBe(VECTOR.eRPub);
      expect(hex(x25519.getPublicKey(unhex(VECTOR.eAPriv)))).toBe(VECTOR.eAPub);
      expect(hex(x25519.getSharedSecret(unhex(VECTOR.eAPriv), unhex(VECTOR.eRPub)))).toBe(
        VECTOR.shared,
      );
    });

    it('session_key 가 양쪽(작성자/수신자) 에서 같고 벡터와 일치한다', () => {
      const asAuthor = kauthorSessionKey(
        unhex(VECTOR.eAPriv),
        unhex(VECTOR.eRPub),
        unhex(VECTOR.nonce),
      );
      const asRecipient = kauthorSessionKey(
        unhex(VECTOR.eRPriv),
        unhex(VECTOR.eAPub),
        unhex(VECTOR.nonce),
      );
      expect(hex(asAuthor)).toBe(VECTOR.sessionKey);
      expect(hex(asRecipient)).toBe(VECTOR.sessionKey);
    });

    it('wrapped(48B) 를 벡터 session_key/AAD 로 복호하면 K_author 가 나온다', () => {
      const wrapped = unhex(VECTOR.wrapped);
      expect(wrapped).toHaveLength(48);
      const opened = gcm(
        unhex(VECTOR.sessionKey),
        new Uint8Array(12),
        kauthorAad(VECTOR.conversationId, VECTOR.timestamp),
      ).decrypt(wrapped);
      expect(hex(opened)).toBe(VECTOR.kAuthor);
    });

    it('앱이 봉인한 결과가 펌웨어 벡터와 바이트까지 같다', () => {
      const sealed = gcm(
        kauthorSessionKey(unhex(VECTOR.eAPriv), unhex(VECTOR.eRPub), unhex(VECTOR.nonce)),
        new Uint8Array(12),
        kauthorAad(VECTOR.conversationId, VECTOR.timestamp),
      ).encrypt(unhex(VECTOR.kAuthor));
      expect(hex(sealed)).toBe(VECTOR.wrapped);
    });

    it('sig_msg(88B) 와 Ed25519 서명이 벡터와 일치한다', () => {
      const sigMsg = kauthorSigMsg(
        unhex(VECTOR.eAPub),
        unhex(VECTOR.eRPub),
        unhex(VECTOR.nonce),
        VECTOR.timestamp,
      );
      expect(KAUTHOR_SIG_MSG_LEN).toBe(88);
      expect(hex(sigMsg)).toBe(VECTOR.sigMsg);
      expect(hex(ed25519.getPublicKey(unhex(VECTOR.ikPriv)))).toBe(VECTOR.ikPub);
      expect(ed25519.verify(unhex(VECTOR.signature), sigMsg, unhex(VECTOR.ikPub))).toBe(true);
    });
  });

  describe('펌웨어 소스 대조 (firmware_optb/src/k_author.c)', () => {
    const firmwarePath = resolve(__dirname, '../../../..', '..', 'firmware_optb/src/k_author.c');
    const present = existsSync(firmwarePath);
    // 펌웨어 트리가 없는 체크아웃(앱 단독 CI)에서는 대조를 건너뛴다.
    const maybeIt = present ? it : it.skip;

    maybeIt('HKDF info base 상수가 앱 상수와 바이트까지 같다', () => {
      const source = readFileSync(firmwarePath, 'utf8');
      const literal = /#define\s+HKDF_INFO_KAUTHOR_BASE\s+"([^"]*)"/.exec(source);
      const lenDef = /#define\s+HKDF_INFO_KAUTHOR_BASE_LEN\s+(\d+)/.exec(source);
      expect(literal).not.toBeNull();
      expect(lenDef).not.toBeNull();

      const text = literal![1];
      const len = Number(lenDef![1]);
      // memcpy(out, LITERAL, LEN) 이 실제로 복사하는 바이트 = 리터럴 + 종단 NUL 을
      // LEN 까지. LEN 이 sizeof(리터럴) 을 넘으면 그건 펌웨어 쪽 UB 다.
      expect(len).toBeLessThanOrEqual(text.length + 1);
      const firmwareBase = new Uint8Array(len);
      firmwareBase.set(new TextEncoder().encode(text).subarray(0, len), 0);

      // ⚠️ 여기서 깨지면 펌웨어와 앱 중 한쪽만 바뀐 것이다. 실기기에 이미 플래시된
      // 펌웨어가 정본이므로, 원칙적으로 앱(kauthor-wire-format.ts)을 맞춘다.
      expect(hex(firmwareBase)).toBe(hex(KAUTHOR_HKDF_INFO_BASE));
    });

    maybeIt('HKDF info 전체 길이(base + nonce 16)가 앱과 같다', () => {
      const source = readFileSync(firmwarePath, 'utf8');
      // static inline void kauthor_build_hkdf_info(const uint8_t nonce[16], uint8_t out[43])
      const outLen = /kauthor_build_hkdf_info\([^)]*uint8_t\s+out\[(\d+)\]/.exec(source);
      expect(outLen).not.toBeNull();
      expect(Number(outLen![1])).toBe(KAUTHOR_HKDF_INFO_LEN);
    });

    maybeIt('sig_msg 길이(88B)가 앱과 같다', () => {
      const source = readFileSync(firmwarePath, 'utf8');
      const outLen = /kauthor_build_sig_msg\([^;{]*uint8_t\s+out\[(\d+)\]/.exec(source);
      expect(outLen).not.toBeNull();
      expect(Number(outLen![1])).toBe(KAUTHOR_SIG_MSG_LEN);
    });
  });

  describe('상호운용 · mock ↔ 펌웨어형 독립 구현', () => {
    it('mock 이 수신자일 때 · 펌웨어형 SERVE 를 실제로 연다 (현장 장애 재현 지점)', async () => {
      const recipient = createMockSecretModuleClient({ autoConnect: true, selfUserId: 'test2' });
      await recipient.connect();

      // mock 이 INIT (E_R_pub · nonce · ts 는 mock 이 만든다).
      const init = await recipient.kauthorInit('test1', 'test2');

      // 실기기(펌웨어) 가 SERVE 한 것처럼 독립 구현으로 봉인.
      const kAuthor = unhex(VECTOR.kAuthor);
      const serve = firmwareStyleServe({
        eAPriv: unhex(VECTOR.eAPriv),
        ikPriv: unhex(VECTOR.ikPriv),
        remoteEphemeralPub: init.ephemeralPub,
        nonce: init.nonce,
        timestamp: init.timestamp,
        conversationId: 'test2',
        kAuthor,
      });

      // 옛 mock 은 여기서 `GCM decrypt failed · tag or aad mismatch` 로 죽었다.
      const accepted = await recipient.kauthorAccept({
        authorId: 'test1',
        conversationId: 'test2',
        remoteEphemeralPub: serve.ephemeralPub,
        wrapped: serve.wrapped,
        signature: serve.signature,
        authorIkPub: unhex(VECTOR.ikPub),
      });
      expect(hex(accepted.bytes)).toBe(VECTOR.kAuthor);
    });

    it('mock 이 작성자일 때 · 펌웨어형 수신자가 SERVE 결과를 연다 (반대 방향)', async () => {
      const author = createMockSecretModuleClient({ autoConnect: true, selfUserId: 'test2' });
      await author.connect();
      await author.mintKAuthor('test1');
      const mine = await author.getMyKAuthor('test1');

      // 실기기(펌웨어) 가 INIT 한 것처럼 · 고정 ephemeral/nonce/ts 사용.
      const eRPriv = unhex(VECTOR.eRPriv);
      const nonce = unhex(VECTOR.nonce);
      const serve = await author.kauthorServe({
        conversationId: 'test1',
        remoteEphemeralPub: x25519.getPublicKey(eRPriv),
        nonce,
        timestamp: VECTOR.timestamp,
      });

      // 펌웨어 레이아웃으로 독립 복호 — 앱 헬퍼를 쓰지 않는다.
      const info = new Uint8Array(43);
      info.set(new TextEncoder().encode('binu_ob_kauthor_peer_v2___'), 0);
      info[26] = 0x00;
      info.set(nonce, 27);
      const sessionKey = hkdf(
        sha256,
        x25519.getSharedSecret(eRPriv, serve.ephemeralPub),
        new Uint8Array(32),
        info,
        32,
      );
      const aad = new Uint8Array(40);
      aad.set(sha256(new TextEncoder().encode('test1')), 0);
      aad.set(unhex('008c208c98010000'), 32);

      const opened = gcm(sessionKey, new Uint8Array(12), aad).decrypt(serve.wrapped);
      expect(hex(opened)).toBe(hex(mine.bytes));

      // 서명도 펌웨어가 검증할 수 있어야 한다 (E_A_pub || E_R_pub || nonce || ts).
      const sigMsg = new Uint8Array(88);
      sigMsg.set(serve.ephemeralPub, 0);
      sigMsg.set(x25519.getPublicKey(eRPriv), 32);
      sigMsg.set(nonce, 64);
      sigMsg.set(unhex('008c208c98010000'), 80);
      const ikPub = await author.getModuleIdentityPub();
      expect(ed25519.verify(serve.signature, sigMsg, ikPub)).toBe(true);
    });
  });
});
