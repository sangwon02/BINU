/**
 * X3DH · 라운드트립 · 서명 검증 · fail-closed · 세션 유일성 골든 테스트.
 * PROTOCOL_SPEC § 5 (Extended Triple Diffie-Hellman).
 *
 * ⚠ 검증 원리:
 *   Alice(initiator) 가 도출한 32B SK 와 · Bob(responder) 이 대칭 재계산한 32B SK 가
 *   바이트 일치해야 세션이 성립. 서명 위조 시 fail-closed 던진다.
 *
 * ⚠ Signal 공식 X3DH 테스트 벡터:
 *   libsignal 저장소의 X3DH 전용 테스트 벡터를 이 환경에서 접근할 수 없어서
 *   (libsignal 은 AGPLv3 · 우리 라이선스 스코프 밖 · Rust 내부 테스트라 별도 배포 없음)
 *   여기서는 자체 라운드트립 · 대칭성 · fail-closed 기반 테스트로 통과 기준을 잡는다.
 *   Signal 공식 벡터가 확보되면 · 이 파일에 별도 describe 추가 예정.
 */

import {
  ed25519GenerateKeyPair,
  ed25519PubToX25519,
  x25519GenerateKeyPair,
  x25519PubFromPriv,
} from '@/crypto/normal/primitives';
import {
  PreKeyBundle,
  X3dhError,
  signSignedPrekey,
  x3dhInitiate,
  x3dhRespond,
} from '@/crypto/normal/x3dh';

function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

interface BobKeys {
  identityPriv: Uint8Array; // Ed25519
  identityPub: Uint8Array; // Ed25519
  signedPrekeyPriv: Uint8Array; // X25519
  signedPrekeyPub: Uint8Array; // X25519
  signedPrekeySignature: Uint8Array; // Ed25519 sig
  oneTimePrekeyPriv: Uint8Array | null; // X25519
  oneTimePrekeyPub: Uint8Array | null;
  oneTimePrekeyId: number | null;
}

interface AliceKeys {
  identityPriv: Uint8Array;
  identityPub: Uint8Array;
}

function generateAlice(): AliceKeys {
  const id = ed25519GenerateKeyPair();
  return { identityPriv: id.priv, identityPub: id.pub };
}

function generateBob(opts: { withOneTimePrekey: boolean }): BobKeys {
  const id = ed25519GenerateKeyPair();
  const spk = x25519GenerateKeyPair();
  const sig = signSignedPrekey(id.priv, spk.pub);

  if (opts.withOneTimePrekey) {
    const otp = x25519GenerateKeyPair();
    return {
      identityPriv: id.priv,
      identityPub: id.pub,
      signedPrekeyPriv: spk.priv,
      signedPrekeyPub: spk.pub,
      signedPrekeySignature: sig,
      oneTimePrekeyPriv: otp.priv,
      oneTimePrekeyPub: otp.pub,
      oneTimePrekeyId: 42,
    };
  }
  return {
    identityPriv: id.priv,
    identityPub: id.pub,
    signedPrekeyPriv: spk.priv,
    signedPrekeyPub: spk.pub,
    signedPrekeySignature: sig,
    oneTimePrekeyPriv: null,
    oneTimePrekeyPub: null,
    oneTimePrekeyId: null,
  };
}

function bundleFromBob(bob: BobKeys): PreKeyBundle {
  return {
    userId: 'bob',
    identityPub: bob.identityPub,
    signedPrekeyPub: bob.signedPrekeyPub,
    signedPrekeySignature: bob.signedPrekeySignature,
    signedPrekeyTimestamp: 1_700_000_000,
    oneTimePrekeyPub: bob.oneTimePrekeyPub,
    oneTimePrekeyId: bob.oneTimePrekeyId,
  };
}

describe('X3DH · signSignedPrekey helper', () => {
  it('서명 · 64B · Bob identity 로 재검증 성공', async () => {
    const bob = generateBob({ withOneTimePrekey: true });
    expect(bob.signedPrekeySignature.length).toBe(64);

    // signSignedPrekey 의 계약: `0x05 || signed_prekey_pub` 을 서명함.
    // 라운드트립을 Initiate 검증으로 대신 확인 (throw 없이 통과 = 서명 valid).
    const alice = generateAlice();
    await expect(
      x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub),
    ).resolves.toBeDefined();
  });

  it('signSignedPrekey · 잘못된 priv 길이 → X3dhError', () => {
    const spk = x25519GenerateKeyPair();
    expect(() => signSignedPrekey(new Uint8Array(31), spk.pub)).toThrow(X3dhError);
  });

  it('signSignedPrekey · 잘못된 pub 길이 → X3dhError', () => {
    const id = ed25519GenerateKeyPair();
    expect(() => signSignedPrekey(id.priv, new Uint8Array(31))).toThrow(X3dhError);
  });
});

