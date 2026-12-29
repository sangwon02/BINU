/**
 * 상대가 identity 를 갈면 발신측이 세션을 버려야 한다.
 *
 * ⚠️ 회귀 방어 (2026-08-16):
 * 예전엔 로컬 세션이 있으면 상대 identity 를 다시 보지 않았다. 상대가 재설치·로그아웃·
 * 크립토 재부팅을 하면 새 identity_pub 을 등록하고 자기 세션은 사라지는데, 내가 옛
 * 세션으로 계속 보내면 봉투에 ek_pub 이 안 실린다. 상대는 세션이 없어 X3DH respond 를
 * 못 해 **전부 버린다**(`one_to_one.ek_pub required for X3DH respond`). 겉봉투는 새
 * pub 으로 봉인돼 열리므로 에러가 Sealed Sender 층이 아니라 X3DH 층에서 나고, 상대
 * 화면에는 아무것도 안 뜬다. 알려 줄 경로도 없어 영구 단방향 불통이 된다.
 *
 * AD 는 `개시자 pub || 응답자 pub` 이라 **역할에 따라 상대 pub 의 자리가 바뀐다.**
 * 자리를 고정해 보면 내가 응답자였던 세션을 전부 "회전됨" 으로 오판해 멀쩡한 세션을
 * 버린다 — 그래서 두 반쪽 중 하나와 맞는지로 본다.
 */

import { sessionMatchesPeerIdentity } from '@/features/chats/use-normal-conversation';

function ad(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  out.set(first, 0);
  out.set(second, 32);
  return out;
}

const MINE = new Uint8Array(32).fill(0x11);
const PEER = new Uint8Array(32).fill(0x22);
const PEER_ROTATED = new Uint8Array(32).fill(0x33);

describe('sessionMatchesPeerIdentity', () => {
  it('내가 개시자였던 세션 — 상대 pub 이 뒤 32B', () => {
    const session = { associatedData: ad(MINE, PEER) };
    expect(sessionMatchesPeerIdentity(session, PEER)).toBe(true);
    expect(sessionMatchesPeerIdentity(session, PEER_ROTATED)).toBe(false);
  });

  it('내가 응답자였던 세션 — 상대 pub 이 앞 32B (자리를 고정하면 오판하는 자리)', () => {
    const session = { associatedData: ad(PEER, MINE) };
    expect(sessionMatchesPeerIdentity(session, PEER)).toBe(true);
    expect(sessionMatchesPeerIdentity(session, PEER_ROTATED)).toBe(false);
  });

  it('AD 길이가 예상과 다르면 통과시킨다 — 멀쩡한 세션을 버리지 않는다(fail-open)', () => {
    expect(sessionMatchesPeerIdentity({ associatedData: new Uint8Array(10) }, PEER)).toBe(true);
  });

  it('상대 pub 길이가 이상해도 통과시킨다', () => {
    const session = { associatedData: ad(MINE, PEER) };
    expect(sessionMatchesPeerIdentity(session, new Uint8Array(5))).toBe(true);
  });

  it('한 바이트만 달라도 회전으로 본다', () => {
    const almost = new Uint8Array(32).fill(0x22);
    almost[31] = 0x23;
    expect(sessionMatchesPeerIdentity({ associatedData: ad(MINE, PEER) }, almost)).toBe(false);
  });
});
