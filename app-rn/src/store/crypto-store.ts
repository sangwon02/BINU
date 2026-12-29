import { create } from 'zustand';

import { toBase64 } from '@/crypto/encoding';
import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { createKeystoreIdentityProvider } from '@/crypto/normal/identity';
import { getSessionStoreKey, clearSessionStoreKey } from '@/crypto/normal/keys/passphrase';
import type { PrekeyStore } from '@/crypto/normal/prekeys';
import {
  InMemoryPrekeyStore,
  deletePrekeyDatabase,
  sqlcipherPrekeyStoreIfEncrypted,
} from '@/crypto/normal/prekeys';
import type { SessionStore } from '@/crypto/normal/session-store';
import {
  NORMAL_SESSION_DB_NAME,
  SqlcipherSessionStore,
  deleteSqlcipherSessionDatabase,
  openSqlcipherSessionStoreWithSelfHeal,
} from '@/crypto/normal/session-store';
import {
  initializeInitialPrekeys,
  startPrekeyRotationTimer,
} from '@/features/crypto/prekey-lifecycle';
import {
  createIdentityUploadGuard,
  reRegisterIdentityCheckingTakeover,
} from '@/features/crypto/identity-takeover-check';
import { fetchRegisteredIdentityPub, registerIdentity } from '@/features/crypto/prekey-api';
import { ApiRequestError } from '@/api/client';

/**
 * Crypto boot store · Phase 1 M8 (PROTOCOL_SPEC § 3 · § 4 · § 13.1)
 *
 * `_layout.tsx` 가 · 인증 하이드레이션 이후 · `bootstrap()` 을 호출하면
 *   1. IdentityKeyProvider 초기화 (Native · fallback Mock)
 *   2. SessionStore open (SqlcipherSessionStore · master key HKDF-파생)
 *   3. PrekeyStore 준비 (Phase 1 은 InMemory · SQLCipher backing 은 후속)
 *   4. 로그인 상태면 · 서버에 identity 등록 · 최초 prekey 배치 업로드
 *   5. lifecycle timer (시간당 · 48h/replenish 판정) 시작
 * 를 · idempotent 로 · 수행한다.
 *
 * 실패는 · `error` state 로 노출 · UI 는 retry 배너 등을 · 소비 가능.
 *
 * ─── 설계 결정 (문서화)
 * ● Identity scope · **device-scoped** · Phase 1
 *   Keystore/Keychain alias 는 · 유저 무관하게 · 디바이스 하나당 하나.
 *   같은 디바이스에서 · 다른 유저로 재로그인해도 · 같은 identity 를 · 이어 사용.
 *   멀티 유저 · 유저별 분리 identity 는 · Phase 2+ · 별도.
 * ● Passphrase 정책 · **device-locked** (`AFTER_FIRST_UNLOCK`) · Phase 1
 *   디바이스 언락되면 · 세션 DB · 열림. 앱 PIN · 생체 게이팅은 · UX 층에서 · 별도 도입.
 *   자세한 근거 · `crypto/normal/keys/passphrase.ts` 파일 헤더.
 */

/**
 * bootstrap 시 · 서버에 대한 · 초기 등록 · 업로드 로직을 · 주입 가능하도록 · 분리.
 * 테스트에서 · fake 로 · 교체.
 */
export interface CryptoBootstrapDeps {
  createIdentityProvider: () => Promise<IdentityKeyProvider>;
  openSessionStore: (encryptionKey: Uint8Array) => Promise<SessionStore>;
  /**
   * Prekey store 생성 · Phase 1 M8 후속: SqlcipherPrekeyStore 로 · 영속화. SQLCipher
   * 미활성 (Jest · Expo Go) 이면 · InMemoryPrekeyStore 로 · fail-close (재부팅 후
   * 서버 409 는 · dev 환경 한정 · 프로덕션은 · self-heal 로 · 정상 open).
   * 팩토리는 · async — DB open 은 · fail-closed · self-heal 게이트를 · 통과해야만
   * · 성공한다.
   */
  createPrekeyStore: () => Promise<PrekeyStore>;
  getSessionStoreKey: () => Promise<Uint8Array>;
  clearSessionStoreKey: () => Promise<void>;
  /**
   * 로그인된 유저 id 를 반환 · null 이면 · 아직 미인증 · 서버 등록 skip.
   * (crypto-store 가 · auth-store 를 직접 · import 하면 · 순환의존 위험이 있어 ·
   *  · getter 를 · 주입.)
   */
  getUserId: () => string | null;
  /** 서버에 identity 등록 · idempotent · 서버 계약이 · 이미 등록된 pub 이면 · 200 OK. */
  registerIdentity: (userId: string, identityPub: Uint8Array) => Promise<void>;
  /** 서버가 지금 든 내 identity (등록 직전 다른 설치본 감지용). 404 는 null · 실패는 throw. */
  lookupServerIdentity: (userId: string) => Promise<Uint8Array | null>;
  /** 초기 prekey 배치 업로드 (내부적으로 · store · lifecycle 매니저 사용). */
  initializeInitialPrekeys: (deps: {
    identityProvider: IdentityKeyProvider;
    store: PrekeyStore;
    now: () => number;
    /** SPK 업로드가 identity 불일치로 400 이면 서버 identity 를 맞추는 자가복구 (선택). */
    repairIdentity?: () => Promise<void>;
  }) => Promise<{ uploaded: boolean; signedPrekeyId: number; oneTimeCount: number }>;
  /** 주기 타이머 시작 · 반환 함수는 · 해제. Timer 미가동 원할 시 · noop 주입. */
  startRotationTimer: (deps: {
    identityProvider: IdentityKeyProvider;
    store: PrekeyStore;
    now: () => number;
    /** SPK 업로드가 identity 불일치로 400 이면 서버 identity 를 맞추는 자가복구 (선택). */
    repairIdentity?: () => Promise<void>;
  }) => () => void;
  /** 시각 소스 · 테스트 결정성. */
  now: () => number;
}

