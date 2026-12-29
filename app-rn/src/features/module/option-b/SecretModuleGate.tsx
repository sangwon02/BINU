/**
 * Option B · Secret Module · Gate UI.
 *
 * `useSecretModuleStore.phase` 를 · 구독 · 상태별 UX 분기:
 *   - `idle` · `bootstrapping` → 준비 중 · 자녀 · 렌더 안 함 · 스피너.
 *   - `ready` → 자녀 · 렌더.
 *   - `error` → 잠금 UI · retry 버튼.
 *
 * ## 소비 위치
 *
 * 비밀 채팅 · 방 진입 (`app/(app)/secret-chat/[roomId].tsx`) · 홈 리스트에서
 * · 비밀 채팅 카드 등 · **이 Gate 아래에 · 비밀 채팅 UI 를 · 배치**. 정상 채팅
 * 은 · 이 Gate 밖 · 별도 흐름 · 영향 없음.
 *
 * ## 스타일
 *
 * 리디자인 토큰(`@/theme/redesign`)으로 · 스레드 4종과 톤 통일 (배경 #000000 ·
 * 라임 #D8F859). 이 게이트는 비밀방 진입 시 스레드보다 먼저 그려지므로, 색이
 * 갈라지면 진입할 때마다 배경·라임이 한 번 튀어 보인다 — 직접 hex 를 박지 말 것.
 */

import { isEpochGroupId } from '@/crypto/group/group-identity';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import {
  PasswordKeypadForm,
  passwordScreenStyles,
  removePasswordRoute,
} from '@/features/chats/components/password-keypad-form';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import {
  type AppLanguage,
  type Translate,
  useLanguageStore,
  useT,
} from '@/features/i18n/language-store';
import {
  hasPin,
  resolveGateEntry,
  resolveGateVerify,
  verifyPin,
} from '@/features/chats/secret-pin-lock';
import { redesignColors } from '@/theme/redesign';

import { useSecretModuleStore } from './secret-module-store';
import type { OptionBModuleError } from './types';
import { GroupEpochGate } from '@/features/chats/epoch/group-epoch-gate';

export interface SecretModuleGateProps {
  children: ReactNode;
  /**
   * 이 게이트가 지키는 비밀방 id. 주면 모듈 phase='ready' 이후에도 방별 PIN 을
   * 2차 인증으로 강제한다.
   *
   * ⚠️ Option B 이관 때 비밀방 진입이 `/gate`(LockedRoomGate) 에서 `/chat?secret=1`
   * 로 바뀌면서 PIN 검사가 통째로 빠졌었다 — 옛 게이트가 모듈 언랩과 PIN 을 둘 다
   * 들고 있었는데 언랩만 Option B 로 옮겨졌기 때문. PIN 설정 UI 는 그대로 남아 있어
   * 사용자는 잠갔다고 믿지만 실제로는 무검사 통과였다. 여기서 복원한다.
   */
  roomId?: string;
  /**
   * PIN 입력에서 "취소" 를 눌렀을 때. 라우터를 이 컴포넌트가 직접 잡지 않는 이유는
   * expo-router 를 import 하는 순간 이 컴포넌트가 jest 에서 로드 불가가 되기 때문 —
   * 관문 로직이야말로 단위 테스트로 지켜야 하는 부분이라 라우팅은 호출부가 주입한다.
   */
  onCancel?: () => void;
  /**
   * 이 방에 있는 동안 모듈이 떨어졌을 때(ready 였다가 아니게 됨) 한 번 부른다 — 호출부가
   * 대화 목록으로 돌려보낸다. 안 주면 예전처럼 "모듈 연결 중…" 을 그리며 기다린다.
   *
   * 예전에는 방 안에서 자석을 떼면 방이 스피너로 바뀌어 그대로 남았다. 모듈 없이는 이
   * 방에서 할 수 있는 것이 없고, 분리 안내 시트(`ModuleStatusOverlay`)도 이미 뜨므로
   * 목록으로 돌아가는 편이 자연스럽다. 처음 들어올 때 연결을 기다리는 경우(알림 탭 ·
   * 앱 시작 직후)는 해당하지 않는다 — 한 번도 ready 가 아니었으면 지금처럼 기다린다.
   */
  onModuleLost?: () => void;
  /**
   * 이 방 화면이 지금 보이는가(`useIsFocused`). false 인 동안에는 `onModuleLost` 로 나가지
   * 않는다 — 방 위에 친구 프로필 · 그룹 정보를 띄워 둔 채 모듈이 떨어졌을 때 사용자가 보던
   * 화면에서 목록으로 끌려가지 않게. 돌아왔을 때도 모듈이 없으면 그때 나간다. 안 주면 보이는
   * 것으로 본다.
   */
  isFocused?: boolean;
}

