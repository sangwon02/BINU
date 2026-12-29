/**
 * Phase D · Wire K_author 봉인 · 통합 왕복 테스트
 *
 * 커버리지:
 *   1. Alice send full pipeline (Signal Sealed Sender → K_author wrap) → Bob recv full
 *      pipeline (K_author unwrap → Signal Sealed Sender decode) · 평문 일치
 *   2. K_author 없음 · Bob unwrap 실패 · 평문 미생성
 *   3. K_author 잘못됨 · GCM auth fail · null 반환
 *   4. wire 봉인 상태 확인 · ct_double 첫 바이트 0x02 (version)
 */

import { MockIdentityKeyProvider } from '@/crypto/normal/identity';
import {
  ed25519GenerateKeyPair,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import { ratchetInitInitiator, ratchetInitResponder } from '@/crypto/normal/ratchet';
import type { SessionState } from '@/crypto/normal/session-store/session-store';
import {
  CT_DOUBLE_VERSION,
  decodeCtDouble,
  encodeCtDouble,
  peekAuthorIdFromCtDouble,
  SignalEnvelopeCodec,
} from '@/crypto/normal/envelope';

function bootstrapRatchetSessions(): {
  alice: SessionState;
  bob: SessionState;
} {
  const sk = randomBytes(32);
  const bobSpk = x25519GenerateKeyPair();
  const ad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) ad[i] = i;
  const alice = ratchetInitInitiator({
    sk,
    bobSignedPrekeyPub: bobSpk.pub,
    associatedData: ad,
  });
  const bob = ratchetInitResponder({
    sk,
    bobSignedPrekeyPriv: bobSpk.priv,
    bobSignedPrekeyPub: bobSpk.pub,
    associatedData: ad,
  });
  return { alice, bob };
}

