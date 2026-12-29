import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import QRCode from 'react-native-qrcode-svg';

import { useCreateInvite, useGroupInvites, useRevokeInvite } from '@/api/hooks/useGroups';
import type { InviteToken } from '@/api/schemas/group';
import { UiIcon } from '@/components/icons/ui-icons';
import { PrimaryButton } from '@/features/chats/components/primary-button';
import { isGroupRoomId, isSecretGroupRoomId } from '@/features/chats/group-model';
import { useT, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';

/**
 * 초대 링크 공유 (#17) — 유효기간을 고른 뒤 초대 토큰을 만들고, QR + 딥링크를
 * 보여 주고, 복사 / 공유 / 폐기한다. 레거시 Kotlin `InviteShareScreen` 이식본을
 * 2026-08-09 에 복원했다.
 *
 * 이 화면이 없던 동안 초대는 **반쪽**이었다: 받는 쪽(`/join/[token]` +
 * `useJoinByInvite`)은 계속 동작했는데 링크를 만들 UI 가 없었다.
 *
 * 원본과 달라진 점:
 *   • 이미 발급된 토큰 목록(`GET /conversations/{id}/invites`)을 함께 그린다.
 *     원본은 방금 만든 토큰 하나만 화면에 들고 있어서, 화면을 나갔다 오면 살아
 *     있는 초대 링크가 몇 개인지 알 수도 폐기할 수도 없었다 — 만료 없는 링크를
 *     하나 만들어 두면 영영 회수 못 하는 상태였다.
 *   • 만료 시각을 사람이 읽는 형식으로 그린다(원본은 ISO 문자열 날것).
 */

/**
 * Invite TTL presets (Kotlin `InviteTtl`): label → seconds.
 *
 * `seconds: null` 은 진짜 **무제한** 이다 — 화면 문구와 서버 동작이 일치한다.
 * 2026-08-09 서버 계약 확인: `CreateInvitePayload`
 * (`server/binu_server/schemas/conversations.py:73`) 는
 * `expires_in_seconds: int | None = Field(default=604800, ge=60)` 이고,
 *   • 명시적 `null` → 만료 없음 (`expires_at: null`, 입장도 계속 허용)
 *   • 키 **생략**   → 기본값 7일
 * 로 뜻이 갈린다. 그래서 무제한은 키를 지운 채 보내면 안 되고 `null` 을 실어
 * 보내야 한다 — 키를 빼면 서버가 422 를 내지도 않고 조용히 7일짜리를 주므로,
 * 화면에 'Never'(무제한) 라고 적힌 링크가 일주일 뒤 죽는 거짓말이 된다.
 * 하한은 60초(ge=60)라 최솟값 프리셋(1시간)도 안전하다.
 * 계약 회귀 테스트: 서버 `test_create_invite_ttl_presets` ·
 * `test_join_with_unlimited_invite`, 앱 `group-invite-ttl-payload.test.tsx`.
 */
const TTL_OPTIONS = [
  { label: '1 hour', labelKo: '1시간', seconds: 3600 },
  { label: '1 day', labelKo: '1일', seconds: 86400 },
  { label: '7 days', labelKo: '7일', seconds: 604800 },
  { label: 'Never', labelKo: '만료 없음', seconds: null },
] as const satisfies readonly { label: string; labelKo: string; seconds: number | null }[];
/** 기본 7일 — 서버 `CreateInvitePayload` 기본값과 같다. */
const DEFAULT_TTL_INDEX = 2;

export default function InviteShareRoute() {
  const t = useT();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const roomId = conversationId ?? '';
  // 그룹이 아닌 방 id 로는 초대 API 자체가 성립하지 않는다 — 조회를 아예 막는다.
  const isGroup = isGroupRoomId(roomId);
  const create = useCreateInvite(roomId);
  const revoke = useRevokeInvite(roomId);
  const invites = useGroupInvites(roomId, isGroup);
  const [ttlIndex, setTtlIndex] = useState(DEFAULT_TTL_INDEX);
  const [created, setCreated] = useState<InviteToken | null>(null);
  const [copied, setCopied] = useState(false);

  const onCreate = () => {
    // 폴백은 무제한이 아니라 기본 7일이다 — 사고로 회수 못 하는 영구 링크가 발급되는
    // 쪽이 훨씬 나쁘다. `?? null` 같은 뭉개기를 다시 넣지 말 것: 무제한의 seconds 가
    // null 이라 폴백 연산자에 그대로 삼켜진다.
    const option = TTL_OPTIONS[ttlIndex] ?? TTL_OPTIONS[DEFAULT_TTL_INDEX];
    create.mutate(
      { expiresInSeconds: option.seconds },
      { onSuccess: (token) => setCreated(token) },
    );
  };

  const onCopy = async () => {
    if (created === null) return;
    await Clipboard.setStringAsync(created.deeplink);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const onShare = async () => {
    if (created === null) return;
    await Share.share({ message: created.deeplink });
  };

  /**
   * 폐기 — 화면에 띄운 토큰이 폐기 대상이면 카드도 함께 접는다.
   * 훅이 `['group','invites',roomId]` 를 무효화하므로 목록은 알아서 갱신된다.
   */
  const onRevoke = (token: string) => {
    revoke.mutate(
      { token },
      {
        onSuccess: () => {
          if (created?.token === token) setCreated(null);
        },
      },
    );
  };

  // 이미 폐기된 토큰은 목록에서 뺀다 — 서버가 revoked 행을 그대로 내려준다.
  const liveInvites = (invites.data ?? []).filter(
    (inv) => !inv.revoked && inv.token !== created?.token,
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="invite-share-root">
      <View style={styles.header}>
        <Pressable
          testID="invite-back"
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t('Back', '뒤로')}
          hitSlop={8}
          style={styles.headerButton}
        >
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkAccent} />
        </Pressable>
        <Text style={styles.headerTitle}>{t('Invite Link', '초대 링크')}</Text>
        <View style={styles.headerButton} />
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {created === null ? (
          <>
            <Text style={styles.label}>{t('Expires After', '유효 기간')}</Text>
            <View style={styles.chipRow}>
              {TTL_OPTIONS.map((opt, i) => {
                const on = i === ttlIndex;
                return (
                  <Pressable
                    key={opt.label}
                    testID={`ttl-${i}`}
                    onPress={() => setTtlIndex(i)}
                    style={[styles.chip, on && styles.chipOn]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>
                      {t(opt.label, opt.labelKo)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {create.isError ? (
              <Text testID="invite-create-error" style={styles.error}>
                {t(
                  "Couldn't create the invite link. Only the owner and admins can create one.",
                  '초대 링크를 만들지 못했어요. 방장과 관리자만 만들 수 있어요.',
                )}
              </Text>
            ) : null}
            <PrimaryButton
              testID="invite-create"
              label={
                create.isPending
                  ? t('Creating…', '만드는 중…')
                  : t('Create Invite Link', '초대 링크 만들기')
              }
              onPress={onCreate}
              disabled={create.isPending || !isGroup}
              style={styles.cta}
            />
          </>
        ) : (
          <>
            <View style={styles.qrBox}>
              <QRCode value={created.deeplink} size={220} />
            </View>
            <View style={styles.linkBox}>
              <Text testID="invite-link" style={styles.link} numberOfLines={2}>
                {created.deeplink}
              </Text>
            </View>
            <Text style={styles.expiry}>
              {`${t('Expires: ', '만료: ')}${formatExpiry(t, created.expires_at)}`}
            </Text>
            <View style={styles.actions}>
              <Pressable
                testID="invite-copy"
                onPress={() => void onCopy()}
                accessibilityRole="button"
                style={styles.actionBtn}
              >
                <Text style={styles.actionText}>
                  {copied ? t('Copied', '복사됨') : t('Copy', '복사')}
                </Text>
              </Pressable>
              <Pressable
                testID="invite-share"
                onPress={() => void onShare()}
                accessibilityRole="button"
                style={styles.actionBtn}
              >
                <Text style={styles.actionText}>{t('Share', '공유')}</Text>
              </Pressable>
              <Pressable
                testID="invite-revoke"
                onPress={() => onRevoke(created.token)}
                disabled={revoke.isPending}
                accessibilityRole="button"
                style={styles.actionBtn}
              >
                <Text style={[styles.actionText, styles.revoke]}>{t('Revoke', '회수')}</Text>
              </Pressable>
            </View>
            <Text style={styles.help}>
              {t(
                'Anyone who opens this link or QR code in the BINU app can join the group.',
                'BINU 앱에서 이 링크나 QR 코드를 여는 사람은 누구나 그룹에 들어올 수 있어요.',
              )}
              {isSecretGroupRoomId(roomId)
                ? t(
                    ' Even in a secret group, anyone with the link can join, so revoke it when you no longer need it.',
                    ' 비밀 그룹이어도 링크만 있으면 들어올 수 있으니, 필요 없어지면 회수하세요.',
                  )
                : ''}
            </Text>
            <Pressable
              testID="invite-create-another"
              onPress={() => setCreated(null)}
              accessibilityRole="button"
              style={styles.secondary}
            >
              <Text style={styles.secondaryText}>{t('Create Another Link', '새 링크 만들기')}</Text>
            </Pressable>
          </>
        )}

        {/* 살아 있는 초대 목록 — 화면을 나갔다 와도 회수할 수 있어야 한다. */}
        {liveInvites.length > 0 ? (
          <View style={styles.listBox} testID="invite-live-list">
            <Text style={styles.listTitle}>{t('Active Invite Links', '사용 중인 초대 링크')}</Text>
            {liveInvites.map((token) => (
              <View key={token.token} style={styles.listRow}>
                <View style={styles.listText}>
                  <Text style={styles.listLink} numberOfLines={1}>
                    {token.deeplink}
                  </Text>
                  <Text style={styles.listMeta}>
                    {`${t('Expires: ', '만료: ')}${formatExpiry(t, token.expires_at)}`}
                  </Text>
                </View>
                <Pressable
                  testID={`invite-revoke-${token.token}`}
                  onPress={() => onRevoke(token.token)}
                  disabled={revoke.isPending}
                  accessibilityRole="button"
                  accessibilityLabel={t('Revoke invite link', '초대 링크 회수')}
                >
                  <Text style={[styles.actionText, styles.revoke]}>{t('Revoke', '회수')}</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * 서버가 주는 ISO 시각을 사람이 읽는 형식으로. 파싱 실패하면 원문을 그대로 보여
 * 준다 — 화면에서 만료를 숨기는 것보다 못생긴 문자열이 낫다.
 *
 * ⚠️ export 하지 않는다. expo-router 라우트 파일의 named export 는 라우터가 특별
 * 취급하는 이름(`ErrorBoundary` · `unstable_settings`)과 섞인다.
 */
function formatExpiry(t: Translate, isoOrNull: string | null | undefined): string {
  if (!isoOrNull) return t('Never', '만료 없음');
  const ms = Date.parse(isoOrNull);
  if (Number.isNaN(ms)) return isoOrNull;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: redesignColors.divider,
  },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    color: redesignColors.onDarkPrimary,
    fontSize: 18,
    fontFamily: fontFamily.semibold,
  },
  body: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40, gap: 14, alignItems: 'center' },
  label: { alignSelf: 'flex-start', color: redesignColors.onDarkSecondary, fontSize: 13 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignSelf: 'flex-start' },
  chip: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: redesignColors.divider,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipOn: { backgroundColor: redesignColors.lime, borderColor: redesignColors.lime },
  chipText: { color: redesignColors.onDarkPrimary, fontSize: 13, fontFamily: fontFamily.medium },
  chipTextOn: { color: redesignColors.onLimeHeadline },
  cta: { alignSelf: 'stretch', marginTop: 8 },
  error: { alignSelf: 'flex-start', color: dsColor.accent.red.a500, fontSize: 13 },
  // QR 은 흰 바탕이 아니면 스캐너가 못 읽는다 — 여기만 의도적으로 검정 배경을 벗어난다.
  qrBox: { backgroundColor: '#FFFFFF', padding: 18, borderRadius: 16, marginTop: 8 },
  linkBox: {
    alignSelf: 'stretch',
    backgroundColor: redesignColors.surface,
    borderRadius: redesignRadius.sm,
    padding: 14,
  },
  link: { color: redesignColors.onDarkAccent, fontSize: 14, fontFamily: fontFamily.medium },
  expiry: { color: redesignColors.onDarkSecondary, fontSize: 13 },
  actions: { flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
  actionBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: redesignRadius.sm,
    borderWidth: 1,
    borderColor: redesignColors.divider,
    alignItems: 'center',
  },
  actionText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
  revoke: { color: dsColor.accent.red.a500 },
  help: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
    lineHeight: 18,
  },
  secondary: { paddingVertical: 10 },
  secondaryText: {
    color: redesignColors.onDarkAccent,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
  listBox: {
    alignSelf: 'stretch',
    marginTop: 8,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: redesignColors.divider,
    gap: 10,
  },
  listTitle: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    fontFamily: fontFamily.semibold,
  },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  listText: { flex: 1, gap: 2 },
  listLink: { color: redesignColors.onDarkSecondary, fontSize: 12 },
  listMeta: { color: redesignColors.onDarkSecondary, fontSize: 11 },
});
