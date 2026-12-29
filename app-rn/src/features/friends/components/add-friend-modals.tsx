import type { ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { UiIcon } from '@/components/icons/ui-icons';
import { fontFamily } from '@/theme';
import { redesignColors, redesignType } from '@/theme/redesign';

import type { FollowResultState } from '@/api/schemas/friends';
import { useT, type Translate } from '@/features/i18n/language-store';

import type { AddFriendApproval } from '../use-add-friend-target';
import { PixelAvatar } from './friend-row';
import { dsColor } from '@/theme/design-system';

/**
 * Add Contact 의 두 모달 — 2026-08 목업(`15.59.50`).
 *
 * 요청을 보내는 일이 **두 단계**가 됐다:
 *   1. {@link AddFriendConfirmModal} — "이 사람에게 보낼까?" 확인
 *   2. {@link AddFriendSentModal}    — "보냈다" 알림
 * 예전에는 아래 CTA 를 누르는 즉시 요청이 나가고, 결과가 화면 **전체**를 갈아치웠다.
 *
 * 확인 모달의 사람 카드는 목업대로 아바타 · `{username} @{handle}` · `{Status Message}`
 * 를 그린다. 값은 `useAddFriendTarget` 이 보내기 **전에** 조회해서 넘긴다.
 *
 * ⚠️ 그 조회는 지금 **handle 로는 404 다**(서버가 username 으로만 매칭한다). 그래서
 * 조회에 실패하면 카드는 아는 것만 남긴다 — `@입력한핸들` 한 줄. 목업처럼 다 차려면
 * 서버 3줄 변경이 필요하고, 그 내용은 `use-add-friend-target.ts` 주석에 적어 뒀다.
 */

/**
 * 모달 전용 회색 램프 — 목업에서 스포이드로 뽑은 값이고 공용 토큰과 미묘하게 다르다.
 * 제목만 순백(#FFFFFF = `onDarkPrimary`)이고 나머지는 아래 세 단계다.
 *
 * 공용 `onDarkSecondary`(#AAAAAA)를 쓰지 않는 이유: 목업의 본문(#C5C6CA)이 그보다
 * 한 단계 밝고, 핸들(#787878)은 두 단계 어둡다. 하나로 뭉개면 카드 안에서 이름 →
 * 핸들 → 상태메시지로 내려가는 세 단계 대비가 사라진다.
 */
const MODAL_BODY = dsColor.neutral.n300;
const MODAL_NAME = '#E8E9EB';
const MODAL_HANDLE = dsColor.neutral.n400;

/** 모달 본문 한 줄 높이 — 16/24 목업 실측. 확인 창은 이 두 줄 자리를 늘 잡아 둔다. */
const BODY_LINE_HEIGHT = 24;

/**
 * 모달 제목 — **한 줄로 못 박는다.**
 *
 * Michroma 는 폭이 넓어서("Contact Request Sent" 는 21pt 에서 312pt) 카드 안폭
 * (기기 폭 − 스크림 여백 40 − 카드 패딩 40)이 좁은 기기에서는 두 줄로 접힌다.
 * 목업은 어느 화면에서도 한 줄이므로 `numberOfLines={1}` 로 줄을 고정하고,
 * 모자라면 글자를 잘라 내는 대신 `adjustsFontSizeToFit` 으로 살짝 줄인다 —
 * 제목이 `Contact Request Se…` 로 잘리면 무슨 일이 일어났는지 안 읽힌다.
 */
function ModalTitle({ text }: { text: string }) {
  return (
    <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
      {text}
    </Text>
  );
}

/** 모달 공통 껍데기 — 어두운 스크림 + `#232321` 카드. */
function ModalShell({
  visible,
  onRequestClose,
  testID,
  children,
}: {
  visible: boolean;
  onRequestClose: () => void;
  testID: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      // 안드로이드 하드웨어 백 — 없으면 백 키가 모달을 통과해 화면을 닫는다.
      onRequestClose={onRequestClose}
    >
      {/* 스크림(카드 바깥)을 누르면 닫힌다 — 안드로이드 백 키와 같은 길이라
          `onRequestClose` 를 그대로 쓴다. 이 모달들은 입력칸이 없어서
          바깥 탭으로 날아갈 사용자 입력이 없다. */}
      <Pressable
        testID={`${testID}-backdrop`}
        style={styles.scrim}
        accessibilityRole="button"
        accessibilityLabel={t('Close', '닫기')}
        onPress={onRequestClose}
      >
        {/* 카드를 누른 것이 스크림까지 올라가면 읽다가 닫힌다. */}
        <Pressable testID={testID} style={styles.card} onPress={() => {}}>
          {children}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export interface AddFriendConfirmModalProps {
  visible: boolean;
  /** 사용자가 입력한 핸들(또는 아이디). `@` 는 붙이지 않고 넘긴다. */
  handle: string;
  /**
   * 조회로 알아낸 상대의 표시 이름(목업의 `{username}`). 모르면 안 넘긴다 —
   * 그때는 `@핸들` 이 그 자리를 대신한다.
   */
  name?: string | null;
  /**
   * 상대가 등록해 둔 상태메시지. 목업 카드의 셋째 줄이다.
   *
   * **없으면 그 줄을 아예 안 그린다** — 빈 줄로 자리를 먹거나 "알 수 없음" 같은
   * 대체 문구를 넣지 않는다(목록 행이 `bio` 를 다루는 규칙과 같다).
   */
  statusMessage?: string | null;
  /** **이미 절대 URL 로 푼** 프로필 사진. 없으면 기본 프로필(픽셀 B)이 들어간다. */
  imageUri?: string | null;
  /**
   * 추가하면 상대 승인을 기다리는 요청인가(`followNeedsApproval`, 2026-10-29). 본문이 이걸로 갈린다 —
   * 공개 계정은 요청 없이 바로 추가되는데 "요청을 보내" 라고 하면 결과("추가했어요")와 말이 어긋난다.
   *   - `'loading'` — 아직 조회 중. 본문을 비우고 두 줄 자리만 지킨다(틀린 문구 · 높이 출렁임 없이).
   *   - 없거나 `null` — 조회가 끝났는데 모른다(실패 · 옛 서버). 예전 문구 그대로다.
   */
  needsApproval?: AddFriendApproval;
  isSubmitting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 확인 창 본문 — 요청(비공개 계정) · 바로 추가(공개 계정) · 조회 중(빈칸) · 모름(예전 문구). */
function confirmBodyCopy(needsApproval: AddFriendApproval | undefined, t: Translate): string {
  // 조회 중 — 어느 문구도 아직 맞다고 할 수 없다. 자리(높이)는 `confirmBodyMinHeight` 가 지킨다.
  if (needsApproval === 'loading') return '';
  if (needsApproval === true) {
    return t(
      'Send a request.\nYou become friends once they accept.',
      '요청을 보내요.\n상대가 수락하면 친구가 돼요.',
    );
  }
  if (needsApproval === false) {
    return t('Add this person to your contacts.', '이 사람을 연락처에 추가해요.');
  }
  return t(
    'Send a contact request to add\nthis person to your contact list.',
    '연락처 요청을 보내\n이 사람을 연락처에 추가해요.',
  );
}

export function AddFriendConfirmModal(props: AddFriendConfirmModalProps) {
  const t = useT();
  // 확인 창 본문은 늘 두 줄 자리를 잡는다 — 조회 중(빈칸) → 결과 문구, 두 줄 → 한 줄(공개 계정)로
  // 바뀌어도 카드 높이가 출렁이지 않게. 문구는 길어야 두 줄이다(작은 화면에서 접히면 그만큼 늘어난다).
  // 그 자리는 글자 크기 설정(fontScale)을 따라 키운다 — 줄 간격(lineHeight)은 글자와 함께 커지는데
  // minHeight 는 dp 라, 고정 48 이면 큰 글씨에서 다시 출렁인다.
  const { fontScale } = useWindowDimensions();
  const confirmBodyMinHeight = { minHeight: BODY_LINE_HEIGHT * 2 * fontScale };
  return (
    <ModalShell visible={props.visible} onRequestClose={props.onCancel} testID="add-friend-confirm">
      <View style={styles.titleRow}>
        <ModalTitle text="Add Contact" />
        <Pressable
          testID="add-friend-confirm-close"
          onPress={props.onCancel}
          accessibilityRole="button"
          accessibilityLabel={t('Close', '닫기')}
          hitSlop={10}
        >
          <UiIcon name="x" size={20} color={redesignColors.onDarkPrimary} />
        </Pressable>
      </View>
      <Text testID="add-friend-confirm-body" style={[styles.body, confirmBodyMinHeight]}>
        {confirmBodyCopy(props.needsApproval, t)}
      </Text>

      {/* 목업의 사람 카드. 아바타 아래에 이름 줄이 오는 **세로** 배치라, 목록 행
          (`PersonRow`, 가로 배치)과 모양이 달라서 여기서 따로 그린다. */}
      <View style={styles.person}>
        <PixelAvatar
          imageUri={props.imageUri ?? null}
          size={AVATAR_SIZE}
          online={false}
          showBadge={false}
        />
        <View style={styles.personNameRow}>
          {/* 이름을 알면 목업대로 `{username} @{handle}` 두 조각이고, 모르면 핸들
              하나만 남는다. 이름 쪽만 줄어드는 규칙은 목록 행과 같다. */}
          {props.name ? (
            <Text testID="add-friend-confirm-name" style={styles.personName} numberOfLines={1}>
              {props.name}
            </Text>
          ) : null}
          <Text testID="add-friend-confirm-handle" style={styles.personHandle} numberOfLines={1}>
            @{props.handle}
          </Text>
        </View>
        {props.statusMessage ? (
          <Text testID="add-friend-confirm-status" style={styles.personSub} numberOfLines={1}>
            {props.statusMessage}
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <Pressable
          testID="add-friend-confirm-cancel"
          onPress={props.onCancel}
          accessibilityRole="button"
          style={[styles.action, styles.actionFill, styles.actionGhost]}
        >
          <Text style={styles.actionGhostText}>{t('Cancel', '취소')}</Text>
        </Pressable>
        <Pressable
          testID="add-friend-confirm-submit"
          onPress={props.onConfirm}
          disabled={props.isSubmitting}
          accessibilityRole="button"
          accessibilityState={{ disabled: props.isSubmitting }}
          style={[
            styles.action,
            styles.actionFill,
            props.isSubmitting ? styles.actionBusy : styles.actionPrimary,
          ]}
        >
          <Text style={styles.actionPrimaryText}>{t('Add Contact', '연락처 추가')}</Text>
        </Pressable>
      </View>
    </ModalShell>
  );
}

export interface ContactRequestModalProps {
  visible: boolean;
  /** 요청자 표시 이름(목업의 `{Name}` · `{username}`). */
  name: string;
  /** 요청자 핸들. 모르면(legacy 행) 그 조각을 안 그린다. */
  handle?: string | null;
  /** 요청자 상태메시지. 없으면 카드 셋째 줄을 안 그린다. */
  statusMessage?: string | null;
  /** **이미 절대 URL 로 푼** 프로필 사진. 없으면 기본 프로필(픽셀 B). */
  imageUri?: string | null;
  /** 수락·거절 요청이 나가는 중 — 두 버튼을 잠근다(두 번 눌러 두 번 나가는 것 방지). */
  isSubmitting: boolean;
  onAccept: () => void;
  onDecline: () => void;
  /** × · 스크림 · 백 키. 요청은 그대로 남는다(다음 접속 때 다시 뜬다). */
  onClose: () => void;
}

/**
 * 받은 친구 요청 — 2026-10-22 목업 "친구 추가 수락 (수신 유저)". 확인 모달과 같은 틀
 * (제목 + × · 본문 · 사람 카드 · 버튼 둘)이라 이 파일에 둔다. 버튼만 거절 / 수락이다.
 *
 * 본문 · 버튼은 언어 설정을 따른다(2026-10-29). 제목 `Contact Request` 는 Michroma(한글 글리프
 * 없음)라 다른 모달 제목처럼 영어 그대로다.
 */
export function ContactRequestModal(props: ContactRequestModalProps) {
  const t = useT();
  return (
    <ModalShell visible={props.visible} onRequestClose={props.onClose} testID="contact-request">
      <View style={styles.titleRow}>
        <ModalTitle text="Contact Request" />
        <Pressable
          testID="contact-request-close"
          onPress={props.onClose}
          accessibilityRole="button"
          accessibilityLabel={t('Close', '닫기')}
          hitSlop={10}
        >
          <UiIcon name="x" size={20} color={redesignColors.onDarkPrimary} />
        </Pressable>
      </View>
      <Text testID="contact-request-body" style={styles.body}>
        {t(
          `${props.name} wants to add you as a contact and start a secure conversation.`,
          `${props.name}님이 친구 추가를 요청했어요.\n수락하면 안전한 대화를 시작할 수 있어요.`,
        )}
      </Text>

      <View style={styles.person}>
        <PixelAvatar
          imageUri={props.imageUri ?? null}
          size={AVATAR_SIZE}
          online={false}
          showBadge={false}
        />
        <View style={styles.personNameRow}>
          <Text testID="contact-request-name" style={styles.personName} numberOfLines={1}>
            {props.name}
          </Text>
          {props.handle ? (
            <Text testID="contact-request-handle" style={styles.personHandle} numberOfLines={1}>
              @{props.handle}
            </Text>
          ) : null}
        </View>
        {props.statusMessage ? (
          <Text testID="contact-request-status" style={styles.personSub} numberOfLines={1}>
            {props.statusMessage}
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <Pressable
          testID="contact-request-decline"
          onPress={props.onDecline}
          disabled={props.isSubmitting}
          accessibilityRole="button"
          accessibilityState={{ disabled: props.isSubmitting }}
          style={[styles.action, styles.actionFill, styles.actionGhost]}
        >
          <Text style={styles.actionGhostText}>{t('Decline', '거절')}</Text>
        </Pressable>
        <Pressable
          testID="contact-request-accept"
          onPress={props.onAccept}
          disabled={props.isSubmitting}
          accessibilityRole="button"
          accessibilityState={{ disabled: props.isSubmitting }}
          style={[
            styles.action,
            styles.actionFill,
            props.isSubmitting ? styles.actionBusy : styles.actionPrimary,
          ]}
        >
          <Text style={styles.actionPrimaryText}>{t('Accept', '수락')}</Text>
        </Pressable>
      </View>
    </ModalShell>
  );
}

export interface AddFriendSentModalProps {
  visible: boolean;
  /** 이미 보낸 요청이면 제목이 달라진다 — 서버가 `status=already` 로 구분한다. */
  alreadySent: boolean;
  /**
   * 추가 결과(2026-10-27). `following` · `friend` 면 요청이 아니라 이미 추가가 끝난 것이라 제목 ·
   * 본문이 바뀐다. 없거나 `pending` 이면 예전 "요청을 보냈어요" 그대로다(옛 서버 포함).
   */
  followState?: FollowResultState;
  onDone: () => void;
}

/**
 * 결과별 제목(Michroma — 한글 글리프가 없어 영어) · 본문.
 * 요청(승인 대기)과 이미 끝난 추가를 같은 "Request Sent" 로 말하면 상대가 수락해야 하는 줄 안다.
 */
function sentModalCopy(
  props: Pick<AddFriendSentModalProps, 'alreadySent' | 'followState'>,
  t: Translate,
): { title: string; body: string } {
  if (props.followState === 'friend') {
    // `already` + `friend` = 이번 호출 전부터 서로 추가였다(이미 친구를 다시 추가) — 새로 친구가
    // 된 게 아니다.
    if (props.alreadySent) {
      return { title: 'Already Friends', body: t("You're already friends.", '이미 친구예요.') };
    }
    return { title: 'Contact Added', body: t("You're now friends.", '친구가 됐어요.') };
  }
  if (props.followState === 'following') {
    return {
      title: props.alreadySent ? 'Already Added' : 'Contact Added',
      body: t('You can message them now.', '추가했어요. 이제 메시지를 보낼 수 있어요.'),
    };
  }
  return {
    title: props.alreadySent ? 'Request Already Sent' : 'Contact Request Sent',
    body: t('Your request has been sent\nsuccessfully.', '요청을 보냈어요.'),
  };
}

/**
 * ⚠️ 본문은 **상대 이름을 싣지 않는다**(2026-08-20 결정). 한때 "…sent to 테스트A
 * (@user_ab12cd)." 로 누구에게 갔는지 적었는데, 목업이 정한 문구가 아니어서 되돌렸다.
 * 보낸 상대를 확인하는 자리는 친구 목록의 **보낸 요청** 구역이 계속 맡는다 —
 * 거기에는 닉네임과 @핸들이 그대로 남는다.
 */
export function AddFriendSentModal(props: AddFriendSentModalProps) {
  const t = useT();
  const copy = sentModalCopy(props, t);
  return (
    <ModalShell visible={props.visible} onRequestClose={props.onDone} testID="add-friend-sent">
      <ModalTitle text={copy.title} />
      <Text style={styles.body}>{copy.body}</Text>
      <Pressable
        testID="add-friend-done"
        onPress={props.onDone}
        accessibilityRole="button"
        style={[styles.action, styles.actionPrimary, styles.actionWide]}
      >
        <Text style={styles.actionPrimaryText}>{t('Done', '완료')}</Text>
      </Pressable>
    </ModalShell>
  );
}

/** 목업 실측. 목록 아바타(48)보다 한 단계 크다. 기본 프로필은 `PixelAvatar` 를 그대로 쓴다. */
const AVATAR_SIZE = 52;

const styles = StyleSheet.create({
  // 목업의 스크림은 뒤 화면이 거의 검정으로 눌린다(라임 제목이 올리브로 죽는다).
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    // 20 = 목업 실측(모달 좌우 여백). Add Contact 화면의 GUTTER 와 같은 축이다.
    paddingHorizontal: 20,
  },
  card: {
    backgroundColor: redesignColors.surface,
    // 4 = 목업 실측(모서리가 2~3px 만에 곧게 선다). 이 앱의 정본 CTA 반경과 같다.
    borderRadius: 4,
    padding: 20,
  },

  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  // 22 = 목업 실측. "Add Contact" ink 폭 174px 을 Michroma 자폭표에 대면 21~22 이고
  // 캡 높이 17px(= 22 × 0.797)도 같은 답을 준다. 두 모달의 제목이 같은 크기다.
  // 21 = 목업 실측 두 개의 가운데값(확인 모달 "Add Contact" ink 174px → 22,
  // 완료 모달 "Contact Request Sent" 가 카드 안폭을 거의 꽉 채움 → 20.7).
  // ⚠️ lineHeight 를 fontSize 보다 크게 두면 `adjustsFontSizeToFit` 이 줄어든 글자를
  // 다시 그 높이에 맞추려다 iOS 에서 한 줄이 두 줄처럼 벌어진다 — 딱 맞춘다.
  title: {
    ...redesignType.displayHero,
    fontSize: 21,
    lineHeight: 26,
    color: redesignColors.onDarkPrimary,
  },
  body: {
    // 16/24 = 목업 실측(두 줄 간격 24px, 첫 줄 ink 폭 233px).
    marginTop: 20,
    color: MODAL_BODY,
    fontSize: 16,
    lineHeight: BODY_LINE_HEIGHT,
    fontFamily: fontFamily.regular,
  },

  // 카드 안의 카드 — 모달(#232321)보다 한 단계 밝은 #343736 (목업 실측).
  person: {
    marginTop: 24,
    backgroundColor: dsColor.neutral.n600,
    borderRadius: 4,
    padding: 16,
    // 아바타 → 이름줄 15, 이름줄 → 상태줄 8 (목업 실측). 중간값 하나로 묶으면
    // 상태줄이 이름에서 너무 떨어지므로 이름줄 쪽에서 다시 좁힌다.
    gap: 8,
  },
  // 목업: 이름과 `@핸들` 이 한 줄에 붙는다(간격 9 — 목록 행과 같은 실측값).
  personNameRow: { flexDirection: 'row', alignItems: 'baseline', gap: 9, marginTop: 7 },
  personName: {
    color: MODAL_NAME,
    fontSize: 17,
    fontFamily: fontFamily.bold,
    flexShrink: 1,
  },
  // 핸들은 이름이 아무리 길어도 안 줄어든다 — 목록 행과 같은 규칙(스펙 §D).
  personHandle: {
    color: MODAL_HANDLE,
    fontSize: 15,
    fontFamily: fontFamily.regular,
    flexShrink: 0,
  },
  personSub: {
    color: MODAL_BODY,
    fontSize: 14,
    fontFamily: fontFamily.regular,
  },

  // 12 = 목업 실측(버튼 사이 13px). 두 버튼이 남은 폭을 반씩 가진다.
  actions: { flexDirection: 'row', gap: 12, marginTop: 24 },
  action: {
    // 52 = 목업 실측. 화면 CTA(56)보다 한 단계 낮다 — 모달 안이라 더 눌러 담았다.
    height: 52,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  /**
   * ⚠️ `flex: 1` 은 **가로로 둘이 나란한 행에서만** 쓴다.
   *
   * 이걸 `action` 에 넣어 두면 성공 모달의 `Done` 이 사라진다. 그 버튼은 세로
   * 컨테이너(모달 카드)의 직계 자식이라 flex 의 주축이 **세로**가 되는데,
   * `flex: 1` 은 `flexBasis: 0` 을 함께 걸어서 `height: 52` 를 덮어쓴다. 카드 높이는
   * 내용에 따라 정해지므로 늘어날 여유 공간도 없어서 결국 **높이 0** 으로 접힌다.
   */
  actionFill: { flex: 1 },
  /** 성공 모달의 Done 은 한 개뿐이라 카드 폭을 다 쓴다(세로 컨테이너 기본 stretch). */
  actionWide: { marginTop: 24 },
  actionPrimary: { backgroundColor: redesignColors.ctaBackground },
  actionBusy: { backgroundColor: dsColor.neutral.n400 },
  actionPrimaryText: {
    color: redesignColors.ctaText,
    fontSize: 17,
    fontFamily: fontFamily.bold,
  },
  actionGhost: { backgroundColor: dsColor.neutral.n600 },
  actionGhostText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 17,
    fontFamily: fontFamily.semibold,
  },
});
