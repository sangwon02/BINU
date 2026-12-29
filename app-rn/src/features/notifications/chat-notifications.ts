import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { useGlobalSearchParams, usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import type { WsMessageEvent, WsSecretGroupMessageEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';
import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { isEditBodyText } from '@/features/chats/message-edit';
import { playReceiveSound } from '@/features/chats/send-sound';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { translate, useLanguageStore } from '@/features/i18n/language-store';
import { refreshPokes } from '@/features/poke/poke-actions';
import { usePokeStore } from '@/features/poke/poke-store';
import { handleScheduleNotificationTap } from '@/features/schedule/schedule-notification-tap';
import {} from '@/features/widget/home-widget';
import { pushOnce } from '@/lib/navigate-once';
import { useAuthStore } from '@/store/auth-store';

import {
  activeConversationIdFromPath,
  buildChatNotification,
  buildSecretGroupChatNotification,
  conversationIdFromNotificationData,
  isFriendRequestNotificationData,
  pokeTargetFromNotificationData,
  isSecretFromNotificationData,
  isSecretGroupFromNotificationData,
  notificationBodyPreview,
  LEGACY_NORMAL_MESSAGE_CHANNEL_ID,
  LEGACY_SECRET_MESSAGE_CHANNEL_ID,
  legacyNormalMessageChannelName,
  normalMessageChannelId,
  normalMessageChannelName,
  secretMessageChannelId,
  secretMessageChannelName,
  type ChatNotificationContent,
  type ChatNotificationData,
} from './chat-notification-model';
import { useInAppBannerStore } from './in-app-banner';
import { appSoundReady, useAppSoundStore } from './app-sound-store';
import { APP_SOUND_IDS, appSoundFile, type AppSoundId } from './app-sounds';
import { onIncomingNormalMessage } from './incoming-message-bus';
import {
  areAllNotificationsOff,
  isConversationMuted,
  useNotificationMuteStore,
} from './notification-mute-store';
import { useUnreadStore } from './unread-store';
import {
  attachAndroidNotificationAvatar,
  notificationAvatarAttachments,
} from './notification-avatar';
import {
  notificationGroupName,
  notificationSenderAvatarUri,
  resolveNotificationSenderName,
} from './notification-sender-name';

/**
 * App-level OS notifications for incoming chat messages (normal AND secret).
 *
 * Port of legacy `ChatNotificationHelper` + its `RemoteConversationsRepository`
 * trigger. Secret rooms follow legacy parity: a CONTENT-FREE
 * `🔒 새 메시지가 도착했어요` post — never the message body, which is undecryptable
 * ciphertext here anyway (`30_SECURITY_COMM_REVIEW_CHECKLIST_KO.md:71/:79` —
 * P0/P1: no plaintext in notification body/extras). Tapping a secret post
 * opens `/chat/[id]?secret=1`, where SecretModuleGate re-provisions the room's
 * keys (the legacy `/gate/[id]` screen was retired in the Option B cutover —
 * it is now a redirect stub to that same route).
 *
 * These are LOCAL notifications driven by the WebSocket, exactly like legacy —
 * the FCM remote path (#34) stays normal-chat-only on the server side, so a
 * KILLED app still gets no secret-room push; this hook covers foreground /
 * backgrounded-but-alive only, which is exactly the WS lifetime.
 *
 * Mirrors the `useAppBlastPurge` / `useFriendRequestSync` pattern: pure handlers
 * (`chat-notification-model.ts`) plus a thin always-mounted hook.
 */

/** Foreground presentation: legacy posts the notification even while the app is
 *  open, as long as the room itself isn't on screen (that gate lives in
 *  `buildChatNotification`, so by the time we get here it should always show). */
export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    // 알림 전체 끄기(2026-11-09) — 앱이 앞에 있을 때 들어온 알림(일정 · 원격 푸시)도 띄우지 않는다.
    handleNotification: async (notification) => {
      // 콕 알림(2026-11-11)은 앱이 앞에 있으면 앱 안 콕 배너가 띄운다 — 둘 다 뜨면 겹친다.
      const show =
        !areAllNotificationsOff() &&
        pokeTargetFromNotificationData(notification.request.content.data) === null;
      return {
        shouldPlaySound: show,
        shouldSetBadge: false,
        shouldShowBanner: show,
        shouldShowList: show,
      };
    },
  });
}

/** 일반 · 비밀 채널 한 종류 — id 짓는 법 · 알림음 이전 채널 · 이름과 설명(부르는 순간의 표시 언어). */
interface MessageChannelKind {
  idOf: (sound: AppSoundId) => string;
  legacyId: string;
  copy: () => { name: string; description: string };
}

const NORMAL_CHANNELS: MessageChannelKind = {
  idOf: normalMessageChannelId,
  legacyId: LEGACY_NORMAL_MESSAGE_CHANNEL_ID,
  copy: () => ({
    name: normalMessageChannelName(),
    description: translate('New message alerts from general chats', '일반 채팅방의 새 메시지 알림'),
  }),
};

const SECRET_CHANNELS: MessageChannelKind = {
  idOf: secretMessageChannelId,
  legacyId: LEGACY_SECRET_MESSAGE_CHANNEL_ID,
  copy: () => ({
    name: secretMessageChannelName(),
    description: translate(
      'New message alerts from secret chats (content is not shown)',
      '비밀 채팅방의 새 메시지 알림 (내용은 표시되지 않음)',
    ),
  }),
};

/** 남겨 두는 예전 일반 채널(기본음)의 이름 · 설명 (2026-10-31). */
function legacyNormalCopy(): { name: string; description: string } {
  return {
    name: legacyNormalMessageChannelName(),
    description: translate(
      'New message alerts from general chats (default sound)',
      '일반 채팅방의 새 메시지 알림 (기본음)',
    ),
  };
}

