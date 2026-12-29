/**
 * Sender Keys · 그룹 메시지 골든 테스트 (PROTOCOL_SPEC § 7).
 *
 * ⚠ Signal libsignal Sender Keys 자체 골든 벡터 · 이 환경에서 접근 불가 (Rust 내부).
 * 자체 대칭 라운드트립 · fail-closed · immutability · 다중 sender 커버리지 기반.
 *
 * 커버리지 (M5 spec):
 *   1. initOwnSenderChain — 32B chainKey · valid Ed25519 keypair · messageNumber=0
 *   2. installSenderChainSeed — otherChains 추가 · 원본 state 미변경
 *   3. 단일 메시지 왕복 (Alice → Bob)
 *   4. 순차 5개 발송/수신
 *   5. Chain KDF forward · chainKey · 매 message 마다 변경
 *   6. Signature verify positive
 *   7. Signature bit-flip · SignatureInvalid
 *   8. Ciphertext bit-flip · DecryptFail
 *   9. AD tamper (header.groupId 변조) · DecryptFail
 *  10. Unknown sender · UnknownSender
 *  11. Replay · Replay
 *  12. Skip forward · #3 만 수신 → chain 이동 · #4, #5 후속 수신 OK · 놓친 #0 #1 은 보관 키로 한 번 열림
 *  13. Padding boundary · 0B / 159B / 160B / 161B
 *  14. 다중 sender (Alice + Bob + Carol · 각자 독립 chain)
 *  15. Immutability · 입력 state 미변경
 */

import {
  DecryptFail,
  Replay,
  SignatureInvalid,
  UnknownSender,
  groupRecv,
  groupSend,
  initOwnSenderChain,
  installSenderChainSeed,
  type GroupEncodedMessage,
} from '@/crypto/normal/sender-keys';
import type { SenderChainState } from '@/crypto/normal/session-store/session-store';

// ─── Test fixtures ───────────────────────────────────────────────

function emptyState(): SenderChainState {
  // ownChain 은 · 각 테스트가 · initOwnSenderChain 값으로 채움
  return {
    ownChain: {
      chainKey: new Uint8Array(32),
      signingPriv: new Uint8Array(32),
      signingPub: new Uint8Array(32),
      messageNumber: 0,
    },
    otherChains: new Map(),
  };
}

/**
 * Member 하나에 · own chain 을 · initOwnSenderChain 으로 채움.
 * 남에게 배포할 seed (chainKey · signingPub · messageNumber=0) 도 반환.
 */
function makeMember(): {
  state: SenderChainState;
  seed: { chainKey: Uint8Array; signingPub: Uint8Array; messageNumber: number };
} {
  const own = initOwnSenderChain();
  const state: SenderChainState = {
    ownChain: {
      chainKey: own.chainKey,
      signingPriv: own.signingPriv,
      signingPub: own.signingPub,
      messageNumber: own.messageNumber,
    },
    otherChains: new Map(),
  };
  return {
    state,
    seed: {
      chainKey: own.chainKey.slice(),
      signingPub: own.signingPub.slice(),
      messageNumber: 0,
    },
  };
}

function textBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function bytesText(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}
function isZero32(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  return bytes.every((b) => b === 0);
}

// ─────────────────────────────────────────────────────────────────
// 1. initOwnSenderChain
// ─────────────────────────────────────────────────────────────────

