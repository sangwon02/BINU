/**
 * Option B · Secret Module · Auto bootstrap · React hook.
 *
 * `_layout.tsx` 에서 · 최상단 · 한 번 호출. Client 를 · 팩토리에서 · 가져와 ·
 * `useSecretModuleStore` 에 · 주입 · phase 가 · idle 이면 · 자동으로 · runBoot-
 * strap 실행 (BootstrapResult 는 · caller 가 아니라 · Slice 5 (SQLCipher opener)
 * 가 · 소비할 예정 · Slice 4 는 · phase 를 · ready 까지 만들어놓기만).
 *
 * ## 정책
 *
 * - Idempotent · 여러 번 마운트해도 · 한 번만 부트스트랩 (phase 로 게이팅).
 * - 실패 · phase='error' · error 메시지 · UI 는 · SecretModuleGate 로 · 잠금.
 * - 재시도 · 사용자가 · UI 로 · clearError() 호출 후 · 재trigger.
 *
 * ## 정상 채팅과의 관계
 *
 * 정상 채팅 `crypto-store.bootstrap()` 과 · **독립 병렬** · 서로 · 방해 없음.
 * 정상 채팅은 · SecureStore + SqlCipher · Option B 는 · 모듈 + K_seal · 다른
 * 저장/키 스택. Slice 5 (SQLCipher opener) 부터 · 도메인 분리된 · 별도 DB 파일
 * 사용.
 */

import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { zeroize } from '@/crypto/normal/primitives/zeroize';
import { MODULE_STATUS } from '@/features/module/types';
import { useModuleStore } from '@/store/module-store';

import { toBase64 } from '@/crypto/encoding';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';

import { kauthorRelaySocket } from '@/api/ws/kauthor-relay-socket';
import { chatSocket } from '@/api/ws/socket-client';

import {
  bindGroupSecretModuleClient,
  getGroupSecretModuleClient,
} from './group-secret-module-provider';
import { useGroupKAuthorSessionStore } from './group-kauthor-session-store';
import { useKAuthorSessionStore } from './k-author-session-store';
import { zeroizeVaultKeys } from './k-seal-vault';
import { kauthorRelayDispatcher } from './kauthor-relay-dispatcher';
import { mayRelayGroupKAuthorNow, reannounceRoomPresence } from './room-presence-gate';
import { uploadModuleFaultLog } from './module-fault-log';
import { ensureModuleIdentityRegistered } from './module-identity-registration';
import { fetchOwnModuleIdentityPub } from './module-identity-api';
import { getStoredFingerprint } from './module-fingerprint-store';
import { getStoredTrustedIdentityPub } from './module-identity-pub-store';
import { RealSecretModuleClient } from './real-secret-module-client';
import { getSecretModuleClient } from './secret-module-provider';
import { useSecretModuleStore } from './secret-module-store';
import type { SecretVaultOpener } from './secret-vault-opener';
import { useSecretVaultStore } from './secret-vault-store';
import {
  listMySecretGroups,
  resolveGroupRecipients,
  revokeMyGroupKAuthor,
} from './group-kauthor-revoke';
import { retryAwaitingGroupKAuthorRequests } from './group-kauthor-request-signal';
import { sealAndRelayKAuthor } from './use-group-kauthor-hydration';

export interface UseSecretModuleBootstrapOptions {
  /**
   * SQLCipher · Vault opener · 테스트에서 · fake 주입. 기본 · 프로덕션 opener
   * (`defaultSecretVaultOpener`).
   */
  vaultOpener?: SecretVaultOpener;
}

/**
 * `phase='error'` → `'idle'` 재시도 간격. 사각지대 계산은 사용처 주석 참고.
 * 5000ms 였다 (2026-07-29 단축).
 */
const RETRY_AFTER_ERROR_MS = 1500;

/**
 * 연속 실패가 쌓이면 재시도 간격을 늘린다 (1.5s → 3s → 6s → 12s → 20s 상한).
 *
 * ⚠️ 고정 1.5초는 **스스로를 망가뜨린다.** 재연결 한 번이 BLE 스캔을 1~3회 시작하는데,
 * 안드로이드는 앱당 `startScan` 을 30초에 5회로 막고 초과분은 **에러 없이 버린다.**
 * 1.5초 간격이면 30초에 20번 붙으므로 예산은 몇 초 만에 바닥나고, 그 뒤로는 모듈이
 * 바로 옆에서 30~60ms 마다 광고해도 스캔 결과가 0으로 돌아온다 — 실패가 실패를
 * 먹여 살리는 고리가 된다 (2026-09-27 실기기: "계속 탐색 중" 이 안 풀림).
 *
 * 백오프는 그 고리를 끊는다. `ble-scan-budget.ts` 가 마지막 방어선이고, 이쪽은
 * 애초에 예산을 태우지 않게 하는 1차 방어다.
 */
const RETRY_BACKOFF_MAX_MS = 20_000;

function retryDelayMs(failures: number): number {
  if (failures <= 1) return RETRY_AFTER_ERROR_MS;
  const scaled = RETRY_AFTER_ERROR_MS * 2 ** (failures - 1);
  return Math.min(scaled, RETRY_BACKOFF_MAX_MS);
}

/**
 * 연달아 세션을 잃을 때(`session_lost`) 다시 붙기 전에 기다리는 시간 (2026-11-15).
 *
 * 봉인 요청이 timeout 되거나 응답 tag 가 깨지면 클라이언트가 링크를 놓는다. 한 번은 곧바로
 * 다시 붙는다 — 잠깐의 유실이면 그걸로 낫는다. 그런데 모듈이 연결마다 같은 요청(0x20 · 0x33)에
 * 끝내 답하지 않으면(펌웨어 계약 버그 등) "붙기 → 끊기" 가 몇 초마다 끝없이 돈다. 시뮬레이션:
 * 0x33 무응답이면 2초마다, 시간당 ~1800번 상호인증 · author_offline/online 방송. 그래서
 * 2분 안에 이어지는 세션 잃음은 횟수를 세어 기다리는 시간을 늘린다.
 *
 * markDisconnected 는 탐색 실패 횟수를 지우므로(자석을 뗀 것은 실패가 아니다) 기존 재시도
 * 백오프로는 이 고리를 못 끊는다. 회수 방송(revokeEverywhereOnModuleLoss)은 매번 그대로
 * 한다 — 세션이 없는 동안 상대가 내 K_author 를 쓰면 안 된다(fail-closed).
 */
