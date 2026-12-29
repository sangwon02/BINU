// Jest setup. React Native Testing Library v14 ships its matchers built-in, so
// no extend-expect is needed here. Native module mocks (react-native-mmkv,
// react-native-ble-plx, expo-secure-store) will be registered here as those
// modules are ported in Phases 2 and 4.
import { webcrypto } from 'node:crypto';

import { notifyManager } from '@tanstack/react-query';

import { useLanguageStore } from '@/features/i18n/language-store';

// 앱 기본 언어는 한국어지만, 기존 테스트는 영어 문구로 쓰여 있다. 그래서 영어로 고정한다.
// 한국어 화면을 보는 테스트는 직접 `setState({ language: 'ko' })` 로 바꾼다.
// - 테스트 파일을 불러오기 전에 한 번 고정한다. 기대 문구를 파일 맨 위에서 미리 만드는
//   테스트(말풍선 시각 등)도 영어로 만들어지게 하려는 것이다.
// - 테스트마다 다시 고정한다. 앞 테스트가 'ko' 로 바꾼 값이 다음 테스트로 새지 않게 한다.
useLanguageStore.setState({ language: 'en' });
beforeEach(() => {
  useLanguageStore.setState({ language: 'en' });
});

// Native WebView is represented by a View; DRM tests inspect its POST/navigation props.
jest.mock('react-native-webview', () => ({ WebView: require('react-native').View }));

// On-device the app entry imports `react-native-get-random-values`, which
// installs a CSPRNG-backed `crypto.getRandomValues` that @noble requires for
// key generation and AES-GCM nonces. That native module cannot load under Node,
// so we install Node's Web Crypto as the same global — keeping CSPRNG-backed
// paths (generateRoomKey, wrap nonces) real in tests rather than absent.
if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

// React Query batches observer notifications through a setTimeout(0) scheduler
// (notifyManager's default `systemSetTimeoutZero`). Under Jest that leaves a
// pending macrotask when a suite finishes — the "Jest did not exit / a worker
// process failed to exit gracefully" open handle — and when it fires after a
// test's act() scope it logs "An update to ... was not wrapped in act(...)".
// Flushing notifications synchronously removes the timer and keeps every
// notification inside the triggering act()/waitFor() call stack, eliminating
// both. Test-only: app code keeps React Query's default async scheduler.
notifyManager.setScheduler((cb) => cb());

// Custom Expo native modules (`modules/binu-identity`, ...) cannot load under
// Node/Jest because they ship as Kotlin/Swift binaries. jest-expo already
// mocks `expo-modules-core.requireOptionalNativeModule` such that unknown
// module names (with no `mocks/<name>` folder next to them) return `null`,
// which is exactly the fallback signal `NativeIdentityKeyProvider.isAvailable`
// looks for. No extra mock is needed here — overriding jest-expo's `doMock`
// would break every other Expo native module (ExpoCrypto, ExpoSecureStore,
// ExpoSQLite, ...). On-device the real BinuIdentity module is present and
// this comment is not executed.

// react-native-gesture-handler: 채팅 미리보기 시트의 드래그 핸들이 `GestureDetector`
// 를 쓰는데, jest 에는 네이티브 모듈이 없어 `GestureHandlerRootView` 가 렌더되는 순간
// "_RNGestureHandlerModule.default.install is not a function" 으로 스위트가 죽는다.
// 라이브러리가 제공하는 공식 jest 셋업(네이티브 모듈 → JS mock)으로 대체한다.
require('react-native-gesture-handler/jestSetup');

