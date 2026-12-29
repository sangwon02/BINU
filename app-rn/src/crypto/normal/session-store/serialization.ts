/**
 * SessionStore · JSON serialization helpers (PROTOCOL_SPEC § 12.1 · JSON with base64)
 *
 * Uint8Array ↔ base64 은코딩 · Map ↔ Record 변환 · null-recvChain 처리.
 * SQLCipher 는 이미 파일 층 암호화 · Phase 1 은 · 이 안에서 · 평문 JSON 저장.
 *
 * ⚠️ 이 모듈은 · 저장 백엔드 내부용 · 밖에서 참조 금지.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';

import type { SenderChainState, SessionState } from './session-store';

/** JSON on-disk shape for SessionState — Uint8Array→base64 · Map→Record. */
interface SessionStateJson {
  rootKey: string;
  sendChain: {
    dhPriv: string;
    dhPub: string;
    chainKey: string;
    messageNumber: number;
  };
  recvChain: {
    dhPub: string;
    chainKey: string;
    messageNumber: number;
  } | null;
  skippedMessageKeys: Record<string, string>;
  previousCounter: number;
  associatedData: string;
  reinitOnNextSend?: boolean;
}

interface SenderChainStateJson {
  ownChain: {
    chainKey: string;
    signingPriv: string;
    signingPub: string;
    messageNumber: number;
  };
  otherChains: Record<
    string,
    {
      chainKey: string;
      signingPub: string;
      messageNumber: number;
      /** [번호, 키] — 건너뛴 메시지 키 (2026-11-11 · 없으면 예전 모양). */
      skipped?: [number, string][];
      /** 이 체인을 처음 깐 번호 (2026-11-11 · 없으면 예전 모양). */
      firstNumber?: number;
    }
  >;
}

function b64(bytes: Uint8Array): string {
  return toBase64(bytes);
}

function unb64(s: string): Uint8Array {
  return fromBase64(s);
}

function mapToRecord(map: Map<string, Uint8Array>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of map.entries()) {
    out[key] = b64(value);
  }
  return out;
}

function recordToMap(record: Record<string, string>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const [key, value] of Object.entries(record)) {
    out.set(key, unb64(value));
  }
  return out;
}

export function encodeSessionState(state: SessionState): string {
  const json: SessionStateJson = {
    rootKey: b64(state.rootKey),
    sendChain: {
      dhPriv: b64(state.sendChain.dhPriv),
      dhPub: b64(state.sendChain.dhPub),
      chainKey: b64(state.sendChain.chainKey),
      messageNumber: state.sendChain.messageNumber,
    },
    recvChain:
      state.recvChain === null
        ? null
        : {
            dhPub: b64(state.recvChain.dhPub),
            chainKey: b64(state.recvChain.chainKey),
            messageNumber: state.recvChain.messageNumber,
          },
    skippedMessageKeys: mapToRecord(state.skippedMessageKeys),
    previousCounter: state.previousCounter,
    associatedData: b64(state.associatedData),
    ...(state.reinitOnNextSend === true && { reinitOnNextSend: true }),
  };
  return JSON.stringify(json);
}

export function decodeSessionState(json: string): SessionState {
  const parsed = JSON.parse(json) as SessionStateJson;
  return {
    rootKey: unb64(parsed.rootKey),
    sendChain: {
      dhPriv: unb64(parsed.sendChain.dhPriv),
      dhPub: unb64(parsed.sendChain.dhPub),
      chainKey: unb64(parsed.sendChain.chainKey),
      messageNumber: parsed.sendChain.messageNumber,
    },
    recvChain:
      parsed.recvChain === null
        ? null
        : {
            dhPub: unb64(parsed.recvChain.dhPub),
            chainKey: unb64(parsed.recvChain.chainKey),
            messageNumber: parsed.recvChain.messageNumber,
          },
    skippedMessageKeys: recordToMap(parsed.skippedMessageKeys),
    previousCounter: parsed.previousCounter,
    associatedData: unb64(parsed.associatedData),
    ...(parsed.reinitOnNextSend === true && { reinitOnNextSend: true }),
  };
}

export function encodeSenderChainState(state: SenderChainState): string {
  const otherChains: SenderChainStateJson['otherChains'] = {};
  for (const [key, chain] of state.otherChains.entries()) {
    otherChains[key] = {
      chainKey: b64(chain.chainKey),
      signingPub: b64(chain.signingPub),
      messageNumber: chain.messageNumber,
      ...(chain.skipped !== undefined &&
        chain.skipped.size > 0 && {
          skipped: Array.from(chain.skipped.entries()).map(([n, k]): [number, string] => [
            n,
            b64(k),
          ]),
        }),
      ...(chain.firstNumber !== undefined && { firstNumber: chain.firstNumber }),
    };
  }
  const json: SenderChainStateJson = {
    ownChain: {
      chainKey: b64(state.ownChain.chainKey),
      signingPriv: b64(state.ownChain.signingPriv),
      signingPub: b64(state.ownChain.signingPub),
      messageNumber: state.ownChain.messageNumber,
    },
    otherChains,
  };
  return JSON.stringify(json);
}