/**
 * 기본 프로덕션 deps · `bootstrap()` 인자 없이 호출 시 · 사용.
 * `useCryptoStore.getState().bootstrap(overrides)` 로 · 부분 override 가능.
 */
export function defaultCryptoBootstrapDeps(): CryptoBootstrapDeps {
  return {
    createIdentityProvider: () => createKeystoreIdentityProvider(),
    openSessionStore: async (encryptionKey) => {
      // 재설치 · pm clear 이후 · 이전 세션 DB 파일이 · 새 파생 키로 안 풀리는 경우 ·
      // key mismatch 를 · 정확히 감지 · 파일 삭제 · 1회 재오픈 (self-heal).
      // 그 외 error 는 · 그대로 rethrow → 상위 bootstrap 이 · error state 로 노출.
      return openSqlcipherSessionStoreWithSelfHeal(encryptionKey, NORMAL_SESSION_DB_NAME);
    },
    createPrekeyStore: async () => {
      // 재시작 후 · 같은 id · 같은 priv · 서버 재고와 · 일관성 유지 (409 duplicate
      // key_id 방지). SQLCipher 미활성 (Jest · Expo Go · 일부 dev 빌드) 이면 · null
      // 반환 → InMemory 로 · fail-close (재부팅 시 · 서버 409 는 · dev 한정).
      //
      // 2026-07-21 · loadPrekeyDbKey 를 · 동적 import 에서 · static import 로 · 전환한
      // 이후 · hang · 해소. Session · Message DB 와 · 동일 · 규율.
      const store = await sqlcipherPrekeyStoreIfEncrypted();
      if (store !== null) return store;
      return new InMemoryPrekeyStore();
    },
    getSessionStoreKey,
    clearSessionStoreKey,
    // getUserId · registerIdentity 는 · 부트스트랩 지점에서 · 실제 주입 (아래 wire 함수).
    getUserId: () => null,
    registerIdentity: async (userId, identityPub) => {
      await registerIdentity({ userId, identityPub: toBase64(identityPub) });
    },
    lookupServerIdentity: (userId) => fetchRegisteredIdentityPub(userId),
    initializeInitialPrekeys: (deps) => initializeInitialPrekeys(deps),
    startRotationTimer: (deps) => startPrekeyRotationTimer(deps),
    now: () => Date.now(),
  };
}

export interface CryptoState {
  identityProvider: IdentityKeyProvider | null;
  sessionStore: SessionStore | null;
  prekeyStore: PrekeyStore | null;
  /** Ed25519 pub · 32B · 캐시 (Safety Number · 상대 표시 등). */
  identityPub: Uint8Array | null;
  /** 서버에 identity 를 · 이번 세션 내에서 · 이미 · 등록 완료했는지. */
  identityRegistered: boolean;
  /**
   * 서버 등록이 · 지수 백오프 · 재시도 · 대기 중인지. UI 는 · 이 값으로
   * "서버에 다시 연결 중" 같은 · 배너를 · 노출할 수 있다. 성공/포기 시 · false.
   */
  identityRegistrationRetrying: boolean;
  /** bootstrap 이 · 성공적으로 · 끝났는지. UI · gating 신호. */
  ready: boolean;
  /** bootstrap 진행 중 · 재진입 방지 (idempotent guarantee). */
  bootstrapping: boolean;
  error: string | null;

  /**
   * idempotent · 여러 번 호출해도 · 항상 · 같은 provider/store 를 반환.
   * `deps` 로 · 프로덕션 default 를 · 부분 override 가능 (테스트 · 특수 시나리오).
   */
  bootstrap: (deps?: Partial<CryptoBootstrapDeps>) => Promise<void>;

  /**
   * bootstrap 이 · 로그인 전에 · 실행된 경우 · 서버 identity 등록 · prekey 업로드는
   * 스킵된다 (`getUserId()` 가 · null). 로그인/회원가입 이후 · 이 함수를 호출해
   * 지연 등록을 수행한다. idempotent · 이미 등록됐으면 · 즉시 반환.
   */
  registerServerSide: (userId: string) => Promise<void>;

  /**
   * 로그아웃 · 계정 삭제 시 · identity + session DB master key 를 · 정리한다.
   * `SqlcipherSessionStore.close()` 는 · handle 을 닫을 뿐 · DB 파일은 · 유지.
   * 물리 wipe 는 · 별도 (`expo-sqlite.deleteDatabaseAsync`) · 상위 정책이 · 결정.
   */
  reset: () => Promise<void>;
}

