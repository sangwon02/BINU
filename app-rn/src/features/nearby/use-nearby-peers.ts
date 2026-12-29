import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { bleScanBudget } from '@/features/module/ble/ble-scan-budget';

import { fetchNearbyCode, NEARBY_RESOLVE_MAX, resolveNearbyCodes } from './nearby-code';
import {
  canBroadcastName,
  isNearbyCode,
  noteSighting,
  pruneSightings,
  type NearbySighting,
} from './nearby-model';
import { ensureNearbyPermissions, NEARBY_NATIVE_STATE, nearbyNative } from './nearby-native';

export const NEARBY_STATUS = {
  /** 꺼져 있음(화면이 안 보이거나 레이더가 아님). */
  idle: 'idle',
  searching: 'searching',
  /** 블루투스가 꺼져 있다. */
  poweredOff: 'poweredOff',
  /** 권한을 안 줬다. */
  denied: 'denied',
  /** 이 기기 · 이 빌드는 못 한다(에뮬레이터 · 예전 APK). */
  unsupported: 'unsupported',
} as const;
export type NearbyStatus = (typeof NEARBY_STATUS)[keyof typeof NEARBY_STATUS];

export interface NearbyPeers {
  status: NearbyStatus;
  /** 남에게 내가 안 보인다(듣기만) — 이름이 길거나 기기가 알리기를 못 한다. */
  hidden: boolean;
  /** 지금 주변에 있는 사람 username — 처음 들린 순서. 임시 코드는 풀린 뒤에 들어온다. */
  usernames: string[];
}

const PRUNE_EVERY_MS = 2_000;
/**
 * 안드로이드 스캔이 잠깐 실패했을 때(`scanFailed:<코드>` · 4 = 기기가 못 함 · 1 = 이미 도는 중 빼고)
 * 다시 시도하는 간격 — 스캔 시작 예산을 거쳐서 한다. 다 써도 안 되면 "찾는 중" 인 채로 둔다.
 */
export const NEARBY_SCAN_RETRY_MS = [2_000, 5_000, 10_000] as const;
/**
 * 스캔 실패를 새로 세는 조용한 시간 (2026-10-31). 예전에는 블루투스를 다시 켤 때만 횟수를 비워,
 * 띄엄띄엄 난 잠깐 실패 세 번이면 그 화면 내내 다시 시도하지 않았다. 그래서 누가 들리면(스캔이
 * 돈다) 또는 이만큼 조용했다가 난 실패면 새로 센다. 이어서 계속 나는 실패(2/5/10초 간격)는 그대로
 * 세 번에서 멈춘다.
 */
export const NEARBY_SCAN_RETRY_RESET_MS = 30_000;
/** 아이폰 임시 코드를 새로 받는 때 — 만료 이만큼 전. */
const CODE_REFRESH_LEAD_MS = 2 * 60_000;
/**
 * Find 화면이 열려 있는 동안 아이폰이 코드를 다시 묻는 간격 (2026-10-31). 서버는 남은 시간이 3분을
 * 넘으면 같은 코드를 줘서 광고는 그대로다. 서버가 다시 켜져(코드는 메모리에만 있다) 내 코드를
 * 잊었으면 이때 새 코드를 받아 1분 남짓 안에 다시 보인다 — 예전에는 다음 갱신(8분 뒤)까지 안 보였다.
 */
export const NEARBY_CODE_RECHECK_MS = 75_000;
/** 코드를 잠깐 못 받았을 때(망 · 시간 초과) 다시 묻는 간격 — 다 쓰면 마지막 값으로 계속 묻는다. */
export const NEARBY_CODE_RETRY_MS = [5_000, 15_000, 30_000] as const;
/** 서버가 못 답한 코드를 다시 묻는 간격. */
const RESOLVE_RETRY_MS = 5_000;
/**
 * 서버가 "모르는 코드" 라고 답한 코드를 다시 묻는 때 (2026-10-31). 예전에는 화면 내내 못 푸는
 * 코드로 기억해, 그 사이 풀릴 수 있게 된 코드(차단 해제 · 서버 재시작 전후)를 다시 묻지 않았다.
 */
