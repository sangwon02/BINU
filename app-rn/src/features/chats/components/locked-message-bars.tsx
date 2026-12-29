import { Image, StyleSheet, Text, View } from 'react-native';

/**
 * 잠긴(복호 불가) 메시지의 블러 자리표시자.
 *
 * fail-closed 설계상 평문이 존재하지 않으므로 원문을 흐릴 수는 없다 — 대신
 * 더미 문구를 `color: transparent` + `textShadowRadius` 로 렌더링해 글자가
 * 뭉개져 번진 "모자이크/블러" 룩을 만든다 (네이티브 블러 라이브러리 불필요).
 * 옆의 앱 아이콘 배지가 "BINU 가 보호 중인 내용"임을 알린다.
 * `[Encrypted message]` / `🔒 해독 불가` 텍스트를 대체 (1:1 · 그룹 공용).
 */
export function LockedMessageBars({ light = false }: { light?: boolean }) {
  return (
    <View style={styles.wrap} accessibilityLabel="잠긴 비밀 메시지">
      <Image source={require('../../../../assets/images/icon.png')} style={styles.icon} />
      <Text
        style={[styles.blurred, light ? styles.blurredLight : styles.blurredDark]}
        numberOfLines={1}
      >
        보안 모듈로 보호된 메시지
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 },
  icon: { width: 18, height: 18, borderRadius: 6, opacity: 0.9 },
  // 글자 자체는 투명, 그림자만 남겨 번지게 — radius 가 클수록 더 흐려진다.
  blurred: {
    fontSize: 14,
    color: 'transparent',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 8,
  },
  blurredDark: { textShadowColor: 'rgba(0, 0, 0, 0.75)' },
  blurredLight: { textShadowColor: 'rgba(255, 255, 255, 0.8)' },
});
