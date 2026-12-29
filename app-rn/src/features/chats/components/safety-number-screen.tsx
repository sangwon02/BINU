/**
 * Safety Number 화면 · Phase 1 M9 · B4 (PROTOCOL_SPEC § 9.3).
 *
 * 사용자가 · MITM 확인용으로 · 진입하는 화면.
 *
 * 요소:
 *   • 60자리 · 5자리 × 12블록 · 6블록 × 2행 · monospace grid
 *   • QR 코드 (react-native-qrcode-svg · qrPayloadB64)
 *   • "확인 표시" 버튼 · 확인 상태 · lastVerifiedAt 표시
 *   • "상대 QR 스캔" 버튼 → `SafetyNumberScanner` 를 · 오버레이로 · 띄운다.
 *   • identity 변경 감지 시 · 경고 배너 (§ 9.3 · "안전 번호 변경됨").
 *
 * ⚠️ Safety Number 는 · E2EE flag 상태와 무관하게 · 볼 수 있다 (진단 · 사용자
 *    비교용). 즉, `NORMAL_E2EE_ENABLED=false` 여도 · identity_pub 이 · 등록돼
 *    있으면 · 숫자 · QR 를 · 표시 · 확인 표시 가능.
 */

import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';

import { useT } from '@/features/i18n/language-store';
import { palette } from '@/theme/colors';

import { useNormalSafetyNumber } from '../use-normal-safety-number';

import { SafetyNumberScanner } from './safety-number-scanner';

export interface SafetyNumberScreenProps {
  /** peer user_id · 상대 대화. */
  conversationId: string;
  /** 상대 표시 이름 (없으면 · conversationId 노출). */
  peerDisplayName: string | null;
}

