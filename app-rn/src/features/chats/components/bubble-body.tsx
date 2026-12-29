import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import type { StyleProp, TextStyle } from 'react-native';
import { Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { translate, useT } from '@/features/i18n/language-store';
import { useTranslatedText } from '@/features/translate/use-translated-text';

import { parseBubblePayload, type SecretShortcutCardPayload } from '../chat-card';
import { findLinks } from '../link-util';

import {
  ContactCardContent,
  FriendCardContent,
  SecretShortcutCardContent,
} from './card-bubble-content';
import { dsColor } from '@/theme/design-system';

/**
 * 버블 본문 — 카드 sentinel 이면 카드로, 아니면 그냥 텍스트로 그린다.
 *
 * 연락처 · 친구 공유 · 비밀채팅 바로가기는 본문 안의 sentinel(`[[BINU_CONTACT]]` 등)로
 * 실려 다닌다. 파이프라인은 이걸 모르는 게 맞다 — 서버·암호화 계층에는 그냥 텍스트다.
 * 다만 **렌더 계층이 파싱하지 않으면** 사용자에게 `[[BINU_CONTACT]] name=...` 같은
 * 날것이 그대로 보인다. 라이브 스레드 4종이 정확히 그 상태였다(레거시 버블에만 파싱이
 * 있었다).
 *
 * 카드는 잠긴 메시지(K_author 부재)에서는 파싱하지 않는다 — 복호 못 한 자리표시자를
 * 카드로 오해할 여지를 없앤다. 호출부가 잠금 분기를 먼저 처리한다.
 */
/** 친구 카드 탭 기본 동작 — 상대 프로필 화면으로. 모든 스레드에서 같다. */
function defaultOpenFriendProfile(username: string): void {
  router.push({ pathname: '/friend/[friendId]', params: { friendId: username } });
}

export function BubbleBody({
  text,
  mine,
  textStyle,
  hidden = false,
  onReveal,
  onOpenSecretShortcut,
  onOpenFriendProfile,
  onLongPress,
  highlights,
  highlightStyle,
  onHighlightPress,
  linkify = false,
}: {
  text: string;
  mine: boolean;
  textStyle?: StyleProp<TextStyle>;
  /** 방 정책 "눌러서 보기" — 본문을 가리고 탭해야 보이게 한다. */
  hidden?: boolean;
  onReveal?: () => void;
  /**
   * 비밀채팅 바로가기 카드 탭. 안 넘기면 카드는 **그려지기만 하고 눌리지 않는다** —
   * 라이브 스레드가 정확히 그 상태였다(카드는 보이는데 눌러도 아무 일도 안 남).
   * 어느 방으로 갈지는 카드가 들고 있으므로 payload 를 그대로 넘긴다.
   */
  onOpenSecretShortcut?: (payload: SecretShortcutCardPayload) => void;
  /**
   * 친구 카드 탭 동작 **덮어쓰기**. 안 넘기면 기본 동작(상대 프로필로 이동)이 돈다.
   *
   * 예전엔 이 prop 이 없으면 카드가 **그려지기만 하고 눌리지 않았다.** 정상 1:1
   * 화면만 넘기고 있어서 일반 그룹 · 비밀 1:1 · 비밀 그룹 세 곳에서 프로필 카드를
   * 눌러도 아무 일도 일어나지 않았다 (2026-08-06 실기기).
   *
   * 화면마다 프롭을 꿰는 방식이 그 누락을 만들었다. 프로필 카드가 뜻하는 바
   * ("이 사람 프로필을 연다") 는 화면마다 다르지 않으므로 **기본 동작을 여기서
   * 갖는다** — 다음 화면이 또 빠뜨릴 자리를 없앤다.
   */
  onOpenFriendProfile?: (username: string) => void;
  /** 롱프레스 · 상위 액션시트 열기용. 카드 Pressable 도 · 이 이벤트 forward. */
  onLongPress?: () => void;
  /**
   * 글 안에서 강조할 자리(대화 속 약속의 날짜 · 시각 · 장소 — `appointment-parser`).
   * **일반 스레드만** 넘긴다. 카드 · 가린 본문에는 적용하지 않는다.
   */
  highlights?: readonly { start: number; end: number }[];
  /** 강조 글자 스타일 — 상대 말풍선은 라임 글자, 내 말풍선은 밑줄처럼 호출부가 고른다. */
  highlightStyle?: StyleProp<TextStyle>;
  /** 재생한 키워드 탭. 링크가 겹치면 기존 링크 동작을 우선한다. */
  onHighlightPress?: () => void;
  /**
   * 글 속 주소(`http(s)://` · `www.`)를 밑줄 링크로 — 누르면 확인 뒤 브라우저, 길게 누르면 복사.
   * **일반 스레드만** 켠다(비밀 채팅은 끈다).
   */
  linkify?: boolean;
}) {
  const t = useT();
  const payload = parseBubblePayload(text);
  // 방이 번역 모드면 번역문(일반 1:1 · 일반 그룹만 — `TranslateRoomContext`). 카드 · 가린 글은 옮기지 않는다.
  const translated = useTranslatedText(text, payload.kind === 'plain' && !hidden);
  if (payload.kind === 'friend') {
    const card = <FriendCardContent payload={payload} isMine={mine} />;
    const openProfile = onOpenFriendProfile ?? defaultOpenFriendProfile;
    return (
      <Pressable
        onPress={() => openProfile(payload.username)}
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t('Open profile', '프로필 열기')}
        testID="friend-card"
      >
        {card}
      </Pressable>
    );
  }
  if (payload.kind === 'contact') {
    const card = <ContactCardContent payload={payload} isMine={mine} />;
    const hasPhone =
      payload.phone !== null && payload.phone !== undefined && payload.phone.length > 0;
    if (!hasPhone && !onLongPress) return card;
    return (
      <Pressable
        onPress={
          hasPhone
            ? () => {
                void Linking.openURL(`tel:${payload.phone}`);
              }
            : undefined
        }
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t('Call', '전화 걸기')}
        testID="contact-card"
      >
        {card}
      </Pressable>
    );
  }
  if (payload.kind === 'secret_shortcut') {
    const card = <SecretShortcutCardContent isMine={mine} />;
    if (!onOpenSecretShortcut) return card;
    return (
      <Pressable
        onPress={() => onOpenSecretShortcut(payload)}
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t('Go to secret chat', '비밀채팅으로 이동')}
        testID="secret-shortcut-card"
      >
        {card}
      </Pressable>
    );
  }
  if (hidden) {
    // 가릴 때도 자리는 그대로 차지해야 버블 크기가 탭 전후로 튀지 않는다. 본문을
    // 투명하게 두고 그 위에 안내를 얹는다(레거시 message-bubble 과 같은 규율).
    return (
      <Pressable
        onPress={onReveal}
        accessibilityRole="button"
        accessibilityLabel={t('Tap to view', '눌러서 보기')}
      >
        <Text style={[textStyle, styles.hiddenText]}>{text}</Text>
        <View style={styles.revealHintBox} pointerEvents="none">
          <Text style={[styles.revealHint, mine ? styles.revealHintMine : styles.revealHintTheirs]}>
            {t('Tap to view', '눌러서 보기')}
          </Text>
        </View>
      </Pressable>
    );
  }
  const shown = translated ?? text;
  // 강조 자리(약속 · 모션 키워드)는 원문 기준 위치라 번역문에는 걸지 않는다.
  const marks = translated === null ? highlights : undefined;
  const links = linkify ? findLinks(shown) : [];
  if (links.length > 0 || (marks && marks.length > 0)) {
    return (
      <Text style={textStyle}>
        {segments(shown, marks ?? [], highlightStyle, links, onHighlightPress, onLongPress)}
      </Text>
    );
  }
  return <Text style={textStyle}>{shown}</Text>;
}

