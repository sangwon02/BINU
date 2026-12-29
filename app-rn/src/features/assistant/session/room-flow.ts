import type { MemoryEdit, RoomMemory } from '../memory/room-memory';
import type { ChatMsg } from '../executor/apply-plan';
import { EpisodeRoomSession, type EpisodeStateJSON } from './episode-session';
import { RoomSession, type Begun, type Committed } from './room-session';

/**
 * 방 하나의 판정 흐름 — 분석기가 형식(고정 창 · 에피소드)과 무관하게 같은 순서로 쓴다: 메시지마다 `begin` →
 * (경로가 있으면) 판정 → `commit`. 형식은 지금 쓰는 모델의 템플릿이 정한다(`sessionFormat`).
 *
 * - `v1`: 고정 창(`RoomSession`) — 대상 · 직전 2개 · 방별 기억.
 * - `ep`: 약속 에피소드(`EpisodeRoomSession`) — 열린 에피소드의 줄 · `[room]` · `[plan]`.
 */

export type SessionFormat = 'v1' | 'ep';

export interface RoomFlow {
  readonly format: SessionFormat;
  readonly memory: RoomMemory;
  begin(msg: ChatMsg, recent: ChatMsg[]): Begun;
  commit(begun: Begun, label?: unknown): Committed;
  /** 메시지가 지워졌거나 고쳐졌다 — 그 메시지를 근거로 한 기억(과 그 줄이 있는 에피소드)을 잊는다. */
  forget(seq: number): void;
  /** 방 설정에서 기억을 지웠다 — 열린 에피소드의 `[room]` 에서도 뺀다. */
  drop(item: MemoryEdit): void;
  /** 원문을 아직 못 채운 에피소드 줄의 방 안 번호. */
  unhydrated(): number[];
  /** 채운 에피소드 줄 원문(방 안 번호 → 글) — 저장 모양(원문 없음)으로 되돌린 흐름을 다시 채울 때. */
  lineTexts(): Map<number, string>;
  /**
   * 다시 연 뒤 저장에 없는 원문(에피소드 줄)을 채운다. `textOf` 가 글을 주면 채우고, null(메시지가 없다)이면 그 줄을
   * 빼고, undefined(지금은 모름)면 그대로 둔다.
   */
  hydrate(textOf: (seq: number) => string | null | undefined): void;
  /** 저장할 에피소드 상태 — 고정 창은 null. */
  episodeState(): EpisodeStateJSON | null;
}

export function createRoomFlow(
  format: SessionFormat,
  memory: RoomMemory,
  episode: EpisodeStateJSON | null,
  { group }: { group: boolean },
): RoomFlow {
  if (format === 'ep') return new EpisodeRoomSession({ memory, group, state: episode });
  return new RoomSession(undefined, undefined, memory);
}
