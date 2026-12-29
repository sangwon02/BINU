import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useT, type Translate } from '@/features/i18n/language-store';
import { BatteryLowBadge } from '@/features/module/components/battery-low-banner';
import { ModuleConnectionLogList } from '@/features/module/components/module-connection-log-list';
import { useConnectSheetStore } from '@/features/module/connect-sheet-store';
import { getBleModuleSession } from '@/features/module/module-session-provider';
import { getStoredTrustedIdentityPub } from '@/features/module/option-b/module-identity-pub-store';
import { resetSecretModuleClient } from '@/features/module/option-b/secret-module-provider';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { MODULE_STATUS, type ModuleStatus } from '@/features/module/types';
import { SettingsLinkRow, settingsStyles } from '@/features/settings/components/settings-subpage';
import {
  moduleEntryLabel,
  moduleEntryMode,
  moduleFailureDisplayText,
  shouldShowEnrollmentDialog,
} from '@/features/settings/settings-model';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius, redesignSurfaces } from '@/theme/redesign';

/**
 * 설정 메인의 "보안 모듈" 구역 — 모듈 상태 카드 + 등록/초기화 입구. 2026-11-09 설정 묶기 때 하위 화면으로
 * 넣었다가 사용자 요청으로 메인에 바로 펼쳐 둔 원래 자리로 되돌렸다(코드만 이 파일로 뺐다).
 *
 * ⚠️ 목업은 "Security Module" 카드에 상태 문구 두 줄(검색 중…)만 그려 왔지만, 실제 화면은 모듈 연결
 * 해제 · 지문 등록 승인/거절을 그대로 유지한다. 하드웨어 없이 쓰던 테스트용 목업 스위치는 운영
 * TestFlight 전에 삭제했다(2026-11-12). 연결 해제는 모듈이
 * 연결됐을 때만 보인다(2026-11-15).
 */
