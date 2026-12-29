import { sha256 } from '@noble/hashes/sha2.js';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { EyeIcon, EyeOffIcon, FormField, FormLabel } from '@/components/form-field';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { AuthPrimaryButton } from '@/features/auth/components/auth-primary-button';
import { useKeyboardFieldScroll } from '@/features/auth/components/use-keyboard-field-scroll';
import { useT, type Translate } from '@/features/i18n/language-store';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { getStoredTrustedIdentityPub } from '@/features/module/option-b/module-identity-pub-store';
import {
  resetModuleAndCleanup,
  runModuleResetLocalCleanup,
} from '@/features/module/option-b/module-reset';
import { normalizeSerial, SERIAL_TEXT_LEN } from '@/features/module/option-b/module-serial';
import {
  RESET_CODE_MAX_LEN,
  RESET_CODE_MIN_LEN,
  validateResetCode,
} from '@/features/module/option-b/reset-code';
import { getStoredResetCode } from '@/features/module/option-b/reset-code-store';
import { getSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import {
  PEER_STATE,
  type PeerState,
  SecretModuleRequestError,
} from '@/features/module/option-b/types';
import { moduleEntryMode } from '@/features/settings/settings-model';
import { hapticSuccess } from '@/lib/haptics';
import { useAuthStore } from '@/store/auth-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignSurfaces } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 모듈 등록 · 초기화 화면 — 설정의 모듈 행 하나가 여기로 온다.
 *
 * **입구는 하나, 각인 번호부터.** 설정 행은 이 폰에 등록된 모듈(신뢰 앵커)이 있으면
 * "모듈 초기화", 없으면 "모듈 등록" 으로 보이지만 같은 화면이다 (2026-09-09 사용자 결정).
 * 어느 이름으로 들어왔든 사용자는 제품에 각인된 6자 번호를 먼저 입력하고, 앱은 그
 * 번호를 광고하는 모듈에만 연결한다(`connectForEnrollment`). 신호 세기로 고르지 않는
 * 이유는 팝업스토어처럼 여러 모듈이 붙어 있는 자리에서 거리 차이가 노이즈에 묻혀
 * 판별이 안 되기 때문이다 — 번호는 거리와 무관하다.
 *
 * 그 다음은 **모듈이 답하는 주인 여부**로 갈라진다:
 *   - 주인 없음(unbound)   · 새 제품 → 초기화 코드를 정하고 등록                    [최초 등록]
 *   - 다른 폰 주인(stranger) · 옛 초기화 코드로 초기화 → 새 코드를 정하고 등록.
 *                             연결을 끊지 않고 같은 세션에서 이어 간다              [폰 분실]
 *   - 이 폰이 주인(owner)   · 초기화 코드 입력(저장 사본 채우기 가능) → 초기화 → 완료.
 *                             [다시 등록하기] 는 번호로 다시 연결해 최초 등록으로   [기존 폰 초기화]
 *   - 주인 없음 + 폰에는 옛 앵커 · 옛 모듈을 잃고 **새 모듈**을 붙인 경우 → "등록된 모듈과
 *                             다른 새 모듈" 안내 → 초기화 코드(폰 사본과 대조) → 폰 쪽 정리
 *                             → 새 코드를 정하고 등록                                 [모듈 분실]
 *     옛 모듈이 없으니 0x73 을 보낼 곳이 없다 — 코드는 폰이 대조하고, 역할은 "정말 지우는가"
 *     확인이다. 클라이언트는 번호 지목 등록에서 앵커와 다른 모듈을 건너뛰지 않되 앵커를
 *     보류한다(등록 성공 때만 교체).
 *
 * owner 초기화 뒤 같은 세션에서 바로 등록하지 않는 이유: 초기화가 폰의 신뢰 앵커를
 * 지우는데, owner 세션은 연결 때 이미 앵커를 박아 `pendingAnchor` 가 비어 있어 등록이
 * 앵커를 다시 박지 않는다. 번호로 재연결하면 unbound 판정 → 보류 앵커 → 등록 시 커밋으로
 * 정상 경로를 탄다 (1~2초 재스캔 비용).
 *
 * 화면을 나누지 않고 한 화면에서 단계만 바꾸는 이유: 뒤로 가기가 "연결 중" 같은 중간
 * 화면으로 되돌아가면 안 되기 때문이다. 단계 state 로 두면 뒤로 가기는 언제나 설정으로
 * 한 번에 돌아간다.
 *
 * 연결부터 끝날 때까지 `enrollmentFlowActive` 를 켜 두어 bootstrap 훅이 자기 `connect()`
 * 를 띄우지 않게 한다 — 같은 BleManager 위에서 스캔 둘이 겹치면 서로를 끊고, 코드를
 * 입력하는 동안 훅이 S3/S5 모듈에 열쇠를 요청하다 실패 루프를 돈다. 흐름이 끝나면
 * (성공 · 실패 · 취소) phase 를 idle 로 돌리고 플래그를 내려 bootstrap 이 현재 세션 기준으로
 * 다시 돌게 한다. 등록 성공이면 세션이 주인으로 살아 있어 재연결 없이 열쇠 수령부터
 * 이어진다.
 *
 * 색은 인접 화면(설정)과 같은 고정 다크 `redesignColors` 를 쓴다 — 설정만 OS 스킴을
 * 따르다 라이트 모드에서 화면이 튀었던 전례가 있어 같은 규율을 지킨다.
 */

/**
 * 코드 진행과 1:1 로 맞춘 단계.
 *   checking     · 이 폰에 등록된 모듈이 있는지 (신뢰 앵커) — 화면 이름을 정한다
 *   guide        · 안내 + 모듈 번호 입력 (초기화 모드면 저장된 코드 사본도 보여 준다)
 *   connecting   · 번호가 일치하는 광고를 찾아 연결 · 상호 인증 · 판정
 *   askOldCode   · (stranger · owner) 초기화 코드 입력
 *   replaceModule· (unbound + 옛 앵커) 모듈 교체 확인 — 초기화 코드(폰 사본) 입력
 *   resetting    · 0x73 초기화 + 폰 쪽 정리 (모듈 교체는 폰 쪽 정리만)
 *   resetDone    · (owner) 초기화 완료 — [다시 등록하기] / [완료]
 *   setResetCode · 새 초기화 코드 정하기 (입력 2회)
 *   registering  · 0x70 등록 (바인딩)
 *   done / error
 */
type Step =
  | 'checking'
  | 'guide'
  | 'connecting'
  | 'askOldCode'
  | 'replaceModule'
  | 'resetting'
  | 'resetDone'
  | 'setResetCode'
  | 'registering'
  | 'done'
  | 'error';

/** 화면 이름 — 설정 행과 같은 규칙. 흐름 자체는 모드와 무관하게 모듈의 답으로 갈라진다. */
type Mode = 'register' | 'reset';

/** 자판 위로 끌어올릴 입력 묶음 — 단계마다 다른 칸이라 이름을 따로 둔다. */
type RegistrationField = 'serial' | 'oldCode' | 'replaceCode' | 'newCode' | 'newCodeConfirm';

/**
 * 입력 묶음 하나를 `useKeyboardFieldScroll` 에 잇는 연결. 묶음(라벨 · 칸 · 오류/안내)을
 * 감싼 View 에 `onLayout`, 칸에 `onFocus`/`onBlur` 를 단다.
 */
interface FieldKeyboard {
  onLayout: (e: LayoutChangeEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
}

/**
 * 열린 등록 화면 인스턴스의 세대 (2026-11-15). 초기화(0x73) 도중 화면을 떠나면 0x73 이 끝난 뒤
 * 옛 인스턴스가 흐름을 끝내는데, 그 사이 새 화면이 열렸으면 새 화면이 클라이언트(싱글턴)와
 * 등록 흐름 플래그를 쥐고 있으므로 옛 인스턴스는 손대지 않는다.
 */
let registrationScreenGeneration = 0;

export function DeviceRegistrationScreen() {
  const router = useRouter();
  const t = useT();
  const setEnrollmentFlowActive = useSecretModuleStore((s) => s.setEnrollmentFlowActive);

  const [step, setStep] = useState<Step>('checking');
  const [mode, setMode] = useState<Mode>('register');
  const [serialInput, setSerialInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  // 연결 뒤 모듈의 판정. askOldCode 의 문구 · 취소 시 연결 유지 여부가 여기에 달렸다.
  const [peer, setPeer] = useState<PeerState | null>(null);
  const peerRef = useRef<PeerState | null>(null);
  // 초기화 모드(옛 앵커 있음)에서 지목한 모듈이 등록된 그 모듈과 **다른가**. 모듈 분실 후
  // 새 모듈이면 true — 화면 문구와 경로(replaceModule)가 달라진다.
  const [differentModule, setDifferentModule] = useState(false);
  const [oldCode, setOldCode] = useState('');
  const [oldCodeError, setOldCodeError] = useState<string | null>(null);
  const [replaceCode, setReplaceCode] = useState('');
  const [replaceCodeError, setReplaceCodeError] = useState<string | null>(null);
  const [newCode, setNewCode] = useState('');
  const [newCodeConfirm, setNewCodeConfirm] = useState('');
  const [newCodeError, setNewCodeError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // 이 폰에 저장된 초기화 코드 사본 — 초기화 모드의 안내와 owner 초기화 입력칸 채우기에 쓴다.
  const [storedCode, setStoredCode] = useState<string | null>(null);
  const [revealStored, setRevealStored] = useState(false);
  // 초기화를 거쳐 등록했는지 — 완료 문구가 다르다.
  const [afterReset, setAfterReset] = useState(false);
  // 비동기 흐름이 끝나기 전에 화면을 나가면 setState 가 사라진 컴포넌트를 건드린다.
  const mountedRef = useRef(true);
  // 연결이 살아 있고 아직 흐름이 끝나지 않은 동안 true. 이 상태로 화면을 떠나면 연결을
  // 끊어 보류 앵커(pendingAnchor)를 버린다 — 남의 모듈이 신뢰 앵커로 남으면 안 된다.
  // 단 owner 세션은 내 모듈이므로 끊지 않고 bootstrap 에 돌려준다.
  const txOpenRef = useRef(false);
  // 기존 폰 초기화(owner · 0x73)가 아직 도는 중이다. 0x73 은 수십 초 걸릴 수 있고, 그 사이
  // 뒤로 가기 · 스와이프로 나가면 언마운트가 흐름을 끝내면 안 된다 — 아직 owner 판정이라 세션을
  // bootstrap 에 넘기게 되는데, bootstrap 은 ready 인 세션을 그대로 쓰다 0x73 뒤 NOT_BOUND 로
  // 멈추고 아무도 S3 링크를 놓지 않는다(2026-11-15 리뷰). 그래서 언마운트는 흐름 종료를 미루고
  // (flowDeferredRef), 0x73 이 끝난 자리(submitOldCode)가 결과에 맞게 끝낸다.
  const resetInFlightRef = useRef(false);
  const flowDeferredRef = useRef(false);
  // 이 화면 인스턴스의 세대. 미룬 흐름을 끝낼 때, 그새 새 화면이 열려 같은 클라이언트와 플래그를
  // 쥐고 있으면 손대지 않는다(새 화면의 connectForOwnershipAction 이 이미 옛 세션을 끊었다).
  const genRef = useRef(0);

  /**
   * 흐름 종료 공통 처리. 어느 쪽이든 phase 를 idle 로 돌려 bootstrap 이 현재 세션 기준으로
   * 다시 돌게 한다 — 살아 있는 주인 세션에서는 connect() 가 즉시 반환하고 열쇠 수령부터
   * 이어지고, 끊었으면 평소처럼 스캔 루프로 돌아간다.
   */
  const endFlow = useCallback(
    (opts: { disconnect: boolean }) => {
      txOpenRef.current = false;
      if (opts.disconnect) {
        try {
          getSecretModuleClient().disconnect();
        } catch (err) {
          console.warn('[device-registration] disconnect 실패 (무시)', err);
        }
      }
      useSecretModuleStore.getState().markDisconnected();
      setEnrollmentFlowActive(false);
    },
    [setEnrollmentFlowActive],
  );

  /**
   * 진입 탐색이 빗나갔을 때 번호 입력으로 되돌린다 — **`enrollmentFlowActive` 는 켜 둔 채로.**
   *
   * 여기서 플래그를 내리면 부트스트랩이 곧바로 모듈을 잡으러 간다. 그런데 화면은 아직
   * 살아 있고 사용자가 번호를 넣는 순간 BLE 가 다시 필요하다. 둘이 같은 어댑터를 두고
   * 겹치면 스캔이 서로를 끊고, 실패하면 부트스트랩이 1.5초마다 재시도하며 스캔을 태운다.
   * 안드로이드는 30초에 5회를 넘기면 스캔을 막으므로(`Cannot start scanning operation`),
   * 결국 등록 화면의 스캔까지 함께 막혀 "모듈을 찾지 못했습니다" 가 된다
   * (2026-09-09 실기기 · 1.7초 간격 7연속 실패).
   *
   * 플래그는 이 화면을 **떠날 때** 언마운트 정리가 내린다. 그때까지는 BLE 의 주인이
   * 이 화면이라는 뜻을 유지한다.
   */
  const fallBackToGuide = useCallback(() => {
    txOpenRef.current = false;
    try {
      getSecretModuleClient().disconnect();
    } catch (err) {
      console.warn('[device-registration] disconnect 실패 (무시)', err);
    }
    setStep('guide');
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    registrationScreenGeneration += 1;
    genRef.current = registrationScreenGeneration;
    void (async () => {
      // 앵커는 화면 이름만 정한다 — "이미 등록됨" 으로 끝내지 않고 번호부터 받는다.
      // 모듈이 꺼져 있어도 앵커와 코드 사본은 남아 있으므로 연결 없이 읽을 수 있다.
      const [anchor, stored] = await Promise.all([
        getStoredTrustedIdentityPub(),
        getStoredResetCode(),
      ]);
      if (!mountedRef.current) return;
      // 설정 행과 같은 규칙으로 이름을 정한다 — 앵커만 보면 "모듈이 이미 초기화됐는데
      // 폰만 모른다" 는 상태에서 '초기화' 라고 적힌 채로 열린다 (`moduleEntryMode` 참고).
      setMode(
        moduleEntryMode({
          hasAnchor: anchor !== null,
          moduleUnbound: useSecretModuleStore.getState().errorKind === 'not_bound',
        }),
      );
      setStoredCode(stored?.code ?? null);
      // ⚠️ **BLE 주도권을 여기서 먼저 잡는다 — 앵커가 있든 없든.**
      //
      // 이 화면이 떠 있는 동안 부트스트랩 훅이 자기 스캔을 돌면 둘이 같은
      // `BleManager` 위에서 서로의 스캔을 끊는다. 안드로이드는 **30초에 5회**를
      // 넘기면 그 앱의 스캔을 통째로 막아 버리는데, 남의 모듈만 있는 환경에서
      // 부트스트랩은 `tofu_mismatch` 로 끝나 늘어나는 간격으로 계속 재시도한다(그쪽
      // 중단 가드는 `not_bound` · `not_owner` 에서 멈추지만, 정말 다른 모듈은 검증 전에
      // 건너뛰므로 `tofu_mismatch` 로 남는다) — 한 사이클이 스캔을 2~3회 쓰므로
      // 30초 예산은 금방 바닥난다. 그 뒤 사용자가 [확인]을 누르면 스캔이 조용히
      // 아무것도 못 받고, 화면에는 "번호를 확인하세요" 라는 **틀린 안내**가 뜬다.
      //
      // 앵커가 있는 경로는 c5dbf54 로 막았는데 이 분기가 남아 있었다. 정작 번호를
      // 입력해야 하는 쪽(신규 폰 · 남의 모듈)이 여기라서, 문제가 제일 잘 터지는
      // 경로가 그대로 열려 있던 셈이다. 내리는 것은 언마운트 정리가 맡는다.
      setEnrollmentFlowActive(true);
      if (anchor === null) {
        // 이 폰에 등록된 모듈이 없다 — 어느 모듈인지 번호로 지목해야 한다.
        setStep('guide');
        return;
      }

      // 이미 등록된 모듈이 있으면 **번호를 묻지 않는다.** 각인 번호는 여러 모듈 중
      // 하나를 고르는 값인데, 여기서는 고를 것이 없다 — 이 폰의 모듈은 하나뿐이고
      // 앱이 그게 누군지 앵커로 알고 있다. 번호를 또 물으면 사용자는 몇 달 전 카드를
      // 다시 찾아야 하고, 카드를 잃었으면 자기 모듈을 초기화하지도 못한다.
      //
      // 소유권 조작 모드로 붙는다(`connect()` 는 남의 모듈을 건너뛴다). 내 모듈이면
      // 곧바로 초기화 코드를 묻고, 아니면(꺼져 있음 · 다른 모듈) 번호 입력으로 간다.
      txOpenRef.current = true;
      try {
        const judged = await getSecretModuleClient().connectForOwnershipAction();
        if (!mountedRef.current) return;
        if (judged === PEER_STATE.owner) {
          peerRef.current = judged;
          setPeer(judged);
          setDifferentModule(false);
          setOldCode('');
          setOldCodeError(null);
          setStep('askOldCode');
          return;
        }
        // 내 모듈이 아니다 — 모듈을 잃었거나 남의 것이다. 번호로 지목받는다.
        fallBackToGuide();
      } catch {
        // 못 붙었다(모듈이 꺼져 있음 등). 실패로 처리하지 않는다 — 번호를 받아
        // 다시 시도하면 되는 상황이다.
        if (!mountedRef.current) return;
        fallBackToGuide();
      }
    })();
    return () => {
      mountedRef.current = false;
      // 기존 폰 초기화(0x73) 도중에 나갔다 — 흐름 종료는 0x73 이 끝난 뒤 submitOldCode 가 한다.
      // 플래그도 그때까지 올려 둔다: bootstrap 이 그 세션에 K_seal 을 줄 세우지 않고, 레이아웃이
      // 등록 화면을 다시 밀어 넣지도 않는다.
      if (resetInFlightRef.current && peerRef.current === PEER_STATE.owner) {
        flowDeferredRef.current = true;
        return;
      }
      // 중간에 나감(뒤로 가기 · 앱 전환). 내 모듈(owner) 세션이면 살려 두고, 아니면 끊어서 보류
      // 앵커를 버린다. 초기화에 성공한 뒤에는 peerRef 가 unbound 라 여기서도 끊는다(이미 놓았으면
      // disconnect 는 멱등).
      if (txOpenRef.current) endFlow({ disconnect: peerRef.current !== PEER_STATE.owner });
      // 어떤 경로로 나가든 bootstrap 이 다시 돌 수 있게 반드시 되돌린다.
      setEnrollmentFlowActive(false);
    };
  }, [endFlow, fallBackToGuide, setEnrollmentFlowActive]);

  const fail = useCallback(
    (err: unknown) => {
      // 화면에만 띄우고 끝내면 원인이 어디에도 안 남는다. 실기기에서 "진행하지 못했다"
      // 만 보이고 로그가 비어 있어 원인을 못 좁혔다(2026-09-09). 사용자에게 보여 줄
      // 문구와 **개발자가 볼 원본**은 다른 것이라, 원본을 그대로 남긴다.
      console.warn('[device-registration] 실패 ·', err);
      setErrorMessage(describeError(err, t));
      endFlow({ disconnect: true });
      setStep('error');
    },
    [endFlow, t],
  );

  /** 번호로 연결·판정. 최초 진입과 owner 초기화 뒤 [다시 등록하기] 가 함께 쓴다. */
  const connectBySerial = useCallback(
    async (serial: string) => {
      setStep('connecting');
      setEnrollmentFlowActive(true);
      txOpenRef.current = true;
      peerRef.current = null;
      setPeer(null);

      try {
        const client = getSecretModuleClient();
        const judged = await client.connectForEnrollment(serial);
        if (!mountedRef.current) return;
        peerRef.current = judged;
        setPeer(judged);

        // 초기화 모드(옛 앵커 있음)면 지목한 모듈이 등록된 그 모듈인지 본다. 옛 모듈을
        // 잃고 새 모듈을 붙였으면 다르다. 앵커 자체는 등록 성공 전까지 바뀌지 않는다.
        // ⚠️ `mode` 로 판단하면 안 된다. `mode` 는 마운트 때 한 번만 정해지는데
        // 초기화하면 앵커가 지워지므로, 방금 초기화한 **바로 그 모듈**을 다시 만났을 때
        // 여전히 'reset' 인 채로 "다른 새 모듈입니다" 라는 파괴적 화면이 떴다.
        // 그 시점의 앵커를 다시 읽어 판단한다(2026-09-09 코드리뷰).
        const anchor = await getStoredTrustedIdentityPub();
        if (!mountedRef.current) return;
        let different = false;
        if (anchor !== null) {
          const claim = await client.buildOwnershipClaimRequest();
          if (!mountedRef.current) return;
          different = !sameBytes(anchor, claim.moduleIdentityPub);
        }
        setDifferentModule(different);

        if (judged === PEER_STATE.unbound) {
          // 앵커가 남아 있고 그게 **다른 모듈**일 때만 교체 확인이다. 앵커가 없으면
          // (최초 등록 · 초기화 직후 재등록) 그냥 등록 경로로 간다.
          if (anchor !== null && different) {
            // 옛 앵커가 있는데 주인 없는 모듈 — 모듈 분실 후 새 모듈. 기존 연결 정보를
            // 지우고 바꿀지 확인한다 (초기화 코드는 폰 사본과 대조).
            setReplaceCode('');
            setReplaceCodeError(null);
            setStep('replaceModule');
            return;
          }
          // 앵커가 **이 모듈**을 가리키는데 모듈에는 주인이 없다 — 지난번 초기화가
          // 모듈에는 닿았는데 폰이 정리를 못 끝낸 상태다(응답 유실 · 앱 종료 · 배터리).
          // 여기서 마저 지운다. 이 자리가 화해에 맞는 이유는, 방금 상호인증을 끝내
          // 세션이 살아 있고 **모듈 identity 를 앵커와 대조**했기 때문이다 — 옆 사람의
          // 미바인딩 모듈을 내 것으로 오인할 수가 없다. 초기화 직후 곧바로 재시도하는
          // 경로에서는 이미 정리가 끝나 있어 여기 걸리지 않는다(앵커가 없다).
          if (anchor !== null) {
            console.warn(
              '[device-registration] 앵커는 남았는데 모듈은 주인 없음 · 폰 정리 마저 진행',
            );
            await runModuleResetLocalCleanup();
            if (!mountedRef.current) return;
            setAfterReset(true);
            setMode('register');
          }
          // 새 제품 — 코드를 정하고 등록한다.
          setNewCode('');
          setNewCodeConfirm('');
          setNewCodeError(null);
          setStep('setResetCode');
          return;
        }
        // stranger(다른 폰의 모듈 · 폰 분실) 와 owner(내 모듈 · 기존 폰 초기화) 둘 다
        // 초기화 코드를 묻는다. 연결은 유지한다.
        setOldCode('');
        setOldCodeError(null);
        setStep('askOldCode');
      } catch (err) {
        if (!mountedRef.current) return;
        fail(err);
      }
    },
    [setEnrollmentFlowActive, fail],
  );

  const startConnect = useCallback(async () => {
    // 형식 검증을 **연결 전에** 끝낸다 — 오타로 10초를 스캔한 뒤 "못 찾음" 이라고
    // 하면 사용자는 원인이 번호인지 모듈인지 알 수 없다.
    let serial: string;
    try {
      serial = normalizeSerial(serialInput);
    } catch {
      setInputError(
        t(
          `Enter the ${SERIAL_TEXT_LEN}-character module ID exactly as printed.`,
          `모듈에 새겨진 ${SERIAL_TEXT_LEN}자리 ID 를 그대로 입력하세요.`,
        ),
      );
      return;
    }
    setInputError(null);
    setAfterReset(false);
    await connectBySerial(serial);
  }, [serialInput, connectBySerial, t]);

  const submitOldCode = useCallback(async () => {
    let code: string;
    try {
      code = validateResetCode(oldCode);
    } catch {
      setOldCodeError(
        t(
          'Enter the reset code (letters and numbers only).',
          '초기화 코드를 입력하세요 (영문·숫자만).',
        ),
      );
      return;
    }
    setOldCodeError(null);
    setStep('resetting');
    resetInFlightRef.current = true;
    // 화면을 이미 떠났고(언마운트가 흐름 종료를 미룸) 그 뒤 새 화면이 열리지 않았으면, 여기서
    // 흐름을 끝낼 책임이 이 인스턴스에 있다.
    const ownsDeferredFlow = () =>
      flowDeferredRef.current && genRef.current === registrationScreenGeneration;
    try {
      // 0x73 + 폰 쪽 정리(앵커 · 비밀 DB · K_author 캐시 · 코드 사본).
      await resetModuleAndCleanup(getSecretModuleClient(), code);
      resetInFlightRef.current = false;
      if (!mountedRef.current) {
        // 초기화는 끝났다 — [완료] 와 같이 끊고 bootstrap 에 돌려준다.
        if (ownsDeferredFlow()) {
          peerRef.current = PEER_STATE.unbound;
          endFlow({ disconnect: true });
        }
        return;
      }
      setStoredCode(null);
      setAfterReset(true);
      // 앵커가 지워졌다 — 번호 입력으로 돌아가도 "초기화" 가 아니라 "등록" 화면이다.
      setMode('register');
      // 초기화가 끝났으니 이 세션은 더 이상 주인(S4) 세션이 아니다 — 모듈은 S3 다. 판정을 맞춰 둔다.
      // owner 로 남겨 두면 뒤로 가기 · 스와이프로 떠날 때 언마운트 정리가 "내 모듈 세션" 으로 보고
      // 연결을 살려 bootstrap 에 넘긴다. bootstrap 의 connect() 는 ready 라서 곧바로 반환해 평소
      // 연결의 "주인 아닌 모듈은 놓는다" 를 건너뛰고, getKSeal 이 NOT_BOUND 로 끝나면 재시도도
      // 멈춘다 — 아무도 링크를 놓지 않아 모듈이 광고하지 못한다(옛 펌웨어는 무기한, link guard 가
      // 있어도 0x73 뒤 15초). 폰 분실 흐름(stranger)은 원래 끊는 쪽이라 동작이 같다.
      const wasOwner = peerRef.current === PEER_STATE.owner;
      peerRef.current = PEER_STATE.unbound;
      if (wasOwner) {
        // 기존 폰 초기화 — 여기서 끝낼 수도, 다시 등록할 수도 있다. 앵커는 지워졌고 이 S3 세션은
        // 다시 쓰지 않으므로 **지금 놓는다**: [다시 등록하기] 는 번호 입력부터 새로 붙고
        // (connectForEnrollment), [완료] · 뒤로 가기는 bootstrap 에 돌려준다. 쥐고 있으면 이 모듈을
        // 넘겨받을 다른 폰이 광고를 못 본다(docs/PHASE3_MODULE_BINDING_FSM.md § 4.4).
        // txOpenRef 는 true 로 둔다 — 화면을 떠날 때 endFlow 가 markDisconnected 와 플래그 내리기를
        // 해야 bootstrap 이 다시 돈다. 여기서 나는 'disconnected' 이벤트는 등록 흐름 중이라
        // bootstrap 이 무시한다(use-secret-module-bootstrap 의 enrollmentFlowActive 가드).
        try {
          getSecretModuleClient().disconnect();
        } catch (err) {
          console.warn('[device-registration] disconnect 실패 (무시)', err);
        }
        setStep('resetDone');
        return;
      }
      // 폰 분실 — 같은 세션에서 곧바로 새 코드를 정하고 등록한다.
      setNewCode('');
      setNewCodeConfirm('');
      setNewCodeError(null);
      setStep('setResetCode');
    } catch (err) {
      resetInFlightRef.current = false;
      if (!mountedRef.current) {
        // 틀린 코드면 모듈은 그대로 내 것(S4)이다 — 세션을 bootstrap 에 넘긴다(지금의 [취소] 와
        // 같다). 다른 실패는 fail() 처럼 끊는다.
        if (ownsDeferredFlow()) {
          endFlow({
            disconnect: !(err instanceof SecretModuleRequestError && err.kind === 'reset_rejected'),
          });
        }
        return;
      }
      if (err instanceof SecretModuleRequestError && err.kind === 'reset_rejected') {
        // 틀린 코드 — 연결을 유지한 채 다시 묻는다 (모듈이 5회까지 허용).
        setOldCodeError(
          t(
            'Incorrect reset code. Enter the code you set when registering this module.',
            '초기화 코드가 틀렸어요. 이 모듈을 등록할 때 정한 코드를 입력하세요.',
          ),
        );
        setStep('askOldCode');
        return;
      }
      fail(err);
    }
  }, [oldCode, fail, endFlow, t]);

  /**
   * 모듈 교체 확인 — 옛 모듈이 없으니 0x73 을 보낼 곳이 없다. 코드는 폰 사본과 대조해
   * "정말 지우는가" 를 확인하고, 폰 쪽만 정리한 뒤 새 모듈 등록으로 이어 간다.
   * 사본이 없으면(손상 등) 대조 없이 확인 버튼만으로 진행한다.
   */
  const submitReplace = useCallback(async () => {
    if (storedCode !== null && replaceCode.trim() !== storedCode) {
      setReplaceCodeError(
        t(
          'Incorrect reset code. Enter the code you set for the old module.',
          '초기화 코드가 틀렸어요. 예전 모듈에 정한 코드를 입력하세요.',
        ),
      );
      return;
    }
    setReplaceCodeError(null);
    setStep('resetting');
    try {
      await runModuleResetLocalCleanup();
      if (!mountedRef.current) return;
      setStoredCode(null);
      setAfterReset(true);
      setMode('register');
      setNewCode('');
      setNewCodeConfirm('');
      setNewCodeError(null);
      setStep('setResetCode');
    } catch (err) {
      if (!mountedRef.current) return;
      fail(err);
    }
  }, [storedCode, replaceCode, fail, t]);

  const submitNewCode = useCallback(async () => {
    let code: string;
    try {
      code = validateResetCode(newCode);
    } catch {
      setNewCodeError(
        t(
          `Use at least ${RESET_CODE_MIN_LEN} letters and numbers only.`,
          `영문·숫자만 ${RESET_CODE_MIN_LEN}자 이상 입력하세요.`,
        ),
      );
      return;
    }
    if (newCodeConfirm.trim() !== code) {
      setNewCodeError(t('Codes do not match.', '코드가 일치하지 않아요.'));
      return;
    }
    setNewCodeError(null);
    setStep('registering');
    try {
      const username = useAuthStore.getState().username;
      await getSecretModuleClient().enrollOwner(sha256(new TextEncoder().encode(username)), code);
      if (!mountedRef.current) return;
      // 성공 — 세션은 주인(S4)으로 살아 있다. 끊지 않고 bootstrap 에 넘긴다.
      peerRef.current = PEER_STATE.owner;
      endFlow({ disconnect: false });
      hapticSuccess();
      setStep('done');
    } catch (err) {
      if (!mountedRef.current) return;
      fail(err);
    }
  }, [newCode, newCodeConfirm, endFlow, fail, t]);

  /**
   * owner 초기화 완료 → [다시 등록하기]. 번호를 넣고 들어왔으면 그 번호로 다시 연결하고, 앵커
   * 경로처럼 번호 없이 왔으면 번호 입력부터 받는다.
   */
  const registerAgain = useCallback(async () => {
    let serial: string;
    try {
      serial = normalizeSerial(serialInput);
    } catch {
      setStep('guide');
      return;
    }
    await connectBySerial(serial);
  }, [serialInput, connectBySerial]);

  /** owner 초기화 완료 → [완료]. 모듈은 새 제품 상태 — 세션을 끊고 설정으로. */
  const finishAfterReset = useCallback(() => {
    // 세션은 초기화 직후 이미 놓았다. endFlow 가 phase 를 idle 로 돌리고 플래그를 내려 bootstrap 에
    // 돌려준다 — 그쪽은 미바인딩 모듈을 만나면 놓고 not_bound 로 멈춘다(등록 전 새 제품과 같은 동작).
    peerRef.current = null;
    endFlow({ disconnect: true });
    router.back();
  }, [endFlow, router]);

  const close = useCallback(() => {
    // 진행 중이면 unmount 정리가 연결을 정리한다 (owner 는 유지 · 나머지는 해제).
    router.back();
  }, [router]);

  const retry = useCallback(() => {
    setErrorMessage(null);
    setStep('guide');
  }, []);

  const fillStoredCode = useCallback(() => {
    if (storedCode !== null) {
      setOldCode(storedCode);
      setOldCodeError(null);
    }
  }, [storedCode]);

  // 이 앱은 자판이 올라와도 창이 줄지 않는다(`useKeyboardLift` 주석). 초기화 코드 확인 칸 ·
  // 안내가 긴 초기화/교체 단계의 코드 칸이 자판 밑에 깔렸고, 본문이 화면에 다 들어가면 스크롤도
  // 안 돼 꺼낼 수 없었다. 자판이 아래 버튼 묶음을 넘어 가린 만큼 스크롤 영역을 줄이고 포커스된
  // 칸을 끌어올린다. 버튼 묶음은 그대로 자판 뒤에 둔다 — 자판을 닫으면 보이던 화면 그대로다.
  const scrollRef = useRef<ScrollView>(null);
  const keyboard = useKeyboardFieldScroll<RegistrationField>(scrollRef);
  const [footerHeight, setFooterHeight] = useState(0);
  const keyboardOverlap = Math.max(0, keyboard.bottomPadding - footerHeight);
  const fieldKeyboard = (key: RegistrationField): FieldKeyboard => ({
    onLayout: keyboard.fieldLayout(key),
    onFocus: keyboard.fieldFocus(key),
    onBlur: keyboard.fieldBlur,
  });

  // 버튼 활성 판정 — 목업: 입력이 유효할 때만 라임, 아니면 회색(`AuthPrimaryButton`).
  // 형식 오류 문구는 [Continue]/[Confirm] 을 누른 뒤 기존 검증이 채운다.
  const serialReady = serialInput.replace(/[^0-9A-Za-z]/g, '').length >= SERIAL_TEXT_LEN;
  const newCodeReady = isResetCodeShape(newCode) && newCodeConfirm.length > 0;
  const oldCodeReady = oldCode.trim().length > 0;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <ScrollView
        ref={scrollRef}
        testID="device-registration-scroll"
        style={[styles.scroll, { marginBottom: keyboardOverlap }]}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        onLayout={keyboard.onViewportLayout}
        onScrollBeginDrag={keyboard.onScrollBeginDrag}
        onScrollEndDrag={keyboard.onScrollEndDrag}
        onMomentumScrollEnd={keyboard.onMomentumScrollEnd}
        onContentSizeChange={keyboard.onContentSizeChange}
      >
        {step === 'checking' ? (
          <CenterStatus
            title="Checking module…"
            body={
              mode === 'reset'
                ? t(
                    'Looking for the module registered to this phone.\nIf it isn’t found, you’ll enter a module ID.',
                    '이 휴대폰에 등록된 모듈을 찾는 중이에요.\n못 찾으면 모듈 ID 입력으로 넘어가요.',
                  )
                : undefined
            }
          />
        ) : null}
        {step === 'guide' ? (
          <GuideStep
            mode={mode}
            value={serialInput}
            onChange={(v) => {
              setSerialInput(v);
              if (inputError !== null) setInputError(null);
            }}
            error={inputError}
            keyboard={fieldKeyboard('serial')}
            storedCode={storedCode}
            revealStored={revealStored}
            onToggleStored={() => setRevealStored((v) => !v)}
          />
        ) : null}
        {step === 'connecting' ? (
          <CenterStatus
            title="Finding module…"
            body={t(
              `Connecting to module ${serialInput.trim().toUpperCase()}.\nMake sure the module is attached to your phone.`,
              `${serialInput.trim().toUpperCase()} 모듈에 연결하는 중이에요.\n모듈이 휴대폰에 붙어 있는지 확인하세요.`,
            )}
          />
        ) : null}
        {step === 'askOldCode' ? (
          <AskOldCodeStep
            variant={peer === PEER_STATE.owner ? 'owner' : 'stranger'}
            mode={mode}
            differentModule={differentModule}
            value={oldCode}
            onChange={(v) => {
              setOldCode(v);
              if (oldCodeError !== null) setOldCodeError(null);
            }}
            error={oldCodeError}
            keyboard={fieldKeyboard('oldCode')}
            storedCode={storedCode}
            revealStored={revealStored}
            onToggleStored={() => setRevealStored((v) => !v)}
            onFillStored={fillStoredCode}
          />
        ) : null}
        {step === 'replaceModule' ? (
          <ReplaceModuleStep
            requireCode={storedCode !== null}
            value={replaceCode}
            onChange={(v) => {
              setReplaceCode(v);
              if (replaceCodeError !== null) setReplaceCodeError(null);
            }}
            error={replaceCodeError}
            keyboard={fieldKeyboard('replaceCode')}
          />
        ) : null}
        {step === 'resetting' ? (
          <CenterStatus
            title={peer === PEER_STATE.unbound ? 'Clearing old module…' : 'Resetting module…'}
            body={
              peer === PEER_STATE.unbound
                ? t(
                    'Removing the old module’s keys and history from this phone.',
                    '이 휴대폰에서 예전 모듈의 키와 기록을 지우는 중이에요.',
                  )
                : t(
                    'The module is erasing its keys and registration.\nKeep it attached and wait a moment.',
                    '모듈이 키와 등록 정보를 지우는 중이에요.\n모듈을 붙인 채로 잠시 기다려 주세요.',
                  )
            }
          />
        ) : null}
        {step === 'resetDone' ? (
          <CenterResult
            title="Module reset"
            body={t(
              'The module is back to a new state.\nRegister it again to keep using it on this phone.',
              '모듈이 새 제품 상태로 돌아갔어요.\n이 휴대폰에서 계속 쓰려면 다시 등록하세요.',
            )}
          />
        ) : null}
        {step === 'setResetCode' ? (
          <SetResetCodeStep
            afterReset={afterReset}
            value={newCode}
            confirm={newCodeConfirm}
            onChange={(v) => {
              setNewCode(v);
              if (newCodeError !== null) setNewCodeError(null);
            }}
            onChangeConfirm={(v) => {
              setNewCodeConfirm(v);
              if (newCodeError !== null) setNewCodeError(null);
            }}
            error={newCodeError}
            keyboard={fieldKeyboard('newCode')}
            confirmKeyboard={fieldKeyboard('newCodeConfirm')}
          />
        ) : null}
        {step === 'registering' ? (
          <CenterStatus
            title="Registering module…"
            body={t(
              'The module is saving this phone as its owner.',
              '모듈이 이 휴대폰을 주인으로 저장하는 중이에요.',
            )}
          />
        ) : null}
        {step === 'done' ? (
          <CenterResult
            title="Module registered"
            body={t(
              'You can now use Secret Chat on this phone.\nAttach the module to connect automatically.',
              '이제 이 휴대폰에서 비밀 채팅을 쓸 수 있어요.\n모듈을 붙이면 자동으로 연결돼요.',
            )}
          />
        ) : null}
        {step === 'error' ? (
          <CenterResult
            title="Couldn’t continue"
            body={errorMessage ?? ''}
            bodyTestID="device-registration-error"
            tone="error"
          />
        ) : null}
      </ScrollView>

      {/* 버튼은 스크롤 밖 고정 — 안내가 길어져도 다음 단계가 화면 밖으로 밀리지 않는다.
          목업: 위는 꽉 찬 주 버튼, 아래는 회색 글자 링크. */}
      <View
        testID="device-registration-footer"
        style={styles.footer}
        onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
      >
        {step === 'guide' ? (
          <>
            <AuthPrimaryButton
              testID="device-registration-confirm"
              text={t('Continue', '계속')}
              enabled={serialReady}
              onPress={() => void startConnect()}
            />
            <FooterLink
              testID="device-registration-back"
              label={t('Back to Settings', '설정으로 돌아가기')}
              onPress={close}
            />
          </>
        ) : null}
        {step === 'askOldCode' ? (
          <>
            <SolidButton
              testID="device-registration-reset-confirm"
              label={
                peer === PEER_STATE.owner
                  ? t('Reset Module', '모듈 초기화')
                  : t('Reset and Continue', '초기화하고 계속')
              }
              tone={peer === PEER_STATE.owner ? 'danger' : 'primary'}
              enabled={oldCodeReady}
              onPress={() => void submitOldCode()}
            />
            <FooterLink
              testID="device-registration-reset-cancel"
              label={t('Cancel', '취소')}
              onPress={close}
            />
          </>
        ) : null}
        {step === 'replaceModule' ? (
          <>
            <SolidButton
              testID="device-registration-replace-confirm"
              label={t('Replace with This Module', '이 모듈로 교체')}
              tone="danger"
              enabled={storedCode === null || replaceCode.trim().length > 0}
              onPress={() => void submitReplace()}
            />
            <FooterLink
              testID="device-registration-replace-cancel"
              label={t('Cancel', '취소')}
              onPress={close}
            />
          </>
        ) : null}
        {step === 'resetDone' ? (
          <>
            <AuthPrimaryButton
              testID="device-registration-register-again"
              text={t('Register Again', '다시 등록하기')}
              enabled
              onPress={() => void registerAgain()}
            />
            <FooterLink
              testID="device-registration-reset-done"
              label={t('Done', '완료')}
              onPress={finishAfterReset}
            />
          </>
        ) : null}
        {step === 'setResetCode' ? (
          <>
            <AuthPrimaryButton
              testID="device-registration-code-confirm"
              text={t('Confirm', '확인')}
              enabled={newCodeReady}
              onPress={() => void submitNewCode()}
            />
            {/* 목업의 [Previous] — 모듈 ID 입력으로 되돌린다(연결은 끊는다). */}
            <FooterLink
              testID="device-registration-code-cancel"
              label={t('Previous', '이전')}
              onPress={fallBackToGuide}
            />
          </>
        ) : null}
        {step === 'done' ? (
          <AuthPrimaryButton
            testID="device-registration-done"
            text={t('Done', '완료')}
            enabled
            onPress={close}
          />
        ) : null}
        {step === 'error' ? (
          <>
            <AuthPrimaryButton
              testID="device-registration-retry"
              text={t('Try Again', '다시 시도')}
              enabled
              onPress={retry}
            />
            <FooterLink
              testID="device-registration-error-close"
              label={t('Cancel', '취소')}
              onPress={close}
            />
          </>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

/** 두 줄 제목(Michroma 40 · 라임) + 라임 안내 — 비밀번호 화면들과 같은 머리. */
function StepHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.subtitle}>{subtitle}</Text>
    </>
  );
}

/** 목업의 "Finding module…" — 돌아가는 표시 + 회색 Michroma 제목 + 회색 안내. */
function CenterStatus({ title, body }: { title: string; body?: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color={redesignColors.onDarkMuted} />
      <Text style={styles.statusTitle}>{title}</Text>
      {body !== undefined ? <Text style={styles.statusBody}>{body}</Text> : null}
    </View>
  );
}

/** 목업의 "Module registered" — 라임 픽셀 마크 + 라임 Michroma 제목 + 라임 안내. */
function CenterResult({
  title,
  body,
  bodyTestID,
  tone = 'success',
}: {
  title: string;
  body: string;
  bodyTestID?: string;
  tone?: 'success' | 'error';
}) {
  const color = tone === 'success' ? redesignColors.lime : ERROR_RED;
  return (
    <View style={styles.center}>
      {tone === 'success' ? (
        <OnboardingPixelMark size={64} color={redesignColors.lime} />
      ) : (
        <LucideIcon name="alertTriangle" size={56} color={ERROR_RED} strokeWidth={1.5} />
      )}
      <Text style={[styles.resultTitle, { color }]}>{title}</Text>
      <Text testID={bodyTestID} style={[styles.resultBody, { color }]}>
        {body}
      </Text>
    </View>
  );
}

/** 1단계 — 모듈 ID 입력 + 순서 안내 (목업 "Register Module"). */
function GuideStep({
  mode,
  value,
  onChange,
  error,
  keyboard,
  storedCode,
  revealStored,
  onToggleStored,
}: {
  mode: Mode;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  keyboard: FieldKeyboard;
  storedCode: string | null;
  revealStored: boolean;
  onToggleStored: () => void;
}) {
  const reset = mode === 'reset';
  const t = useT();
  return (
    <>
      <StepHeader
        title={reset ? 'Reset\nModule' : 'Register\nModule'}
        subtitle={
          reset
            ? t(
                'Enter the ID of the module to reset,\nor of a new module to register.',
                '초기화할 모듈이나 새로 등록할\n모듈의 ID 를 입력하세요.',
              )
            : t(
                'Register your module to keep\nyour chat private and secure.',
                '모듈을 등록하면 대화를\n안전하게 지킬 수 있어요.',
              )
        }
      />

      <View testID="device-registration-serial-group" onLayout={keyboard.onLayout}>
        <View style={styles.firstLabel}>
          <FormLabel text={t('Module ID', '모듈 ID')} required />
        </View>
        <View style={styles.labelGap} />
        <FormField
          testID="device-registration-serial"
          value={value}
          onChangeText={onChange}
          onFocus={keyboard.onFocus}
          onBlur={keyboard.onBlur}
          placeholder={t('e.g. DBUFWA', '예: DBUFWA')}
          placeholderTextColor={MUTED}
          autoCapitalize="characters"
          autoComplete="off"
          // 6자 + 사용자가 붙이는 하이픈·공백 여유. 정규화가 걷어낸다.
          maxLength={SERIAL_TEXT_LEN + 2}
          accessibilityLabel={t('Module ID', '모듈 ID')}
        />
        {error !== null ? (
          <Text testID="device-registration-serial-error" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </View>

      <Text style={styles.sectionLabel}>{t('Steps', '순서')}</Text>
      <View style={styles.card}>
        <GuideLine
          index={1}
          text={t(
            'Attach the module to your phone. It will turn on automatically when the magnets connect.',
            '모듈을 휴대폰에 붙이세요. 자석이 붙으면 자동으로 켜져요.',
          )}
        />
        <GuideLine
          index={2}
          text={t(
            `Enter the ${SERIAL_TEXT_LEN}-character module ID printed on the device.`,
            `기기에 새겨진 ${SERIAL_TEXT_LEN}자리 모듈 ID 를 입력하세요.`,
          )}
        />
        <GuideLine
          index={3}
          text={
            reset
              ? t(
                  'Once connected, enter the reset code to reset it. For a new module, you confirm removing the old module’s info, then register it.',
                  '연결되면 초기화 코드를 입력해 초기화해요. 새 모듈이면 예전 모듈 정보를 지울지 확인한 뒤 등록으로 넘어가요.',
                )
              : t(
                  'Once connected, set a reset code to complete registration. Use the same reset code when registering the module on another phone.',
                  '연결되면 초기화 코드를 정해 등록을 마쳐요. 다른 휴대폰에 등록할 때도 같은 초기화 코드를 써요.',
                )
          }
        />
      </View>

      {reset ? (
        <StoredCodeCard code={storedCode} revealed={revealStored} onToggle={onToggleStored} />
      ) : null}
    </>
  );
}

/** 저장된 초기화 코드 사본 — 기본은 가린 채, [Show] 로 드러낸다. */
function StoredCodeCard({
  code,
  revealed,
  onToggle,
  onFill,
}: {
  code: string | null;
  revealed: boolean;
  onToggle: () => void;
  onFill?: () => void;
}) {
  const t = useT();
  return (
    <>
      <Text style={styles.sectionLabel}>{t('Saved Reset Code', '저장된 초기화 코드')}</Text>
      <View style={styles.card}>
        {code === null ? (
          <Text style={styles.cardBody}>
            {t(
              'No saved code. Either no module was registered on this phone, or the copy was removed by a reset or sign-out. The code is the one you set when registering.',
              '저장된 코드가 없어요. 이 휴대폰에 등록한 모듈이 없거나, 초기화·로그아웃으로 사본이 지워졌어요. 코드는 등록할 때 정한 값이에요.',
            )}
          </Text>
        ) : (
          <>
            <Text
              testID="device-registration-stored-code"
              style={styles.codeText}
              selectable={revealed}
            >
              {revealed ? code : '•'.repeat(Math.min(code.length, 12))}
            </Text>
            <View style={styles.cardActions}>
              <Pressable
                testID="device-registration-stored-toggle"
                onPress={onToggle}
                accessibilityRole="button"
                style={styles.smallButton}
              >
                <Text style={styles.smallButtonText}>
                  {revealed ? t('Hide', '숨기기') : t('Show', '보기')}
                </Text>
              </Pressable>
              {onFill !== undefined ? (
                <Pressable
                  testID="device-registration-stored-fill"
                  onPress={onFill}
                  accessibilityRole="button"
                  style={styles.smallButton}
                >
                  <Text style={styles.smallButtonText}>{t('Fill In', '채우기')}</Text>
                </Pressable>
              ) : null}
            </View>
          </>
        )}
      </View>
    </>
  );
}

/**
 * 초기화 코드 입력 — 모듈에 주인이 있을 때(목업 밖 · 같은 디자인).
 *   stranger · 다른 폰의 모듈(폰 분실) — 옛 코드로 초기화하고 이어서 등록한다
 *   owner    · 내 모듈(기존 폰 초기화) — 저장 사본을 채울 수 있다. 등록 모드로 들어왔는데
 *              owner 면(앵커 없이 재설치 등) 초기화 없이 그대로 써도 된다고 알려 준다
 */
function AskOldCodeStep({
  variant,
  mode,
  differentModule,
  value,
  onChange,
  error,
  keyboard,
  storedCode,
  revealStored,
  onToggleStored,
  onFillStored,
}: {
  variant: 'owner' | 'stranger';
  mode: Mode;
  differentModule: boolean;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  keyboard: FieldKeyboard;
  storedCode: string | null;
  revealStored: boolean;
  onToggleStored: () => void;
  onFillStored: () => void;
}) {
  const owner = variant === 'owner';
  const t = useT();
  const [visible, setVisible] = useState(false);
  return (
    <>
      <StepHeader
        title={'Reset\nModule'}
        subtitle={
          owner
            ? t(
                'This module is registered to this phone.\nResetting erases its Secret Chat history here.',
                '이 휴대폰에 등록된 모듈이에요.\n초기화하면 여기 있는 비밀 채팅 기록이 지워져요.',
              )
            : t(
                'This module is registered to another phone.\nEnter its reset code to reset and register it here.',
                '다른 휴대폰에 등록된 모듈이에요.\n초기화 코드를 입력하면 초기화하고 여기에 등록해요.',
              )
        }
      />

      {owner && differentModule ? (
        <Text style={[styles.notice, styles.noticeWarn]}>
          {t(
            'This isn’t the module registered to this phone. Check the module ID. If you continue, this module is reset and the old module’s connection info is removed.',
            '이 휴대폰에 등록된 모듈이 아니에요. 모듈 ID 를 확인하세요. 계속하면 이 모듈이 초기화되고 예전 모듈의 연결 정보가 지워져요.',
          )}
        </Text>
      ) : null}
      {!owner && mode === 'reset' ? (
        <Text style={styles.notice}>
          {t(
            'The connection info and Secret Chat history of the module registered to this phone will also be removed.',
            '이 휴대폰에 등록된 모듈의 연결 정보와 비밀 채팅 기록도 함께 지워져요.',
          )}
        </Text>
      ) : null}
      {owner && mode === 'register' ? (
        <Text style={styles.notice}>
          {t(
            'This module already belongs to this phone. Tap Cancel to keep using it without resetting — the connection stays.',
            '이미 이 휴대폰의 모듈이에요. 초기화 없이 계속 쓰려면 취소를 누르세요 — 연결은 유지돼요.',
          )}
        </Text>
      ) : null}

      {owner ? (
        <StoredCodeCard
          code={storedCode}
          revealed={revealStored}
          onToggle={onToggleStored}
          onFill={onFillStored}
        />
      ) : null}

      <View testID="device-registration-old-code-group" onLayout={keyboard.onLayout}>
        <View style={styles.firstLabel}>
          <FormLabel text={t('Reset Code', '초기화 코드')} required />
        </View>
        <View style={styles.labelGap} />
        <FormField
          testID="device-registration-old-code"
          value={value}
          onChangeText={onChange}
          onFocus={keyboard.onFocus}
          onBlur={keyboard.onBlur}
          placeholder={t('The code you set when registering', '등록할 때 정한 코드')}
          placeholderTextColor={MUTED}
          autoComplete="off"
          maxLength={RESET_CODE_MAX_LEN}
          secureTextEntry={!visible}
          textContentType="oneTimeCode"
          accessibilityLabel={t('Reset Code', '초기화 코드')}
          rightSlot={<EyeToggle visible={visible} onPress={() => setVisible((v) => !v)} />}
        />
        {error !== null ? (
          <Text testID="device-registration-old-code-error" style={styles.error}>
            {error}
          </Text>
        ) : (
          <Text style={styles.hint}>{t('Case-sensitive.', '대소문자를 구분해요.')}</Text>
        )}
      </View>

      <Text style={styles.notice}>
        {owner
          ? t(
              'Use this before giving the module to someone else or moving to a new phone. ',
              '모듈을 다른 사람에게 주거나 새 휴대폰으로 옮기기 전에 쓰세요. ',
            )
          : t(
              'Resetting permanently erases the Secret Chat keys and history stored on this module. ',
              '초기화하면 이 모듈에 저장된 비밀 채팅 키와 기록이 영구히 지워져요. ',
            )}
        {t(
          'After 5 wrong attempts, detach and reattach the module to try again. Without the code, the module can’t be reset.',
          '5번 틀리면 모듈을 뗐다 다시 붙여야 다시 시도할 수 있어요. 코드가 없으면 모듈을 초기화할 수 없어요.',
        )}
      </Text>
    </>
  );
}

/**
 * 모듈 교체 확인 — 옛 앵커가 있는 폰에 주인 없는(새) 모듈을 지목했다 (모듈 분실).
 * 코드는 폰 사본과 대조한다 — 옛 모듈이 없으니 대조할 곳이 폰뿐이다.
 */
function ReplaceModuleStep({
  requireCode,
  value,
  onChange,
  error,
  keyboard,
}: {
  requireCode: boolean;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  keyboard: FieldKeyboard;
}) {
  const t = useT();
  const [visible, setVisible] = useState(false);
  return (
    <>
      <StepHeader
        title={'Replace\nModule'}
        subtitle={t(
          'This is a new module, different from the\none registered to this phone.',
          '이 휴대폰에 등록된 모듈과\n다른 새 모듈이에요.',
        )}
      />
      <Text style={styles.notice}>
        {t(
          'If you lost or are replacing the old module, you can remove its connection info and Secret Chat history and switch to this module.',
          '예전 모듈을 잃어버렸거나 바꾸는 중이라면, 그 연결 정보와 비밀 채팅 기록을 지우고 이 모듈로 바꿀 수 있어요.',
        )}
      </Text>

      {requireCode ? (
        <View testID="device-registration-replace-code-group" onLayout={keyboard.onLayout}>
          <View style={styles.firstLabel}>
            <FormLabel text={t('Old Module’s Reset Code', '예전 모듈의 초기화 코드')} required />
          </View>
          <View style={styles.labelGap} />
          <FormField
            testID="device-registration-replace-code"
            value={value}
            onChangeText={onChange}
            onFocus={keyboard.onFocus}
            onBlur={keyboard.onBlur}
            placeholder={t('The code you set for the old module', '예전 모듈에 정한 코드')}
            placeholderTextColor={MUTED}
            autoComplete="off"
            maxLength={RESET_CODE_MAX_LEN}
            secureTextEntry={!visible}
            textContentType="oneTimeCode"
            accessibilityLabel={t('Old Module’s Reset Code', '예전 모듈의 초기화 코드')}
            rightSlot={<EyeToggle visible={visible} onPress={() => setVisible((v) => !v)} />}
          />
          {error !== null ? (
            <Text testID="device-registration-replace-code-error" style={styles.error}>
              {error}
            </Text>
          ) : (
            <Text style={styles.hint}>
              {t(
                'Checked against the copy saved on this phone. Case-sensitive.',
                '이 휴대폰에 저장된 사본과 대조해요. 대소문자를 구분해요.',
              )}
            </Text>
          )}
        </View>
      ) : null}

      <Text style={[styles.notice, styles.noticeWarn]}>
        {t(
          'Secret Chat history from the old module will be permanently deleted from this phone. The old module itself isn’t reset — if you find it, reset it with its own code. If you mistyped the ID, tap Cancel.',
          '예전 모듈의 비밀 채팅 기록이 이 휴대폰에서 영구히 지워져요. 예전 모듈 자체는 초기화되지 않아요 — 찾으면 그 모듈의 코드로 초기화하세요. ID 를 잘못 입력했다면 취소를 누르세요.',
        )}
      </Text>
    </>
  );
}

/**
 * 초기화 코드 정하기 — 등록 직전. 두 번 입력해 오타를 막는다 (목업 "Set a reset code").
 */
function SetResetCodeStep({
  afterReset,
  value,
  confirm,
  onChange,
  onChangeConfirm,
  error,
  keyboard,
  confirmKeyboard,
}: {
  afterReset: boolean;
  value: string;
  confirm: string;
  onChange: (v: string) => void;
  onChangeConfirm: (v: string) => void;
  error: string | null;
  keyboard: FieldKeyboard;
  confirmKeyboard: FieldKeyboard;
}) {
  const t = useT();
  const [codeVisible, setCodeVisible] = useState(false);
  const [confirmVisible, setConfirmVisible] = useState(false);
  return (
    <>
      <StepHeader
        title={afterReset ? 'Set a new\nreset code' : 'Set a\nreset code'}
        subtitle={t(
          'Use this code to reset the module\nand register it on a new phone.',
          '이 코드로 모듈을 초기화하고\n새 휴대폰에 등록할 수 있어요.',
        )}
      />

      <View testID="device-registration-new-code-group" onLayout={keyboard.onLayout}>
        <View style={styles.firstLabel}>
          <FormLabel text={t('Reset Code', '초기화 코드')} required />
        </View>
        <View style={styles.labelGap} />
        <FormField
          testID="device-registration-new-code"
          value={value}
          onChangeText={onChange}
          onFocus={keyboard.onFocus}
          onBlur={keyboard.onBlur}
          placeholder={t('Create a reset code', '초기화 코드 만들기')}
          placeholderTextColor={MUTED}
          autoComplete="off"
          maxLength={RESET_CODE_MAX_LEN}
          secureTextEntry={!codeVisible}
          // iOS 가 두 칸을 '새 암호 + 확인' 짝으로 추측하면 확인 칸 글자가 그대로 보였다
          // (회원가입 · 채팅방 비밀번호와 같은 우회).
          textContentType="oneTimeCode"
          accessibilityLabel={t('Reset Code', '초기화 코드')}
          rightSlot={<EyeToggle visible={codeVisible} onPress={() => setCodeVisible((v) => !v)} />}
        />
        <Text style={styles.hint}>
          {t(
            `At least ${RESET_CODE_MIN_LEN} letters and numbers`,
            `영문·숫자 ${RESET_CODE_MIN_LEN}자 이상`,
          )}
        </Text>
      </View>

      <View style={styles.fieldGap} />
      {/* 오류 문구까지 한 묶음으로 잰다 — "일치하지 않아요" 가 떠도 자판 위로 함께 올라온다. */}
      <View testID="device-registration-new-code-confirm-group" onLayout={confirmKeyboard.onLayout}>
        <FormLabel text={t('Confirm Code', '코드 확인')} required />
        <View style={styles.labelGap} />
        <FormField
          testID="device-registration-new-code-confirm"
          value={confirm}
          onChangeText={onChangeConfirm}
          onFocus={confirmKeyboard.onFocus}
          onBlur={confirmKeyboard.onBlur}
          placeholder={t('Confirm your reset code', '초기화 코드를 한 번 더 입력하세요')}
          placeholderTextColor={MUTED}
          autoComplete="off"
          maxLength={RESET_CODE_MAX_LEN}
          secureTextEntry={!confirmVisible}
          textContentType="oneTimeCode"
          accessibilityLabel={t('Confirm Code', '코드 확인')}
          rightSlot={
            <EyeToggle visible={confirmVisible} onPress={() => setConfirmVisible((v) => !v)} />
          }
        />
        {error !== null ? (
          <Text testID="device-registration-new-code-error" style={styles.error}>
            {error}
          </Text>
        ) : null}
      </View>
    </>
  );
}

/** 목업의 번호 칩 — 라임 사각 + 어두운 숫자. */
function GuideLine({ index, text }: { index: number; text: string }) {
  return (
    <View style={styles.guideRow}>
      <View style={styles.guideNum}>
        <Text style={styles.guideNumText}>{index}</Text>
      </View>
      <Text style={styles.guideText}>{text}</Text>
    </View>
  );
}

function EyeToggle({ visible, onPress }: { visible: boolean; onPress: () => void }) {
  const t = useT();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={visible ? t('Hide code', '코드 숨기기') : t('Show code', '코드 보기')}
      hitSlop={8}
    >
      {visible ? <EyeIcon color={MUTED} /> : <EyeOffIcon color={MUTED} />}
    </Pressable>
  );
}

/** 목업 아래 회색 글자 링크(Back to Settings · Previous · Cancel). */
function FooterLink({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" style={styles.link}>
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

/**
 * 주 버튼의 파괴적 변형 — 모듈 초기화 · 교체처럼 되돌릴 수 없는 동작은 라임 대신 빨강.
 * (라임은 이 앱에서 "이걸 누르세요" 색이라 지우는 동작에 쓰지 않는다.)
 */
function SolidButton({
  label,
  onPress,
  enabled,
  tone,
  testID,
}: {
  label: string;
  onPress: () => void;
  enabled: boolean;
  tone: 'primary' | 'danger';
  testID: string;
}) {
  if (tone === 'primary') {
    return <AuthPrimaryButton testID={testID} text={label} enabled={enabled} onPress={onPress} />;
  }
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !enabled }}
      style={[styles.dangerButton, !enabled && styles.dangerButtonDisabled]}
    >
      <Text style={styles.dangerButtonText}>{label}</Text>
    </Pressable>
  );
}

/** 초기화 코드 모양 — [Confirm] 활성 판정용(자세한 문구는 제출 때 `validateResetCode` 가). */
function isResetCodeShape(code: string): boolean {
  const trimmed = code.trim();
  return (
    trimmed.length >= RESET_CODE_MIN_LEN &&
    trimmed.length <= RESET_CODE_MAX_LEN &&
    /^[0-9A-Za-z]+$/.test(trimmed)
  );
}

/** 두 바이트열이 같은가 — 앵커(identity_pub)와 이번 세션의 모듈 신원 대조용. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * 클라이언트 오류를 사용자 문장으로. 기술 메시지는 그대로 노출하지 않는다 — 대부분
 * "번호를 확인하라 / 모듈을 붙여라 / 코드를 확인하라" 로 귀결된다.
 */
function describeError(err: unknown, t: Translate): string {
  if (err instanceof SecretModuleRequestError) {
    switch (err.kind) {
      case 'timeout':
        return t(
          'Couldn’t find a module with that ID. Make sure the module is attached to your phone and the ID is correct.',
          '그 ID 의 모듈을 찾지 못했어요. 모듈이 휴대폰에 붙어 있는지, ID 가 맞는지 확인하세요.',
        );
      case 'malformed':
        return t(
          `The module ID format is invalid. Enter the ${SERIAL_TEXT_LEN}-character ID exactly as printed.`,
          `모듈 ID 형식이 맞지 않아요. 새겨진 ${SERIAL_TEXT_LEN}자리 ID 를 그대로 입력하세요.`,
        );
      case 'duplicate_serial':
        // 번호 충돌(희박)이거나 누군가 번호를 위조해 광고 중. 어느 쪽이든 추측해서 고르면 안 된다.
        return t(
          'More than one module with this ID was detected. Move other modules away and try again.',
          '같은 ID 의 모듈이 여러 개 감지됐어요. 다른 모듈을 멀리 두고 다시 시도하세요.',
        );
      case 'already_bound':
      case 'not_owner':
        return t(
          'This module is registered to another phone. Reset it with its reset code, then register it.',
          '다른 휴대폰에 등록된 모듈이에요. 초기화 코드로 초기화한 뒤 등록하세요.',
        );
      case 'reset_rejected':
        return t('Incorrect reset code.', '초기화 코드가 틀렸어요.');
      case 'reset_locked':
        return t(
          'The module is locked after more than 5 wrong reset codes. Detach and reattach it, then start over.',
          '초기화 코드를 5번 넘게 틀려 모듈이 잠겼어요. 모듈을 뗐다 다시 붙이고 처음부터 하세요.',
        );
      case 'not_bound':
        return t(
          'The module isn’t registered. Please start over.',
          '등록되지 않은 모듈이에요. 처음부터 다시 하세요.',
        );
      case 'not_connected':
        return t(
          'Bluetooth connection failed. Check that Bluetooth is on and the permission is allowed.',
          '블루투스 연결에 실패했어요. 블루투스가 켜져 있고 권한이 허용됐는지 확인하세요.',
        );
      default:
        return t(
          `Something went wrong (${err.kind}). Please try again later.`,
          `문제가 생겼어요 (${err.kind}). 잠시 후 다시 시도하세요.`,
        );
    }
  }
  return t(
    'Something went wrong. Please try again later.',
    '문제가 생겼어요. 잠시 후 다시 시도하세요.',
  );
}
/** 목업 실측 — placeholder · 눈 아이콘 · 상태 문구 회색. */
const MUTED = redesignColors.onDarkMuted;
/** 오류 빨강 — 채팅방 비밀번호 화면 · 채팅 설정 시트와 같은 값. */
const ERROR_RED = dsColor.accent.red.a500;

/**
 * 2026-09-29 목업 "모듈 등록" 실측(375pt 프레임). 머리(Michroma 40/60 라임 + 라임 안내)와
 * 입력칸 · 주 버튼 · 아래 링크는 채팅방 비밀번호 화면과 같은 부품이다.
 */
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background, paddingHorizontal: 20 },
  scroll: { flex: 1 },
  body: { paddingTop: 20, paddingBottom: 16, flexGrow: 1 },
  title: {
    fontFamily: fontFamily.display,
    fontSize: 40,
    lineHeight: 60,
    color: redesignColors.lime,
  },
  subtitle: {
    marginTop: 4,
    fontFamily: fontFamily.regular,
    fontSize: 16,
    lineHeight: 24,
    color: redesignColors.lime,
  },
  firstLabel: { marginTop: 36 },
  labelGap: { height: 10 },
  fieldGap: { height: 26 },
  hint: {
    marginTop: 8,
    color: dsColor.neutral.n300,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.regular,
  },
  error: {
    marginTop: 8,
    color: ERROR_RED,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.medium,
  },
  sectionLabel: {
    marginTop: 28,
    marginBottom: 10,
    color: redesignColors.onDarkPrimary,
    fontSize: 16,
    fontFamily: fontFamily.semibold,
  },
  // 목업의 순서 카드 — 입력칸과 같은 어두운 면 · 각진 모서리.
  card: { borderRadius: 4, padding: 16, gap: 14, backgroundColor: redesignColors.surface },
  cardBody: {
    fontSize: 13,
    lineHeight: 19,
    color: dsColor.neutral.n300,
    fontFamily: fontFamily.regular,
  },
  cardActions: { flexDirection: 'row', gap: 10 },
  codeText: {
    fontSize: 20,
    letterSpacing: 2,
    color: redesignColors.onDarkPrimary,
    fontFamily: fontFamily.semibold,
  },
  smallButton: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 4,
    backgroundColor: redesignSurfaces.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallButtonText: {
    fontSize: 13,
    color: redesignColors.onDarkPrimary,
    fontFamily: fontFamily.semibold,
  },
  guideRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  // 목업: 라임 사각 번호 칩.
  guideNum: {
    width: 16,
    height: 16,
    borderRadius: 2,
    backgroundColor: redesignColors.lime,
    alignItems: 'center',
    justifyContent: 'center',
    // 번호 칩과 첫 줄 글자의 광학 중심을 맞춘다.
    marginTop: 1,
  },
  guideNumText: {
    fontSize: 11,
    color: redesignColors.onLimeHeadline,
    fontFamily: fontFamily.bold,
  },
  guideText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    color: redesignColors.onDarkPrimary,
    fontFamily: fontFamily.regular,
  },
  // 배경 위에 얹는 보조 안내 — 목업 밖 단계(초기화 · 교체)의 설명.
  notice: {
    marginTop: 16,
    fontSize: 13,
    lineHeight: 19,
    color: dsColor.neutral.n300,
    fontFamily: fontFamily.regular,
  },
  // 되돌릴 수 없는 삭제를 앞둔 안내 — 글자색으로 구분한다.
  noticeWarn: { color: ERROR_RED },

  // 찾는 중 · 완료 · 오류는 가운데로 모은다(목업).
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 8,
  },
  statusTitle: {
    marginTop: 10,
    fontFamily: fontFamily.display,
    fontSize: 20,
    color: MUTED,
    textAlign: 'center',
  },
  statusBody: {
    fontSize: 13,
    lineHeight: 19,
    color: MUTED,
    textAlign: 'center',
    fontFamily: fontFamily.regular,
  },
  resultTitle: {
    marginTop: 6,
    fontFamily: fontFamily.display,
    fontSize: 20,
    textAlign: 'center',
  },
  resultBody: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    fontFamily: fontFamily.regular,
  },

  footer: { paddingTop: 8, paddingBottom: 8 },
  link: { alignItems: 'center', justifyContent: 'center', height: 48 },
  linkText: { color: dsColor.neutral.n300, fontSize: 16, fontFamily: fontFamily.medium },
  dangerButton: {
    height: redesignLayout.ctaHeight,
    borderRadius: 4,
    backgroundColor: ERROR_RED,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerButtonDisabled: { opacity: 0.4 },
  dangerButtonText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.semibold,
  },
});
