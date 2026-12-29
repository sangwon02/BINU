import { useEffect } from 'react';
import { create } from 'zustand';

import { ApiRequestError, apiClient, getAuthToken } from '@/api/client';
import { endpoints } from '@/api/endpoints';

import { sanitizeRecipe, type PixelRecipe } from './pixel-recipe';
import {
  characterStorageGeneration,
  loadCharacterRecipe,
  loadPeerRecipesRaw,
  savePeerRecipesRaw,
} from './pixel-storage';

/**
 * 아바타 동기화 (2026-11-11).
 *
 * 아바타 조합은 각 앱 저장소에만 있어서, 채팅 모션 · 콕 화면은 상대를 아이디로 만든 기본 아바타로
 * 그렸다. 이제
 *  - 내 조합은 저장할 때와, 채팅방 · 콕 채팅을 열 때 서버에 올린다(`syncMyRecipe`). 앱을 켤 때마다
 *    한 번은 다시 올린다 — 서버 데이터가 비워졌어도 제자리로 돌아온다. 같은 조합이면 서버가 그대로 둔다.
 *  - 상대 조합은 방을 열 때 받아 두고(`refreshPeerRecipes`), 그리는 곳은 받아 둔 것을 먼저 쓴다
 *    (`peerRecipeOf`). 없으면 예전처럼 기본 아바타다.
 *
 * 무엇이 실패해도 조용히 넘어간다 — 옛 서버(404) · 오프라인 · 로그아웃이면 그냥 기본 아바타를 그린다.
 * 401 이 와도 전역 로그아웃으로 번지지 않게 한다.
 */

/** 받은 지 이만큼 지나면 다시 받는다. 방을 열 때는 `FORCE_GAP_MS` 만 지나도 다시 받는다. */
const STALE_MS = 5 * 60_000;
const FORCE_GAP_MS = 10_000;
/** 옛 서버(404)면 이 동안 다시 묻지 않는다. */
const OLD_SERVER_BACKOFF_MS = 10 * 60_000;
/** 내 조합 올리기가 실패하면 이만큼 지나야 다시 시도한다. */
const UPLOAD_RETRY_MS = 30_000;
const QUERY_MAX = 100;
const CACHE_MAX = 300;
const REQUEST_TIMEOUT_MS = 10_000;

interface PeerEntry {
  /** null = 서버에 조합이 없다(올린 적 없음 · 차단 사이) → 기본 아바타. */
  recipe: PixelRecipe | null;
  fetchedAt: number;
}

interface PeerRecipeState {
  entries: Record<string, PeerEntry>;
}

export const usePeerRecipeStore = create<PeerRecipeState>(() => ({ entries: {} }));

const keyOf = (username: string) => username.trim().toLowerCase();

let hydratedGeneration = -1;
function ensureHydrated(): void {
  const generation = characterStorageGeneration();
  if (hydratedGeneration === generation) return;
  hydratedGeneration = generation;
  const entries: Record<string, PeerEntry> = {};
  try {
    const raw = loadPeerRecipesRaw();
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!value || typeof value !== 'object') continue;
        const v = value as { recipe?: unknown; fetchedAt?: unknown };
        const fetchedAt = typeof v.fetchedAt === 'number' ? v.fetchedAt : 0;
        entries[key] = {
          recipe: v.recipe == null ? null : sanitizeRecipe(v.recipe),
          fetchedAt,
        };
      }
    }
  } catch {
    // 망가진 캐시는 버리고 새로 받는다.
  }
  usePeerRecipeStore.setState({ entries });
}

function persist(entries: Record<string, PeerEntry>): void {
  const kept = Object.entries(entries)
    .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
    .slice(0, CACHE_MAX);
  savePeerRecipesRaw(JSON.stringify(Object.fromEntries(kept)));
}

/** 받아 둔 상대 조합. 없으면 null — 부르는 쪽이 기본 아바타를 쓴다. */
export function peerRecipeOf(username: string): PixelRecipe | null {
  if (!username.trim()) return null;
  ensureHydrated();
  return usePeerRecipeStore.getState().entries[keyOf(username)]?.recipe ?? null;
}