describe('Phase D · Wire K_author 봉인 · 통합 왕복', () => {
  test('Alice send (Signal + K_author wrap) → Bob recv (K_author unwrap + Signal) · 평문 일치', async () => {
    // Setup identities
    const aliceKp = ed25519GenerateKeyPair();
    const aliceProvider = await MockIdentityKeyProvider.fromExisting(aliceKp.priv, aliceKp.pub);
    const bobKp = ed25519GenerateKeyPair();
    const bobProvider = await MockIdentityKeyProvider.fromExisting(bobKp.priv, bobKp.pub);

    // Alice K_author (shared secret · Alice mint · Bob 세션 캐시)
    const kAuthor = randomBytes(32);

    // Signal Ratchet sessions
    const { alice, bob } = bootstrapRatchetSessions();

    // Codecs (identity lookup 은 · 상대 identity_pub 반환)
    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: aliceProvider,
      senderId: 'alice',
      recipientLookup: async (id) => (id === 'bob' ? bobKp.pub : null),
      now: () => 1_700_000_000_000,
    });
    const bobCodec = new SignalEnvelopeCodec({
      identityProvider: bobProvider,
      senderId: 'bob',
      recipientLookup: async (id) => (id === 'alice' ? aliceKp.pub : null),
      now: () => 1_700_000_000_000,
    });

    // ── Alice send ──
    const plaintext = new TextEncoder().encode('안녕 Bob! Phase D 이중봉인 테스트');
    const encResult = await aliceCodec.encode('bob', plaintext, alice);
    // Signal Sealed Sender wire · 여기가 · Phase D 이전의 ciphertext
    const signalWire = encResult.wire;

    // Alice K_author 로 · 한 번 더 봉인 (ct_double)
    const { ctDouble } = encodeCtDouble(kAuthor, 'alice', signalWire);
    expect(ctDouble[0]).toBe(CT_DOUBLE_VERSION); // version byte
    expect(ctDouble.length).toBeGreaterThan(signalWire.length); // 오버헤드

    // ── Bob recv ──
    // Step 1 · authorId peek (K_author 캐시 lookup 용)
    const peekedAuthorId = peekAuthorIdFromCtDouble(ctDouble);
    expect(peekedAuthorId).toBe('alice');

    // Step 2 · K_author 로 unwrap
    const unwrapped = decodeCtDouble(kAuthor, ctDouble);
    expect(unwrapped).not.toBeNull();
    expect(unwrapped!.authorId).toBe('alice');
    // unwrap 결과 = 원래 Signal wire 와 일치
    expect(unwrapped!.inner).toEqual(signalWire);

    // Step 3 · Signal Sealed Sender + Ratchet 복호
    const decResult = await bobCodec.decode('alice', unwrapped!.inner, bob);
    expect(new TextDecoder().decode(decResult.plaintext)).toBe('안녕 Bob! Phase D 이중봉인 테스트');
  });

  test('K_author 미도착 시나리오 · Bob 은 · unwrap 시도 · null · 평문 미생성', () => {
    const kAuthor = randomBytes(32);
    const wrongKey = randomBytes(32);
    const fakeSignalWire = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const { ctDouble } = encodeCtDouble(kAuthor, 'alice', fakeSignalWire);

    // Bob 이 K_author 없이 (또는 다른 key 로) unwrap 시도 → null
    const result = decodeCtDouble(wrongKey, ctDouble);
    expect(result).toBeNull();
    // 평문 (signalWire) 은 어디에도 만들어지지 않음 · 시도 자체가 실패
  });

  test('여러 왕복 · Signal ratchet 상태 · 정상 진행 (K_author 층은 stateless)', async () => {
    const aliceKp = ed25519GenerateKeyPair();
    const aliceProvider = await MockIdentityKeyProvider.fromExisting(aliceKp.priv, aliceKp.pub);
    const bobKp = ed25519GenerateKeyPair();
    const bobProvider = await MockIdentityKeyProvider.fromExisting(bobKp.priv, bobKp.pub);

    const kAuthor = randomBytes(32);
    let { alice, bob } = bootstrapRatchetSessions();

    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: aliceProvider,
      senderId: 'alice',
      recipientLookup: async (id) => (id === 'bob' ? bobKp.pub : null),
      now: () => 1_700_000_000_000,
    });
    const bobCodec = new SignalEnvelopeCodec({
      identityProvider: bobProvider,
      senderId: 'bob',
      recipientLookup: async (id) => (id === 'alice' ? aliceKp.pub : null),
      now: () => 1_700_000_000_000,
    });

    // 3 메시지 왕복 · 매번 K_author wrap/unwrap · Signal ratchet 정상 진행
    for (let i = 0; i < 3; i++) {
      const msg = new TextEncoder().encode(`message ${i}`);
      const enc = await aliceCodec.encode('bob', msg, alice);
      alice = enc.sessionNext;
      const { ctDouble } = encodeCtDouble(kAuthor, 'alice', enc.wire);
      const unwrapped = decodeCtDouble(kAuthor, ctDouble);
      expect(unwrapped).not.toBeNull();
      const dec = await bobCodec.decode('alice', unwrapped!.inner, bob);
      bob = dec.sessionNext;
      expect(new TextDecoder().decode(dec.plaintext)).toBe(`message ${i}`);
    }
  });

  test('ct_double 없이 (Phase 1 하위호환) · 정상 Signal 복호 · 문제 없음', async () => {
    const aliceKp = ed25519GenerateKeyPair();
    const aliceProvider = await MockIdentityKeyProvider.fromExisting(aliceKp.priv, aliceKp.pub);
    const bobKp = ed25519GenerateKeyPair();
    const bobProvider = await MockIdentityKeyProvider.fromExisting(bobKp.priv, bobKp.pub);
    const { alice, bob } = bootstrapRatchetSessions();

    const aliceCodec = new SignalEnvelopeCodec({
      identityProvider: aliceProvider,
      senderId: 'alice',
      recipientLookup: async (id) => (id === 'bob' ? bobKp.pub : null),
      now: () => 1_700_000_000_000,
    });
    const bobCodec = new SignalEnvelopeCodec({
      identityProvider: bobProvider,
      senderId: 'bob',
      recipientLookup: async (id) => (id === 'alice' ? aliceKp.pub : null),
      now: () => 1_700_000_000_000,
    });

    const plaintext = new TextEncoder().encode('normal Signal only, no Phase D wrap');
    const enc = await aliceCodec.encode('bob', plaintext, alice);
    // ct_double wrap 건너뛰기 · 정상 채팅 흐름 · 그대로 Signal 복호
    const dec = await bobCodec.decode('alice', enc.wire, bob);
    expect(new TextDecoder().decode(dec.plaintext)).toBe('normal Signal only, no Phase D wrap');
  });
});
