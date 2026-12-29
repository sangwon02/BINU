import { isGroupRoomId, isSecretGroupRoomId } from './group-model';
import { bodyForGate, peerGateOf, usePeerModuleGateStore } from './module-gate-peer';
import { useNormalGroupStore } from './normal-group-store-instance';
import { useNormalSignalMessageStore } from './normal-signal-message-store-instance';

/** (방 · 작성자)마다 한 줄 — 켬/끔 신호가 겹쳐 와도(재접속 때 연달아 재생) 순서대로 하나씩 적용한다. */
const lanes = new Map<string, Promise<unknown>>();

/**
 * 상대의 '모듈 없으면 가리기' 신호를 받았다 (2026-11-03) — 그 방에 저장된 상대 글 중 `at` 이전 것을 켰으면
 * 보호 표시로 싸고, 껐으면 푼다. 그 뒤로는 화면이 평소처럼 상대 모듈 상태를 보고 보이거나 가린다.
 *
 * 일반 1:1(방 id = 상대 username) · 일반 단톡만. 비밀 대화는 원래 모듈이 있어야 열려서 건드리지 않는다.
 * 같은 신호가 다시 오거나 옛 신호가 늦게 오면 아무것도 안 한다(`record`). 다시 쓰기는 그때의 **마지막 기록**을
 * 따른다 — 앞 신호의 다시 쓰기가 끝나기 전에 새 신호가 와도 결과가 마지막 신호와 같다. 다시 쓰기에 실패하면
 * 기록을 되돌려 같은 신호가 다시 오면 다시 적용되게 한다. 바꾼 줄 수를 돌려준다.
 */
export function applyPeerModuleGate(
  room: string,
  author: string,
  on: boolean,
  at: number,
): Promise<number> {
  if (room === '' || author === '' || !Number.isFinite(at)) return Promise.resolve(0);
  if (isSecretGroupRoomId(room) || /^s[de]_/.test(room)) return Promise.resolve(0);
  const key = `${room}\n${author.toLowerCase()}`;
  const prev = lanes.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(() => applyNow(room, author, on, at));
  lanes.set(key, run);
  // 실패해도 줄은 비운다 — `finally` 로 걸면 실패가 두 번째 약속으로 새어 처리되지 않은 거절이 된다.
  const release = () => {
    if (lanes.get(key) === run) lanes.delete(key);
  };
  run.then(release, release);
  return run;
}

async function applyNow(room: string, author: string, on: boolean, at: number): Promise<number> {
  const store = usePeerModuleGateStore.getState();
  if (!store.hydrated) await store.hydrate();
  const before = peerGateOf(room, author);
  if (!usePeerModuleGateStore.getState().record(room, author, { on, at })) return 0;
  // 지금의 마지막 기록대로 — 줄마다 다시 보지 않아도 이 줄에서는 하나씩만 돈다.
  const gate = peerGateOf(room, author) ?? { on, at };
  const rewrite = (row: { bodyText: string | null; timestamp: number }) =>
    row.bodyText === null || row.bodyText.length === 0 || row.timestamp > gate.at
      ? null
      : bodyForGate(row.bodyText, author, gate.on);
  try {
    if (isGroupRoomId(room)) {
      return await useNormalGroupStore.getState().rewriteAuthorRows(room, author, rewrite);
    }
    return await useNormalSignalMessageStore.getState().rewriteAuthorRows(room, author, rewrite);
  } catch (err) {
    // 못 바꿨다 — 기록을 되돌려, 서버가 같은 신호를 다시 주면(재접속 재생) 다시 적용되게 한다.
    usePeerModuleGateStore.getState().restore(room, author, before);
    throw err;
  }
}
