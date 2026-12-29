/**
 * Identity providers · Phase 1 (PROTOCOL_SPEC § 3)
 *
 * 대상:
 *  - MockIdentityKeyProvider · generate · fromExisting · sign · dh · clear
 *  - createKeystoreIdentityProvider · Jest 환경 자동 fallback
 *  - NativeIdentityKeyProvider.isAvailable() · Jest 하 false
 *
 * 실기기 Keystore/Keychain 라운드트립은 · on-device 수동 QA (out of scope).
 */

import {
  createKeystoreIdentityProvider,
  MockIdentityKeyProvider,
  NativeIdentityKeyProvider,
} from '@/crypto/normal/identity';
import {
  ed25519GenerateKeyPair,
  ed25519PubFromPriv,
  ed25519Verify,
  ed25519PrivToX25519,
  ed25519PubToX25519,
  x25519Dh,
} from '@/crypto/normal/primitives';

describe('MockIdentityKeyProvider', () => {
  it('generate() · 새 Ed25519 키쌍 · pub 은 32B · sign 결과 verify 통과', async () => {
    const p = await MockIdentityKeyProvider.generate();
    const pub = await p.identityPub();
    expect(pub.length).toBe(32);

    const msg = new TextEncoder().encode('hello identity');
    const sig = await p.sign(msg);
    expect(sig.length).toBe(64);
    expect(ed25519Verify(pub, msg, sig)).toBe(true);
  });

  it('fromExisting() · 외부 priv 로드 · pub 재계산 · 벡터 일치', async () => {
    const { priv, pub } = ed25519GenerateKeyPair();
    const p = await MockIdentityKeyProvider.fromExisting(priv);
    const loadedPub = await p.identityPub();
    // 방어적 복사여야 함 (참조 동일성 X · 바이트 동일성 O).
    expect(loadedPub).not.toBe(pub);
    expect(Array.from(loadedPub)).toEqual(Array.from(pub));
    // 명시적 pub 전달도 지원.
    const p2 = await MockIdentityKeyProvider.fromExisting(priv, pub);
    expect(Array.from(await p2.identityPub())).toEqual(Array.from(pub));
  });

  it('fromExisting() · priv 길이 잘못 · throw', async () => {
    await expect(MockIdentityKeyProvider.fromExisting(new Uint8Array(31))).rejects.toThrow(
      /must be 32B/,
    );
  });

  it('identityPub() · pub 은 방어적 복사 · 수정해도 다음 호출 영향 없음', async () => {
    const p = await MockIdentityKeyProvider.generate();
    const first = await p.identityPub();
    first.fill(0xff);
    const second = await p.identityPub();
    expect(second.some((b) => b !== 0xff)).toBe(true);
  });

  it('dh() · Alice · Bob 대칭 · 같은 shared secret 도출', async () => {
    const aliceEd = ed25519GenerateKeyPair();
    const bobEd = ed25519GenerateKeyPair();
    const alice = await MockIdentityKeyProvider.fromExisting(aliceEd.priv, aliceEd.pub);
    const bob = await MockIdentityKeyProvider.fromExisting(bobEd.priv, bobEd.pub);

    // Alice 는 identity_priv 로 · Bob 의 X25519(id_pub) 와 DH.
    const bobXpub = ed25519PubToX25519(bobEd.pub);
    const sharedA = await alice.dh(bobXpub);

    // Bob 도 대칭적으로.
    const aliceXpub = ed25519PubToX25519(aliceEd.pub);
    const sharedB = await bob.dh(aliceXpub);

    expect(sharedA.length).toBe(32);
    expect(Array.from(sharedA)).toEqual(Array.from(sharedB));
  });

  it('dh() · peerPub 32B 아니면 · throw', async () => {
    const p = await MockIdentityKeyProvider.generate();
    await expect(p.dh(new Uint8Array(31))).rejects.toThrow(/must be 32B/);
  });

  it('dh() · X3DH 규격과 · 바이트 일치 (raw x25519(priv_x, peer_x))', async () => {
    const aliceEd = ed25519GenerateKeyPair();
    const bobEd = ed25519GenerateKeyPair();
    const alice = await MockIdentityKeyProvider.fromExisting(aliceEd.priv, aliceEd.pub);

    const bobXpub = ed25519PubToX25519(bobEd.pub);
    const sharedFromProvider = await alice.dh(bobXpub);

    // 규격대로 · 수동 재계산.
    const aliceXpriv = ed25519PrivToX25519(aliceEd.priv);
    const sharedExpected = x25519Dh(aliceXpriv, bobXpub);
    aliceXpriv.fill(0);

    expect(Array.from(sharedFromProvider)).toEqual(Array.from(sharedExpected));
  });

  it('sign() · clear 이후 · 재호출 시 명확한 에러', async () => {
    const p = await MockIdentityKeyProvider.generate();
    await p.clear();
    await expect(p.sign(new Uint8Array([1, 2, 3]))).rejects.toThrow(/cleared/);
    await expect(p.dh(new Uint8Array(32))).rejects.toThrow(/cleared/);
    await expect(p.identityPub()).rejects.toThrow(/cleared/);
  });

  it('clear() · priv 은 zeroize · pub 은 null (사후 identityPub reject)', async () => {
    // 관측 가능한 계약: clear 후 · sign 요청 시 실패 · 이는 priv 를 잃었음을 의미.
    const { priv, pub } = ed25519GenerateKeyPair();
    const p = await MockIdentityKeyProvider.fromExisting(priv, pub);
    await p.clear();
    await expect(p.sign(new Uint8Array(1))).rejects.toThrow();
    // 재호출 · idempotent (throw 안 함).
    await expect(p.clear()).resolves.toBeUndefined();
  });

  it('generate() · 두 번 호출 · 서로 다른 키쌍', async () => {
    const a = await MockIdentityKeyProvider.generate();
    const b = await MockIdentityKeyProvider.generate();
    const pa = await a.identityPub();
    const pb = await b.identityPub();
    expect(Array.from(pa)).not.toEqual(Array.from(pb));
  });
});

