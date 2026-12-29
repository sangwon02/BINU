/**
 * 휴대폰 앱의 SessionStore · PrekeyStore 계약을 PC 상태(JSON) 위에 구현한다. 고칠 때마다 `persist()` 로
 * 바로 디스크(암호화 파일)에 쓴다 — 받은 메시지를 ACK 하기 전에 세션이 저장돼 있어야 한다.
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';
import type { PrekeyStore } from '@/crypto/normal/prekeys/prekey-store';
import type { OneTimePrekey, SignedPrekey } from '@/crypto/normal/prekeys/prekeys';
import {
  decodeSenderChainState,
  decodeSessionState,
  encodeSenderChainState,
  encodeSessionState,
} from '@/crypto/normal/session-store/serialization';
import type {
  SenderChainState,
  SessionState,
  SessionStore,
} from '@/crypto/normal/session-store/session-store';

export interface StoredSigned {
  id: number;
  pub: string;
  priv: string;
  sig: string;
  ts: number;
}

export interface KeyState {
  sessions: Record<string, string>;
  chains: Record<string, string>;
  signed: StoredSigned | null;
  previousSigned: StoredSigned | null;
  otks: Record<string, { pub: string; priv: string }>;
  /** 다음 일회용 키 번호 — 다 써도 줄지 않는다(서버는 같은 번호를 다시 받지 않는다). */
  nextOtkId: number;
}

export const emptyKeyState = (): KeyState => ({
  sessions: {},
  chains: {},
  signed: null,
  previousSigned: null,
  otks: {},
  nextOtkId: 1,
});

const toSigned = (s: StoredSigned): SignedPrekey => ({
  id: s.id,
  publicKey: fromBase64(s.pub),
  privateKey: fromBase64(s.priv),
  signature: fromBase64(s.sig),
  timestamp: s.ts,
});

const fromSigned = (s: SignedPrekey): StoredSigned => ({
  id: s.id,
  pub: toBase64(s.publicKey),
  priv: toBase64(s.privateKey),
  sig: toBase64(s.signature),
  ts: s.timestamp,
});

export class StateSessionStore implements SessionStore {
  constructor(
    private readonly keys: () => KeyState,
    private readonly persist: () => void,
  ) {}

  async saveSession(id: string, state: SessionState): Promise<void> {
    this.keys().sessions[id] = encodeSessionState(state);
    this.persist();
  }

  async loadSession(id: string): Promise<SessionState | null> {
    const raw = this.keys().sessions[id];
    return raw === undefined ? null : decodeSessionState(raw);
  }

  async deleteSession(id: string): Promise<void> {
    delete this.keys().sessions[id];
    this.persist();
  }

  async saveSenderChain(groupId: string, state: SenderChainState): Promise<void> {
    this.keys().chains[groupId] = encodeSenderChainState(state);
    this.persist();
  }

  async loadSenderChain(groupId: string): Promise<SenderChainState | null> {
    const raw = this.keys().chains[groupId];
    return raw === undefined ? null : decodeSenderChainState(raw);
  }

  async deleteSenderChain(groupId: string): Promise<void> {
    delete this.keys().chains[groupId];
    this.persist();
  }

  async listSessionIds(): Promise<string[]> {
    return Object.keys(this.keys().sessions);
  }
}

export class StatePrekeyStore implements PrekeyStore {
  constructor(
    private readonly keys: () => KeyState,
    private readonly persist: () => void,
  ) {}

  async saveSignedPrekey(record: SignedPrekey): Promise<void> {
    this.keys().signed = fromSigned(record);
    this.persist();
  }

  async loadCurrentSignedPrekey(): Promise<SignedPrekey | null> {
    const s = this.keys().signed;
    return s === null ? null : toSigned(s);
  }

  async loadPreviousSignedPrekey(): Promise<SignedPrekey | null> {
    const s = this.keys().previousSigned;
    return s === null ? null : toSigned(s);
  }

  async rotateSignedPrekey(newRecord: SignedPrekey): Promise<void> {
    const k = this.keys();
    k.previousSigned = k.signed;
    k.signed = fromSigned(newRecord);
    this.persist();
  }

  async saveOneTimePrekeys(records: OneTimePrekey[]): Promise<void> {
    const otks = this.keys().otks;
    for (const r of records) {
      if (otks[r.id] !== undefined) throw new Error(`duplicate one-time prekey ${r.id}`);
      otks[r.id] = { pub: toBase64(r.publicKey), priv: toBase64(r.privateKey) };
      this.keys().nextOtkId = Math.max(this.keys().nextOtkId, r.id + 1);
    }
    this.persist();
  }

  async popOneTimePrekey(id: number): Promise<OneTimePrekey | null> {
    const otks = this.keys().otks;
    const rec = otks[id];
    if (rec === undefined) return null;
    delete otks[id];
    this.persist();
    return { id, publicKey: fromBase64(rec.pub), privateKey: fromBase64(rec.priv) };
  }

  async countAvailableOneTimePrekeys(): Promise<number> {
    return Object.keys(this.keys().otks).length;
  }

  async getNextOneTimePrekeyId(): Promise<number> {
    return this.keys().nextOtkId;
  }
}