export function decodeSenderChainState(json: string): SenderChainState {
  const parsed = JSON.parse(json) as SenderChainStateJson;
  const otherChains: SenderChainState['otherChains'] = new Map();
  for (const [key, chain] of Object.entries(parsed.otherChains)) {
    const skipped = Array.isArray(chain.skipped)
      ? new Map(
          chain.skipped
            .filter(
              (e): e is [number, string] =>
                Array.isArray(e) && Number.isInteger(e[0]) && typeof e[1] === 'string',
            )
            .map(([n, k]): [number, Uint8Array] => [n, unb64(k)]),
        )
      : undefined;
    otherChains.set(key, {
      chainKey: unb64(chain.chainKey),
      signingPub: unb64(chain.signingPub),
      messageNumber: chain.messageNumber,
      ...(skipped !== undefined && skipped.size > 0 && { skipped }),
      ...(typeof chain.firstNumber === 'number' &&
        Number.isInteger(chain.firstNumber) && { firstNumber: chain.firstNumber }),
    });
  }
  return {
    ownChain: {
      chainKey: unb64(parsed.ownChain.chainKey),
      signingPriv: unb64(parsed.ownChain.signingPriv),
      signingPub: unb64(parsed.ownChain.signingPub),
      messageNumber: parsed.ownChain.messageNumber,
    },
    otherChains,
  };
}

/**
 * Deep copy · SessionState 참조 유출 방지 (in-memory 저장/로드용).
 * SQLCipher 백엔드는 JSON round-trip 이 자연스러운 deep copy 를 제공.
 */
export function cloneSessionState(state: SessionState): SessionState {
  return {
    rootKey: new Uint8Array(state.rootKey),
    sendChain: {
      dhPriv: new Uint8Array(state.sendChain.dhPriv),
      dhPub: new Uint8Array(state.sendChain.dhPub),
      chainKey: new Uint8Array(state.sendChain.chainKey),
      messageNumber: state.sendChain.messageNumber,
    },
    recvChain:
      state.recvChain === null
        ? null
        : {
            dhPub: new Uint8Array(state.recvChain.dhPub),
            chainKey: new Uint8Array(state.recvChain.chainKey),
            messageNumber: state.recvChain.messageNumber,
          },
    skippedMessageKeys: new Map(
      Array.from(state.skippedMessageKeys.entries()).map(([key, value]) => [
        key,
        new Uint8Array(value),
      ]),
    ),
    previousCounter: state.previousCounter,
    associatedData: new Uint8Array(state.associatedData),
    ...(state.reinitOnNextSend === true && { reinitOnNextSend: true }),
  };
}

type OtherChainEntry = SenderChainState['otherChains'] extends Map<string, infer V> ? V : never;

/**
 * 상대 체인 하나를 깊게 복사한다 — 보관 키(`skipped`) · 처음 번호(`firstNumber`)까지 (2026-11-11).
 * 체인을 새로 짜는 곳(멤버 퇴장 · 내 체인 새로 만들기)은 모두 이걸 써야 한다. 세 필드만 옮기면
 * 다른 사람의 보관 키가 조용히 사라진다.
 */
export function copyOtherChain(chain: OtherChainEntry): OtherChainEntry {
  return {
    chainKey: new Uint8Array(chain.chainKey),
    signingPub: new Uint8Array(chain.signingPub),
    messageNumber: chain.messageNumber,
    ...(chain.skipped !== undefined && {
      skipped: new Map(
        Array.from(chain.skipped.entries()).map(([n, k]): [number, Uint8Array] => [
          n,
          new Uint8Array(k),
        ]),
      ),
    }),
    ...(chain.firstNumber !== undefined && { firstNumber: chain.firstNumber }),
  };
}

/** Deep copy · SenderChainState 참조 유출 방지. */
export function cloneSenderChainState(state: SenderChainState): SenderChainState {
  const otherChains: SenderChainState['otherChains'] = new Map();
  for (const [key, chain] of state.otherChains.entries()) {
    otherChains.set(key, copyOtherChain(chain));
  }
  return {
    ownChain: {
      chainKey: new Uint8Array(state.ownChain.chainKey),
      signingPriv: new Uint8Array(state.ownChain.signingPriv),
      signingPub: new Uint8Array(state.ownChain.signingPub),
      messageNumber: state.ownChain.messageNumber,
    },
    otherChains,
  };
}

/**
 * Best-effort zeroize · SessionState 안의 모든 Uint8Array `.fill(0)`.
 * JS 특성상 완전 zeroize 는 불가 · 정직히 · 규율 지키자 (T-APP-2).
 */
export function zeroizeSessionState(state: SessionState): void {
  state.rootKey.fill(0);
  state.sendChain.dhPriv.fill(0);
  state.sendChain.dhPub.fill(0);
  state.sendChain.chainKey.fill(0);
  if (state.recvChain !== null) {
    state.recvChain.dhPub.fill(0);
    state.recvChain.chainKey.fill(0);
  }
  for (const value of state.skippedMessageKeys.values()) {
    value.fill(0);
  }
  state.skippedMessageKeys.clear();
  state.associatedData.fill(0);
}

/** Best-effort zeroize · SenderChainState 안의 모든 Uint8Array. */
export function zeroizeSenderChainState(state: SenderChainState): void {
  state.ownChain.chainKey.fill(0);
  state.ownChain.signingPriv.fill(0);
  state.ownChain.signingPub.fill(0);
  for (const chain of state.otherChains.values()) {
    chain.chainKey.fill(0);
    chain.signingPub.fill(0);
    for (const k of chain.skipped?.values() ?? []) k.fill(0);
    chain.skipped?.clear();
  }
  state.otherChains.clear();
}
