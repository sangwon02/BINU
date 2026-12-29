import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useFriends } from '@/api/hooks/useFriends';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ComposerSendIcon } from '@/components/icons/composer-icons';
import { UiIcon } from '@/components/icons/ui-icons';
import { useToastStore, TOAST_VARIANT } from '@/components/toast';
import { useAppForeground } from '@/features/chats/use-app-foreground';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { useAvatarSync, usePeerRecipe } from '@/features/pixel-character/peer-recipes';
import { loadCharacterRecipe } from '@/features/pixel-character/pixel-storage';
import {
  chibiLookFromRecipe,
  defaultRecipeFor,
} from '@/features/pixel-character/motion/chibi-look';
import { useAuthStore } from '@/store/auth-store';
import { dsColor, dsType } from '@/theme/design-system';

import {
  leavePokeRoom,
  loadPokeRoom,
  POKE_TEXT_MAX,
  sendPokeText,
  sendStagePoke,
} from '../poke-actions';
import { usePokeStore } from '../poke-store';
import { PokeHandIcon } from './poke-hand-icon';
import { PokeStage } from './poke-stage';

/**
 * 콕 채팅방 (2026-11-11 목업) — 둘만의 1회성 방.
 *
 * 위: 뒤로 · "콕 채팅" · 나가기. 그 아래 점선 안내("한 명이라도 나가면 사라져요").
 * 가운데: 방이 열린 사연 한 줄, 아래쪽 무대 위 두 캐릭터와 머리 위 말풍선(쪽마다 3개).
 * 맨 아래: 입력창. 나가기는 확인을 한 번 받고, 나가면 두 사람 모두에게서 방이 사라진다.
 * 상대가 먼저 나가면 알림 한 줄과 함께 목록으로 돌아간다.
 */