/** 화면 · 상단 · Sub-info · lastVerifiedAt 표시. */
function formatVerifiedAt(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 12 블록 · 6블록 × 2행 · row 로 · 나눔. */
export function chunkBlocks(blocks: string[], perRow: number): string[][] {
  const rows: string[][] = [];
  for (let i = 0; i < blocks.length; i += perRow) {
    rows.push(blocks.slice(i, i + perRow));
  }
  return rows;
}

export function SafetyNumberScreen({ conversationId, peerDisplayName }: SafetyNumberScreenProps) {
  const {
    safetyNumber,
    qrPayload,
    isVerified,
    isChanged,
    lastVerifiedAt,
    status,
    error,
    markVerified,
    refresh,
  } = useNormalSafetyNumber(conversationId);
  const t = useT();
  const [showScanner, setShowScanner] = useState(false);

  const heading = peerDisplayName ?? conversationId;

  return (
    <SafeAreaView style={styles.container} testID="safety-number-screen">
      <Text style={styles.title}>{t('Safety Number', '안전 번호')}</Text>
      <Text style={styles.subtitle}>{t(`Session with ${heading}`, `${heading} 님과의 세션`)}</Text>

      {isChanged && (
        <View style={styles.warningBanner} testID="safety-number-changed-banner">
          <Text style={styles.warningText}>
            {t(
              "The other person's safety number has changed · Please verify again",
              '상대 안전 번호가 변경되었습니다 · 재확인이 필요합니다',
            )}
          </Text>
        </View>
      )}

      {status === 'loading' && (
        <Text style={styles.stateText} testID="safety-number-loading">
          {t('Calculating safety number...', '안전 번호 계산 중...')}
        </Text>
      )}

      {status === 'error' && (
        <View style={styles.errorBlock}>
          <Text style={styles.errorText} testID="safety-number-error">
            {error ?? t('Unknown error', '알 수 없는 오류')}
          </Text>
          <Pressable
            onPress={() => {
              void refresh();
            }}
            style={styles.retryBtn}
            testID="safety-number-retry"
          >
            <Text style={styles.retryText}>{t('Try Again', '다시 시도')}</Text>
          </Pressable>
        </View>
      )}

      {status === 'ready' && safetyNumber !== null && (
        <>
          <View style={styles.numberGrid} testID="safety-number-grid">
            {chunkBlocks(safetyNumber.split(' '), 6).map((row, ri) => (
              <View key={ri} style={styles.numberRow} testID={`safety-number-row-${ri}`}>
                {row.map((block, bi) => (
                  <Text
                    key={bi}
                    style={styles.numberBlock}
                    testID={`safety-number-block-${ri}-${bi}`}
                  >
                    {block}
                  </Text>
                ))}
              </View>
            ))}
          </View>

          {qrPayload !== null && (
            <View style={styles.qrWrap} testID="safety-number-qr">
              <QRCode value={qrPayload} size={220} />
            </View>
          )}

          <View style={styles.actions}>
            <Pressable
              onPress={() => setShowScanner(true)}
              style={styles.scanBtn}
              testID="safety-number-scan-btn"
            >
              <Text style={styles.scanBtnText}>{t('Scan Their QR', '상대 QR 스캔')}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                void markVerified();
              }}
              style={[styles.verifyBtn, isVerified && styles.verifyBtnDone]}
              testID="safety-number-verify-btn"
            >
              <Text style={styles.verifyBtnText}>
                {isVerified
                  ? t('Already Verified', '이미 확인됨')
                  : t('Mark as Verified', '확인 표시')}
              </Text>
            </Pressable>
          </View>

          {isVerified && lastVerifiedAt !== null && (
            <Text style={styles.verifiedMeta} testID="safety-number-verified-meta">
              {t(
                `Verified · ${formatVerifiedAt(lastVerifiedAt)}`,
                `확인 완료 · ${formatVerifiedAt(lastVerifiedAt)}`,
              )}
            </Text>
          )}
        </>
      )}

      {showScanner && qrPayload !== null && (
        <SafetyNumberScanner
          expectedQrPayload={qrPayload}
          onMatch={() => {
            void markVerified();
            setShowScanner(false);
          }}
          onCancel={() => setShowScanner(false)}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: palette.binuBackground,
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: palette.binuTextPrimary,
    textAlign: 'center',
  },
  subtitle: {
    marginTop: 8,
    fontSize: 14,
    color: palette.binuTextSecondary,
    textAlign: 'center',
  },
  warningBanner: {
    marginTop: 16,
    padding: 12,
    borderRadius: 8,
    backgroundColor: '#FBE9E9',
    borderColor: palette.binuDanger,
    borderWidth: 1,
  },
  warningText: {
    color: palette.binuDanger,
    fontSize: 14,
    textAlign: 'center',
  },
  stateText: {
    marginTop: 32,
    color: palette.binuTextSecondary,
    textAlign: 'center',
    fontSize: 14,
  },
  errorBlock: {
    marginTop: 32,
    alignItems: 'center',
  },
  errorText: {
    color: palette.binuDanger,
    textAlign: 'center',
    marginBottom: 12,
  },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: palette.binuSurface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: palette.binuBorder,
  },
  retryText: {
    color: palette.binuTextPrimary,
  },
  numberGrid: {
    marginTop: 24,
    paddingVertical: 12,
    paddingHorizontal: 8,
    backgroundColor: palette.binuSurface,
    borderRadius: 8,
    borderColor: palette.binuBorder,
    borderWidth: 1,
    alignItems: 'center',
  },
  numberRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginVertical: 4,
  },
  numberBlock: {
    fontFamily: 'Courier',
    fontSize: 16,
    letterSpacing: 1,
    marginHorizontal: 6,
    color: palette.binuTextPrimary,
  },
  qrWrap: {
    marginTop: 24,
    alignItems: 'center',
  },
  actions: {
    marginTop: 24,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  scanBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: palette.binuSurface,
    borderColor: palette.binuBorder,
    borderWidth: 1,
    borderRadius: 8,
    marginHorizontal: 8,
  },
  scanBtnText: {
    color: palette.binuTextPrimary,
  },
  verifyBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: palette.binuYellow,
    borderRadius: 8,
    marginHorizontal: 8,
  },
  verifyBtnDone: {
    backgroundColor: palette.binuStatusOnline,
  },
  verifyBtnText: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  verifiedMeta: {
    marginTop: 12,
    textAlign: 'center',
    color: palette.binuTextSecondary,
    fontSize: 12,
  },
});