/**
 * 채널 일은 한 줄로 세운다 (2026-10-31). 첫 마운트 · 언어 바꾸기 · 알림음 바꾸기 · 등록 뒤 정리
 * (`pruneMessageChannels`)가 겹쳐 돌면, 한쪽이 막 만든 채널을 다른 쪽이 지우거나 아직 없는 채널로 잘못
 * 판단할 수 있다. 앞 일이 실패해도 다음 일은 돈다.
 */
let channelWork: Promise<void> = Promise.resolve();
function queueChannelWork(task: () => Promise<void>): Promise<void> {
  const run = channelWork.then(task).catch((error: unknown) => {
    console.warn('[notify] 알림 채널 준비 실패:', error);
  });
  channelWork = run;
  return run;
}

/**
 * 새로 만드는 채널의 중요도 (2026-10-31) — 사용자가 쓰던 채널을 따른다. 꺼 둠(NONE) · 무음(LOW · MIN)도
 * 그대로 옮긴다 — 알림음을 바꾸면서 사용자가 줄여 둔 알림을 다시 크게 만들지 않는다. 모르는 값
 * (UNKNOWN · UNSPECIFIED) · 없음은 HIGH, 더 높아도 HIGH 까지만.
 */
export function inheritedImportance(
  previous: Notifications.AndroidImportance | undefined,
): Notifications.AndroidImportance {
  const { HIGH, UNSPECIFIED } = Notifications.AndroidImportance;
  if (previous === undefined || previous <= UNSPECIFIED) return HIGH;
  return Math.min(previous, HIGH);
}

/** 이미 있는 채널의 이름만 다시 적을 때 넘기는 중요도 — 지금 값 그대로(안드로이드는 앱이 중요도를 올리는 것을
 *  무시하고, 낮추는 것은 받아 준다. 지금 값을 넘기면 아무것도 바뀌지 않는다). */
function keptImportance(
  channel: Notifications.NotificationChannel,
): Notifications.AndroidImportance {
  return channel.importance > Notifications.AndroidImportance.UNSPECIFIED
    ? channel.importance
    : Notifications.AndroidImportance.HIGH;
}

type InheritedChannelSettings = Pick<
  Notifications.NotificationChannelInput,
  | 'importance'
  | 'showBadge'
  | 'enableVibrate'
  | 'vibrationPattern'
  | 'bypassDnd'
  | 'lockscreenVisibility'
>;

/**
 * 새 채널에 옮길 사용자 설정 (2026-10-31) — 중요도뿐 아니라 진동 · 배지 · 잠금화면 표시 · 방해 금지 무시도.
 * 예전엔 '꺼 둠' 하나만 옮겨서, 무음으로 해 둔 비밀 채널이 알림음을 바꾸면 소리 · 헤드업으로 되살아났다.
 * 잠금화면 표시 · 방해 금지 무시는 안드로이드가 앱이 정한 값을 무시할 수 있다(시스템이 정하는 값) — 넘겨서
 * 손해는 없다. 잠금화면 표시는 사용자가 정한 값(공개 · 비공개 · 숨김)일 때만 옮긴다 — 모름(UNKNOWN)을
 * 넘기면 expo 가 '공개' 로 바꾼다.
 */
function inheritedSettings(
  source: Notifications.NotificationChannel | null,
): InheritedChannelSettings {
  const settings: InheritedChannelSettings = {
    importance: inheritedImportance(source?.importance),
  };
  if (source === null) return settings;
  if (typeof source.showBadge === 'boolean') settings.showBadge = source.showBadge;
  if (typeof source.enableVibrate === 'boolean') settings.enableVibrate = source.enableVibrate;
  if (Array.isArray(source.vibrationPattern) && source.vibrationPattern.length > 0) {
    settings.vibrationPattern = source.vibrationPattern;
  }
  if (typeof source.bypassDnd === 'boolean') settings.bypassDnd = source.bypassDnd;
  const { PUBLIC, PRIVATE, SECRET } = Notifications.AndroidNotificationVisibility;
  if ([PUBLIC, PRIVATE, SECRET].includes(source.lockscreenVisibility)) {
    settings.lockscreenVisibility = source.lockscreenVisibility;
  }
  return settings;
}

/** Create the Android channels. No-op on iOS. Idempotent. Secret rooms get
 *  their own channel so the user can mute them independently of normal chats.
 *
 *  이름 · 설명은 부르는 순간의 표시 언어로 적는다. 같은 id 로 다시 부르면 안드로이드가
 *  이름 · 설명만 바꾸고 중요도 · 사용자가 바꾼 설정은 그대로 둔다.
 *
 *  알림음 채널을 **지우지 않는다** (2026-10-31). 지난 번호의 채널은 서버가 새 알림음을 안 뒤에만 지운다
 *  (`pruneMessageChannels` — 푸시 토큰 등록이 성공한 뒤). 예전엔 앱을 켤 때 · 언어를 바꿀 때마다 다른 채널을
 *  모두 지워서, 서버가 아직 보내는 채널(예전 기본음 채널 · 등록이 안 끝난 지난 번호)이 사라졌다.
 *
 *  - `renameOnly` — 표시 언어를 바꿨을 때. 있는 채널의 이름 · 설명만 다시 적고 아무것도 만들거나 지우지 않는다.
 *  - `previous` — 방금 알림음을 바꿨을 때 지난 번호. 새 채널은 그 채널의 설정을 옮긴다(없으면 예전 채널).
 *  - iOS 는 아무것도 하지 않는다 — 채널이 없고, 부르면 expo 가 '지원 안 함' 디버그 로그만 남긴다. */
