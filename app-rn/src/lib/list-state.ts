/**
 * Derives the visual state of a data list (chats, friends, requests) from its
 * query flags + item count, so every list renders consistent loading / empty /
 * error / retry affordances. Pure + unit-tested; the views render from it.
 *
 * `enum` is banned by the skill conventions, so states are an `as const` map.
 * Data-present always wins: a non-empty list is never hidden behind a loading or
 * error screen (a background refetch/error surfaces via the RefreshControl, not a
 * full takeover).
 */
export const LIST_STATE = {
  loading: 'LOADING',
  error: 'ERROR',
  empty: 'EMPTY',
  ready: 'READY',
} as const;
export type ListState = (typeof LIST_STATE)[keyof typeof LIST_STATE];

export interface ListStateInput {
  isLoading: boolean;
  isError: boolean;
  count: number;
}

export function deriveListState(input: ListStateInput): ListState {
  if (input.count > 0) return LIST_STATE.ready;
  if (input.isLoading) return LIST_STATE.loading;
  if (input.isError) return LIST_STATE.error;
  return LIST_STATE.empty;
}