// react-native-reanimated: 스와이프 답장(SwipeToReply)이 reanimated + worklets 를
// 쓰는데, jest 환경에는 네이티브 worklets 가 없어 import 만으로
// "Native part of Worklets doesn't seem to be initialized" 로 스위트가 통째로
// 죽는다. 라이브러리가 제공하는 공식 mock 으로 대체한다 (애니메이션 값은 즉시
// 반영되고 worklet 은 일반 함수로 동작 — 렌더/로직 검증에는 충분하다).
jest.mock('react-native-reanimated', () => ({
  ...require('react-native-reanimated/mock'),
  // 공식 mock 에 빠져 있다("ADD ME IF NEEDED") — 연결 시트가 모션 줄이기를 따른다.
  // 테스트에서는 꺼진 것으로 둔다(켠 경우를 볼 테스트는 jest.spyOn 으로 바꾼다).
  useReducedMotion: jest.fn(() => false),
}));
// reanimated 4 는 `react-native-worklets` 에 의존하고, 그쪽이 import 시점에
// 네이티브 초기화를 요구하며 던진다. 렌더 테스트에 필요한 최소 표면만 스텁한다.
jest.mock('react-native-worklets', () => {
  // reanimated 4 가 이 패키지의 여러 심볼(함수 · 캐시 객체 등)을 import 하는데,
  // 실제 모듈은 import 시점에 네이티브 초기화를 요구하며 던진다. 어떤 형태로
  // 접근해도 안전하도록 **호출도 되고 속성 접근도 되는** 재귀 Proxy 를 돌려준다 —
  // 빠진 export 를 하나씩 쫓지 않아도 된다.
  const makeStub = (): any => {
    const fn = () => undefined;
    return new Proxy(fn, {
      get: (_target, prop) => {
        if (prop === '__esModule') return true;
        // await 대상으로 오인되지 않도록 thenable 은 만들지 않는다.
        if (prop === 'then') return undefined;
        return makeStub();
      },
      apply: (_target, _thisArg, args) => (typeof args[0] === 'function' ? args[0] : undefined),
    });
  };
  return makeStub();
});

// expo-contacts: 첨부 메뉴의 "연락처" 가 이 모듈을 타는데, import 시점에 네이티브
// 클래스를 상속하려 해서 jest 에서는 "Super expression must either be null or a
// function" 으로 스위트가 통째로 죽는다. 스레드 렌더 테스트에 필요한 표면만 스텁한다
// (실제 피커 동작은 실기기에서만 의미가 있다).
jest.mock('expo-contacts', () => ({
  requestPermissionsAsync: jest.fn(async () => ({ status: 'denied' })),
  presentContactPickerAsync: jest.fn(async () => null),
}));

// react-native-mmkv: `createMMKV()` internally branches to an in-memory mock
// under Jest (JEST_WORKER_ID), but that branch is inside a module whose *import*
// chain (react-native-nitro-modules) reaches for the native Nitro binding as a
// top-level side effect — it throws before the branch is ever reached. Mock the
// package boundary instead, with the same per-id in-memory semantics.
jest.mock('react-native-mmkv', () => {
  const stores = new Map<string, Map<string, boolean | string | number>>();
  return {
    createMMKV: ({ id = 'mmkv.default' }: { id?: string } = {}) => {
      const store = stores.get(id) ?? stores.set(id, new Map()).get(id)!;
      return {
        getBoolean: (key: string) => store.get(key) as boolean | undefined,
        getString: (key: string) => store.get(key) as string | undefined,
        getNumber: (key: string) => store.get(key) as number | undefined,
        set: (key: string, value: boolean | string | number) => store.set(key, value),
        remove: (key: string) => store.delete(key),
        getAllKeys: () => [...store.keys()],
        clearAll: () => store.clear(),
      };
    },
  };
});

// 첨부 보내기 확인 창:사진 · 동영상 · 파일을 고른 뒤 [취소] · [전송] 을 묻는다. 스레드 ·
// 공유 테스트 다수가 `Alert.alert` 를 아무 일도 안 하게 바꿔 두는데, 그러면 확인 창이 답을 못 받아
// 전송이 영영 시작되지 않는다. 테스트 기본값은 [전송] 을 누른 것으로 둔다 — 확인 창 자체(취소 ·
// 바깥 탭 · 문구)는 `media-bundle-ui.test` 가 실제 모듈로 지킨다.
jest.mock('@/features/chats/attach-send-confirm', () => ({
  ...jest.requireActual('@/features/chats/attach-send-confirm'),
  confirmAttachSend: jest.fn(() => async () => true),
}));