const SESSION_LOSS_WINDOW_MS = 120_000;
const SESSION_LOSS_BACKOFF_MS = [0, 2_000, 5_000, 15_000, 30_000, 60_000] as const;

function sessionLossDelayMs(streak: number): number {
  const i = Math.min(Math.max(streak, 1), SESSION_LOSS_BACKOFF_MS.length) - 1;
  return SESSION_LOSS_BACKOFF_MS[i];
}

/**
 * 모듈이 다시 붙었을 때 — **내 그룹 K_author wrap 을 전 그룹에 다시 뿌린다.**
 *
 * 1:1 은 서버가 `restore_kauthor` 를 밀어 주면 상대가 알아서 재획득한다. 그래서
 * 내가 어느 화면에 있든 바로 풀린다. 그룹 축에는 그 대칭이 없다 — 상대가 내
 * wrap 을 받아야 하는데, 그건 **내가** 보내야 하고 예전엔 그 방 화면을 열 때만
 * 나갔다. 그래서 "1:1 은 바로 풀리는데 비밀 그룹만 안 풀린다" 가 됐다
 * (2026-08-07).
 *
 * MINT 는 멱등이라 키가 회전하지 않는다. 같은 wrap 이 다시 나가고 상대는 예전
 * 메시지를 그대로 다시 연다.
 *
 * 순차로 돈다 — 모듈 BLE 링크는 하나뿐이라 병렬로 쏘면 서로 줄만 길어진다.
 * 실패는 그룹 단위로 넘긴다. 한 방이 안 됐다고 나머지를 포기할 이유가 없고,
 * 다음 재부착이나 그 방 진입에서 다시 시도된다.
 */
export async function restoreGroupKAuthorsOnModuleReady(selfUsername: string): Promise<void> {
  if (selfUsername === '') return;
  const identityProvider = useCryptoStore.getState().identityProvider;
  if (identityProvider === null) return;
  const groups = listMySecretGroups();
  if (groups.length === 0) return;

  const client = getGroupSecretModuleClient();
  for (const gid of groups) {
    // "내 메시지 잠금" 을 켠 방은 내가 그 방에 있을 때만 — 다시 붙을 때마다 방 밖에서
    // 뿌리면 잠금이 풀린다(2026-10-21 · 2차 QA). 그 방에 들어가면 화면이 다시 보낸다.
    if (!mayRelayGroupKAuthorNow(gid)) continue;
    // 자기 자신은 수신자가 아니지만 relay 대상 계산은 회수 쪽과 같은 규칙을 쓴다.
    const recipients = resolveGroupRecipients(gid, selfUsername);
    if (recipients.length === 0) {
      console.warn(
        `[P2-E] 재부착 복구 · 수신자 0명 · gid=${gid} · 상대 화면의 내 메시지가 안 풀린다`,
      );
      continue;
    }
    try {
      await sealAndRelayKAuthor(
        client,
        gid,
        selfUsername,
        [...recipients, selfUsername],
        identityProvider,
      );
    } catch (err) {
      console.warn(`[P2-E] 재부착 복구 · FAILED · gid=${gid} ·`, err);
    }
  }
}

/**
 * 내 K_author 를 지금 당장 회수하라고 모두에게 알린다 — **1:1 과 그룹 둘 다.**
 *
 * 자석을 떼면 두 가지 사건 중 하나가 온다:
 *   - `detach_imminent` · Hall 센서 notify 가 링크가 죽기 전에 도착한 경우
 *   - `disconnected`    · notify 없이 BLE 링크부터 끊긴 경우 (전원 차단 · 거리 이탈 ·
 *     notify 를 놓친 경우)
 *
 * 실기기에서는 **두 번째가 흔하다** — 2026-08-07 로그에서 자석을 뗀 폰에
 * `DETACH_IMMINENT` 은 없고 `ble_disconnected` 만 찍혔다. 그런데 그룹 fan-out 이
 * 첫 번째 경로에만 있어서, 비밀 그룹에서는 자석을 떼도 상대 화면의 내 메시지가
 * 그대로 읽혔다 (1:1 은 두 경로 모두 `sendAuthorOffline` 을 불러 정상이었다).
 *
 * 같은 일을 하는 경로가 둘이면 한쪽에서 조용히 빠진다. 그래서 여기 하나로 둔다.
 */
export function revokeEverywhereOnModuleLoss(selfUsername: string): void {
  if (selfUsername === '') return;
  // 1:1 축 · peer 관계 전체.
  kauthorRelayDispatcher.sendAuthorOffline(selfUsername);
  // 그룹 축 · 참여 중인 비밀 그룹 전체. 서버는 저장물 없이 relay 만 한다.
  for (const gid of listMySecretGroups()) {
    void revokeMyGroupKAuthor(gid, selfUsername).catch((err) => {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn(`[P2-E] 모듈 상실 · 그룹 회수 실패 · gid=${gid} ·`, err);
      }
    });
  }
  // 내 로컬 캐시도 비운다 — 모듈이 없으면 내 화면에서도 잠기는 게 맞다.
  useGroupKAuthorSessionStore.getState().flushAuthor(selfUsername);
}

/**
 * 앱 최상단에서 · 한 번 · 호출. 반환값 없음 · store 상태로 · 결과 관찰.
 *
 * 완료 시 · `useSecretVaultStore.phase = 'open'` · Signal 파이프라인이 · 소비할
 * · sessionStore + prekeyStore · 게시.
 */
