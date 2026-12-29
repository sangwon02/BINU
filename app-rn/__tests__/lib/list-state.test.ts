import { LIST_STATE, deriveListState } from '@/lib/list-state';

describe('deriveListState', () => {
  it('is READY whenever there is data — even mid-refetch or after a stale error', () => {
    expect(deriveListState({ isLoading: false, isError: false, count: 3 })).toBe(LIST_STATE.ready);
    // data present: never hide it behind a loading/error screen
    expect(deriveListState({ isLoading: true, isError: false, count: 3 })).toBe(LIST_STATE.ready);
    expect(deriveListState({ isLoading: false, isError: true, count: 3 })).toBe(LIST_STATE.ready);
    // strongest case (8th truth-table cell): both flags set AND data present → still READY.
    expect(deriveListState({ isLoading: true, isError: true, count: 3 })).toBe(LIST_STATE.ready);
  });

  it('is LOADING on the first fetch with no data yet', () => {
    expect(deriveListState({ isLoading: true, isError: false, count: 0 })).toBe(LIST_STATE.loading);
  });

  it('is ERROR when the fetch failed and there is no data to show', () => {
    expect(deriveListState({ isLoading: false, isError: true, count: 0 })).toBe(LIST_STATE.error);
  });

  it('is EMPTY when the fetch succeeded but returned nothing', () => {
    expect(deriveListState({ isLoading: false, isError: false, count: 0 })).toBe(LIST_STATE.empty);
  });

  it('prioritizes loading over error on the very first load', () => {
    expect(deriveListState({ isLoading: true, isError: true, count: 0 })).toBe(LIST_STATE.loading);
  });
});
