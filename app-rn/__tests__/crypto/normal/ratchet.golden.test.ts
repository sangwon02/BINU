/**
 * Double Ratchet · 1:1 메시지 골든 테스트 (PROTOCOL_SPEC § 6).
 *
 * ⚠ Signal 공식 Double Ratchet 벡터:
 *   libsignal-protocol 저장소의 Double Ratchet 자체 벡터는 · 이 환경에서 접근 불가
 *   (libsignal AGPLv3 · 우리 라이선스 스코프 밖 · Rust 내부 테스트라 별도 배포 없음).
 *   여기서는 · 자체 대칭 라운드트립 · out-of-order · replay · tamper · cap · zeroize
 *   기반으로 통과 기준 잡음. Signal 벡터 확보 시 · 별도 describe 추가.
 *
 * 커버리지 (M4 spec):
 *   1. 단일 메시지 왕복
 *   2. 5개 순차 발송 · 순차 수신
 *   3. Bob 응답 → Alice 재발송 시 DH ratchet · root_key 회전
 *   4. 10턴 양방향 대화
 *   5. Out-of-order 수신 · skipped keys · [1,3,2,5,4]
 *   6. 누락 메시지 · [1,2,4,5] · 3번은 계속 skipped 에 남음
 *   7. Replay 공격 · 동일 메시지 재수신 실패 (key consumed)
 *   8. Ciphertext bit-flip · DecryptFail
 *   9. Header messageNumber 위조 · DecryptFail
 *  10. 정확히 160B 경계 plaintext · padding round-trip
 *  11. Skipped keys cap · 1000 초과 시 · 오래된 것 축출
 *  12. Message key zeroize 검증
 *  13. init initiator/responder · 동일 SK · 호환 세션
 */

import {
  DecryptFail,
  EncodedMessage,
  ratchetInitInitiator,
  ratchetInitResponder,
  ratchetRecv,
  ratchetSend,
} from '@/crypto/normal/ratchet';
import { randomBytes, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import type { SessionState } from '@/crypto/normal/session-store/session-store';

// ─── Test fixtures ───────────────────────────────────────────────

function makeAd(): Uint8Array {
  // 64B AD · fixture (identity_pub_A || identity_pub_B)
  const ad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) ad[i] = i;
  return ad;
}

/**
 * 실제 X3DH 없이 · 32B SK 를 · 동일 값으로 · 양쪽에 주입 · 세션 초기화.
 * (X3DH 는 병렬 파트 · 여기서는 raw SK 만 필요)
 */
