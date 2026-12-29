import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiRequestError } from '@/api/client';
import { UiIcon } from '@/components/icons/ui-icons';
import { ScreenLockCover } from '@/features/chats/components/screen-lock-cover';
import { CHATS_LIST_ROUTE } from '@/features/chats/entry-routes';
import { useKeyboardLift } from '@/features/chats/use-composer-bottom-inset';
import { useRoomPolicy } from '@/features/chats/use-room-policy';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { dsColor } from '@/theme/design-system';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';

import { submitLimeReport } from './report-api';
import { useLimeReportDraftStore, type LimeReportDraft } from './report-draft-store';
import {
  REPORT_DETAIL_MAX,
  narrowContext,
  reportCategories,
  reportCategoryLabel,
  sameContext,
  type ReportCategory,
} from './report-model';

/**
 * 제보 화면 — 카드의 [제보] 와, 제안이 없을 때 라임이를 누르면 열린다. 오류 유형(펼침 목록)과 상세 설명을 받아 대화와
 * 함께 서버로 보낸다. 제안이 없는 제보는 라임이가 말하지 않은 곳을 알리는 것이라 유형 · 안내 · 입력 힌트만 다르다.
 *
 * 라임이는 메시지를 휴대폰 안에서만 읽는다고 약속하고, 대화는 종단간 암호화다. 그래서 이 화면이 유일한 예외임을
 * 그대로 말한다 — 상대 메시지까지 서버로 가고 AI 학습에 쓰일 수 있다는 안내와 보낼 글 전부를 보여 준 뒤, 그 아래에
 * [제보하기] 를 둔다(보낼 것을 지나야 누를 수 있다). 보여 준 목록이 곧 보내는 목록이다.
 *
 * 스레드는 이 화면 밑에 살아 있어 목록이 계속 바뀐다. 열려 있는 동안 지워지거나 보호로 바뀐 글은 목록에서 빠지고
 * (`refresh`), 누르는 순간에 다시 본다 — 화면이 아직 못 따라왔으면 보내지 않고 고친 목록을 보여 준다. 줄은 빠지기만
 * 한다(`narrowContext`).
 *
 * 스레드의 화면 잠금 가림막은 스레드 화면 안에 그려져 이 화면을 덮지 못한다 — 이 화면이 대화 글을 보여 주므로 따로
 * 건다(댓글 화면과 같다).
 *
 * 제안은 닫지 않는다 — 돌아오면 카드가 그대로 있어 넣기 · 취소를 고를 수 있다.
 */

type Failure = 'limit' | 'other';

export function LimeReportScreen() {
  // 열 때 한 번 받아 둔다 — 스토어는 닫힐 때 비운다.
  const [draft] = useState(() => useLimeReportDraftStore.getState().draft);

  // 초안 없이 열렸다(바깥 링크). 첫 렌더 효과에서 `router.back()` 을 부르면 콜드 스타트에서 내비게이터가 준비되기 전이라
  // 던진다. 돌아갈 곳이 없을 수도 있다.
  if (draft === null) return <Redirect href={CHATS_LIST_ROUTE} />;
  return <ReportForm draft={draft} />;
}

