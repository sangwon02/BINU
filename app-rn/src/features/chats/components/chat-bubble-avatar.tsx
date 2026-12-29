import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { BUBBLE_AVATAR, BUBBLE_AVATAR_GAP } from '../bubble-metrics';
import { PixelAvatar } from '@/features/friends/components/friend-row';
import { useMasticonColor } from '@/features/chats/my-bubble-color';
import { useT } from '@/features/i18n/language-store';

const SIZE = BUBBLE_AVATAR;

/** 아바타 탭 기본 동작 — 그 사람 프로필 화면으로. 모든 스레드에서 같다. */
function defaultOpenProfile(userId: string): void {
  router.push({ pathname: '/friend/[friendId]', params: { friendId: userId } });
}

interface ChatBubbleAvatarProps {
  /** 아바타 축 식별자 — testID 와 프로필 열기에 쓴다. */
  senderId: string;
  /** 표시용 이름(닉네임). 접근성 라벨에 쓴다. 없으면 senderId. */
  senderLabel?: string | null;
  /** 절대 URL. null 이면 기본 프로필 마크 폴백. */
  avatarUri?: string | null;
  /**
   * 접속 중이면 배지가 라임, 아니면 회색이다. 스레드가 상대의 접속 상태를 모르면
   * 안 넘기면 된다 — 그때는 회색으로 그린다(자리는 남는다).
   */
  online?: boolean;
  /** 연속 메시지의 두 번째 이후 버블 — 자리만 차지하고 아무것도 안 그린다. */
  hidden?: boolean;
  /**
   * 탭 동작 재정의. 안 넘기면 **그 사람 프로필로 이동**이 기본이다 (아래 주석 참고)
   * — 누르면 아무 일도 안 일어나게 하려는 것이 아니라면 넘길 필요가 없다.
   */
  onPress?: (() => void) | undefined;
}

/**
 * 상대 메시지 왼쪽 아바타 (카톡식).
 *
 * 라이브 스레드 4종(일반 1:1 · 일반 그룹 · 비밀 1:1 · 비밀 그룹)이 각자 버블을 들고
 * 있어서, 아바타를 각 파일에 복붙하면 크기·간격·폴백 규칙이 금방 갈라진다. 한 곳에
 * 모아 두고 네 곳이 같은 것을 쓴다.
 *
 * `hidden` 은 렌더를 지우는 대신 **같은 폭의 빈 자리**를 남긴다 — 연속 메시지에서
 * 아바타를 그냥 빼면 버블들이 왼쪽으로 들쭉날쭉 밀린다.
 *
 * 사진이 없으면 이니셜이 아니라 **기본 프로필 마크**가 들어간다 (스펙 D "사진 업로드를
 * 안했을 경우 기본 프로필 이미지 사용"). 친구 목록·채팅 목록은 이미 이 마크를 쓰는데
 * 채팅방 버블만 이니셜이라, 같은 사람이 화면마다 다른 얼굴로 보였다.
 *
 * ## 2026-08-31: 그림 자체를 {@link PixelAvatar} 에 넘겼다
 *
 * 목업의 채팅방 아바타는 친구 목록의 것과 **같은 그림**이다 — 36pt 둥근 사각형에
 * 오른쪽 위 **사각 배지**(온라인 라임 · 오프라인 회색). 그런데 여기 구현은 32pt
 * **원**이었고 배지가 아예 없었다. 같은 사람이 목록에서는 배지 달린 사각, 방 안에서는
 * 민둥 원으로 보였다 — 이 파일 위 주석이 "화면마다 다른 얼굴" 을 막겠다고 적어 둔 바로
 * 그 문제가 모양 축에서 남아 있었던 것이다.
 *
 * 그래서 마크·폴백·배지·모서리 계산을 직접 들고 있지 않고 `PixelAvatar` 에 크기만
 * 넘긴다. (`features/chats` → `features/friends` 방향 import 는 `chat-preview-sheet`
 * 가 이미 같은 컴포넌트를 같은 방향으로 쓴다.)
 *
 * ⚠️ 배지는 **접속 상태를 색으로만** 말한다. `online` 을 안 넘기면 회색(오프라인)으로
 * 그려진다 — 자리를 비우지 않는 것이 `PixelAvatar` 의 규칙이라, "배지가 없다" 와
 * "오프라인이다" 가 헷갈리지 않는다.
 *
 * **탭하면 그 사람 프로필이 열린다 — 기본 동작을 여기서 갖는다.** 예전엔 `onPress` 를
 * 안 넘기면 그냥 안 눌리는 View 였고, 이 컴포넌트를 쓰는 라이브 스레드 4종이 **한 곳도**
 * 넘기지 않아서 아바타를 눌러도 아무 일이 없었다. 친구 카드가 정확히 같은 이유로 기본
 * 동작을 `bubble-body` 안에 뒀다 — 화면마다 프롭을 꿰면 다음 화면이 또 빠뜨린다.
 * "이 아바타를 누르면 이 사람 프로필" 은 스레드마다 다르지 않다.
 */
export function ChatBubbleAvatar({
  senderId,
  senderLabel,
  avatarUri,
  online = false,
  hidden = false,
  onPress,
}: ChatBubbleAvatarProps) {
  // 상대 온라인 배지 = 설정에서 고른 마스티콘 색(훅이라 이른 return 보다 위).
  const onlineColor = useMasticonColor();
  const t = useT();
  if (hidden) return <View style={styles.spacer} />;

  const label = senderLabel && senderLabel.length > 0 ? senderLabel : senderId;
  const body = (
    <PixelAvatar
      imageUri={avatarUri ?? null}
      online={online}
      onlineColor={onlineColor}
      size={SIZE}
    />
  );

  // senderId 가 비면 열 프로필이 없다(시스템 알림처럼 사람이 아닌 발신) — 그때만
  // 안 눌리는 View 로 남긴다. 누르면 빈 프로필 화면이 열리는 편이 더 나쁘다.
  const open = onPress ?? (senderId.length > 0 ? () => defaultOpenProfile(senderId) : undefined);

  if (!open) {
    return (
      <View style={styles.wrap} testID={`chat-avatar-${senderId}`}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={t(`${label}'s profile`, `${label} 프로필`)}
      style={styles.wrap}
      testID={`chat-avatar-${senderId}`}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // ⚠️ `alignSelf: 'flex-start'` — 행은 `alignItems: 'flex-end'` 라 시각 열이 말풍선
  // 바닥에 붙는데, 아바타까지 바닥에 붙으면 위에 있는 보낸이 이름과 눈이 안 맞는다.
  // 목업은 아바타 윗변이 이름 윗변과 같은 높이다(실측 293 vs 297).
  wrap: { alignSelf: 'flex-start', marginRight: BUBBLE_AVATAR_GAP },
  spacer: { width: SIZE, marginRight: BUBBLE_AVATAR_GAP },
});
