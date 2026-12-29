import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Defs, G, Path, Pattern, Rect } from 'react-native-svg';

import {
  MASTICON_CELL,
  MASTICON_COLOR,
  MASTICON_COUNT,
  MASTICON_FRAME_PATHS,
  MASTICON_GRID,
  MASTICON_SIZE,
  type MasticonId,
  useMasticonFrame,
} from '@/features/chats/veil-masticon';
import { LucideIcon } from '@/components/icons/lucide-icon';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { useT } from '@/features/i18n/language-store';
import { dsColor } from '@/theme/design-system';
import { redesignColors } from '@/theme/redesign';

/**
 * 방 정책 '눌러서 보기' — 말풍선 내용을 가리고 탭해야 보이게 한다.
 *
 * ## 왜 따로 뺐나
 *
 * 이 규칙은 원래 `BubbleBody` 안에만 있었고, 거기서도 **텍스트 분기 맨 마지막**에서만
 * 걸렸다. 그래서 정책을 켜도 실제로 가려지는 건 순수 텍스트 하나뿐이었다:
 *   • 사진 · 동영상 · 문서 말풍선 — 안 가려짐(호출부가 `hideBody` 를 아예 안 넘긴다)
 *   • 대용량 동영상 카드 — 안 가려짐
 *   • 연락처 · 친구 공유 · 비밀채팅 바로가기 카드 — `BubbleBody` 안에서 hidden 검사보다
 *     **먼저** return 되어 안 가려짐
 * 즉 "옆 사람이 못 보게" 켜 둔 사용자가 정작 사진과 연락처는 그대로 노출당했다.
 *
 * 가려진 동안에는 본문을 그리지 않고 **마스티콘 5마리 고정 줄**이 말풍선 자리를 대신한다
 * (`HiddenContent` · 2026-09-27 문어 → 2026-10-02 9종 중 설정에서 고른 것). 예전엔 본문을
 * 투명하게 깔고 무늬를 얹어 크기를 유지했는데, 지금은 탭하면 말풍선이 본문 크기로 바뀐다
 * — 대신 세로는 한 줄 말풍선과 거의 같은 40pt 라 목록 줄 간격은 그대로다.
 *
 * 가림 줄의 `pointerEvents="none"` 은 남겨 둔다 — 탭은 바깥 Pressable 이 받아야 한다.
 *
 * ## 다시 숨기기
 *
 * 연 말풍선은 **한 번 더 누르면 다시 가려진다**. 예전에는 연 것이 쌓이기만 해서, 급히
 * 가리려면 방을 나갔다 오는 수밖에 없었다(일반 방 둘에만 있는 "빈 곳 탭" 은 방 전체를
 * 되돌리는 것이라 한 통만 도로 가릴 수단이 아니다).
 *
 * 열린 상태의 래퍼는 **바깥 Pressable** 이라 안쪽이 우선한다 — 사진을 누르면 뷰어가
 * 열리고, 말풍선의 빈 자리를 누르면 다시 가려진다. 안쪽을 가로채면 열어 둔 사진을
 * 볼 방법이 없어진다.
 *
 * 사진 · 동영상은 말풍선을 꽉 채워 빈 자리가 없다 — 그래서 열면 다시 가릴 수가 없었다
 * (2026-11-06 제보). 이 말풍선들은 `cornerHide` 로 모서리에 다시 가리기 버튼을 얹는다.
 */
