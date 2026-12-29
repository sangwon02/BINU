import { StyleSheet, Text, View } from 'react-native';

import { fontFamily } from '@/theme';

import { authTokens } from '../auth-tokens';

export interface BrandMarkProps {
  width?: number;
  height?: number;
}

/**
 * Placeholder for the legacy `binu_logo_mark` vector drawable (not yet ported —
 * tracked as a follow-up alongside the icon/SVG PR). Renders the binu wordmark
 * in brand lime so the auth screens have the correct silhouette and color.
 */
export function BrandMark({ width = 115, height = 161 }: BrandMarkProps) {
  return (
    <View style={[styles.box, { width, height }]} accessibilityLabel="binu 로고">
      <Text style={styles.word}>binu</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
  word: { fontFamily: fontFamily.bold, fontSize: 40, color: authTokens.lime },
});