/**
 * 글 속 주소만 링크로 그린다 — 말풍선이 아닌 곳(댓글)에서 쓴다. {@link BubbleBody} 와 달리 카드로 읽지 않는다.
 * **일반 스레드에서만** 쓴다(`linkify` 와 같은 규칙).
 */
export function LinkedText({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  return <Text style={style}>{segments(text, [], undefined, findLinks(text))}</Text>;
}

/** 링크를 누르면 — 보안 메신저라 바로 열지 않고 주소를 보여 주고 묻는다(피싱 링크 실수 방지). */
function confirmOpenLink(url: string): void {
  Alert.alert(translate('Open this link?', '이 링크로 이동할까요?'), url, [
    { text: translate('Cancel', '취소'), style: 'cancel' },
    {
      text: translate('Open', '열기'),
      onPress: () => {
        void Linking.openURL(url).catch(() => {
          Alert.alert(translate("Couldn't open the link.", '링크를 열 수 없어요.'));
        });
      },
    },
  ]);
}

/** 링크를 길게 누르면 — 복사. 말풍선 길게 누르기(공감 · 삭제 메뉴)는 링크 밖을 누르면 된다. */
function linkMenu(url: string): void {
  Alert.alert(url, undefined, [
    {
      text: translate('Copy link', '링크 복사'),
      onPress: () => {
        void Clipboard.setStringAsync(url);
      },
    },
    { text: translate('Open', '열기'), onPress: () => confirmOpenLink(url) },
    { text: translate('Cancel', '취소'), style: 'cancel' },
  ]);
}

/**
 * 글을 조각으로 — 강조 자리(약속 날짜 · 장소)와 링크를 안쪽 Text 로 감싼다. 둘이 겹치면 링크가
 * 이긴다(누를 수 있어야 하니까). 강조 자리는 앞에서부터 겹치지 않는다고 본다(파서가 그렇게 준다).
 */
function segments(
  text: string,
  highlights: readonly { start: number; end: number }[],
  highlightStyle: StyleProp<TextStyle>,
  links: readonly { start: number; end: number; url: string }[],
  onHighlightPress?: () => void,
  onHighlightLongPress?: () => void,
) {
  type Span = { start: number; end: number; url?: string };
  const spans: Span[] = [...links];
  for (const h of highlights) {
    if (h.end > text.length || h.start >= h.end) continue;
    if (links.some((l) => h.start < l.end && l.start < h.end)) continue;
    spans.push({ start: h.start, end: h.end });
  }
  spans.sort((a, b) => a.start - b.start);
  const out = [];
  let cursor = 0;
  for (const [i, span] of spans.entries()) {
    if (span.start < cursor) continue;
    if (span.start > cursor) out.push(text.slice(cursor, span.start));
    const piece = text.slice(span.start, span.end);
    const url = span.url;
    out.push(
      url === undefined ? (
        <Text
          key={i}
          style={highlightStyle}
          {...(onHighlightPress && {
            onPress: onHighlightPress,
            onLongPress: onHighlightLongPress,
            delayLongPress: 280,
            accessibilityRole: 'button' as const,
            testID: 'bubble-motion-word',
          })}
        >
          {piece}
        </Text>
      ) : (
        <Text
          key={i}
          style={styles.link}
          onPress={() => confirmOpenLink(url)}
          onLongPress={() => linkMenu(url)}
          accessibilityRole="link"
          testID="bubble-link"
        >
          {piece}
        </Text>
      ),
    );
    cursor = span.end;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

const styles = StyleSheet.create({
  hiddenText: { opacity: 0 },
  // 글자색은 말풍선을 따른다(내 것 · 상대 것 색이 다르다) — 밑줄만 더한다.
  link: { textDecorationLine: 'underline' },
  /**
   * 안내 문구를 세로 가운데로 놓는 상자.
   *
   * ⚠️ 예전에는 Text 에 `textAlignVertical: 'center'` 를 줬는데 **그 속성은 안드로이드
   * 전용**이라 iOS 에서는 아무 효과가 없었다. 그래서 사진처럼 세로로 긴 말풍선을
   * 가리면 문구가 맨 위에 붙어, 빈 말풍선에 캡션만 얹힌 것처럼 보였다(2026-08-19 iOS).
   * flexbox 정렬은 두 플랫폼에서 같게 동작한다.
   *
   * ⚠️ `pointerEvents="none"` 는 **필수다.** 이 상자가 가려진 내용 위를 덮기 때문에,
   * 빼면 공개 탭을 이 View 가 삼켜서 "눌러도 아무 일도 안 나는" 상태가 된다.
   */
  revealHintBox: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  revealHint: { fontSize: 13, fontWeight: '600' },
  revealHintMine: { color: 'rgba(0,0,0,0.55)' },
  revealHintTheirs: { color: dsColor.neutral.n300 },
});