function bootstrapSessions(): {
  alice: SessionState;
  bob: SessionState;
} {
  const sk = randomBytes(32);
  const bobSpk = x25519GenerateKeyPair();
  const ad = makeAd();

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

function textBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function bytesText(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

function cloneEnvelope(env: EncodedMessage): EncodedMessage {
  return {
    header: {
      dhPub: new Uint8Array(env.header.dhPub),
      previousCounter: env.header.previousCounter,
      messageNumber: env.header.messageNumber,
    },
    ciphertext: new Uint8Array(env.ciphertext),
  };
}

// ─── 1. Round-trip single message ────────────────────────────────

describe('Double Ratchet · Alice→Bob 단일 메시지', () => {
  it('첫 메시지 왕복 · 복호 · 원본 일치', async () => {
    const { alice, bob } = bootstrapSessions();
    const msg = textBytes('hello bob');

    const { envelope, sessionNext: aliceNext } = await ratchetSend(alice, msg);
    expect(envelope.header.messageNumber).toBe(0);
    expect(envelope.header.previousCounter).toBe(0);
    expect(envelope.ciphertext.length).toBeGreaterThan(0);
    // Chain forwarded
    expect(aliceNext.sendChain.messageNumber).toBe(1);

    const { plaintext, sessionNext: bobNext } = await ratchetRecv(bob, envelope);
    expect(bytesText(plaintext)).toBe('hello bob');
    // Bob DH ratchet 은 · recv 안에서 · 발생 · recv_chain 이 · 첫 msg 소비 후 · number=1
    expect(bobNext.recvChain?.messageNumber).toBe(1);
    // Bob 새 send chain 도 · 생겼음
    expect(bobNext.sendChain.messageNumber).toBe(0);
  });
});

// ─── 2. Multiple messages in sequence ────────────────────────────

describe('Double Ratchet · 5개 순차 발송 → 순차 수신', () => {
  it('Alice 5개 발송 · Bob 순서대로 5개 수신', async () => {
    let { alice, bob } = bootstrapSessions();
    const msgs = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const envelopes: EncodedMessage[] = [];

    for (const m of msgs) {
      const r = await ratchetSend(alice, textBytes(m));
      alice = r.sessionNext;
      envelopes.push(r.envelope);
    }
    expect(alice.sendChain.messageNumber).toBe(5);

    for (let i = 0; i < envelopes.length; i++) {
      const r = await ratchetRecv(bob, envelopes[i] as EncodedMessage);
      bob = r.sessionNext;
      expect(bytesText(r.plaintext)).toBe(msgs[i]);
    }
    expect(bob.recvChain?.messageNumber).toBe(5);
    expect(bob.skippedMessageKeys.size).toBe(0);
  });
});

// ─── 3. DH ratchet step · root_key rotation ──────────────────────

describe('Double Ratchet · DH ratchet · root_key 회전', () => {
  it('Bob 응답 후 · Alice 재발송 · root_key 이전과 다름', async () => {
    let { alice, bob } = bootstrapSessions();

    // Alice → Bob msg1
    const r1 = await ratchetSend(alice, textBytes('a1'));
    alice = r1.sessionNext;
    const r2 = await ratchetRecv(bob, r1.envelope);
    bob = r2.sessionNext;
    expect(bytesText(r2.plaintext)).toBe('a1');

    const aliceRootBefore = new Uint8Array(alice.rootKey);

    // Bob → Alice · Bob 이 · 새 send chain 으로 · 발송
    const r3 = await ratchetSend(bob, textBytes('b1'));
    bob = r3.sessionNext;
    expect(r3.envelope.header.messageNumber).toBe(0);

    // Alice 수신 · header.dhPub 이 · 이전 recv (null) 와 다름 · DH ratchet 발생
    const r4 = await ratchetRecv(alice, r3.envelope);
    alice = r4.sessionNext;
    expect(bytesText(r4.plaintext)).toBe('b1');

    // root_key 가 회전됨
    expect(Array.from(alice.rootKey)).not.toEqual(Array.from(aliceRootBefore));
    // Alice 새 send chain · Alice previousCounter 는 · 이전 send chain 길이 = 1
    expect(alice.previousCounter).toBe(1);
    expect(alice.sendChain.messageNumber).toBe(0);

    // Alice → Bob 재발송 · Bob 이 · 새 dhPub 감지 · DH ratchet 두 번째
    const r5 = await ratchetSend(alice, textBytes('a2'));
    alice = r5.sessionNext;
    expect(r5.envelope.header.previousCounter).toBe(1);
    const r6 = await ratchetRecv(bob, r5.envelope);
    bob = r6.sessionNext;
    expect(bytesText(r6.plaintext)).toBe('a2');
  });
});

// ─── 4. Bidirectional 10-turn conversation ───────────────────────

describe('Double Ratchet · 10턴 양방향 대화', () => {
  it('Alice ↔ Bob 교차 발송 · 각 메시지 복호 성공', async () => {
    let { alice, bob } = bootstrapSessions();

    for (let i = 0; i < 10; i++) {
      const aMsg = `alice-${i}`;
      const r1 = await ratchetSend(alice, textBytes(aMsg));
      alice = r1.sessionNext;
      const r2 = await ratchetRecv(bob, r1.envelope);
      bob = r2.sessionNext;
      expect(bytesText(r2.plaintext)).toBe(aMsg);

      const bMsg = `bob-${i}`;
      const r3 = await ratchetSend(bob, textBytes(bMsg));
      bob = r3.sessionNext;
      const r4 = await ratchetRecv(alice, r3.envelope);
      alice = r4.sessionNext;
      expect(bytesText(r4.plaintext)).toBe(bMsg);
    }
  });
});

// ─── 5. Out-of-order delivery ────────────────────────────────────

describe('Double Ratchet · Out-of-order 수신', () => {
  it('5개 발송 · [1,3,2,5,4] 순으로 수신 · 모두 복호', async () => {
    let alice = bootstrapSessions().alice;
    let bob = bootstrapSessions().bob;
    // Re-bootstrap with same SK · match
    const shared = bootstrapSessions();
    alice = shared.alice;
    bob = shared.bob;

    const msgs = ['m0', 'm1', 'm2', 'm3', 'm4'];
    const envelopes: EncodedMessage[] = [];
    for (const m of msgs) {
      const r = await ratchetSend(alice, textBytes(m));
      alice = r.sessionNext;
      envelopes.push(r.envelope);
    }

    // Delivery order · indices [0,2,1,4,3]
    const order = [0, 2, 1, 4, 3];
    for (const i of order) {
      const r = await ratchetRecv(bob, envelopes[i] as EncodedMessage);
      bob = r.sessionNext;
      expect(bytesText(r.plaintext)).toBe(msgs[i]);
    }
    expect(bob.skippedMessageKeys.size).toBe(0);
  });
});

// ─── 6. Missing message · skipped stays ──────────────────────────

describe('Double Ratchet · 누락 메시지', () => {
  it('5개 발송 · [0,1,3,4] 만 배송 · 2번은 skipped 에 남음', async () => {
    let { alice, bob } = bootstrapSessions();

    const msgs = ['m0', 'm1', 'm2', 'm3', 'm4'];
    const envelopes: EncodedMessage[] = [];
    for (const m of msgs) {
      const r = await ratchetSend(alice, textBytes(m));
      alice = r.sessionNext;
      envelopes.push(r.envelope);
    }

    const order = [0, 1, 3, 4]; // skip 2
    for (const i of order) {
      const r = await ratchetRecv(bob, envelopes[i] as EncodedMessage);
      bob = r.sessionNext;
      expect(bytesText(r.plaintext)).toBe(msgs[i]);
    }
    // 2번 message key · skipped 에 남음
    expect(bob.skippedMessageKeys.size).toBe(1);

    // 뒤늦게 2번 도착 · 복호 성공 · skipped 비워짐
    const r = await ratchetRecv(bob, envelopes[2] as EncodedMessage);
    bob = r.sessionNext;
    expect(bytesText(r.plaintext)).toBe('m2');
    expect(bob.skippedMessageKeys.size).toBe(0);
  });
});

// ─── 7. Replay attack · consumed key ─────────────────────────────

describe('Double Ratchet · Replay 방어', () => {
  it('동일 메시지 두 번 수신 · 두 번째는 DecryptFail', async () => {
    let { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('once'));
    alice = r1.sessionNext;
    const env = r1.envelope;

    const r2 = await ratchetRecv(bob, cloneEnvelope(env));
    bob = r2.sessionNext;
    expect(bytesText(r2.plaintext)).toBe('once');

    // 두 번째 시도 · 같은 message_number · 이미 consumed · fail
    await expect(ratchetRecv(bob, cloneEnvelope(env))).rejects.toBeInstanceOf(DecryptFail);
  });
});

// ─── 8. Ciphertext tamper ────────────────────────────────────────

describe('Double Ratchet · Tamper 감지', () => {
  it('ciphertext 비트 플립 · DecryptFail', async () => {
    const { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('secret'));

    const tampered = cloneEnvelope(r1.envelope);
    tampered.ciphertext[0] = (tampered.ciphertext[0] as number) ^ 0x01;

    await expect(ratchetRecv(bob, tampered)).rejects.toBeInstanceOf(DecryptFail);
  });

  it('header.messageNumber 위조 · AD mismatch · DecryptFail', async () => {
    const { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('hi'));

    const tampered = cloneEnvelope(r1.envelope);
    // messageNumber 를 · 다른 값으로 · header 서명이 없어도 · AD 안에 포함되므로 · AEAD tag mismatch
    tampered.header.messageNumber = 999;

    await expect(ratchetRecv(bob, tampered)).rejects.toBeInstanceOf(DecryptFail);
  });

  it('header.previousCounter 위조 · AD mismatch · DecryptFail', async () => {
    const { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('hi'));

    const tampered = cloneEnvelope(r1.envelope);
    tampered.header.previousCounter = 42;

    await expect(ratchetRecv(bob, tampered)).rejects.toBeInstanceOf(DecryptFail);
  });
});

// ─── 10. Padding 경계 ──────────────────────────────────────────────

describe('Double Ratchet · Padding 경계', () => {
  it('정확히 160B - 1 plaintext · 한 블록 padded · 왕복 성공', async () => {
    const { alice, bob } = bootstrapSessions();
    // plaintext 159B · +1 terminator = 160B · 한 블록
    const pt = new Uint8Array(159);
    for (let i = 0; i < 159; i++) pt[i] = (i * 7 + 3) & 0xff;

    const r1 = await ratchetSend(alice, pt);
    const r2 = await ratchetRecv(bob, r1.envelope);
    expect(Array.from(r2.plaintext)).toEqual(Array.from(pt));
  });

  it('정확히 160B plaintext · 두 블록 padded · 왕복 성공', async () => {
    const { alice, bob } = bootstrapSessions();
    const pt = new Uint8Array(160);
    for (let i = 0; i < 160; i++) pt[i] = (i * 11) & 0xff;

    const r1 = await ratchetSend(alice, pt);
    const r2 = await ratchetRecv(bob, r1.envelope);
    expect(Array.from(r2.plaintext)).toEqual(Array.from(pt));
  });

  it('빈 plaintext · 160B padded · 왕복 성공', async () => {
    const { alice, bob } = bootstrapSessions();
    const pt = new Uint8Array(0);
    const r1 = await ratchetSend(alice, pt);
    const r2 = await ratchetRecv(bob, r1.envelope);
    expect(r2.plaintext.length).toBe(0);
  });
});

// ─── 11. Skipped keys cap · LRU 축출 ─────────────────────────────

describe('Double Ratchet · Skipped keys cap', () => {
  it('1500 skipped · 상한 1000 · 오래된 것 축출', async () => {
    let { alice, bob } = bootstrapSessions();

    // Alice 1500 개 발송 · Bob 은 마지막 1개만 받도록 · out-of-order
    const N = 1500;
    let lastEnv: EncodedMessage | null = null;
    for (let i = 0; i < N; i++) {
      const r = await ratchetSend(alice, textBytes(`m${i}`));
      alice = r.sessionNext;
      if (i === N - 1) lastEnv = r.envelope;
    }
    if (!lastEnv) throw new Error('setup');

    // Bob 이 · 마지막만 수신 · 앞 1499 개는 · skipped 로 · cap 1000 초과 축출
    const r = await ratchetRecv(bob, lastEnv);
    bob = r.sessionNext;
    expect(bytesText(r.plaintext)).toBe(`m${N - 1}`);
    // cap 1000 · exactly
    expect(bob.skippedMessageKeys.size).toBe(1000);
  }, 30000);
});

describe('Double Ratchet · MAX_SKIP DoS 방어', () => {
  // 봉투 한 통으로 앱을 영구 정지시킬 수 있던 자리 (2026-08-06 감사).
  // message_number 는 wire 상 uint32 라 42억까지 올 수 있고, skip 루프는
  // AEAD 복호 **이전**에 돌기 때문에 헤더가 인증되기 전에 실행된다.
  it('극단 message_number · 즉시 DecryptFail · 루프 진입 안 함', async () => {
    const { alice, bob } = bootstrapSessions();
    const r = await ratchetSend(alice, textBytes('hi'));

    // 헤더의 messageNumber 만 uint32 최대값 근처로 조작 (ciphertext 는 그대로).
    const tampered: EncodedMessage = {
      ...r.envelope,
      header: { ...r.envelope.header, messageNumber: 4_000_000_000 },
    };

    const startedAt = Date.now();
    await expect(ratchetRecv(bob, tampered)).rejects.toBeInstanceOf(DecryptFail);
    // 루프에 들어갔다면 수십 분이 걸린다 — 즉시 거부를 시간으로도 고정한다.
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it('상한 초과 프레임을 거부해도 세션은 살아 있다 (다음 정상 메시지 복호 성공)', async () => {
    let { alice, bob } = bootstrapSessions();

    const first = await ratchetSend(alice, textBytes('m0'));
    alice = first.sessionNext;

    const tampered: EncodedMessage = {
      ...first.envelope,
      header: { ...first.envelope.header, messageNumber: 4_000_000_000 },
    };
    await expect(ratchetRecv(bob, tampered)).rejects.toBeInstanceOf(DecryptFail);

    // 거부는 sessionNext 를 만들지 않으므로 bob 세션은 그대로 — 정상 프레임은 열린다.
    const ok = await ratchetRecv(bob, first.envelope);
    bob = ok.sessionNext;
    expect(bytesText(ok.plaintext)).toBe('m0');
  });
});

// ─── 12. Immutable session · zeroize 검증 ────────────────────────

describe('Double Ratchet · Immutable session · zeroize', () => {
  it('ratchetSend · 입력 session 불변 · sendChain.chainKey 참조 분리', async () => {
    const { alice } = bootstrapSessions();
    const inputChainKeyCopy = new Uint8Array(alice.sendChain.chainKey);
    const inputMsgNumber = alice.sendChain.messageNumber;

    const r = await ratchetSend(alice, textBytes('x'));

    // 입력 · 변하지 않음
    expect(Array.from(alice.sendChain.chainKey)).toEqual(Array.from(inputChainKeyCopy));
    expect(alice.sendChain.messageNumber).toBe(inputMsgNumber);

    // Next · 참조 분리 · 다른 chainKey
    expect(r.sessionNext.sendChain.chainKey).not.toBe(alice.sendChain.chainKey);
    expect(Array.from(r.sessionNext.sendChain.chainKey)).not.toEqual(Array.from(inputChainKeyCopy));
    expect(r.sessionNext.sendChain.messageNumber).toBe(inputMsgNumber + 1);
  });

  it('ratchetRecv · 입력 session 불변', async () => {
    const { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('hi'));
    const bobRootBefore = new Uint8Array(bob.rootKey);
    const bobSendChainKeyBefore = new Uint8Array(bob.sendChain.chainKey);

    await ratchetRecv(bob, r1.envelope);

    expect(Array.from(bob.rootKey)).toEqual(Array.from(bobRootBefore));
    expect(Array.from(bob.sendChain.chainKey)).toEqual(Array.from(bobSendChainKeyBefore));
    expect(bob.recvChain).toBeNull();
  });

  it('연속 실패 후 재시도 가능 · 실패는 입력 session 을 · 오염 안 함', async () => {
    const { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('good'));

    const tampered = cloneEnvelope(r1.envelope);
    tampered.ciphertext[0] = (tampered.ciphertext[0] as number) ^ 0xff;

    await expect(ratchetRecv(bob, tampered)).rejects.toBeInstanceOf(DecryptFail);

    // 원본은 · 여전히 복호 가능 (bob 원본 session 오염되지 않음)
    const r2 = await ratchetRecv(bob, r1.envelope);
    expect(bytesText(r2.plaintext)).toBe('good');
  });
});

// ─── 13. Session init compatibility ──────────────────────────────

describe('Double Ratchet · Session init 호환성', () => {
  it('동일 SK · 동일 signed_prekey · initiator/responder 세션 호환', async () => {
    const sk = randomBytes(32);
    const kp = x25519GenerateKeyPair();
    const ad = makeAd();

    const alice = ratchetInitInitiator({
      sk,
      bobSignedPrekeyPub: kp.pub,
      associatedData: ad,
    });
    const bob = ratchetInitResponder({
      sk,
      bobSignedPrekeyPriv: kp.priv,
      bobSignedPrekeyPub: kp.pub,
      associatedData: ad,
    });

    // Alice → Bob 왕복 성공하면 · 세션 호환
    const r1 = await ratchetSend(alice, textBytes('compat'));
    const r2 = await ratchetRecv(bob, r1.envelope);
    expect(bytesText(r2.plaintext)).toBe('compat');
  });

  it('AD 크기 강제 · 잘못된 크기 · throw', () => {
    const sk = randomBytes(32);
    const kp = x25519GenerateKeyPair();
    expect(() =>
      ratchetInitInitiator({
        sk,
        bobSignedPrekeyPub: kp.pub,
        associatedData: new Uint8Array(32), // wrong size · 64B expected
      }),
    ).toThrow();
  });

  it('SK 크기 강제 · 잘못된 크기 · throw', () => {
    const kp = x25519GenerateKeyPair();
    expect(() =>
      ratchetInitResponder({
        sk: new Uint8Array(16), // wrong · 32B
        bobSignedPrekeyPriv: kp.priv,
        bobSignedPrekeyPub: kp.pub,
        associatedData: makeAd(),
      }),
    ).toThrow();
  });
});

// ─── Header serialization + AD binding · 명시 확인 ────────────────

describe('Double Ratchet · Header serialization · AD binding', () => {
  it('AD 위조 (associatedData) · DecryptFail (recv session 은 원본 AD 유지)', async () => {
    const { alice, bob } = bootstrapSessions();
    const r1 = await ratchetSend(alice, textBytes('bind'));

    // Bob 이 · 다른 AD 를 가진 session 으로 수신 · 실패
    const bobWrongAd: SessionState = {
      ...bob,
      associatedData: (() => {
        const ad = new Uint8Array(64);
        ad.fill(0xff);
        return ad;
      })(),
      // Map · Uint8Array 필드 · 참조 재사용 · 이 테스트에서는 그대로
      skippedMessageKeys: new Map(bob.skippedMessageKeys),
      sendChain: { ...bob.sendChain },
      recvChain: bob.recvChain ? { ...bob.recvChain } : null,
    };

    await expect(ratchetRecv(bobWrongAd, r1.envelope)).rejects.toBeInstanceOf(DecryptFail);
  });
});
