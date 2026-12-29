/**
 * 파일 모아보기 — 이 방에서 내가 보내거나 받은 사진 · 동영상 · 파일을 한곳에서 본다.
 *
 * ## 어디서 열리나
 *
 * 채팅 설정 시트의 "파일 모아보기" 줄(`ConversationSettingsSheet` · `onOpenFiles`). 화면(route)이
 * 아니라 **스레드 안의 모달**이다 — 비밀방 내용은 `SecretModuleGate` 안에서만 보여야 하는데, 별도
 * 화면으로 빼면 그 관문 밖으로 나간다. 스레드가 내려가면(관문이 닫히면) 이 모달도 함께 사라진다.
 *
 * ## 목록과 뷰어 — 플랫폼마다 다르게 띄운다
 *
 * 뷰어(`MediaPreviewOverlay` · `DrmViewerModal` · `SecretMediaModal` · 큰 동영상)는 각자 RN `Modal`
 * 을 갖는다. 두 플랫폼의 제약이 정반대라 한 가지 방식으로는 둘 다 지킬 수 없다.
 *
 * - **Android** — 목록 모달 **안에** 뷰어를 띄우면 모달 안 모달이 되어 뒤로가기가 바깥 것(목록)부터
 *   닫는다. 그래서 파일을 열면 목록을 내리고 뷰어만 띄우며, 뷰어를 닫으면 목록을 다시 띄운다.
 *   Android 의 Modal 은 Dialog 라 내리고 올리기를 한 번에 해도 문제없다.
 * - **iOS** — 모달이 **내려가는 중에** 다른 모달을 present 하면 UIKit 이 조용히 버린다
 *   (`useSheetActionLaunch` 주석). 이미 떠 있는 모달의 형제로 둔 모달도 같은 이유로 못 뜬다 —
 *   present 할 루트 컨트롤러가 이미 목록을 present 하고 있다. 그래서 iOS 는 목록을 그대로 두고
 *   뷰어를 목록 모달 **안에** 그려 목록 위에 겹쳐 띄운다. 뷰어를 닫으면 목록이 그대로 남아 있다.
 *
 * ## 비밀방 · DRM
 *
 * - 비밀방 사진은 DRM 파일이라 평문 썸네일을 깔지 않는다(말풍선 · 사진 묶음과 같은 규율).
 * - 비밀방 보호 파일은 작성자 K_author 가 있어야 열린다 — 없으면 줄을 잠그고 이유를 적는다.
 *   여는 것은 스레드가 넘긴 `renderViewer`(= `SecretMediaModal`)라 모듈 · 볼트 · 작성자 키 검사와
 *   저장 승인 흐름을 말풍선과 똑같이 탄다.
 * - '눌러서 보기' 로 가려 둔 메시지는 이름 · 썸네일을 가린다. 누르면 그 메시지를 펼치고 연다 —
 *   목록이 가림을 우회하는 통로가 되지 않게(방 안 검색과 같은 규율).
 */

import { Image } from 'expo-image';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  AppState,
  Modal,
  Platform,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { useT, type Translate } from '@/features/i18n/language-store';
import { DrmViewerModal } from '@/features/media/drm-viewer-modal';
import { mediaRefPreviewOf } from '@/features/media/media-envelope';
import { formatFileSize, MEDIA_FILE_KIND } from '@/features/media/media-file-naming';
import { mediaImageSourceProps } from '@/features/media/media-image-source';
import { mediaPreviewSourceOf } from '@/features/media/media-preview-model';
import { MediaPreviewOverlay } from '@/features/media/media-preview-overlay';
import { useGroupKAuthorSessionStore } from '@/features/module/option-b/group-kauthor-session-store';
import { useKAuthorSessionStore } from '@/features/module/option-b/k-author-session-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { dateDividerLabel } from '../chat-date-separators';
import {
  CHAT_FILE_OWNER,
  CHAT_FILE_TAB,
  filterChatFiles,
  sectionChatFilesByDay,
  type ChatFileItem,
  type ChatFileOwner,
  type ChatFileSection,
  type ChatFileTab,
} from '../chat-files-model';
import { useMyBubbleColors } from '../my-bubble-color';
import { useNormalMediaDownload } from '../use-normal-media-download';
import { LargeVideoViewerModal } from './large-video-bubble';
import { ScreenLockCover } from './screen-lock-cover';

