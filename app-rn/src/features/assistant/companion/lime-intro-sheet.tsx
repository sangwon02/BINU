import { useState } from 'react';
import { GestureDetector } from 'react-native-gesture-handler';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';
import { useT } from '@/features/i18n/language-store';
import { MasticonSprite } from '@/features/jumpjump/masticon-sprite';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors } from '@/theme/redesign';

/**
 * 라임이를 처음 켤 때 한 번 — 기기 안에서만 읽는다는 안내 + (모델이 없으면) 모델 받기 선택.
 *
 * 모델은 크다(약 0.8GB). 망 종류를 알아보는 의존성이 없어 저절로 받지 않고, 사용자가 켜야 받는다(Wi-Fi 권장 문구).
 * 받지 않아도 라임이는 규칙 엔진으로 돈다(일정 제안은 되고, 이동 판정은 모델이 있어야 정확하다).
 */

export function LimeIntroSheet({
  modelMissing,
  modelBytes,
  onConfirm,
  onClose,
}: {
  modelMissing: boolean;
  modelBytes: number;
  onConfirm: (downloadModel: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [download, setDownload] = useState(false);
  const gb = (modelBytes / 1e9).toFixed(1);

  return (
    <BottomSheetModal onClose={onClose} testID="lime-intro-sheet">
      {({ close, pan }) => (
        <View style={[styles.card, { paddingBottom: insets.bottom + 12 }]}>
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false}>
              <View style={styles.handle} />
            </View>
          </GestureDetector>
          <View style={styles.head}>
            <MasticonSprite frame="idle_r_0" color={redesignColors.lime} />
            <Text style={styles.title}>{t('Turn on Lime?', '라임이를 켤까요?')}</Text>
          </View>
          <Text style={styles.body} lineBreakStrategyIOS="hangul-word">
            {t(
              'In this chat, Lime reads the messages on your screen only on this phone and keeps track of plans and travel. Messages stay on this phone unless you send a report.',
              '이 방에서 화면에 보이는 메시지를 휴대폰 안에서만 읽고 약속 · 이동을 챙겨요. 직접 제보를 보낼 때가 아니면 메시지는 휴대폰 밖으로 나가지 않아요.',
            )}
          </Text>
          {modelMissing ? (
            <View style={styles.modelRow}>
              <View style={styles.modelText}>
                <Text style={styles.modelTitle}>
                  {t(`Download the AI model (about ${gb} GB)`, `AI 모델 받기 (약 ${gb}GB)`)}
                </Text>
                <Text style={styles.modelHint}>
                  {t(
                    'Wi-Fi recommended. Until then Lime uses simple rules.',
                    'Wi-Fi 에서 받는 걸 권해요. 받기 전에는 간단한 규칙으로 챙겨요.',
                  )}
                </Text>
              </View>
              <Switch
                value={download}
                onValueChange={setDownload}
                trackColor={{ true: redesignColors.lime, false: '#3A3A3A' }}
                thumbColor={redesignColors.onDarkPrimary}
                testID="lime-intro-download"
                accessibilityLabel={t('Download the AI model', 'AI 모델 받기')}
              />
            </View>
          ) : null}
          <View style={styles.buttons}>
            <Pressable
              onPress={() => close()}
              accessibilityRole="button"
              style={[styles.button, styles.cancel]}
              testID="lime-intro-cancel"
            >
              <Text style={styles.cancelText}>{t('Cancel', '취소')}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                onConfirm(modelMissing && download);
                close();
              }}
              accessibilityRole="button"
              style={[styles.button, styles.confirm]}
              testID="lime-intro-confirm"
            >
              <Text style={styles.confirmText}>{t('Turn on', '켜기')}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#151515',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    gap: 14,
  },
  handleArea: { alignItems: 'center', paddingVertical: 10 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#3A3A3A' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { color: redesignColors.onDarkPrimary, fontSize: 19, fontFamily: fontFamily.bold },
  body: {
    color: figmaNeutral.n200,
    fontSize: 15,
    lineHeight: 15 * 1.5,
    fontFamily: fontFamily.regular,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#1F1F1D',
    borderRadius: 14,
    padding: 14,
  },
  modelText: { flex: 1, gap: 4 },
  modelTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
  modelHint: { color: figmaNeutral.n400, fontSize: 12.5, fontFamily: fontFamily.regular },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 4 },
  button: { flex: 1, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  cancel: { backgroundColor: '#262625' },
  cancelText: { color: figmaNeutral.n200, fontSize: 15, fontFamily: fontFamily.semibold },
  confirm: { backgroundColor: redesignColors.lime },
  confirmText: { color: redesignColors.onLimeHeadline, fontSize: 15, fontFamily: fontFamily.bold },
});
