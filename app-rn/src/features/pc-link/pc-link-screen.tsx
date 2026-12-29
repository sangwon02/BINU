import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import { QrScanner } from '@/features/friend-qr/components/qr-scanner';
import { useT, type Translate } from '@/features/i18n/language-store';
import { parsePairingQr } from '@/features/linked-devices/pairing-crypto';
import { SettingsSubpage, settingsStyles } from '@/features/settings/components/settings-subpage';
import { useAuthStore } from '@/store/auth-store';
import { useCryptoStore } from '@/store/crypto-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors } from '@/theme/redesign';

import {
  approvePcPairing,
  fetchPcLinks,
  PcLinkError,
  previewPcPairing,
  revokeAllPcLinks,
  revokePcLink,
  type PcLink,
  type PcLinkFailure,
  type PcPairingPreview,
} from './pc-link-model';

const LINKS_KEY = ['pc-links'] as const;

function failureText(t: Translate, reason: PcLinkFailure | null): string {
  switch (reason) {
    case 'not-pc-qr':
      return t("This isn't a BINU PC QR code.", 'PC 연결용 QR이 아니에요');
    case 'other-server':
      return t('This QR is for a different server.', '다른 서버의 QR이에요');
    case 'expired':
      return t(
        'The QR code expired. Show a new one on the PC.',
        'QR 코드가 만료됐어요. PC에서 새 QR을 띄워 주세요.',
      );
    case 'mismatch':
      return t("This PC couldn't be verified.", '이 PC를 확인하지 못했어요');
    case 'too-many':
      return t('You can link up to 3 PCs.', 'PC는 최대 3대까지 연결할 수 있어요.');
    case 'unavailable':
      return t("PC linking isn't available right now.", '지금은 PC 연결을 쓸 수 없어요');
    default:
      return t('Check your connection and try again', '연결 상태를 확인하고 다시 시도해 주세요');
  }
}

function useScreenActive(): boolean {
  const focused = useIsFocused();
  const [appState, setAppState] = useState<string | null | undefined>(() => AppState.currentState);
  useEffect(() => {
    const sub = AppState.addEventListener('change', setAppState);
    return () => sub.remove();
  }, []);
  return focused && appState !== 'background' && appState !== 'inactive';
}

/**
 * 설정 → PC 연결 (설계2 14단계 · §5.5). QR 로 PC 를 연결하고, 연결된 PC 를 보고 끊는다.
 * 친구 QR 스캐너를 그대로 쓰고 읽는 규칙만 바꾼다.
 */
