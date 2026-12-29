import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';

/**
 * SHA-256 behind a swappable implementation — 같은 이유, 같은 규율로 `aes-gcm.ts` 와
 * 짝을 이룬다.
 *
 * ## 왜 필요한가 (2026-09-03 실측)
 *
 * 미디어 인라인 봉인(`mediaSeal`)이 18.6MB 를 **42.5초** 만에 끝냈다 — 0.4 MB/s 다.
 * AES 는 이미 네이티브(73 MB/s)인데도 그랬다. 남은 범인은 암호문 전체를 한 번 더
 * 훑는 이 다이제스트였고, 그게 순수 JS(@noble)로 돌고 있었다. 파일이 커질수록
 * 선형으로 늘어나므로 "왜 이렇게 오래 걸리지" 의 실제 원인이다.
 *
 * ## 선택 규율
 *
 * 모듈 로드 시 한 번만 고른다. 네이티브를 require 해 **알려진 답 자체 검증**을
 * 통과할 때만 쓴다 — SHA-256 은 결정적이라 두 구현이 같은 바이트를 내야 하고,
 * 하나라도 어긋나면 조용히 JS 로 떨어진다. 해시가 틀리면 봉투 digest 가 어긋나
 * 수신 측이 미디어를 통째로 거절하므로, 여기서 의심스러우면 **느린 쪽이 옳다.**
 *
 * ⚠️ 폴백은 조용하지 않다. AES 쪽에서 겪었듯(그 파일 주석 참조) 로그가 묻히면
 * 릴리스가 순수 JS 로 기어가는데도 아무도 모른다.
 */

export interface Sha256Impl {
  readonly name: 'native' | 'js';
  hash(data: Uint8Array): Uint8Array;
}

export const jsSha256: Sha256Impl = {
  name: 'js',
  hash: (data) => nobleSha256(data),
};

/** quick-crypto 의 Node 호환 `createHash` 표면 중 우리가 쓰는 부분만. */
interface NativeHashModule {
  createHash(algorithm: string): {
    update(data: Uint8Array): { digest(): ArrayBufferLike | Uint8Array };
  };
}

function makeNativeImpl(mod: NativeHashModule): Sha256Impl {
  return {
    name: 'native',
    hash: (data) => {
      const out = mod.createHash('sha256').update(data).digest();
      return out instanceof Uint8Array ? out : new Uint8Array(out);
    },
  };
}

/**
 * 알려진 답 검증 — 빈 입력과 짧은 입력 둘 다 @noble 과 **바이트 동일**해야 한다.
 * 빈 입력을 넣는 이유: 길이 0 은 패딩 경로가 달라 구현이 가장 자주 어긋나는 자리다.
 */
function passesSelfTest(impl: Sha256Impl): boolean {
  try {
    const cases = [new Uint8Array(0), Uint8Array.from([0x62, 0x69, 0x6e, 0x75])];
    for (const input of cases) {
      const got = impl.hash(input);
      const want = jsSha256.hash(input);
      if (got.length !== want.length) return false;
      for (let i = 0; i < want.length; i += 1) {
        if (got[i] !== want[i]) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function loadImpl(): Sha256Impl {
  const failures: string[] = [];
  // 리터럴 require 두 개 — Metro 는 동적 문자열 require 를 못 묶는다(aes-gcm.ts 와 동일).
  const candidates: { label: string; load: () => NativeHashModule }[] = [
    {
      label: 'react-native-quick-crypto',
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      load: () => require('react-native-quick-crypto') as NativeHashModule,
    },
    {
      label: 'react-native-quick-crypto/src/hash',
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      load: () => require('react-native-quick-crypto/src/hash') as NativeHashModule,
    },
  ];

  for (const candidate of candidates) {
    try {
      const impl = makeNativeImpl(candidate.load());
      if (passesSelfTest(impl)) {
        console.log(`[sha256] native (quick-crypto) selected via ${candidate.label}`);
        return impl;
      }
      failures.push(`${candidate.label}: loaded but failed the known-answer self-test`);
    } catch (err) {
      failures.push(`${candidate.label}: ${describe(err)}`);
    }
  }

  // Jest 에는 네이티브 런타임이 없어 폴백이 정상이다 — 스위트마다 error 를 뿜으면
  // 진짜 오류가 묻힌다(이 저장소의 관용구는 `JEST_WORKER_ID`).
  const underJest = typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined;
  const message =
    '[sha256] NATIVE MODULE UNAVAILABLE — falling back to pure-JS SHA-256. ' +
    `Media sealing will be slow on large files. Reason: ${failures.join(' | ')}`;
  if (underJest) console.log(message);
  else console.error(message);
  return jsSha256;
}

export const sha256Impl: Sha256Impl = loadImpl();