function ReportForm({ draft }: { draft: LimeReportDraft }) {
  const t = useT();
  const { keyboardLift } = useKeyboardLift();
  const policy = useRoomPolicy(draft.roomId);
  const { suggestion } = draft;
  const shown = useLimeReportDraftStore((s) => (s.draft === draft ? s.shown : null)) ?? draft;
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [detail, setDetail] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [listChanged, setListChanged] = useState(false);
  const sendingRef = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      useLimeReportDraftStore.getState().clear(draft);
    };
  }, [draft]);

  const failureText = (kind: Failure) =>
    kind === 'limit'
      ? t(
          "You've reached today's report limit. Please try again tomorrow.",
          '오늘 보낼 수 있는 제보를 다 보냈어요. 내일 다시 시도해 주세요.',
        )
      : t(
          "Couldn't send the report. Please try again.",
          '제보를 보내지 못했어요. 다시 시도해 주세요.',
        );
  const listChangedText = t(
    'The conversation changed, so this list was updated. Check it and press again.',
    '대화가 바뀌어 목록을 고쳤어요. 확인하고 다시 눌러 주세요.',
  );

  const submit = async () => {
    if (category === null || sendingRef.current) return;
    if (!sameContext(narrowContext(shown, draft.current()), shown)) {
      useLimeReportDraftStore.getState().refresh();
      setListChanged(true);
      AccessibilityInfo.announceForAccessibility(listChangedText);
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setFailure(null);
    setListChanged(false);
    try {
      await submitLimeReport(draft, shown, category, detail);
    } catch (err) {
      console.warn('[lime] report failed', err);
      sendingRef.current = false;
      if (mounted.current) {
        const kind = err instanceof ApiRequestError && err.status === 429 ? 'limit' : 'other';
        setSending(false);
        setFailure(kind);
        // `accessibilityLiveRegion` 은 안드로이드 전용이다 — VoiceOver 는 여기서 말해 줘야 실패를 안다.
        AccessibilityInfo.announceForAccessibility(failureText(kind));
      }
      return;
    }
    // 보내는 사이 뒤로 나갔으면 더 나가지 않는다 — 스레드까지 닫히면 안 된다.
    if (mounted.current) router.back();
    draft.onSent();
  };

  const canSubmit = category !== null && !sending;

  return (
    <ScreenLockCover enabled={policy.screenLockRequired}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <KeyboardAvoidingView
          // 안드로이드는 창이 줄지 않아 자판 높이를 직접 바닥 패딩으로 얹는다(`useKeyboardLift`).
          style={[
            styles.flex,
            Platform.OS === 'android' && keyboardLift > 0 ? { paddingBottom: keyboardLift } : null,
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={styles.header}>
            <Pressable
              testID="lime-report-back"
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel={t('Back', '뒤로')}
              hitSlop={8}
              style={styles.back}
            >
              <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
            </Pressable>
            <Text style={styles.title}>{t('Report to Lime', '라임이 제보')}</Text>
          </View>

          <ScrollView
            testID="lime-report-scroll"
            style={styles.flex}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.label}>{t('Error type', '오류 유형')}</Text>
            <Pressable
              testID="lime-report-category"
              onPress={() => setMenuOpen((open) => !open)}
              accessibilityRole="combobox"
              accessibilityLabel={t('Error type', '오류 유형')}
              accessibilityValue={category ? { text: reportCategoryLabel(category) } : undefined}
              accessibilityState={{ expanded: menuOpen }}
              style={styles.field}
            >
              <Text style={category ? styles.fieldText : styles.placeholder} numberOfLines={1}>
                {category
                  ? reportCategoryLabel(category)
                  : t('Choose a type', '유형을 골라 주세요')}
              </Text>
              <UiIcon name="chevronDown" size={20} color={redesignColors.onDarkSecondary} />
            </Pressable>
            {menuOpen ? (
              <View style={styles.menu} testID="lime-report-category-menu">
                {reportCategories(suggestion?.kind ?? null).map((code) => (
                  <Pressable
                    key={code}
                    testID={`lime-report-category-${code}`}
                    onPress={() => {
                      setCategory(code);
                      setMenuOpen(false);
                    }}
                    accessibilityRole="menuitem"
                    accessibilityState={{ selected: code === category }}
                    style={styles.option}
                  >
                    <Text style={styles.fieldText}>{reportCategoryLabel(code)}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            <Text style={styles.label}>{t('Details (optional)', '상세 설명 (선택)')}</Text>
            <TextInput
              testID="lime-report-detail"
              style={styles.detail}
              value={detail}
              onChangeText={setDetail}
              placeholder={
                suggestion
                  ? t('Tell us what went wrong', '어떤 점이 틀렸는지 적어 주세요')
                  : t(
                      'Tell us what Lime should have noticed',
                      '라임이가 무엇을 챙겨 줬으면 했는지 적어 주세요',
                    )
              }
              placeholderTextColor={redesignColors.onDarkPlaceholder}
              maxLength={REPORT_DETAIL_MAX}
              multiline
              textAlignVertical="top"
              accessibilityLabel={t('Details', '상세 설명')}
            />

            <View style={styles.notice} testID="lime-report-notice">
              <Text style={styles.noticeText} lineBreakStrategyIOS="hangul-word">
                {suggestion
                  ? t(
                      "If you send this report, Lime's suggestion and the conversation below, including the other person's messages, go to the server and may be used to train the AI.",
                      '제보하면 라임이의 제안과 아래 대화(상대방 메시지 포함)가 서버로 전송되고, AI 학습에 쓰일 수 있어요.',
                    )
                  : t(
                      "If you send this report, the conversation below, including the other person's messages, goes to the server and may be used to train the AI.",
                      '제보하면 아래 대화(상대방 메시지 포함)가 서버로 전송되고, AI 학습에 쓰일 수 있어요.',
                    )}
              </Text>
              <Text style={styles.noticeHint} lineBreakStrategyIOS="hangul-word">
                {t(
                  'Disappearing messages, protected messages and photos are not sent.',
                  '사라지는 메시지 · 보호된 메시지 · 사진은 보내지 않아요.',
                )}
              </Text>
            </View>

            <Text style={styles.label}>{t('Conversation to send', '함께 보낼 대화')}</Text>
            {shown.messages.length > 0 ? (
              <View style={styles.messages} testID="lime-report-messages">
                {shown.messages.map((m, i) => (
                  <View
                    key={m.messageId}
                    style={styles.message}
                    testID={`lime-report-message-${i}`}
                  >
                    <Text style={m.role === 'me' ? styles.roleMe : styles.rolePeer}>
                      {m.role === 'me' ? t('Me', '나') : t('Other', '상대')}
                    </Text>
                    <Text style={styles.messageText}>{m.text}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={styles.noMessages} testID="lime-report-no-messages">
                {t('No conversation will be sent.', '함께 보낼 대화가 없어요.')}
              </Text>
            )}

            {listChanged ? (
              <Text
                style={styles.noticeHint}
                testID="lime-report-list-changed"
                accessibilityLiveRegion="polite"
              >
                {listChangedText}
              </Text>
            ) : null}

            {failure ? (
              <Text
                style={styles.error}
                testID="lime-report-error"
                accessibilityLiveRegion="polite"
              >
                {failureText(failure)}
              </Text>
            ) : null}

            <Pressable
              testID="lime-report-submit"
              onPress={() => void submit()}
              disabled={!canSubmit}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSubmit, busy: sending }}
              style={[styles.submit, !canSubmit && styles.submitOff]}
            >
              <Text style={styles.submitText}>
                {sending ? t('Sending…', '보내는 중…') : t('Send report', '제보하기')}
              </Text>
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ScreenLockCover>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 8,
    paddingRight: 20,
    paddingBottom: 10,
  },
  back: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { color: redesignColors.onDarkPrimary, fontSize: 20, fontFamily: fontFamily.bold },
  body: { paddingHorizontal: 20, paddingBottom: 24, gap: 10 },
  label: {
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.semibold,
    marginTop: 8,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: redesignSurfaces.field,
  },
  fieldText: {
    flexShrink: 1,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  placeholder: {
    flexShrink: 1,
    color: redesignColors.onDarkPlaceholder,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  menu: { borderRadius: 8, backgroundColor: redesignColors.surface, overflow: 'hidden' },
  option: { paddingHorizontal: 14, paddingVertical: 13 },
  detail: {
    minHeight: 96,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: redesignSurfaces.field,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  notice: {
    marginTop: 8,
    padding: 14,
    gap: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: redesignColors.lime,
    backgroundColor: redesignColors.surface,
  },
  noticeText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    lineHeight: 14 * 1.5,
    fontFamily: fontFamily.semibold,
  },
  noticeHint: {
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    lineHeight: 13 * 1.5,
    fontFamily: fontFamily.regular,
  },
  messages: { borderRadius: 8, backgroundColor: redesignColors.surface, padding: 14, gap: 12 },
  message: { gap: 2 },
  roleMe: { color: redesignColors.lime, fontSize: 12, fontFamily: fontFamily.semibold },
  rolePeer: {
    color: redesignColors.onDarkSecondary,
    fontSize: 12,
    fontFamily: fontFamily.semibold,
  },
  messageText: {
    color: redesignColors.onDarkPrimary,
    fontSize: 14,
    lineHeight: 14 * 1.45,
    fontFamily: fontFamily.regular,
  },
  noMessages: {
    color: redesignColors.onDarkSecondary,
    fontSize: 14,
    fontFamily: fontFamily.regular,
  },
  error: { color: dsColor.accent.red.a500, fontSize: 14, fontFamily: fontFamily.medium },
  submit: {
    height: 52,
    marginTop: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignColors.ctaBackground,
  },
  submitOff: { opacity: 0.4 },
  submitText: { color: redesignColors.ctaText, fontSize: 16, fontFamily: fontFamily.bold },
});