export async function ensureMessageChannels(
  options: { sound?: AppSoundId; previous?: AppSoundId; renameOnly?: boolean } = {},
): Promise<void> {
  if (Platform.OS !== 'android') return;
  // 저장된 알림음을 다 읽은 뒤에 — 복원 전 기본값(1번)으로 채널을 만들지 않는다.
  await appSoundReady;
  await queueChannelWork(async () => {
    if (options.renameOnly === true) {
      await renameMessageChannels();
      return;
    }
    const sound = options.sound ?? useAppSoundStore.getState().notify;
    const normalQuieted = await ensureSoundChannel(NORMAL_CHANNELS, sound, options.previous);
    const secretQuieted = await ensureSoundChannel(SECRET_CHANNELS, sound, options.previous);
    await ensureLegacyNormalChannel(sound);
    // 예전 비밀 채널은 원격 알림이 오지 않는다(서버는 비밀방을 푸시하지 않는다) — 새 채널로 설정을 옮긴
    // 뒤라 지워도 된다.
    if (
      (await Notifications.getNotificationChannelAsync(LEGACY_SECRET_MESSAGE_CHANNEL_ID)) !== null
    ) {
      await Notifications.deleteNotificationChannelAsync(LEGACY_SECRET_MESSAGE_CHANNEL_ID);
    }
    // 그사이 알림음을 또 바꿨으면 그 소리의 일이 정한다.
    if (useAppSoundStore.getState().notify === sound) {
      useAppSoundStore
        .getState()
        .setNotifyChannelQuieted(normalQuieted || secretQuieted ? sound : null);
    }
  });
}

/**
 * 되살아나며 앱이 넘긴 중요도보다 조용해진 채널 id → 되살아난 중요도 (2026-10-31). 사용자가 그 뒤로 손대지
 * 않았으면 이 채널의 설정은 새 채널로 옮기지 않는다 — 지울 때의 옛 설정(꺼 둠)이 돌아온 것이지 사용자의 지금
 * 뜻이 아니다(예: 3번을 꺼 둔 채 5번으로 바꾸고 5번을 다시 켠 뒤 3번 → 4번). 앱이 켜져 있는 동안만 기억한다.
 */
const revivedQuietChannels = new Map<string, Notifications.AndroidImportance>();

/** 테스트 전용 — 되살아난 채널 기억을 비운다. */
export function __resetRevivedQuietChannels(): void {
  revivedQuietChannels.clear();
}

/** 설정을 옮겨 올 채널 — 없거나, 되살아나 조용해진 채로 사용자가 손대지 않은 채널이면 null. */
async function settingsSource(id: string): Promise<Notifications.NotificationChannel | null> {
  const channel = await Notifications.getNotificationChannelAsync(id);
  if (channel === null) return null;
  if (revivedQuietChannels.get(id) === channel.importance) return null;
  revivedQuietChannels.delete(id);
  return channel;
}

/**
 * 고른 알림음의 채널을 맞춘다 (2026-10-30 · 2026-10-31). 되살아난 채널이 꺼져 있거나 더 조용하면 true.
 *
 * - 이미 있으면 이름 · 설명만 다시 적는다(설정은 사용자가 정한 그대로).
 * - 없으면 사용자가 쓰던 채널(방금 바꾼 지난 번호 → 알림음 이전 채널)의 설정을 옮겨 만든다
 *   (`inheritedSettings`). 되살아나 조용해진 채널을 사용자가 그대로 두었으면 건너뛴다(`revivedQuietChannels`).
 * - 만든 뒤 다시 읽는다. 안드로이드는 **지운 채널 id 를 다시 만들면** 사용자가 그때 바꿔 둔 설정(꺼 둠 등)을
 *   되살리고 앱이 넘긴 중요도는 무시한다. 넘긴 것보다 조용하면 알림음 시트가 안내를 띄운다 — 채널 id 에
 *   세대 번호를 붙이면 서버(`android_channel_id`)와 어긋나서 이 방법을 쓴다.
 */
async function ensureSoundChannel(
  kind: MessageChannelKind,
  sound: AppSoundId,
  previous: AppSoundId | undefined,
): Promise<boolean> {
  const id = kind.idOf(sound);
  const current = await Notifications.getNotificationChannelAsync(id);
  if (current !== null) {
    await Notifications.setNotificationChannelAsync(id, {
      ...kind.copy(),
      importance: keptImportance(current),
      sound: appSoundFile(sound),
    });
    return false;
  }
  let source: Notifications.NotificationChannel | null = null;
  const sourceIds = [
    ...(previous !== undefined && previous !== sound ? [kind.idOf(previous)] : []),
    kind.legacyId,
  ];
  for (const sourceId of sourceIds) {
    source = await settingsSource(sourceId);
    if (source !== null) break;
  }
  const settings = inheritedSettings(source);
  const created =
    (await Notifications.setNotificationChannelAsync(id, {
      ...kind.copy(),
      ...settings,
      sound: appSoundFile(sound),
    })) ?? (await Notifications.getNotificationChannelAsync(id));
  const quieted =
    created !== null &&
    settings.importance > Notifications.AndroidImportance.NONE &&
    created.importance < settings.importance;
  if (quieted) revivedQuietChannels.set(id, created.importance);
  return quieted;
}

/**
 * 예전 일반 채널(기본음)을 늘 둔다 (2026-10-31). 옛 서버 · 알림음을 등록하지 않은 토큰 행은 원격 알림을 이
 * 채널로 보낸다. 있으면 이름 · 설명만 다시 적고, 없으면(새 설치) 지금 알림음 채널의 설정을 따라 기본음으로
 * 만든다 — 꺼 둔 알림을 이 채널로 되살리지 않게.
 */
