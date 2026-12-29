/**
 * 앱이 뒤에 있어도 모듈이 붙어 있는지 확인해 서버에 알린다 (2026-12-11).
 *
 * '모듈 없으면 가리기' 를 켠 방의 내 글은 내 모듈이 붙어 있을 때만 상대에게 보인다. 예전에는 앱이 뒤로 가면
 * 서버가 모듈 상태를 "모름" 으로 바꿔, 모듈이 붙어 있어도 가려졌다.
 *
 * - 모듈이 800ms 마다 보내는 생존 신호로 움직인다.
 * - 안드로이드: 뒤에 있는 동안만 포그라운드 서비스(`modules/binu-module-watch`)로 앱이 잠들지 않게 한다.
 *   iOS: `bluetooth-central`(app.json). 앱을 강제로 끄면 둘 다 멈춘다 — 그때는 PC 비누가 찾는다.
 * - 모듈을 뗀 채 나가도 기다린다(2026-12-14) — 뒤에서 붙이면 앱을 열지 않아도 이어서 알린다.
 * - 깨어 있다고 접속 중으로 보이거나 푸시가 빠지면 안 되므로, 예전에 OS 가 앱을 재우던 것처럼 소켓을 쉰다.
 *   K_author 소켓은 접속 표시 · 푸시와 상관없고, 뒤에서 모듈을 떼면 바로 잠가야 하므로 그대로 둔다.
 *
 * ⚠️ 안드로이드 포그라운드 서비스(`modules/binu-module-watch`)는 `FOREGROUND_SERVICE_CONNECTED_DEVICE` 권한을 넣어
 * Play 신고(신고서 + 시연 영상)가 필요하다. 신고 없이 올릴 때는 **빌드하는 동안만** 이 모듈을 안드로이드 빌드에서 빼고
 * 빌드할 수 있다(`docs/BACKGROUND_MODULE_WATCH_ANDROID.md`). 그렇게 빌드하면 아래 `native` 가 null 이라 안드로이드는
 * 기능 전 동작(뒤로 가면 OS 가 앱을 재우고 서버는 모듈 상태를 "모름" 으로 본다)으로 돈다 — 코드는 고칠 필요 없다.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';
import { useEffect } from 'react';
import { AppRegistry, AppState } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { normalMessageSocket } from '@/api/ws/normal-message-socket';
import { chatSocket } from '@/api/ws/socket-client';
import { useModuleGateRoomStore } from '@/features/chats/module-gate-room-store';
import { parkPhoneDeviceSocket } from '@/features/linked-devices/phone-device-service';
import { translate } from '@/features/i18n/language-store';

import { useSecretModuleStore } from './option-b/secret-module-store';
import { OPTION_B_MODULE_ERROR } from './option-b/types';

/** 서버는 확인 한 번을 90초 믿는다(`MODULE_SEEN_TTL_SEC`). */
const REPORT_EVERY_MS = 30_000;
/**
 * 뒤로 간 지 이만큼 지나면 소켓을 쉰다. 마지막 `hb` 가 서버의 앱 종료 판정 창(15초)보다 오래된 뒤여야
 * "앱 종료" 로 읽히지 않는다(`RETIRE_GRACE_MS` 와 같은 이유).
 */
const PARK_AFTER_MS = 25_000;
/** 뗌 신호 뒤에 밀려 온 생존 신호를 '붙음' 으로 읽지 않는 시간. 곧바로 다시 붙이면 연결이 안 끊길 수 있다. */
const DETACH_SETTLE_MS = 2_000;

const native = requireOptionalNativeModule<{
  /** 앱이 뒤로 가면 이 글로 알림을 띄우고 깨어 있는다. null 이면 하지 않는다. */
  setWatch(text: string | null): void;
}>('BinuModuleWatch');

// 안드로이드는 앱이 뒤로 가면 JS 타이머를 멈춘다 — 네이티브가 끝나지 않는 이 작업을 걸어 두는 동안은 계속 돈다.
if (native !== null) {
  AppRegistry.registerHeadlessTask('BinuModuleWatch', () => () => new Promise(() => undefined));
}

function parkSockets(): void {
  if (AppState.currentState !== 'background') return; // 그새 앞으로 왔다
  chatSocket.park();
  normalMessageSocket.park();
  parkPhoneDeviceSocket();
}

