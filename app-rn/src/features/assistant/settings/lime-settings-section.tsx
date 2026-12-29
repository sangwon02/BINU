import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { useConversationList } from '@/api/hooks/useConversations';
import { chatRowKey, toConversationRow, withPeerDisplayTitle } from '@/features/chats/chats-model';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';
import { useAuthStore } from '@/store/auth-store';

import { assistantService, type EngineMode } from '../assistant-service';
import {
  LEAD_MINUTE_CHOICES,
  useAssistantSettingsStore,
  type CompanionVisibility,
} from '../assistant-settings-store';
import { openSuggestions, useAssistantStore } from '../assistant-store';
import { useCurrentModelSpec } from '../engine/current-model';
import { useModelDownloadStore } from '../engine/model-download-store';

/**
 * 설정의 ‘라임이’ 구역 — AI 를 켠 방, 보이기, 제안 스위치, 휴대폰 캘린더, 약속 전 알림 시점, AI 모델.
 * 구역 제목을 7번 누르면 엔진 고르기(시연용: 대본 · 규칙 · 모델)가 나온다. 개발 빌드는 처음부터 보인다.
 */

const DEV_TAPS = 7;

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  testID,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  testID: string;
}) {
  return (
    <View style={styles.segmented} testID={testID}>
      {options.map((o) => (
        <Pressable
          key={String(o.value)}
          onPress={() => onChange(o.value)}
          accessibilityRole="button"
          accessibilityState={{ selected: o.value === value }}
          style={[styles.segment, o.value === value && styles.segmentOn]}
          testID={`${testID}-${o.value}`}
        >
          <Text style={[styles.segmentText, o.value === value && styles.segmentTextOn]}>
            {o.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function SwitchRow({
  label,
  hint,
  value,
  onChange,
  testID,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  testID: string;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowTextBox}>
        <Text style={styles.rowText}>{label}</Text>
        {hint ? <Text style={styles.rowSubtext}>{hint}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: redesignColors.lime, false: '#3A3A3A' }}
        thumbColor={redesignColors.onDarkPrimary}
        accessibilityLabel={label}
        testID={testID}
      />
    </View>
  );
}

export function LimeSettingsSection() {
  const t = useT();
  const settings = useAssistantSettingsStore();
  const download = useModelDownloadStore((s) => s.state);
  // 지금 모델 — 서버의 서명된 매니페스트로 바뀌면 다시 그린다.
  const spec = useCurrentModelSpec();
  const [modelReady, setModelReady] = useState<boolean | null>(null);
  // 받다 만 조각(.part)이 있다 — 끊김 · 공간 부족 뒤에도 남겨 이어받으므로, 버릴 수 있게 지우기를 함께 보인다.
  const [hasPartial, setHasPartial] = useState(false);
  // 앱이 쓰지 않는 옛 모델 파일이 남았다 — 새 모델 제안은 AI 를 켠 방에서만 물으므로 여기서도 지울 수 있게 한다.
  const [hasOther, setHasOther] = useState(false);
  // 새 모델을 받기 전이라도 형식이 같은 옛 모델이 있으면 그것으로 판정한다 — 문구가 ‘규칙’ 이라고 하지 않게.
  const [usingOlder, setUsingOlder] = useState(false);
  const refreshModel = useCallback(() => {
    void assistantService.refreshModelState().then((ready) => {
      setModelReady(ready);
      setUsingOlder(assistantService.usingOlderModel());
    });
    void assistantService.modelStore
      .state()
      .then((s) => setHasPartial(s.kind === 'partial'))
      .catch(() => setHasPartial(false));
    void assistantService.modelStore
      .hasOtherModel()
      .then(setHasOther)
      .catch(() => setHasOther(false));
  }, []);
  const [taps, setTaps] = useState(__DEV__ ? DEV_TAPS : 0);
  const [engine, setEngine] = useState<EngineMode>(assistantService.engineMode);
  const username = useAuthStore((s) => s.username);
  const conversations = useConversationList();
  const resolveName = useUserDisplayName();

  const hydrate = settings.hydrate;
  useEffect(() => {
    void hydrate();
    // 받기가 끝나거나 멈추면 · 지금 모델이 바뀌면 다시 본다.
    refreshModel();
  }, [hydrate, download.kind, refreshModel, spec.id]);

  // 열 때마다 서버에 지금 모델을 묻는다(10분 간격을 기다리지 않는다) — 바뀌면 위 `spec` 이 따라 바뀐다.
  useEffect(() => {
    void assistantService.syncCurrentModel({ force: true }).catch(() => undefined);
  }, []);

  // 방 이름은 대화 목록과 같게 — 친구가 아닌 사람의 1:1 은 제목이 내부 아이디라 같은 리졸버로 닉네임을 찾는다.
  const aiRooms = useMemo(() => {
    const titles = new Map<string, string>();
    for (const summary of conversations.list) {
      const row = withPeerDisplayTitle(toConversationRow(summary, username, t), resolveName);
      titles.set(chatRowKey(row), row.title);
    }
    return Object.keys(settings.aiRooms).map((key) => ({
      key,
      title: titles.get(key) ?? key.replace(/^[a-z]+:/, ''),
    }));
  }, [settings.aiRooms, conversations.list, username, t, resolveName]);

  const modelLine =
    download.kind === 'downloading'
      ? t(
          `Downloading ${Math.floor((download.received / Math.max(1, download.total)) * 100)}%`,
          `받는 중 ${Math.floor((download.received / Math.max(1, download.total)) * 100)}%`,
        )
      : download.kind === 'error'
        ? download.freeUp
          ? t(
              `Not enough storage — free up ${(Math.ceil(download.freeUp / 1e8) / 10).toFixed(1)}GB`,
              `저장 공간 부족 — ${(Math.ceil(download.freeUp / 1e8) / 10).toFixed(1)}GB 를 비워 주세요`,
            )
          : usingOlder
            ? t(
                'Download failed — Lime uses the current model for now',
                '받기 실패 — 그동안 지금 모델로 챙겨요',
              )
            : t('Download failed — Lime uses rules for now', '받기 실패 — 그동안 규칙으로 챙겨요')
        : download.kind === 'paused'
          ? t('Paused', '멈춤')
          : modelReady
            ? t('Ready', '준비됨')
            : usingOlder
              ? t(
                  'New model not downloaded — Lime uses the current model',
                  '새 모델 없음 — 지금 모델로 챙겨요',
                )
              : t('Not downloaded — Lime uses rules', '없음 — 규칙으로 챙겨요');

  return (
    <>
      <Text
        style={styles.sectionLabel}
        onPress={() => setTaps((n) => n + 1)}
        testID="settings-lime-title"
      >
        {t('Lime (AI)', '라임이 (AI)')}
      </Text>
      <View style={styles.card} testID="settings-lime">
        <Text style={styles.rowText}>{t('Show Lime', '라임이 보이기')}</Text>
        <Segmented<CompanionVisibility>
          value={settings.visibility}
          options={[
            { value: 'always', label: t('Always', '항상') },
            { value: 'alerts', label: t('Only to alert', '알릴 때만') },
          ]}
          onChange={(visibility) => void settings.update({ visibility })}
          testID="settings-lime-visibility"
        />
        <SwitchRow
          label={t('Calendar suggestions', '캘린더 제안')}
          value={settings.calendarSuggestions}
          onChange={(calendarSuggestions) => void settings.update({ calendarSuggestions })}
          testID="settings-lime-calendar"
        />
        <SwitchRow
          label={t('Also save to phone calendar', '휴대폰 캘린더에도 저장')}
          value={settings.phoneCalendar}
          onChange={(phoneCalendar) => void settings.update({ phoneCalendar })}
          testID="settings-lime-phone-calendar"
        />
        <Text style={styles.rowText}>{t('Remind me before a plan', '약속 전 알림')}</Text>
        <Segmented
          value={settings.leadMinutes}
          options={LEAD_MINUTE_CHOICES.map((m) => ({
            value: m,
            label:
              m === 60
                ? t('1 hour', '1시간')
                : m === 90
                  ? t('1.5 hours', '1시간 30분')
                  : t('30 min', '30분'),
          }))}
          onChange={(leadMinutes) => void settings.update({ leadMinutes })}
          testID="settings-lime-lead"
        />
        <SwitchRow
          label={t('Self-driving bus suggestions', '자율주행 버스 제안')}
          hint={t('Location is not used yet.', '위치는 아직 쓰지 않아요.')}
          value={settings.busSuggestions}
          onChange={(busSuggestions) => void settings.update({ busSuggestions })}
          testID="settings-lime-bus"
        />

        <View style={styles.divider} />
        <View style={styles.row}>
          <View style={styles.rowTextBox}>
            <Text style={styles.rowText}>{t('AI model', 'AI 모델')}</Text>
            <Text style={styles.rowSubtext} testID="settings-lime-model-state">
              {modelLine}
            </Text>
            <Text style={styles.rowSubtext}>
              {`${spec.id} · ${spec.stage} · ${(spec.bytes / 1e9).toFixed(1)}GB`}
            </Text>
          </View>
          {download.kind === 'downloading' ? (
            <Pressable
              onPress={() => void assistantService.pauseDownload().catch(() => undefined)}
              style={styles.smallButton}
              accessibilityRole="button"
              testID="settings-lime-model-pause"
            >
              <Text style={styles.smallButtonText}>{t('Pause', '멈춤')}</Text>
            </Pressable>
          ) : (
            <View style={styles.buttonPair}>
              {(modelReady || hasPartial || hasOther) && (
                <Pressable
                  onPress={() =>
                    void assistantService.modelStore
                      .remove()
                      .then(() => assistantService.modelStore.removeOtherModels())
                      .then(refreshModel)
                  }
                  style={styles.smallButton}
                  accessibilityRole="button"
                  testID="settings-lime-model-remove"
                >
                  <Text style={styles.smallButtonText}>{t('Delete', '지우기')}</Text>
                </Pressable>
              )}
              {!modelReady && (
                <Pressable
                  onPress={() => void assistantService.downloadModel()}
                  style={[styles.smallButton, styles.smallButtonLime]}
                  accessibilityRole="button"
                  testID="settings-lime-model-download"
                >
                  <Text style={[styles.smallButtonText, styles.smallButtonTextLime]}>
                    {t('Download', '받기')}
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </View>

        <View style={styles.divider} />
        <Text style={styles.rowText}>{t('Chats with Lime on', 'AI 를 켠 방')}</Text>
        {aiRooms.length === 0 ? (
          <Text style={styles.rowSubtext}>
            {t('Turn Lime on with the AI button in a chat.', '방 위쪽 AI 버튼으로 켤 수 있어요.')}
          </Text>
        ) : (
          aiRooms.map((room) => (
            <View key={room.key} style={styles.row}>
              <Text style={[styles.rowText, styles.roomTitle]} numberOfLines={1}>
                {room.title}
              </Text>
              <Pressable
                onPress={() => {
                  void settings.setRoomAi(room.key, false);
                  // 떠 있던 제안을 거둔다(방 id 는 행 키의 `종류:` 뒤).
                  const roomId = room.key.replace(/^[a-z]+:/, '');
                  for (const sg of openSuggestions(useAssistantStore.getState(), roomId)) {
                    void assistantService.setSuggestionStatus(roomId, sg.id, 'withdrawn');
                  }
                }}
                style={styles.smallButton}
                accessibilityRole="button"
                testID={`settings-lime-room-off-${room.key}`}
              >
                <Text style={styles.smallButtonText}>{t('Turn off', '끄기')}</Text>
              </Pressable>
            </View>
          ))
        )}

        {taps >= DEV_TAPS ? (
          <>
            <View style={styles.divider} />
            <Text style={styles.rowText}>{t('Engine (demo)', '엔진 (시연)')}</Text>
            <Segmented<EngineMode>
              value={engine}
              options={[
                { value: 'auto', label: t('Auto', '자동') },
                { value: 'scripted', label: t('Script', '대본') },
                { value: 'rules', label: t('Rules', '규칙') },
                { value: 'llama', label: t('Model', '모델') },
              ]}
              onChange={(mode) => {
                assistantService.engineMode = mode;
                setEngine(mode);
              }}
              testID="settings-lime-engine"
            />
            <Pressable
              onPress={() => router.push('/dev/assistant')}
              style={styles.row}
              accessibilityRole="button"
              testID="settings-lime-dev"
            >
              <Text style={styles.rowText}>{t('Developer screen', '개발자 화면')}</Text>
              <Text style={styles.rowSubtext}>›</Text>
            </Pressable>
          </>
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  sectionLabel: {
    fontSize: 14,
    fontFamily: fontFamily.semibold,
    marginTop: 6,
    color: redesignColors.onDarkPrimary,
  },
  card: {
    borderRadius: redesignRadius.sm,
    padding: 16,
    gap: 10,
    backgroundColor: redesignColors.surface,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  buttonPair: { flexDirection: 'row', gap: 6 },
  rowTextBox: { flex: 1 },
  rowText: { fontSize: 15, fontFamily: fontFamily.regular, color: redesignColors.onDarkPrimary },
  rowSubtext: {
    fontSize: 13,
    fontFamily: fontFamily.regular,
    color: redesignColors.onDarkSecondary,
    marginTop: 2,
  },
  roomTitle: { flex: 1 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: '#3A3A3A', marginVertical: 2 },
  segmented: {
    flexDirection: 'row',
    backgroundColor: '#1A1A19',
    borderRadius: 10,
    padding: 3,
    gap: 3,
  },
  segment: { flex: 1, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: redesignColors.lime },
  segmentText: {
    fontSize: 13,
    fontFamily: fontFamily.medium,
    color: redesignColors.onDarkSecondary,
  },
  segmentTextOn: { color: redesignColors.onLimeHeadline, fontFamily: fontFamily.bold },
  smallButton: {
    paddingHorizontal: 14,
    height: 32,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#3A3A3A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallButtonLime: { backgroundColor: redesignColors.lime, borderColor: redesignColors.lime },
  smallButtonText: {
    fontSize: 13,
    fontFamily: fontFamily.semibold,
    color: redesignColors.onDarkPrimary,
  },
  smallButtonTextLime: { color: redesignColors.onLimeHeadline },
});
