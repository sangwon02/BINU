import { useRef, type RefObject } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';

import { BottomSheetModal } from '@/components/bottom-sheet-modal';

import { LucideIcon, type LucideIconName } from '@/components/icons/lucide-icon';
import { UI_ICON_NAMES, UiIcon, type UiIconName } from '@/components/icons/ui-icons';
import type { ChatRow } from '@/features/chats/chats-model';
import { PreviewBubble } from '@/features/chats/components/chat-preview-bubble';
import type { MediaAlbumGridMember } from '@/features/chats/components/media-album-grid';
import { useRoomPolicy } from '@/features/chats/use-room-policy';
import { PixelAvatar } from '@/features/friends/components/friend-row';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignSurfaces, redesignType } from '@/theme/redesign';
import { dsSheet } from '@/theme/design-system';

export interface PreviewMessage {
  messageId: string;
  senderId: string;
  /** 사람이 읽는 한 줄 — 풀 수 없거나 보호된 메시지는 말풍선에 이 문구만 그린다. */
  bodyText: string;
  /** 저장된 본문 — 말풍선이 대화방처럼 그릴 재료. 없으면(보호 글) `bodyText` 만 그린다. */
  raw?: string | null;
  /** 사진 묶음이면 묶음 전체. 메시지는 장마다 따로지만 한 말풍선으로 그린다. */
  albumMembers?: MediaAlbumGridMember[];
  timeLabel: string;
  mine: boolean;
}

/**
 * 본문을 가리는 이유. **문장이 아니라 코드**다 — 목업이 두 경우에 서로 다른 아이콘·
 * 제목·부제를 붙였고(비밀방만 라임), 문구는 아래 {@link PREVIEW_NOTICE} 가 든다.
 */
export const PREVIEW_HIDDEN_REASON = { secret: 'secret', locked: 'locked' } as const;
export type PreviewHiddenReason =
  (typeof PREVIEW_HIDDEN_REASON)[keyof typeof PREVIEW_HIDDEN_REASON];

export type PreviewState =
  | { kind: 'loading' }
  | { kind: 'ready'; messages: PreviewMessage[] }
  /** 로컬 대화를 읽다 실패 — "없음" 과 **다른 상태**다(목업 Edge Case). */
  | { kind: 'error' }
  /** 본문을 보여주지 않는 방 — 왜 안 보이는지를 사용자에게 그대로 말한다. */
  | { kind: 'hidden'; reason: PreviewHiddenReason }
  | { kind: 'empty' };

/**
 * 시트 상단에 **고정**되는 상대 정보. 1:1 은 상대 프로필, 그룹은 방 제목 + 인원수다.
 * 값은 화면이 아니라 {@link usePreviewPeer} 가 친구 캐시에서 만든다.
 */
export interface PreviewPeer {
  /** 큰 글씨 — 1:1 은 상대 이름, 그룹은 방 제목. */
  name: string;
  /** `@핸들`. `@` 없이 넘긴다 — 붙이는 건 이 화면 몫이다. */
  handle?: string | null;
  /** 상태메시지. 없으면 그 줄을 아예 안 그린다(친구 목록 행과 같은 규칙). */
  status?: string | null;
  /** handle 대신 붙는 보조 문구 — 그룹의 "N명". */
  note?: string | null;
  imageUri?: string | null;
  online?: boolean;
}

export interface ChatPreviewSheetProps {
  row: ChatRow | null;
  state: PreviewState;
  pinned: boolean;
  peer: PreviewPeer | null;
  /** 상대 메시지 묶음 위에 붙는 이름 — 그룹에서 누가 썼는지 가른다. 없으면 senderId. */
  resolveSenderName?: (senderId: string) => string;
  /** 상대 메시지 묶음 앞의 프사. 없으면 기본 프로필. */
  resolveSenderAvatar?: (senderId: string) => string | null;
  onClose: () => void;
  onOpen: () => void;
  onTogglePin: () => void;
}

