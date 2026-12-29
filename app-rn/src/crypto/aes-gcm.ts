import { gcm } from '@noble/ciphers/aes.js';

/**
 * AES-256-GCM seal/open behind a swappable implementation.
 *
 * Native path: react-native-quick-crypto (JSI → OpenSSL, uses the CPU's AES
 * instructions — orders of magnitude above pure-JS throughput, which is what
 * makes chunked multi-GB video crypto tolerable on a phone). JS path:
 * @noble/ciphers — always available (Jest, web) and the reference the native
 * path is verified against.
 *
 * Selection happens once at module load: the native module is required inside
 * a try/catch (it throws where the Nitro runtime is absent) and must pass a
 * known-answer self-test — seal a fixed vector byte-identical to @noble plus
 * an open round-trip. Correctness never depends on which one runs: AES-256-GCM
 * is deterministic, so both produce (and accept) the exact same bytes.
 *
 * ⚠️ 폴백은 조용하지 않다. 예전에는 네이티브 로딩 실패를 `console.log` 로만 남겨서,
 * 릴리스 빌드가 순수 JS AES 로 몇 분씩 도는데도 아무도 몰랐다(GB급 동영상 암호화가
 * 기어가던 진짜 원인). 이제 실패 사유를 {@link aesGcmFallbackReason} 로 노출하고
 * `console.error` 로 남긴다 — 대용량 경로는 이 값을 보고 **아예 거절**한다
 * (`features/media/large-media-policy.ts`).
 */

/** seal 결과를 붙이지 않고 그대로 돌려주는 형태. */
export interface SealedParts {
  /** 태그를 뺀 암호문. */
  readonly ciphertext: Uint8Array;
  /** 16바이트 GCM 태그. */
  readonly tag: Uint8Array;
}

export interface AesGcmImpl {
  readonly name: 'native' | 'js';
  /**
   * plain → ciphertext‖tag16.
   * `aad` — Associated Data(인증만, 봉인 안 됨). 미디어 봉투(`normal/media`)와
   * Ratchet AEAD 가 쓴다. 생략 시 AAD 없음.
   */
  seal(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array, aad?: Uint8Array): Uint8Array;
  /**
   * seal, but WITHOUT the ciphertext‖tag concatenation.
   *
   * 왜 따로 두나: {@link seal} 은 청크 크기(16 MiB)의 버퍼를 새로 할당해 암호문을
   * 통째로 복사한다. 상한인 2 GB 파일이면 그 복사만 2 GB — 순수 낭비다. 청크 스트림은
   * 암호문과 태그를 파일에 **연달아 쓰기만** 하면 되므로 붙일 이유가 없다.
   */
  sealDetached(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array): SealedParts;
  /** ciphertext‖tag16 → plain; throws on any auth failure (AAD 불일치 포함) */
  open(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad?: Uint8Array): Uint8Array;
}

const TAG_BYTES = 16;

export const jsAesGcm: AesGcmImpl = {
  name: 'js',
  seal: (key, nonce, plain, aad) => gcm(key, nonce, aad).encrypt(plain),
  sealDetached: (key, nonce, plain) => {
    const sealed = gcm(key, nonce).encrypt(plain);
    return {
      // 앞쪽은 subarray 뷰라 복사가 없다(byteOffset 0 이라 네이티브 쓰기에도 안전).
      ciphertext: sealed.subarray(0, sealed.length - TAG_BYTES),
      // 태그는 **복사**한다. byteOffset 이 0 이 아닌 뷰는 네이티브 브리지 구현에 따라
      // 오프셋을 무시하고 버퍼 앞부분을 읽을 위험이 있는데, 16바이트 복사는 공짜다.
      tag: sealed.slice(sealed.length - TAG_BYTES),
    };
  },
  open: (key, nonce, sealed, aad) => gcm(key, nonce, aad).decrypt(sealed),
};

/** Minimal structural slice of react-native-quick-crypto this module calls. */
interface NativeCipher {
  update(data: Uint8Array): Uint8Array;
  final(): Uint8Array;
  getAuthTag(): Uint8Array;
  setAuthTag(tag: Uint8Array): unknown;
  setAAD(data: Uint8Array): unknown;
}