export function TapToReveal({
  hidden,
  onReveal,
  onHide,
  cornerHide = false,
  cornerInset = false,
  onLongPressRevealed,
  mine,
  children,
}: {
  hidden: boolean;
  onReveal: () => void;
  /**
   * 열린 말풍선을 다시 가린다. **'눌러서 보기' 가 켜진 방에서만** 넘긴다 — 안 넘기면
   * 래퍼를 씌우지 않아, 기능이 꺼진 방의 말풍선에 쓸데없는 터치 레이어가 안 생긴다.
   */
  onHide?: () => void;
  /** 내용이 말풍선을 꽉 채워(사진 · 동영상) 눌러 가릴 빈 자리가 없다 — 모서리 버튼으로 가린다. */
  cornerHide?: boolean;
  /**
   * 문서 · 음성처럼 내용 오른쪽 위에 글자가 있는 말풍선 — 버튼 자리를 비워 파일명을 가리지 않는다. 비우지
   * 않으면 파일을 열려고 누른 자리가 다시 가리기가 된다.
   */
  cornerInset?: boolean;
  /**
   * 연 말풍선을 길게 눌렀을 때 — 공감 · 답장 메뉴(2026-11-06 · 연 글을 꾹 눌러도 메뉴가 안 떴다).
   * 터치는 가장 안쪽 Pressable 이 받으므로 이 래퍼가 받지 않으면 말풍선까지 가지 않는다. 가려진
   * 말풍선은 받지 않는다 — 메뉴가 가린 내용을 보여 주면 안 된다.
   */
  onLongPressRevealed?: () => void;
  /** 내 말풍선인지 — 내 것은 캐릭터 색, 상대 것은 회색 고정({@link MasticonVeil} 의 '색'). */
  mine: boolean;
  children: ReactNode;
}) {
  const t = useT();
  if (!hidden) {
    if (onHide === undefined) return <>{children}</>;
    return (
      <Pressable
        onPress={onHide}
        {...(onLongPressRevealed && { onLongPress: onLongPressRevealed })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t('Hide again', '다시 숨기기')}
        testID="tap-to-hide"
        style={cornerHide && cornerInset ? styles.cornerInset : undefined}
      >
        {children}
        {cornerHide ? (
          <Pressable
            onPress={onHide}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('Hide again', '다시 숨기기')}
            testID="tap-to-hide-corner"
            style={styles.cornerHide}
          >
            <LucideIcon name="eyeOff" size={16} color={dsColor.neutral.n0} />
          </Pressable>
        ) : null}
      </Pressable>
    );
  }
  return (
    <Pressable
      onPress={onReveal}
      accessibilityRole="button"
      accessibilityLabel={t('Tap to view', '눌러서 보기')}
      testID="tap-to-reveal"
    >
      <HiddenContent mine={mine} />
    </Pressable>
  );
}

/**
 * 가려진 자리 — 본문 대신 **마스티콘 5마리 고정 줄**. 이 줄은 말풍선을 대신한다:
 * 말풍선 배경·여백·인용은 호출부가 `hideBody` 일 때 걷어 낸다({@link BARE_VEIL_BUBBLE}).
 *
 * 눌러서 보기가 켜진 방은 **모든 말풍선이 같은 캐릭터**다 — 설정에서 고른 하나. 말풍선마다
 * 다른 모양이 섞이면 켜 둔 방이 "부분부분만 가려진" 것처럼 보인다(2026-09-27 제보). 폭이
 * 고정이라 본문 길이도 새지 않는다. 본문은 투명하게라도 그리지 않는다 — 자리를 잡아 줄
 * 필요가 없으니 화면 버퍼에 올릴 이유가 없다.
 */
function HiddenContent({ mine }: { mine: boolean }) {
  const pattern = useVeilPatternStore((s) => s.pattern);
  return (
    <View style={styles.masticonRow} pointerEvents="none" testID="tap-to-reveal-masticon">
      <MasticonVeil id={pattern} mine={mine} cell={MASTICON_CELL} />
    </View>
  );
}

/**
 * 내용이 아예 없는 자리를 덮는 가림막 한 조각 — **잠긴 메시지**(K_author 회수 · 상대
 * 기기 꺼짐 · 자석 뗌)의 자리표시자.
 *
 * 잠긴 말풍선은 예전엔 자물쇠 아이콘 + `잠긴 메시지` 글자였다. 그런데 같은 방에서
 * '눌러서 보기' 로 가려진 말풍선은 2026-09-04 목업의 모자이크로 바뀌어서, 사용자
 * 눈에는 **가려진 말풍선이 두 가지 모양**으로 보였다 — 대화 중에는 모자이크, 상대가
 * 접속을 끊으면 갑자기 글자. 둘 다 "지금은 못 읽는다" 는 같은 뜻이므로 모양도 하나로
 * 묶는다.
 *
 * `TapToReveal` 과 달리 감쌀 내용이 없다(본문을 복호하지 못해 그릴 것 자체가 없다).
 * 모양은 가려진 말풍선과 같은 마스티콘 5마리 고정 줄이다 — 폭이 고정이라 **잠긴 메시지의
 * 길이가 새지 않는다.** 잠긴 것은 눌러서 보기를 꺼도 읽을 수 없으므로 늘 이 모양이다.
 */
export function VeilBlock({ mine, testID }: { mine: boolean; testID?: string }) {
  const t = useT();
  const pattern = useVeilPatternStore((s) => s.pattern);
  return (
    <View
      // 가려진 말풍선과 같은 마스티콘 줄 — 잠긴 것과 가려진 것이 같은 모양이어야 한다.
      style={styles.masticonRow}
      // 무늬만으로는 스크린 리더가 읽을 것이 없다 — 뜻은 라벨이 대신 전한다.
      accessibilityRole="image"
      accessibilityLabel={t('Locked message', '잠긴 메시지')}
      testID={testID}
    >
      <MasticonVeil id={pattern} mine={mine} cell={MASTICON_CELL} />
    </View>
  );
}

