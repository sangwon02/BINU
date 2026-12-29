import { StyleSheet, Text, View } from 'react-native';

import { MEDIA_KIND, type ChatMediaMarker } from '@/features/media/media-envelope';
import { dsColor } from '@/theme/design-system';

/**
 * 비밀 미디어 버블 카드 — "🎬 동영상" 같은 이모지 텍스트 한 줄 대신, 파일타입
 * 칩(▶/IMG/PDF/DOC) + 이름 + "탭하여 보기" 힌트가 있는 카드형 미리보기.
 * 탭 동작(보안 뷰어 열기)은 버블 자체의 press 가 담당하므로 여기는 표시만.
 */

function chipLabel(kind: ChatMediaMarker['kind']): string {
  if (kind === MEDIA_KIND.video) return '▶';
  if (kind === MEDIA_KIND.pdf) return 'PDF';
  if (kind === MEDIA_KIND.document) return 'DOC';
  return 'IMG';
}

function kindLabel(kind: ChatMediaMarker['kind']): string {
  if (kind === MEDIA_KIND.video) return '동영상';
  if (kind === MEDIA_KIND.pdf) return 'PDF 문서';
  if (kind === MEDIA_KIND.document) return '문서';
  return '사진';
}

export function SecretMediaCardContent({
  marker,
  isMine,
}: {
  marker: ChatMediaMarker;
  isMine: boolean;
}) {
  const chipStyle = isMine ? styles.chipOnLime : styles.chipOnDark;
  const chipTextStyle = isMine ? styles.chipTextOnLime : styles.chipTextOnDark;
  const nameStyle = isMine ? styles.nameOnLime : styles.nameOnDark;
  const hintStyle = isMine ? styles.hintOnLime : styles.hintOnDark;
  return (
    <View style={styles.row} accessibilityLabel={`${kindLabel(marker.kind)} 미디어`}>
      <View style={[styles.chip, chipStyle]}>
        <Text style={[styles.chipText, chipTextStyle]}>{chipLabel(marker.kind)}</Text>
      </View>
      <View style={styles.meta}>
        <Text style={[styles.name, nameStyle]} numberOfLines={1}>
          {marker.name?.trim() || kindLabel(marker.kind)}
        </Text>
        <Text style={[styles.hint, hintStyle]}>{kindLabel(marker.kind)} · 탭하여 보기</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2, minWidth: 170 },
  chip: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOnLime: { backgroundColor: 'rgba(0, 0, 0, 0.14)' },
  chipOnDark: { backgroundColor: 'rgba(255, 255, 255, 0.1)' },
  chipText: { fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  chipTextOnLime: { color: dsColor.neutral.n800 },
  chipTextOnDark: { color: '#FFFFFF' },
  meta: { flexShrink: 1, gap: 1 },
  name: { fontSize: 14, fontWeight: '600' },
  nameOnLime: { color: dsColor.neutral.n800 },
  nameOnDark: { color: '#FFFFFF' },
  hint: { fontSize: 12 },
  hintOnLime: { color: 'rgba(0, 0, 0, 0.55)' },
  hintOnDark: { color: 'rgba(255, 255, 255, 0.55)' },
});