async function ensureLegacyNormalChannel(sound: AppSoundId): Promise<void> {
  const legacy = await Notifications.getNotificationChannelAsync(LEGACY_NORMAL_MESSAGE_CHANNEL_ID);
  if (legacy !== null) {
    await Notifications.setNotificationChannelAsync(LEGACY_NORMAL_MESSAGE_CHANNEL_ID, {
      ...legacyNormalCopy(),
      importance: keptImportance(legacy),
    });
    return;
  }
  const current = await settingsSource(normalMessageChannelId(sound));
  await Notifications.setNotificationChannelAsync(LEGACY_NORMAL_MESSAGE_CHANNEL_ID, {
    ...legacyNormalCopy(),
    ...inheritedSettings(current),
  });
}

/** 표시 언어를 바꿨을 때 — 있는 메시지 채널의 이름 · 설명만 그 언어로 다시 적는다 (2026-10-31). */
async function renameMessageChannels(): Promise<void> {
  for (const kind of [NORMAL_CHANNELS, SECRET_CHANNELS]) {
    for (const sound of APP_SOUND_IDS) {
      const id = kind.idOf(sound);
      const channel = await Notifications.getNotificationChannelAsync(id);
      if (channel === null) continue;
      await Notifications.setNotificationChannelAsync(id, {
        ...kind.copy(),
        importance: keptImportance(channel),
        sound: appSoundFile(sound),
      });
    }
  }
  const legacy = await Notifications.getNotificationChannelAsync(LEGACY_NORMAL_MESSAGE_CHANNEL_ID);
  if (legacy !== null) {
    await Notifications.setNotificationChannelAsync(LEGACY_NORMAL_MESSAGE_CHANNEL_ID, {
      ...legacyNormalCopy(),
      importance: keptImportance(legacy),
    });
  }
}

/**
 * 서버가 알림음 `confirmed` 를 안 뒤(푸시 토큰 등록 성공 · `registerPushToken`) 다른 번호의 채널을 지운다
 * (2026-10-31). 그 전에는 서버가 지난 번호의 채널로 보낼 수 있어 남겨 둔다 — 지운 채널로 온 알림은 안드로이드
 * 기본 채널로 떨어진다. 예전 일반 채널(기본음)은 지우지 않는다(`ensureMessageChannels`). 지우는 사이 알림음을
 * 또 바꿨으면 멈춘다 — 새 알림음의 등록이 성공하면 다시 정리한다. iOS 는 아무것도 하지 않는다.
 */
export async function pruneMessageChannels(confirmed: AppSoundId): Promise<void> {
  if (Platform.OS !== 'android') return;
  const stillCurrent = () => useAppSoundStore.getState().notify === confirmed;
  await queueChannelWork(async () => {
    for (const kind of [NORMAL_CHANNELS, SECRET_CHANNELS]) {
      for (const sound of APP_SOUND_IDS) {
        if (sound === confirmed) continue;
        if (!stillCurrent()) return;
        const id = kind.idOf(sound);
        if ((await Notifications.getNotificationChannelAsync(id)) === null) continue;
        if (!stillCurrent()) return;
        await Notifications.deleteNotificationChannelAsync(id);
        revivedQuietChannels.delete(id);
      }
    }
  });
}

/**
 * Ask for notification permission once, on first authed mount. Never re-prompts:
 * once the user has answered the OS won't show the dialog again anyway, so a
 * repeat `requestPermissionsAsync` is a silent no-op. Returns whether we may post.
 */
export async function ensureNotificationPermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted;
}

/**
 * Posted-notification ids per conversation, so opening a room can dismiss its
 * pending notifications (legacy `cancelConversation`). Legacy derived a stable
 * int id from `conversationId.hashCode()` and overwrote in place;
 * expo-notifications mints an id per post, so we keep the mapping ourselves.
 */
export type PostedIds = Map<string, string[]>;

/**
 * 방 id → 그 방의 상대 username. 목록 캐시(서버 응답 · 오프라인 캐시 모두 같은 키)를
 * 뒤진다. 못 찾으면 null — 그때는 방 id 축만 쓴다(다음 목록 로드 후 자연히 맞는다).
 *
 * ⚠️ **비밀방은 언제나 null** 을 준다. 상대 id 축은 일반 1:1 수신 파이프라인만 쓰는
 * 축인데, 비밀방까지 이 축을 쓰면 두 방향으로 샌다:
 *   - 비밀방을 열어 두면 같은 상대의 **일반채팅 안읽음이 안 세어지고**,
 *   - 비밀방에 들어갈 때 같은 상대의 **일반채팅 배지가 같이 지워진다**.
 * 비밀방 안읽음은 방 id 축 하나로 충분하다(2026-07-28 제보의 반대 방향 케이스).
 */
export function peerOfConversation(
  queryClient: QueryClient,
  conversationId: string | null,
  username: string,
): string | null {
  if (!conversationId) return null;
  const summaries = queryClient
    .getQueriesData<{ conversation_id: string; type?: string; participant_user_ids?: string[] }[]>({
      queryKey: ['conversations'],
    })
    .flatMap(([, data]) => data ?? []);
  const summary = summaries.find((c) => c.conversation_id === conversationId);
  if (summary?.type === 'secret' || summary?.type === 'secret_group') return null;
  return summary?.participant_user_ids?.find((u) => u !== username) ?? null;
}

export async function dismissConversation(
  posted: PostedIds,
  conversationId: string,
): Promise<void> {
  const ids = posted.get(conversationId);
  if (!ids?.length) return;
  posted.delete(conversationId);
  await Promise.all(
    ids.map((id) => Notifications.dismissNotificationAsync(id).catch(() => undefined)),
  );
}

/**
 * Subscribe normal-chat notifications for the lifetime of the authed shell. Mount
 * once near the app root (before the auth early-return, per Rules of Hooks) so a
 * message landing on any screen — or with no chat screen mounted — notifies.
 */
