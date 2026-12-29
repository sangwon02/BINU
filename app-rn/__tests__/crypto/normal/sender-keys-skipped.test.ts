/**
 * 단톡 키 — 건너뛴 번호 보관 · 늦게 온 키 (2026-11-11 · 운영 단톡 "서로 안 보임").
 *
 * - 순서가 뒤바뀌어 앞 번호가 나중에 와도 연다(보관 키). 한 번 연 번호는 다시 열리지 않는다.
 * - 같은 체인의 **옛** 키가 늦게 와도 체인을 되돌리지 않는다.
 * - 같은 체인의 **새** 키가 오면 그 사이 번호의 키를 보관해, 그 사이 메시지도 연다.
 * - 다른 체인(새 설치)의 키는 예전처럼 새로 깐다.
 * - 보관 개수에는 상한이 있고, 저장 · 불러오기(JSON)에서 그대로 살아남는다.
 */
import { leaveGroup } from '@/crypto/normal/sender-keys';
import {
  SKIPPED_KEYS_MAX,
  groupRecv,
  initOwnSenderChain,
  groupSend,
  installSenderChainSeed,
  Replay,
  type GroupEncodedMessage,
} from '@/crypto/normal/sender-keys/sender-keys';
import {
  decodeSenderChainState,
  encodeSenderChainState,
} from '@/crypto/normal/session-store/serialization';
import type { SenderChainState } from '@/crypto/normal/session-store/session-store';

const enc = new TextEncoder();
const dec = new TextDecoder();

function member(_label: number): { state: SenderChainState } {
  const own = initOwnSenderChain();
  return {
    state: {
      ownChain: {
        chainKey: own.chainKey,
        signingPriv: own.signingPriv,
        signingPub: own.signingPub,
        messageNumber: own.messageNumber,
      },
      otherChains: new Map(),
    },
  };
}

function seedOf(state: SenderChainState) {
  return {
    chainKey: new Uint8Array(state.ownChain.chainKey),
    signingPub: new Uint8Array(state.ownChain.signingPub),
    messageNumber: state.ownChain.messageNumber,
  };
}

async function sendMany(state: SenderChainState, n: number) {
  const envs: GroupEncodedMessage[] = [];
  let s = state;
  for (let i = 0; i < n; i++) {
    const out = await groupSend(s, 'g', 'alice', enc.encode(`m${i}`));
    s = out.stateNext;
    envs.push(out.envelope);
  }
  return { envs, state: s };
}

it('뒤바뀐 순서 — 뒤 번호를 먼저 열어도 앞 번호를 연다, 두 번은 안 열린다', async () => {
  const alice = member(1);
  let bob = installSenderChainSeed(member(2).state, 'alice', seedOf(alice.state));
  const { envs } = await sendMany(alice.state, 3);

  const r2 = await groupRecv(bob, envs[2]!);
  bob = r2.stateNext;
  const r0 = await groupRecv(bob, envs[0]!);
  bob = r0.stateNext;
  expect(dec.decode(r0.plaintext)).toBe('m0');
  await expect(groupRecv(bob, envs[0]!)).rejects.toBeInstanceOf(Replay);
  const r1 = await groupRecv(bob, envs[1]!);
  expect(dec.decode(r1.plaintext)).toBe('m1');
});

it('같은 체인의 옛 키가 늦게 와도 되돌리지 않는다 — 이미 연 번호는 계속 막힌다', async () => {
  const alice = member(3);
  const oldSeed = seedOf(alice.state);
  let bob = installSenderChainSeed(member(4).state, 'alice', oldSeed);
  const { envs } = await sendMany(alice.state, 2);
  bob = (await groupRecv(bob, envs[0]!)).stateNext;
  bob = (await groupRecv(bob, envs[1]!)).stateNext;

  bob = installSenderChainSeed(bob, 'alice', oldSeed);

  expect(bob.otherChains.get('alice')!.messageNumber).toBe(2);
  await expect(groupRecv(bob, envs[0]!)).rejects.toBeInstanceOf(Replay);
});