describe('X3DH · 라운드트립 · DH1-4 · with one-time prekey', () => {
  it('Alice · Bob · 동일 SK 도출 · 32B', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });

    const initResult = await x3dhInitiate(
      bundleFromBob(bob),
      alice.identityPriv,
      alice.identityPub,
    );

    expect(initResult.sharedSecret.length).toBe(32);
    expect(initResult.ekPub.length).toBe(32);
    expect(initResult.usedOneTimePrekeyId).toBe(42);

    const bobSk = await x3dhRespond({
      ekPub: initResult.ekPub,
      senderIdentityPub: alice.identityPub,
      usedOneTimePrekeyId: initResult.usedOneTimePrekeyId,
      bobIdentityPriv: bob.identityPriv,
      bobIdentityPub: bob.identityPub,
      bobSignedPrekeyPriv: bob.signedPrekeyPriv,
      bobOneTimePrekeyPriv: bob.oneTimePrekeyPriv,
    });

    expect(bobSk.length).toBe(32);
    expect(toHex(bobSk)).toBe(toHex(initResult.sharedSecret));
  });

  it('EK.pub · X25519 정합 · priv 로 재계산과 일치할 수 없음(priv 는 폐기됨) · 대신 32B 유효 pub 확인', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const initResult = await x3dhInitiate(
      bundleFromBob(bob),
      alice.identityPriv,
      alice.identityPub,
    );
    // ekPub 이 X25519 pub 크기 (32B) · non-zero
    expect(initResult.ekPub.length).toBe(32);
    expect(initResult.ekPub.some((b) => b !== 0)).toBe(true);
  });
});

describe('X3DH · 라운드트립 · WITHOUT one-time prekey (재고 소진)', () => {
  it('Alice · Bob · 동일 SK 도출 · DH4 생략', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: false });

    const initResult = await x3dhInitiate(
      bundleFromBob(bob),
      alice.identityPriv,
      alice.identityPub,
    );

    expect(initResult.usedOneTimePrekeyId).toBeNull();
    expect(initResult.sharedSecret.length).toBe(32);

    const bobSk = await x3dhRespond({
      ekPub: initResult.ekPub,
      senderIdentityPub: alice.identityPub,
      usedOneTimePrekeyId: null,
      bobIdentityPriv: bob.identityPriv,
      bobIdentityPub: bob.identityPub,
      bobSignedPrekeyPriv: bob.signedPrekeyPriv,
      bobOneTimePrekeyPriv: null,
    });

    expect(toHex(bobSk)).toBe(toHex(initResult.sharedSecret));
  });

  it('DH4 유무 · 서로 다른 SK · 도메인 분리 확인', async () => {
    const alice = generateAlice();
    const bobWith = generateBob({ withOneTimePrekey: true });
    const bobWithout: BobKeys = {
      ...bobWith,
      oneTimePrekeyPriv: null,
      oneTimePrekeyPub: null,
      oneTimePrekeyId: null,
    };

    // 동일 identity/spk 라도 · 한쪽은 OTP 포함 · 한쪽은 미포함 → 다른 ikm 길이 → 다른 SK
    const withSk = await x3dhInitiate(
      bundleFromBob(bobWith),
      alice.identityPriv,
      alice.identityPub,
    );
    const withoutSk = await x3dhInitiate(
      bundleFromBob(bobWithout),
      alice.identityPriv,
      alice.identityPub,
    );
    expect(toHex(withSk.sharedSecret)).not.toBe(toHex(withoutSk.sharedSecret));
  });
});

