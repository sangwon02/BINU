import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { StyleSheet, Text } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

/**
 * 말풍선 옆 "안읽은 인원 수" (카카오식) — 1:1 이면 상대가 안 읽었을 때 `1`.
 *
 * 다 읽으면 사라진다 — 0 을 그리지 않는다. 카톡과 같은 규칙이고, 숫자가 남아 있으면
 * 사용자는 아직 안 읽혔다고 계속 읽는다.
 *
 * ## 색은 하나다 — 라임 액센트
 *
 * ⚠️ 2026-08-31: 예전에는 `mine` 으로 색이 갈렸다(내 말풍선 위 `#111111` 진한 잉크 /
 * 상대 말풍선 위 라임). 그 분기는 배지가 말풍선 **안쪽** metaRow 에 있던 시절의
 * 것이다. 시각·상태 열이 말풍선 **바깥**(`BubbleMetaColumn`)으로 나오면서 배지도
 * 같이 나왔고, 바깥은 라임이 아니라 **검정 화면 배경**이다 — 그래서 내 메시지의
 * 잉크색 숫자가 검정 위 검정이 되어 **아예 안 보였다**(사용자 제보: "상대가 안 읽었으면
 * 시간 옆에 숫자 1 이 떠 있어야 한다").
 *
 * 지금은 호출부 여섯 곳이 **전부** 바깥 열에 있으므로 표면이 하나다. 그래서 분기를
 * 지우고 라임 하나로 고정했다. 나중에 배지를 다시 라임 말풍선 **안**에 그릴 일이
 * 생기면 그때 표면 prop 을 되살려라 — 지금 되살려 두면 아무도 안 쓰는 분기가 또
 * 조용히 틀린 색을 들고 남는다.
 *
 * 같은 열의 시각(`onDarkSecondary`, 얇은 회색)보다 밝다 — 배지는 읽어야 할 정보고
 * 시각은 보조라, 둘이 같은 회색이면 묻힌다.
 */
export function UnreadCountBadge({ count }: { count: number }) {
  const t = useT();
  // 고른 마스티콘 색(2026-11-03) — 내 말풍선 · 보내기 버튼과 같은 색.
  const accent = useMasticonColor();
  if (count <= 0) return null;
  return (
    <Text
      style={[styles.badge, { color: accent }]}
      testID={`unread-count-${count}`}
      accessibilityLabel={t(`${count} unread`, `안읽음 ${count}`)}
    >
      {count}
    </Text>
  );
}

const styles = StyleSheet.create({
  badge: {
    fontSize: 11,
    fontFamily: fontFamily.bold,
    // 검정 화면 배경 위 — 앱 전체에서 "주목" 을 뜻하는 라임이다(접속 배지와 같은 색).
    color: redesignColors.onDarkAccent,
  },
});