/**
 * identity/prekey 재등록 백오프 (ms) · 팀 · 재시도 · 스펙 · 2s · 5s · 15s · 30s · 60s.
 * 마지막 값에서 · 고정 (max 5회 → 이후 · scheduleIdentityRetry 가 · 60s 로 · 계속 · 시도).
 *
 * 마지막 값 · 무한 · 재시도 · 정책 · 이유: 이 등록이 · 끝나지 않으면 · X3DH 파이프라인이
 * · 침묵 · 실패 · UX 는 · "메시지 · 안 감/안 옴" · 문제로만 · 나타남. 따라서 · 사용자가
 * · 앱을 · 계속 · 살려두는 한 · 5회 · 넘어도 · 재시도를 · 포기하지 않는다.
 */
const IDENTITY_RETRY_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

/**
 * prekey 업로드가 404("identity 가 없다")를 낼 때 identity 를 다시 올려 볼 횟수 상한.
 *
 * 재등록 자체는 무한이면 안 된다. 서버가 register 에 성공 응답을 주면서도 계속 404 를
 * 내는 상태(토큰 subject 불일치 등)라면, 무한 재등록은 60초마다 신원 회전을 일으키고
 * 서버는 그때마다 그 사용자의 prekey 를 cascade wipe 한다 — 고치려던 상태를 매분 다시
 * 깨뜨리는 셀프공격이다(`crypto-store` 의 identityUploaded 래치가 원래 막던 것).
 *
 * 그래서 "몇 번은 되살려 보되, 안 되면 멈추고 prekey 재시도만 계속한다". 상한에 닿으면
 * 원인이 클라이언트가 아니므로 로그로 남겨 서버 쪽을 보게 한다.
 */
const IDENTITY_REREGISTER_MAX = 3;