it('같은 체인의 새 키가 오면 그 사이 메시지도 연다', async () => {
  const alice = member(5);
  let bob = installSenderChainSeed(member(6).state, 'alice', seedOf(alice.state));
  const { envs, state: aliceAfter } = await sendMany(alice.state, 3);

  // bob 은 아무것도 못 받은 채 새 키(번호 3)를 받는다.
  bob = installSenderChainSeed(bob, 'alice', seedOf(aliceAfter));
  expect(bob.otherChains.get('alice')!.messageNumber).toBe(3);

  for (let i = 0; i < 3; i++) {
    const r = await groupRecv(bob, envs[i]!);
    bob = r.stateNext;
    expect(dec.decode(r.plaintext)).toBe(`m${i}`);
  }
  const after = await groupSend(aliceAfter, 'g', 'alice', enc.encode('m3'));
  expect(dec.decode((await groupRecv(bob, after.envelope)).plaintext)).toBe('m3');
});

it('다른 체인(새 설치)의 키는 새로 깔고 옛 보관 키는 버린다', async () => {
  const alice = member(7);
  let bob = installSenderChainSeed(member(8).state, 'alice', seedOf(alice.state));
  const { envs } = await sendMany(alice.state, 3);
  bob = (await groupRecv(bob, envs[2]!)).stateNext;
  expect(bob.otherChains.get('alice')!.skipped?.size).toBe(2);

  const reinstalled = member(9);
  bob = installSenderChainSeed(bob, 'alice', seedOf(reinstalled.state));
  const chain = bob.otherChains.get('alice')!;
  expect(chain.messageNumber).toBe(0);
  expect(chain.skipped).toBeUndefined();
});

it('보관 개수 상한 — 넘치면 오래된 번호부터 버린다', async () => {
  const alice = member(10);
  let bob = installSenderChainSeed(member(11).state, 'alice', seedOf(alice.state));
  const { envs } = await sendMany(alice.state, SKIPPED_KEYS_MAX + 6);
  bob = (await groupRecv(bob, envs[SKIPPED_KEYS_MAX + 5]!)).stateNext;
  const skipped = bob.otherChains.get('alice')!.skipped!;
  expect(skipped.size).toBe(SKIPPED_KEYS_MAX);
  expect(skipped.has(0)).toBe(false);
  expect(skipped.has(SKIPPED_KEYS_MAX + 4)).toBe(true);
  await expect(groupRecv(bob, envs[0]!)).rejects.toBeInstanceOf(Replay);
});

it('저장 · 불러오기 — 보관 키가 살아남고, 예전 모양(보관 키 없음)도 그대로 읽는다', async () => {
  const alice = member(12);
  let bob = installSenderChainSeed(member(13).state, 'alice', seedOf(alice.state));
  const { envs } = await sendMany(alice.state, 3);
  bob = (await groupRecv(bob, envs[2]!)).stateNext;

  const reloaded = decodeSenderChainState(encodeSenderChainState(bob));
  expect(reloaded.otherChains.get('alice')!.skipped?.size).toBe(2);
  expect(dec.decode((await groupRecv(reloaded, envs[1]!)).plaintext)).toBe('m1');

  const legacy = JSON.parse(encodeSenderChainState(bob)) as {
    otherChains: Record<string, Record<string, unknown>>;
  };
  delete legacy.otherChains.alice!.skipped;
  const old = decodeSenderChainState(JSON.stringify(legacy));
  expect(old.otherChains.get('alice')!.skipped).toBeUndefined();
  await expect(groupRecv(old, envs[1]!)).rejects.toBeInstanceOf(Replay);
});