/** 화면용 — 받아 오면 다시 그린다. */
export function usePeerRecipe(username: string): PixelRecipe | null {
  ensureHydrated();
  return usePeerRecipeStore((s) =>
    username.trim() ? (s.entries[keyOf(username)]?.recipe ?? null) : null,
  );
}

const inflight = new Set<string>();
let oldServerUntil = 0;

function isOldServer(err: unknown): boolean {
  return err instanceof ApiRequestError && (err.status === 404 || err.status === 405);
}

interface QueryRow {
  username?: unknown;
  recipe?: unknown;
}

/**
 * 상대 조합을 받아 둔다. 오래된 것만 묻는다(`force` 면 `FORCE_GAP_MS` 넘은 것까지).
 * 결과에 없는 사람은 "조합 없음" 으로 적는다 — 기본 아바타로 돌아간다.
 */
export async function refreshPeerRecipes(
  usernames: readonly string[],
  options: { force?: boolean; now?: number } = {},
): Promise<void> {
  const now = options.now ?? Date.now();
  if (!getAuthToken() || now < oldServerUntil) return;
  ensureHydrated();
  const generation = characterStorageGeneration();
  const entries = usePeerRecipeStore.getState().entries;
  const gap = options.force ? FORCE_GAP_MS : STALE_MS;
  const wanted = new Map<string, string>();
  // 계정이 바뀌기 전에 보낸 요청은 새 계정의 요청을 막지 않는다(그 응답은 버려진다).
  const flightKey = (key: string) => `${generation}\n${key}`;
  for (const name of usernames) {
    const key = keyOf(name);
    if (!key || wanted.has(key) || inflight.has(flightKey(key))) continue;
    const entry = entries[key];
    if (entry && now - entry.fetchedAt < gap) continue;
    wanted.set(key, name.trim());
    if (wanted.size >= QUERY_MAX) break;
  }
  if (wanted.size === 0) return;
  const keys = [...wanted.keys()];
  keys.forEach((key) => inflight.add(flightKey(key)));
  try {
    const resp = await apiClient.request<{ recipes?: unknown }>(endpoints.pixelRecipesQuery, {
      method: 'POST',
      body: { usernames: [...wanted.values()] },
      timeoutMs: REQUEST_TIMEOUT_MS,
      skipUnauthorizedHandler: true,
    });
    if (generation !== characterStorageGeneration()) return;
    const found = new Map<string, PixelRecipe>();
    const rows = Array.isArray(resp?.recipes) ? (resp.recipes as QueryRow[]) : [];
    for (const row of rows) {
      if (typeof row?.username !== 'string' || !row.recipe || typeof row.recipe !== 'object') {
        continue;
      }
      found.set(keyOf(row.username), sanitizeRecipe(row.recipe));
    }
    const fetchedAt = Date.now();
    const next = { ...usePeerRecipeStore.getState().entries };
    for (const key of keys) next[key] = { recipe: found.get(key) ?? null, fetchedAt };
    usePeerRecipeStore.setState({ entries: next });
    persist(next);
  } catch (err) {
    if (isOldServer(err)) {
      // 서버가 옛 버전으로 돌아갔다 — 받아 둔 조합도 버리고 모두 기본 아바타로 그린다.
      oldServerUntil = Date.now() + OLD_SERVER_BACKOFF_MS;
      if (generation === characterStorageGeneration()) {
        usePeerRecipeStore.setState({ entries: {} });
        persist({});
      }
    }
    // 그 밖의 실패는 받아 둔 것을 그대로 쓰고 다음 기회에 다시 받는다.
  } finally {
    keys.forEach((key) => inflight.delete(flightKey(key)));
  }
}

/** 이번 실행에서 서버에 올린 내 조합(JSON). 앱을 다시 켜면 비어서 한 번은 다시 올린다. */
const uploaded = new Map<string, string>();
const uploading = new Set<string>();
const lastFailedAt = new Map<string, number>();
let uploadOldServerUntil = 0;

