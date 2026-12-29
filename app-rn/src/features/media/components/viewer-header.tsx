/**
 * 전체 화면 뷰어 공통 상단 줄 — ‹ · 제목 · 부제 · [저장] (Figma 2802:24681).
 *
 * 일반방 뷰어(`media-preview-viewer`)와 비밀방 보호 뷰어(`drm-viewer-modal`)가 같이 쓴다.
 * 사진을 볼 때는 방 종류와 상관없이 같은 자리 · 같은 모양이어야 한다 — 예전엔 일반방은 위에
 * 제목과 ✕, 비밀방은 아래에 [닫기] 와 넘김 버튼이라 같은 사진 묶음이 방마다 달라 보였다.
 *
 * 무거운 모듈(비디오 · PDF · 제스처)을 끌고 오지 않는다 — 보호 뷰어는 정적으로 import 된다.
 */

import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme/typography';
import { redesignColors } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

export interface ViewerHeaderProps {
  title: string;
  subtitle?: string;
  onClose: () => void;
  /** 저장 버튼 — 넘기지 않으면 그리지 않는다(비밀방 · 저장 금지 방). */
  save?: { onPress: () => void; disabled: boolean; saving: boolean };
  /** testID 접두어 — `<접두어>-title` · `-close` · `-save`. */
  testID: string;
}

export function ViewerHeader({ title, subtitle, onClose, save, testID }: ViewerHeaderProps) {
  const t = useT();
  return (
    <View style={styles.header}>
      <View style={styles.left}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('Close', '닫기')}
          testID={`${testID}-close`}
          hitSlop={8}
          style={styles.closeButton}
        >
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
            <Path
              d="M15 18L9 12L15 6"
              stroke={dsColor.neutral.n400}
              strokeWidth={2.44444}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Pressable>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1} testID={`${testID}-title`}>
            {title}
          </Text>
          {subtitle !== undefined ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      </View>
      {save !== undefined ? (
        <Pressable
          onPress={save.onPress}
          disabled={save.disabled}
          accessibilityRole="button"
          accessibilityLabel={t('Save file', '파일 저장')}
          testID={`${testID}-save`}
          style={[styles.saveButton, save.disabled && styles.disabledButton]}
        >
          <Text style={styles.saveLabel}>
            {save.saving ? t('Saving…', '저장 중…') : t('Save', '저장')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 20,
    paddingHorizontal: 20,
    paddingVertical: 4,
    backgroundColor: dsColor.neutral.n800,
  },
  left: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  headerText: { flex: 1 },
  saveButton: {
    paddingHorizontal: 14,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.lime,
  },
  saveLabel: { color: dsColor.neutral.n800, fontSize: 13, fontWeight: '700' },
  disabledButton: { opacity: 0.45 },
  title: {
    color: dsColor.neutral.n200,
    fontFamily: fontFamily.semibold,
    fontSize: 20,
    lineHeight: 28,
  },
  subtitle: { color: dsColor.neutral.n300, fontSize: 12, marginTop: 2 },
  closeButton: { padding: 6 },
});