/**
 * AAD 를 네이티브에 넘기기 전에 **독립 버퍼로 복사**한다. byteOffset 이 0 이 아닌
 * subarray 뷰는 브리지 구현에 따라 오프셋을 무시하고 버퍼 앞부분을 읽을 위험이
 * 있다(위 tag 복사와 같은 이유). AAD 는 수십 바이트 수준이라 복사가 공짜다.
 */
function aadForNative(aad: Uint8Array | undefined): Uint8Array | null {
  if (aad === undefined || aad.length === 0) return null;
  return aad.byteOffset === 0 && aad.byteLength === aad.buffer.byteLength ? aad : aad.slice();
}

export interface NativeCryptoModule {
  createCipheriv(algorithm: string, key: Uint8Array, iv: Uint8Array): NativeCipher;
  createDecipheriv(algorithm: string, key: Uint8Array, iv: Uint8Array): NativeCipher;
}

/**
 * Node/quick-crypto ciphers return Buffer (a Uint8Array subclass); re-view as
 * a plain Uint8Array (no copy) so the AesGcmImpl contract holds exactly.
 */
function toUint8(bytes: Uint8Array): Uint8Array {
  return bytes.constructor === Uint8Array
    ? bytes
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Exported for tests: the adapter is verified by injecting Node's crypto. */
export function makeNativeImpl(native: NativeCryptoModule): AesGcmImpl {
  return {
    name: 'native',
    seal(key, nonce, plain, aad) {
      const cipher = native.createCipheriv('aes-256-gcm', key, nonce);
      const aadBytes = aadForNative(aad);
      if (aadBytes !== null) cipher.setAAD(aadBytes);
      const head = cipher.update(plain);
      const rest = cipher.final();
      return concatBytes(head, rest, cipher.getAuthTag());
    },
    sealDetached(key, nonce, plain) {
      const cipher = native.createCipheriv('aes-256-gcm', key, nonce);
      const head = cipher.update(plain);
      const rest = cipher.final();
      // GCM 은 스트림 모드라 final() 이 항상 0바이트다. 그래도 0이 아닌 구현을
      // 만나면 그때만 붙인다 — 정상 경로에서는 큰 복사가 일어나지 않는다.
      return {
        ciphertext: rest.length === 0 ? toUint8(head) : concatBytes(head, rest),
        // 태그는 16바이트라 복사해도 공짜다. 네이티브가 돌려준 버퍼를 그대로 들고
        // 있으면 다음 청크가 그 메모리를 재사용할 때 조용히 깨질 수 있다.
        tag: Uint8Array.from(cipher.getAuthTag()),
      };
    },
    open(key, nonce, sealed, aad) {
      if (sealed.length < TAG_BYTES) throw new Error('sealed input shorter than GCM tag');
      const decipher = native.createDecipheriv('aes-256-gcm', key, nonce);
      const aadBytes = aadForNative(aad);
      if (aadBytes !== null) decipher.setAAD(aadBytes);
      decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
      const head = decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES));
      const rest = decipher.final(); // throws when the tag does not verify
      return rest.length === 0 ? toUint8(head) : concatBytes(head, rest);
    },
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Known-answer check: the candidate must seal a fixed vector byte-identical
 * to @noble (the golden-vector-tested reference) and round-trip it back.
 * `sealDetached` is covered too — the chunk stream uses only that one, so a
 * detached-path bug must not slip through a `seal`-only check.
 */
export function passesSelfTest(impl: AesGcmImpl): boolean {
  try {
    const key = new Uint8Array(32).fill(0x42);
    const nonce = new Uint8Array(12).fill(0x24);
    const plain = Uint8Array.from([0x62, 0x69, 0x6e, 0x75, 0x2d, 0x67, 0x63, 0x6d]);
    const expected = jsAesGcm.seal(key, nonce, plain);
    const sealed = impl.seal(key, nonce, plain);
    const parts = impl.sealDetached(key, nonce, plain);
    if (
      !bytesEqual(sealed, expected) ||
      parts.tag.length !== TAG_BYTES ||
      !bytesEqual(concatBytes(parts.ciphertext, parts.tag), expected) ||
      !bytesEqual(impl.open(key, nonce, sealed), plain)
    ) {
      return false;
    }
    // AAD 경로 — 미디어 봉투(aead.ts)가 이 구현으로 옮겨 타므로 반드시 함께 검증.
    // setAAD 미지원(구버전 quick-crypto)이면 여기서 throw → JS 폴백으로 안전.
    const aad = Uint8Array.from([0x61, 0x61, 0x64, 0x21]);
    const expectedAad = jsAesGcm.seal(key, nonce, plain, aad);
    const sealedAad = impl.seal(key, nonce, plain, aad);
    if (!bytesEqual(sealedAad, expectedAad)) return false;
    if (!bytesEqual(impl.open(key, nonce, sealedAad, aad), plain)) return false;
    // 틀린 AAD 는 반드시 거부 — 인증이 실제로 AAD 를 물고 있는지 확인.
    try {
      impl.open(key, nonce, sealedAad, Uint8Array.from([0x78]));
      return false; // 통과하면 안 된다.
    } catch {
      /* 기대한 실패 */
    }
    return true;
  } catch {
    return false;
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 선택 결과 + 네이티브를 못 쓴 이유(네이티브면 `null`). */
export interface AesGcmSelection {
  readonly impl: AesGcmImpl;
  readonly fallbackReason: string | null;
}

function loadImpl(): AesGcmSelection {
  const failures: string[] = [];
  // 후보 두 개를 **리터럴 require** 로 쓴다(Metro 는 동적 문자열 require 를 못 묶는다).
  //  1) 패키지 루트: 정상 경로.
  //  2) cipher 서브모듈: 루트 index 는 argon2·blake3·mlkem·x509 스펙까지 전부
  //     끌어오는데, 그중 하나만 등록에 실패해도 require 가 통째로 throw 하면서
  //     AES 까지 JS 로 떨어진다. 우리가 쓰는 건 cipher 뿐이라 좁게 한 번 더 본다.
  const candidates: { label: string; load: () => NativeCryptoModule }[] = [
    {
      label: 'react-native-quick-crypto',
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      load: () => require('react-native-quick-crypto') as NativeCryptoModule,
    },
    {
      label: 'react-native-quick-crypto/src/cipher',
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      load: () => require('react-native-quick-crypto/src/cipher') as NativeCryptoModule,
    },
  ];

  for (const candidate of candidates) {
    try {
      const impl = makeNativeImpl(candidate.load());
      if (passesSelfTest(impl)) {
        console.log(`[aes-gcm] native (quick-crypto) selected via ${candidate.label}`);
        return { impl, fallbackReason: null };
      }
      failures.push(`${candidate.label}: loaded but failed the known-answer self-test`);
    } catch (err) {
      failures.push(`${candidate.label}: ${describe(err)}`);
    }
  }

  const fallbackReason = failures.join(' | ');
  // 기기에서는 console.error 로 크게 남긴다 — log 로만 남기던 시절엔 릴리스에서 이
  // 줄이 묻혔고, 그 결과 GB급 동영상이 순수 JS AES 로 돌면서 몇 분씩 걸렸다.
  // Jest 에서는 폴백이 정상이라(네이티브 런타임 자체가 없다) 로그 레벨만 낮춘다 —
  // 스위트마다 error 를 뿜으면 진짜 오류가 그 안에 묻힌다. 이 저장소의
  // 관용구는 `JEST_WORKER_ID` 다(diag-log.ts, keystore-identity-provider.ts).
  const underJest = typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;
  const message =
    '[aes-gcm] NATIVE MODULE UNAVAILABLE — falling back to pure-JS AES-GCM. ' +
    `Large-media transfers will be refused. Reason: ${fallbackReason}`;
  if (underJest) console.log(message);
  else console.error(message);
  return { impl: jsAesGcm, fallbackReason };
}

const selection = loadImpl();

export const aesGcm: AesGcmImpl = selection.impl;

/**
 * 네이티브를 못 쓴 이유. `null` 이면 네이티브가 선택된 것이다.
 * 대용량 미디어 경로가 이 값을 보고 **아예 거절**한다 — 조용히 몇 분씩 느려지느니
 * 왜 못 쓰는지 말하고 멈추는 편이 낫다.
 */
export const aesGcmFallbackReason: string | null = selection.fallbackReason;

/** 네이티브 AES 가 선택됐는지. 대용량 경로의 게이트가 이걸 본다. */
export function isNativeAesGcm(): boolean {
  return aesGcm.name === 'native';
}
