/**
 * 답장 인용 UI — 말풍선 안의 인용 블록과, 입력창 위의 "답장 중" 바.
 *
 * 두 컴포넌트를 한 파일에 두는 이유: 인용 표시 규칙(작성자·스니펫·빈 본문 처리)이
 * 동일해야 하는데, 떨어뜨려 두면 한쪽만 고쳐져 어긋나기 쉽다.
 */

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { UiIcon } from '@/components/icons/ui-icons';
import { fontFamily } from '@/theme';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { isGameBody } from '@/features/games/game-body';
import { useT, type Translate } from '@/features/i18n/language-store';
import { isStickerBody } from '@/features/stickers/sticker-body';
import { redesignColors } from '@/theme/redesign';
import { useAuthStore } from '@/store/auth-store';

import { SEALED_SNIPPET } from '../normal-sealed-envelope';
import type { ReplyQuoteWire } from '../normal-reply-body-codec';
import { dsColor } from '@/theme/design-system';

/** 미디어처럼 본문이 없는 원본을 인용했을 때 보여줄 문구. */
function snippetLabel(snippet: string, t: Translate): string {
  const trimmed = snippet.trim();
  // 보호 글 인용은 표시 언어로(저장 사본은 한국어 고정 문구다).
  if (trimmed === SEALED_SNIPPET) return t('Hidden message', SEALED_SNIPPET);
  // 이모티콘 · 게임은 본문이 태그 + key=value 줄이라, 스니펫에 그 원문이 실려 온다
  // (`[[BINU_STICKER]] pack=pink…` 가 인용 줄에 그대로 보였다 — 2026-12-15).
  // 보내는 쪽(`quoteFromMessage`)은 바꾸지 않는다: 이미 오간 답장과 옛 앱 · PC 가 보낸
  // 답장도 같은 원문을 싣고 오니, 보여 줄 때 라벨로 바꿔야 모두 고쳐진다. 120자에서
  // 잘려 와도 태그는 맨 앞이라 판별된다.
  if (isStickerBody(trimmed)) return t('Sticker', '이모티콘');
  if (isGameBody(trimmed)) return t('Game', '게임');
  return trimmed.length > 0 ? trimmed : t('Media', '미디어');
}

/**
 * 인용 원작자 줄에 쓸 이름.
 *
 * ⚠️ **나 자신을 여기서 푼다** (2026-08-31). 1:1 스레드 네 곳이 인용 원작자가 나일 때
 * `authorLabel` 을 **일부러 undefined 로** 넘겼고("내 이름을 새로 조회하지 않는다"),
 * 그러면 아래 폴백이 `quote.senderId` — 서버 발급 난수 아이디 — 를 그대로 그렸다.
 * 상대가 내 말에 답장한 말풍선에서 특히 자주 보인다. 단톡 네 곳은 방 명부로 늘 라벨을
 * 넘겨서 이 구멍이 없었다 — 남은 고쳐지고 나만 난수로 남는 그 비대칭이다.
 *
 * 호출부에 프롭을 하나 더 꿰지 않고 여기서 푸는 이유는 `chat-bubble-avatar` 가 기본
 * 탭 동작을 자기 안에 둔 것과 같다: 화면마다 꿰면 **다음 화면이 또 빠뜨린다.**
 * 실제로 여덟 곳 중 네 곳이 빠뜨린 상태였다.
 *
 * 세션 스토어만 본다(`useMe()` 를 안 부른다) — 이 컴포넌트를 직접 렌더하는 테스트가
 * QueryClientProvider 없이 돌기 때문이다. 프롭으로 온 라벨이 언제나 우선이다.
 */
function useQuoteAuthorLabel(quote: ReplyQuoteWire, authorLabel?: string): string {
  const myUsername = useAuthStore((state) => state.username);
  const myNickname = useAuthStore((state) => state.nickname);
  if (authorLabel !== undefined) return authorLabel;
  if (quote.senderId !== '' && quote.senderId === myUsername) {
    return myNickname.trim() || quote.senderId;
  }
  return quote.senderId;
}

