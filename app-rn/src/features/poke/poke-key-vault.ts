import * as SecureStore from 'expo-secure-store';

/**
 * 콕 채팅 키 보관 (2026-11-11) — SecureStore JSON 한 건.
 *
 * - `out:<상대>` — 내가 찌를 때 만든 일회용 키쌍. 상대가 반응해 방이 열릴 때까지 쓴다(하루).
 *   같은 사람을 다시 찌르면 **같은 키**를 다시 싣는다 — 서버는 1분 안의 재찌르기에 처음 콕을
 *   돌려주므로, 키를 새로 만들면 상대가 받은 공개키와 어긋난다.
 * - `room:<방 id>` — 방 열쇠(base64 32B). 나가거나 방이 닫히면 지운다.
 *
 * 앱을 꺼도 남아야 해서(찌르고 앱을 닫은 뒤 반응이 오는 게 보통이다) 메모리만으로는 안 된다.
 */

const STORAGE_KEY = 'binu.poke.vault.v1';
const OUTGOING_TTL_MS = 24 * 60 * 60 * 1000;

interface OutgoingEntry {
  privateKey: string;
  publicKey: string;
  at: number;
}

interface VaultShape {
  out: Record<string, OutgoingEntry>;
  room: Record<string, string>;
}

let cache: VaultShape | null = null;
let loading: Promise<VaultShape> | null = null;
let writing: Promise<void> = Promise.resolve();

async function load(): Promise<VaultShape> {
  if (cache) return cache;
  if (!loading) {
    loading = (async () => {
      let parsed: VaultShape = { out: {}, room: {} };
      try {
        const raw = await SecureStore.getItemAsync(STORAGE_KEY);
        if (raw) {
          const value = JSON.parse(raw) as Partial<VaultShape>;
          parsed = { out: value.out ?? {}, room: value.room ?? {} };
        }
      } catch {
        // 깨진 저장분은 버린다 — 열린 방은 "열 수 없는 메시지" 로 보인다.
      }
      cache = parsed;
      return parsed;
    })();
  }
  return loading;
}

function persist(): Promise<void> {
  const snapshot = JSON.stringify(cache ?? { out: {}, room: {} });
  writing = writing
    .catch(() => undefined)
    .then(() => SecureStore.setItemAsync(STORAGE_KEY, snapshot));
  return writing;
}

export async function getOutgoingKey(peerId: string): Promise<OutgoingEntry | null> {
  const vault = await load();
  const entry = vault.out[peerId];
  if (!entry) return null;
  if (Date.now() - entry.at > OUTGOING_TTL_MS) return null;
  return entry;
}

export async function saveOutgoingKey(
  peerId: string,
  pair: { privateKey: string; publicKey: string },
): Promise<void> {
  const vault = await load();
  vault.out[peerId] = { ...pair, at: Date.now() };
  await persist();
}

export async function getRoomKey(roomId: string): Promise<string | null> {
  return (await load()).room[roomId] ?? null;
}

/** 방 열쇠를 저장하고, 그 방을 연 콕의 키쌍(`out:<상대>`)은 지운다. */
export async function saveRoomKey(roomId: string, roomKey: string, peerId: string): Promise<void> {
  const vault = await load();
  vault.room[roomId] = roomKey;
  delete vault.out[peerId];
  await persist();
}

export async function forgetRoomKey(roomId: string): Promise<void> {
  const vault = await load();
  if (!(roomId in vault.room)) return;
  delete vault.room[roomId];
  await persist();
}

/** 서버가 모르는 방의 열쇠를 지운다 — 다른 기기에서 나갔거나 서버가 다시 켜진 경우. */
export async function pruneRoomKeys(liveRoomIds: ReadonlySet<string>): Promise<void> {
  const vault = await load();
  const stale = Object.keys(vault.room).filter((id) => !liveRoomIds.has(id));
  if (stale.length === 0) return;
  for (const id of stale) delete vault.room[id];
  await persist();
}

/** 로그아웃 — 다음 계정이 이전 계정의 콕 키를 물려받지 않게. */
export async function clearPokeVault(): Promise<void> {
  cache = { out: {}, room: {} };
  loading = null;
  writing = writing.catch(() => undefined).then(() => SecureStore.deleteItemAsync(STORAGE_KEY));
  await writing;
}

/** 테스트 전용. */
export function resetPokeVaultCacheForTests(): void {
  cache = null;
  loading = null;
  writing = Promise.resolve();
}
