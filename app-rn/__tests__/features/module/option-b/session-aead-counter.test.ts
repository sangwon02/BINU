/**
 * SessionAead · nonce counter 불변식.
 *
 * ⚠️ 회귀 방어: nonce = [direction(1B)][counter(11B LE)] 라서 counter 가 앱과
 * 모듈 사이에서 1 이라도 어긋나면 이후 **모든** 요청이 GCM tag verify 에 실패한다
 * (세션 영구 사망). `wrapRequestFrame` 은 BLE write 보다 먼저 호출돼 counter 를
 * 미리 +1 하므로, write 가 실패하면 반드시 되돌려야 한다.
 */

import { SessionAead } from '@/features/module/option-b/session-aead';

const KEY = new Uint8Array(32).fill(7);

/** `[VER][OP][LEN_L][LEN_H][payload...]` 프레임 조립. */
function frame(op: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0x01;
  out[1] = op;
  out[2] = payload.length & 0xff;
  out[3] = (payload.length >> 8) & 0xff;
  out.set(payload, 4);
  return out;
}

describe('SessionAead · sendCounter 정합', () => {
  it('연속 봉인은 매번 다른 ciphertext 를 낸다 (nonce 가 전진한다)', () => {
    const aead = new SessionAead(KEY);
    const f = frame(0x40, new Uint8Array([1, 2, 3]));
    const a = aead.wrapRequestFrame(f);
    const b = aead.wrapRequestFrame(f);
    expect(aead.counters.send).toBe(2n);
    // 같은 평문이라도 nonce 가 달라 ciphertext 는 달라야 한다. 같다면 nonce 재사용.
    expect(Array.from(a)).not.toEqual(Array.from(b));
  });

  it('rollbackSend 후 같은 프레임을 다시 봉인하면 직전과 바이트가 동일하다', () => {
    const aead = new SessionAead(KEY);
    const f = frame(0x40, new Uint8Array([9, 9, 9, 9]));

    const first = aead.wrapRequestFrame(f);
    expect(aead.counters.send).toBe(1n);

    // write 가 실패했다고 가정 — 모듈은 이 프레임을 받지 못했다.
    aead.rollbackSend();
    expect(aead.counters.send).toBe(0n);

    // 되돌렸으니 다음 봉인은 모듈이 기다리는 counter=0 nonce 를 다시 쓴다.
    const retry = aead.wrapRequestFrame(f);
    expect(Array.from(retry)).toEqual(Array.from(first));
  });

  it('rollbackSend 는 0 밑으로 내려가지 않는다', () => {
    const aead = new SessionAead(KEY);
    aead.rollbackSend();
    aead.rollbackSend();
    expect(aead.counters.send).toBe(0n);
  });

  it('recvCounter 는 복호 성공 시에만 전진한다 (실패 프레임에 소비되지 않는다)', () => {
    const aead = new SessionAead(KEY);
    const garbage = new Uint8Array(4 + 16 + 8); // 헤더 + tag 길이는 채우되 내용은 쓰레기.
    expect(aead.unwrapResponseFrame(garbage)).toBeNull();
    expect(aead.counters.recv).toBe(0n);
  });

  it('destroy 는 counter 를 초기화한다', () => {
    const aead = new SessionAead(KEY);
    aead.wrapRequestFrame(frame(0x40, new Uint8Array([1])));
    aead.destroy();
    expect(aead.counters.send).toBe(0n);
    expect(aead.counters.recv).toBe(0n);
  });
});