export const useCryptoStore = create<CryptoState>()((set, get) => {
  // 타이머 해제기는 · state 밖에서 관리 (state 는 · serializable 이어야 · 안전).
  let stopRotationTimer: (() => void) | null = null;
  // 서버 등록 재시도 상태 — 타이머 하나만 살아 있게 한다(중복 예약 방지).
  let identityRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let identityRetryAttempt = 0;
  /**
   * 지금 살아 있는 재시도 클로저가 **어느 계정으로** 등록하려는지.
   *
   * 클로저는 만들어질 때의 아이디를 붙잡고 있다. 그 사이 계정이 바뀌면(로그아웃 → 다른
   * 계정 로그인) 그 클로저는 옛 아이디를 새 토큰으로 서버에 올리려 들고, 서버는 403 을
   * 내며, 클로저는 그걸 60초마다 영원히 반복한다. 그동안 새 계정을 등록하려는
   * `registerServerSide` 는 "타이머가 이미 있다" 며 물러난다 — 새 계정은 영영 등록되지
   * 않는다(2026-09-16 리뷰). 아이디를 같이 기억해 두면 (a) 타이머가 발화할 때 계정이
   * 바뀐 것을 알아채고 스스로 멈추고, (b) `registerServerSide` 가 다른 계정의 타이머를
   * 걷어내고 자기 것을 잡을 수 있다.
   */
  let identityRetryUserId: string | null = null;
  /** 마지막 bootstrap 이 주입한 getUserId — 재시도 시점에 **지금 계정**을 읽는 데 쓴다. */
  let lastGetUserId: () => string | null = () => null;
  /**
   * `reset()` 이 올리는 세대 번호. 부팅 중에 reset 이 끼어들면(예: 부팅 중 401 → signOut)
   * 이미 돌고 있던 부트스트랩은 자기 세대가 지났음을 보고 **결과를 버린다** — 안 그러면
   * reset 뒤에 시작한 새 부트스트랩과 나란히 돌다가 옛 것이 마지막에 store 를 덮어써
   * 새 것의 provider·store 참조를 잃어버린다(2026-09-16 리뷰).
   */
  let bootstrapGeneration = 0;
  /** reset waits for a superseded bootstrap to finish closing its open handles. */
  let bootstrapInFlight: Promise<void> | null = null;

  class BootstrapSupersededError extends Error {
    constructor() {
      super('bootstrap superseded by reset()');
      this.name = 'BootstrapSupersededError';
    }
  }

  /**
   * 서버 identity/prekey 등록을 될 때까지 다시 시도한다.
   *
   * 왜 필요한가: 부트 시점에 네트워크가 잠깐 없거나 서버가 5xx 를 내면 등록이 실패하는데,
   * 예전에는 그걸로 끝이었다 — `identityRegistered` 가 false 로 굳고, 그 값에 걸려 있는
   * **수신 채널(`/messages/subscribe`)이 아예 열리지 않는다.** 결과는 "보내기는 되는데
   * 받기만 안 되는" 상태이고, 앱을 껐다 켜기 전에는 스스로 낫지 않는다(2026-07-28 실기기:
   * 서버 큐에 6건이 밀려 있었고 재시작하자마자 쏟아져 들어왔다).
   */
  function scheduleIdentityRetry(attemptRegister: () => Promise<void>, forUserId: string): void {
    if (identityRetryTimer !== null) return;
    identityRetryUserId = forUserId;
    const delay =
      IDENTITY_RETRY_BACKOFF_MS[
        Math.min(identityRetryAttempt, IDENTITY_RETRY_BACKOFF_MS.length - 1)
      ];
    identityRetryAttempt += 1;
    // UI · 배너 · 노출을 위해 · 재시도 대기 중임을 · state 로 알린다.
    set({ identityRegistrationRetrying: true });
    identityRetryTimer = setTimeout(() => {
      identityRetryTimer = null;
      if (get().identityRegistered) {
        identityRetryAttempt = 0;
        identityRetryUserId = null;
        set({ identityRegistrationRetrying: false });
        return;
      }
      // 그 사이 **다른 계정**이 로그인했으면 이 클로저는 죽은 것이다 — 옛 아이디를 새
      // 토큰으로 올리면 서버가 403 을 내고, 그걸 영원히 반복하며 새 계정의 등록을 막는다.
      // (로그아웃만 된 상태는 `reset()` 이 타이머를 이미 끊었으므로 여기 오지 않는다.)
      const live = lastGetUserId();
      if (live !== null && live !== forUserId) {
        console.warn(`[crypto-store] 서버 등록 재시도 중단 · 계정이 바뀜 (${forUserId} → ${live})`);
        identityRetryAttempt = 0;
        identityRetryUserId = null;
        set({ identityRegistrationRetrying: false });
        return;
      }
      void attemptRegister()
        .then(() => {
          set({ identityRegistered: true, identityRegistrationRetrying: false });
          identityRetryAttempt = 0;
        })
        .catch((err: unknown) => {
          // ⚠️ 예전엔 사유 없이 재예약만 했다. 이 루프는 의도적으로 무한이라(위
          // docstring), 실패 사유가 안 남으면 **서버 로그에 60초마다 찍히는
          // `POST /identity/register` 하트비트**만 보이고 클라어란 한 줄도 안 남는다.
          // 2026-08-22 실기기에서 실제로 그 상태로 7분 넘게 돌았고, 원인을
          // 찾는 데 서버 액세스 로그 시간축 분석까지 갔다.

          console.warn(
            `[crypto-store] identity/prekeys 재시도 실패 (attempt=${identityRetryAttempt}) · 사유=`,
            err instanceof Error ? err.message : String(err),
          );
          scheduleIdentityRetry(attemptRegister, forUserId);
        });
    }, delay);
  }

  /**
   * 예약된 서버 등록 재시도를 멈춘다. reset(로그아웃) 에서 반드시 호출한다 —
   * 안 그러면 (a) 로그아웃한 신원으로 서버 등록을 계속 재시도하고, (b) 이 재시도
   * 루프가 self-reschedule 라 pending 타이머가 영구히 남아 Node 이벤트 루프를
   * 붙잡는다(테스트 프로세스가 종료를 못 해 CI 가 타임아웃으로 취소됐던 원인).
   */
  function stopIdentityRetry(): void {
    if (identityRetryTimer !== null) {
      clearTimeout(identityRetryTimer);
      identityRetryTimer = null;
    }
    identityRetryAttempt = 0;
    identityRetryUserId = null;
  }

  return {
    identityProvider: null,
    sessionStore: null,
    prekeyStore: null,
    identityPub: null,
    identityRegistered: false,
    identityRegistrationRetrying: false,
    ready: false,
    bootstrapping: false,
    error: null,

    bootstrap: async (overrides) => {
      const state = get();
      if (state.ready) return;
      if (state.bootstrapping) return;
      set({ bootstrapping: true, error: null });
      let settleBootstrap!: () => void;
      const thisBootstrap = new Promise<void>((resolve) => {
        settleBootstrap = resolve;
      });
      bootstrapInFlight = thisBootstrap;
      // 이 부팅이 속한 세대. reset() 이 끼어들면 아래 두 관문에서 스스로 물러난다.
      const generation = bootstrapGeneration;
      const assertNotSuperseded = (): void => {
        if (generation !== bootstrapGeneration) throw new BootstrapSupersededError();
      };
      // step 4 가 이 계정으로 재시도를 예약했다면 기억해 둔다 — 물러날 때 그 예약만 걷는다.
      let scheduledForUserId: string | null = null;

      const deps: CryptoBootstrapDeps = {
        ...defaultCryptoBootstrapDeps(),
        ...overrides,
      };
      // 재시도 클로저가 발화할 때 "지금 계정" 을 물어볼 창구. 렌더 값을 닫아 둔 함수가
      // 아니라 호출 시점의 store 를 읽는 함수여야 의미가 있다(`_layout.tsx` 참고).
      lastGetUserId = deps.getUserId;

      let identityProvider: IdentityKeyProvider | null = null;
      let sessionStore: SessionStore | null = null;
      let prekeyStore: PrekeyStore | null = null;
      let encryptionKey: Uint8Array | null = null;

      try {
        console.log('[crypto-store] boot step 1 · createIdentityProvider start');
        identityProvider = await deps.createIdentityProvider();
        const identityPub = await identityProvider.identityPub();
        console.log('[crypto-store] boot step 1 · done');

        console.log('[crypto-store] boot step 2 · getSessionStoreKey + openSessionStore start');
        encryptionKey = await deps.getSessionStoreKey();
        sessionStore = await deps.openSessionStore(encryptionKey);
        encryptionKey.fill(0);
        encryptionKey = null;
        console.log('[crypto-store] boot step 2 · done');

        console.log('[crypto-store] boot step 3 · createPrekeyStore start');
        //    SQLCipher 미활성 (Jest · Expo Go) 이면 · InMemory 로 · fail-close.
        prekeyStore = await deps.createPrekeyStore();
        console.log('[crypto-store] boot step 3 · done');

        // 로컬 스토어는 여기서 먼저 내놓는다 — 수신·복호는 이 셋만 있으면 된다.
        //
        // ⚠️ `ready` 는 아직 올리지 않는다. 아래 4단계(서버 등록)는 왕복 두 번이라
        // 실기기에서 몇 초 걸리는데, 예전엔 수신 구독이 `ready` 를 기다려서 **앱을
        // 켜고 그 몇 초 동안 채팅이 하나도 안 오다가 한꺼번에 몰려 왔다**(2026-10-17).
        // 그렇다고 `ready` 를 앞당기면 `_layout` 의 `registerServerSide` 가 4단계와
        // 동시에 identity 를 한 번 더 올리고, 서버는 그걸 신원 회전으로 보고 prekey 를
        // 지운다. 그래서 스토어만 먼저 내놓고 수신 구독은 이것만 본다.
        assertNotSuperseded();
        set({ identityProvider, sessionStore, prekeyStore, identityPub });

        // reset() 이 그 사이 끼어들었으면 서버에 아무것도 올리지 않는다 — 이 계정은 이미
        // 로그아웃 중이거나 끝났다.
        assertNotSuperseded();
        console.log('[crypto-store] boot step 4 · server register start');
        // 4. 서버 등록 · 로그인 상태에서만.
        //    identity 는 device-scoped 이므로 · 서버 등록 실패해도 · provider 는 · 살아있고 ·
        //    다음 부트에 · 자동 재시도 가능. bootstrapReady 는 · 서버 성공을 · 기다리지 않음.
        let identityRegistered = false;
        // try 안에서 identity 등록까지는 성공했는지. 아래 재시도 클로저가 이 값을
        // 이어받아 이미 올라간 identity 를 다시 보내지 않게 한다.
        let identityUploaded = false;
        // 404 로 인한 재등록 횟수 — 상한은 IDENTITY_REREGISTER_MAX (그 주석 참고).
        let reregisterCount = 0;
        // 클로저 안에서는 `sessionStore` 의 non-null 좁힘이 풀린다 — 여기서 캡처해 넘긴다.
        const sessionStoreForGuard = sessionStore;
        // 서버 identity 를 덮어쓰는 복구 경로도 등록과 똑같이 먼저 확인한다.
        const repairIdentityWith = (provider: IdentityKeyProvider) => async (): Promise<void> => {
          const uid = deps.getUserId();
          if (uid === null || uid.length === 0) return;
          const pub = await provider.identityPub();
          await reRegisterIdentityCheckingTakeover(
            {
              userId: uid,
              identityPub: pub,
              sessionStore: sessionStoreForGuard,
              lookup: deps.lookupServerIdentity,
            },
            () => deps.registerIdentity(uid, pub),
          );
        };
        const userId = deps.getUserId();
        if (userId !== null && userId.length > 0) {
          // 재시도 클로저와 하나를 같이 쓴다 — 등록 한 건에 확인은 한 번이다.
          const identityGuard = createIdentityUploadGuard({
            userId,
            identityPub,
            sessionStore: sessionStoreForGuard,
            lookup: deps.lookupServerIdentity,
          });
          try {
            await identityGuard.beforeUpload();
            await deps.registerIdentity(userId, identityPub);
            await identityGuard.afterUpload();
            identityUploaded = true;
            await deps.initializeInitialPrekeys({
              identityProvider,
              store: prekeyStore,
              now: deps.now,
              // SPK 업로드가 identity 불일치(400)로 거절되면 서버 identity 를 맞추고 재시도.
              repairIdentity: repairIdentityWith(identityProvider),
            });
            identityRegistered = true;
          } catch (err: unknown) {
            // 서버 오류는 · 부트 실패로 간주하지 않음 (오프라인 · 5xx · retry 대상).
            //
            // ⚠️ release 에서도 남긴다. 이 등록이 안 끝나면 상대가 내 prekey 번들을
            // 못 받아 나에게 새 대화를 시작할 수 없다 — 화면에는 아무 표시도 없어서
            // "왜 메시지가 안 오지" 로만 나타난다(2026-07-28 실기기).

            console.warn(
              '[crypto-store] initial identity/prekeys upload failed · 재시도 예약:',
              (err as Error).message,
            );
            // 부트에서 이미 404 를 맞았다면 identity 부터 다시 올려야 한다 — 아래
            // 재시도 클로저의 404 처리와 같은 이유다(거기 주석 참고). 여기서 안 내리면
            // 첫 재시도가 prekey 만 올려 한 번 더 404 를 맞고, 복구가 한 사이클 늦어진다.
            if (err instanceof ApiRequestError && err.status === 404) {
              identityUploaded = false;
              reregisterCount += 1;
            }
            // 한 번 실패했다고 그대로 두면 앱을 다시 켤 때까지 등록이 없는 채로 산다.
            // 지수 백오프로 될 때까지 다시 시도한다 — 부트가 쓰던 deps 를 그대로 태워
            // 주입된 구현(테스트·대체 백엔드)이 재시도에서도 유지되게 한다.
            const retryProvider = identityProvider;
            const retryPrekeyStore = prekeyStore;
            // ⚠️ identity 등록은 **한 번 성공하면 다시 보내지 않는다.**
            //
            // 예전엔 재시도마다 둘 다 다시 보냈다. 그런데 실패하는 쪽이 보통
            // prekey 쪽이라, 밀리면 이미 성공한 `POST /identity/register` 를
            // 60초마다 영원히 다시 때리게 된다. 그건 무해한 재시도가 아니다 —
            // 서버는 identity 갱신을 신원 회전으로 보고 그 사용자의 prekey 를
            // 무효화한다(`api/routers/normal_e2ee/identity.py` 도크스트링). 즉 고치려던
            // 상태를 매분 다시 깨뜨리는 셀프공격이 된다.
            // (2026-08-22 실기기 · 서버 로그에 60초 간격 201 이 7분 넘게 연속)
            scheduledForUserId = userId;
            scheduleIdentityRetry(async () => {
              if (!identityUploaded) {
                await identityGuard.beforeUpload();
                await deps.registerIdentity(userId, identityPub);
                await identityGuard.afterUpload();
                identityUploaded = true;
              }
              try {
                await deps.initializeInitialPrekeys({
                  identityProvider: retryProvider,
                  store: retryPrekeyStore,
                  now: deps.now,
                  // SPK 업로드가 identity 불일치(400)로 거절되면 서버 identity 를 이 기기
                  // 것으로 맞추고 한 번 다시 올린다. 다른 기기가 같은 계정으로 identity 를
                  // 갈아끼운 뒤 이 기기가 옛 키로 서명해 올릴 때 나는 상황이다.
                  repairIdentity: repairIdentityWith(retryProvider),
                });
              } catch (err: unknown) {
                // ⚠️ 위 가드의 반대편 함정. 서버가 prekey 업로드에 **404 를 주면 그건
                // "네 identity 가 서버에 없다"** 는 뜻이다(`prekeys.py` 의
                // `_ensure_identity` 가 내는 유일한 404). 그 상태에서는 prekey 를
                // 몇 번을 다시 올려도 영원히 같은 404 다 — `identityUploaded` 가
                // true 로 굳어 있어 identity 를 다시 올릴 길이 없기 때문이다.
                //
                // 결과는 조용하다. 내 번들이 없으니 **상대가 나에게 아무것도 못
                // 보낸다**(`상대가 아직 E2EE 키를 등록하지 않았습니다`). 보내는 쪽만
                // 실패를 보고 받는 쪽인 나는 화면에 아무 표시도 없다
                // (2026-08-30 실기기 · 노트8 이 attempt=9 까지 이 루프에 갇혀 있었고
                // 그 사이 다른 기기의 **일반채팅 발신이 전부 실패**했다).
                //
                // 그래서 이 404 에서만 플래그를 되돌린다. 매 회차 재등록이 아니라
                // **서버가 없다고 말할 때만** 이라, 위 주석의 셀프공격(신원 회전이
                // prekey 를 cascade wipe)은 되살아나지 않는다.
                if (err instanceof ApiRequestError && err.status === 404) {
                  if (reregisterCount < IDENTITY_REREGISTER_MAX) {
                    reregisterCount += 1;
                    identityUploaded = false;
                    console.warn(
                      `[crypto-store] 서버에 identity 가 없다 · 재등록 ${reregisterCount}/${IDENTITY_REREGISTER_MAX}`,
                    );
                  } else {
                    console.warn(
                      '[crypto-store] identity 를 재등록해도 서버가 계속 404 · 재등록 중단 ' +
                        '(prekey 재시도만 계속). 서버 쪽 identity 저장을 확인할 것.',
                    );
                  }
                }
                throw err;
              }
            }, userId);
          }
        }

        // 5. lifecycle 주기 타이머 시작 (미 로그인 상태에서는 · timer 만 · 붙여두고 ·
        //    실행 시 · 서버 401 → skip 흐름은 · 상위에서 대응).
        const providerForTimerRepair = identityProvider;
        stopRotationTimer = deps.startRotationTimer({
          identityProvider,
          store: prekeyStore,
          now: deps.now,
          // 주기 회전에서도 같은 자가복구를 태운다 — 불일치는 회전 시점에도 드러난다.
          repairIdentity: repairIdentityWith(providerForTimerRepair),
        });

        // 마지막 관문 — 여기까지 오는 동안 reset() 이 끼어들었으면 store 를 덮어쓰지 않는다.
        assertNotSuperseded();
        set({
          identityProvider,
          sessionStore,
          prekeyStore,
          identityPub,
          identityRegistered,
          ready: true,
          bootstrapping: false,
          error: null,
        });
      } catch (err: unknown) {
        const superseded = err instanceof BootstrapSupersededError;
        if (superseded) {
          console.warn('[crypto-store] bootstrap 중 reset() 이 끼어듦 · 이 부팅의 결과를 버린다');
        } else {
          console.warn(
            '[crypto-store] bootstrap FAILED · ready=false · err:',
            (err as Error).message ?? String(err),
          );
        }
        // 최선 노력의 롤백 (partial bring-up 시 · 리소스 정리).
        // 4단계에서 등록이 실패해 재시도가 이미 예약된 뒤 5단계가 터지면 여기로 온다.
        // 그 재시도 클로저는 바로 아래에서 clear/close 하는 provider·prekeyStore 를
        // 붙잡고 있고, 실패할 때마다 스스로 다시 예약하므로 끄지 않으면 파괴된
        // 리소스를 상대로 영원히 돈다 (reset() 과 같은 이유 · ecc3766 참조).
        //
        // 물러나는 경우엔 **이 부팅이 예약한 것만** 걷는다 — reset 뒤에 시작한 새 부팅의
        // 타이머를 여기서 끊으면 안 된다.
        if (
          !superseded ||
          (scheduledForUserId !== null && identityRetryUserId === scheduledForUserId)
        ) {
          stopIdentityRetry();
        }
        if (encryptionKey) encryptionKey.fill(0);
        if (identityProvider) {
          try {
            await identityProvider.clear();
          } catch {
            /* best-effort */
          }
        }
        if (sessionStore instanceof SqlcipherSessionStore) {
          try {
            await sessionStore.close();
          } catch {
            /* best-effort */
          }
        }
        if (
          prekeyStore !== null &&
          'close' in prekeyStore &&
          typeof (prekeyStore as { close?: () => Promise<void> }).close === 'function'
        ) {
          try {
            await (prekeyStore as { close: () => Promise<void> }).close();
          } catch {
            /* best-effort */
          }
        }
        if (stopRotationTimer && !superseded) {
          stopRotationTimer();
          stopRotationTimer = null;
        }
        // 물러나는 경우 store 는 건드리지 않는다 — reset() 이 이미 비웠고, 그 뒤 시작한 새
        // 부팅이 채우는 중일 수 있다. 여기서 error 를 남기면 `_layout` 이 재부팅을 막는다.
        if (superseded) return;
        set({
          identityProvider: null,
          sessionStore: null,
          prekeyStore: null,
          identityPub: null,
          identityRegistered: false,
          identityRegistrationRetrying: false,
          ready: false,
          bootstrapping: false,
          error: (err as Error).message ?? String(err),
        });
      } finally {
        settleBootstrap();
        if (bootstrapInFlight === thisBootstrap) bootstrapInFlight = null;
      }
    },

    registerServerSide: async (userId: string) => {
      const state = get();
      if (!state.ready) return;
      // ⚠️ 이전: · identityRegistered · true · 이면 · early exit. 문제: · Keystore
      // 마스터 · 키 · 손실 · → · identity · 재생성 · 시 · 서버는 · 여전히 · 옛
      // identity · 를 · 반환 · → · X3DH · 서명 · 검증 · 실패. 매 · 로그인 · 성공
      // 시 · identity + prekey · 재확인 · 서버측 · idempotent · upsert · 안전.
      // initializeInitialPrekeys · 는 · 이제 · 서명 · 유효성 · 확인 · 후 · 재업로드
      // 여부 · 결정.
      if (!state.identityProvider || !state.prekeyStore) return;
      if (!userId || userId.length === 0) return;

      // Bootstrap 실패 재시도가 · 이미 · 진행 중이라면 · 중복 · 예약을 · 막고 · 그
      // 재시도가 · 알아서 · 완결되도록 · 한다. registerServerSide 는 · React effect
      // 가 · username/cryptoReady 변화 · 트리거로 · 여러 번 · 호출될 수 있는데 ·
      // 예전 코드는 · 매 호출마다 · 조용히 실패 · 재시도 · 스케줄 없이 · 끝났다.
      //
      // ⚠️ 단, 그 타이머가 **다른 계정**의 것이면 물러나면 안 된다. 옛 계정의 클로저가
      // 남아 있으면 새 계정은 영영 등록되지 않는다(`identityRetryUserId` 주석). 걷어내고
      // 이 계정 것으로 잡는다.
      if (identityRetryTimer !== null) {
        if (identityRetryUserId === userId) return;
        console.warn(
          `[crypto-store] 다른 계정(${identityRetryUserId ?? '?'})의 재시도 타이머를 걷어낸다 · 이제 ${userId}`,
        );
        stopIdentityRetry();
      }

      const identityProviderRef = state.identityProvider;
      const prekeyStoreRef = state.prekeyStore;
      const sessionStoreRef = state.sessionStore;
      // 재시도마다 새로 만들지 않는다 — 등록 한 건에 확인은 한 번이다.
      let identityGuard: ReturnType<typeof createIdentityUploadGuard> | null = null;
      // 실제 등록 함수 (성공/실패는 · 아래 · try/scheduleIdentityRetry 가 · 관리).
      // identity 등록은 한 번만 — 이유는 bootstrap 쪽 같은 이름의 주석 참조.
      let identityUploaded = false;
      // 404 로 인한 재등록 횟수 — 상한은 IDENTITY_REREGISTER_MAX (그 주석 참고).
      let reregisterCount = 0;
      const attempt = async (): Promise<void> => {
        if (!identityUploaded) {
          const identityPub = await identityProviderRef.identityPub();
          identityGuard ??= createIdentityUploadGuard({
            userId,
            identityPub,
            sessionStore: sessionStoreRef,
            lookup: fetchRegisteredIdentityPub,
          });
          await identityGuard.beforeUpload();
          await registerIdentity({ userId, identityPub: toBase64(identityPub) });
          await identityGuard.afterUpload();
          identityUploaded = true;
        }
        try {
          await initializeInitialPrekeys({
            identityProvider: identityProviderRef,
            store: prekeyStoreRef,
            now: () => Date.now(),
            // SPK 업로드가 identity 불일치(400)로 거절되면 서버 identity 를 이 기기
            // 것으로 맞추고 한 번 다시 올린다. 다른 기기가 같은 계정으로 identity 를
            // 갈아끼운 뒤 이 기기가 옛 키로 서명해 올릴 때 나는 상황이다.
            repairIdentity: async () => {
              const pub = await identityProviderRef.identityPub();
              await reRegisterIdentityCheckingTakeover(
                {
                  userId,
                  identityPub: pub,
                  sessionStore: sessionStoreRef,
                  lookup: fetchRegisteredIdentityPub,
                },
                () => registerIdentity({ userId, identityPub: toBase64(pub) }),
              );
            },
          });
        } catch (err: unknown) {
          // prekey 업로드의 404 = "서버에 네 identity 가 없다" — bootstrap 쪽 같은
          // 처리와 같은 이유다(거기 주석 참고). 여기서 안 내리면 identityUploaded 가
          // true 로 굳어 prekey 만 60초마다 영원히 재시도하고, 그동안 **상대는 나에게
          // 아무것도 못 보낸다**.
          if (err instanceof ApiRequestError && err.status === 404) {
            if (reregisterCount < IDENTITY_REREGISTER_MAX) {
              reregisterCount += 1;
              identityUploaded = false;
              console.warn(
                `[crypto-store] 서버에 identity 가 없다 · 재등록 ${reregisterCount}/${IDENTITY_REREGISTER_MAX}`,
              );
            } else {
              console.warn(
                '[crypto-store] identity 를 재등록해도 서버가 계속 404 · 재등록 중단 ' +
                  '(prekey 재시도만 계속). 서버 쪽 identity 저장을 확인할 것.',
              );
            }
          }
          throw err;
        }
      };

      try {
        await attempt();
        set({ identityRegistered: true, identityRegistrationRetrying: false });
        identityRetryAttempt = 0;
      } catch (err: unknown) {
        // release 에서도 남긴다 — 위 bootstrap 의 같은 실패와 같은 이유(수신 불가로
        // 이어지는데 화면에는 아무 신호가 없다). 예전에는 · 여기서 · 끝났고 · 다음
        // 부트까지 · identityRegistered=false · 로 · 잠겼다. 이제 · scheduleIdentity
        // Retry 가 · 지수 백오프 (2s · 5s · 15s · 30s · 60s · 이후 · 60s · 반복) 로 ·
        // 될 때까지 · 다시 시도한다. 부트 초기 · JWT 토큰 · 저장 · race · 문제가
        // · 이 재시도로 · 자동 · 복구된다 (2026-08-02 실기기).

        console.warn(
          '[crypto-store] deferred identity/prekeys upload failed · 재시도 예약:',
          (err as Error).message,
        );
        scheduleIdentityRetry(attempt, userId);
      }
    },

    reset: async () => {
      // 돌고 있는 부트스트랩이 있으면 그것은 이제 지난 세대다 — 결과를 버리게 한다.
      bootstrapGeneration += 1;
      stopIdentityRetry();
      const inFlight = bootstrapInFlight;
      if (inFlight !== null) await inFlight;
      const state = get();
      if (stopRotationTimer) {
        stopRotationTimer();
        stopRotationTimer = null;
      }
      if (state.identityProvider) {
        try {
          await state.identityProvider.clear();
        } catch {
          /* best-effort · 로그아웃 흐름을 · 막지 않는다. */
        }
      }
      if (state.sessionStore instanceof SqlcipherSessionStore) {
        try {
          await state.sessionStore.close();
        } catch {
          /* best-effort */
        }
      }
      if (
        state.prekeyStore !== null &&
        'close' in state.prekeyStore &&
        typeof (state.prekeyStore as { close?: () => Promise<void> }).close === 'function'
      ) {
        try {
          await (state.prekeyStore as { close: () => Promise<void> }).close();
        } catch {
          /* best-effort */
        }
      }
      // Open handles are gone; delete their encrypted files before revoking the master key.
      try {
        await deleteSqlcipherSessionDatabase();
      } catch {
        /* best-effort */
      }
      try {
        await deletePrekeyDatabase();
      } catch {
        /* best-effort */
      }
      try {
        const deps = defaultCryptoBootstrapDeps();
        await deps.clearSessionStoreKey();
      } catch {
        /* best-effort */
      }
      // reset · 재시도 · 예약도 · 취소. 계정 전환 · 로그아웃 후 · 옛 · 사용자 ·
      // 등록을 · 계속 · 시도하는 · 상황을 · 방지한다.
      stopIdentityRetry();
      set({
        identityProvider: null,
        sessionStore: null,
        prekeyStore: null,
        identityPub: null,
        identityRegistered: false,
        identityRegistrationRetrying: false,
        ready: false,
        bootstrapping: false,
        error: null,
      });
    },
  };
});