describe('NativeIdentityKeyProvider · Jest 환경', () => {
  it('isAvailable() · Jest 하 · 네이티브 모듈 미로드 · false', () => {
    // jest.setup.ts 가 · expo-modules-core.requireOptionalNativeModule('BinuIdentity') → null.
    expect(NativeIdentityKeyProvider.isAvailable()).toBe(false);
  });

  it('생성자 · 호출 자체는 성공 (lazy). 실제 native 호출 시 · 명확한 에러', async () => {
    const p = new NativeIdentityKeyProvider();
    await expect(p.identityPub()).rejects.toThrow(/native module .*unavailable/);
  });
});

describe('createKeystoreIdentityProvider · 팩토리', () => {
  it('Jest 환경 · MockIdentityKeyProvider 로 fallback · 정상 사용 가능', async () => {
    const provider = await createKeystoreIdentityProvider();
    expect(provider).toBeInstanceOf(MockIdentityKeyProvider);
    const pub = await provider.identityPub();
    expect(pub.length).toBe(32);
    const sig = await provider.sign(new TextEncoder().encode('factory ok'));
    expect(sig.length).toBe(64);
    expect(ed25519Verify(pub, new TextEncoder().encode('factory ok'), sig)).toBe(true);
    // pub == priv → pub 재계산 대칭성 (public API 만 확인).
    expect(Array.from(pub)).toEqual(
      Array.from(ed25519PubFromPriv(await extractPrivForTest(provider))),
    );
  });

  it('반환 provider · IdentityKeyProvider 인터페이스 · 네 메서드 모두 존재', async () => {
    const p = await createKeystoreIdentityProvider();
    expect(typeof p.identityPub).toBe('function');
    expect(typeof p.sign).toBe('function');
    expect(typeof p.dh).toBe('function');
    expect(typeof p.clear).toBe('function');
  });
});

/**
 * ⚠️ TEST-ONLY · MockIdentityKeyProvider 내부 priv 접근 (jest 검증용).
 * 프로덕션 provider (Native) 는 · priv 를 절대 반환하지 않음 · 이 헬퍼는
 * Mock 상대로만 · 그리고 pub 대칭성 확인 목적으로만 사용.
 */
async function extractPrivForTest(provider: unknown): Promise<Uint8Array> {
  // MockIdentityKeyProvider 는 · 내부에 priv 를 보관 · 리플렉션 접근.
  const inner = (provider as { priv: Uint8Array | null }).priv;
  if (inner === null) throw new Error('extractPrivForTest: priv unavailable');
  return inner;
}