/**
 * 설정의 '가려지는 메시지 디자인' 시트가 쓰는 미리보기 — 고를 캐릭터를 직접 받는다
 * (스토어가 아니라). 미리보기 칸(46×28)에는 40pt 가 안 들어가서 칸 0.5pt(한 마리 20pt)로
 * 줄여 그린다.
 */
export function VeilPreview({ id }: { id: MasticonId }) {
  // 고를 캐릭터를 보여주는 자리라 내 것 색(캐릭터 색)으로 그린다.
  return <MasticonVeil id={id} mine cell={0.5} />;
}

/**
 * 마스티콘 무늬 — 한 마리(정사각형)를 가로로 반복하고, 세로로는 가운데 한 줄만 그린다.
 * 한 줄 높이가 곧 한 마리 높이라 말풍선 자리(`masticonRow`)에서는 딱 맞고, 더 높은
 * 칸에서는 위아래가 빈다(반쪽 캐릭터가 생기지 않게).
 *
 * ## 색
 *
 * 줄은 말풍선 **없이** 검은 배경에 바로 놓인다. 내 것은 고른 캐릭터의 시안 색
 * ({@link MASTICON_COLOR}), 상대 것은 캐릭터와 상관없이 **회색 고정**(`onDarkMuted`)이다 —
 * 상대 말풍선 색(#232321)은 검정 위에서 거의 안 보여서 흐린 회색을 쓴다.
 * (2026-10-02 에 상대도 캐릭터 색 ↔ 회색을 몇 번 오갔고, 최종 결정은 회색 고정.)
 *
 * ## 왜 SVG `Pattern` 인가
 *
 * View 로 칸을 깔려면 덮을 영역의 폭을 알아야 하고, 그건 `onLayout` 측정 → 리렌더
 * 한 박자를 뜻한다. 가려야 할 말풍선이 **한 프레임이라도 무늬 없이** 지나가는 건 이
 * 기능에서 그냥 버그다. `patternUnits="userSpaceOnUse"` 는 크기를 몰라도 된다.
 *
 * 패턴 `id` 는 캐릭터 × 모습 번호 × 칸 크기 × mine/theirs 로 고정한다. 여러 말풍선이 같은 id 를 동시에
 * 쓰지만 정의가 **완전히 같아서** 어느 쪽이 이겨도 결과가 같다 — 인스턴스마다 새 id 를
 * 만들면 리렌더마다 defs 가 갈려 안드로이드에서 무늬가 깜빡인다.
 *
 * 그림은 본문과 무관한 고정 그림이다 — 평문에서 무늬를 만들면(글자를 뭉개는 식) 원문이
 * 화면 버퍼에 올라가서 이 기능이 막으려는 바로 그것이 된다.
 */
function MasticonVeil({
  id: masticon,
  mine,
  cell,
}: {
  id: MasticonId;
  mine: boolean;
  cell: number;
}) {
  const frame = useMasticonFrame(masticon);
  const size = MASTICON_GRID * cell;
  const id = `tap-veil-${masticon}-${frame}-${cell}-${mine ? 'mine' : 'theirs'}`;
  return (
    <Svg style={[styles.masticonBand, { marginTop: -size / 2 }]} width="100%" height={size}>
      <Defs>
        <Pattern id={id} patternUnits="userSpaceOnUse" width={size} height={size} x={0} y={0}>
          <G scale={cell}>
            <Path
              d={MASTICON_FRAME_PATHS[masticon][frame]}
              fill={mine ? MASTICON_COLOR[masticon] : redesignColors.onDarkMuted}
            />
          </G>
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/** 가려진(또는 잠긴) 말풍선의 style 에 덧붙인다 — 마스티콘 줄이 말풍선 자리를 대신한다. */
export const BARE_VEIL_BUBBLE = {
  backgroundColor: 'transparent',
  paddingHorizontal: 0,
  paddingVertical: 0,
} as const;

const styles = StyleSheet.create({
  cornerInset: { paddingRight: 36, minHeight: 40 },
  /** 사진 위에서도 보이게 어두운 바탕을 깐다 — 왼쪽 아래는 파일 정보 칩, 가운데는 재생 버튼 자리다. */
  cornerHide: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  /** 마스티콘 5마리 고정 줄 = 말풍선 자리. 세로 40pt 고정(한 줄 말풍선 38.4 와 거의 같다). */
  masticonRow: { width: MASTICON_SIZE * MASTICON_COUNT, height: MASTICON_SIZE },
  /** 마스티콘 한 줄 띠 — 상자 높이와 상관없이 세로 가운데. */
  masticonBand: { position: 'absolute', left: 0, right: 0, top: '50%' },
});
