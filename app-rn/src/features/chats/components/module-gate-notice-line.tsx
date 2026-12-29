import { StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { dsColor } from '@/theme/design-system';

import { useModuleGateNoticeStore } from '../module-gate-notice';
import { moduleGateOn, useModuleGateRoomStore } from '../module-gate-room-store';

/**
 * 가린 방에서 모듈 없이 보냈다는 안내 — 대화 **맨 아래**(inverted 목록의 header)에 한 줄(2026-11-03).
 * 모듈이 붙었거나 이 방의 가리기를 껐으면 그리지 않는다. 생김새는 시스템 안내 줄(`SystemNoticeStrip`)과 같다.
 */
export function ModuleGateNoticeLine({ roomId }: { roomId: string }) {
  const t = useT();
  const noted = useModuleGateNoticeStore((s) => s.rooms[roomId] === true);
  const moduleReady = useSecretModuleStore((s) => s.phase === 'ready');
  const gated = useModuleGateRoomStore((s) => moduleGateOn(s, roomId));
  if (!noted || moduleReady || !gated) return null;
  return (
    <View style={styles.wrap} testID="module-gate-notice">
      <Text style={styles.line} numberOfLines={2}>
        {t(
          "Your module isn't connected, so others see your messages here hidden.",
          '모듈이 연결되지 않아 이 방의 내 메시지는 상대에게 가려져 보여요.',
        )}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingVertical: 6 },
  line: {
    alignSelf: 'center',
    color: dsColor.neutral.n400,
    fontSize: 12,
    backgroundColor: dsColor.neutral.n700,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
});