export const NEARBY_UNRESOLVED_RETRY_MS = 45_000;

/** 들은 코드를 푼 결과 — 못 푼 코드(null)는 `at` 에서 {@link NEARBY_UNRESOLVED_RETRY_MS} 뒤 다시 묻는다. */
export interface ResolvedNearbyCode {
  username: string | null;
  at: number;
}

/** 오래된 "못 푼 코드" 를 잊는다 — 그러면 다음 렌더에서 다시 묻는다. 바뀐 게 없으면 같은 객체. */
export function forgetStaleUnresolved(
  resolved: Readonly<Record<string, ResolvedNearbyCode>>,
  now: number,
): Readonly<Record<string, ResolvedNearbyCode>> {
  const stale = Object.keys(resolved).filter((code) => {
    const entry = resolved[code];
    return (
      entry !== undefined && entry.username === null && now - entry.at >= NEARBY_UNRESOLVED_RETRY_MS
    );
  });
  if (stale.length === 0) return resolved;
  const next = { ...resolved };
  for (const code of stale) delete next[code];
  return next;
}

/**
 * 개발용 가짜 이웃 — 에뮬레이터에는 블루투스가 없어 화면을 볼 수가 없다. `__DEV__` 빌드에서
 * `EXPO_PUBLIC_NEARBY_FAKE_PEERS=alice,bob` 으로 Metro 를 띄우면 그 사람들이 들린 것처럼 한다.
 * 릴리스 빌드에서는 읽지 않는다.
 */
export function fakePeers(): string[] {
  if (!__DEV__) return [];
  // CI 의 process.env 타입은 any 라 문자열로 못박는다(로컬은 expo 타입이 string 으로 잡는다).
  const raw: string = String(process.env.EXPO_PUBLIC_NEARBY_FAKE_PEERS ?? '');
  return raw
    .split(',')
    .map((s: string) => s.trim())
    .filter((s: string) => s.length > 0);
}

/** 이 하드웨어가 주변 찾기를 할 수 있나 — 화면을 열 때 한 번만 묻는다(블루투스 켜짐 여부와 무관). */
function nativeSupported(): boolean {
  try {
    return nearbyNative()?.isSupported() === true;
  } catch {
    return false;
  }
}

/**
 * Find 화면이 쓰는 주변 찾기. `enabled` 인 동안만 알리고 듣는다 — 화면을 떠나거나 앱이 뒤로 가면
 * 바로 멈춘다(보안 모듈과 라디오를 나눠 쓰고, 내 이름이 필요 이상으로 퍼지지 않게).
 *
 * 2026-10-30 진단 반영:
 *   - 아이폰은 username 대신 **서버 임시 코드**를 알린다(Local Name 자리가 8바이트라 13자 username 이
 *     잘려 아무도 못 찾았다 · `nearby-code.ts`). 들은 코드는 서버에 물어 username 으로 바꾼다.
 *   - 안드로이드는 스캔을 시작하기 전에 **스캔 시작 예산**(앱 전체 30초에 5회 · 보안 모듈과 함께)을
 *     거친다. 넘기면 안드로이드가 아무 말 없이 스캔을 버려 "찾고 있어요" 인 채로 굳었다.
 *   - 블루투스가 다시 켜지면(`poweredOn`) 다시 시작하고, 잠깐 난 스캔 실패는 몇 번 더 해 본다.
 *   - 하드웨어 지원 여부는 열 때 한 번만 본다 — 예전에는 렌더마다 다시 물어, 블루투스가 꺼진 폰을
 *     "이 기기에서는 못 써요" 로 굳혔다.
 *
 * 2026-10-31 리뷰 반영:
 *   - 아이폰은 코드를 기다리지 않고 username 으로(길면 듣기만) 먼저 시작해 남을 바로 듣는다. 코드
 *     요청은 5초 제한 · 잠깐 실패하면 5/15/30초 뒤 다시 · 화면이 열린 동안 75초마다 다시 묻고, 코드가
 *     오거나 바뀌면 그 코드로 다시 시작한다. 코드가 지났는데 새 코드를 못 받았으면 "안 보여요" 로 둔다.
 *   - "안 보여요" 는 다시 시작할 때마다 지금 이름으로 다시 판단한다 — 잠깐 난 광고 실패가 그 화면
 *     내내 남지 않게.
 */