describe('X3DH · signed_prekey 서명 검증 (fail-closed)', () => {
  it('valid 서명 · Initiate 성공', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    await expect(
      x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub),
    ).resolves.toBeDefined();
  });

  it('tampered 서명 · X3dhSignatureInvalid throw', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const tampered = bundleFromBob(bob);
    // 서명 1B 뒤집기
    const badSig = new Uint8Array(tampered.signedPrekeySignature);
    badSig[0] = badSig[0] ^ 0x01;
    const badBundle: PreKeyBundle = {
      ...tampered,
      signedPrekeySignature: badSig,
    };

    try {
      await x3dhInitiate(badBundle, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhSignatureInvalid');
    }
  });

  it('다른 identity 로 서명된 spk · X3dhSignatureInvalid throw', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const attacker = ed25519GenerateKeyPair();

    // 공격자 priv 로 서명 · Bob identity 로 검증 → 실패해야 함
    const badSig = signSignedPrekey(attacker.priv, bob.signedPrekeyPub);
    const badBundle: PreKeyBundle = {
      ...bundleFromBob(bob),
      signedPrekeySignature: badSig,
    };

    try {
      await x3dhInitiate(badBundle, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhSignatureInvalid');
    }
  });

  it('signed_prekey_pub 변조 · 서명 검증 실패', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    // pub 만 다른 것으로 바꿔치기 · 서명은 그대로 → verify 실패
    const forgedSpk = x25519GenerateKeyPair();
    const badBundle: PreKeyBundle = {
      ...bundleFromBob(bob),
      signedPrekeyPub: forgedSpk.pub,
    };

    try {
      await x3dhInitiate(badBundle, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhSignatureInvalid');
    }
  });
});

describe('X3DH · 세션 유일성 · ephemeral randomness', () => {
  it('같은 identity+spk+otp bundle · 두 번 initiate → 서로 다른 EK · 서로 다른 SK', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });

    const session1 = await x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub);
    const session2 = await x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub);

    expect(toHex(session1.ekPub)).not.toBe(toHex(session2.ekPub));
    expect(toHex(session1.sharedSecret)).not.toBe(toHex(session2.sharedSecret));
  });

  it('다른 Alice identity · 같은 Bob bundle → 다른 SK (identity 반영)', async () => {
    const aliceA = generateAlice();
    const aliceB = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });

    // 동일 bundle · 다른 Alice · ekPub 랜덤 다를 수 있으나 · 확실히 DH1 이 다름 → 다른 SK
    const sA = await x3dhInitiate(bundleFromBob(bob), aliceA.identityPriv, aliceA.identityPub);
    const sB = await x3dhInitiate(bundleFromBob(bob), aliceB.identityPriv, aliceB.identityPub);
    expect(toHex(sA.sharedSecret)).not.toBe(toHex(sB.sharedSecret));
  });
});

describe('X3DH · 입력 소유권 · bundle 은 mutate 하지 않음', () => {
  it('bundle 필드 바이트 · initiate 전후 · 불변', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const bundle = bundleFromBob(bob);

    const identityPubBefore = new Uint8Array(bundle.identityPub);
    const spkPubBefore = new Uint8Array(bundle.signedPrekeyPub);
    const sigBefore = new Uint8Array(bundle.signedPrekeySignature);
    const otpPubBefore = new Uint8Array(bundle.oneTimePrekeyPub!);

    await x3dhInitiate(bundle, alice.identityPriv, alice.identityPub);

    expect(toHex(bundle.identityPub)).toBe(toHex(identityPubBefore));
    expect(toHex(bundle.signedPrekeyPub)).toBe(toHex(spkPubBefore));
    expect(toHex(bundle.signedPrekeySignature)).toBe(toHex(sigBefore));
    expect(toHex(bundle.oneTimePrekeyPub!)).toBe(toHex(otpPubBefore));
  });

  it('Alice identity priv · initiate 전후 · 불변 (caller 소유)', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const privBefore = new Uint8Array(alice.identityPriv);

    await x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub);
    expect(toHex(alice.identityPriv)).toBe(toHex(privBefore));
  });

  it('Bob priv 재료 · respond 전후 · 불변 (caller 소유)', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });

    const init = await x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub);

    const bobIdPrivBefore = new Uint8Array(bob.identityPriv);
    const bobSpkPrivBefore = new Uint8Array(bob.signedPrekeyPriv);
    const bobOtpPrivBefore = new Uint8Array(bob.oneTimePrekeyPriv!);

    await x3dhRespond({
      ekPub: init.ekPub,
      senderIdentityPub: alice.identityPub,
      usedOneTimePrekeyId: init.usedOneTimePrekeyId,
      bobIdentityPriv: bob.identityPriv,
      bobIdentityPub: bob.identityPub,
      bobSignedPrekeyPriv: bob.signedPrekeyPriv,
      bobOneTimePrekeyPriv: bob.oneTimePrekeyPriv,
    });

    expect(toHex(bob.identityPriv)).toBe(toHex(bobIdPrivBefore));
    expect(toHex(bob.signedPrekeyPriv)).toBe(toHex(bobSpkPrivBefore));
    expect(toHex(bob.oneTimePrekeyPriv!)).toBe(toHex(bobOtpPrivBefore));
  });
});