/**
 * ready 였다가 떨어진 뒤 이만큼 지나도 돌아오지 않을 때만 나간다. 순간적인 상태 흔들림에
 * 방을 닫지 않기 위한 유예 — 옛 진입 가드(`use-module-entry-guard`)와 같은 값이다.
 */
const MODULE_LOST_EXIT_GRACE_MS = 600;

/**
 * 이만큼 연속으로 실패하면 화면에 "찾지 못했습니다" 라고 말한다.
 *
 * 1회로 잡으면 모듈을 붙이는 도중 스쳐 간 실패에도 경고가 떠서 시끄럽다. 2회면
 * 백오프(1.5s → 3s)까지 합쳐 대략 10초 이상 못 찾은 상황이라, 사용자에게 알릴 만하다.
 */
const SEARCH_ANNOUNCE_AFTER_FAILURES = 2;

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;

/** 영어 모드에서 한글이 섞인 모듈 오류 원문 대신 보여 줄 문장 — `errorKind` 별. */
const ERROR_KIND_TEXT_EN: Partial<Record<OptionBModuleError, string>> = {
  not_connected: 'Couldn’t connect to the module. Make sure it’s attached to your phone.',
  timeout: 'The module didn’t respond in time. Please try again.',
  malformed: 'The module sent an unexpected response. Please try again.',
  auth_fail: 'Module authentication failed. Please try again.',
  tofu_mismatch: 'A module other than your registered one was found.',
  not_bound: 'This module isn’t registered yet.',
  already_bound: 'This module is already registered.',
  not_owner: 'This module is registered to another phone.',
  duplicate_serial: 'More than one module with this ID was found. Move other modules away.',
};

/**
 * 사용자가 직접 해야 풀리는 오류 — 부트스트랩이 자동 재시도를 멈추는 두 경우다(2026-11-15).
 * 원문(`SecretModuleRequestError(not_owner): released non-owner module · MAC=…`)은 무엇을 해야
 * 하는지 말해 주지 않으므로 두 언어 모두 안내 문장으로 바꾼다.
 */
function blockedKindText(errorKind: OptionBModuleError | null, t: Translate): string | null {
  if (errorKind === 'not_owner') {
    return t(
      'This module is registered to another phone. Open Register Module and enter its old reset code.',
      '이 모듈은 다른 폰에 등록돼 있어요. 모듈 등록에서 옛 초기화 코드를 넣어 가져오세요.',
    );
  }
  if (errorKind === 'not_bound') {
    return t(
      'This module isn’t registered yet. Open Register Module and enter the module ID.',
      '아직 등록되지 않은 모듈이에요. 모듈 등록에서 모듈 번호를 입력하세요.',
    );
  }
  return null;
}

/**
 * 게이트의 오류 한 줄. 한국어 모드는 예전 그대로 원문을 보인다. 영어 모드에서는 원문이
 * 영어면 그대로, 한글이 섞여 있으면(모듈 내부 사유) `errorKind` 로 고른 영어 문장을 보인다.
 * 사용자가 직접 해야 풀리는 `not_owner` · `not_bound` 는 두 언어 모두 안내 문장이다.
 */