// 검토 지적 (2026-11-11): 최신 키가 먼저 깔리고 처음 키가 늦게 오면, 그 앞 메시지를 영영 못 열었다.
it('최신 키 뒤에 처음 키가 늦게 와도 그 앞 메시지를 연다 — 이미 연 번호는 다시 안 열린다', async () => {
  const alice = member(14);
  const firstSeed = seedOf(alice.state);
  const { envs } = await sendMany(alice.state, 4);
  // 번호 2 의 키가 먼저 온다 — 0 · 1 은 한 번도 본 적이 없다.
  const midState = (await sendMany(alice.state, 2)).state;
  let bob = installSenderChainSeed(member(15).state, 'alice', seedOf(midState));
  expect(bob.otherChains.get('alice')!.firstNumber).toBe(2);

  // 번호 2 를 연다.
  bob = (await groupRecv(bob, envs[2]!)).stateNext;

  // 처음 키(번호 0)가 늦게 온다 — 0 · 1 의 키만 만들어 보관하고, 체인은 되돌리지 않는다.
  bob = installSenderChainSeed(bob, 'alice', firstSeed);
  expect(bob.otherChains.get('alice')!.messageNumber).toBe(3);
  expect(bob.otherChains.get('alice')!.firstNumber).toBe(0);

  const r0 = await groupRecv(bob, envs[0]!);
  bob = r0.stateNext;
  expect(dec.decode(r0.plaintext)).toBe('m0');
  const r1 = await groupRecv(bob, envs[1]!);
  bob = r1.stateNext;
  expect(dec.decode(r1.plaintext)).toBe('m1');
  // 이미 연 2 와, 방금 연 0 은 다시 안 열린다.
  await expect(groupRecv(bob, envs[2]!)).rejects.toBeInstanceOf(Replay);
  await expect(groupRecv(bob, envs[0]!)).rejects.toBeInstanceOf(Replay);
  // 뒤 번호는 그대로 이어진다.
  expect(dec.decode((await groupRecv(bob, envs[3]!)).plaintext)).toBe('m3');
});

it('처음 번호를 모르는 예전 체인은 늦게 온 옛 키를 쓰지 않는다(이미 연 번호를 다시 열지 않게)', async () => {
  const alice = member(16);
  const firstSeed = seedOf(alice.state);
  const { envs } = await sendMany(alice.state, 2);
  let bob = installSenderChainSeed(member(17).state, 'alice', firstSeed);
  bob = (await groupRecv(bob, envs[0]!)).stateNext;
  bob = (await groupRecv(bob, envs[1]!)).stateNext;
  // 예전 앱이 저장한 체인 — firstNumber 가 없다.
  delete bob.otherChains.get('alice')!.firstNumber;

  bob = installSenderChainSeed(bob, 'alice', firstSeed);

  expect(bob.otherChains.get('alice')!.skipped).toBeUndefined();
  await expect(groupRecv(bob, envs[0]!)).rejects.toBeInstanceOf(Replay);
});

// 검토 지적 (2026-11-11): 다른 멤버가 나갈 때 체인을 다시 짜면서 남는 사람의 보관 키가 사라졌다.
it('다른 멤버가 나가도 남는 사람의 보관 키는 그대로다', async () => {
  const alice = member(18);
  const { envs } = await sendMany(alice.state, 2);
  let bob = installSenderChainSeed(member(19).state, 'alice', seedOf(alice.state));
  bob = installSenderChainSeed(bob, 'carol', seedOf(member(20).state));
  bob = (await groupRecv(bob, envs[1]!)).stateNext;
  expect(bob.otherChains.get('alice')!.skipped?.size).toBe(1);

  const { newState } = leaveGroup({
    state: bob,
    groupId: 'g',
    callerId: 'bob',
    leavingMemberId: 'carol',
    remainingMemberIds: ['alice'],
  });

  expect(newState.otherChains.has('carol')).toBe(false);
  expect(newState.otherChains.get('alice')!.skipped?.size).toBe(1);
  expect(dec.decode((await groupRecv(newState, envs[0]!)).plaintext)).toBe('m0');
});