export function useChatNotifications(): void {
  const username = useAuthStore((state) => state.username);
  const pathname = usePathname();
  const activeConversationId = activeConversationIdFromPath(pathname);
  // 열려 있는 방이 **비밀 1:1 인지** — P2-CD 이후 일반·비밀 1:1 이 같은
  // `/chat/[peer]` 경로를 쓰고 `secret=1` param 만 다르다. pathname 에는 param 이
  // 없어서 여기서 전역 param 으로 푼다. 비밀 그룹(`sg_...`)은 방 id 축이라
  // (`secret:` 버킷을 안 쓴다 — unread-store 버킷 규칙) 비밀 1:1 로 치지 않는다.
  const { secret: secretParam } = useGlobalSearchParams<{ secret?: string | string[] }>();
  const activeIsSecret =
    (Array.isArray(secretParam) ? secretParam[0] : secretParam) === '1' &&
    activeConversationId !== null &&
    !activeConversationId.startsWith('sg_');
  const queryClient = useQueryClient();

  // Read inside the socket handler without resubscribing on every navigation.
  // Synced in an effect, not during render (React Compiler is on: refs are not
  // writable mid-render). A WS frame is always handled after commit, so the ref
  // is current by the time the handler reads it.
  const activeRef = useRef(activeConversationId);
  // ⚠️ 열려 있는 방의 **상대 id** 도 함께 들고 있는다.
  //
  // 일반 1:1 수신 파이프라인은 대화 식별자로 **상대 user_id** 를 쓰는데(unread-store
  // 주석의 "두 축"), 라우트에서 얻는 활성 방 id 는 `r_...` 다. 그래서 "지금 보고 있는
  // 방인가" 비교가 **영영 일치하지 않았고**, 방을 열어 두고 읽는 동안에도 배지가 계속
  // 올라갔다. 나갈 때 한 번 비우는 로직이 있어도 그 뒤 받은 것은 그대로 쌓여서
  // "다 읽었는데 목록에 숫자가 남는" 상태가 됐다(2026-07-28 제보).
  const activePeerRef = useRef<string | null>(null);
  // 열려 있는 방의 종류(비밀 1:1 여부) — 같은 peer 식별자의 일반/비밀 방을
  // 구별해서 "지금 보고 있는 방" 판정과 배지 버킷을 맞춘다.
  const activeIsSecretRef = useRef(false);
  useEffect(() => {
    activeRef.current = activeConversationId;
    activeIsSecretRef.current = activeIsSecret;
    activePeerRef.current = peerOfConversation(queryClient, activeConversationId, username);
  }, [activeConversationId, activeIsSecret, queryClient, username]);
  const postedRef = useRef<PostedIds>(new Map());

  // 안드로이드 알림 채널 — 처음 한 번 채널을 맞추고, 그 뒤 표시 언어가 바뀔 때마다(저장된 언어 복원 포함)
  // 채널 이름 · 설명만 그 언어로 다시 적는다(2026-10-31 · 언어를 바꿀 때는 아무것도 지우지 않는다).
  // ⚠️ 아래 권한 요청보다 **먼저** 선언한다 — 안드로이드 13+ 는 채널이 있어야 권한 창이
  // 뜬다. 예전처럼 마운트 때 채널 → 권한 순서다.
  const language = useLanguageStore((s) => s.language);
  const channelsPreparedRef = useRef(false);
  useEffect(() => {
    const renameOnly = channelsPreparedRef.current;
    channelsPreparedRef.current = true;
    void ensureMessageChannels({ renameOnly });
  }, [language]);
  // 알림음을 바꾸면 그 소리의 채널을 바로 만든다(지난 번호의 설정을 옮긴다). 지난 채널은 서버가 새 알림음을
  // 알 때까지 남겨 두고, 푸시 토큰 다시 등록(`usePushTokenRegistration`)이 성공한 뒤 지운다
  // (`pruneMessageChannels`). 보낼 때 · 받을 때 소리는 앱 안에서만 쓰여 할 일이 없다.
  useEffect(
    () =>
      useAppSoundStore.subscribe((state, prev) => {
        if (state.notify !== prev.notify) {
          void ensureMessageChannels({ sound: state.notify, previous: prev.notify });
        }
      }),
    [],
  );

  useEffect(() => {
    configureNotificationHandler();
    void ensureNotificationPermission();
    // 방별 mute 설정을 디스크에서 복원 — 게이트(`isConversationMuted`)가 첫
    // 프레임부터 올바르게 동작하도록 알림 훅과 같은 시점에 hydrate 한다.
    void useNotificationMuteStore.getState().hydrate();
    // 안읽음 배지도 디스크에서 되살린다 — 앱을 다시 켜도 단톡 배지가 남게 (2026-10-21).
    void useUnreadStore.getState().hydrate();
  }, []);

  useEffect(() => {
    const posted = postedRef.current;
    /**
     * 지금 화면에 열려 있는 방인가 — 방 id · 상대 id 두 축 모두로 본다(ref 라 최신).
     *
     * ⚠️ **종류까지 맞아야 한다.** P2-CD 이후 일반 1:1 과 비밀 1:1 이 같은 peer
     * 식별자를 쓰므로, id 만 비교하면 일반 방을 보고 있는 동안 도착한 **비밀** 메시지가
     * "보고 있는 방" 으로 오판돼 배지가 조용히 사라진다(반대 방향도 동일). 상대 id
     * 축(activePeerRef)은 원래 일반 1:1 전용 축이라 일반 도착에만 적용한다.
     */
    const isActiveConversation = (conversationId: string, isSecret: boolean): boolean =>
      (conversationId === activeRef.current && isSecret === activeIsSecretRef.current) ||
      (!isSecret && activePeerRef.current !== null && conversationId === activePeerRef.current);
    /**
     * 메시지 **도착 1건** = 배지 +1 · 목록 갱신.
     *
     * ⚠️ 알림 게시(`post`)와 반드시 분리해 둔다. 예전에는 `post` 안에도 증가가 있어서,
     * 일반 텍스트 메시지가 도착하면 **두 번** 세어졌다(수신 경로에서 한 번, post 에서
     * 한 번). 비밀방·본문 없는 미디어는 post 를 안 타서 한 번만 세어졌고, 그래서 방마다
     * 숫자가 제각각으로 부풀었다 — "알림이 몇 개 왔는지 이상하다" 의 정체(2026-07-28).
     * 세는 곳은 도착 지점 하나뿐이어야 한다.
     *
     * `isSecret` 는 **비밀 1:1** 일 때만 true — 카운트가 `secret:` 버킷으로 분리돼
     * 같은 상대의 일반 방 배지와 섞이지 않는다(unread-store 버킷 규칙). 비밀 그룹은
     * 방 id(`sg_...`) 버킷이라 false.
     */
    const noteArrival = (conversationId: string, isSecret: boolean) => {
      useUnreadStore.getState().increment(conversationId, isSecret);
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    };
    // 공용 포스트 경로. content 가 있다는 것 = "내 메시지 아님 + 그 방 화면
    // 아님" — OS 알림 게시만 방별 mute 게이트를 지난다(배지·목록은 위 noteArrival).
    // 인앱 배너 순서 (2026-10-27) — 보낸 사람 이름을 기다린 옛 메시지의 배너가 그 사이 뜬 새 메시지
    // 배너를 덮지 않게 도착 순번을 매긴다(`resolveNotificationSenderName`). OS 알림은 거르지 않는다.
    let arrivalSeq = 0;
    let bannerSeq = 0;
    const post = (content: ChatNotificationContent, opts?: { seq?: number }) => {
      if (isConversationMuted(content.conversationId)) return;
      // 포그라운드는 OS 알림 대신 앱 UI 배너로 — 안드로이드 시스템 알림은
      // 백그라운드(WS 생존) 전용. 내용 규율(비밀방 content-free)은 동일하다.
      if (AppState.currentState === 'active') {
        const banner = useInAppBannerStore.getState();
        const seq = opts?.seq;
        if (seq !== undefined) {
          if (seq < bannerSeq && banner.current !== null) return;
          bannerSeq = Math.max(bannerSeq, seq);
        }
        banner.show(content);
        return;
      }
      void (async () => {
        const data: ChatNotificationData = {
          conversationId: content.conversationId,
          isSecret: content.isSecret,
          isSecretGroup: content.isSecretGroup === true,
        };
        const attachments = await notificationAvatarAttachments(content.senderAvatarUri);
        const id = await Notifications.scheduleNotificationAsync({
          // 소리 — 아이폰은 알림마다 정한다(빼면 조용히 쌓인다). 안드로이드는 채널 소리가 정한다.
          content: {
            title: content.title,
            body: content.body,
            data,
            sound: appSoundFile(useAppSoundStore.getState().notify),
            ...(attachments !== undefined && { attachments }),
          },
          // A bare `{ channelId }` is the CHANNEL-AWARE trigger: delivered
          // immediately, but routed to our channel. `trigger: null` would post
          // immediately too — onto expo's "Miscellaneous" fallback channel
          // (BaseNotificationBuilder logs an error and ignores any channel), which
          // the user cannot mute independently of other app notifications. On iOS
          // this parses to `null`, i.e. the same immediate delivery.
          trigger: {
            channelId: (content.isSecret ? secretMessageChannelId : normalMessageChannelId)(
              useAppSoundStore.getState().notify,
            ),
          },
        });
        posted.set(content.conversationId, [...(posted.get(content.conversationId) ?? []), id]);
        // 안드로이드는 알림을 먼저 띄우고 프사를 받는 대로 큰 아이콘으로 붙인다(아이폰은 위 첨부).
        void attachAndroidNotificationAvatar(id, content.senderAvatarUri);
      })();
    };
    const offMessage = chatSocket.onType('message', (event) => {
      const content = buildChatNotification(event as WsMessageEvent, {
        currentUsername: username,
        activeConversationId: activeRef.current,
      });
      if (content) {
        // 레거시 'message' 프레임은 1:1 — 비밀이면 `secret:` 버킷 (방 id 가 r_... 라도
        // 행(isSecret=true)이 같은 규칙으로 읽으므로 일관된다).
        noteArrival(content.conversationId, content.isSecret);
        // 보낸 사람 프사 — 비밀방은 보낸 사람을 그리지 않는다(아래 일반채팅 경로와 같은 규칙).
        const from = (event as WsMessageEvent).from;
        const senderAvatarUri =
          !content.isSecret && from
            ? notificationSenderAvatarUri(queryClient, content.conversationId, from)
            : null;
        post(senderAvatarUri !== null ? { ...content, senderAvatarUri } : content);
      }
    });
    // 비밀 단체채팅 인바운드 — 1:1 과 같은 content-free 규율로 알림. 방이
    // 화면에 떠 있으면 (비밀 그룹도 `/chat/[id]` 에서 sg_ 접두로 렌더된다 —
    // legacy `/secret-group/[id]` 는 P2-E 에서 삭제) activeConversationIdFromPath
    // 가 걸러낸다.
    const offGroup = chatSocket.onType('secret_group_message', (event) => {
      const content = buildSecretGroupChatNotification(event as WsSecretGroupMessageEvent, {
        currentUsername: username,
        activeConversationId: activeRef.current,
      });
      if (content) {
        // 비밀 **그룹**은 서버 방 id(`sg_...`) 버킷 — peer 축과 충돌할 수 없어
        // `secret:` prefix 를 쓰지 않는다 (행 조회 · clearRow 와 같은 규칙).
        noteArrival(content.conversationId, false);
        // 프레임에는 username 만 실린다 — 방 명부 · 친구 캐시 · 앱 공용 저장소로 닉네임을 찾고,
        // 다 모르면 프로필을 잠깐 기다린다(`resolveNotificationSenderName`).
        const sender = (event as WsSecretGroupMessageEvent).sender_username;
        const seq = ++arrivalSeq;
        if (!sender) {
          post(content, { seq });
          return;
        }
        void resolveNotificationSenderName(queryClient, content.conversationId, sender).then(
          (title) => {
            // 기다리는 사이 그 방을 열었다 — 보고 있는 방의 배너는 띄우지 않는다.
            if (
              isActiveConversation(content.conversationId, false) &&
              AppState.currentState !== 'background'
            ) {
              return;
            }
            post({ ...content, title }, { seq });
          },
        );
      }
    });
    // 일반채팅 Signal 스택(`/messages/subscribe`) 수신 — 레거시 chatSocket 의
    // 'message' 이벤트로는 오지 않는다. 컷오버 후 이 배선이 없어서 OS 알림도
    // 인앱 배너도 뜨지 않았다.
    //
    // 필터(열려 있는 방 제외 · 자기 에코 제외)를 여기서 두는 이유는 위 두 경로와
    // 같은 규칙을 한곳에 모으기 위해서다. 본문은 복호됐지만 첨부 봉투일 수 있어
    // 파일명으로 바꾼다 (앱이 죽어 있으면 서버가 content-free FCM 을 보낸다).
    const offSignal = onIncomingNormalMessage(
      ({
        conversationId,
        senderId,
        bodyText,
        isSecret,
        suppressNotification,
        sentAt,
        contentFree,
      }) => {
        if (senderId === username) return;
        // 메시지 수정본(2026-10-30)은 새 메시지가 아니다 — 알림 · 안읽음 숫자 없이 원본 말풍선만
        // 바뀐다(`message-edit.ts`).
        if (isEditBodyText(bodyText)) return;
        // 메시지 알림은 앱 안 배너와 OS 알림 둘뿐이다 (2026-11-09 사용자 결정) — 다이내믹 아일랜드 편지 ·
        // 홈 화면 위젯 편지는 지웠다. 서버도 더는 편지 Live Activity 를 띄우지 않는다.
        // 방 id · 상대 id 두 축 모두로 본다 — 이 파이프라인은 상대 id 를 쓴다.
        // 일반/비밀 1:1 이 같은 peer 식별자라 종류(isSecret)까지 맞춰 판정한다.
        const viewing = isActiveConversation(conversationId, isSecret);
        // ⚠️ "보고 있는 방" 은 **앱이 앞에 있을 때만** 이다 (2026-10-20). 방을 열어 둔 채
        // 홈으로 나가면 경로는 그 방 그대로라, 예전엔 그 방 메시지가 알림 없이 쌓였다 —
        // 사용자는 화면을 보고 있지 않은데도. 배지는 예전대로 두고(돌아오면 그 방이 열려
        // 있다) OS 알림만 띄운다.
        //
        // 'inactive' 는 아직 화면을 보고 있는 것으로 친다 — 아이폰은 시스템 창(권한 묻기 ·
        // 제어 센터)이 방 위에 떠 있을 때도 inactive 다. 그때 알림을 띄우면 보고 있는 방의
        // 알림이 겹치고, 권한이 없으면 예약이 실패한다(시뮬레이터 실측).
        //
        // 받을 때 소리(2026-10-30) — 앱을 보고 있을 때만(보고 있는 방이든 아니든) 작게 낸다. 뒤에 있으면
        // OS 알림이 알림음을 낸다. 알림을 끈 방은 소리도 없다. 밀린 메시지가 몰려 와도 한 번만
        // (`playReceiveSound` 간격). 내용은 아무것도 드러내지 않아 비밀방도 같다.
        if (AppState.currentState === 'active' && !isConversationMuted(conversationId)) {
          playReceiveSound();
        }
        if (viewing && AppState.currentState !== 'background') return;

        // 배지·목록 갱신은 **도착하면 항상**. 비밀방(무알림)도, 본문 없는 미디어
        // 메시지도 도착은 도착이다. 예전엔 이 두 경우가 알림 조건에 묶여 있어서
        // 목록 숫자가 조용히 안 올랐다.
        if (!viewing) noteArrival(conversationId, isSecret);

        // 알림은 여기서 갈린다: 비밀방은 무알림(P0/P1), 본문 없는 미디어는 띄울
        // 내용이 없다.
        //
        // `suppressNotification` 은 비밀 **그룹** 용이다 — 배지 버킷은 접두 없는 방
        // id 라 `isSecret` 이 false 여야 하는데 알림은 막아야 한다. 겸용 플래그로는
        // 그 조합을 표현할 수 없어 따로 받는다 (`incoming-message-bus` 주석 참고).
        if (isSecret || suppressNotification === true) return;
        // 제목은 username(난수 계정 아이디)이 아니라 닉네임 — `notificationSenderName` 주석.
        // 앱이 앞에 있는데 캐시 어디에도 없는 사람(친구 아닌 단톡 멤버)은 프로필을 잠깐 기다린다
        // (`resolveNotificationSenderName` · 2026-10-27 — 뒤에 있으면 기다리지 않는다). 편지 시각은
        // 도착한 순간으로 찍는다 — 기다린 뒤 시각을 쓰면 먼저 온 편지가 나중 편지를 덮는다.
        const arrivedAt = Date.now();
        const seq = ++arrivalSeq;
        void resolveNotificationSenderName(queryClient, conversationId, senderId).then(
          (senderName) => {
            // 보호된 작성자의 메시지는 내용 없이 고정 문구 — 키를 지운 뒤에도 알림은 남으므로.
            const body =
              contentFree === true
                ? translate('New message', '새 메시지')
                : notificationBodyPreview(bodyText);
            if (!body) return;
            // 기다리는 사이 그 방을 열었다 — 보고 있는 방의 배너는 띄우지 않는다(위 `viewing` 과 같은 규칙).
            if (
              isActiveConversation(conversationId, isSecret) &&
              AppState.currentState !== 'background'
            ) {
              return;
            }
            const senderAvatarUri = notificationSenderAvatarUri(
              queryClient,
              conversationId,
              senderId,
            );
            const groupName = notificationGroupName(queryClient, conversationId);
            post(
              {
                conversationId,
                title: senderName,
                body,
                isSecret: false,
                ...(senderAvatarUri !== null && { senderAvatarUri }),
                ...(groupName !== null && { groupName }),
                ...(sentAt !== undefined && { sentAt }),
              },
              { seq },
            );
          },
        );
      },
    );
    return () => {
      offMessage();
      offGroup();
      offSignal();
    };
  }, [username, queryClient]);

  // Tap → open the room. Secret rooms open `/chat/[id]?secret=1`
  // (`conversationOpenRoute`) — SecretModuleGate re-provisions the room keys
  // before the thread renders (legacy `/gate/[id]` is a redirect stub now).
  //
  // `useLastNotificationResponse` rather than a bare
  // `addNotificationResponseReceivedListener`: when a KILLED app is launched BY the
  // tap — exactly the FCM case (#34) — the response is delivered before any listener
  // we could register. The hook seeds itself from the natively-cached
  // `getLastNotificationResponse()` and then keeps listening, so it covers cold
  // start and warm taps alike. It re-yields the same response across renders, hence
  // the identifier guard: navigating twice would push the room onto the stack twice.
  const lastResponse = Notifications.useLastNotificationResponse();
  const handledResponseRef = useRef<string | null>(null);
  const openChatRoom = useOpenChatRoom();
  useEffect(() => {
    if (!lastResponse) return;
    const responseId = lastResponse.notification.request.identifier;
    if (handledResponseRef.current === responseId) return;
    handledResponseRef.current = responseId;
    // 처리한 응답은 네이티브 캐시에서도 지운다 — 남겨 두면 로그아웃 → 다시 로그인처럼
    // 이 셸이 다시 마운트될 때(ref 가 비어) 옛 알림의 방이 또 열렸다 (2026-10-21).
    try {
      Notifications.clearLastNotificationResponse();
    } catch {
      // 지원하지 않는 플랫폼 — 위 id 가드만으로도 같은 마운트 안에서는 한 번이다.
    }
    const data = lastResponse.notification.request.content.data;
    // 친구 요청 알림(QR · 아이디) → 받은 요청 화면. 요청 창은 채팅 · 친구 탭에서만 뜨니,
    // 다른 화면에서 눌러도 바로 수락 · 거절할 수 있게 그 화면을 연다.
    if (isFriendRequestNotificationData(data)) {
      pushOnce('/friend-requests');
      return;
    }
    // 콕 알림(2026-11-11) → 받은 콕은 반응 시트, 열린 콕 채팅은 그 방. 앱을 막 켠 경우라
    // 스토어가 비어 있을 수 있어 목록을 먼저 받은 뒤 시트를 띄운다.
    const poke = pokeTargetFromNotificationData(data);
    if (poke) {
      if (poke.kind === 'room') {
        pushOnce(`/poke/${poke.roomId}`);
      } else {
        refreshPokes()
          .catch(() => undefined)
          .then(() => {
            const store = usePokeStore.getState();
            if (store.incoming.some((p) => p.pokeId === poke.pokeId)) store.openSheet(poke.pokeId);
          });
      }
      return;
    }
    // 일정 알림(정시 · 약속 전) → 캘린더 탭의 그 일정. 방 id 를 싣지 않는다.
    if (handleScheduleNotificationTap(data)) return;
    const conversationId = conversationIdFromNotificationData(data);
    if (conversationId) {
      // 그 방을 보고 있다가(백그라운드) 그 방 알림을 누르면 예전엔 같은 방이 한 겹 더
      // 쌓였다 — `openChatRoom` 은 이미 맨 위면 그대로 두고, 아니면 [목록, 방] 으로 연다.
      openChatRoom(
        conversationOpenRoute(
          conversationId,
          isSecretFromNotificationData(data),
          isSecretGroupFromNotificationData(data),
        ),
      );
    }
  }, [lastResponse, openChatRoom]);

  // Opening a room clears its pending notifications (legacy `cancelConversation`)
  // and resets the room's local unread badge.
  useEffect(() => {
    if (!activeConversationId) return;
    // 안읽음은 두 축으로 세어진다(방 id · 상대 id — unread-store 주석 참고). 방을
    // 열었으면 어느 축이든 다 읽은 것이므로 둘 다 비운다. 상대 id 는 목록 캐시에서
    // 푼다 — 없으면(캐시 미적재) 방 id 축만 비우고, 다음 목록 로드 후 자연히 맞는다.
    // ⚠️ 연 방과 **같은 종류의 버킷만** 비운다(activeIsSecret → `secret:` 버킷):
    // 일반/비밀 1:1 이 같은 peer 식별자를 쓰므로, 종류를 무시하면 한쪽 방을 여는
    // 순간 같은 상대의 반대편 방 배지까지 같이 지워진다(2026-07-28 제보의 재발 형태).
    const peer = peerOfConversation(queryClient, activeConversationId, username);
    useUnreadStore.getState().clearRow(activeConversationId, peer, activeIsSecret);
    void dismissConversation(postedRef.current, activeConversationId);
  }, [activeConversationId, activeIsSecret, queryClient, username]);
}