export function PcLinkScreen() {
  const t = useT();
  const showToast = useToastStore((s) => s.show);
  const queryClient = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const identityProvider = useCryptoStore((s) => s.identityProvider);
  const identityPub = useCryptoStore((s) => s.identityPub);
  const active = useScreenActive();
  const links = useQuery({ queryKey: LINKS_KEY, queryFn: fetchPcLinks });
  const [scanning, setScanning] = useState(false);
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<PcPairingPreview | null>(null);
  const [revoking, setRevoking] = useState<PcLink | 'all' | null>(null);
  const [devQr, setDevQr] = useState('');

  const fail = (err: unknown) => {
    // release 에도 남긴다 — 연결 실패는 토스트가 사라지면 이유를 알 길이 없다.
    console.warn('[pc-link] 실패:', err instanceof Error ? err.message : String(err));
    showToast(failureText(t, err instanceof PcLinkError ? err.reason : null));
  };

  const onQr = (raw: string) => {
    setChecking(true);
    previewPcPairing(raw)
      .then(setPreview)
      .catch(fail)
      .finally(() => setChecking(false));
  };

  // 개발 빌드 전용 — 에뮬레이터는 PC 화면을 못 비춰서 `binu-dev://pc-link?qr=…` 링크로 QR 내용을 넘긴다.
  const devLinkQr = useLocalSearchParams<{ qr?: string }>().qr;
  useEffect(() => {
    if (!__DEV__ || typeof devLinkQr !== 'string' || devLinkQr.length === 0) return undefined;
    // 링크 주소를 읽으며 키 속 '+' 가 공백으로 바뀐다 — QR 내용에는 공백이 없으니 되돌린다.
    const timer = setTimeout(() => onQr(devLinkQr.replace(/ /g, '+')), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 링크로 들어온 QR 한 번만
  }, [devLinkQr]);

  const approve = useMutation({
    mutationFn: async (p: PcPairingPreview) => {
      if (identityProvider === null || identityPub === null) throw new PcLinkError('unavailable');
      await approvePcPairing(p, { username, identityProvider, identityPub });
    },
    onSuccess: () => {
      setPreview(null);
      setScanning(false);
      showToast(t('PC linked.', 'PC를 연결했어요'), { variant: TOAST_VARIANT.success });
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
    },
    onError: (err) => {
      setPreview(null);
      fail(err);
    },
  });

  const revoke = useMutation({
    mutationFn: (target: PcLink | 'all') =>
      target === 'all' ? revokeAllPcLinks() : revokePcLink(target.device_id),
    onSettled: () => {
      setRevoking(null);
      void queryClient.invalidateQueries({ queryKey: LINKS_KEY });
    },
    onError: fail,
  });

  const dialogs = (
    <>
      <ConfirmDialog
        visible={preview !== null}
        title={t('Link this PC?', '이 PC를 연결할까요?')}
        body={`${preview?.label ?? ''}\n\n${t(
          'Normal chats keep working on the PC even when your phone is off.',
          '일반 채팅은 휴대폰이 꺼져 있어도 사용할 수 있어요.',
        )}`}
        confirmLabel={t('Link', '연결')}
        pendingLabel={t('Linking…', '연결하는 중…')}
        cancelLabel={t('Cancel', '취소')}
        isPending={approve.isPending}
        testIDPrefix="pc-link-approve"
        onConfirm={() => preview !== null && approve.mutate(preview)}
        onDismiss={() => setPreview(null)}
      />
      <ConfirmDialog
        visible={revoking !== null}
        title={
          revoking === 'all'
            ? t('Unlink all PCs', '모든 PC 연결 해제')
            : t('Unlink PC', '연결 해제')
        }
        body={t(
          'BINU will stop working on that PC. Its chats stay on the phone.',
          '그 PC에서는 더 이상 BINU를 쓸 수 없어요. 대화는 휴대폰에 그대로 남아요.',
        )}
        confirmLabel={t('Unlink', '연결 해제')}
        pendingLabel={t('Unlinking…', '해제하는 중…')}
        cancelLabel={t('Cancel', '취소')}
        isPending={revoke.isPending}
        testIDPrefix="pc-link-revoke"
        onConfirm={() => revoking !== null && revoke.mutate(revoking)}
        onDismiss={() => setRevoking(null)}
      />
    </>
  );

  if (scanning) {
    return (
      <View style={styles.scanner}>
        <QrScanner
          active={active}
          locked={checking || preview !== null}
          parse={(data) => (parsePairingQr(data) !== null ? data : null)}
          hint={{
            idle: t('Scan the QR code shown on the PC.', 'PC 화면의 QR 코드를 비춰 주세요'),
            invalid: failureText(t, 'not-pc-qr'),
          }}
          onScan={onQr}
          onClose={() => setScanning(false)}
        />
        {dialogs}
      </View>
    );
  }

  const list = links.data ?? [];
  return (
    <SettingsSubpage title={t('PC link', 'PC 연결')} testID="pc-link-screen" overlay={dialogs}>
      <View style={settingsStyles.card}>
        <Text style={styles.note}>
          {t(
            'Normal chats keep working on the PC even when your phone is off.',
            '일반 채팅은 휴대폰이 꺼져 있어도 사용할 수 있어요.',
          )}
        </Text>
        <Text style={styles.note}>
          {t(
            'Chats with people on older app versions reach the PC when this phone app runs.',
            '이전 버전 사용자와의 대화는 휴대폰 앱이 실행될 때 전달돼요.',
          )}
        </Text>
        <Text style={styles.note}>
          {t(
            'Secret chats, module-protected messages and media stay on the phone.',
            '비밀 채팅 · 모듈 보호 메시지 · 사진과 영상은 휴대폰에서만 볼 수 있어요.',
          )}
        </Text>
      </View>

      <Pressable
        testID="pc-link-scan"
        accessibilityRole="button"
        onPress={() => setScanning(true)}
        style={styles.primary}
      >
        <Text style={styles.primaryText}>{t('Scan QR code', 'QR 코드 스캔')}</Text>
      </Pressable>
      {__DEV__ ? (
        // 에뮬레이터는 PC 화면을 못 비춘다 — 개발 빌드에서만 PC 의 'QR 내용 복사' 를 이 칸에 넣는다.
        <View style={styles.devRow}>
          <TextInput
            testID="pc-link-dev-input"
            value={devQr}
            onChangeText={setDevQr}
            placeholder="QR 내용 붙여넣기 (개발용)"
            placeholderTextColor={redesignColors.onDarkSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.devInput}
          />
          <Pressable
            testID="pc-link-dev-submit"
            accessibilityRole="button"
            onPress={() => onQr(devQr.trim())}
            style={styles.action}
          >
            <Text style={styles.actionText}>확인</Text>
          </Pressable>
        </View>
      ) : null}

      <Text style={settingsStyles.sectionLabel}>
        {t('Linked PCs', '연결된 PC')} {list.length}/3
      </Text>
      {links.isError ? (
        <Text style={styles.note}>{failureText(t, null)}</Text>
      ) : list.length === 0 && !links.isLoading ? (
        <Text style={styles.note}>{t('No linked PCs.', '연결된 PC가 없어요')}</Text>
      ) : (
        list.map((link) => (
          <View
            key={link.device_id}
            testID={`pc-link-${link.device_id}`}
            style={[settingsStyles.card, settingsStyles.linkRow]}
          >
            <View style={settingsStyles.rowBody}>
              <Text style={settingsStyles.rowText}>{link.label}</Text>
              <Text style={settingsStyles.rowSubtext}>
                {t('Linked', '연결')} {link.created_at.slice(0, 10)}
              </Text>
            </View>
            <Pressable
              testID={`pc-link-revoke-${link.device_id}`}
              accessibilityRole="button"
              onPress={() => setRevoking(link)}
              style={styles.action}
            >
              <Text style={styles.actionText}>{t('Unlink', '연결 해제')}</Text>
            </Pressable>
          </View>
        ))
      )}
      {list.length > 1 ? (
        <Pressable
          testID="pc-link-revoke-all"
          accessibilityRole="button"
          onPress={() => setRevoking('all')}
          style={styles.secondary}
        >
          <Text style={styles.secondaryText}>{t('Unlink all PCs', '모든 PC 연결 해제')}</Text>
        </Pressable>
      ) : null}
    </SettingsSubpage>
  );
}

const styles = StyleSheet.create({
  scanner: { flex: 1, backgroundColor: redesignColors.background },
  note: {
    fontSize: 14,
    lineHeight: 20,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
  },
  primary: {
    height: 48,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.lime,
  },
  primaryText: { fontSize: 16, fontFamily: fontFamily.bold, color: redesignColors.onLimeHeadline },
  secondary: {
    height: 44,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: dsColor.neutral.n600,
  },
  secondaryText: {
    fontSize: 15,
    fontFamily: fontFamily.medium,
    color: redesignColors.onDarkPrimary,
  },
  devRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  devInput: {
    flex: 1,
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 4,
    backgroundColor: dsColor.neutral.n600,
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
  },
  action: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: dsColor.neutral.n600,
  },
  actionText: { fontSize: 14, fontFamily: fontFamily.medium, color: redesignColors.onDarkPrimary },
});
