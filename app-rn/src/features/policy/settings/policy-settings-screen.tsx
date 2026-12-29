import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { ActionSheet } from '@/components/action-sheet';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useT, type Translate } from '@/features/i18n/language-store';
import { SettingsSubpage, settingsStyles } from '@/features/settings/components/settings-subpage';
import { useAuthStore } from '@/store/auth-store';
import { redesignColors } from '@/theme/redesign';

import { baseCards } from '../compile';
import { parsePolicyText, POLICY_NO_RULE } from '../parse';
import { PolicyFileError, pickPolicyFile, sharePresetFile } from '../policy-file-io';
import { summarizePolicy, usePolicyStore, type PolicyImportResult } from '../policy-store';
import { ensurePolicyVectorsIfReady } from '../policy-vectors';
import { PRESET_SLUG } from '../presets/presets';
import {
  POLICY_SECTION,
  PRESET_JOBS,
  type CompiledPolicy,
  type PolicySection,
  type PresetJob,
} from '../types';

import { PolicyEmbeddingRow } from './policy-embedding-row';
import { PolicyGlyph, type PolicyGlyphName } from './policy-glyph';
import {
  parts,
  POLICY_DANGER,
  PolicyButton,
  PolicyFootnote,
  PolicyKV,
  PolicyLinkRow,
  PolicySkipNote,
} from './policy-settings-parts';

/**
 * 설정 › 보안 파일 (11/13 목업 01–03) — 세 상태:
 * - 아직 없음: 짧은 안내, 예시 선택(공무원 · 회사원 · 변호사), 예시 파일 받기 · 파일 올리기.
 * - 가져옴: 요약(이름 · 직군 · 항목 · 바로 경고 · AI 확인 · 가져온 날짜), 뺀 곳, 항목 목록, 다시 올리기 · 지우기.
 * - 가져오지 못함: 이유 하나, 다시 올리기 · 예시 파일 받기, 지금 쓰는 것(전에 올린 파일은 그대로 쓴다).
 *
 * 파일은 휴대폰 안에서만 읽고(항목 · 용어 해시 · 정규식으로 바꾼 뒤) 원본은 남기지 않는다. 보안 파일은
 * 사용자당 하나라, 이미 있으면 바꾸기 전에 한 번 묻는다.
 */

/** 바꾸기 전에 물어볼 일 — 예시 적용은 바로, 올린 파일은 이미 읽어 둔 글로. */
type ReplaceRequest =
  | { kind: 'preset'; job: PresetJob }
  | { kind: 'file'; fileName: string; text: string };

/** 가져오지 못한 까닭 — 화면에는 이유 하나만. */
interface ImportFailure {
  fileName: string | null;
  message: string;
}

const PRESET_ICON: Readonly<Record<PresetJob, PolicyGlyphName>> = {
  공무원: 'landmark',
  회사원: 'building',
  변호사: 'scale',
};