/** 비밀방 축 — 작성자 키 조회 위치가 1:1(peer) · 그룹(room)에서 다르다. */
export interface ChatFilesSecretScope {
  conversationId: string;
  axis: 'peer' | 'room';
}

export interface ChatFilesModalProps {
  /** `collectChatFiles` 결과(최신순). */
  items: readonly ChatFileItem[];
  /** 아직 안 읽은 옛 대화가 남았는가 — 다 읽는 동안 안내를 띄운다. */
  loadingOlder: boolean;
  /**
   * 남은 옛 대화를 전부 읽는다(방 안 검색과 같은 `loadEntire…`). 모아보기가 떠 있는 동안
   * `loadingOlder` 이면 한 번 부르고, 실패하면 안내와 [다시 시도] 를 그린다.
   *
   * ⚠️ 렌더마다 새 함수를 넘기지 마라(`useCallback`) — 함수가 바뀔 때마다 다시 읽는다.
   */
  loadOlder?: () => Promise<unknown>;
  /** 보낸 사람 표시 이름. 내 것은 모달이 "나" 로 그린다. */
  senderLabelOf: (senderId: string) => string;
  /** '눌러서 보기' 로 가려 둔 메시지인가. */
  isHidden?: (messageId: string) => boolean;
  /** 가려 둔 메시지를 펼친다(목록에서 열 때). */
  onReveal?: (messageId: string) => void;
  /** 비밀방이면 넘긴다 — 썸네일을 그리지 않고, 보호 파일은 작성자 키가 있을 때만 연다. */
  secret?: ChatFilesSecretScope;
  /** 일반방 저장 금지 정책. */
  blockDownload?: boolean;
  /**
   * 고른 파일을 여는 뷰어. 비밀방은 스레드의 `SecretMediaModal` 을 넘긴다(접근 검사 · 저장 승인).
   * 없으면 일반방 뷰어(`NormalChatFileViewer`).
   */
  renderViewer?: (item: ChatFileItem, onClose: () => void) => ReactNode;
  /**
   * 방의 화면 잠금(`useRoomPolicy`) — 앱을 벗어나면 이 목록도 가린다. 스레드와 다른 창(Modal)이라
   * 스레드의 가림막이 닿지 않아, 앱 전환기에 파일 이름과 미리보기가 그대로 보였다.
   */
  screenLocked?: boolean;
  onClose: () => void;
}