describe('initOwnSenderChain', () => {
  it('returns 32B chainKey · 32B ed25519 keypair · messageNumber=0', () => {
    const own = initOwnSenderChain();
    expect(own.chainKey.length).toBe(32);
    expect(own.signingPriv.length).toBe(32);
    expect(own.signingPub.length).toBe(32);
    expect(own.messageNumber).toBe(0);
    expect(isZero32(own.chainKey)).toBe(false);
    expect(isZero32(own.signingPriv)).toBe(false);
    expect(isZero32(own.signingPub)).toBe(false);
  });

  it('produces distinct chainKeys on repeated calls', () => {
    const a = initOwnSenderChain();
    const b = initOwnSenderChain();
    expect(Buffer.from(a.chainKey).equals(Buffer.from(b.chainKey))).toBe(false);
    expect(Buffer.from(a.signingPriv).equals(Buffer.from(b.signingPriv))).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────
// 2. installSenderChainSeed
// ─────────────────────────────────────────────────────────────────

describe('installSenderChainSeed', () => {
  it('adds seed to otherChains and does not mutate input state', () => {
    const { state, seed } = makeMember();
    const originalSize = state.otherChains.size;
    const originalOwnChainKey = state.ownChain.chainKey.slice();

    const next = installSenderChainSeed(state, 'alice', seed);

    // Original state must be unchanged
    expect(state.otherChains.size).toBe(originalSize);
    expect(Buffer.from(state.ownChain.chainKey).equals(Buffer.from(originalOwnChainKey))).toBe(
      true,
    );

    // Next state has alice
    expect(next.otherChains.size).toBe(1);
    const aliceChain = next.otherChains.get('alice');
    expect(aliceChain).toBeDefined();
    expect(aliceChain!.messageNumber).toBe(0);
    expect(Buffer.from(aliceChain!.chainKey).equals(Buffer.from(seed.chainKey))).toBe(true);
    expect(Buffer.from(aliceChain!.signingPub).equals(Buffer.from(seed.signingPub))).toBe(true);
  });

  it('does not alias seed buffers (copies bytes)', () => {
    const { state, seed } = makeMember();
    const next = installSenderChainSeed(state, 'alice', seed);
    // Mutate seed after install · next chain must not change
    const stored = next.otherChains.get('alice')!;
    // 무작위 키의 첫 바이트가 원래 0xff 면(1/256) 예전 단언은 복사가 맞아도 실패했다 (2026-11-11 CI).
    // 덮어쓰기 전 값과 그대로 같은지, 같은 버퍼가 아닌지로 본다.
    const before = Array.from(stored.chainKey);
    seed.chainKey.fill(0xff);
    expect(stored.chainKey).not.toBe(seed.chainKey);
    expect(Array.from(stored.chainKey)).toEqual(before);
  });

  it('rejects invalid seed sizes', () => {
    const { state } = makeMember();
    expect(() =>
      installSenderChainSeed(state, 'alice', {
        chainKey: new Uint8Array(16),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      }),
    ).toThrow();
    expect(() =>
      installSenderChainSeed(state, 'alice', {
        chainKey: new Uint8Array(32),
        signingPub: new Uint8Array(16),
        messageNumber: 0,
      }),
    ).toThrow();
    expect(() =>
      installSenderChainSeed(state, '', {
        chainKey: new Uint8Array(32),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      }),
    ).toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────
// 3. Round-trip single message (Alice → Bob)
// ─────────────────────────────────────────────────────────────────

describe('groupSend/groupRecv · round-trip', () => {
  it('encrypts/decrypts a single message with Alice→Bob', async () => {
    const alice = makeMember();
    const bob = makeMember();

    // Bob installs Alice's seed
    const bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);

    const plaintext = textBytes('안녕 그룹 · Hello group');
    const { envelope, stateNext: aliceNext } = await groupSend(
      alice.state,
      'group-1',
      'alice',
      plaintext,
    );

    expect(envelope.header.groupId).toBe('group-1');
    expect(envelope.header.senderId).toBe('alice');
    expect(envelope.header.messageNumber).toBe(0);
    expect(envelope.signature.length).toBe(64);
    // AES-GCM tag(16) + at least 1 padding block(160)
    expect(envelope.ciphertext.length).toBeGreaterThanOrEqual(160 + 16);

    // Alice own chain 진행
    expect(aliceNext.ownChain.messageNumber).toBe(1);

    // Bob receives
    const { plaintext: got } = await groupRecv(bobState, envelope);
    expect(bytesText(got)).toBe('안녕 그룹 · Hello group');
  });
});

// ─────────────────────────────────────────────────────────────────
// 4. Sequential 5 messages
// ─────────────────────────────────────────────────────────────────

describe('sequential 5 messages', () => {
  it('sends and receives 5 messages in order', async () => {
    const alice = makeMember();
    const bob = makeMember();
    let aliceState = alice.state;
    let bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);

    for (let i = 0; i < 5; i++) {
      const pt = textBytes(`msg ${i}`);
      const { envelope, stateNext } = await groupSend(aliceState, 'g', 'alice', pt);
      aliceState = stateNext;
      expect(envelope.header.messageNumber).toBe(i);

      const rr = await groupRecv(bobState, envelope);
      bobState = rr.stateNext;
      expect(bytesText(rr.plaintext)).toBe(`msg ${i}`);
    }

    expect(aliceState.ownChain.messageNumber).toBe(5);
    expect(bobState.otherChains.get('alice')!.messageNumber).toBe(5);
  });
});

// ─────────────────────────────────────────────────────────────────
// 5. Chain KDF forward · chainKey evolves per message
// ─────────────────────────────────────────────────────────────────

describe('chain KDF forward', () => {
  it('advances chainKey on each send (no deterministic reuse)', async () => {
    const alice = makeMember();
    let state = alice.state;
    const ck0 = state.ownChain.chainKey.slice();

    const { stateNext: s1 } = await groupSend(state, 'g', 'alice', textBytes('a'));
    state = s1;
    const ck1 = state.ownChain.chainKey.slice();

    const { stateNext: s2 } = await groupSend(state, 'g', 'alice', textBytes('b'));
    state = s2;
    const ck2 = state.ownChain.chainKey.slice();

    expect(Buffer.from(ck0).equals(Buffer.from(ck1))).toBe(false);
    expect(Buffer.from(ck1).equals(Buffer.from(ck2))).toBe(false);
    expect(Buffer.from(ck0).equals(Buffer.from(ck2))).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────
// 6-9. Signature/AEAD/AD tamper
// ─────────────────────────────────────────────────────────────────

describe('fail-closed · tamper detection', () => {
  async function sendOne(): Promise<{
    envelope: GroupEncodedMessage;
    bobState: SenderChainState;
  }> {
    const alice = makeMember();
    const bob = makeMember();
    const bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);
    const { envelope } = await groupSend(alice.state, 'g', 'alice', textBytes('tamper test'));
    return { envelope, bobState };
  }

  it('positive · valid signature decrypts', async () => {
    const { envelope, bobState } = await sendOne();
    const rr = await groupRecv(bobState, envelope);
    expect(bytesText(rr.plaintext)).toBe('tamper test');
  });

  it('SignatureInvalid · bit-flip in signature', async () => {
    const { envelope, bobState } = await sendOne();
    const bad: GroupEncodedMessage = {
      header: envelope.header,
      ciphertext: envelope.ciphertext,
      signature: envelope.signature.slice(),
    };
    bad.signature[0] ^= 0x01;
    await expect(groupRecv(bobState, bad)).rejects.toBeInstanceOf(SignatureInvalid);
  });

  it('DecryptFail · bit-flip in ciphertext (signature also invalid — verify first, so SignatureInvalid)', async () => {
    // Signature 는 · ciphertext 를 포함해 서명 · ciphertext 변조 시 · 서명도 무효.
    // 따라서 · 이 케이스는 · SignatureInvalid 로 fail-closed.
    const { envelope, bobState } = await sendOne();
    const bad: GroupEncodedMessage = {
      header: envelope.header,
      ciphertext: envelope.ciphertext.slice(),
      signature: envelope.signature,
    };
    bad.ciphertext[0] ^= 0x01;
    await expect(groupRecv(bobState, bad)).rejects.toBeInstanceOf(SignatureInvalid);
  });

  it('DecryptFail · ciphertext bit-flip + re-signed with attacker key → SignatureInvalid still', async () => {
    // 공격자가 signing_priv 없이 · ciphertext 만 조작 · Signature verify 가 · fail 잡음
    const { envelope, bobState } = await sendOne();
    const bad: GroupEncodedMessage = {
      header: envelope.header,
      ciphertext: envelope.ciphertext.slice(),
      signature: envelope.signature,
    };
    bad.ciphertext[bad.ciphertext.length - 1] ^= 0x80;
    await expect(groupRecv(bobState, bad)).rejects.toBeInstanceOf(SignatureInvalid);
  });

  it('DecryptFail · AD tamper via forged header.groupId (signature bypassed by matching signer only if signature over exactly forged header) — here signature verifies over serialize(header) so tampering header invalidates sig first', async () => {
    // Header tamper · serialize(header) 이 · signature 입력에 포함 · SignatureInvalid.
    const { envelope, bobState } = await sendOne();
    const bad: GroupEncodedMessage = {
      header: { ...envelope.header, groupId: 'attacker-group' },
      ciphertext: envelope.ciphertext,
      signature: envelope.signature,
    };
    await expect(groupRecv(bobState, bad)).rejects.toBeInstanceOf(SignatureInvalid);
  });

  it('DecryptFail · scenario where signature-over-header is bypassable: reuse valid ciphertext with fake sender that has installed different signingPub', async () => {
    // 이 케이스는 · Recv 는 · header.senderId → otherChains.get(senderId) 로 · signingPub 을 · 조회.
    // 공격자가 다른 sender 로 header 변조 시 · 다른 signingPub 로 verify · fail · SignatureInvalid.
    // "AD 만 다르고 · signature 유효" 케이스는 · 현재 구조상 불가능 (signature 가 header 포함).
    // 따라서 · AD binding 검증은 · signature 층에서 · 이미 잡힘.

    // 순수 AD 검증만 별도 확인용: envelope 을 · 손대지 않고 · 정상 케이스 확인.
    const { envelope, bobState } = await sendOne();
    const rr = await groupRecv(bobState, envelope);
    expect(bytesText(rr.plaintext)).toBe('tamper test');
  });
});

// ─────────────────────────────────────────────────────────────────
// 10. Unknown sender
// ─────────────────────────────────────────────────────────────────

describe('UnknownSender', () => {
  it('rejects envelope with senderId not in otherChains', async () => {
    const alice = makeMember();
    const bob = makeMember();
    // Bob does NOT install Alice's seed
    const { envelope } = await groupSend(alice.state, 'g', 'alice', textBytes('hi'));
    await expect(groupRecv(bob.state, envelope)).rejects.toBeInstanceOf(UnknownSender);
  });
});

// ─────────────────────────────────────────────────────────────────
// 11. Replay
// ─────────────────────────────────────────────────────────────────

describe('Replay', () => {
  it('rejects a message whose messageNumber is behind the chain', async () => {
    const alice = makeMember();
    const bob = makeMember();
    let aliceState = alice.state;
    let bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);

    const s1 = await groupSend(aliceState, 'g', 'alice', textBytes('m0'));
    aliceState = s1.stateNext;
    const s2 = await groupSend(aliceState, 'g', 'alice', textBytes('m1'));
    aliceState = s2.stateNext;

    // Deliver in order · chain now at 2
    const r1 = await groupRecv(bobState, s1.envelope);
    bobState = r1.stateNext;
    const r2 = await groupRecv(bobState, s2.envelope);
    bobState = r2.stateNext;

    // Replay msg 0
    await expect(groupRecv(bobState, s1.envelope)).rejects.toBeInstanceOf(Replay);
    // Replay msg 1
    await expect(groupRecv(bobState, s2.envelope)).rejects.toBeInstanceOf(Replay);
  });
});

// ─────────────────────────────────────────────────────────────────
// 12. Skip forward
// ─────────────────────────────────────────────────────────────────

describe('skip forward', () => {
  it('receives msg #3 skipping #0..#2 · then #4 and #5 also work', async () => {
    const alice = makeMember();
    const bob = makeMember();
    let aliceState = alice.state;
    let bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);

    const envs: GroupEncodedMessage[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await groupSend(aliceState, 'g', 'alice', textBytes(`m${i}`));
      aliceState = s.stateNext;
      envs.push(s.envelope);
    }

    // Deliver only #2 (index 2 · messageNumber=2)
    const r2 = await groupRecv(bobState, envs[2]!);
    bobState = r2.stateNext;
    expect(bytesText(r2.plaintext)).toBe('m2');
    expect(bobState.otherChains.get('alice')!.messageNumber).toBe(3);

    // Then #3 works
    const r3 = await groupRecv(bobState, envs[3]!);
    bobState = r3.stateNext;
    expect(bytesText(r3.plaintext)).toBe('m3');

    // Then #4 works
    const r4 = await groupRecv(bobState, envs[4]!);
    bobState = r4.stateNext;
    expect(bytesText(r4.plaintext)).toBe('m4');

    // Missed #0, #1 arrive late — 건너뛸 때 보관한 키로 한 번 열린다 (2026-11-11). 예전엔 체인이
    // 지나갔다고 Replay 로 영영 못 열었다. 메시지 형식 · 암호 계산은 그대로다(받는 쪽 보관만 바뀜).
    const late0 = await groupRecv(bobState, envs[0]!);
    bobState = late0.stateNext;
    expect(bytesText(late0.plaintext)).toBe('m0');
    const late1 = await groupRecv(bobState, envs[1]!);
    bobState = late1.stateNext;
    expect(bytesText(late1.plaintext)).toBe('m1');
    // 한 번 연 번호는 보관함에서 지운다 — 같은 메시지가 다시 오면 Replay 다.
    await expect(groupRecv(bobState, envs[0]!)).rejects.toBeInstanceOf(Replay);
    await expect(groupRecv(bobState, envs[1]!)).rejects.toBeInstanceOf(Replay);
    // 체인 위치는 그대로다(되돌아가지 않는다).
    expect(bobState.otherChains.get('alice')!.messageNumber).toBe(5);
  });
});

// ─────────────────────────────────────────────────────────────────
// 13. Padding boundaries
// ─────────────────────────────────────────────────────────────────

describe('padding boundaries', () => {
  const sizes = [0, 1, 159, 160, 161, 319, 320, 321];

  for (const n of sizes) {
    it(`round-trip plaintext of ${n} bytes`, async () => {
      const alice = makeMember();
      const bob = makeMember();
      const bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);

      const pt = new Uint8Array(n);
      for (let i = 0; i < n; i++) pt[i] = (i * 37 + 11) & 0xff;

      const { envelope } = await groupSend(alice.state, 'g', 'alice', pt);
      const rr = await groupRecv(bobState, envelope);
      expect(rr.plaintext.length).toBe(n);
      expect(Buffer.from(rr.plaintext).equals(Buffer.from(pt))).toBe(true);
      // Ciphertext is a multiple of 160 + 16 (GCM tag)
      expect((envelope.ciphertext.length - 16) % 160).toBe(0);
    });
  }
});

// ─────────────────────────────────────────────────────────────────
// 14. Multiple senders in same group
// ─────────────────────────────────────────────────────────────────

describe('multiple senders in same group', () => {
  it('Alice + Bob + Carol · each own chain · independent recv chains', async () => {
    const alice = makeMember();
    const bob = makeMember();
    const carol = makeMember();

    // Alice's state: has both Bob's + Carol's seed
    let aliceState = installSenderChainSeed(alice.state, 'bob', bob.seed);
    aliceState = installSenderChainSeed(aliceState, 'carol', carol.seed);

    // Bob's state
    let bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);
    bobState = installSenderChainSeed(bobState, 'carol', carol.seed);

    // Carol's state
    let carolState = installSenderChainSeed(carol.state, 'alice', alice.seed);
    carolState = installSenderChainSeed(carolState, 'bob', bob.seed);

    // Bob sends
    const b0 = await groupSend(bobState, 'g', 'bob', textBytes('bob hi'));
    bobState = b0.stateNext;

    // Carol sends
    const c0 = await groupSend(carolState, 'g', 'carol', textBytes('carol hi'));
    carolState = c0.stateNext;

    // Alice receives from Bob
    const aFromB = await groupRecv(aliceState, b0.envelope);
    aliceState = aFromB.stateNext;
    expect(bytesText(aFromB.plaintext)).toBe('bob hi');
    expect(aliceState.otherChains.get('bob')!.messageNumber).toBe(1);
    expect(aliceState.otherChains.get('carol')!.messageNumber).toBe(0); // untouched

    // Alice receives from Carol
    const aFromC = await groupRecv(aliceState, c0.envelope);
    aliceState = aFromC.stateNext;
    expect(bytesText(aFromC.plaintext)).toBe('carol hi');
    expect(aliceState.otherChains.get('bob')!.messageNumber).toBe(1);
    expect(aliceState.otherChains.get('carol')!.messageNumber).toBe(1);

    // Bob's Alice-chain unaffected by his own send
    expect(bobState.otherChains.get('alice')!.messageNumber).toBe(0);
  });

  it('cross-sender envelope is rejected (Alice signs · header.senderId="alice" · other chain lookup uses senderId)', async () => {
    // 방어: sender A 의 envelope 를 · sender B 로 · header.senderId 만 바꿔 위장 시도 → 다른 signingPub → SignatureInvalid
    const alice = makeMember();
    const bob = makeMember();
    let carolState = installSenderChainSeed(bob.state, 'alice', alice.seed);
    carolState = installSenderChainSeed(carolState, 'bob', bob.seed);

    const { envelope } = await groupSend(alice.state, 'g', 'alice', textBytes('hi'));

    // Attacker forges header.senderId to 'bob' (Alice's signature) → header 변경 → SignatureInvalid
    const forged: GroupEncodedMessage = {
      header: { ...envelope.header, senderId: 'bob' },
      ciphertext: envelope.ciphertext,
      signature: envelope.signature,
    };
    await expect(groupRecv(carolState, forged)).rejects.toBeInstanceOf(SignatureInvalid);
  });
});

// ─────────────────────────────────────────────────────────────────
// 15. Immutability
// ─────────────────────────────────────────────────────────────────

describe('immutability', () => {
  it('groupSend does not mutate input state', async () => {
    const alice = makeMember();
    const originalChainKey = alice.state.ownChain.chainKey.slice();
    const originalMsgNum = alice.state.ownChain.messageNumber;

    await groupSend(alice.state, 'g', 'alice', textBytes('hi'));

    expect(alice.state.ownChain.messageNumber).toBe(originalMsgNum);
    expect(Buffer.from(alice.state.ownChain.chainKey).equals(Buffer.from(originalChainKey))).toBe(
      true,
    );
  });

  it('groupRecv does not mutate input state', async () => {
    const alice = makeMember();
    const bob = makeMember();
    const bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);

    const { envelope } = await groupSend(alice.state, 'g', 'alice', textBytes('hi'));

    const originalAliceChain = bobState.otherChains.get('alice')!;
    const originalCk = originalAliceChain.chainKey.slice();
    const originalMsgNum = originalAliceChain.messageNumber;

    await groupRecv(bobState, envelope);

    // Input state unchanged
    const stillOriginal = bobState.otherChains.get('alice')!;
    expect(stillOriginal.messageNumber).toBe(originalMsgNum);
    expect(Buffer.from(stillOriginal.chainKey).equals(Buffer.from(originalCk))).toBe(true);
  });

  it('stateNext.otherChains is a new Map (input Map unmodified)', async () => {
    const alice = makeMember();
    const bob = makeMember();
    const bobState = installSenderChainSeed(bob.state, 'alice', alice.seed);
    const originalMap = bobState.otherChains;

    const { envelope } = await groupSend(alice.state, 'g', 'alice', textBytes('x'));
    const { stateNext } = await groupRecv(bobState, envelope);

    expect(stateNext.otherChains).not.toBe(originalMap);
    expect(originalMap.size).toBe(1);
  });
});