export function PolicySettingsScreen() {
  const t = useT();
  const username = useAuthStore((s) => s.username);
  const hydrated = usePolicyStore((s) => s.hydrated);
  const policy = usePolicyStore((s) => s.policy);

  const [failure, setFailure] = useState<ImportFailure | null>(null);
  const [busy, setBusy] = useState(false);
  // 연타 막기 — state 는 다음 렌더부터라 같은 tick 의 두 번째 탭을 못 막는다.
  const busyRef = useRef(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [replace, setReplace] = useState<ReplaceRequest | null>(null);

  useEffect(() => {
    if (username) void usePolicyStore.getState().hydrate(username);
  }, [username]);

  const runImport = useCallback(
    async (fileName: string | null, work: () => Promise<PolicyImportResult>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      try {
        const result = await work();
        if (!result.ok) {
          setFailure({
            fileName,
            message: result.errors[0]?.message ?? t("Couldn't import.", '가져오지 못했어요.'),
          });
          return;
        }
        setFailure(null);
        // 항목 검색 벡터는 가져올 때 미리 — 모델이 없으면 그냥 넘어가고 검사 때 다시 본다.
        void ensurePolicyVectorsIfReady();
        useToastStore.getState().show(t('Security file imported', '보안 파일을 가져왔어요'), {
          variant: TOAST_VARIANT.success,
          placement: TOAST_PLACEMENT.top,
        });
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [t],
  );

  const applyRequest = useCallback(
    (req: ReplaceRequest) =>
      req.kind === 'preset'
        ? runImport(null, () => usePolicyStore.getState().applyPreset(req.job))
        : runImport(req.fileName, () =>
            usePolicyStore
              .getState()
              .importText(req.text, { kind: 'file', fileName: req.fileName }),
          ),
    [runImport],
  );

  const onPreset = useCallback(
    (job: PresetJob) => {
      if (busyRef.current) return;
      const req: ReplaceRequest = { kind: 'preset', job };
      if (usePolicyStore.getState().policy !== null) setReplace(req);
      else void applyRequest(req);
    },
    [applyRequest],
  );

  // 고른 파일은 먼저 읽어 본다 — 막힌 파일이면 바꿀지 묻지 않고 이유만 보여 준다(지금 파일은 그대로).
  const onUpload = useCallback(async () => {
    if (busyRef.current) return;
    // 고르는 동안에도 잠근다 — 두 번 누르면 iOS 는 두 번째 피커를 "이미 고르는 중" 으로 거절한다.
    busyRef.current = true;
    let picked: { fileName: string; text: string } | null;
    try {
      picked = await pickPolicyFile();
    } catch (err) {
      setFailure(
        err instanceof PolicyFileError
          ? { fileName: err.fileName, message: err.message }
          : { fileName: null, message: t("Couldn't read the file.", '파일을 읽지 못했어요.') },
      );
      return;
    } finally {
      busyRef.current = false;
    }
    if (picked === null) return;
    const parsed = parsePolicyText(picked.text, 'my', picked.fileName);
    if (parsed.errors.length > 0) {
      setFailure({ fileName: picked.fileName, message: parsed.errors[0].message });
      return;
    }
    const req: ReplaceRequest = { kind: 'file', fileName: picked.fileName, text: picked.text };
    if (usePolicyStore.getState().policy !== null) setReplace(req);
    else void applyRequest(req);
  }, [applyRequest, t]);

  const onShare = useCallback(
    async (job: PresetJob) => {
      try {
        const shared = await sharePresetFile(
          job,
          t('Share example security file', '예시 보안 파일 보내기'),
        );
        if (!shared) {
          useToastStore
            .getState()
            .show(t("Sharing isn't available on this device", '이 기기에서는 내보낼 수 없어요'));
        }
      } catch {
        useToastStore
          .getState()
          .show(t("Couldn't export the example file", '예시 파일을 내보내지 못했어요'));
      }
    },
    [t],
  );

  const onRemove = useCallback(async () => {
    setRemoveOpen(false);
    try {
      await usePolicyStore.getState().remove();
      setFailure(null);
      useToastStore.getState().show(t('Security file removed', '보안 파일을 지웠어요'), {
        variant: TOAST_VARIANT.success,
        placement: TOAST_PLACEMENT.top,
      });
    } catch {
      useToastStore
        .getState()
        .show(t("Couldn't remove it. Try again later", '지우지 못했어요. 잠시 후 다시 해 주세요'));
    }
  }, [t]);

  const upload = () => void onUpload();
  const share = () => setShareOpen(true);

  return (
    <SettingsSubpage
      title={t('Security file', '보안 파일')}
      testID="settings-policy-screen"
      overlay={
        <>
          <ActionSheet
            visible={shareOpen}
            title={t('Example file', '예시 파일 받기')}
            subtitle={t(
              'Edit it to fit your work, then upload it here.',
              '내 업무에 맞게 고쳐서 여기서 올려 주세요.',
            )}
            testIDPrefix="policy-share"
            closeLabel={t('Close', '닫기')}
            onClose={() => setShareOpen(false)}
            actions={PRESET_JOBS.map((job) => ({
              key: PRESET_SLUG[job],
              label: t(`${jobLabelEn(job)} example`, `${job} 예시`),
              icon: 'scrollText' as const,
              onPress: () => void onShare(job),
            }))}
          />
          <ConfirmDialog
            visible={removeOpen}
            title={t('Remove file', '파일 지우기')}
            body={t(
              'Only the built-in BINU items will stay on.',
              '지우면 BINU 기본 항목만 켜져요.',
            )}
            confirmLabel={t('Remove', '지우기')}
            testIDPrefix="policy-remove"
            onConfirm={() => void onRemove()}
            onDismiss={() => setRemoveOpen(false)}
          />
          <ConfirmDialog
            visible={replace !== null}
            title={t('Replace file', '파일 바꾸기')}
            body={t('Replace the current security file?', '지금 보안 파일을 바꿀까요?')}
            confirmLabel={t('Replace', '바꾸기')}
            testIDPrefix="policy-replace"
            onConfirm={() => {
              const req = replace;
              setReplace(null);
              if (req !== null) void applyRequest(req);
            }}
            onDismiss={() => setReplace(null)}
          />
        </>
      }
    >
      {failure !== null ? (
        <FailureBody
          failure={failure}
          policy={policy}
          busy={busy}
          onUpload={upload}
          onShare={share}
        />
      ) : policy !== null ? (
        <LoadedBody
          policy={policy}
          busy={busy}
          onUpload={upload}
          onRemove={() => setRemoveOpen(true)}
          onShare={share}
        />
      ) : (
        <EmptyBody
          hydrated={hydrated}
          busy={busy}
          onPreset={onPreset}
          onUpload={upload}
          onShare={share}
        />
      )}
      {failure === null ? <PolicyEmbeddingRow /> : null}
      <PolicyFootnote />
    </SettingsSubpage>
  );
}

// ── 01 아직 없음 ─────────────────────────────────────────────────────────────

function EmptyBody({
  hydrated,
  busy,
  onPreset,
  onUpload,
  onShare,
}: {
  hydrated: boolean;
  busy: boolean;
  onPreset: (job: PresetJob) => void;
  onUpload: () => void;
  onShare: () => void;
}) {
  const t = useT();
  return (
    <>
      <View style={settingsStyles.card} testID="policy-intro">
        <Text style={parts.cardHeadline}>
          {hydrated
            ? t('No file uploaded yet', '아직 올린 파일이 없어요')
            : t('Loading…', '불러오는 중…')}
        </Text>
        <Text style={parts.para} lineBreakStrategyIOS="hangul-word">
          {t(
            'Upload your security rules and your phone will vibrate when a chat breaks one.',
            '보안 수칙을 올려 두면, 채팅에서 어길 때 진동으로 알려 드려요.',
          )}
        </Text>
        <View style={parts.hair} />
        <Text style={parts.paraSmall} lineBreakStrategyIOS="hangul-word">
          {t(
            'Resident registration numbers and verification codes are flagged even without a file.',
            '주민등록번호 · 인증번호는 파일이 없어도 알려 드려요.',
          )}
        </Text>
      </View>

      <Text style={settingsStyles.sectionLabel}>{t('Pick an example', '예시 선택')}</Text>
      <View style={settingsStyles.card} testID="policy-examples">
        <View style={parts.choiceRow}>
          {PRESET_JOBS.map((job) => (
            <Pressable
              key={job}
              testID={`policy-preset-${PRESET_SLUG[job]}`}
              accessibilityRole="button"
              accessibilityLabel={t(`Use the ${jobLabelEn(job)} example`, `${job} 예시 쓰기`)}
              onPress={() => onPreset(job)}
              style={parts.choice}
            >
              <PolicyGlyph name={PRESET_ICON[job]} size={24} />
              <Text style={parts.choiceLabel}>{t(jobLabelEn(job), job)}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={parts.paraSmall} lineBreakStrategyIOS="hangul-word">
          {t(
            'Each file lists the usual rules people in that job keep.',
            '직군별로 지켜야 하는 일반적인 프로토콜이 적힌 파일이에요.',
          )}
        </Text>
      </View>

      <Text style={settingsStyles.sectionLabel}>
        {t('Edit and upload your own', '직접 고쳐서 올리기')}
      </Text>
      <ShareExampleRow onShare={onShare} />
      <PolicyLinkRow
        testID="policy-upload"
        icon="upload"
        label={busy ? t('Importing…', '가져오는 중…') : t('Upload a file', '파일 올리기')}
        sub={t('.md or .txt file, up to 200KB', '.md · .txt 파일, 200KB 이하')}
        onPress={onUpload}
      />
    </>
  );
}

function ShareExampleRow({ onShare }: { onShare: () => void }) {
  const t = useT();
  return (
    <PolicyLinkRow
      testID="policy-share-example"
      icon="download"
      label={t('Get an example file', '예시 파일 받기')}
      sub={t('Get an example and edit it for your work', '예시를 받아 내 업무에 맞게 고쳐요')}
      onPress={onShare}
    />
  );
}

// ── 02 가져옴 ───────────────────────────────────────────────────────────────

function LoadedBody({
  policy,
  busy,
  onUpload,
  onRemove,
  onShare,
}: {
  policy: CompiledPolicy;
  busy: boolean;
  onUpload: () => void;
  onRemove: () => void;
  onShare: () => void;
}) {
  const t = useT();
  const s = summarizePolicy(policy);
  const base = baseCards().length;
  return (
    <>
      <View style={settingsStyles.card} testID="policy-summary">
        <View style={parts.summaryHead}>
          <PolicyGlyph name="fileCheck" color={redesignColors.onDarkAccent} />
          <View style={parts.flex}>
            <Text style={parts.summaryName} numberOfLines={1}>
              {policy.name}
            </Text>
            <Text style={parts.summaryWhere}>
              {t('The original file was deleted after import', '원본 파일은 가져온 뒤 지웠어요')}
            </Text>
          </View>
          <View style={parts.onTag}>
            <Text style={parts.onTagText}>{t('In use', '사용 중')}</Text>
          </View>
        </View>
        <View style={parts.hair} />
        <View style={parts.kvList}>
          <PolicyKV k={t('Name', '이름')} v={policy.name} />
          <PolicyKV k={t('Job', '직군')} v={t(jobLabelEn(policy.job), policy.job)} />
          <PolicyKV k={t('Items', '항목')} v={t(`${s.cards}`, `${s.cards}개`)} />
          <PolicyKV
            k={t('Warn now', '바로 경고')}
            v={sectionValue(policy, POLICY_SECTION.now, s.nowItems, t)}
          />
          <PolicyKV
            k={t('AI check', 'AI 확인')}
            v={sectionValue(policy, POLICY_SECTION.check, s.checkItems, t)}
          />
          <PolicyKV
            k={t('Imported', '가져온 날짜')}
            v={t(formatDate(policy.importedAt, 'en'), formatDate(policy.importedAt, 'ko'))}
          />
        </View>
      </View>

      {policy.skipped !== undefined && policy.skipped.total > 0 ? (
        <PolicySkipNote skipped={policy.skipped} />
      ) : null}

      <Text style={settingsStyles.sectionLabel}>
        {t(`${s.cards} ${s.cards === 1 ? 'item' : 'items'}`, `항목 ${s.cards}개`)}
      </Text>
      <View style={[settingsStyles.card, parts.listCard]} testID="policy-card-list">
        {policy.cards.map((card, i) => (
          <View key={card.id} style={[parts.listRow, i > 0 && parts.listRowLine]}>
            <Text style={parts.listNo}>{i + 1}</Text>
            <Text style={parts.listTitle}>{card.title}</Text>
          </View>
        ))}
        <View style={[parts.listRow, policy.cards.length > 0 && parts.listRowLine]}>
          <Text style={parts.listNo}>+</Text>
          <Text style={parts.listBase} lineBreakStrategyIOS="hangul-word">
            {t(
              `The ${base} BINU basic items are always on too`,
              `BINU 기본 항목 ${base}개는 늘 함께 켜져 있어요`,
            )}
          </Text>
        </View>
      </View>

      <View style={parts.btnRow}>
        <PolicyButton
          testID="policy-upload"
          icon="refresh"
          label={busy ? t('Importing…', '가져오는 중…') : t('Upload again', '다시 올리기')}
          onPress={onUpload}
        />
        <PolicyButton
          testID="policy-remove"
          icon="trash"
          label={t('Remove', '지우기')}
          onPress={onRemove}
          danger
        />
      </View>
      <ShareExampleRow onShare={onShare} />
    </>
  );
}

// ── 03 가져오지 못함 ─────────────────────────────────────────────────────────

function FailureBody({
  failure,
  policy,
  busy,
  onUpload,
  onShare,
}: {
  failure: ImportFailure;
  policy: CompiledPolicy | null;
  busy: boolean;
  onUpload: () => void;
  onShare: () => void;
}) {
  const t = useT();
  return (
    <>
      <View
        style={[settingsStyles.card, parts.errCard]}
        testID="policy-errors"
        accessibilityLiveRegion="polite"
      >
        <View style={parts.summaryHead}>
          <PolicyGlyph name="fileX" color={POLICY_DANGER} />
          <View style={parts.flex}>
            <Text style={parts.summaryName}>{t("Couldn't import", '가져오지 못했어요')}</Text>
            {failure.fileName ? (
              <Text style={parts.summaryWhere} numberOfLines={1}>
                {failure.fileName}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={parts.hair} />
        <Text style={parts.reason} lineBreakStrategyIOS="hangul-word">
          {failure.message}
        </Text>
        {failure.message === POLICY_NO_RULE ? (
          <Text style={parts.paraSmall} lineBreakStrategyIOS="hangul-word">
            {t(
              "Each item just needs one '규칙:' line. Everything else can be left empty.",
              "항목마다 '규칙:' 한 줄만 있으면 가져올 수 있어요. 나머지는 비어 있어도 괜찮아요.",
            )}
          </Text>
        ) : null}
      </View>

      <View style={parts.btnRow}>
        <PolicyButton
          testID="policy-upload"
          icon="upload"
          label={busy ? t('Importing…', '가져오는 중…') : t('Upload again', '다시 올리기')}
          onPress={onUpload}
          primary
        />
        <PolicyButton
          testID="policy-share-example"
          icon="download"
          label={t('Get an example', '예시 파일 받기')}
          onPress={onShare}
        />
      </View>

      <View style={[settingsStyles.card, parts.nowCard]} testID="policy-now">
        {policy === null ? (
          <>
            <Text style={parts.nowTitle}>
              {t('No file in use now', '지금은 올린 파일이 없어요')}
            </Text>
            <Text style={parts.paraSmall} lineBreakStrategyIOS="hangul-word">
              {t(
                'Only resident registration numbers and verification codes are flagged.',
                '주민등록번호 · 인증번호만 알려 드려요.',
              )}
            </Text>
          </>
        ) : (
          <>
            <Text style={parts.nowTitle}>
              {t('Your previous file is still in use', '전에 올린 파일을 그대로 써요')}
            </Text>
            <Text style={parts.paraSmall} numberOfLines={1}>
              {t(
                `${policy.name} · ${policy.cards.length} ${policy.cards.length === 1 ? 'item' : 'items'}`,
                `${policy.name} · 항목 ${policy.cards.length}개`,
              )}
            </Text>
          </>
        )}
      </View>
    </>
  );
}

// ── 공통 ──────────────────────────────────────────────────────────────────────

/** 바로 경고 · AI 확인 값 — 형식이 있으면 이름을 붙인다(`1개 (사건번호 형식)`). */
function sectionValue(
  policy: CompiledPolicy,
  section: PolicySection,
  count: number,
  t: Translate,
): string {
  const names = policy.patterns.filter((p) => p.section === section).map((p) => p.name);
  if (names.length === 0) return t(`${count}`, `${count}개`);
  const more = names.length < count;
  return t(
    `${count} (${names.join(' · ')} format${more ? ' and more' : ''})`,
    `${count}개 (${names.join(' · ')} 형식${more ? ' 포함' : ''})`,
  );
}

const JOB_EN: Readonly<Record<string, string>> = {
  공무원: 'Public servant',
  회사원: 'Office worker',
  변호사: 'Lawyer',
  기본: 'Basic',
  기타: 'Other',
};

function jobLabelEn(job: string): string {
  return JOB_EN[job] ?? job;
}

function formatDate(ms: number, lang: 'en' | 'ko'): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  if (lang === 'ko') return `${y}년 ${m}월 ${day}일`;
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