export function useSecretModuleBootstrap(options: UseSecretModuleBootstrapOptions = {}): void {
  const client = useSecretModuleStore((s) => s.client);
  const phase = useSecretModuleStore((s) => s.phase);
  const errorKind = useSecretModuleStore((s) => s.errorKind);
  const enrollmentFlowActive = useSecretModuleStore((s) => s.enrollmentFlowActive);
  const searchFailures = useSecretModuleStore((s) => s.searchFailures);
  const moduleExpected = useSecretModuleStore((s) => s.moduleExpected);
  const setClient = useSecretModuleStore((s) => s.setClient);
  const runBootstrap = useSecretModuleStore((s) => s.runBootstrap);
  // 모듈 identity 서버 등록 게이트 + 재발화 dep. token 변화도 감시해 · 로그인 완료
  // 시점에 module identity 등록 effect 를 다시 발화시킨다. username 만 감시하면 ·
  // beginAuth 가 username 을 먼저 세팅 (token 은 아직 null) 하는 순간에 effect 가
  // fire 해 · Bearer 없이 요청 → 401. token 이 non-null 로 바뀌는 authenticated()
  // 시점에만 fire 하면 이 race 를 회피 · 첫 401 실패는 cache 를 안 남기므로 재호출
  // 시 자연 재시도해 K_author 원거리 검증 (KAUTHOR_ACCEPT) 이 정상 동작. 2026-08-02
  // · 신규 회원가입 후 비밀 채팅 · 상대 · peer module not registered · 회귀 방지.
  // 로그인 전에 보내면 401(Bearer token required)만 나는데, 예전엔 그 401 이 전역
  // signOut → sign-out-cleanup 을 발화시켜 부팅 중인 크립토/DB 를 파괴했다
  // (2026-08-05 에뮬 실측) — 그래서 아래 ready effect 는 token 이 null 이면 아예
  // 시작하지 않는다.
  //
  // 토큰 **문자열**이 아니라 유무만 본다 (2026-10-27). 토큰 갱신(`replaceToken`)은 같은
  // 로그인에서 문자열만 바꾸는데, 문자열을 deps 로 잡으면 갱신할 때마다 모듈 공개키 등록 ·
  // author_online 방송 · 모듈 기대 여부 조회가 다시 돈다. 위 이유는 전부 "토큰이 생겼나" 다.
  const hasAuthToken = useAuthStore((s) => s.token !== null);
  // 로그아웃 정리가 도는 동안은 아이디·토큰이 아직 이전 계정의 것이다 — 모듈을 찾지 않는다.
  const signingOut = useAuthStore((s) => s.signingOut);
  const bootRanRef = useRef(false);
  // 연달아 세션을 잃었을 때 이 시각(ms)까지 다시 붙지 않는다 (SESSION_LOSS_BACKOFF_MS).
  // bootRanRef 로 막지 않는 이유: 끊긴 부트스트랩의 catch 가 뒤늦게 bootRanRef 를 내려 대기를
  // 건너뛸 수 있다. 대기가 끝나면 bootKick 을 올려 아래 effect 를 다시 평가한다.
  const bootHoldUntilRef = useRef(0);
  const sessionLossRef = useRef({ streak: 0, lastAt: -Infinity });
  const bootHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bootKick, setBootKick] = useState(0);
  // 모듈 등록 여부를 다시 확인하게 하는 카운터 (등록 흐름 종료 · 앱 복귀 시 서버 재확인).
  const [expectCheck, setExpectCheck] = useState(0);
  // 마지막 확인이 서버 오류로 실패했는가 — 그렇다면 앱 복귀 때 다시 묻는다.
  const expectCheckRetryableRef = useRef(false);
  const openerRef = useRef(options.vaultOpener);
  // 옵션 변경 반영. render 중 ref 쓰기는 lint 가 막으므로 effect 로 옮긴다 — 이
  // effect 가 가장 먼저 선언돼 있어 같은 커밋의 뒤쪽 effect 들이 읽기 전에 값이
  // 갱신되고, 첫 렌더는 useRef 초기값이 이미 옵션 값이라 동작이 동일하다.
  useEffect(() => {
    openerRef.current = options.vaultOpener;
  }, [options.vaultOpener]);

  // 최초 · 한 번 · client 주입. K_author 세션 스토어에도 · 동일 client 를 · 바
  // 인딩 · Provider · single-source-of-truth · session store 액션이 · provider
  // default 대신 · 이 인스턴스를 · 사용.
  //
  // P2-E · 비밀 그룹 · 클라이언트도 · 동일 인스턴스 · 바인딩 (RealSecretModuleClient
  // 는 · SecretModuleClient · + · GroupSecretModuleClient · 둘 다 구현. Char 3 ·
  // aeadWriteChain · 공유가 · counter 정합성에 · 필수).
  // ⚠️ **username 을 알기 전에는 만들지 않는다** (2026-08-16).
  // 클라이언트는 username 으로 계정 해시를 만든다 — 콜드부팅의 `''` 로 만들면 모듈에 빈 계정 해시가
  // 박힌다 (provider 주석 참고).
  // deps 에 hydrated·selfUsername 을 넣어야 hydrate 완료 시 이 effect 가 다시 돈다.
  const authHydrated = useAuthStore((s) => s.hydrated);
  const selfUsername = useAuthStore((s) => s.username);
  // 로그인 직후가 아니라 **탭 화면에 들어선 지 5초 뒤**부터 (`useArmModuleConnect`) —
  // 앱이 켜지는 중에 붙으면 "연결됨" 시트·진동이 터진다(2026-10-04 · 10-16 복원).
  const connectArmed = useSecretModuleStore((s) => s.connectArmed);
  useEffect(() => {
    if (client !== null) return;
    if (!authHydrated || selfUsername.trim().length === 0) return;
    if (!connectArmed) return;
    const instance = getSecretModuleClient();
    setClient(instance);
    useKAuthorSessionStore.getState().bindClient(instance);
    if (instance instanceof RealSecretModuleClient) {
      bindGroupSecretModuleClient(instance);
    }
  }, [client, setClient, authHydrated, connectArmed, selfUsername]);

  // 실 · BLE · 연결 · 상태 · 를 · store · phase · 로 · 반영. Client · 가 · 발화하는
  // liveness · disconnected · 이벤트 (모니터 오류 · 15초 · 무응답) · 를 · 받으면
  // markDisconnected · 로 · phase='idle' · 로 · 되돌리고 · bootRanRef · 를 · 리셋
  // 하여 · 상위 · useEffect · 가 · 재 · bootstrap · 시도. 재연결 · 못 하면 · phase
  // 는 · 자연스럽게 · 'error' · 로 · 가서 · UI · 가 · 실제 · 상태 · 반영.
  //
  // 이 배선 · 없이는 · Bootstrap · 성공 · 후 · BLE · 가 · 죽어도 · phase='ready' ·
  // 로 · 굳어져 · UI · 가 · "연결됨" · 이라고 · 거짓말 · 하는 · 문제가 · 발생.
  useEffect(() => {
    if (client === null) return;
    const unsub = client.onLivenessEvent((event) => {
      if (event.kind === 'detach_imminent') {
        // 자석 뗌 · Hall 센서 감지 · 펌웨어 · DETACH_IMMINENT notify · 도착.
        // 서버 WS · author_offline · broadcast → 서버 · 참여 · 모든 방 · Bob 등에게
        // · revoke_kauthor · 즉시 · push. Bob 폰 · K_author cache · zeroize · UI · 🔒.
        // 이 흐름 · disconnect · 200ms 안 · 완결 · BLE supervision timeout(6s) · 대기 · 없음.
        const selfUsername = useAuthStore.getState().username;
        console.warn(
          `[option-b] 🚨 DETACH_IMMINENT · 자석 뗌 감지 · 회수 broadcast · self=${selfUsername}`,
        );
        revokeEverywhereOnModuleLoss(selfUsername);
        return;
      }
      if (event.kind === 'attest') {
        // 모듈이 30초마다 보내는 **서명된 생존 증명**. 앱은 해석하지 않고 그대로
        // 서버로 중계한다 — 상대가 이걸로 "이 모듈이 지금 살아 있다" 를 서버를
        // 믿지 않고 확인하고, 끊기면 K_author 를 폐기한다 (fail-closed).
        const selfUsername = useAuthStore.getState().username;
        if (selfUsername !== '') {
          kauthorRelayDispatcher.sendAuthorAlive(selfUsername, toBase64(event.frame));
        }
        return;
      }
      if (event.kind === 'ping') {
        // 800ms 마다 오는 평문 생존 신호. 여기서 쓰는 것은 **status 바이트 하나**다
        // (도착 자체는 클라이언트 내부의 15초 watchdog 가 이미 쓰고 있다).
        //
        // 이 필드는 지금까지 파싱만 되고 아무도 읽지 않았다 — 펌웨어가 stub 이라
        // 항상 HEALTHY 였기 때문이다. 이제 모듈이 60초마다 VDD 를 재서 2.60V 이하가
        // 3회 연속일 때 BATTERY_LOW 로 올린다 (liveness_ping.c § 배터리 감시).
        //
        // 디바운스를 여기서 또 하지 않는 이유: 모듈이 이미 3분치 연속 관측으로
        // 걸러 보낸 값이다. 앱에서 한 번 더 미루면 알람만 늦어진다.
        useSecretModuleStore.getState().setBatteryLow(event.payload.status === 'battery_low');
        return;
      }
      if (event.kind !== 'disconnected') return;
      // 최초 등록 화면이 번호 필터로 다시 연결하려고 **일부러** 끊은 것이면 손대지
      // 않는다. 여기서 재부트스트랩을 걸면 번호 필터 없는 자동 등록 connect() 가
      // 등록 화면의 connect() 와 같은 BleManager 위에서 겹쳐 스캔이 서로를 끊는다.
      // 회수 broadcast 도 생략한다 — 등록 대상은 미바인딩 모듈이라 회수할 키가 없다.
      if (useSecretModuleStore.getState().enrollmentFlowActive) {
        console.warn(
          `[option-b] client · disconnected · reason=${event.reason} · 등록 흐름 중 · 재부트스트랩 생략`,
        );
        return;
      }
      // 연달아 세션을 잃었는가 — 그렇다면 다시 붙기 전에 기다린다(SESSION_LOSS_BACKOFF_MS).
      // 다른 끊김(자석 뗌 · 링크 끊김)은 연속이 아니다 — 새로 붙는 것이다.
      const now = Date.now();
      let holdMs = 0;
      if (event.reason === 'session_lost') {
        const loss = sessionLossRef.current;
        loss.streak = now - loss.lastAt < SESSION_LOSS_WINDOW_MS ? loss.streak + 1 : 1;
        loss.lastAt = now;
        holdMs = sessionLossDelayMs(loss.streak);
      } else {
        sessionLossRef.current = { streak: 0, lastAt: -Infinity };
      }
      if (bootHoldTimerRef.current !== null) clearTimeout(bootHoldTimerRef.current);
      bootHoldTimerRef.current = null;
      bootHoldUntilRef.current = holdMs > 0 ? now + holdMs : 0;
      console.warn(
        `[option-b] client · disconnected · reason=${event.reason} · store phase → idle · re-bootstrap 예약` +
          (holdMs > 0
            ? ` · 연속 세션 잃음 ${sessionLossRef.current.streak}회 · ${holdMs}ms 뒤`
            : ''),
      );
      useSecretModuleStore.getState().markDisconnected();
      // 재 · bootstrap · 트리거. 아래 · useEffect · 가 · phase='idle' · 감지.
      bootRanRef.current = false;
      if (holdMs > 0) {
        bootHoldTimerRef.current = setTimeout(() => {
          bootHoldTimerRef.current = null;
          bootHoldUntilRef.current = 0;
          setBootKick((n) => n + 1);
        }, holdMs);
      }

      // BLE 끊김 · 자체 · author_offline broadcast · 폴백. Hall · notify · 놓치거나
      // (SessionAEAD counter desync · 등) · Hall 없이 · 전원 off · USB 뽑기 · 등 · 이유
      // 무관 · BLE · 세션 · 사라지면 · Alice · 서명 · 불가 · Bob · 도 · 못 봐야.
      // Alice · 재-connect + Mutual Auth · 완결 후 · Bob · 방 재진입 · acquireRemoteKAuthor
      // · 자동 · 재시도 · 자연 · 복구. 잠깐 · 끊김 · 로 인한 · 잘못된 · lock · 도 · 문제 아님
      // (몇 초 후 · 복구).
      // 여기서도 **그룹까지** 회수한다. 예전엔 1:1 만 알려서, 자석을 떼도 Hall
      // notify 가 안 온 경우(실기기에서 흔하다) 비밀 그룹이 안 잠겼다.
      revokeEverywhereOnModuleLoss(useAuthStore.getState().username);
    });
    return () => {
      unsub();
      if (bootHoldTimerRef.current !== null) clearTimeout(bootHoldTimerRef.current);
      bootHoldTimerRef.current = null;
    };
  }, [client]);

  // Option B · phase · 를 · 레거시 · useModuleStore.status · 로 · 브릿지.
  // ModuleStatusOverlay · 홈 · 배지 · 옛 · SecretChatThread · 게이트 · 등 · 레거시
  // UI · 가 · useModuleStore · 를 · 읽는데 · SoftwareModuleSession · 이 · 부팅 · 시
  // 무조건 · status=ready · 로 · 채워서 · 실제 · BLE · 죽어도 · "연결됨" · 표시 ·
  // 하던 · 문제 · 해결. 이 · 브릿지 · 가 · SoftwareModuleSession · 초기 · setStatus
  // 이후 · 실행되므로 · 최종 · 상태 · 는 · 실 · BLE · 결과 · 를 · 반영.
  useEffect(() => {
    const nextStatus =
      phase === 'ready'
        ? MODULE_STATUS.ready
        : phase === 'bootstrapping'
          ? MODULE_STATUS.connecting
          : MODULE_STATUS.off;
    useModuleStore.getState().setStatus(nextStatus);
  }, [phase]);

  // phase='ready' · 도달 시 · ① 자기 모듈 · Ed25519 identity_pub · 서버 등록 →
  // ② 자기 자신 · author_online broadcast. **이 순서가 중요하다.**
  //
  // ① K_author 원거리 릴레이 (KAUTHOR_ACCEPT) · 서명 검증에 · 상대 폰이 · 서버에서 ·
  //    내 모듈 pub 을 · 조회하므로 · 반드시 · 먼저 · 올려야 한다. 캐시 hit 이면 noop.
  // ② 서버 · 참여 · 전 방 · Bob 등에게 · restore_kauthor · broadcast · Bob 이 ·
  //    acquireRemoteKAuthor · 자동 · 재획득 · UI · 잠금 자동 해제. (자석 재부착 ·
  //    Mutual Auth 완결 시점.)
  //
  // ⚠️ 예전엔 두 effect 로 나뉘어 있어 **순서 보장이 없었다**. ①은 async POST, ②는
  // 동기 WS send 라 사실상 ②가 먼저 나갔고, 첫 페어링 직후(pub 미등록)에는 상대의
  // `GET /module_identity/{me}` 가 404 → dispatcher 가 restore 스윕을 통째로 skip →
  // 상대는 방을 나갔다 다시 들어와야만 풀렸다. 등록을 기다렸다 알리면 그 경합이 사라진다.
  // 캐시 hit 경로 추가 비용은 BLE 왕복 1회(≤1.5초)뿐이고 그건 어차피 하던 왕복이다.
  //
  // 매 · 부팅 · 발신 · 상대 · idempotent (cache hit · early return) · 서버 · 상태 · 없음.
  useEffect(() => {
    if (client === null) return;
    if (phase !== 'ready') return;
    // 로그인 전엔 등록도 브로드캐스트도 하지 않는다 (위 hasAuthToken 주석 참조).
    if (!hasAuthToken) return;
    let alive = true;
    void (async () => {
      try {
        await ensureModuleIdentityRegistered(client);
      } catch (err) {
        // 등록이 실패해도 알림은 보낸다 — 예전에 올려둔 pub 이 서버에 남아 있으면 상대는
        // 그걸로 검증할 수 있다. 여기서 멈추면 복구 경로가 통째로 사라진다.
        console.warn('[option-b] ensureModuleIdentityRegistered · unexpected throw', err);
      }
      if (!alive) return;
      const selfUsername = useAuthStore.getState().username;
      if (selfUsername === '') return;
      console.warn(`[option-b] ✅ phase=ready · author_online broadcast · self=${selfUsername}`);
      kauthorRelayDispatcher.sendAuthorOnline(selfUsername);
      // 그룹 축의 대칭 — 서버가 대신 밀어 줄 수 없어 내가 직접 다시 뿌린다.
      void restoreGroupKAuthorsOnModuleReady(selfUsername);
      // 이제 남의 키를 받아 열 수 있다 — 그 전에 보낸 요청의 답은 사라졌을 수 있다.
      retryAwaitingGroupKAuthorRequests();
      void uploadModuleFaultLog(client);
    })();
    // Bug 3 대응 (P2-CD 실기기 검증) · `/kauthor/relay` · 소켓 · 재연결 시에도
    // author_online · 재-broadcast. 원 effect 는 · phase=ready · 한 · 순간만 · fire
    // 하므로 · 네트워크 hiccup 이후 · 서버 · WS 레지스트리에 · 다시 · 등록되어도 ·
    // 피어들은 · 나를 · offline (revoke_kauthor 이후) · 으로 · 기억한 채 · 남아
    // K_author 재획득 · 트리거 · 없이 · 잠금이 · 굳는다. 소켓 · open 훅에서 · 매번
    // 다시 · 알리면 · 피어의 · restore_kauthor · dispatcher 가 · 자연 · 복구.
    // handler 는 · 멱등 · (peer 쪽 · acquireRemoteKAuthor · 는 · cache hit early return).
    const unsubscribeSocketOpen = kauthorRelaySocket.onOpen(() => {
      if (!alive) return;
      if (phase !== 'ready') return;
      const selfUsername = useAuthStore.getState().username;
      if (selfUsername === '') return;
      console.warn(
        `[option-b] 🔄 kauthor socket reopened · author_online re-broadcast · self=${selfUsername}`,
      );
      kauthorRelayDispatcher.sendAuthorOnline(selfUsername);
      void restoreGroupKAuthorsOnModuleReady(selfUsername);
      retryAwaitingGroupKAuthorRequests();
      // 잠금을 켠 방에 앉아 있는 중이면 그 방 재실도 다시 알린다. 위 broadcast 는
      // "모듈이 붙어 있다" 만 말할 뿐이라, 서버가 재시작해 재실 기록을 잊었으면
      // 상대의 재획득이 계속 거절된다.
      reannounceRoomPresence(selfUsername);
    });
    // `/ws` 만 다시 붙었다(뒤에서 쉬다 돌아옴 · `background-module-watch`) — 서버는 그 연결이 끊길 때 '붙음'
    // 을 잊었고, K_author 소켓은 그대로라 위 재연결도 없다.
    const unsubscribeChatOpen = chatSocket.onType('ws_open', () => {
      const selfUsername = useAuthStore.getState().username;
      if (selfUsername === '' || useSecretModuleStore.getState().enrollmentFlowActive) return;
      kauthorRelayDispatcher.sendAuthorOnline(selfUsername);
    });
    return () => {
      alive = false;
      unsubscribeSocketOpen();
      unsubscribeChatOpen();
    };
    // 토큰 유무를 dep 로 잡아 로그인/회원가입 완료 시점에 재발화. beginAuth 가
    // username 을 먼저 세팅하는 authenticating 단계에는 token 이 아직 null 이라
    // fire 안 됨 · authenticated() 시점에만 fire. 부트 초기 401 실패는 cache 를
    // 안 남기므로 재호출 시 자연 재시도.
  }, [client, phase, hasAuthToken]);

  // ⚠️ 이 effect 는 **아래 부트스트랩 effect 보다 먼저 선언돼야 한다.** 이펙트는 선언
  //    순서대로 도는데, 부트스트랩이 먼저 돌면 아직 true 인 `bootRanRef` 를 보고 그냥
  //    빠져나간다. 그 뒤에 여기서 ref 를 풀어도 다시 렌더될 일이 없어 영영 안 돈다.
  //    (not_bound 경로만 우연히 동작했다 — `clearError()` 가 phase 를 바꿔 재렌더가
  //     생겼기 때문이고, 성공 경로는 phase 가 이미 idle 이라 그것도 없다.)
  // 등록 시도가 끝나면(성공이든 실패든) `not_bound` 판단을 무효로 본다.
  //
  // 그 값은 "등록 **전에** 물어봤더니 거절당했다" 는 과거 사실이다. 방금 등록 흐름이
  // 돌았다면 전제가 바뀌었을 수 있으니 한 번은 다시 물어봐야 한다. 이게 없으면 아래
  // not_bound 가드가 재부트스트랩을 계속 막아, **등록에 성공해도** K_seal 을 영영 못
  // 받고 앱은 "연결 안 됨" 으로 남는다 (2026-09-08 실기기에서 실제로 그랬다 —
  // `ENROLL_OWNER · 등록 성공` 바로 다음 줄이 `자동 재시도 중단` 이었다).
  //
  // 여전히 미바인딩이면 부트스트랩이 다시 실패하며 not_bound 를 새로 세우므로 무한
  // 루프로 되돌아가지 않는다 — **등록 시도 한 번에 재시도 한 번**이다.
  const prevEnrollmentRef = useRef(enrollmentFlowActive);
  useEffect(() => {
    const wasActive = prevEnrollmentRef.current;
    prevEnrollmentRef.current = enrollmentFlowActive;
    if (!wasActive || enrollmentFlowActive) return; // true → false 전이에서만
    // 사유를 가리지 않고 **무조건** 다시 태운다.
    //
    // 처음엔 `not_bound` 일 때만 풀었는데, 그게 더 나쁜 구멍을 만들었다: 등록이나
    // 초기화에 **성공**하면 errorKind 는 null 이라 이 가드에 걸리지 않고, 그러면
    // `bootRanRef` 가 true 로 굳은 채 남는다. 아래 부트스트랩 effect 는 그 ref 를 보고
    // 즉시 return 하므로 **vault 가 영영 다시 열리지 않는다** — 초기화 후 재등록하면
    // 비밀채팅이 앱을 껐다 켤 때까지 죽어 있었다(2026-09-09 코드리뷰).
    //
    // 등록 흐름이 끝났다는 것은 모듈과의 관계가 어떤 식으로든 바뀌었다는 뜻이다.
    // 그 뒤의 판단은 부트스트랩이 실제로 물어봐서 새로 세우는 게 맞다. 이미
    // ready 면 아래 effect 가 `phase !== 'idle'` 로 걸러 내므로 헛돌지 않는다.
    console.warn('[option-b] 등록 흐름 종료 · 부트스트랩 재시도');
    useSecretModuleStore.getState().clearError();
    bootRanRef.current = false;
    // 등록·인수·초기화로 앵커가 생기거나 지워졌을 수 있다 — 찾아야 하는 사용자인지 다시 본다.
    setExpectCheck((n) => n + 1);
  }, [enrollmentFlowActive]);

  // 클라이언트가 바뀌면(로그아웃 뒤 재로그인 등) 새 클라이언트가 처음부터 부트스트랩하도록
  // 가드를 푼다. 떠나는 클라이언트가 모듈을 기다리던 중이면 그 대기도 멈춘다 — 안 그러면
  // 옛 클라이언트의 부트스트랩이 끝날 때까지 가드가 서 있어 새 클라이언트가 idle 에
  // 머문다 (2026-10-16 Codex 리뷰). 아래 부트스트랩 effect
  // 보다 **먼저** 선언해야 같은 커밋에서 풀린 가드를 본다.
  useEffect(() => {
    if (client === null) return;
    bootRanRef.current = false;
    return () => {
      client.cancelSearch?.();
    };
  }, [client]);

  // ── 모듈을 찾아야 하는 사용자인가 (스캔 게이트 · `moduleExpected`) ─────────────
  //
  // 대부분의 사용자는 모듈 없이 일반 채팅만 쓴다. 그들에게 앱이 켜져 있는 내내 스캔과
  // 재시도 루프를 돌리면 배터리만 쓰므로, 모듈을 등록한 사용자에게만 돌린다. 판단 근거는
  // 이 폰의 신뢰 앵커, 없으면 서버에 이 계정 이름으로 올라간 모듈 공개키다 — 로그아웃은
  // 앵커를 지우지만 서버 기록은 남아, 같은 계정이 다시 로그인하면 모듈을 다시 찾아 앵커를
  // 복구한다. 그 공개키는 클라이언트에도 넘겨, 찾은 모듈이 정말 이 계정의 것인지 대조하게
  // 한다(같은 폰의 다른 계정이 앞 계정의 모듈을 박지 못하게).
  //
  // 설정 → 모듈 등록 흐름은 이 게이트와 무관하게 직접 연결한다.
  useEffect(() => {
    const store = useSecretModuleStore.getState();
    if (client === null) {
      store.setModuleExpected(null);
      return;
    }
    // mock(에뮬레이터)은 앵커를 박지 않는다 — 늘 찾는다.
    if (!(client instanceof RealSecretModuleClient)) {
      store.setModuleExpected(true);
      return;
    }
    if (!hasAuthToken || signingOut || selfUsername.trim().length === 0) {
      client.setAccountModuleIdentityPub(null);
      store.setModuleExpected(false);
      // 로그아웃 정리 중 진행 중이던 연결이 첫 페어링 경로로 앵커를 다시 박지 않게 멈춘다.
      client.cancelSearch();
      return;
    }
    let cancelled = false;
    void (async () => {
      const verdict = await resolveModuleExpected(client, selfUsername);
      if (cancelled) return;
      expectCheckRetryableRef.current = verdict.retryable;
      useSecretModuleStore.getState().setModuleExpected(verdict.expected);
      if (!verdict.expected) client.cancelSearch();
    })();
    return () => {
      cancelled = true;
    };
  }, [client, hasAuthToken, signingOut, selfUsername, expectCheck]);

  // client · 주입 완료 + phase='idle' + 아직 · 안 돌린 상태 → runBootstrap.
  //
  // 등록 흐름 중에는 돌리지 않는다. 플래그를 dep 로 잡아 두어, 등록이 끝나 플래그가
  // 내려가는 순간 이 effect 가 다시 평가된다 — 그때 세션은 이미 주인(S4)으로 살아
  // 있으므로 connect() 는 즉시 반환하고 K_seal 수령부터 이어진다.
  useEffect(() => {
    if (client === null) return;
    if (phase !== 'idle') return;
    if (enrollmentFlowActive) return;
    // 모듈을 등록하지 않은 사용자는 찾지 않는다 (확인 중인 null 도 기다린다).
    if (moduleExpected !== true) return;
    // 연달아 세션을 잃어 기다리는 중 — 대기가 끝나면 bootKick 이 이 effect 를 다시 부른다.
    if (Date.now() < bootHoldUntilRef.current) return;
    if (bootRanRef.current) return;
    bootRanRef.current = true;
    void (async () => {
      let result: Awaited<ReturnType<typeof runBootstrap>> | null = null;
      try {
        result = await runBootstrap();
        // Vault store · open · sessionStore + prekeyStore 게시.
        await useSecretVaultStore.getState().open(result.vaultKeys, openerRef.current);
        // 스토어 · open 완료 · 임시 사본 · zeroize (K_seal · vault keys).
        // opener 는 · 내부 사본으로 · SQLCipher 초기화 · 원본은 · 안전 파기.
        zeroize(result.kSeal.bytes);
        zeroizeVaultKeys(result.vaultKeys);
      } catch {
        // Bootstrap 또는 · vault open 실패. K_seal · vault keys · 즉시 zeroize.
        if (result !== null) {
          zeroize(result.kSeal.bytes);
          zeroizeVaultKeys(result.vaultKeys);
        }
        // 재시도 가능.
        bootRanRef.current = false;
      }
    })();
  }, [client, phase, runBootstrap, enrollmentFlowActive, moduleExpected, bootKick]);

  // 첫 · 부팅 · 스캔 실패 · 자동 재시도. Bootstrap · catch · 는 · bootRanRef · 만 · 리셋 ·
  // phase · 는 · 'error' · 로 · 남음. 위 · useEffect · 는 · phase='idle' · 일 · 때만 · 재실행.
  // 세션 · 없어 · liveness · 리스너 · 활성 안 됨 · → · 유저가 · 모듈 · 켜도 · 앱 · 감지 못 함.
  //
  // 해결 · phase='error' · 를 · 잠시 후 · 'idle' · 로 · 되돌려 · 재-bootstrap · 트리거. 반복.
  // 모듈 · 발견 시 · bootstrap · 성공 · phase='ready' · loop · 자연 종료.
  //
  // ⏱ 5000ms → 1500ms (2026-07-29). 이 대기는 **BLE 스캐너가 완전히 꺼져 있는 사각지대**
  // 다 — 그 사이에 사용자가 자석을 붙여도 앱은 못 본다. 한 사이클은
  // "스캔 10초(SCAN_TIMEOUT_MS) + 이 대기" 라, 5초면 듀티가 10/15 = 67% 이고 사각지대
  // 기대값이 2.5초였다. 1.5초면 듀티 10/11.5 = 87% · 기대값 0.75초로 줄어든다.
  // 트레이드오프 · 모듈이 아예 없는 사용자에게는 스캔 시간이 ~30% 늘어 그만큼 배터리를
  // 더 쓴다. 그래도 0 으로 두지 않는 이유는 · BLE 어댑터가 꺼져 있거나 권한이 거부된
  // 경우 `connect()` 가 즉시 throw 해서 사이클이 순간 반복 = 로그·CPU 폭주가 되기
  // 때문이다. 1.5초는 그 폭주를 막는 최소 간격이다.
  //
  // (2026-10-16) 앱이 다시 화면 앞으로 오면 이 대기를 건너뛰고 곧바로 찾는다(아래 AppState
  // effect) — 그동안 사용자가 자석을 붙였을 수 있다.
  useEffect(() => {
    if (client === null) return;
    if (phase !== 'error') return;
    // `not_bound` 은 **기다린다고 풀리지 않는다.** 모듈이 아직 아무에게도 등록되지
    // 않은 상태라, 다시 붙어도 펌웨어는 같은 0x07 을 돌려준다. 여기서 걸러내지 않으면
    // 훅이 1.5초마다 연결→거절→재시도를 영원히 돌면서 사용자에겐 아무것도 안 알린다
    // (2026-09-08 실기기: `getKSeal FAILED status=NOT_BOUND` 무한 반복).
    //
    // 풀리는 길은 재시도가 아니라 **최초 등록**뿐이다 — 사용자가 제품에 적힌 모듈
    // 번호로 등록 화면을 통과해야 한다(types.ts 의 `notBound` 주석이 정한 방향).
    // 등록이 끝나면 `enrollmentFlowActive` 가 내려가면서 위 effect 가 다시 평가된다.
    if (errorKind === 'not_bound') {
      console.warn(
        '[option-b] 모듈이 아직 등록되지 않았다(NOT_BOUND) · 자동 재시도 중단 · 최초 등록 필요',
      );
      return;
    }
    // `not_owner` 도 기다린다고 풀리지 않는다 — 모듈이 다른 폰에 등록돼 있다는 답이다.
    // 그리고 이 재시도는 **해롭기까지 하다**: 모듈은 연결을 하나만 받으므로, 이 폰이 다시
    // 붙을 때마다 진짜 주인 폰이 그 모듈을 못 잡는다 (2026-11-14 실기기 · 예전에 등록했던
    // 폰이 20초마다 모듈을 가로챘다). 풀리는 길은 등록 · 인수 · 초기화 화면이다 — 그
    // 흐름이 끝나면 위 effect 가 한 번 다시 태운다. 앱을 다시 켜도 한 번 다시 묻는다.
    if (errorKind === 'not_owner') {
      console.warn(
        '[option-b] 다른 폰에 등록된 모듈(NOT_OWNER) · 자동 재시도 중단 · 주인 폰을 가로막지 않는다',
      );
      return;
    }
    if (enrollmentFlowActive) return;
    // 등록하지 않았거나 로그아웃 중이면 다시 찾지 않는다.
    if (moduleExpected !== true) return;
    const delay = retryDelayMs(searchFailures);
    const timer = setTimeout(() => {
      console.warn(
        `[option-b] bootstrap error · 재시도 · phase → idle · 연속실패=${searchFailures} · 대기=${delay}ms`,
      );
      // ⚠️ clearError() 는 searchFailures 를 건드리지 않는다. 여기서 초기화하면
      // 백오프가 영원히 1단계에 머물러 스캔 예산을 도로 태운다.
      useSecretModuleStore.getState().clearError();
      bootRanRef.current = false;
    }, delay);
    return () => clearTimeout(timer);
  }, [client, phase, errorKind, enrollmentFlowActive, searchFailures, moduleExpected]);

  // 앱이 다시 화면 앞으로 오면 백오프를 기다리지 않고 곧바로 찾는다.
  //
  // 모듈이 없으면 재시도는 실패·백오프로 돌고, 백오프가 길어지면 최대 20초 동안 스캔이
  // 꺼져 있다. 그래서 돌아온 순간 마침 백오프 중이면 그만큼 그냥 기다리게 된다. "앱을
  // 열면 바로 붙는다" 가 되려면 복귀 순간이 곧 재시도 시점이어야 한다.
  useEffect(() => {
    if (client === null) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      const s = useSecretModuleStore.getState();
      // 연달아 세션을 잃어 기다리는 중이었다 — 사용자가 앱을 다시 열었으니 곧바로 붙어 본다.
      // (사용자가 하는 일이라 자동 고리를 되살리지 않는다.)
      if (bootHoldUntilRef.current > 0) {
        if (bootHoldTimerRef.current !== null) clearTimeout(bootHoldTimerRef.current);
        bootHoldTimerRef.current = null;
        bootHoldUntilRef.current = 0;
        setBootKick((n) => n + 1);
      }
      if (s.moduleExpected !== true) {
        // 지난 등록 여부 확인이 서버 오류로 실패했으면 지금 다시 묻는다.
        if (expectCheckRetryableRef.current) setExpectCheck((n) => n + 1);
        return;
      }
      // not_bound · not_owner 는 다시 물어도 같은 답이고, 붙는 것만으로 주인 폰을 막는다
      // (위 재시도 effect 주석).
      if (
        s.phase !== 'error' ||
        s.errorKind === 'not_bound' ||
        s.errorKind === 'not_owner' ||
        s.enrollmentFlowActive
      ) {
        return;
      }
      console.log('[option-b] 앱 복귀 · 백오프를 건너뛰고 곧바로 모듈 탐색');
      bootRanRef.current = false;
      s.retryNow();
    });
    return () => sub.remove();
  }, [client]);
}