/**
 * 목록에서 방을 **길게 눌렀을 때** 뜨는 미리보기 — 2026-08 목업 적용본.
 *
 * ## 무엇을 위한 화면인가
 *
 * "이 방 지금 뭐 왔지?" 를 **방에 들어가지 않고** 확인하는 자리다. 그래서 두 가지를
 * 지킨다:
 *   - 읽음 처리를 하지 않는다. 미리보기로 안읽음이 사라지면 "안 봤는데 봤다고 표시"
 *     가 되고, 상대 화면의 안읽은 숫자도 같이 잘못 내려간다.
 *   - 비밀방·잠긴 방은 **본문을 그리지 않는다**. 그 방들은 모듈 게이트나 비밀번호를
 *     통과해야 열람할 수 있는데, 미리보기가 그걸 우회하면 보호가 무의미해진다.
 *     대신 왜 가려졌는지 한 줄로 말해 준다.
 *
 * ## 목업이 정한 것 (스펙 그대로)
 *
 * - 시트 최대 높이 **600**. 대화가 그보다 짧으면 시트도 그만큼만 올라온다(콘텐츠
 *   높이 반응형), 넘치면 **메시지 영역 안에서만** 스크롤한다 — 그래서 높이 제한은
 *   시트에 걸고, 메시지 영역만 `flexShrink` 로 양보한다. 헤더와 액션은 안 줄어든다.
 * - 상단 상대 프로필 카드는 **고정** — 스크롤과 함께 밀려 올라가지 않는다.
 * - 최신 메시지가 **아래**다. 대화가 짧아도 위로 뜨지 않고 바닥에 붙는다
 *   (`justifyContent: flex-end`), 넘치면 열자마자 맨 아래로 보낸다.
 * - 액션은 **Pin / Open This Chat 둘뿐**이다. 예전에 있던 [나가기] 는 여기서 뺐다 —
 *   목록 행 스와이프에 그대로 남아 있어서(`SwipeableChatRow`) 기능이 사라지지 않는다.
 * - 닫는 길 셋: 드래그 핸들을 아래로 스와이프 · 시트 밖(백드롭) 탭 · 액션 실행.
 *
 * ⚠️ 제스처를 `GestureHandlerRootView` 로 한 번 더 감싸는 이유는 RN `Modal` 이 별도
 * 뷰 계층이라 앱 루트의 root view 가 닿지 않기 때문이다(`media-preview-viewer` 와 같다).
 */