export function PokeRoomView({ roomId }: { roomId: string }) {
  const t = useT();
  const selfId = useAuthStore((s) => s.username);
  const room = usePokeStore((s) => s.rooms[roomId] ?? null);
  const nameOf = useUserDisplayName();
  const friends = useFriends();
  const { width } = useWindowDimensions();
  const [draft, setDraft] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const leavingRef = useRef(false);
  const seenRef = useRef(false);

  const peerId = room?.peerUserId ?? '';
  const peerName = peerId ? nameOf(peerId) : '';
  const peerHandle = friends.data?.find((f) => f.username === peerId)?.handle ?? null;

  // 상대 아바타 (2026-11-11) — 들어올 때 서버에서 상대 조합을 새로 받고, 받으면 다시 그린다.
  const peerIds = useMemo(() => (peerId ? [peerId] : []), [peerId]);
  const appForeground = useAppForeground();
  useAvatarSync(selfId, peerIds, appForeground);
  const peerRecipe = usePeerRecipe(peerId);
  const look = useMemo(
    () => ({
      me: chibiLookFromRecipe(loadCharacterRecipe(selfId) ?? defaultRecipeFor(selfId)),
      peer: chibiLookFromRecipe(peerRecipe ?? defaultRecipeFor(peerId || 'peer')),
    }),
    [selfId, peerId, peerRecipe],
  );

  // 들어올 때 서버에서 다시 받는다 — 밖에 있는 동안 온 글을 따라잡고, 이미 닫힌 방이면 지운다.
  useEffect(() => {
    let alive = true;
    loadPokeRoom(roomId)
      .catch(() => null)
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [roomId]);

  // 방이 사라졌다 — 내가 나갔거나, 상대가 나갔거나, 이미 없던 방.
  const lastPeerRef = useRef('');
  useEffect(() => {
    if (room) {
      seenRef.current = true;
      lastPeerRef.current = room.peerUserId;
      return;
    }
    if (!loaded && !seenRef.current) return;
    const toast = useToastStore.getState();
    if (leavingRef.current) {
      toast.show(
        t('You left the poke chat. Nothing is kept.', '콕 채팅을 나갔어요. 대화는 남지 않아요'),
        {
          variant: TOAST_VARIANT.success,
        },
      );
    } else if (seenRef.current) {
      const who = nameOf(lastPeerRef.current);
      toast.show(
        t(`${who} left, so the poke chat is gone`, `${who}님이 나가서 콕 채팅이 사라졌어요`),
      );
    } else {
      toast.show(t('This poke chat is already gone', '이미 사라진 콕 채팅이에요'));
    }
    if (router.canGoBack()) router.back();
    else router.replace('/chats');
  }, [room, loaded, t, nameOf]);

  const send = () => {
    const text = draft.trim();
    if (!text || !room) return;
    setDraft('');
    sendPokeText(roomId, text).catch(() => {
      setDraft((now) => (now ? now : text));
      useToastStore.getState().show(t("Couldn't send", '보내지 못했어요'));
    });
  };

  const pokePeer = () => {
    if (!room) return;
    sendStagePoke(roomId).catch(() => undefined);
  };

  const leave = () => {
    setLeaving(true);
    leavingRef.current = true;
    leavePokeRoom(roomId)
      .catch(() => {
        leavingRef.current = false;
        useToastStore
          .getState()
          .show(t("Couldn't leave. Try again.", '나가지 못했어요. 다시 해 주세요'));
      })
      .finally(() => {
        setLeaving(false);
        setConfirming(false);
      });
  };

  const opener = room ? room.openedBy : null;

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.head}>
        <Pressable
          testID="poke-room-back"
          accessibilityRole="button"
          accessibilityLabel={t('Back to chats', '채팅 목록으로')}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/chats'))}
          hitSlop={10}
          style={styles.iconButton}
        >
          <UiIcon name="chevronLeft" size={24} color={dsColor.neutral.n0} />
        </Pressable>
        <View style={styles.title}>
          <View style={styles.titleRow}>
            <PokeHandIcon size={18} color={dsColor.primary.p300} />
            <Text style={styles.titleText}>{t('Poke Chat', '콕 채팅')}</Text>
          </View>
          {room ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {peerName}
              {peerHandle ? ` @${peerHandle}` : ''}
            </Text>
          ) : null}
        </View>
        <Pressable
          testID="poke-room-leave"
          accessibilityRole="button"
          onPress={() => setConfirming(true)}
          disabled={!room}
          style={styles.leave}
        >
          <Text style={styles.leaveText}>{t('Leave', '나가기')}</Text>
        </Pressable>
      </View>

      <View style={styles.note}>
        <UiIcon name="clock" size={15} color={dsColor.primary.p300} />
        <Text style={styles.noteText}>
          {t(
            'One-time chat. If either of you leaves, everything disappears.',
            '1회성 방이에요. 한 명이라도 나가면 대화가 모두 사라져요.',
          )}
        </Text>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={0}>
        <View style={styles.stageArea}>
          {room && opener ? (
            <View style={styles.dialog} testID="poke-room-opened-note">
              <Text style={styles.dialogText}>
                {opener === selfId
                  ? t(
                      `You reacted to ${peerName}'s poke.\nA poke chat just for you two is open.`,
                      `${peerName}님의 콕에 반응해서\n둘만의 콕 채팅이 열렸어요.`,
                    )
                  : t(
                      `${peerName} reacted to your poke.\nA poke chat just for you two is open.`,
                      `${peerName}님이 콕에 반응해서\n둘만의 콕 채팅이 열렸어요.`,
                    )}
              </Text>
            </View>
          ) : null}
          {room ? (
            <PokeStage
              width={width}
              selfId={selfId}
              look={look}
              messages={room.messages}
              lastPoke={room.lastPoke}
              lastSpeak={room.lastSpeak}
              onPokePeer={pokePeer}
              peerName={peerName}
            />
          ) : null}
        </View>

        <View style={styles.composer}>
          <View style={styles.bar}>
            <TextInput
              testID="poke-room-input"
              value={draft}
              onChangeText={setDraft}
              placeholder={t('Send a message...', '메시지 보내기...')}
              placeholderTextColor={dsColor.neutral.n400}
              maxLength={POKE_TEXT_MAX}
              returnKeyType="send"
              submitBehavior="submit"
              onSubmitEditing={send}
              editable={room !== null}
              style={styles.input}
            />
            <Pressable
              testID="poke-room-send"
              accessibilityRole="button"
              accessibilityLabel={t('Send', '보내기')}
              onPress={send}
              hitSlop={10}
              style={styles.send}
            >
              <ComposerSendIcon
                color={draft.trim() ? dsColor.primary.p300 : dsColor.neutral.n400}
              />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={confirming}
        title={t('Leave poke chat?', '콕 채팅을 나갈까요?')}
        body={t(
          `This chat will also disappear from ${peerName}'s screen.`,
          `나가면 이 방과 대화가 ${peerName}님 화면에서도 사라져요.`,
        )}
        confirmLabel={t('Leave', '나가기')}
        pendingLabel={t('Leaving…', '나가는 중…')}
        cancelLabel={t('Keep chatting', '계속 대화하기')}
        isPending={leaving}
        testIDPrefix="poke-room-leave"
        onConfirm={leave}
        onDismiss={() => setConfirming(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  flex: { flex: 1 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 10,
  },
  iconButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, alignItems: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  titleText: { ...dsType.ko.bodyStrong16, color: dsColor.neutral.n0 },
  subtitle: { ...dsType.ko.labelRegular12, color: dsColor.neutral.n400 },
  leave: {
    height: 30,
    paddingHorizontal: 11,
    borderRadius: 8,
    backgroundColor: dsColor.neutral.n700,
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaveText: { ...dsType.ko.labelMedium12, color: dsColor.neutral.n0 },
  note: {
    marginHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(216,248,89,0.45)',
  },
  noteText: { ...dsType.ko.labelRegular12, color: dsColor.primary.p300, flex: 1 },
  stageArea: { flex: 1 },
  dialog: {
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 2,
    borderColor: dsColor.neutral.n600,
    backgroundColor: '#0B0B0B',
  },
  dialogText: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n300 },
  composer: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 8 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 4,
    paddingHorizontal: 16,
    height: 44,
    backgroundColor: dsColor.neutral.n700,
  },
  input: {
    flex: 1,
    color: dsColor.neutral.n100,
    ...dsType.ko.bodyRegular16,
    paddingVertical: 0,
  },
  send: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
});