export function useNearbyPeers(enabled: boolean, myUsername: string | null): NearbyPeers {
  // 네이티브가 알려 준 상태 — 시작 전 · 가짜 이웃 · 모듈 없음은 아래에서 바로 고른다.
  const [nativeStatus, setStatus] = useState<NearbyStatus>(NEARBY_STATUS.searching);
  const [hidden, setHidden] = useState(false);
  const [sightings, setSightings] = useState<readonly NearbySighting[]>([]);
  // 들은 임시 코드 → username(못 푸는 코드는 null · 잠시 뒤 다시 묻는다). 화면을 닫으면 비운다.
  const [resolved, setResolved] = useState<Readonly<Record<string, ResolvedNearbyCode>>>({});
  const [resolveTick, setResolveTick] = useState(0);
  const [supported] = useState(nativeSupported);

  useEffect(() => {
    if (!enabled || !myUsername) return undefined;
    let cancelled = false;
    const subs: { remove(): void }[] = [];
    const timers: ReturnType<typeof setInterval>[] = [];
    const timeouts = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number, fn: () => void): ReturnType<typeof setTimeout> => {
      const id = setTimeout(() => {
        timeouts.delete(id);
        if (!cancelled) fn();
      }, ms);
      timeouts.add(id);
      return id;
    };
    const cancelLater = (id: ReturnType<typeof setTimeout> | undefined) => {
      if (id === undefined) return;
      clearTimeout(id);
      timeouts.delete(id);
    };
    const native = nearbyNative();
    const fakes = fakePeers();

    const see = (name: string) => {
      if (name === myUsername) return;
      setSightings((list) => noteSighting(list, name, Date.now()));
    };
    timers.push(
      setInterval(() => setSightings((list) => pruneSightings(list, Date.now())), PRUNE_EVERY_MS),
    );

    if (fakes.length > 0) {
      timers.push(setInterval(() => fakes.forEach(see), 1_000));
    } else if (native && supported) {
      const isAndroid = Platform.OS === 'android';
      const platform = isAndroid ? 'android' : 'ios';
      // 지금 알리는 이름 — 안드로이드는 username, 아이폰은 임시 코드(받기 전 · 옛 서버면 username).
      let broadcastName = myUsername;
      let retries = 0;
      let lastScanFailAt = Number.NEGATIVE_INFINITY;
      // 이번 시작에서 네이티브가 "알리기를 못 한다" 고 했다(listenOnly · advertiseFailed).
      let advertiseWarned = false;
      // 아이폰 — 첫 코드 답을 기다리는 중 · 알리던 코드가 지났는데 새 코드를 못 받았다.
      let awaitingFirstCode = !isAndroid;
      let codeExpired = false;
      let codeFailures = 0;
      let expiryTimer: ReturnType<typeof setTimeout> | undefined;
      // 이번 화면에서 네이티브를 시작했나 — 아이폰의 짧은 username 은 첫 코드 답까지 시작하지 않는다.
      let started = false;

      /**
       * 남에게 안 보이나 — 기기가 알리기를 못 하거나, 코드가 지났거나, 지금 이름을 신호에 못 싣는다.
       * 아이폰이 첫 코드를 기다리는 동안은 username(듣기만)으로 먼저 돌지만 곧 코드로 바꿔 알리니
       * 숨김으로 치지 않는다 — "안 보여요" 가 잠깐 깜빡이지 않게.
       */
      const syncHidden = () =>
        setHidden(
          advertiseWarned ||
            codeExpired ||
            (!awaitingFirstCode && !canBroadcastName(broadcastName, platform)),
        );

      /**
       * 지금 이름으로 (다시) 알리고 듣는다. 앞 시작의 광고 경고는 걷는다 — 이번에도 안 되면 네이티브가
       * 다시 알린다(2026-10-31 · 예전에는 한 번 난 광고 실패가 다시 시작해 잘 돼도 화면 내내 남았다).
       */
      const restart = () => {
        started = true;
        advertiseWarned = false;
        syncHidden();
        native.start(broadcastName);
      };

      /** (다시) 시작 — 안드로이드는 스캔 시작 예산을 거친다. 예산을 기다리다 화면을 떠나면 그만둔다. */
      const begin = async () => {
        if (isAndroid) {
          // 돌려주는 값은 기다린 시간(ms · 0 일 수 있다), 기다리다 그만두면 null.
          const waited = await bleScanBudget.acquireUnless(() => cancelled);
          if (waited === null || cancelled) return;
        }
        restart();
      };

      /** 아이폰 — 임시 코드를 받고, 만료 전 · 몇십 초마다 다시 물어 바뀌면 다시 알린다. */
      const refreshCode = async (): Promise<void> => {
        const result = await fetchNearbyCode();
        if (cancelled) return;
        awaitingFirstCode = false;
        if (result.kind === 'unsupported') {
          // 옛 서버 — username 그대로(짧으면 알리고, 길면 듣기만). 다시 묻지 않는다.
          if (started) syncHidden();
          else restart();
          return;
        }
        if (result.kind === 'transient') {
          const wait =
            NEARBY_CODE_RETRY_MS[Math.min(codeFailures, NEARBY_CODE_RETRY_MS.length - 1)] ?? 30_000;
          codeFailures += 1;
          later(wait, () => void refreshCode());
          // 기다리는 동안은 username 으로 돈다(짧으면 알리고, 길면 듣기만 · 예전에도 못 받으면 username).
          if (started) syncHidden();
          else restart();
          return;
        }
        codeFailures = 0;
        const left = result.expiresAt - Date.now();
        cancelLater(expiryTimer);
        expiryTimer = later(Math.max(0, left), () => {
          // 새 코드를 못 받은 채 지났다 — 이 코드는 이제 아무도 못 푼다.
          codeExpired = true;
          syncHidden();
        });
        later(
          Math.min(NEARBY_CODE_RECHECK_MS, Math.max(10_000, left - CODE_REFRESH_LEAD_MS)),
          () => {
            void refreshCode();
          },
        );
        const changed = result.code !== broadcastName;
        broadcastName = result.code;
        codeExpired = false;
        if (changed || !started) restart();
        else syncHidden();
      };

      void (async () => {
        const granted = await ensureNearbyPermissions();
        if (cancelled) return;
        if (!granted) {
          setStatus(NEARBY_STATUS.denied);
          return;
        }
        subs.push(
          native.addListener('onPeer', (e) => {
            // 누가 들린다 = 스캔이 돈다 — 스캔 실패 횟수를 새로 센다.
            retries = 0;
            see(e.username);
          }),
        );
        subs.push(
          native.addListener('onState', ({ state }) => {
            if (state === NEARBY_NATIVE_STATE.searching) setStatus(NEARBY_STATUS.searching);
            else if (state === NEARBY_NATIVE_STATE.poweredOff) setStatus(NEARBY_STATUS.poweredOff);
            else if (state === NEARBY_NATIVE_STATE.poweredOn) {
              // 블루투스를 다시 켰다(안드로이드) — 예산을 거쳐 다시 시작한다.
              setStatus(NEARBY_STATUS.searching);
              retries = 0;
              void begin();
            } else if (state === NEARBY_NATIVE_STATE.unauthorized) setStatus(NEARBY_STATUS.denied);
            else if (state === NEARBY_NATIVE_STATE.unsupported) {
              setStatus(NEARBY_STATUS.unsupported);
            } else if (state === NEARBY_NATIVE_STATE.listenOnlyName) {
              // 이름 때문에 듣기만 — 이름만으로 정해지니 지금 이름으로 다시 본다. 아이폰이 코드로
              // 바꿔 시작한 뒤 앞 시작(username)의 이 경고가 늦게 와도 "안 보여요" 로 굳지 않는다.
              syncHidden();
            } else if (
              state === NEARBY_NATIVE_STATE.listenOnly ||
              state.startsWith('advertiseFailed')
            ) {
              advertiseWarned = true;
              syncHidden();
            } else if (state.startsWith('scanFailed')) {
              const code = state.slice('scanFailed:'.length);
              // 4 = 이 기기는 스캔을 못 한다. 1 = 이미 도는 중(그대로 둔다). 나머지는 잠깐 실패다.
              if (code === '4') setStatus(NEARBY_STATUS.unsupported);
              else if (code !== '1') {
                const now = Date.now();
                if (now - lastScanFailAt >= NEARBY_SCAN_RETRY_RESET_MS) retries = 0;
                lastScanFailAt = now;
                if (retries < NEARBY_SCAN_RETRY_MS.length) {
                  later(NEARBY_SCAN_RETRY_MS[retries] ?? 10_000, () => void begin());
                  retries += 1;
                }
              }
            }
          }),
        );
        // 리스너 · 듣기를 먼저 — 아이폰도 코드를 기다리지 않는다(2026-10-31 · 예전에는 코드 요청이
        // 끝날 때까지 아무것도 시작하지 않아, 요청이 안 돌아오면 남을 듣지도 못했다). 단 아이폰의 짧은
        // username 은 신호에 그대로 실리니 첫 코드 답(5초 제한)을 기다린다 — 코드를 주는 서버에서는
        // username 이 전파를 타지 않게(예전과 같다). 긴 username 은 어차피 듣기만이라 먼저 시작한다.
        if (isAndroid || !canBroadcastName(myUsername, platform)) await begin();
        if (!isAndroid && !cancelled) void refreshCode();
      })();
    }

    return () => {
      cancelled = true;
      subs.forEach((s) => s.remove());
      timers.forEach(clearInterval);
      timeouts.forEach(clearTimeout);
      if (fakes.length === 0) native?.stop();
      setStatus(NEARBY_STATUS.searching);
      setHidden(false);
      setSightings([]);
      setResolved({});
    };
  }, [enabled, myUsername, supported]);

  // 들은 임시 코드를 서버에 물어 username 으로 바꾼다. 서버가 답한 코드만 기억한다(못 푸는 코드는
  // null · 45초 뒤 다시 묻는다) — 망이 끊겨 못 물었으면 잠시 뒤 다시 묻는다.
  const pendingCodes = sightings
    .map((s) => s.username)
    .filter((name) => isNearbyCode(name) && !(name in resolved))
    .slice(0, NEARBY_RESOLVE_MAX);
  const pendingKey = pendingCodes.join(',');
  useEffect(() => {
    if (pendingKey === '') return undefined;
    let cancelled = false;
    const codes = pendingKey.split(',');
    let retry: ReturnType<typeof setTimeout> | undefined;
    void resolveNearbyCodes(codes).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        retry = setTimeout(() => setResolveTick((n) => n + 1), RESOLVE_RETRY_MS);
        return;
      }
      const at = Date.now();
      setResolved((prev) => {
        const next = { ...prev };
        for (const code of codes) next[code] = { username: result.users[code] ?? null, at };
        return next;
      });
    });
    return () => {
      cancelled = true;
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [pendingKey, resolveTick]);

  // 못 푼 코드가 있는 동안만 가끔 오래된 것을 잊는다 — 잊으면 위 효과가 다시 묻는다.
  const hasUnresolved = Object.values(resolved).some((entry) => entry.username === null);
  useEffect(() => {
    if (!hasUnresolved) return undefined;
    const id = setInterval(
      () => setResolved((prev) => forgetStaleUnresolved(prev, Date.now())),
      NEARBY_UNRESOLVED_RETRY_MS / 3,
    );
    return () => clearInterval(id);
  }, [hasUnresolved]);

  const on = enabled && myUsername !== null && myUsername.length > 0;
  const status: NearbyStatus = !on
    ? NEARBY_STATUS.idle
    : fakePeers().length > 0
      ? NEARBY_STATUS.searching
      : !nearbyNative() || !supported
        ? NEARBY_STATUS.unsupported
        : nativeStatus;
  const usernames: string[] = [];
  if (on) {
    for (const s of sightings) {
      const name = isNearbyCode(s.username) ? resolved[s.username]?.username : s.username;
      if (name && name !== myUsername && !usernames.includes(name)) usernames.push(name);
    }
  }
  return { status, hidden: on && hidden, usernames };
}
