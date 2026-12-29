import { createMMKV } from 'react-native-mmkv';
import { z } from 'zod';

import { forgetCoshowOriginals } from './coshow-originals';
import { sanitizeRecipe, type PixelRecipe } from './pixel-recipe';

/** 한 기기에서 계정을 바꿔도 캐릭터가 섞이지 않게 키에 아이디를 넣는다. */
const recipeKey = (username: string) => `recipe.v1.${username}`;
const characterPhotoKey = (username: string) => `character-photo-url.v1.${username}`;
const originalPhotoKey = (username: string) => `original-photo.v1.${username}`;
const pendingPhotoKey = (username: string) => `pending-photo.v1.${username}`;
const originalPhotoSchema = z.object({ url: z.string().nullable() });
const pendingPhotoSchema = z.object({
  previousUrl: z.string().nullable(),
  originalUrl: z.string().nullable(),
  replacesOriginal: z.boolean(),
  backupUri: z.string().nullable(),
});
export interface PendingCharacterPhoto {
  previousUrl: string | null;
  originalUrl: string | null;
  replacesOriginal: boolean;
  backupUri: string | null;
}

let generation = 0;
export const characterStorageGeneration = () => generation;

let storage: ReturnType<typeof createMMKV> | null = null;
const characterStorage = () => (storage ??= createMMKV({ id: 'binu.pixel-character' }));

export function loadCharacterRecipe(username: string): PixelRecipe | null {
  const raw = characterStorage().getString(recipeKey(username));
  if (!raw) return null;
  try {
    return sanitizeRecipe(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveCharacterRecipe(username: string, recipe: PixelRecipe): void {
  characterStorage().set(recipeKey(username), JSON.stringify(recipe));
}

/** 마지막으로 올린 캐릭터 사진 URL. 지금 사진이 캐릭터면 '이전 사진'으로 보관하지 않으려고 적어 둔다. */
export function loadCharacterPhotoUrl(username: string): string | null {
  return characterStorage().getString(characterPhotoKey(username)) ?? null;
}

export function saveCharacterPhotoUrl(username: string, url: string | null): void {
  if (url) characterStorage().set(characterPhotoKey(username), url);
  else characterStorage().remove(characterPhotoKey(username));
}

function readRecord<T>(key: string, schema: z.ZodType<T>): T | null {
  try {
    const raw = characterStorage().getString(key);
    return raw ? schema.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** null URL 은 원래 사진이 없었다는 뜻이다. 기록 없음과 구분한다. */
export function loadOriginalPhoto(username: string): { url: string | null } | null {
  return readRecord(originalPhotoKey(username), originalPhotoSchema);
}

export function saveOriginalPhoto(username: string, original: { url: string | null } | null) {
  if (original) characterStorage().set(originalPhotoKey(username), JSON.stringify(original));
  else characterStorage().remove(originalPhotoKey(username));
}

export function loadPendingCharacterPhoto(username: string): PendingCharacterPhoto | null {
  return readRecord(pendingPhotoKey(username), pendingPhotoSchema);
}

/** 응답을 잃어도 다음 교체 전에 서버 사진부터 확인한다. */
export function savePendingCharacterPhoto(username: string, pending: PendingCharacterPhoto | null) {
  if (pending) characterStorage().set(pendingPhotoKey(username), JSON.stringify(pending));
  else characterStorage().remove(pendingPhotoKey(username));
}

/**
 * 상대 아바타 조합 캐시 (2026-11-11) — 서버에서 받은 것을 통째로 한 칸에 둔다. 방을 열자마자
 * 지난번 받은 모양을 그리려는 것이다. 같은 저장소라 계정이 바뀌면 `clearCharacterStorage` 가 함께 지운다.
 */
const PEER_RECIPES_KEY = 'peer-recipes.v1';

export function loadPeerRecipesRaw(): string | null {
  try {
    return characterStorage().getString(PEER_RECIPES_KEY) ?? null;
  } catch {
    return null;
  }
}

export function savePeerRecipesRaw(raw: string): void {
  try {
    characterStorage().set(PEER_RECIPES_KEY, raw);
  } catch {
    // 캐시를 못 써도 다음에 다시 받는다.
  }
}

/** 다른 계정이 로그인할 때 부른다. 한 계정 몫만 지우는 게 아니라 이 기기의 기록을 전부 비운다. */
export function clearCharacterStorage(): void {
  generation += 1;
  forgetCoshowOriginals();
  characterStorage().clearAll();
}
