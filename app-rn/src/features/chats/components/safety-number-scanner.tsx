/**
 * Safety Number Scanner · Phase 1 M9 · B4 (PROTOCOL_SPEC § 9.2/9.3).
 *
 * `SafetyNumberScreen` 위에 · 오버레이로 · 띄우는 · 카메라 뷰. 상대가 보여준
 * QR (base64 payload) 을 · 스캔 · 우리가 계산한 · `expectedQrPayload` 와 · 문자열
 * 비교. 정확히 일치하면 · `onMatch` (부모가 · markVerified · dismiss) · 아니면
 * · `Alert` 로 · 불일치 안내 (§ 9.3 MITM 경고).
 *
 * ⚠️ expo-camera `CameraView.onBarcodeScanned` 는 · 프레임 당 여러번 호출될 수
 *    있어 · `scanned` 로 · 락을 걸어 · 한번만 처리한다 (Alert 재발생 방지).
 *
 * ⚠️ 권한 (`useCameraPermissions`):
 *    • null            → 아직 결정 안됨 · "권한 요청 중..." 표시.
 *    • granted=false   → "권한 필요" · 요청 버튼.
 *    • granted=true    → CameraView 렌더.
 */

import { CameraView, useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { translate, useT } from '@/features/i18n/language-store';
import { palette } from '@/theme/colors';

export interface SafetyNumberScannerProps {
  /** 우리가 계산한 · base64 QR payload · 대조 대상. */
  expectedQrPayload: string;
  /** 스캔한 값이 · expected 와 정확히 · 일치. */
  onMatch(): void;
  /** 사용자가 · 닫기 · 카메라 unmount. */
  onCancel(): void;
}

export function SafetyNumberScanner({
  expectedQrPayload,
  onMatch,
  onCancel,
}: SafetyNumberScannerProps) {
  const t = useT();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState<string | null>(null);

  if (permission === null) {
    return (
      <View style={styles.scanner} testID="safety-number-scanner">
        <Text style={styles.statusText} testID="safety-number-scanner-permission-pending">
          {t('Requesting camera permission...', '카메라 권한 요청 중...')}
        </Text>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.scanner} testID="safety-number-scanner">
        <Text style={styles.statusText}>
          {t('Camera permission is required', '카메라 권한이 필요합니다')}
        </Text>
        <Pressable
          onPress={() => {
            void requestPermission();
          }}
          style={styles.actionBtn}
          testID="safety-number-scanner-request-permission"
        >
          <Text style={styles.actionText}>{t('Request Permission', '권한 요청')}</Text>
        </Pressable>
        <Pressable onPress={onCancel} style={styles.closeBtn} testID="safety-number-scanner-cancel">
          <Text style={styles.actionText}>{t('Close', '닫기')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.scanner} testID="safety-number-scanner">
      <CameraView
        style={StyleSheet.absoluteFill}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={(e) => {
          if (scanned !== null) return;
          setScanned(e.data);
          if (e.data === expectedQrPayload) {
            onMatch();
          } else {
            Alert.alert(
              translate('Safety number mismatch', '안전 번호 불일치'),
              translate(
                "This QR doesn't match the safety number of this chat.",
                'QR 이 우리 대화의 안전 번호와 맞지 않습니다.',
              ),
            );
          }
        }}
        testID="safety-number-scanner-camera"
      />
      <View style={styles.controls} pointerEvents="box-none">
        <Pressable onPress={onCancel} style={styles.closeBtn} testID="safety-number-scanner-cancel">
          <Text style={styles.actionText}>{t('Close', '닫기')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scanner: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  statusText: {
    color: '#FFF',
    fontSize: 16,
    marginBottom: 12,
    textAlign: 'center',
  },
  controls: {
    position: 'absolute',
    bottom: 40,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  actionBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: palette.binuYellow,
    borderRadius: 8,
    marginBottom: 12,
  },
  closeBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: palette.binuSurface,
    borderColor: palette.binuBorder,
    borderWidth: 1,
    borderRadius: 8,
  },
  actionText: {
    color: palette.binuTextPrimary,
    fontWeight: '600',
  },
});
