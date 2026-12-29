import { act, renderHook } from '@testing-library/react-native';

import { ApiRequestError } from '@/api/client';

import {
  __testing,
  peerRecipeOf,
  refreshPeerRecipes,
  syncMyRecipe,
  useAvatarSync,
  usePeerRecipe,
  usePeerRecipeStore,
} from '../peer-recipes';
import { DEFAULT_RECIPE, type PixelRecipe } from '../pixel-recipe';
import { clearCharacterStorage, loadPeerRecipesRaw, saveCharacterRecipe } from '../pixel-storage';

const mockRequest = jest.fn();
let mockToken: string | null = 'tok';
jest.mock('@/api/client', () => {
  const actual = jest.requireActual('@/api/client');
  return {
    ...actual,
    apiClient: { request: (...args: unknown[]) => mockRequest(...args) },
    getAuthToken: () => mockToken,
  };
});

const CUSTOM: PixelRecipe = { ...DEFAULT_RECIPE, hairC: 3, cloth: 2, tile: 4 };

beforeEach(() => {
  mockRequest.mockReset();
  mockToken = 'tok';
  clearCharacterStorage();
  __testing.reset();
});

describe('refreshPeerRecipes', () => {
  it('stores the server recipe and returns it for drawing', async () => {
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await refreshPeerRecipes(['hana']);
    expect(mockRequest).toHaveBeenCalledWith(
      '/pixel-recipes/query',
      expect.objectContaining({
        method: 'POST',
        body: { usernames: ['hana'] },
        skipUnauthorizedHandler: true,
      }),
    );
    expect(peerRecipeOf('hana')).toEqual(CUSTOM);
    expect(peerRecipeOf('HANA')).toEqual(CUSTOM);
    expect(loadPeerRecipesRaw()).toContain('hana');
  });

  it('falls back (null) when the peer has no recipe on the server', async () => {
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await refreshPeerRecipes(['hana']);
    mockRequest.mockResolvedValueOnce({ recipes: [] });
    await refreshPeerRecipes(['hana'], { force: true, now: Date.now() + 60_000 });
    expect(peerRecipeOf('hana')).toBeNull();
  });

  it('sanitizes broken server values field by field', async () => {
    mockRequest.mockResolvedValueOnce({
      recipes: [{ username: 'hana', recipe: { ...CUSTOM, hair: 'no-such-hair', skin: 999 } }],
    });
    await refreshPeerRecipes(['hana']);
    const got = peerRecipeOf('hana')!;
    expect(got.hair).toBe(DEFAULT_RECIPE.hair);
    expect(got.skin).toBe(DEFAULT_RECIPE.skin);
    expect(got.hairC).toBe(3);
  });

  it('skips fresh entries and refetches stale or forced ones', async () => {
    const t0 = Date.now();
    mockRequest.mockResolvedValue({ recipes: [] });
    await refreshPeerRecipes(['hana'], { now: t0 });
    await refreshPeerRecipes(['hana'], { now: t0 + 1_000 });
    await refreshPeerRecipes(['hana'], { force: true, now: t0 + 1_000 });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await refreshPeerRecipes(['hana'], { force: true, now: t0 + 11_000 });
    expect(mockRequest).toHaveBeenCalledTimes(2);
    await refreshPeerRecipes(['hana'], { now: t0 + 6 * 60_000 });
    expect(mockRequest).toHaveBeenCalledTimes(3);
  });

  it('keeps the cached look and stays quiet on network errors', async () => {
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await refreshPeerRecipes(['hana']);
    mockRequest.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    await expect(
      refreshPeerRecipes(['hana'], { force: true, now: Date.now() + 60_000 }),
    ).resolves.toBeUndefined();
    expect(peerRecipeOf('hana')).toEqual(CUSTOM);
  });

  it('backs off on an old server (404) without breaking anything', async () => {
    const t0 = Date.now();
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    await refreshPeerRecipes(['hana'], { now: t0 });
    await refreshPeerRecipes(['minjae'], { now: Date.now() + 1_000 });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(peerRecipeOf('hana')).toBeNull();
  });

  it('drops cached recipes when the server rolls back to an old version (404)', async () => {
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await refreshPeerRecipes(['hana']);
    expect(peerRecipeOf('hana')).toEqual(CUSTOM);
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    await refreshPeerRecipes(['hana'], { force: true, now: Date.now() + 60_000 });
    expect(peerRecipeOf('hana')).toBeNull();
    expect(loadPeerRecipesRaw()).toBe('{}');
  });

  it('a request from the previous account does not block the new account', async () => {
    mockRequest.mockReturnValueOnce(new Promise(() => undefined));
    void refreshPeerRecipes(['hana']);
    clearCharacterStorage();
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await refreshPeerRecipes(['hana']);
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(peerRecipeOf('hana')).toEqual(CUSTOM);
  });

  it('does nothing while signed out', async () => {
    mockToken = null;
    await refreshPeerRecipes(['hana']);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('drops the cache when another account signs in', async () => {
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await refreshPeerRecipes(['hana']);
    clearCharacterStorage();
    expect(peerRecipeOf('hana')).toBeNull();
    expect(usePeerRecipeStore.getState().entries).toEqual({});
  });

  it('ignores a response that lands after an account switch', async () => {
    let resolve!: (v: unknown) => void;
    mockRequest.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const pending = refreshPeerRecipes(['hana']);
    clearCharacterStorage();
    resolve({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await pending;
    expect(peerRecipeOf('hana')).toBeNull();
  });
});

describe('syncMyRecipe', () => {
  it('uploads a saved recipe once per launch and skips an unchanged one', async () => {
    saveCharacterRecipe('jun', CUSTOM);
    mockRequest.mockResolvedValue({ username: 'jun', version: 1 });
    await syncMyRecipe('jun');
    await syncMyRecipe('jun');
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      '/me/pixel-recipe',
      expect.objectContaining({
        method: 'PUT',
        body: { recipe: CUSTOM },
        skipUnauthorizedHandler: true,
      }),
    );
    saveCharacterRecipe('jun', { ...CUSTOM, tile: 1 });
    await syncMyRecipe('jun');
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('re-uploads an earlier recipe after an upload whose outcome is unknown', async () => {
    const other = { ...CUSTOM, tile: 0 };
    saveCharacterRecipe('jun', CUSTOM);
    mockRequest.mockResolvedValueOnce({});
    await syncMyRecipe('jun'); // A 올림
    saveCharacterRecipe('jun', other);
    mockRequest.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    await syncMyRecipe('jun'); // B 는 서버엔 들어갔을 수도 있다
    saveCharacterRecipe('jun', CUSTOM);
    mockRequest.mockResolvedValue({});
    await syncMyRecipe('jun', { now: Date.now() + 31_000 }); // 다시 A
    expect(mockRequest).toHaveBeenCalledTimes(3);
    expect(mockRequest.mock.calls[2][1].body).toEqual({ recipe: CUSTOM });
  });

  it('does not upload when the user never saved an avatar', async () => {
    await syncMyRecipe('jun');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('retries after a failure, but not right away', async () => {
    saveCharacterRecipe('jun', CUSTOM);
    const t0 = Date.now();
    mockRequest.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    await syncMyRecipe('jun', { now: t0 });
    mockRequest.mockResolvedValue({});
    await syncMyRecipe('jun', { now: t0 + 1_000 });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await syncMyRecipe('jun', { now: Date.now() + 31_000 });
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('uploads the newer recipe when it changes during an upload', async () => {
    saveCharacterRecipe('jun', CUSTOM);
    let resolve!: (v: unknown) => void;
    mockRequest.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    mockRequest.mockResolvedValue({});
    const first = syncMyRecipe('jun');
    const changed = { ...CUSTOM, tile: 0 };
    saveCharacterRecipe('jun', changed);
    await syncMyRecipe('jun'); // 올리는 중이라 건너뛴다
    resolve({});
    await first;
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockRequest.mock.calls[1][1].body).toEqual({ recipe: changed });
  });
});

describe('hooks', () => {
  it('usePeerRecipe re-renders when the recipe arrives', async () => {
    const { result } = await renderHook(() => usePeerRecipe('hana'));
    expect(result.current).toBeNull();
    mockRequest.mockResolvedValueOnce({ recipes: [{ username: 'hana', recipe: CUSTOM }] });
    await act(() => refreshPeerRecipes(['hana']));
    expect(result.current).toEqual(CUSTOM);
  });

  it('useAvatarSync uploads mine and fetches peers (not me) when a room opens', async () => {
    saveCharacterRecipe('jun', CUSTOM);
    mockRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/pixel-recipes/query'
          ? { recipes: [{ username: 'Hana', recipe: CUSTOM }] }
          : { username: 'jun', version: 1 },
      ),
    );
    await renderHook(() => useAvatarSync('jun', ['Hana', 'hana', 'JUN', 'minjae']));
    await act(async () => {
      await Promise.resolve();
    });
    const paths = mockRequest.mock.calls.map((c) => c[0]);
    expect(paths).toContain('/me/pixel-recipe');
    const query = mockRequest.mock.calls.find((c) => c[0] === '/pixel-recipes/query');
    expect(query?.[1].body).toEqual({ usernames: ['Hana', 'minjae'] });
    expect(peerRecipeOf('hana')).toEqual(CUSTOM);
  });

  it('waits while the room is hidden and refreshes when it becomes visible again', async () => {
    mockRequest.mockResolvedValue({ recipes: [] });
    const { rerender } = await renderHook(
      ({ active }: { active: boolean }) => useAvatarSync('jun', ['hana'], active),
      { initialProps: { active: false } },
    );
    expect(mockRequest).not.toHaveBeenCalled();
    await rerender({ active: true });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await rerender({ active: false });
    // 10초 넘게 다른 화면에 있다가 돌아오면 다시 받는다.
    const realNow = Date.now;
    Date.now = () => realNow() + 11_000;
    try {
      await rerender({ active: true });
      expect(mockRequest).toHaveBeenCalledTimes(2);
    } finally {
      Date.now = realNow;
    }
  });

  it('refreshes every 5 minutes while visible even if the last answer came late', async () => {
    jest.useFakeTimers();
    try {
      let answer!: (v: unknown) => void;
      mockRequest.mockReturnValueOnce(new Promise((r) => (answer = r)));
      mockRequest.mockResolvedValue({ recipes: [] });
      await renderHook(() => useAvatarSync('jun', ['hana']));
      expect(mockRequest).toHaveBeenCalledTimes(1);
      // 첫 응답이 2초 늦게 와서 받은 시각이 밀린다.
      await act(async () => {
        jest.advanceTimersByTime(2_000);
        answer({ recipes: [] });
        await Promise.resolve();
      });
      await act(async () => {
        jest.advanceTimersByTime(5 * 60_000 - 2_000);
        await Promise.resolve();
      });
      expect(mockRequest).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