let sending: Promise<unknown> = Promise.resolve();
/** 로그아웃할 때마다 올린다 — 밀려 있던 보고가 다음 로그인(다른 계정일 수 있다)의 토큰으로 나가지 않게. */
let session = 0;
/** 앞의 보고가 끝난 뒤에 보낸다 — 붙음 · 뗌이 서버에 뒤바뀌어 닿지 않게. */
function report(attached: boolean): void {
  const mine = session;
  // 실패해도 된다 — 붙음은 30초 뒤 다시 알리고, 뗌은 서버가 90초 뒤 스스로 잊는다. 401 로 로그아웃시키지
  // 않는다(잠긴 폰에서 저장소 정리가 돌면 안 된다 — 앞으로 온 뒤의 요청이 판단한다).
  sending = sending.then(() =>
    mine !== session
      ? undefined
      : apiClient
          .request(endpoints.meModuleSeen, {
            method: 'POST',
            body: { attached },
            skipUnauthorizedHandler: true,
          })
          .catch(() => undefined),
  );
}

export function useBackgroundModuleWatch(signedIn: boolean): void {
  const client = useSecretModuleStore((s) => s.client);
  // 모듈을 등록한 사람. 등록 화면에서는 다른 모듈에 붙어 있을 수 있어 뺀다. 남의 모듈 · 등록 안 된 모듈로
  // 판정되면 앱이 다시 찾지 않으므로(use-secret-module-bootstrap 의 재시도) 기다릴 것이 없다.
  const expected = useSecretModuleStore(
    (s) =>
      s.moduleExpected === true &&
      !s.enrollmentFlowActive &&
      s.errorKind !== OPTION_B_MODULE_ERROR.notOwner &&
      s.errorKind !== OPTION_B_MODULE_ERROR.notBound,
  );
  const hiding = useModuleGateRoomStore(
    (s) => s.allOn || Object.values(s.overrides).includes(true),
  );

  useEffect(() => {
    if (!signedIn) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (next: string) => {
      clearTimeout(timer);
      if (next !== 'background') return;
      chatSocket.quiet();
      timer = setTimeout(parkSockets, PARK_AFTER_MS);
    };
    apply(AppState.currentState); // 뒤에서 로그인이 복원됐을 수 있다
    const sub = AppState.addEventListener('change', apply);
    return () => {
      clearTimeout(timer);
      sub.remove();
      // 로그아웃 도중 앱을 내렸어도 다음 로그인은 바로 붙는다.
      chatSocket.unpark();
      normalMessageSocket.unpark();
    };
  }, [signedIn]);

  // 안드로이드 — 지금 붙어 있는지는 묻지 않는다: 뗀 채 나가도, 뒤에서 떼도 다시 붙이면 기다리던
  // 연결(BLE 클라이언트의 재시도)이 이어 준다. 켜기는 앞에 있는 동안 정해 둔다(서비스는 나가는 순간에만
  // 올릴 수 있다). 끄기는 뒤에서도 한다 — 더 기다릴 것이 없는데 알림만 남지 않게.
  useEffect(() => {
    if (native === null) return undefined;
    const apply = () => {
      const on = signedIn && expected && hiding;
      if (on && AppState.currentState === 'background') return;
      native.setWatch(
        on ? translate('Checking your module connection', '모듈 연결을 확인하고 있어요') : null,
      );
    };
    apply();
    const sub = AppState.addEventListener('change', apply);
    return () => sub.remove();
  }, [signedIn, expected, hiding]);
  useEffect(() => {
    if (!signedIn) return undefined;
    // 로그아웃 · 다른 기기 로그인
    return () => {
      session += 1;
      native?.setWatch(null);
    };
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn || !hiding || client === null) return undefined;
    let last = 0; // 이번에 뒤로 간 뒤 마지막으로 알린 시각. 0 = 아직
    let detachedAt = 0;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') last = 0;
    });
    const off = client.onLivenessEvent((event) => {
      if (event.kind === 'ping') {
        const now = Date.now();
        if (AppState.currentState !== 'background' || now - detachedAt < DETACH_SETTLE_MS) return;
        // 내 모듈로 확인된 뒤에만 — 등록 화면에서는 다른 모듈에 붙어 있을 수 있다.
        const { phase, enrollmentFlowActive } = useSecretModuleStore.getState();
        if (phase !== 'ready' || enrollmentFlowActive) return;
        if (last !== 0 && now - last < REPORT_EVERY_MS) return;
        last = now;
        report(true);
      } else if (event.kind === 'detach_imminent' || event.kind === 'disconnected') {
        detachedAt = Date.now();
        if (last === 0) return; // 앞에서 뗀 것은 `author_offline` 이 알린다
        last = 0;
        report(false);
      }
    });
    return () => {
      sub.remove();
      off();
    };
  }, [signedIn, hiding, client]);
}