export interface ReplyQuoteBlockProps {
  quote: ReplyQuoteWire;
  /**
   * 인용 원작자의 **표시명**. 안 넘기면 {@link useQuoteAuthorLabel} 이 푼다 —
   * 원작자가 **나면 내 닉네임**, 그 외에는 `quote.senderId`(raw 계정 아이디)다.
   *
   * 인용 wire 에는 senderId 만 실린다 — 남의 닉네임 조인은 방을 아는 스레드 몫이라
   * 여기서 쿼리를 걸지 않는다(이 컴포넌트를 직접 렌더하는 테스트가
   * QueryClientProvider 없이 돈다). 상대 이름은 호출부가 넘겨야 한다.
   */
  authorLabel?: string;

  /** 말풍선 배경에 따라 대비를 맞춘다 (라임=내것 / 짙은회색=상대것). */
  mine: boolean;
  /** 누르면 원본 메시지로(스레드가 스크롤 · 강조). 안 주면 눌리지 않는다. */
  onPress?: (messageId: string) => void;
  /** 인용을 길게 눌러도 말풍선 메뉴가 열리게 — 인용이 누름을 가져가므로 넘겨받는다. */
  onLongPress?: () => void;
  /**
   * 원래 메시지가 지워졌거나 사라진 인용 (2026-10-31 · 흐름에 남긴 댓글 `orphanIds`). 인용에 실린
   * 글은 지운 메시지의 사본이라 보이지 않고 '원본 메시지를 찾을 수 없어요' 를 그린다. 갈 곳이 없으니
   * 눌리지도 않는다(`onPress` 를 무시한다 · 길게 누르면 말풍선 메뉴는 그대로 열린다).
   */
  missing?: boolean;
  /**
   * 인용한 원래 메시지가 지금 가려져 있다(모듈 보호 · 소급 가리기 포함 · 2026-11-03) — 저장된 인용 글 대신
   * '가려진 메시지' 를 보인다. 남의 줄의 인용 사본은 바꾸지 않고 그릴 때만 가린다.
   */
  veiled?: boolean;
}

/**
 * 말풍선 안에 붙는 인용 블록 — 2026-09-29 목업: "Reply to {이름}" · 원문 최대 2줄 ·
 * 그 아래 얇은 구분선, 그다음이 답장 본문이다. 예전의 왼쪽 강조 막대와 어두운 바탕은
 * 목업에 없어 걷어 냈다.
 */
export function ReplyQuoteBlock({
  quote,
  mine,
  authorLabel,
  onPress,
  onLongPress,
  missing = false,
  veiled = false,
}: ReplyQuoteBlockProps) {
  const t = useT();
  const label = useQuoteAuthorLabel(quote, authorLabel);
  // 내 말풍선 배경이 고른 마스티콘 색이라 글자도 그 배경에 맞춘다(파랑 위는 흰 글자).
  const myColors = useMyBubbleColors();
  const mineInk = { color: myColors.headline };
  const body = (
    <>
      <Text
        style={[
          styles.quoteAuthor,
          mine
            ? [styles.quoteAuthorMine, mineInk]
            : [styles.quoteAuthorTheirs, { color: myColors.background }],
        ]}
        numberOfLines={1}
      >
        Reply to {label}
      </Text>
      <Text
        style={[
          styles.quoteSnippet,
          mine ? [styles.quoteSnippetMine, mineInk] : styles.quoteSnippetTheirs,
        ]}
        numberOfLines={2}
        {...(missing && { testID: 'reply-quote-missing' })}
      >
        {missing
          ? t('Original message not found', '원본 메시지를 찾을 수 없어요')
          : snippetLabel(veiled ? SEALED_SNIPPET : quote.snippet, t)}
      </Text>
      <View
        testID="reply-quote-divider"
        style={[styles.quoteDivider, mine ? styles.quoteDividerMine : styles.quoteDividerTheirs]}
      />
    </>
  );
  if (!onPress || missing) {
    return (
      <View style={styles.quoteBlock} testID="reply-quote-block">
        {body}
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => onPress(quote.messageId)}
      {...(onLongPress && { onLongPress })}
      delayLongPress={280}
      accessibilityRole="button"
      accessibilityLabel={t('Go to the original message', '원본 메시지로 이동')}
      style={styles.quoteBlock}
      testID="reply-quote-block"
    >
      {body}
    </Pressable>
  );
}

