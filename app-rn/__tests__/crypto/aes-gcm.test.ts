import { createCipheriv, createDecipheriv } from 'crypto';

import {
  aesGcm,
  aesGcmFallbackReason,
  isNativeAesGcm,
  jsAesGcm,
  makeNativeImpl,
  passesSelfTest,
  type AesGcmImpl,
  type NativeCryptoModule,
} from '@/crypto/aes-gcm';

const key = new Uint8Array(32).fill(0x11);
const nonce = new Uint8Array(12).fill(0x22);
const plain = new TextEncoder().encode('large secret video chunk payload');

/**
 * The native adapter is exercised here by injecting Node's builtin crypto,
 * which exposes the same createCipheriv/createDecipheriv surface as
 * react-native-quick-crypto. Byte parity against @noble proves the adapter
 * (concat order, tag placement, setAuthTag-before-final) is correct
 * independently of which backend runs on device.
 */
const nodeBacked = makeNativeImpl({
  createCipheriv,
  createDecipheriv,
} as unknown as NativeCryptoModule);

describe('aes-gcm implementation selection', () => {
  it('falls back to the JS implementation where Nitro is absent (Jest)', () => {
    expect(aesGcm.name).toBe('js');
  });

  it('JS implementation passes the known-answer self-test', () => {
    expect(passesSelfTest(jsAesGcm)).toBe(true);
  });

  it('폴백일 때 사유를 남긴다 — 릴리스에서 조용히 느려지던 걸 드러내기 위한 값', () => {
    // null 이면 네이티브가 선택된 것. Jest 에는 Nitro 가 없으니 항상 사유가 있어야 한다.
    expect(aesGcmFallbackReason).not.toBeNull();
    expect(aesGcmFallbackReason).toContain('react-native-quick-crypto');
    expect(isNativeAesGcm()).toBe(false);
  });

  it('fallbackReason 과 isNativeAesGcm 은 항상 같은 이야기를 한다', () => {
    // 둘이 따로 놀면 대용량 게이트가 잘못된 판단을 한다.
    expect(aesGcmFallbackReason === null).toBe(isNativeAesGcm());
  });
});

describe('sealDetached — 청크 스트림이 실제로 쓰는 경로', () => {
  const impls: [string, AesGcmImpl][] = [
    ['js', jsAesGcm],
    ['native-adapter', nodeBacked],
  ];

  it.each(impls)('%s: ciphertext‖tag 가 seal() 과 바이트 단위로 같다', (_name, impl) => {
    const parts = impl.sealDetached(key, nonce, plain);
    const joined = new Uint8Array(parts.ciphertext.length + parts.tag.length);
    joined.set(parts.ciphertext, 0);
    joined.set(parts.tag, parts.ciphertext.length);
    // 붙이는 복사를 없앤 최적화가 wire format 을 바꾸지 않았다는 증거.
    expect(joined).toEqual(impl.seal(key, nonce, plain));
  });

  it.each(impls)('%s: tag 는 16바이트, ciphertext 는 평문과 같은 길이', (_name, impl) => {
    const parts = impl.sealDetached(key, nonce, plain);
    expect(parts.tag.length).toBe(16);
    expect(parts.ciphertext.length).toBe(plain.length);
  });

  it('두 구현의 detached 출력이 서로 같다', () => {
    const a = jsAesGcm.sealDetached(key, nonce, plain);
    const b = nodeBacked.sealDetached(key, nonce, plain);
    expect(Uint8Array.from(b.ciphertext)).toEqual(Uint8Array.from(a.ciphertext));
    expect(Uint8Array.from(b.tag)).toEqual(Uint8Array.from(a.tag));
  });

  it('self-test 는 sealDetached 가 깨진 구현을 잡아낸다', () => {
    // seal 만 맞고 detached 가 틀린 구현은 통과하면 안 된다 — 청크 스트림은
    // detached 만 쓰기 때문에, 여기서 못 잡으면 GB급 블롭이 통째로 못 열린다.
    const broken: AesGcmImpl = {
      ...jsAesGcm,
      sealDetached: (k, n, p) => {
        const parts = jsAesGcm.sealDetached(k, n, p);
        return { ciphertext: parts.ciphertext, tag: new Uint8Array(16) };
      },
    };
    expect(passesSelfTest(broken)).toBe(false);
  });
});

describe('native adapter (Node crypto injected) ↔ @noble byte parity', () => {
  it('adapter passes the known-answer self-test', () => {
    expect(passesSelfTest(nodeBacked)).toBe(true);
  });

  it('seal produces byte-identical output to @noble', () => {
    expect(nodeBacked.seal(key, nonce, plain)).toEqual(jsAesGcm.seal(key, nonce, plain));
  });

  it('cross-decrypts: @noble opens adapter output and vice versa', () => {
    expect(jsAesGcm.open(key, nonce, nodeBacked.seal(key, nonce, plain))).toEqual(plain);
    expect(nodeBacked.open(key, nonce, jsAesGcm.seal(key, nonce, plain))).toEqual(plain);
  });

  it('rejects a flipped ciphertext bit', () => {
    const sealed = nodeBacked.seal(key, nonce, plain);
    sealed[0] ^= 0x01;
    expect(() => nodeBacked.open(key, nonce, sealed)).toThrow();
  });

  it('rejects a flipped tag bit', () => {
    const sealed = nodeBacked.seal(key, nonce, plain);
    sealed[sealed.length - 1] ^= 0x01;
    expect(() => nodeBacked.open(key, nonce, sealed)).toThrow();
  });

  it('rejects input shorter than the GCM tag', () => {
    expect(() => nodeBacked.open(key, nonce, new Uint8Array(8))).toThrow();
  });
});