export function SecurityModuleSection() {
  const router = useRouter();
  const t = useT();
  const username = useAuthStore((s) => s.username);

  const moduleStatus = useModuleStore((s) => s.status);
  const moduleFailureMessage = useModuleStore((s) => s.failureMessage);
  const setStatus = useModuleStore((s) => s.setStatus);

  // 모듈 행의 이름 — 이 폰에 등록된 모듈(신뢰 앵커)이 있으면 "모듈 초기화", 없으면 "모듈 등록". 어느
  // 이름이든 같은 화면으로 가고, 흐름은 모듈이 답하는 주인 여부로 갈라진다 (2026-09-09 사용자 결정).
  // 등록 · 초기화 화면에서 돌아오면 앵커가 바뀌어 있으므로 포커스마다 다시 읽는다. 앵커만으로는
  // 부족하다 — 모듈이 `NOT_BOUND` 로 답했으면 그쪽이 최신이다(`moduleEntryMode` 주석 참고).
  const [hasModuleAnchor, setHasModuleAnchor] = useState(false);
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void getStoredTrustedIdentityPub().then((anchor) => {
        if (alive) setHasModuleAnchor(anchor !== null);
      });
      return () => {
        alive = false;
      };
    }, []),
  );
  const moduleUnbound = useSecretModuleStore((s) => s.errorKind) === 'not_bound';
  // 다른 폰에 등록된 모듈 — 부트스트랩이 자동 재시도를 멈춘 상태다(2026-11-15). "찾는 중" 이라고
  // 말하면 거짓이고, 사용자가 무엇을 해야 하는지도 알 수 없다.
  const moduleNotOwner = useSecretModuleStore((s) => s.errorKind) === 'not_owner';
  // 모듈을 등록하지 않은 사용자에게는 모듈을 찾지 않는다 — 상태 카드가 "찾는 중" 이라고 말하면
  // 거짓이 된다 (use-secret-module-bootstrap.ts · `moduleExpected`).
  const moduleExpected = useSecretModuleStore((s) => s.moduleExpected);
  const moduleEntry = moduleEntryMode({ hasAnchor: hasModuleAnchor, moduleUnbound });

  // 지문 등록을 거절하면 "찾는 중" 대신 "꺼짐" 으로 보인다 (재연결은 Option B 부트스트랩이 맡는다).
  const [searchPaused, setSearchPaused] = useState(false);

  /**
   * 모듈 연결 해제 — 클라이언트를 새로 만든다. 순서가 중요하다:
   *   1. 기존 클라이언트 disconnect + 캐시 비우기 (안 하면 옛 BLE 세션이 살아남아 liveness 이벤트를 계속 쏜다)
   *   2. store 의 client 를 null 로 → 부트스트랩 훅이 재주입
   *   3. 연결 시트를 처음 상태로 — 새 클라이언트의 연결은 실제 부착처럼 연결 중 → 보안 확인 → 연결됨으로
   *      보여야 한다. 경계가 동기로 오므로 setStatus 뒤에 둔다.
   */
  const swapModuleClient = useCallback(() => {
    resetSecretModuleClient();
    useSecretModuleStore.setState({ client: null, phase: 'idle', error: null });
    setStatus(MODULE_STATUS.off);
    useConnectSheetStore.getState().resetForSession();
  }, [setStatus]);

  const showEnrollmentDialog = shouldShowEnrollmentDialog(moduleStatus);
  const moduleCopy = moduleStatusCopy(
    t,
    moduleStatus,
    !searchPaused && moduleExpected === true && !moduleNotOwner && !moduleUnbound,
    moduleFailureMessage,
    moduleExpected === false,
    moduleNotOwner ? 'not_owner' : moduleUnbound ? 'not_bound' : null,
  );

  const onApproveEnrollment = useCallback(() => {
    // Run the on-module ENROLL_BIND (persist binding + server key).
    void getBleModuleSession(username).approveEnrollment();
  }, [username]);

  const onDeclineEnrollment = useCallback(() => {
    setSearchPaused(true);
    getBleModuleSession(username).disconnect();
  }, [username]);

  return (
    <>
      <Text style={settingsStyles.sectionLabel}>{t('Security Module', '보안 모듈')}</Text>
      <View style={settingsStyles.card}>
        <Text style={settingsStyles.cardTitle}>{moduleCopy.title}</Text>
        <Text style={settingsStyles.cardBody}>{moduleCopy.body}</Text>
        {/* 같은 상태의 축약형 — 모듈 이야기를 하는 이 카드에서 "그래서 이 모듈이 문제다" 가 붙어야 연결된다. */}
        <BatteryLowBadge />

        {showEnrollmentDialog ? (
          <View style={styles.enrollActions}>
            <Pressable
              testID="settings-enroll-decline"
              onPress={onDeclineEnrollment}
              accessibilityRole="button"
              style={styles.btnGhost}
            >
              <Text style={styles.btnGhostText}>{t('Decline', '거절')}</Text>
            </Pressable>
            <Pressable
              testID="settings-enroll-approve"
              onPress={onApproveEnrollment}
              accessibilityRole="button"
              style={styles.btnPrimary}
            >
              <Text style={styles.btnPrimaryText}>{t('Approve', '승인')}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.divider} />
        {/* 연결된 모듈이 있을 때만 — 끊을 것이 없는데 보이면 카드 문구(등록된 모듈 없음 · 찾는 중)와
            어긋난다. `ready` 만 본다: `connecting` 은 모듈이 없어도 찾는 동안 계속 유지된다. */}
        {moduleStatus === MODULE_STATUS.ready ? (
          <Pressable
            testID="settings-module-disconnect"
            onPress={swapModuleClient}
            accessibilityRole="button"
            style={[styles.btnGhost, styles.disconnectBtn]}
          >
            <Text style={styles.btnGhostText}>{t('Disconnect Module', '모듈 연결 해제')}</Text>
          </Pressable>
        ) : null}
      </View>

      {/* 모듈 등록 / 초기화 — 입구는 하나. 각인 번호를 먼저 받고 모듈이 답하는 주인 여부로 등록 ·
          초기화 · 폰 분실 흐름이 갈라진다. */}
      {/* 연결 기록 — 모듈이 붙고 떨어진 때, 앱 어디서든 실시간으로 쌓인다. 연결 해제 바로 아래(2026-11-09
          사용자 지시). */}
      <Text style={settingsStyles.sectionLabel}>{t('Connection History', '연결 기록')}</Text>
      <View style={settingsStyles.card}>
        <ModuleConnectionLogList />
      </View>

      <SettingsLinkRow
        testID="settings-device-registration"
        icon="keyRound"
        label={moduleEntryLabel(moduleEntry)}
        onPress={() => router.push('/device-registration')}
      />
    </>
  );
}