export interface ReplyComposerBarProps {
  quote: ReplyQuoteWire;
  /**
   * 인용 원작자의 **표시명**. 안 넘기면 {@link useQuoteAuthorLabel} 이 푼다 —
   * 원작자가 **나면 내 닉네임**, 그 외에는 `quote.senderId`(raw 계정 아이디)다.
   *
   * 인용 wire 에는 senderId 만 실린다 — 남의 닉네임 조인은 방을 아는 스레드 몫이라
   * 여기서 쿼리를 걸지 않는다(이 컴포넌트를 직접 렌더하는 테스트가
   * QueryClientProvider 없이 돈다). 상대 이름은 호출부가 넘겨야 한다.
   */
  authorLabel?: string;

  onCancel: () => void;
}

/**
 * 입력창 위에 뜨는 "답장 중" 바 — 2026-09-29 목업: 어두운 띠 위에 라임 "Reply to {이름}" ·
 * 원문 한 줄 · 오른쪽 회색 ×. 취소하면 일반 전송으로 돌아간다.
 */
export function ReplyComposerBar({ quote, onCancel, authorLabel }: ReplyComposerBarProps) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const t = useT();
  const label = useQuoteAuthorLabel(quote, authorLabel);
  return (
    <View style={styles.composerBar} testID="reply-composer-bar">
      <View style={styles.composerText}>
        <Text style={[styles.composerAuthor, { color: mc.background }]} numberOfLines={1}>
          Reply to {label}
        </Text>
        <Text style={styles.composerSnippet} numberOfLines={1}>
          {snippetLabel(quote.snippet, t)}
        </Text>
      </View>
      <Pressable
        onPress={onCancel}
        accessibilityRole="button"
        accessibilityLabel={t('Cancel reply', '답장 취소')}
        testID="reply-cancel"
        hitSlop={10}
        style={styles.composerCancel}
      >
        <UiIcon name="x" size={20} color={redesignColors.onDarkMuted} />
      </Pressable>
    </View>
  );
}

/**
 * 2026-09-29 목업 실측(375pt 프레임). 인용 글자는 본문보다 작고(10–11), 라임 말풍선 위에서는
 * 어둡게 · 어두운 말풍선 위에서는 밝게 — 본문 색 규칙과 같다. 옛 라임(#C6E96B)과 그
 * 파생색을 다시 넣으면 같은 화면에 라임이 두 종류 생긴다.
 */
const styles = StyleSheet.create({
  quoteBlock: { marginBottom: 8 },
  quoteAuthor: { fontSize: 11, lineHeight: 14, fontFamily: fontFamily.regular },
  quoteAuthorMine: { color: redesignColors.onLimeHeadline },
  quoteAuthorTheirs: { color: redesignColors.onDarkAccent },
  quoteSnippet: { marginTop: 2, fontSize: 11, lineHeight: 15, fontFamily: fontFamily.regular },
  quoteSnippetMine: { color: redesignColors.onLimeHeadline },
  quoteSnippetTheirs: { color: dsColor.neutral.n200 },
  // 원문과 답장 사이의 가는 선. 라임 위 실측은 회색을 44% 얹은 색(#D1DF9B)이다.
  quoteDivider: { height: StyleSheet.hairlineWidth * 2, marginTop: 8 },
  quoteDividerMine: { backgroundColor: 'rgba(192,192,192,0.45)' },
  quoteDividerTheirs: { backgroundColor: 'rgba(255,255,255,0.15)' },

  // 목업: 화면 가로 꽉 찬 띠(#232321 = surface) · 좌우 여백은 아래 입력창과 같은 줄에 맞춘다.
  composerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: redesignColors.surface,
  },
  composerText: { flex: 1 },
  composerAuthor: {
    color: redesignColors.onDarkAccent,
    fontSize: 11,
    fontFamily: fontFamily.regular,
  },
  composerSnippet: {
    marginTop: 3,
    color: dsColor.neutral.n200,
    fontSize: 13,
    fontFamily: fontFamily.regular,
  },
  composerCancel: { padding: 2 },
});
