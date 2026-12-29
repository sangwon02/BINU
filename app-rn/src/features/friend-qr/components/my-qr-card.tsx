import { useMemo } from 'react';
import { PixelRatio, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import type { MasticonId } from '@/features/chats/veil-masticon';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';

import { buildFindUrl, moduleCount, QR_ERROR_CORRECTION, qrLayout } from '../qr-model';

import { FIND_COLORS, FIND_LAYOUT } from './find-theme';
import { MasticonFigure } from './masticon-figure';

/** 카드 안쪽 여백. 화면 여백 20 과 합쳐 `QR_HORIZONTAL_INSET_PT`(W - 72)가 된다. */
const CARD_PADDING = 16;
/** 카드 위 마스티콘 받침 원. 라임 마스티콘이 라임 카드에 묻히지 않게 어두운 원 위에 올린다. */
const MASTICON_DISC = 72;

export interface MyQrCardProps {
  /** QR 에 싣는 내 username. */
  username: string;
  /** 카드 아래에 보이는 @핸들. 없으면 그 줄을 그리지 않는다. */
  handle: string | null;
  masticon: MasticonId;
}

/**
 * 내 친구 QR 카드 — 라임 카드 위에 내 마스티콘, QR, @핸들.
 *
 * 크기는 인코더가 정한 모듈 수 N 으로 계산한다. QRCode 의 `size` 는 **본체**만, 4모듈 여백은
 * 같은 라임 바탕 부모 View 의 padding 이다. 라이브러리 quietZone 은 고정 size 안으로 QR 을
 * 줄여 넣기 때문에 0 으로 둔다. QR 모듈은 인식률 때문에 순흑이다.
 */
export function MyQrCard({ username, handle, masticon }: MyQrCardProps) {
  const t = useT();
  const { width } = useWindowDimensions();
  const url = useMemo(() => buildFindUrl(username), [username]);
  const modules = useMemo(() => moduleCount(url), [url]);
  const layout = qrLayout(modules, width, PixelRatio.get());

  return (
    <View testID="my-qr-card" style={styles.card}>
      <View testID="my-qr-masticon" style={styles.masticon} pointerEvents="none">
        <MasticonFigure id={masticon} size={MASTICON_DISC} />
      </View>
      <View
        testID="my-qr-quiet-zone"
        style={[styles.quietZone, { padding: layout.padding }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={t('My QR code for adding friends', '내 친구 QR 코드')}
      >
        <QRCode
          value={url}
          size={layout.size}
          quietZone={0}
          ecl={QR_ERROR_CORRECTION}
          color={FIND_COLORS.qrModule}
          backgroundColor={FIND_COLORS.lime}
        />
      </View>
      {handle ? <Text style={styles.handle}>@{handle}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 모서리 4 — 이 앱의 CTA · 모달 카드와 같은 반경.
  card: {
    alignSelf: 'stretch',
    alignItems: 'center',
    backgroundColor: FIND_COLORS.lime,
    borderRadius: FIND_LAYOUT.radius,
    padding: CARD_PADDING,
    gap: 10,
  },
  masticon: {
    width: MASTICON_DISC,
    height: MASTICON_DISC,
    borderRadius: MASTICON_DISC / 2,
    backgroundColor: FIND_COLORS.disc,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quietZone: { backgroundColor: FIND_COLORS.lime },
  handle: { color: FIND_COLORS.onLime, fontFamily: fontFamily.bold, fontSize: 17 },
});
