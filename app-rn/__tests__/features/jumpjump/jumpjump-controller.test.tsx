/**
 * 점프점프 시계 (2026-11-12) — 상대 쪽 변화(작성 중 표시가 뜨고 짐 · 상대 메시지 도착)로 숨으면 2초,
 * 사람이 만지거나 내 화면이 바뀌면 지금처럼 4초 뒤에 다시 나오려 한다.
 *
 * 나오려는 순간마다 `isBusy(now, peerWait)` 를 먼저 묻는다 — 그 호출 시각과 `peerWait` 로 시계를 본다.
 * 무대가 없어 실제로 그리지는 않는다(재기 단계에서 접는다).
 */
import { act, renderHook } from '@testing-library/react-native';

import { IDLE_MS, PEER_IDLE_MS } from '@/features/jumpjump/jumpjump-model';
import { useJumpJumpSettings } from '@/features/jumpjump/jumpjump-settings';
import { useJumpJumpController } from '@/features/jumpjump/jumpjump-scope';

interface Props {
  signature: string;
  peerCount: number | null;
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  useJumpJumpSettings.getState().setEnabled(true);
});

async function setup(busyWhilePeer: number[] = [], initialPeerCount: number | null = null) {
  const t0 = Date.now();
  const calls: { at: number; peerWait: boolean }[] = [];
  const isBusy = (now: number, peerWait: boolean) => {
    calls.push({ at: now - t0, peerWait });
    return peerWait && busyWhilePeer.includes(now - t0);
  };
  const hook = await renderHook(
    (p: Props) => useJumpJumpController({ enabled: true, isBusy, ...p }),
    { initialProps: { signature: 's0', peerCount: initialPeerCount } },
  );
  const advance = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  };
  return { calls, hook, advance };
}

it('처음에는 4초 뒤에 나오려 한다', async () => {
  const { calls, advance } = await setup();
  await advance(IDLE_MS - 1);
  expect(calls).toEqual([]);
  await advance(1);
  expect(calls).toEqual([{ at: IDLE_MS, peerWait: false }]);
});

it('작성 중 표시가 뜨고 지면 2초 뒤에 다시 나오려 한다', async () => {
  const { calls, hook, advance } = await setup();
  await advance(5000);
  await act(async () => {
    hook.result.current.peerActivity();
  });
  await advance(PEER_IDLE_MS);
  expect(calls.at(-1)).toEqual({ at: 5000 + PEER_IDLE_MS, peerWait: true });
});

it('방금 만졌으면 상대 쪽 변화가 그 4초를 줄이지 않는다', async () => {
  const { calls, hook, advance } = await setup();
  await advance(1000);
  await act(async () => {
    hook.result.current.onScroll();
  });
  await advance(1000);
  await act(async () => {
    hook.result.current.peerActivity();
  });
  await advance(10_000);
  expect(calls).toEqual([{ at: 1000 + IDLE_MS, peerWait: true }]);
});

it('상대 메시지 도착은 2초, 내 화면 변화 · 삭제는 4초, 방을 열어 처음 채워질 때는 4초', async () => {
  const { calls, hook, advance } = await setup();
  // 방을 열어 목록이 처음 채워짐(빈 목록 → 상대 메시지 1) — 도착으로 보지 않는다.
  await advance(1000);
  await hook.rerender({ signature: 's1', peerCount: 1 });
  await advance(IDLE_MS);
  expect(calls.at(-1)).toEqual({ at: 1000 + IDLE_MS, peerWait: false });

  // 상대 메시지 도착 — 목록 signature 도 함께 바뀌지만 2초.
  await advance(1000);
  await hook.rerender({ signature: 's2', peerCount: 2 });
  await advance(PEER_IDLE_MS);
  expect(calls.at(-1)).toEqual({ at: 6000 + PEER_IDLE_MS, peerWait: true });

  // 내가 보냄 · 입력 — 상대 메시지 수는 그대로라 4초.
  await advance(1000);
  await hook.rerender({ signature: 's3', peerCount: 2 });
  await advance(IDLE_MS - 1);
  expect(calls.at(-1)?.at).toBe(6000 + PEER_IDLE_MS);
  await advance(1);
  expect(calls.at(-1)).toEqual({ at: 9000 + IDLE_MS, peerWait: false });

  // 상대 메시지가 지워짐(수가 줄어듦) — 예전처럼 4초.
  await hook.rerender({ signature: 's4', peerCount: 1 });
  await advance(IDLE_MS);
  expect(calls.at(-1)).toEqual({ at: 13_000 + IDLE_MS, peerWait: false });
});

it('댓글처럼 목록 모양은 그대로여도 상대 메시지가 늘면 2초', async () => {
  const { calls, hook, advance } = await setup([], 3);
  await advance(5000);
  await hook.rerender({ signature: 's0', peerCount: 4 });
  await advance(PEER_IDLE_MS);
  expect(calls.at(-1)).toEqual({ at: 5000 + PEER_IDLE_MS, peerWait: true });
});

it('내 메시지만 있던 방에 상대가 처음 보내도 2초', async () => {
  const { calls, hook, advance } = await setup([], 0);
  await advance(5000);
  await hook.rerender({ signature: 's1', peerCount: 1 });
  await advance(PEER_IDLE_MS);
  expect(calls.at(-1)).toEqual({ at: 5000 + PEER_IDLE_MS, peerWait: true });
});

it('상대 메시지를 아직 끄는 중이면 4초를 다시 잴 것 없이 끝나는 대로 다시 본다', async () => {
  const { calls, hook, advance } = await setup([5000 + PEER_IDLE_MS, 5000 + PEER_IDLE_MS + 200]);
  await advance(5000);
  await act(async () => {
    hook.result.current.peerActivity();
  });
  await advance(PEER_IDLE_MS + 400);
  expect(calls.slice(-3)).toEqual([
    { at: 7000, peerWait: true },
    { at: 7200, peerWait: true },
    { at: 7400, peerWait: true },
  ]);
});

it('설정에서 끄면 나오지 않고, 다시 켜면 4초 뒤부터 나오려 한다', async () => {
  useJumpJumpSettings.getState().setEnabled(false);
  const { calls, hook, advance } = await setup();
  await advance(10_000);
  await act(async () => {
    hook.result.current.peerActivity();
  });
  await advance(10_000);
  expect(calls).toEqual([]);
  await act(async () => {
    useJumpJumpSettings.getState().setEnabled(true);
  });
  await advance(IDLE_MS);
  expect(calls).toEqual([{ at: 20_000 + IDLE_MS, peerWait: false }]);
});