export function ChatFilesModal({
  items,
  loadingOlder,
  loadOlder,
  senderLabelOf,
  isHidden,
  onReveal,
  secret,
  blockDownload = false,
  renderViewer,
  screenLocked = false,
  onClose,
}: ChatFilesModalProps) {
  const t = useT();
  const insets = useSafeInsets();
  const mc = useMyBubbleColors();
  const [tab, setTab] = useState<ChatFileTab>(CHAT_FILE_TAB.all);
  const [owner, setOwner] = useState<ChatFileOwner>(CHAT_FILE_OWNER.all);
  const [viewingId, setViewingId] = useState<string | null>(null);
  // 옛 대화 읽기 — 실패하면 안내를 그리고, [다시 시도] 가 attempt 를 올려 다시 읽는다.
  const [olderFailed, setOlderFailed] = useState(false);
  const [olderAttempt, setOlderAttempt] = useState(0);

  useEffect(() => {
    if (!loadingOlder || loadOlder === undefined) return;
    let cancelled = false;
    loadOlder().catch(() => {
      if (!cancelled) setOlderFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [loadingOlder, loadOlder, olderAttempt]);

  const sections = useMemo(
    () => sectionChatFilesByDay(filterChatFiles(items, tab, owner)),
    [items, tab, owner],
  );
  // 여는 동안 메시지가 사라지면(사라지는 메시지 · 삭제 · 폭파) 뷰어도 함께 닫힌다.
  const viewing =
    viewingId === null ? null : (items.find((i) => i.messageId === viewingId) ?? null);
  const closeViewer = () => setViewingId(null);
  const viewer =
    viewing === null ? null : renderViewer ? (
      renderViewer(viewing, closeViewer)
    ) : (
      <NormalChatFileViewer item={viewing} blockDownload={blockDownload} onClose={closeViewer} />
    );

  // Android 는 뷰어가 뜬 동안 목록의 가림막도 내려가 있어 앱을 벗어난 사실이 남지 않는다. 그대로
  // 뷰어를 닫으면 목록이 가림막 없이 드러나므로, 목록까지 닫아 이미 덮여 있는 스레드 가림막으로 돌아간다.
  const [leftWhileViewing, setLeftWhileViewing] = useState(false);
  const watchLeaving = screenLocked && viewing !== null && Platform.OS !== 'ios';
  useEffect(() => {
    if (!watchLeaving) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setLeftWhileViewing(true);
    });
    return () => sub.remove();
  }, [watchLeaving]);
  const closeWithViewer = leftWhileViewing && viewing === null;
  useEffect(() => {
    if (closeWithViewer) onClose();
  }, [closeWithViewer, onClose]);

  // Android — 목록을 내리고 뷰어만(위 "플랫폼마다 다르게" 주석).
  if (viewer !== null && Platform.OS !== 'ios') return <>{viewer}</>;
  // 닫히기 전 한 프레임도 목록을 그리지 않는다.
  if (closeWithViewer) return null;

  const showLoading = loadingOlder && !olderFailed;
  const showFailed = loadingOlder && olderFailed;

  const open = (item: ChatFileItem) => {
    if (isHidden?.(item.messageId) === true) onReveal?.(item.messageId);
    setViewingId(item.messageId);
  };

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      {/* 스레드의 가림막은 스레드 창에만 그려진다 — 이 창 안에도 씌운다. */}
      <ScreenLockCover enabled={screenLocked}>
        <View
          testID="chat-files-modal"
          style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
        >
          <View style={styles.header}>
            <Text style={styles.title}>{t('Files', '파일 모아보기')}</Text>
            <Pressable
              testID="chat-files-close"
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t('Close', '닫기')}
              hitSlop={12}
              style={styles.close}
            >
              <LucideIcon name="closeX" size={22} color={redesignColors.onDarkPrimary} />
            </Pressable>
          </View>

          <View style={styles.tabRow}>
            {TABS.map((entry) => {
              const active = entry.value === tab;
              return (
                <Pressable
                  key={entry.value}
                  testID={`chat-files-tab-${entry.value}`}
                  onPress={() => setTab(entry.value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={styles.tab}
                >
                  <Text style={active ? styles.tabLabelActive : styles.tabLabel}>
                    {t(entry.en, entry.ko)}
                  </Text>
                  <View
                    style={[styles.tabUnderline, active && { backgroundColor: mc.background }]}
                  />
                </Pressable>
              );
            })}
          </View>

          <View style={styles.ownerRow}>
            {OWNERS.map((entry) => {
              const active = entry.value === owner;
              return (
                <Pressable
                  key={entry.value}
                  testID={`chat-files-owner-${entry.value}`}
                  onPress={() => setOwner(entry.value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[styles.chip, active && { backgroundColor: mc.background }]}
                >
                  <Text style={[styles.chipLabel, active && { color: mc.headline }]}>
                    {t(entry.en, entry.ko)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {secret !== undefined ? (
            <Text testID="chat-files-secret-note" style={styles.note}>
              {t(
                'Files in this secret chat open in the protected viewer only while your module is connected.',
                '이 비밀 대화의 파일은 모듈이 연결된 동안 보호 뷰어에서만 열려요.',
              )}
            </Text>
          ) : null}

          {showLoading ? (
            <View testID="chat-files-loading-older" style={styles.loadingRow}>
              <ActivityIndicator size="small" color={redesignColors.onDarkMuted} />
              <Text style={styles.loadingText}>
                {t('Loading files from earlier messages…', '이전 대화의 파일을 불러오는 중이에요…')}
              </Text>
            </View>
          ) : null}
          {showFailed ? (
            <View testID="chat-files-older-failed" style={styles.loadingRow}>
              <Text style={[styles.loadingText, styles.failedText]}>
                {t(
                  'Couldn’t load files from earlier messages.',
                  '이전 대화의 파일을 다 불러오지 못했어요.',
                )}
              </Text>
              <Pressable
                testID="chat-files-older-retry"
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => {
                  setOlderFailed(false);
                  setOlderAttempt((n) => n + 1);
                }}
              >
                <Text style={[styles.retryText, { color: mc.background }]}>
                  {t('Retry', '다시 시도')}
                </Text>
              </Pressable>
            </View>
          ) : null}

          <SectionList<ChatFileItem, ChatFileSection>
            testID="chat-files-list"
            sections={sections}
            keyExtractor={(item) => item.messageId}
            stickySectionHeadersEnabled={false}
            contentContainerStyle={styles.listContent}
            renderSectionHeader={({ section }) => (
              <Text style={styles.sectionHeader}>{dateDividerLabel(section.timestamp)}</Text>
            )}
            renderItem={({ item }) => (
              <ChatFileRow
                item={item}
                hidden={isHidden?.(item.messageId) === true}
                senderLabel={item.mine ? t('Me', '나') : senderLabelOf(item.senderId)}
                {...(secret !== undefined && { secret })}
                onOpen={open}
              />
            )}
            ListEmptyComponent={
              showLoading ? null : (
                <Text testID="chat-files-empty" style={styles.empty}>
                  {items.length === 0
                    ? t('No files shared in this chat yet.', '아직 주고받은 파일이 없어요.')
                    : t('No files match this filter.', '조건에 맞는 파일이 없어요.')}
                </Text>
              )
            }
          />
        </View>
        {/* iOS — 뷰어는 목록 모달 안에서 그 위로 겹쳐 뜬다(위 "플랫폼마다 다르게" 주석). */}
        {viewer}
      </ScreenLockCover>
    </Modal>
  );
}

const TABS: readonly { value: ChatFileTab; en: string; ko: string }[] = [
  { value: CHAT_FILE_TAB.all, en: 'All', ko: '전체' },
  { value: CHAT_FILE_TAB.media, en: 'Photos & Videos', ko: '사진·동영상' },
  { value: CHAT_FILE_TAB.file, en: 'Files', ko: '파일' },
];

const OWNERS: readonly { value: ChatFileOwner; en: string; ko: string }[] = [
  { value: CHAT_FILE_OWNER.all, en: 'All', ko: '전체' },
  { value: CHAT_FILE_OWNER.sent, en: 'Sent', ko: '보낸 파일' },
  { value: CHAT_FILE_OWNER.received, en: 'Received', ko: '받은 파일' },
];

/** 비밀방 보호 파일의 작성자 키가 이 기기에 있는가. 비밀방이 아니거나 보호 파일이 아니면 true. */
function useSecretFileOpenable(
  item: ChatFileItem,
  secret: ChatFilesSecretScope | undefined,
): boolean {
  const needsKey = secret !== undefined && item.secretDrm;
  const directKey = useKAuthorSessionStore((s) =>
    needsKey && secret.axis === 'peer'
      ? s.cache.get(item.senderId)?.get(secret.conversationId) !== undefined
      : true,
  );
  const groupKey = useGroupKAuthorSessionStore((s) =>
    needsKey && secret.axis === 'room'
      ? s.cache.get(secret.conversationId)?.get(item.senderId) !== undefined
      : true,
  );
  return directKey && groupKey;
}

function kindLabel(item: ChatFileItem, t: Translate): string {
  switch (item.kind) {
    case MEDIA_FILE_KIND.image:
      return t('Photo', '사진');
    case MEDIA_FILE_KIND.video:
      return t('Video', '동영상');
    case MEDIA_FILE_KIND.audio:
      return t('Audio', '음성');
    default:
      return t('File', '파일');
  }
}

function timeLabel(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function ChatFileRow({
  item,
  hidden,
  senderLabel,
  secret,
  onOpen,
}: {
  item: ChatFileItem;
  hidden: boolean;
  senderLabel: string;
  secret?: ChatFilesSecretScope;
  onOpen: (item: ChatFileItem) => void;
}) {
  const t = useT();
  const openable = useSecretFileOpenable(item, secret);
  const name = hidden
    ? t('Hidden file · Tap to view', '가려진 파일 · 눌러서 보기')
    : item.name.length > 0
      ? item.name
      : kindLabel(item, t);
  const meta = [senderLabel, timeLabel(item.timestamp), formatFileSize(item.sizeBytes)].join(' · ');
  return (
    <Pressable
      testID={`chat-file-row-${item.messageId}`}
      onPress={() => onOpen(item)}
      disabled={!openable}
      accessibilityRole="button"
      accessibilityState={{ disabled: !openable }}
      accessibilityLabel={`${name}, ${meta}`}
      style={({ pressed }) => [
        styles.row,
        pressed && styles.rowPressed,
        !openable && styles.rowLocked,
      ]}
    >
      <FileTile item={item} hidden={hidden} secret={secret !== undefined} />
      <View style={styles.rowText}>
        <Text style={styles.rowName} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {meta}
        </Text>
        {!openable ? (
          <Text
            testID={`chat-file-locked-${item.messageId}`}
            style={styles.rowWarn}
            numberOfLines={2}
          >
            {t(
              'Opens when the sender’s module is connected.',
              '보낸 사람의 모듈이 연결되면 열 수 있어요.',
            )}
          </Text>
        ) : null}
      </View>
      {item.drm ? (
        <View testID={`chat-file-drm-${item.messageId}`} style={styles.badge}>
          <LucideIcon name="lockKeyhole" size={12} color={redesignColors.onDarkPrimary} />
          <Text style={styles.badgeText}>
            {item.secretDrm ? t('Secret', '비밀 보호') : t('Protected', '보호')}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * 왼쪽 네모 — 일반방 사진 · 동영상은 봉투에 실려 온 작은 미리보기를, 그 밖(문서 · 음성 · 보호 파일 ·
 * 비밀방 · 가려진 메시지)은 종류 아이콘을 그린다. 원본을 받지 않는다(목록을 여는 것만으로 수십 개를
 * 내려받으면 안 된다).
 */
function FileTile({
  item,
  hidden,
  secret,
}: {
  item: ChatFileItem;
  hidden: boolean;
  secret: boolean;
}) {
  const preview = useMemo(() => {
    if (hidden || secret || item.drm) return null;
    if (item.source.type === 'inline') return mediaPreviewSourceOf(item.source.body);
    const { thumbnail } = mediaRefPreviewOf(item.source.payload);
    return thumbnail === undefined
      ? null
      : mediaPreviewSourceOf({ contentType: item.source.payload.mime, thumbnail });
  }, [hidden, secret, item]);
  if (preview !== null) {
    return (
      <View style={styles.tile}>
        <Image
          {...mediaImageSourceProps(null, preview, item.ephemeral)}
          style={styles.tileImage}
          contentFit="cover"
        />
        {item.kind === MEDIA_FILE_KIND.video ? (
          <View style={styles.tilePlay}>
            <LucideIcon name="videoCamera" size={14} color="#FFFFFF" />
          </View>
        ) : null}
      </View>
    );
  }
  const icon =
    item.kind === MEDIA_FILE_KIND.image
      ? 'photoImage'
      : item.kind === MEDIA_FILE_KIND.video
        ? 'videoCamera'
        : 'documentFiles';
  return (
    <View style={styles.tile}>
      <LucideIcon name={icon} size={22} color={redesignColors.onDarkMuted} />
    </View>
  );
}

/**
 * 일반방 뷰어 — 말풍선을 눌렀을 때와 같은 것을 연다(큰 동영상 · 보호 파일 · 그 밖의 미리보기).
 */
export function NormalChatFileViewer({
  item,
  blockDownload,
  onClose,
}: {
  item: ChatFileItem;
  blockDownload: boolean;
  onClose: () => void;
}) {
  if (item.source.type === 'largeVideo') {
    return <LargeVideoViewerModal payload={item.source.payload} onClose={onClose} />;
  }
  return (
    <InlineFileViewer
      item={item}
      source={item.source}
      blockDownload={blockDownload}
      onClose={onClose}
    />
  );
}

function InlineFileViewer({
  item,
  source,
  blockDownload,
  onClose,
}: {
  item: ChatFileItem;
  source: Extract<ChatFileItem['source'], { type: 'inline' }>;
  blockDownload: boolean;
  onClose: () => void;
}) {
  const { body, messageIdBytes, filename } = source;
  const { state, localUri, error, download, cancelled, progressKey } = useNormalMediaDownload(
    body,
    messageIdBytes,
    // 보호된 작성자의 파일 — 평문을 디스크 캐시에 남기지 않는다(말풍선과 같은 규율).
    { fileName: filename, ...(item.ephemeral && { secretRoom: true }) },
  );
  const preview = useMemo(() => mediaPreviewSourceOf(body), [body]);

  useEffect(() => {
    // 사용자가 링의 ✕ 로 끊었으면 다시 받지 않는다(말풍선 · `SecretMediaModal` 과 같은 규율).
    if (state === 'idle' && !cancelled) void download();
  }, [state, cancelled, download]);

  if (item.drm) {
    return (
      <DrmViewerModal
        localUri={localUri}
        error={error?.message}
        onRetry={() => void download()}
        onClose={onClose}
      />
    );
  }
  return (
    <MediaPreviewOverlay
      visible
      onClose={onClose}
      contentType={body.contentType}
      {...(filename !== undefined && { filename })}
      sizeBytes={body.originalSize}
      localUri={localUri}
      state={state}
      error={error}
      onRetry={() => void download()}
      allowSave={!blockDownload}
      preview={preview}
      ephemeral={item.ephemeral}
      {...(progressKey !== null && { progressKey })}
    />
  );
}

const TILE = 48;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  title: { color: redesignColors.onDarkPrimary, fontSize: 20, fontFamily: fontFamily.semibold },
  close: { padding: 4 },
  tabRow: { flexDirection: 'row', gap: 21, paddingHorizontal: 20, marginTop: 4 },
  tab: { alignItems: 'flex-start' },
  tabLabel: { color: redesignColors.onDarkMuted, fontSize: 15, fontFamily: fontFamily.medium },
  tabLabelActive: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
  },
  tabUnderline: {
    alignSelf: 'stretch',
    height: 3,
    marginTop: 6,
    borderRadius: 2,
    backgroundColor: 'transparent',
  },
  ownerRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, marginTop: 14 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: redesignSurfaces.field,
  },
  chipLabel: { color: redesignColors.onDarkSecondary, fontSize: 13, fontFamily: fontFamily.medium },
  note: {
    color: redesignColors.onDarkMuted,
    fontSize: 12,
    lineHeight: 16,
    fontFamily: fontFamily.medium,
    paddingHorizontal: 20,
    marginTop: 12,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    marginTop: 12,
  },
  loadingText: { color: redesignColors.onDarkMuted, fontSize: 12, fontFamily: fontFamily.medium },
  failedText: { flexShrink: 1 },
  retryText: { fontSize: 12, fontFamily: fontFamily.semibold },
  listContent: { paddingHorizontal: 20, paddingBottom: 24 },
  sectionHeader: {
    color: redesignColors.onDarkMuted,
    fontSize: 12,
    fontFamily: fontFamily.medium,
    marginTop: 20,
    marginBottom: 6,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  rowPressed: { opacity: 0.6 },
  rowLocked: { opacity: 0.55 },
  rowText: { flex: 1, gap: 2 },
  rowName: { color: redesignColors.onDarkPrimary, fontSize: 15, fontFamily: fontFamily.medium },
  rowMeta: { color: redesignColors.onDarkMuted, fontSize: 12, fontFamily: fontFamily.medium },
  rowWarn: { color: dsColor.accent.red.a500, fontSize: 12, fontFamily: fontFamily.medium },
  tile: {
    width: TILE,
    height: TILE,
    borderRadius: 6,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.surface,
  },
  tileImage: { width: TILE, height: TILE },
  tilePlay: {
    position: 'absolute',
    right: 3,
    bottom: 3,
    borderRadius: 8,
    padding: 2,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: redesignSurfaces.field,
  },
  badgeText: { color: redesignColors.onDarkPrimary, fontSize: 11, fontFamily: fontFamily.medium },
  empty: {
    color: redesignColors.onDarkMuted,
    fontSize: 14,
    fontFamily: fontFamily.medium,
    textAlign: 'center',
    marginTop: 60,
  },
});
