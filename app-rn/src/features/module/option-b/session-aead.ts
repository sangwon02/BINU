/**
 * Option B · BLE · Session · AEAD · 클라이언트 · 헬퍼.
 *
 * ## 프로토콜 (docs/PHASE2_BLE_WIRE_SPEC.md § Char 1)
 *
 * Mutual Auth 이후 · Char 2-5 · 의 · 요청/응답 · payload · 는 · session_key · 로
 * · AES-256-GCM · 봉인. 4B · 헤더 (`[VER][OP][LEN][LEN]`) · 는 · plain · 을 · 유지
 * (모듈이 · op · 를 · 봐서 · 라우팅해야 · 하므로).
 *
 * ## Nonce · 스킴
 *
 * Nonce 는 · 와이어에 · 실리지 · 않는다 (implicit) · 양측 · counter · 로 · 동기:
 *
 *   nonce = [direction(1B: 0=A→M, 1=M→A)][counter(11B LE)]
 *
 * app · 은 · sendCounter · 로 · 요청 · 봉인 · recvCounter · 로 · 응답 · 복호. 매
 * · 봉인/복호 · 성공 · 시 · 해당 · counter · 증가. 재사용 · 절대 · 금지.
 *
 * ## 사용
 *
 * ```ts
 * const aead = new SessionAead(sessionKey);
 * const wrapped = aead.wrapRequestFrame(fullReqFrame);  // 헤더 · plain · payload · encrypt.
 * // BLE · write · 후 · notify · 수신.
 * const plainFrame = aead.unwrapResponseFrame(wrappedRespFrame);
 * ```
 *
 * ## 보안 노트
 *
 * - session_key 는 · 절대 · 로그에 · 남지 않도록 · 호출자 · 책임 · 관리.
 * - counter · overflow (2^88) · 는 · 실무상 · 불가 · 방어 코드 · 없음.
 * - decrypt 실패 · null · 반환 · 호출자는 · 세션 · 폐기 (session_key · zeroize) · 필수.
 */

import { gcm } from '@noble/ciphers/aes.js';

import { isRoomAuthorOp } from './room-author-wire-format';

/** AEAD · plain · 헤더 · 길이 · (VER/OP/LEN_L/LEN_H). */
const AEAD_HEADER_LEN = 4;

/** AES-GCM · nonce · 총 · 길이. */
const NONCE_LEN = 12;

/** GCM · tag · 길이 (@noble · ciphertext · 뒤 · append). */
const GCM_TAG_LEN = 16;

/**
 * 12B · nonce · 조립 · [direction(1B)][counter(11B LE, 상위 3B=0)].
 * firmware · session_aead.c · `build_nonce` · 와 · 정확히 · 일치.
 */
function buildNonce(direction: 0 | 1, counter: bigint): Uint8Array {
  const nonce = new Uint8Array(NONCE_LEN);
  nonce[0] = direction;
  // uint64 상당 · LE · 8B (firmware 는 상위 3B 를 0 으로 두어 · 사실상 · 64bit counter).
  let c = counter;
  for (let i = 0; i < 8; i += 1) {
    nonce[1 + i] = Number(c & 0xffn);
    c = c >> 8n;
  }
  // 상위 · 3B · = · 0 (firmware · 대응).
  nonce[9] = 0;
  nonce[10] = 0;
  nonce[11] = 0;
  return nonce;
}

export class SessionAead {
  private readonly key: Uint8Array;
  private sendCounter: bigint = 0n;
  private recvCounter: bigint = 0n;

  constructor(sessionKey: Uint8Array) {
    if (sessionKey.length !== 32) {
      throw new Error(`SessionAead: key must be 32B, got ${sessionKey.length}`);
    }
    // 사본 · 저장 · 호출자가 · 원본 · zeroize · 가능하도록.
    this.key = new Uint8Array(sessionKey);
  }

  /**
   * 봉인은 했지만 **전송이 확실히 실패**한 프레임의 sendCounter 를 되돌린다.
   *
   * `wrapRequestFrame` 은 write 보다 먼저 호출되므로 카운터가 이미 +1 된 상태다.
   * 여기서 BLE write 가 실패하면 모듈은 그 프레임을 아예 받지 못했는데 앱 쪽
   * counter_a_to_m 만 앞서 나가 이후 모든 요청이 GCM tag verify 에 실패한다
   * (= 세션 영구 사망). 전송 실패가 **확실한** 경우에만 호출할 것 —
   * 타임아웃은 "모듈이 처리했는데 응답만 유실" 일 수 있어 되돌리면 오히려
   * nonce 재사용이 되므로 절대 호출하면 안 된다.
   */
  rollbackSend(): void {
    if (this.sendCounter > 0n) this.sendCounter -= 1n;
  }

  /** 테스트/진단용 · 현재 카운터 스냅샷. */
  get counters(): { send: bigint; recv: bigint } {
    return { send: this.sendCounter, recv: this.recvCounter };
  }