/**
 * "Security Module" 카드 문구 — 목업이 그린 것은 검색 중 한 상태뿐이라, 나머지 상태는 같은 톤(두 줄:
 * 굵은 상태 + 옅은 안내)으로 새로 지었다.
 */
export function moduleStatusCopy(
  t: Translate,
  status: ModuleStatus,
  autoSearching: boolean,
  failureMessage?: string | null,
  notRegistered = false,
  blocked: 'not_owner' | 'not_bound' | null = null,
): { title: string; body: string } {
  // 등록된 모듈이 없어 찾지 않는 중 — 모듈 없이도 일반 채팅은 그대로 쓴다.
  if (notRegistered && status !== MODULE_STATUS.ready) {
    return {
      title: t('No module registered', '등록된 모듈 없음'),
      body: t('Register a module to use secret chats.', '비밀 채팅을 쓰려면 모듈을 등록하세요.'),
    };
  }
  // 부트스트랩이 자동 재시도를 멈춘 두 경우 — 사용자가 등록 화면에서 해야 풀린다 (2026-11-15).
  if (blocked === 'not_owner' && status !== MODULE_STATUS.ready) {
    return {
      title: t('Registered to another phone', '다른 폰에 등록된 모듈'),
      body: t(
        'Open Register Module and enter the old reset code, or transfer it from your old phone.',
        '모듈 등록에서 옛 초기화 코드를 넣거나, 옛 폰에서 기기 인수를 진행하세요.',
      ),
    };
  }
  if (blocked === 'not_bound' && status !== MODULE_STATUS.ready) {
    return {
      title: t('Module not registered', '등록되지 않은 모듈'),
      body: t(
        'Open Register Module and enter the module ID.',
        '모듈 등록에서 모듈 번호를 입력하세요.',
      ),
    };
  }
  switch (status) {
    case MODULE_STATUS.error:
      return {
        title: t('Module error', '모듈 오류'),
        body: failureMessage
          ? moduleFailureDisplayText(failureMessage, t)
          : t('Something went wrong. Try reconnecting.', '문제가 생겼어요. 다시 연결해 보세요.'),
      };
    case MODULE_STATUS.ready:
      return {
        title: t('Module ready', '모듈 준비됨'),
        body: t('Your secure module is connected.', '보안 모듈이 연결됐어요.'),
      };
    case MODULE_STATUS.awaitingEnrollment:
      return {
        title: t('Awaiting enrollment', '등록 대기 중'),
        body: t(
          'Approve the module below to finish setup.',
          '아래에서 모듈을 승인하면 설정이 끝나요.',
        ),
      };
    case MODULE_STATUS.authenticating:
      return {
        title: t('Authenticating…', '인증 중…'),
        body: t('Please wait a moment', '잠시만 기다려 주세요'),
      };
    case MODULE_STATUS.connecting:
      return {
        title: t('Connecting to module…', '모듈 연결 중…'),
        body: t('Please wait a moment', '잠시만 기다려 주세요'),
      };
    case MODULE_STATUS.connected:
      return {
        title: t('Module connected', '모듈 연결됨'),
        body: t('Finishing setup…', '설정을 마무리하는 중…'),
      };
    default:
      return autoSearching
        ? {
            title: t('Searching for modules…', '모듈 찾는 중…'),
            body: t('Please wait a moment', '잠시만 기다려 주세요'),
          }
        : {
            title: t('Module off', '모듈 꺼짐'),
            body: t('Connect your module', '모듈을 연결하세요'),
          };
  }
}

const styles = StyleSheet.create({
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: redesignColors.divider,
    marginTop: 8,
  },
  enrollActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  btnGhost: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignSurfaces.raised,
    alignItems: 'center',
  },
  disconnectBtn: { marginTop: 4 },
  btnGhostText: { fontFamily: fontFamily.semibold, color: redesignColors.onDarkPrimary },
  btnPrimary: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.lime,
  },
  btnPrimaryText: { color: redesignColors.ctaText, fontFamily: fontFamily.bold },
});