export function ChatPreviewSheet({
  row,
  state,
  pinned,
  peer,
  resolveSenderName,
  resolveSenderAvatar,
  onClose,
  onOpen,
  onTogglePin,
}: ChatPreviewSheetProps) {
  const scrollRef = useRef<ScrollView>(null);
  const t = useT();

  if (row === null) return null;

  // 등장 · 퇴장 · 드래그는 공용 껍데기(모듈 연결 시트와 같은 움직임).
  return (
    <BottomSheetModal
      onClose={onClose}
      sheetWrapStyle={styles.sheet}
      closeLabel={t('Close preview', '미리보기 닫기')}
    >
      {({ close, pan }) => (
        <View testID="chat-preview-sheet" style={styles.sheetInner}>
          <GestureDetector gesture={pan}>
            <View style={styles.handleArea} collapsable={false} testID="chat-preview-handle">
              <View style={styles.handle} />
            </View>
          </GestureDetector>

          <PeerCard peer={peer} fallbackName={row.title} />

          <View style={styles.body} testID="chat-preview-body">
            <PreviewBody
              state={state}
              scrollRef={scrollRef}
              roomId={row.id}
              resolveSenderName={resolveSenderName}
              resolveSenderAvatar={resolveSenderAvatar}
            />
          </View>

          <View style={styles.actions}>
            <Pressable
              testID="chat-preview-pin"
              accessibilityRole="button"
              accessibilityLabel={pinned ? t('Unpin', '고정 해제') : t('Pin', '고정')}
              // 내려간 뒤 고정을 바꾼다 — 부모가 아직 이 행을 읽어야 해서 onClose 보다 먼저.
              onPress={() => close(onTogglePin)}
              style={[styles.action, styles.actionSecondary]}
            >
              <Text style={styles.actionSecondaryText}>
                {pinned ? t('Unpin', '고정 해제') : t('Pin', '고정')}
              </Text>
            </Pressable>
            <Pressable
              testID="chat-preview-open"
              accessibilityRole="button"
              accessibilityLabel={t('Open This Chat', '대화 열기')}
              // 방으로 옮겨 가는 동작은 기다리지 않는다 — 새 화면 전환이 시트를 덮는다.
              onPress={onOpen}
              style={[styles.action, styles.actionPrimary]}
            >
              <Text style={styles.actionPrimaryText}>{t('Open This Chat', '대화 열기')}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </BottomSheetModal>
  );
}

/** 고정 헤더 — 목업의 상대 프로필 카드(아바타 · 이름 · @핸들 · 상태메시지). */
function PeerCard({ peer, fallbackName }: { peer: PreviewPeer | null; fallbackName: string }) {
  const name = peer?.name || fallbackName;
  const second = peer?.handle ? `@${peer.handle}` : (peer?.note ?? '');
  return (
    <View style={styles.peerCard} testID="chat-preview-peer">
      <PixelAvatar
        imageUri={peer?.imageUri ?? null}
        online={peer?.online === true}
        size={44}
        // 카드 바탕(raised) 위라 배지 홈도 그 색이어야 틈으로 보인다.
        ringColor={redesignSurfaces.raised}
      />
      <View style={styles.peerText}>
        <View style={styles.peerNameRow}>
          <Text style={styles.peerName} numberOfLines={1}>
            {name}
          </Text>
          {second === '' ? null : (
            <Text style={styles.peerHandle} numberOfLines={1}>
              {second}
            </Text>
          )}
        </View>
        {peer?.status ? (
          <Text style={styles.peerStatus} numberOfLines={1}>
            {peer.status}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * 연속으로 같은 사람이 보낸 메시지를 한 덩어리로 묶는다.
 *
 * 목업이 그렇게 그려져 있다 — 상대 이름·아바타는 덩어리의 **처음에 한 번**, 시각은
 * 덩어리의 **마지막에 한 번**만 붙는다. 한 줄마다 이름과 시각을 반복하면 세 줄짜리
 * 대화가 아홉 줄처럼 보인다.
 */
export interface PreviewGroup {
  key: string;
  mine: boolean;
  senderId: string;
  messages: PreviewMessage[];
}

export function groupPreviewMessages(messages: readonly PreviewMessage[]): PreviewGroup[] {
  const groups: PreviewGroup[] = [];
  for (const message of messages) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.mine === message.mine && last.senderId === message.senderId) {
      last.messages.push(message);
      continue;
    }
    groups.push({
      key: message.messageId,
      mine: message.mine,
      senderId: message.senderId,
      messages: [message],
    });
  }
  return groups;
}

/**
 * 본문이 없는 다섯 경우(목업 Edge Case)의 문구 표.
 *
 * 로딩 · 실패 · 대화 없음 · 비밀번호 방 · 비밀방 — 전부 **아이콘 + 제목 + 한 줄 설명**
 * 이라는 같은 틀을 쓴다. 예전에는 로딩과 "대화 없음" 이 그냥 회색 한 줄이었고 가림은
 * 🔒 이모지였는데, 이모지는 기기마다 글리프가 달라 검정+라임 톤에서 혼자 튄다.
 *
 * ⚠️ 비밀방만 라임(`accent`)이다. 이 시트에서 라임은 "지금 쓸 수 있다" 가 아니라
 * 목록의 자물쇠 표식과 같은 뜻 — **이 방은 비밀방이다** — 으로 쓴다(행 표식도 비밀방만
 * 라임이고 고정·잠금은 무채색이다). 나머지 넷은 상태 안내라 무채색이다.
 *
 * 문구가 영어인 것은 목업이 그렇게 찍혀 있어서다(친구 탭 · 프로필 리디자인과 같은 규칙).
 */
interface PreviewNoticeCopy {
  /** 아이콘 이름. 집 세트(`UiIcon`)에 있으면 그걸, 없으면 lucide 보충 세트를 쓴다. */
  icon?: UiIconName | LucideIconName;
  /** 로딩만 아이콘 대신 도는 스피너다 — 정지된 그림은 "멈췄다" 로 읽힌다. */
  spinner?: boolean;
  /** 제목은 Michroma 라 영어 그대로 둔다(한글 글리프 없음). */
  title: string;
  body: string;
  /** 표시 언어가 한국어일 때의 본문. */
  bodyKo: string;
  accent?: boolean;
}

export const PREVIEW_NOTICE = {
  loading: {
    spinner: true,
    title: 'Loading messages…',
    body: 'Please wait while we load this conversation',
    bodyKo: '대화를 불러오는 동안 잠시 기다려 주세요',
  },
  error: {
    icon: 'alertTriangle',
    title: 'Unable to load messages',
    body: 'Check your connection and try again',
    bodyKo: '연결 상태를 확인하고 다시 시도해 주세요',
  },
  empty: {
    icon: 'messageCircleOff',
    title: 'No messages yet',
    body: 'No messages have been exchanged in this chat',
    bodyKo: '이 대화에서 주고받은 메시지가 없어요',
  },
  [PREVIEW_HIDDEN_REASON.locked]: {
    icon: 'lock',
    title: 'Password-protected',
    body: 'Enter the password to view messages',
    bodyKo: '비밀번호를 입력해야 메시지를 볼 수 있어요',
  },
  [PREVIEW_HIDDEN_REASON.secret]: {
    icon: 'shieldAlert',
    title: 'Secret Chat',
    body: "Secret chats don't support previews",
    bodyKo: '비밀 대화는 미리보기를 지원하지 않아요',
    accent: true,
  },
} as const satisfies Record<string, PreviewNoticeCopy>;

/** 아이콘 이름이 어느 세트 것인지는 런타임에 가른다(`ActionSheet` 와 같은 규칙). */
const isUiIconName = (icon: string): icon is UiIconName =>
  (UI_ICON_NAMES as readonly string[]).includes(icon);

function PreviewNotice({ notice, testID }: { notice: PreviewNoticeCopy; testID: string }) {
  const tint = notice.accent ? redesignColors.onDarkAccent : redesignColors.onDarkSecondary;
  const t = useT();
  return (
    <View style={styles.noticeBox} testID={testID}>
      {notice.spinner ? (
        <ActivityIndicator color={tint} testID="chat-preview-spinner" />
      ) : notice.icon === undefined ? null : isUiIconName(notice.icon) ? (
        <UiIcon name={notice.icon} size={NOTICE_ICON} color={tint} />
      ) : (
        <LucideIcon name={notice.icon} size={NOTICE_ICON} color={tint} />
      )}
      <Text
        style={[styles.noticeTitle, notice.accent ? styles.noticeAccent : null]}
        numberOfLines={2}
      >
        {notice.title}
      </Text>
      <Text style={[styles.noticeBody, notice.accent ? styles.noticeAccent : null]}>
        {t(notice.body, notice.bodyKo)}
      </Text>
    </View>
  );
}

function PreviewBody({
  state,
  scrollRef,
  roomId,
  resolveSenderName,
  resolveSenderAvatar,
}: {
  state: PreviewState;
  scrollRef: RefObject<ScrollView | null>;
  roomId: string;
  resolveSenderName: ChatPreviewSheetProps['resolveSenderName'];
  resolveSenderAvatar: ChatPreviewSheetProps['resolveSenderAvatar'];
}) {
  if (state.kind === 'loading') {
    return <PreviewNotice notice={PREVIEW_NOTICE.loading} testID="chat-preview-loading" />;
  }
  if (state.kind === 'error') {
    return <PreviewNotice notice={PREVIEW_NOTICE.error} testID="chat-preview-error" />;
  }
  if (state.kind === 'hidden') {
    return <PreviewNotice notice={PREVIEW_NOTICE[state.reason]} testID="chat-preview-hidden" />;
  }
  if (state.kind === 'empty' || state.messages.length === 0) {
    return <PreviewNotice notice={PREVIEW_NOTICE.empty} testID="chat-preview-empty" />;
  }

  return (
    <PreviewMessages
      messages={state.messages}
      scrollRef={scrollRef}
      roomId={roomId}
      resolveSenderName={resolveSenderName}
      resolveSenderAvatar={resolveSenderAvatar}
    />
  );
}

/** 대화 내용 — 방 정책(눌러서 보기)을 읽어야 해서 안내 상태와 나눴다. */
function PreviewMessages({
  messages,
  scrollRef,
  roomId,
  resolveSenderName,
  resolveSenderAvatar,
}: {
  messages: PreviewMessage[];
  scrollRef: RefObject<ScrollView | null>;
  roomId: string;
  resolveSenderName: ChatPreviewSheetProps['resolveSenderName'];
  resolveSenderAvatar: ChatPreviewSheetProps['resolveSenderAvatar'];
}) {
  const policy = useRoomPolicy(roomId);
  const groups = groupPreviewMessages(messages);

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      // 최신이 아래다 — 넘치는 대화는 열자마자 맨 아래(가장 최근)를 보여준다.
      onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
    >
      {groups.map((group) => (
        <View key={group.key} style={styles.group}>
          {group.mine ? null : (
            <View style={styles.senderRow}>
              <PixelAvatar
                imageUri={resolveSenderAvatar?.(group.senderId) ?? null}
                online
                size={SENDER_AVATAR}
                ringColor={redesignColors.surface}
              />
              <Text style={styles.senderName} numberOfLines={1}>
                {resolveSenderName?.(group.senderId) ?? group.senderId}
              </Text>
            </View>
          )}
          {group.messages.map((message, index) => {
            const last = index === group.messages.length - 1;
            return (
              <View
                key={message.messageId}
                style={[styles.line, group.mine ? styles.lineMine : styles.lineTheirs]}
              >
                {/* 시각은 덩어리 끝에 한 번. 내 쪽은 말풍선 **왼쪽**, 상대 쪽은
                 **오른쪽** — 항상 화면 안쪽이라 글자가 가장자리에 몰리지 않는다. */}
                {group.mine && last ? <Text style={styles.time}>{message.timeLabel}</Text> : null}
                <View style={styles.bubbleColumn}>
                  <PreviewBubble
                    message={message}
                    veiled={policy.tapToRevealEnabled}
                    blockDownload={policy.blockDownload}
                    resolveName={(id) => resolveSenderName?.(id) ?? id}
                  />
                </View>
                {!group.mine && last ? <Text style={styles.time}>{message.timeLabel}</Text> : null}
              </View>
            );
          })}
        </View>
      ))}
    </ScrollView>
  );
}

/** 스펙 실측 — 미리보기가 붙은 시트의 최대 높이. */
const SHEET_MAX_HEIGHT = 600;
/** Edge Case 안내의 아이콘 크기. 목업 실측 ≈28pt. */
const NOTICE_ICON = 28;
/** 상대 메시지 묶음 앞의 작은 아바타. 목업 실측 ≈23pt. */
const SENDER_AVATAR = 22;

/**
 * 색은 전부 `@/theme/redesign` 토큰이다. 이 시트는 리디자인된 홈 목록 **위에**
 * 겹쳐 뜨므로 레거시 `palette.binuLime`(#D6FE51)을 여기 쓰면 한 화면에 두 라임
 * (#D6FE51 vs #D8F859)이 동시에 보인다 — chats-home-view 가 이관하며 없앤 상태다.
 */
const styles = StyleSheet.create({
  // 높이 제한은 **시트 래퍼에** 건다(공용 껍데기의 `sheetWrapStyle`). 안쪽 메시지 영역만
  // 줄어들도록(flexShrink) 두면 대화가 짧을 때 시트가 콘텐츠 높이로 붙고, 길면 600 에서 멈춘다.
  sheet: { maxHeight: SHEET_MAX_HEIGHT },
  // 바탕 · 둥근 모서리는 안쪽(드래그로 움직이는 층)에 — 래퍼에 두면 끌 때 내용만 내려가고
  // 바탕은 제자리에 남는다.
  sheetInner: {
    flexShrink: 1,
    paddingHorizontal: 16,
    // 4 + 그랩 면적 위 8 = 손잡이까지 12 (Figma 2419:6975 위 안쪽).
    paddingTop: 4,
    paddingBottom: 24,
    backgroundColor: dsSheet.background,
    borderTopLeftRadius: dsSheet.topRadius,
    borderTopRightRadius: dsSheet.topRadius,
  },
  // 핸들은 **잡는 자리**라 손가락만 한 여백을 둔다 — 4pt 선만 노리게 하면 못 잡는다.
  handleArea: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 8 },
  handle: {
    ...dsSheet.handle,
  },

  peerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 8,
    padding: 12,
    borderRadius: 8,
    backgroundColor: redesignSurfaces.raised,
  },
  peerText: { flex: 1, gap: 3 },
  peerNameRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  // 이름만 줄어든다 — 핸들이 같이 눌리면 `@verylo…` 로 잘린다(친구 행과 같은 규칙).
  peerName: {
    color: redesignColors.onDarkPrimary,
    fontSize: 17,
    fontFamily: fontFamily.bold,
    flexShrink: 1,
  },
  peerHandle: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
    flexShrink: 0,
  },
  peerStatus: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
  },

  // 이 영역만 양보한다 — 헤더와 액션은 600 안에서도 절대 안 줄어든다.
  body: { flexShrink: 1, marginTop: 16, justifyContent: 'center' },
  scroll: { flexGrow: 0 },
  // 대화가 짧으면 위로 뜨지 않고 바닥에 붙는다(스펙: 최신 메시지 기준 하단부터).
  scrollContent: { flexGrow: 1, justifyContent: 'flex-end', paddingVertical: 4 },
  // 다섯 Edge Case 가 **같은 틀**을 쓴다 — 아이콘 → 제목 → 한 줄 설명, 가운데 정렬.
  // 높이를 하나로 맞춰 두면 상태가 바뀌어도 시트가 들쭉날쭉 커졌다 작아지지 않는다.
  noticeBox: { alignItems: 'center', gap: 10, paddingVertical: 28, paddingHorizontal: 8 },
  // 제목은 이 앱의 오버레이 제목과 같은 Michroma다. 크기만 작다 — 이 자리는 창 제목이
  // 아니라 본문 안의 안내라서 20(OVERLAY_TITLE_SIZE)이면 시트를 다 먹는다.
  noticeTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.display,
    textAlign: 'center',
  },
  noticeBody: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  // 비밀방만 제목·설명이 같이 라임이다(위 PREVIEW_NOTICE 주석 참조).
  noticeAccent: { color: redesignColors.onDarkAccent },

  group: { marginTop: 14 },
  senderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  senderName: {
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.regular,
    flexShrink: 1,
  },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 6 },
  lineMine: { justifyContent: 'flex-end' },
  lineTheirs: { justifyContent: 'flex-start', paddingLeft: SENDER_AVATAR + 8 },
  // 시각이 옆에 붙어도 말풍선이 시트 밖으로 밀리지 않게 줄어든다.
  bubbleColumn: { maxWidth: '78%', flexShrink: 1 },
  time: { color: redesignColors.onDarkSecondary, fontSize: 11, fontFamily: fontFamily.regular },

  actions: { flexDirection: 'row', gap: 10, marginTop: 20 },
  // 목업 실측 비율 1 : 1.9 — 주행동(Open This Chat)이 눈에 먼저 들어와야 한다.
  action: { height: 52, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  actionSecondary: { flex: 1, backgroundColor: redesignSurfaces.raised },
  actionPrimary: { flex: 2, backgroundColor: redesignColors.lime },
  actionSecondaryText: { ...redesignType.label, color: redesignColors.onDarkPrimary },
  actionPrimaryText: { ...redesignType.label, color: redesignColors.onLimeHeadline },
});
