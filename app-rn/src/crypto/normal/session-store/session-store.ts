/**
 * SessionStore · Phase 1 인터페이스 (PROTOCOL_SPEC § 14.2)
 *
 * Double Ratchet · Sender Keys 세션 상태 저장 추상화.
 * Phase 1: SqlcipherSessionStore (SQLCipher 평문 저장 · passphrase 파생)
 * Phase 2 (별도 · 비밀 채팅용): SealedSessionStore (module_seal 봉인)
 *
 * ⚠️ Double Ratchet · Sender Keys 실장 코드는 이 인터페이스만 사용.
 * ⚠️ 직접 SQLite/SQLCipher 접근 금지 · 모듈 참조 금지.
 */

export interface SessionState {
  /** root_key · 32B */
  rootKey: Uint8Array;
  /** send chain · 발송용 */
  sendChain: {
    dhPriv: Uint8Array; // 32B X25519
    dhPub: Uint8Array; // 32B X25519
    chainKey: Uint8Array; // 32B
    messageNumber: number;
  };
  /** recv chain · null 이면 상대 응답 아직 없음 */
  recvChain: {
    dhPub: Uint8Array; // 32B
    chainKey: Uint8Array; // 32B
    messageNumber: number;
  } | null;
  /** skipped keys · out-of-order · key = base64(dhPub) + ":" + msg_num */
  skippedMessageKeys: Map<string, Uint8Array>;
  /** 이전 send chain 길이 · DH ratchet 시 상대에게 전달 */
  previousCounter: number;
  /** AD (X3DH 시 확정 · 불변) · 64B */
  associatedData: Uint8Array;
  /** 같은 계정의 다른 설치본이 쓰인 뒤 켠다 — 받기는 이 세션으로 계속, 다음 발신만 새 X3DH 로. */
  reinitOnNextSend?: boolean;
}

export interface SenderChainState {
  ownChain: {
    chainKey: Uint8Array; // 32B
    signingPriv: Uint8Array; // 32B Ed25519 (자기 것만)
    signingPub: Uint8Array; // 32B Ed25519
    messageNumber: number;
  };
  otherChains: Map<
    string,
    {
      chainKey: Uint8Array;
      signingPub: Uint8Array;
      messageNumber: number;
      /**
       * 건너뛴 번호의 메시지 키 (2026-11-11) — 번호 → 키. 늦게 온 키 · 뒤바뀐 순서로 앞 번호가
       * 나중에 와도 열 수 있게 일정 개수만 보관한다. 예전에 저장한 체인에는 없다(없으면 빈 것).
       */
      skipped?: Map<number, Uint8Array>;
      /**
       * 이 체인을 처음 깔 때의 번호 (2026-11-11) — 이보다 앞 번호는 한 번도 본 적이 없다. 같은 체인의
       * 더 옛 키가 늦게 오면 이 앞 구간의 키만 만들어 보관한다(이미 연 번호를 다시 열지 않게).
       * 예전에 저장한 체인에는 없다 — 없으면 옛 키는 쓰지 않는다.
       */
      firstNumber?: number;
    }
  >;
}

export interface SessionStore {
  saveSession(sessionId: string, state: SessionState): Promise<void>;
  loadSession(sessionId: string): Promise<SessionState | null>;
  deleteSession(sessionId: string): Promise<void>;

  saveSenderChain(groupId: string, state: SenderChainState): Promise<void>;
  loadSenderChain(groupId: string): Promise<SenderChainState | null>;
  deleteSenderChain(groupId: string): Promise<void>;

  /** 저장된 항목 id 목록 — 다른 설치본이 쓰인 뒤 내 상태를 비울 때 대상을 찾는다. */
  listSessionIds?(): Promise<string[]>;
  listSenderChainGroupIds?(): Promise<string[]>;
}