export function secretModuleGateErrorText(
  error: string | null,
  errorKind: OptionBModuleError | null,
  language: AppLanguage,
  t: Translate,
): string {
  const fallback = t(
    'Module connection failed · Please try again.',
    '모듈 연결 실패 · 재시도해 주세요.',
  );
  const blocked = blockedKindText(errorKind, t);
  if (blocked !== null) return blocked;
  if (error === null) return fallback;
  if (language === 'ko' || !HANGUL.test(error)) return error;
  return (errorKind !== null ? ERROR_KIND_TEXT_EN[errorKind] : undefined) ?? fallback;
}

export function SecretModuleGate({
  children,
  roomId,
  onCancel,
  onModuleLost,
  isFocused = true,
}: SecretModuleGateProps): ReactNode {
  const phase = useSecretModuleStore((s) => s.phase);
  const error = useSecretModuleStore((s) => s.error);
  const errorKind = useSecretModuleStore((s) => s.errorKind);
  const language = useLanguageStore((s) => s.language);
  // 사용자가 직접 누르는 재시도는 `retryNow` 다 — 실패 누적을 지워 백오프를 건너뛴다.
  // 자동 재시도 타이머만 `clearError` 를 쓴다(use-secret-module-bootstrap.ts).
  const retryNow = useSecretModuleStore((s) => s.retryNow);
  const searchFailures = useSecretModuleStore((s) => s.searchFailures);
  // 모듈을 등록하지 않은 사용자에게는 모듈을 찾지 않는다(use-secret-module-bootstrap.ts ·
  // `moduleExpected`). 그 상태에서 비밀방에 들어오면 스피너가 끝나지 않으므로 등록을 안내한다.
  const moduleExpected = useSecretModuleStore((s) => s.moduleExpected);

  // PIN 2차 인증 상태. `unlocked` 는 이 마운트 동안만 유효 — 방을 나갔다 다시
  // 들어오면 새 마운트라 PIN 을 다시 묻는다 (옛 게이트와 동일).
  const [unlocked, setUnlocked] = useState(false);
  const [pinRequired, setPinRequired] = useState(false);
  const [pinChecked, setPinChecked] = useState(false);
  const [pinReadError, setPinReadError] = useState(false);
  const [pinRetry, setPinRetry] = useState(0);
  const router = useRouter();
  const t = useT();
  const lockedNow = useRoomLockStore((s) => (roomId ? s.locked[roomId] === true : false));

  // 방 안에서 모듈이 떨어지면 나간다(`onModuleLost` 주석). 이 마운트에서 한 번이라도
  // ready 였어야 하고, 한 번만 나간다. 콜백은 호출부가 렌더마다 새로 만들므로 ref 로
  // 들고 있는다 — effect 의존성에 넣으면 리렌더마다 유예 타이머가 처음부터 다시 돈다.
  const onModuleLostRef = useRef(onModuleLost);
  useEffect(() => {
    onModuleLostRef.current = onModuleLost;
  }, [onModuleLost]);
  const wasReadyRef = useRef(false);
  const leftRef = useRef(false);
  useEffect(() => {
    if (phase === 'ready') {
      wasReadyRef.current = true;
      return;
    }
    if (!wasReadyRef.current || leftRef.current || !isFocused) return;
    const timer = setTimeout(() => {
      const leave = onModuleLostRef.current;
      if (leave === undefined || leftRef.current) return;
      if (useSecretModuleStore.getState().phase === 'ready') return;
      leftRef.current = true;
      leave();
    }, MODULE_LOST_EXIT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [phase, isFocused]);

  // 모듈이 ready 가 된 뒤에만 PIN 을 묻는다. secure-store 읽기 실패는 fail-CLOSED —
  // 잠금 상태를 확인할 수 없으면 열지 않고 재시도를 노출한다.
  useEffect(() => {
    if (roomId === undefined || roomId === '') return;
    if (phase !== 'ready' || unlocked) return;
    let active = true;
    void (async () => {
      try {
        const pinSet = await hasPin(roomId);
        if (!active) return;
        if (resolveGateEntry({ pinSet }) === 'require-pin') {
          setPinRequired(true);
        } else {
          setPinRequired(false);
          setUnlocked(true);
        }
        setPinChecked(true);
      } catch {
        if (active) setPinReadError(true);
      }
    })();
    return () => {
      active = false;
    };
    // `lockedNow` — 입장 화면의 "Remove password" 로 해제하고 돌아오면(= 잠금이 사라지면)
    // 다시 확인해 연다. 해제 화면도 지금 비밀번호가 맞아야만 풀리므로 그 결과를 따를 뿐이다.
  }, [roomId, phase, unlocked, pinRetry, lockedNow]);

  /** 맞으면 true — 틀렸다는 문구는 비밀번호 화면(`PasswordKeypadForm`)이 그린다. */
  const onPinSubmit = useCallback(
    async (pin: string): Promise<boolean> => {
      if (roomId === undefined) return false;
      if (resolveGateVerify(await verifyPin(roomId, pin)) !== 'enter') return false;
      setPinRequired(false);
      setUnlocked(true);
      return true;
    },
    [roomId],
  );

  const groupEpochRoom = roomId !== undefined && isEpochGroupId(roomId);
  const gated = roomId !== undefined && roomId !== '' && !groupEpochRoom;

  if (phase === 'ready' && gated && pinReadError) {
    return (
      <View style={styles.container} testID="secret-module-gate-pin-error">
        <Text style={styles.lockIcon}>🔒</Text>
        <Text style={styles.title}>
          {t('Couldn’t check the lock status', '잠금 상태를 확인할 수 없습니다')}
        </Text>
        <Pressable
          onPress={() => {
            setPinReadError(false);
            setPinRetry((n) => n + 1);
          }}
          accessibilityRole="button"
          accessibilityLabel={t('Try Again', '다시 시도')}
          testID="secret-module-gate-pin-retry"
          style={styles.retryButton}
        >
          <Text style={styles.retryLabel}>{t('Try Again', '다시 시도')}</Text>
        </Pressable>
      </View>
    );
  }

  if (phase === 'ready' && gated && pinRequired) {
    return (
      // 채팅방 비밀번호 화면들과 같은 모양(키패드) — 예전 `PinEntry` 는 2026-09-29 에 지웠다.
      <View style={passwordScreenStyles.root} testID="secret-module-gate-pin">
        <PasswordKeypadForm
          title={'Enter Chat\nPassword'}
          onSubmit={onPinSubmit}
          backLabel={t('Back', '뒤로')}
          onBack={onCancel ?? (() => {})}
          onForgot={() => router.push(removePasswordRoute(roomId))}
        />
      </View>
    );
  }

  // PIN 확인 전에는 children 을 렌더하지 않는다 — 한 프레임이라도 먼저 그리면
  // 잠긴 방의 내용이 노출된다.
  if (phase === 'ready' && gated && !unlocked) {
    return (
      <View style={styles.container} testID="secret-module-gate-pin-checking">
        <ActivityIndicator size="large" color={redesignColors.lime} />
        <Text style={styles.subtitle}>
          {pinChecked ? t('Unlocking…', '잠금 해제 중…') : t('Checking lock…', '잠금 확인 중…')}
        </Text>
      </View>
    );
  }

  if (phase === 'ready')
    return groupEpochRoom ? (
      <GroupEpochGate roomId={roomId!} onCancel={onCancel}>
        {children}
      </GroupEpochGate>
    ) : (
      <>{children}</>
    );

  // 이 계정에 등록된 모듈이 없다 — 찾고 있지 않으므로 기다려도 열리지 않는다.
  // 일반 채팅은 그대로 쓸 수 있고, 비밀 채팅만 모듈 등록이 필요하다는 것만 알린다.
  if (moduleExpected === false) {
    return (
      <View style={styles.container} testID="secret-module-gate-unregistered">
        <Text style={styles.lockIcon}>🔒</Text>
        <Text style={styles.title}>
          {t('Secret chats need a module', '비밀 채팅에는 모듈이 필요합니다')}
        </Text>
        <Text style={styles.subtitle} numberOfLines={3}>
          {t(
            'Register your BINU module in Settings to open this chat.',
            '설정에서 BINU 모듈을 등록하면 이 대화를 열 수 있습니다.',
          )}
        </Text>
        <Pressable
          onPress={() => router.push('/device-registration')}
          accessibilityRole="button"
          accessibilityLabel={t('Register Module', '모듈 등록')}
          testID="secret-module-gate-register"
          style={styles.retryButton}
        >
          <Text style={styles.retryLabel}>{t('Register Module', '모듈 등록')}</Text>
        </Pressable>
      </View>
    );
  }

  if (phase === 'error') {
    return (
      <View style={styles.container} testID="secret-module-gate-error">
        <Text style={styles.lockIcon}>🔒</Text>
        <Text style={styles.title}>{t('Secret Chat Locked', '비밀 채팅 잠금')}</Text>
        <Text style={styles.subtitle} numberOfLines={3}>
          {secretModuleGateErrorText(error, errorKind, language, t)}
        </Text>
        {/* 다른 폰에 등록됨 · 미등록 — 재시도로는 풀리지 않으니 등록 화면으로 보낸다. 자동으로
            보내거나 다시 붙지는 않는다: 다시 붙으면 주인 폰에 필요한 하나뿐인 연결을 또 잡는다. */}
        {errorKind === 'not_owner' || errorKind === 'not_bound' ? (
          <Pressable
            onPress={() => router.push('/device-registration')}
            accessibilityRole="button"
            accessibilityLabel={t('Register Module', '모듈 등록')}
            testID="secret-module-gate-error-register"
            style={styles.retryButton}
          >
            <Text style={styles.retryLabel}>{t('Register Module', '모듈 등록')}</Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={retryNow}
          accessibilityRole="button"
          accessibilityLabel={t('Try Again', '다시 시도')}
          testID="secret-module-gate-retry"
          style={styles.retryButton}
        >
          <Text style={styles.retryLabel}>{t('Try Again', '다시 시도')}</Text>
        </Pressable>
      </View>
    );
  }

  // idle · bootstrapping
  //
  // 재시도가 도는 동안 phase 는 error → idle → bootstrapping 을 오간다. 그래서 예전에는
  // 몇 분이 지나도 화면에 "모듈 연결 중…" 스피너만 떠 있었고, 사용자는 기다리면 되는
  // 건지 뭘 해야 하는 건지 알 수 없었다. 몇 번 실패한 뒤에는 그 사실을 말해 준다
  // (2026-09-27 · "계속 탐색 중" 신고).
  const notFound = searchFailures >= SEARCH_ANNOUNCE_AFTER_FAILURES;
  return (
    <View style={styles.container} testID="secret-module-gate-loading">
      <ActivityIndicator
        size="large"
        color={redesignColors.lime}
        testID="secret-module-gate-spinner"
      />
      <Text style={styles.subtitle} testID="secret-module-gate-loading-label">
        {notFound
          ? t('Module not found · Retrying…', '모듈을 찾지 못했습니다 · 다시 시도 중…')
          : t('Connecting to module…', '모듈 연결 중…')}
      </Text>
      {notFound ? (
        <Text style={styles.hint} numberOfLines={2}>
          {t(
            `Make sure the module is attached to your phone. (${searchFailures} ${searchFailures === 1 ? 'attempt' : 'attempts'})`,
            `모듈이 휴대폰에 붙어 있는지 확인해 주세요. (${searchFailures}회 시도)`,
          )}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: redesignColors.background,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 10,
  },
  lockIcon: { fontSize: 48 },
  title: { color: redesignColors.onDarkPrimary, fontSize: 18, fontWeight: '700' },
  subtitle: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  hint: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
    marginTop: 6,
    opacity: 0.8,
  },
  retryButton: {
    marginTop: 12,
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: redesignColors.lime,
    borderRadius: 8,
  },
  retryLabel: { color: redesignColors.ctaText, fontWeight: '700' },
});
