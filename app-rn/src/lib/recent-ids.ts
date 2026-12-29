import { createMMKV } from 'react-native-mmkv';

/**
 * "최근 …" 목록의 공통 규칙 — 친구 검색과 채팅 검색이 같이 쓴다.
 *
 * 두 화면의 스펙 문구가 **글자까지 같다**:
 *   - "최근 검색 기록은 최대 20개까지 노출"
 *   - "최근 검색 순 기준 정렬"
 *   - "동일한 검색어는 중복 저장하지 않음"
 *   - "Remove All 선택 시 전체 검색 기록 삭제"
 * 그래서 규칙도 한 곳에 둔다. 사본을 만들면 한쪽만 20→30 으로 바뀌거나, 한쪽만
 * 중복 제거를 잃는 식으로 조용히 갈린다.
 *
 * ⚠️ 저장하는 것은 **id 뿐이고, 스냅샷이 아니다.** 목록을 그릴 때마다 캐시(친구 목록 /
 * 대화 목록)에서 다시 찾는다 — 접속 배지·안읽음처럼 살아 있는 값이 한 달 전 상태로
 * 굳지 않고, 사라진 항목(친구 끊김 · 나간 방)은 기록에서도 저절로 빠진다.
 *
 * 저장소는 MMKV — 민감한 값이 아니라 SecureStore 가 아니고, **동기 읽기**라 화면이
 * 뜨는 그 렌더에 목록을 바로 그릴 수 있다(`onboarding-storage` 와 같은 규율).
 */

/** 스펙: "최근 검색 기록은 최대 20개까지 노출". */
export const RECENT_ID_LIMIT = 20;

/**
 * 방금 연 항목을 맨 앞으로 올린 새 목록. **순수 함수** — 저장은 하지 않는다.
 *
 * 스펙 세 줄이 여기 한 줄에 다 들어 있다:
 * - "동일한 검색어는 중복 저장하지 않음" → 먼저 `filter` 로 지우고 앞에 다시 넣는다.
 *   (지우지 않고 앞에만 붙이면 같은 항목이 목록에 여러 번 쌓인다.)
 * - "최근 검색 순 기준 정렬" → 배열 순서가 곧 정렬이다. 0번이 가장 최근.
 * - "최대 20개까지 노출" → 뒤를 자른다.
 */
export function pushRecentId(
  ids: readonly string[],
  id: string,
  limit: number = RECENT_ID_LIMIT,
): string[] {
  return [id, ...ids.filter((existing) => existing !== id)].slice(0, limit);
}

export interface RecentIdStore {
  load(): string[];
  save(ids: readonly string[]): void;
  clear(): void;
}

export function createRecentIdStore(options: {
  /** MMKV 인스턴스 id — 화면마다 다른 파일을 쓴다. */
  mmkvId: string;
  key: string;
  limit?: number;
}): RecentIdStore {
  const limit = options.limit ?? RECENT_ID_LIMIT;
  const storage = createMMKV({ id: options.mmkvId });

  return {
    /**
     * 저장된 기록. 깨진 값은 **빈 목록으로 떨어뜨린다** — 기록 하나 때문에 검색 화면이
     * 못 뜨는 것보다 낫다. 문자열이 아닌 원소는 걸러서 뒤의 `Map.get` 이 undefined 로
     * 흘러도 되게 한다.
     */
    load() {
      const raw = storage.getString(options.key);
      if (!raw) return [];
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((id): id is string => typeof id === 'string').slice(0, limit);
      } catch {
        return [];
      }
    },

    save(ids) {
      storage.set(options.key, JSON.stringify(ids.slice(0, limit)));
    },

    /**
     * 스펙: "Remove All 선택 시 전체 검색 기록 삭제".
     *
     * ⚠️ `remove` 다 — react-native-mmkv v4 의 MMKV 인스턴스에는 `delete` 가 없다
     * (`lib/specs/MMKV.nitro.d.ts`: `remove(key: string): boolean`). 이름을 헷갈리면
     * 런타임이 아니라 타입에서 먼저 걸린다.
     */
    clear() {
      storage.remove(options.key);
    },
  };
}
