import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { UiIcon } from '@/components/icons/ui-icons';
import { useRelationActions } from '@/features/friends/use-relation-actions';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { NON_FRIEND_BANNER, type NonFriendBannerKind } from '../peer-chat-gate';
import { dsColor } from '@/theme/design-system';

/**
 * 일반 1:1 방 상단 — 친구가 아닌 사람 · 차단한 사람 안내 (2026-10-27).
 *
 * 헤더 바로 아래, 대화 영역 위에 한 줄로 붙는다. 무엇을 그릴지는 `peerChatGate` 가 정하고
 * (`kind`), 이 컴포넌트는 그 결과만 그린다.
 *
 *   - `stranger` — "친구가 아닌 사용자예요" + 차단 · 추가. 추가는 결과(`follow_state`)에 맞는
 *     토스트를 띄운다(비공개 계정이면 "요청을 보냈어요"). 추가가 끝나면 관계 목록이 다시
 *     와서 배너가 저절로 사라진다.
 *   - `blocked` — "차단한 사용자예요" + 차단 해제.
 *
 * 차단 · 차단 해제는 프로필 · 차단 목록과 같은 확인 창(같은 문구 · 같은 testID)을 거친다.
 *
 * ⚠️ `useRelationActions` 는 React Query mutation 이다. 스레드는 배너를 그릴 때만 이
 * 컴포넌트를 마운트하므로, 관계를 모르거나(목록 대기) 배너가 없는 방에서는 mutation 이
 * 만들어지지 않는다. 스레드 테스트가 배너를 띄우려면 `use-relation-actions` 를 mock 한다.
 */
export function NonFriendBanner({
  peerUsername,
  kind,
}: {
  /** 상대 username — 정상 1:1 의 방 id 그대로다. */
  peerUsername: string;
  kind: NonFriendBannerKind;
}) {
  const actions = useRelationActions();
  return (
    <NonFriendBannerView
      kind={kind}
      busy={actions.isSubmitting}
      blocking={actions.blocking}
      unblocking={actions.unblocking}
      onAdd={() => {
        if (actions.isSubmitting) return;
        actions.follow(peerUsername);
      }}
      onBlock={(onDone) => {
        if (actions.blocking) return;
        actions.block(peerUsername, { onSuccess: onDone });
      }}
      onUnblock={(onDone) => {
        if (actions.unblocking) return;
        actions.unblock(peerUsername, { onSuccess: onDone });
      }}
    />
  );
}

export interface NonFriendBannerViewProps {
  kind: NonFriendBannerKind;
  /** 관계 동작이 나가는 중 — 배너 버튼을 잠근다. */
  busy: boolean;
  /** 차단 / 차단 해제가 나가는 중 — 확인 창을 잠근다. */
  blocking: boolean;
  unblocking: boolean;
  onAdd: () => void;
  /** 확인 창에서 "차단" 을 눌렀다. 끝나면 `onDone` 으로 창을 닫는다. */
  onBlock: (onDone: () => void) => void;
  /** 확인 창에서 "차단 해제" 를 눌렀다. */
  onUnblock: (onDone: () => void) => void;
}

type PendingConfirm = 'block' | 'unblock';

export function NonFriendBannerView(props: NonFriendBannerViewProps) {
  const t = useT();
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const closeConfirm = () => setConfirm(null);
  const stranger = props.kind === NON_FRIEND_BANNER.stranger;

  return (
    <>
      <View testID="non-friend-banner" style={styles.bar}>
        <UiIcon name="user" size={14} color={redesignColors.onDarkSecondary} />
        <Text testID="non-friend-banner-text" style={styles.text} numberOfLines={2}>
          {stranger
            ? t('Not in your contacts', '친구가 아닌 사용자예요')
            : t("You've blocked this person", '차단한 사용자예요')}
        </Text>
        {stranger ? (
          <>
            <Pressable
              testID="non-friend-banner-block"
              onPress={() => setConfirm('block')}
              disabled={props.busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: props.busy }}
              hitSlop={ACTION_HIT_SLOP}
              style={[styles.action, styles.actionGhost]}
            >
              <Text style={styles.actionGhostText}>{t('Block', '차단')}</Text>
            </Pressable>
            <Pressable
              testID="non-friend-banner-add"
              onPress={props.onAdd}
              disabled={props.busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: props.busy }}
              hitSlop={ACTION_HIT_SLOP}
              style={[styles.action, props.busy ? styles.actionBusy : styles.actionPrimary]}
            >
              <Text style={styles.actionPrimaryText}>{t('Add', '추가')}</Text>
            </Pressable>
          </>
        ) : (
          <Pressable
            testID="non-friend-banner-unblock"
            onPress={() => setConfirm('unblock')}
            disabled={props.busy}
            accessibilityRole="button"
            accessibilityState={{ disabled: props.busy }}
            hitSlop={ACTION_HIT_SLOP}
            style={[styles.action, styles.actionGhost]}
          >
            <Text style={styles.actionGhostText}>{t('Unblock', '차단 해제')}</Text>
          </Pressable>
        )}
      </View>

      {/* 프로필 · 차단 목록과 같은 문구 · 같은 testID 앞머리 — 확인 창이 입구마다 다르면 안 된다. */}
      {confirm === 'block' ? (
        <ConfirmDialog
          visible
          title="Block User"
          body={t(
            "Block this person? You'll be removed from each other's friends, and they won't be able to find or message you.",
            '차단할까요? 서로 추가가 모두 풀리고, 상대는 나를 찾거나 메시지를 보낼 수 없어요.',
          )}
          confirmLabel={t('Block', '차단')}
          pendingLabel={t('Blocking…', '차단하는 중…')}
          cancelLabel={t('Cancel', '취소')}
          isPending={props.blocking}
          testIDPrefix="confirm-block"
          onConfirm={() => props.onBlock(closeConfirm)}
          onDismiss={closeConfirm}
        />
      ) : null}
      {confirm === 'unblock' ? (
        <ConfirmDialog
          visible
          title="Unblock User"
          body={t(
            "Unblock this person? You'll need to add each other again.",
            '차단을 해제할까요? 다시 연락하려면 새로 추가해야 해요.',
          )}
          confirmLabel={t('Unblock', '차단 해제')}
          pendingLabel={t('Unblocking…', '해제하는 중…')}
          cancelLabel={t('Cancel', '취소')}
          isPending={props.unblocking}
          testIDPrefix="confirm-unblock"
          onConfirm={() => props.onUnblock(closeConfirm)}
          onDismiss={closeConfirm}
        />
      ) : null}
    </>
  );
}

/** 버튼이 줄 높이에 맞춰 낮다(32) — 손가락이 닿는 범위만 위아래로 넓힌다. */
const ACTION_HIT_SLOP = { top: 6, bottom: 6 } as const;

const styles = StyleSheet.create({
  // 단톡 공지 줄(`GroupNoticeBar`)과 같은 틀 — 헤더 밑에 붙는 한 줄, 아래 구분선.
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: redesignColors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: redesignColors.divider,
  },
  text: {
    flex: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  // 친구 요청 화면의 Decline / Accept 와 같은 색 · 모서리, 높이만 한 줄에 맞게 낮췄다.
  action: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPrimary: { backgroundColor: redesignColors.ctaBackground },
  actionBusy: { backgroundColor: dsColor.neutral.n400 },
  actionPrimaryText: { color: redesignColors.ctaText, fontSize: 14, fontFamily: fontFamily.bold },
  actionGhost: { backgroundColor: dsColor.neutral.n600 },
  actionGhostText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
});