  /**
   * 요청 · 프레임 · 봉인. `frame = [VER][OP][LEN_L][LEN_H][payload...]`.
   * 반환 · `[VER][OP][LEN_L_new][LEN_H_new][ciphertext...]` · 4B · 헤더 · plain · 유지,
   * LEN 필드는 · ciphertext(+16 tag) · 길이로 · 재기록.
   */
  wrapRequestFrame(frame: Uint8Array): Uint8Array {
    if (frame.length < AEAD_HEADER_LEN) {
      throw new Error(`SessionAead.wrapRequest: frame too short (${frame.length})`);
    }
    const payload = frame.subarray(AEAD_HEADER_LEN);
    const ctLength = payload.length + GCM_TAG_LEN;
    if (ctLength > 0xffff || (frame[2] | (frame[3] << 8)) !== payload.length) {
      throw new Error('SessionAead.wrapRequest: invalid payload length');
    }
    const out = new Uint8Array(AEAD_HEADER_LEN + ctLength);
    out.set([frame[0], frame[1], ctLength & 0xff, (ctLength >> 8) & 0xff]);
    const nonce = buildNonce(0, this.sendCounter);
    // These ops authenticate the transmitted header, including the sealed length.
    const aad = isRoomAuthorOp(frame[1]) ? out.subarray(0, AEAD_HEADER_LEN) : undefined;
    const ct = gcm(this.key, nonce, aad).encrypt(payload);
    this.sendCounter += 1n;
    out.set(ct, AEAD_HEADER_LEN);
    return out;
  }

  /**
   * 응답 · 프레임 · 복호. `wrappedFrame = [VER][OP][STATUS][LEN][ciphertext...]`.
   * 반환 · `[VER][OP][STATUS][LEN_new][plaintext...]` · LEN 필드는 · plaintext · 길이.
   *
   * 복호 실패 · (GCM · tag mismatch) · 시 · null · 반환. 호출자는 · session · 폐기.
   */
  unwrapResponseFrame(wrappedFrame: Uint8Array): Uint8Array | null {
    if (wrappedFrame.length < AEAD_HEADER_LEN + GCM_TAG_LEN) {
      return null;
    }
    const ct = wrappedFrame.subarray(AEAD_HEADER_LEN);
    if (isRoomAuthorOp(wrappedFrame[1]) && wrappedFrame[3] !== ct.length) return null;
    const aad = isRoomAuthorOp(wrappedFrame[1])
      ? wrappedFrame.subarray(0, AEAD_HEADER_LEN)
      : undefined;
    const nonce = buildNonce(1, this.recvCounter);
    let plain: Uint8Array;
    try {
      plain = gcm(this.key, nonce, aad).decrypt(ct);
    } catch {
      return null;
    }
    this.recvCounter += 1n;
    if (plain.length > 0xff) {
      plain.fill(0);
      // Response · LEN 필드 · uint8 · 초과 · 는 · 프레임 · 오염 · 신호.
      return null;
    }
    const out = new Uint8Array(AEAD_HEADER_LEN + plain.length);
    out[0] = wrappedFrame[0];
    out[1] = wrappedFrame[1];
    out[2] = wrappedFrame[2];
    out[3] = plain.length & 0xff;
    out.set(plain, AEAD_HEADER_LEN);
    plain.fill(0);
    return out;
  }

  /**
   * SessionAEAD 봉인 · notify · 복호 · header 없음 · 순수 · ciphertext+tag · 바이트.
   *
   * 응답 프레임 (`unwrapResponseFrame`) 과 · 형식 · 다름:
   * - 응답 · [VER][OP][STATUS][LEN][ct+tag]      · 4B plain header · +  ct
   * - notify · [ct+tag] · header · 없이 · 순수 · AES-GCM · 봉인 바이트만 · wire
   *
   * 펌웨어 · `binu_ob_session_encrypt(plain, len, NULL, 0, wire, ...)` · 출력 · 그대로
   * · BLE Char 6 notify · 로 전송. Char 6 · payload · 헤더 규약 · 없음 · 순수 봉인.
   *
   * counter · `recvCounter` · 공유 · (module→app 방향 · 모든 봉인 · 하나의 counter).
   * 응답 · notify · 순서 · 도착 · 반드시 · 정합 · 되어야 · 복호 성공. Tag verify fail ·
   * null 반환 · counter · 미증가.
   */
  unwrapNotify(wrappedBytes: Uint8Array): Uint8Array | null {
    if (wrappedBytes.length < GCM_TAG_LEN) {
      return null;
    }
    const nonce = buildNonce(1, this.recvCounter);
    let plain: Uint8Array;
    try {
      plain = gcm(this.key, nonce).decrypt(wrappedBytes);
    } catch {
      return null;
    }
    this.recvCounter += 1n;
    return plain;
  }

  /**
   * key · zeroize · counter · 초기화. 세션 종료 · 시 · 반드시 · 호출.
   */
  destroy(): void {
    this.key.fill(0);
    this.sendCounter = 0n;
    this.recvCounter = 0n;
  }
}