/**
 * 내 조합을 서버에 올린다. 저장한 적 없으면(기본 아바타) 올리지 않는다 — 상대도 같은 기본 아바타를
 * 그린다. 이번 실행에서 같은 조합을 이미 올렸으면 건너뛴다.
 */
export async function syncMyRecipe(selfId: string, options: { now?: number } = {}): Promise<void> {
  const owner = selfId.trim();
  if (!owner || !getAuthToken()) return;
  const now = options.now ?? Date.now();
  if (now < uploadOldServerUntil) return;
  const key = keyOf(owner);
  const recipe = loadCharacterRecipe(owner);
  if (!recipe) return;
  const json = JSON.stringify(recipe);
  if (uploaded.get(key) === json || uploading.has(key)) return;
  const failedAt = lastFailedAt.get(key);
  if (failedAt !== undefined && now - failedAt < UPLOAD_RETRY_MS) return;
  uploading.add(key);
  const generation = characterStorageGeneration();
  try {
    await apiClient.request(endpoints.myPixelRecipe, {
      method: 'PUT',
      body: { recipe },
      timeoutMs: REQUEST_TIMEOUT_MS,
      skipUnauthorizedHandler: true,
    });
    if (generation === characterStorageGeneration()) uploaded.set(key, json);
    lastFailedAt.delete(key);
  } catch (err) {
    // 응답을 못 받았어도 서버엔 저장됐을 수 있다 — 지난번 올린 기록을 지워 다음에 무엇이든 다시 올린다.
    uploaded.delete(key);
    if (isOldServer(err)) uploadOldServerUntil = Date.now() + OLD_SERVER_BACKOFF_MS;
    else lastFailedAt.set(key, Date.now());
  } finally {
    uploading.delete(key);
  }
  // 올리는 사이 다시 저장했으면 새 조합도 올린다.
  const latest = loadCharacterRecipe(owner);
  if (latest && uploaded.has(key) && JSON.stringify(latest) !== uploaded.get(key)) {
    await syncMyRecipe(owner);
  }
}

/**
 * 채팅방 · 콕 채팅에서 부른다 — 방이 보이게 될 때마다(처음 열 때 · 다른 화면에서 돌아올 때 · 앱을 다시
 * 켤 때) 내 조합을 올리고 상대 조합을 새로 받는다. 보이는 동안은 5분마다 다시 받는다.
 */
export function useAvatarSync(selfId: string, peerIds: readonly string[], active = true): void {
  // 서버는 아이디를 글자 그대로 비교한다 — 대소문자는 처음 본 그대로 보낸다.
  const self = keyOf(selfId);
  const byKey = new Map<string, string>();
  for (const id of peerIds) {
    const key = keyOf(id);
    if (key && key !== self && !byKey.has(key)) byKey.set(key, id.trim());
  }
  const peersKey = [...byKey.values()].sort().join('\n');
  useEffect(() => {
    if (active) void syncMyRecipe(selfId);
  }, [selfId, active]);
  useEffect(() => {
    if (!peersKey || !active) return;
    const peers = peersKey.split('\n');
    void refreshPeerRecipes(peers, { force: true });
    // 응답이 늦게 와 받은 시각이 밀려도 건너뛰지 않게 주기 갱신도 force 로 묻는다.
    const timer = setInterval(() => void refreshPeerRecipes(peers, { force: true }), STALE_MS);
    return () => clearInterval(timer);
  }, [peersKey, active]);
}

export const __testing = {
  /** 서버에서 받은 것처럼 상대 조합을 넣는다. */
  seed(username: string, recipe: PixelRecipe | null): void {
    ensureHydrated();
    usePeerRecipeStore.setState((s) => ({
      entries: { ...s.entries, [keyOf(username)]: { recipe, fetchedAt: Date.now() } },
    }));
  },
  reset(): void {
    inflight.clear();
    uploaded.clear();
    uploading.clear();
    lastFailedAt.clear();
    oldServerUntil = 0;
    uploadOldServerUntil = 0;
    hydratedGeneration = -1;
    usePeerRecipeStore.setState({ entries: {} });
  },
};