describe('X3DH · 입력 형태 검증 (X3dhInvalidBundle)', () => {
  it('identityPub 길이 오류 → X3dhInvalidBundle', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const bad: PreKeyBundle = {
      ...bundleFromBob(bob),
      identityPub: new Uint8Array(31),
    };
    try {
      await x3dhInitiate(bad, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhInvalidBundle');
    }
  });

  it('signedPrekeyPub 길이 오류 → X3dhInvalidBundle', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const bad: PreKeyBundle = {
      ...bundleFromBob(bob),
      signedPrekeyPub: new Uint8Array(31),
    };
    try {
      await x3dhInitiate(bad, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhInvalidBundle');
    }
  });

  it('signedPrekeySignature 길이 오류 → X3dhInvalidBundle', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const bad: PreKeyBundle = {
      ...bundleFromBob(bob),
      signedPrekeySignature: new Uint8Array(63),
    };
    try {
      await x3dhInitiate(bad, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhInvalidBundle');
    }
  });

  it('OTP pub/id 짝 불일치 → X3dhInvalidBundle', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const bad: PreKeyBundle = {
      ...bundleFromBob(bob),
      oneTimePrekeyPub: bob.oneTimePrekeyPub,
      oneTimePrekeyId: null, // id 만 null
    };
    try {
      await x3dhInitiate(bad, alice.identityPriv, alice.identityPub);
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhInvalidBundle');
    }
  });

  it('Respond · OTP priv/id 짝 불일치 → X3dhInvalidBundle', async () => {
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const init = await x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub);

    try {
      await x3dhRespond({
        ekPub: init.ekPub,
        senderIdentityPub: alice.identityPub,
        usedOneTimePrekeyId: 42, // id 는 있는데
        bobIdentityPriv: bob.identityPriv,
        bobIdentityPub: bob.identityPub,
        bobSignedPrekeyPriv: bob.signedPrekeyPriv,
        bobOneTimePrekeyPriv: null, // priv 는 없음 · 불일치
      });
      fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(X3dhError);
      expect((e as X3dhError).kind).toBe('X3dhInvalidBundle');
    }
  });
});

describe('X3DH · 대칭성 재확인 · Bob 재계산 순서 검증', () => {
  it('Alice DH1 (identity_x × spk_pub) == Bob DH1 (spk_priv × identity_x_pub)', async () => {
    // 라운드트립이 이미 이걸 검증하지만 · 명시적으로 한 번 더 확인.
    const alice = generateAlice();
    const bob = generateBob({ withOneTimePrekey: true });
    const init = await x3dhInitiate(bundleFromBob(bob), alice.identityPriv, alice.identityPub);
    const bobSk = await x3dhRespond({
      ekPub: init.ekPub,
      senderIdentityPub: alice.identityPub,
      usedOneTimePrekeyId: init.usedOneTimePrekeyId,
      bobIdentityPriv: bob.identityPriv,
      bobIdentityPub: bob.identityPub,
      bobSignedPrekeyPriv: bob.signedPrekeyPriv,
      bobOneTimePrekeyPriv: bob.oneTimePrekeyPriv,
    });
    expect(toHex(bobSk)).toBe(toHex(init.sharedSecret));
  });

  it('Bob spk pub · X25519 정합 · priv 로 재계산과 일치 (샘플 sanity)', () => {
    const bob = generateBob({ withOneTimePrekey: true });
    expect(toHex(x25519PubFromPriv(bob.signedPrekeyPriv))).toBe(toHex(bob.signedPrekeyPub));
  });

  it('ed25519PubToX25519(Bob identity_pub) · X3DH DH2 재료 정합', () => {
    const bob = generateBob({ withOneTimePrekey: true });
    const converted = ed25519PubToX25519(bob.identityPub);
    expect(converted.length).toBe(32);
  });
});
