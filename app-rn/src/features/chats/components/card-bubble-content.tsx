import { Linking, StyleSheet, Text, View } from 'react-native';

import { LucideIcon } from '@/components/icons/lucide-icon';
import { UiIcon } from '@/components/icons/ui-icons';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { PixelAvatar } from '@/features/friends/components/friend-row';
import { useT } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import type { ContactCardPayload, FriendCardPayload } from '../chat-card';

/**
 * Friend / contact card content rendered inside a message bubble (#17). Ported
 * from Kotlin `FriendCardBubbleContent` / `ContactCardBubbleContent`. The bubble
 * itself owns the tap target; friend cards open a profile (via `onOpenProfile`),
 * contact cards dial the number directly (`tel:` intent).
 */

const SUB_THEIRS = '#9CA3AF';

export function FriendCardContent({
  payload,
  isMine,
}: {
  payload: FriendCardPayload;
  isMine: boolean;
}) {
  const colors = useCardColors(isMine);
  const t = useT();
  return (
    <View style={styles.redesignCard}>
      <View style={styles.profileRow}>
        {/* 카드에는 접속 여부가 안 실린다 — 목업도 회색(미접속) 배지다. 홈은 목업처럼 검정. */}
        <PixelAvatar
          imageUri={resolveProfileImageUri(payload.imageUrl)}
          online={false}
          size={PROFILE_AVATAR}
        />
        <View style={styles.textCol}>
          <Text style={styles.nameLine} numberOfLines={1}>
            <Text style={[styles.title, { color: colors.title }]}>{payload.nickname}</Text>
            <Text style={[styles.handleInline, { color: colors.sub }]}>
              {' '}
              @{payload.handle ?? payload.username}
            </Text>
          </Text>
          {payload.bio ? (
            <Text style={[styles.subtitle, { color: colors.body }]} numberOfLines={2}>
              {payload.bio}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={[styles.redesignDivider, { backgroundColor: colors.divider }]} />
      <Text style={[styles.footer, { color: colors.body }]}>
        {t('Click to view', '눌러서 보기')}
      </Text>
    </View>
  );
}

export function ContactCardContent({
  payload,
  isMine,
}: {
  payload: ContactCardPayload;
  isMine: boolean;
}) {
  const t = useT();
  const myColors = useMyBubbleColors();
  const content = isMine ? myColors.headline : '#FFFFFF';
  const sub = isMine ? myColors.body : SUB_THEIRS;
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <View
          style={[
            styles.avatar,
            { backgroundColor: isMine ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.1)' },
          ]}
        >
          <Text style={[styles.personGlyph, { color: content }]}>👤</Text>
        </View>
        <View style={styles.textCol}>
          <Text style={[styles.name, { color: content }]} numberOfLines={1}>
            {payload.name}
          </Text>
          {payload.phone ? (
            <Text style={[styles.handle, { color: sub }]} numberOfLines={1}>
              {payload.phone}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={[styles.divider, { backgroundColor: sub }]} />
      <Text style={[styles.cta, { color: isMine ? myColors.body : myColors.background }]}>
        {payload.phone ? t('Tap to call', '탭하여 전화 걸기') : t('No number', '번호 없음')}
      </Text>
    </View>
  );
}

/**
 * 비밀채팅 바로가기 카드 — 탭하면 이 대화 상대와의 비밀채팅으로 넘어간다. 버블 자체가
 * 탭 타깃(bubble 이 onOpenSecretShortcut 을 소유)이라 여기선 시각만 그린다.
 *
 * 2026-10-15 목업: 제목·설명은 고정 영어 문구다. 카드의 `label` 은 태그를 모르는 옛 클라가
 * 보는 폴백 텍스트로만 남는다.
 */
export function SecretShortcutCardContent({ isMine }: { isMine: boolean }) {
  const colors = useCardColors(isMine);
  const t = useT();
  return (
    <View style={styles.redesignCard}>
      <View style={styles.secretRow}>
        <View style={styles.textCol}>
          <View style={styles.secretTitleLine}>
            <UiIcon name="shield" size={20} color={colors.icon} strokeWidth={2} />
            <Text style={[styles.title, { color: colors.title }]} numberOfLines={1}>
              {t('Secret Conversation', '비밀 대화')}
            </Text>
          </View>
          <Text style={[styles.subtitle, { color: colors.body }]} numberOfLines={2}>
            {t('Keep your conversation private and secure', '대화를 비밀스럽고 안전하게 지켜요')}
          </Text>
        </View>
        <LucideIcon name="externalLink" size={26} color={colors.icon} strokeWidth={2} />
      </View>
      <View style={[styles.redesignDivider, { backgroundColor: colors.divider }]} />
      <Text style={[styles.footer, { color: colors.body }]}>
        {t('Click to start', '눌러서 시작하기')}
      </Text>
    </View>
  );
}

/**
 * 2026-10-15 카드 목업의 색. 내 말풍선 위에서는 말풍선 글자색(마스티콘마다 검정/흰색)을
 * 그대로 따르고, 핸들만 한 단계 더 옅게 둔다. 상대 말풍선(어두운 서피스)은 흰 글자 계열.
 */
function useCardColors(isMine: boolean) {
  const myColors = useMyBubbleColors();
  if (isMine) {
    return {
      title: myColors.headline,
      body: myColors.body,
      sub: myColors.body,
      icon: myColors.body,
      divider: myColors.body,
    };
  }
  return {
    title: '#FFFFFF',
    body: 'rgba(255,255,255,0.78)',
    sub: SUB_THEIRS,
    icon: 'rgba(255,255,255,0.78)',
    divider: SUB_THEIRS,
  };
}

/** Open the system dialer for a contact card's number (Kotlin `onDial`). */
export function dialContact(phone: string) {
  void Linking.openURL(`tel:${phone.replace(/\s+/g, '')}`);
}

/** 목업 실측 72px ÷ 2(캡처 배율). */
const PROFILE_AVATAR = 36;

const styles = StyleSheet.create({
  // ── 2026-10-15 목업(프로필 공유 · 비밀채팅 바로가기) ──
  redesignCard: { width: 260, maxWidth: '100%', gap: 10, paddingTop: 3 },
  profileRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  secretRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  secretTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  nameLine: { flexShrink: 1 },
  title: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  handleInline: { fontSize: 13 },
  subtitle: { fontSize: 12, lineHeight: 17, marginTop: 3 },
  // 목업 구분선은 아주 옅다 — 말풍선 글자색 기준 0.2.
  redesignDivider: { height: StyleSheet.hairlineWidth, opacity: 0.2 },
  footer: { fontSize: 12 },
  // ── 연락처 카드(옛 모양 그대로) ──
  card: { minWidth: 200, maxWidth: 240, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#D7E7FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  personGlyph: { fontSize: 20 },
  textCol: { flex: 1 },
  name: { fontSize: 15, fontWeight: '600' },
  handle: { fontSize: 12, marginTop: 2 },
  divider: { height: StyleSheet.hairlineWidth, opacity: 0.3 },
  cta: { fontSize: 12, fontWeight: '600' },
});