/**
 * 이 사용자에게서 모듈을 찾아야 하는가 (`moduleExpected`).
 *
 * 1. 이 폰에 신뢰 앵커가 있으면 그렇다.
 * 2. 없으면 서버에 이 계정 이름으로 모듈 공개키가 올라가 있는지 본다(로그아웃 후 재로그인).
 *    있으면 그 공개키를 클라이언트에 넘겨, 찾은 모듈이 이 계정의 것인지 대조하게 한다.
 *
 * 서버 확인이 네트워크 오류로 실패하면 이번에는 찾지 않고(`retryable`) 앱 복귀 때 다시 묻는다
 * — 그 사이에도 설정 → 모듈 등록으로는 언제든 연결할 수 있다.
 */
export async function resolveModuleExpected(
  client: RealSecretModuleClient,
  username: string,
): Promise<{ expected: boolean; retryable: boolean }> {
  const [fingerprint, identityPub] = await Promise.all([
    getStoredFingerprint().catch(() => null),
    getStoredTrustedIdentityPub().catch(() => null),
  ]);
  if (fingerprint !== null || identityPub !== null) return { expected: true, retryable: false };
  try {
    const serverPub = await fetchOwnModuleIdentityPub(username);
    client.setAccountModuleIdentityPub(serverPub);
    return { expected: serverPub !== null, retryable: false };
  } catch (err) {
    console.warn(
      '[option-b] 내 모듈 등록 여부 서버 확인 실패 · 이번엔 찾지 않음 · 앱 복귀 때 재확인',
      err,
    );
    return { expected: false, retryable: true };
  }
}
