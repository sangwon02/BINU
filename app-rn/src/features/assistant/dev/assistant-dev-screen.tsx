import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { UiIcon } from '@/components/icons/ui-icons';
import { fontFamily } from '@/theme';
import { figmaNeutral, redesignColors, redesignLayout } from '@/theme/redesign';

import { assistantService } from '../assistant-service';
import { useAssistantSettingsStore } from '../assistant-settings-store';
import type { LogKind, LogRecord } from '../db/assistant-db';
import type { JudgeTiming } from '../engine/agent-engine';
import type { RoomMemoryJSON } from '../memory/room-memory';

/**
 * 라임이 개발자 화면 — 설정 ‘라임이’ 구역의 숨은 행(제목 7번)에서 들어온다. 기기 안 기록만 읽는다.
 *
 * - 판정: 엔진 · 라우트 · prefill/decode ms · 토큰(재사용 포함) · Agent 입력 · 원시 출력(이 둘은 개발 빌드만) · 폐기 사유.
 * - 폐기 기록(실행기 · 형식 검사), app1 기록(이동 연계 출력 · 눌림), AI 를 켠 방의 기억.
 * 픽스처 재생 · JSONL 내보내기는 아직 없다(시험 기기 전용으로 따로 붙인다).
 */

const TABS: { kind: LogKind | 'memory'; label: string }[] = [
  { kind: 'judge', label: '판정' },
  { kind: 'reject', label: '폐기' },
  { kind: 'app1', label: 'app1' },
  { kind: 'memory', label: '기억' },
];

/** 출시 빌드는 판정 기록에 입력 · 출력(대화 원문)을 남기지 않는다(`RoomAnalyzer`). */
const NOT_KEPT = '(출시 빌드 — 원문을 남기지 않는다)';

interface JudgeLog {
  messageId?: string;
  engine?: string;
  route?: string;
  input?: string;
  raw?: string;
  reject?: string | null;
  confidence?: number | null;
  timing?: JudgeTiming | null;
}

function time(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function AssistantDevScreen() {
  const [tab, setTab] = useState<LogKind | 'memory'>('judge');
  const [logs, setLogs] = useState<LogRecord[]>([]);
  const [memories, setMemories] = useState<{ roomId: string; memory: RoomMemoryJSON | null }[]>([]);
  const aiRooms = useAssistantSettingsStore((s) => s.aiRooms);

  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let alive = true;
    if (tab === 'memory') {
      const rooms = Object.keys(aiRooms).map((key) => key.replace(/^[a-z]+:/, ''));
      void Promise.all(
        rooms.map(async (roomId) => ({
          roomId,
          memory: await assistantService.roomMemory(roomId),
        })),
      ).then((list) => {
        if (alive) setMemories(list);
      });
    } else {
      void assistantService
        .dao()
        .then((dao) => dao.listLogs(tab, 50))
        .then((list) => {
          if (alive) setLogs(list);
        });
    }
    return () => {
      alive = false;
    };
  }, [tab, aiRooms, refresh]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']} testID="assistant-dev">
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} accessibilityRole="button">
          <UiIcon name="chevronLeft" size={24} color={redesignColors.onDarkPrimary} />
        </Pressable>
        <Text style={styles.title}>Lime dev</Text>
        <Pressable onPress={() => setRefresh((n) => n + 1)} hitSlop={10} accessibilityRole="button">
          <Text style={styles.link}>새로고침</Text>
        </Pressable>
      </View>
      <Text style={styles.meta}>
        엔진 {assistantService.engineMode} · 지금 {assistantService.currentEngine().id}
      </Text>
      <View style={styles.tabs}>
        {TABS.map((x) => (
          <Pressable
            key={x.kind}
            onPress={() => setTab(x.kind)}
            style={[styles.tab, tab === x.kind && styles.tabOn]}
            testID={`assistant-dev-tab-${x.kind}`}
          >
            <Text style={[styles.tabText, tab === x.kind && styles.tabTextOn]}>{x.label}</Text>
          </Pressable>
        ))}
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        {tab === 'memory'
          ? memories.map(({ roomId, memory }) => (
              <View key={roomId} style={styles.card}>
                <Text style={styles.cardHead}>{roomId}</Text>
                <Text style={styles.mono}>{JSON.stringify(memory, null, 1)}</Text>
              </View>
            ))
          : logs.map((l, i) => (
              <View key={`${l.createdAt}-${i}`} style={styles.card}>
                <Text style={styles.cardHead}>
                  {time(l.createdAt)} · {l.roomId}
                </Text>
                {tab === 'judge' ? (
                  <JudgeCard data={l.data as JudgeLog} />
                ) : (
                  <Text style={styles.mono}>{JSON.stringify(l.data, null, 1)}</Text>
                )}
              </View>
            ))}
        {tab !== 'memory' && logs.length === 0 ? <Text style={styles.meta}>기록 없음</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function JudgeCard({ data }: { data: JudgeLog }) {
  const t = data.timing;
  return (
    <>
      <Text style={styles.line}>
        {data.engine} · {data.route}
        {data.confidence != null ? ` · p(i)=${data.confidence.toFixed(2)}` : ''}
      </Text>
      {t ? (
        <Text style={styles.line}>
          prefill {t.prefillMs}ms ({t.promptTokens}tok, 재사용 {t.cachedTokens}) · decode{' '}
          {t.decodeMs}
          ms ({t.generatedTokens}tok)
        </Text>
      ) : null}
      {data.reject ? <Text style={styles.reject}>폐기: {data.reject}</Text> : null}
      <Text style={styles.label}>입력</Text>
      <Text style={styles.mono}>{data.input ?? NOT_KEPT}</Text>
      <Text style={styles.label}>출력</Text>
      <Text style={styles.mono}>
        {data.raw === undefined ? NOT_KEPT : data.raw || '(규칙 · 대본 — 원문 없음)'}
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingVertical: 8,
  },
  title: { color: redesignColors.lime, fontSize: 18, fontFamily: fontFamily.bold },
  link: { color: figmaNeutral.n300, fontSize: 14, fontFamily: fontFamily.medium },
  meta: {
    color: figmaNeutral.n400,
    fontSize: 12,
    fontFamily: fontFamily.regular,
    paddingHorizontal: redesignLayout.screenPaddingX,
  },
  tabs: {
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingVertical: 8,
  },
  tab: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: '#1F1F1D' },
  tabOn: { backgroundColor: redesignColors.lime },
  tabText: { color: figmaNeutral.n300, fontSize: 13, fontFamily: fontFamily.medium },
  tabTextOn: { color: redesignColors.onLimeHeadline, fontFamily: fontFamily.bold },
  body: { padding: redesignLayout.screenPaddingX, gap: 10, paddingBottom: 40 },
  card: { backgroundColor: '#151515', borderRadius: 12, padding: 12, gap: 4 },
  cardHead: { color: redesignColors.lime, fontSize: 12, fontFamily: fontFamily.semibold },
  line: { color: figmaNeutral.n200, fontSize: 12, fontFamily: fontFamily.regular },
  reject: { color: '#F0A8A8', fontSize: 12, fontFamily: fontFamily.semibold },
  label: { color: figmaNeutral.n400, fontSize: 11, fontFamily: fontFamily.medium, marginTop: 4 },
  mono: { color: figmaNeutral.n200, fontSize: 11, fontFamily: 'monospace' },
});
