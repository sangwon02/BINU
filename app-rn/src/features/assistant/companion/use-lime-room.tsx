import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, type ViewToken } from 'react-native';

import { disappearRemainingSec, isReceivedDisappear } from '@/features/chats/disappearing-messages';
import { isSealedBodyText } from '@/features/chats/normal-sealed-envelope';
import { isTtlMessage } from '@/features/chats/ttl-schedule';
import { translate } from '@/features/i18n/language-store';

import type {
  RoomAnalyzer,
  RoomAnalyzerDeps,
  StoredText,
  ThreadMessage,
} from '../analyzer/room-analyzer';
import { assistantService } from '../assistant-service';
import { useAssistantSettingsStore } from '../assistant-settings-store';
import { openSuggestions, useAssistantStore } from '../assistant-store';
import { useCurrentModelSpec } from '../engine/current-model';
import { useModelDownloadStore } from '../engine/model-download-store';
import { modelOfferKey } from '../engine/model-registry';
import { analyzableText } from '../report/analyzable-text';
import { useLimeReportDraftStore } from '../report/report-draft-store';
import {
  readableContext,
  reportBoundary,
  reportContext,
  type MissedReport,
} from '../report/report-model';
import { useCompanionController, type CompanionController } from './companion-scope';
import { MODEL_OFFER_FAILED } from './lime-copy';
import { LimeIntroSheet } from './lime-intro-sheet';

/**
 * 일반 방 하나의 라임이 — 스레드(일반 1:1 · 일반 단톡)가 부른다. 비밀방은 부르지 않는다.
 *
 * - 헤더 AI 버튼: 처음 켤 때 안내 시트(기기 안에서만 읽음 · 모델 받기 선택), 끄면 분석을 멈추고 떠 있던 제안을 거둔다.
 * - 분석기: AI 를 켠 동안만 연다. 앱이 백그라운드에 가면 서비스가 멈추므로 돌아오면 다시 연다.
 * - 보이는 메시지: 목록의 `onViewableItemsChanged`(60% 이상 보임)로 모아 분석기에 넘긴다(보이는 것만 모델로).
 * - 글 말풍선만 분석한다(사진 · 동영상 · 카드 · 묶음 · 가린 본문은 글이 없다). 답장은 인용을 뺀 내 글만.
 * - 제보: 제보 화면을 열 때 지금 목록에서 보낼 대화를 뽑아 준다 — 카드의 [제보] 는 근거 메시지까지(`reportContext`),
 *   라임이 누르기는 지금 화면에 보이는 메시지까지(`missedReport`). 목록이 바뀌면 열린 제보 화면도 다시 맞춘다 —
 *   스레드는 그 화면 밑에 살아 있다.
 * - 새 모델 제안: AI 를 켠 방에 들어올 때 · 앱이 앞으로 돌아올 때 권할 때인지 본다. 답하기 전까지는 계속 뜬다.
 */

const SYNC_DEBOUNCE_MS = 250;
const VIEWABILITY = { itemVisiblePercentThreshold: 60 } as const;

export { analyzableText };

export interface LimeRoomMessage {
  messageId: string;
  senderId: string;
  /** 잠긴 메시지(단톡에서 아직 못 푼 것)는 null. */
  bodyText: string | null;
  timestamp: number;
  /** 보호된 작성자의 글 — 라임이는 읽지만 제보로 내보내지 않는다. */
  protectedAuthor?: true;
}

const NO_EDITS: ReadonlyMap<string, number> = new Map();

/**
 * 스레드 목록(최신이 앞 — inverted) → 분석기 순서(오래된 것부터). 고친 메시지(`editedAt` — `foldMessageEdits`)는
 * 고친 시각의 말로 넘긴다 — 분석기가 판정 뒤 고친 것을 알아보고 다시 판정하도록. 보낸 시각은 `sentAt` 으로 따로
 * 실어 워터마크가 앞으로 밀리지 않게 한다. ‘내일’ 같은 말은 고친 시각 기준으로 풀린다(자정을 넘겨 고치면 하루 밀림).
 */
export function toThreadMessages(
  newestFirst: readonly LimeRoomMessage[],
  selfId: string,
  editedAt: ReadonlyMap<string, number> = NO_EDITS,
): ThreadMessage[] {
  const self = selfId.toLowerCase();
  const out: ThreadMessage[] = [];
  for (let i = newestFirst.length - 1; i >= 0; i -= 1) {
    const m = newestFirst[i];
    // 아직 서버에 안 간 내 메시지(local-…)도 글은 같다 — 다만 id 가 바뀌므로 보낸 뒤에 분석한다.
    if (m.messageId.startsWith('local-')) continue;
    out.push({
      id: m.messageId,
      sender: m.senderId.toLowerCase() === self ? 'me' : 'peer',
      text: analyzableText(m.bodyText),
      ts: Math.max(m.timestamp, editedAt.get(m.messageId) ?? m.timestamp),
      sentAt: m.timestamp,
    });
  }
  return out;
}

/** 대화 저장소의 메시지 한 줄(1:1 · 단톡 DAO 의 `loadMessage`) — 못 읽었으면 undefined, 이 기기에 없으면 null. */
export interface StoredLimeRow {
  bodyText: string | null;
  timestamp: number;
  lockedByAuthorId?: string;
  /**
   * 작성자가 고친 마지막 수정본의 시각(`latestEditAt` — 봉인 수정본 포함, 못 보낸 것 제외). 있으면 `bodyText` 는
   * 고치기 전 글이다 — 원본이 목록 밖이면 목록은 수정본을 숨기기만 하고 접지 않는다.
   */
  editedAt?: number;
}

/**
 * 지금 목록에 없는 메시지의 분석할 글(`RoomAnalyzerDeps.loadTexts`) — 열린 에피소드의 옛 줄을 채운다. 없는 메시지는
 * null(지워졌다), 고친 메시지는 고친 시각만(분석기가 판정한 뒤 고친 것이면 잊는다). 못 읽었거나 보호 글(봉투 ·
 * 잠김 — 지금 보여도 되는지는 화면이 정한다) · 글이 아닌 것은 빼 둔다 — 분석기는 그 줄을 그리지 않고 남긴다.
 */
export function storedTexts(
  loadRow: (messageId: string) => Promise<StoredLimeRow | null | undefined>,
): NonNullable<RoomAnalyzerDeps['loadTexts']> {
  return async (ids) => {
    const out = new Map<string, StoredText | null>();
    for (const id of ids) {
      const row = await loadRow(id).catch(() => undefined);
      if (row === undefined) continue;
      if (row === null) {
        out.set(id, null);
        continue;
      }
      if (row.editedAt !== undefined) {
        out.set(id, { editedAt: row.editedAt });
        continue;
      }
      if (row.lockedByAuthorId !== undefined || isSealedBodyText(row.bodyText)) continue;
      const text = analyzableText(row.bodyText);
      if (text !== null) out.set(id, { text, sentAt: row.timestamp });
    }
    return out;
  };
}

/** 글 메시지 id → 분석할 글. */
export function threadTexts(thread: readonly ThreadMessage[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of thread) if (m.text !== null) out.set(m.id, m.text);
  return out;
}

/**
 * 지난 목록에서 사라졌거나(지움 · 사라지는 메시지) 글이 바뀐(수정) 글 메시지 id — 라임이가 잊을 것.
 * 고친 메시지는 id 가 그대로라 분석기가 이미 본 것으로 건너뛴다 — 잊어야 새 글로 다시 판정한다.
 */
export function staleMessageIds(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const out: string[] = [];
  for (const [id, text] of before) if (after.get(id) !== text) out.push(id);
  return out;
}

export interface LimeRoom {
  aiOn: boolean;
  companion: CompanionController;
  /** 점프점프를 돌려도 되나 — 라임이가 늘 보이는 방에서는 끈다(마스티콘이 둘이면 정신없다). */
  jumpJumpAllowed: boolean;
  toggleAi: () => void;
  /** 안내 시트(열려 있을 때만). 스레드 맨 끝에 그린다. */
  introSheet: React.ReactNode;
  /** `FlatList` 에 그대로 — 둘 다 렌더마다 같은 값이다(목록이 바뀌는 것을 허용하지 않는다). */
  viewabilityConfig: typeof VIEWABILITY;
  onViewableItemsChanged: (info: { viewableItems: ViewToken[] }) => void;
  /** 메시지를 지웠다(나만 · 모두) — 그 메시지를 근거로 한 기억 · 제안을 지운다. */
  forget: (messageId: string) => void;
}

export function useLimeRoom({
  roomId,
  rowKey,
  roomTitle,
  messages,
  editedAt,
  selfId,
  paused,
  group = false,
  loadMessage,
  scrollToLatest,
}: {
  roomId: string;
  /** 채팅 목록 행 키(`chatRowKey`) — AI 켬 상태의 축. */
  rowKey: string;
  roomTitle: string | null;
  /** 스레드 표시 목록 — 최신이 앞(inverted). */
  messages: readonly LimeRoomMessage[];
  /** 고친 메시지 id → 수정 시각(`foldMessageEdits().editedAt`). */
  editedAt: ReadonlyMap<string, number>;
  selfId: string;
  /** 검색 중 등 — 라임이를 잠시 숨긴다(분석은 계속). */
  paused: boolean;
  /** 셋 이상이 말하는 방 — 분석기를 열 때 한 번 읽는다(인원이 바뀌어도 방을 다시 열지 않는다). */
  group?: boolean;
  /**
   * 대화 저장소에서 메시지 한 줄 — 목록이 최근 쪽만 들고 있을 때 열린 에피소드의 옛 줄을 채운다(`storedTexts`).
   * 분석기를 열 때 한 번 읽는다.
   */
  loadMessage?: (messageId: string) => Promise<StoredLimeRow | null | undefined>;
  /** 목록을 맨 아래로 내린다 — 보안 알림을 쓰는 스레드만(`CompanionController.listScroll` 과 한 쌍). */
  scrollToLatest?: () => void;
}): LimeRoom {
  const hydrate = useAssistantSettingsStore((s) => s.hydrate);
  const aiOn = useAssistantSettingsStore((s) => s.aiRooms[rowKey] === true);
  const aiSeen = useAssistantSettingsStore((s) => s.aiRoomsSeen[rowKey] === true);
  const visibility = useAssistantSettingsStore((s) => s.visibility);
  const introSeen = useAssistantSettingsStore((s) => s.introSeen);
  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // 제보에 실을 대화 — 제보 화면을 열 때 지금 목록에서 뽑는다. 받은 3초펑은 본문에 껍질이 없어 이 기기의 타이머 · 받은
  // 사라짐 신호로 본다.
  const reportSource = useRef({ messages, selfId });
  useEffect(() => {
    reportSource.current = { messages, selfId };
    useLimeReportDraftStore.getState().refresh();
  }, [messages, selfId]);
  const isDisappearing = useCallback(
    (id: string) =>
      isTtlMessage(roomId, id) || disappearRemainingSec(id) > 0 || isReceivedDisappear(id),
    [roomId],
  );
  const buildReportContext = useCallback(
    (anchorMessageId: string | null) =>
      reportContext(
        reportSource.current.messages,
        reportSource.current.selfId,
        anchorMessageId,
        isDisappearing,
      ),
    [isDisappearing],
  );
  const visible = useRef<Set<string>>(new Set());
  // 경계는 여기서 한 번만 고른다 — 제보 화면이 열린 사이 새 글이 와도 보여 준 대화가 밀리지 않게.
  const buildMissedReport = useCallback((): MissedReport => {
    const boundary = reportBoundary(reportSource.current.messages, visible.current);
    return {
      ...buildReportContext(boundary),
      anchorMessageId: boundary,
      current: () =>
        readableContext(
          reportSource.current.messages,
          reportSource.current.selfId,
          boundary,
          isDisappearing,
        ),
    };
  }, [buildReportContext, isDisappearing]);

  const [modelOfferDue, setModelOfferDue] = useState(false);
  /** 답했다 — 그 전에 시작한 확인이 늦게 끝나도 카드를 다시 띄우지 않는다. */
  const offerAnswered = useRef(false);
  /** [받기] 를 눌렀다 — 실패하면 이 방에서 말한다(설정을 열어 보지 않으면 모른다). */
  const offerAccepted = useRef(false);
  const answerModelOffer = useCallback((accept: boolean) => {
    offerAnswered.current = true;
    offerAccepted.current = accept;
    // 먼저 내린다 — 두 번 눌러 [받기] 와 [나중에] 가 함께 돌지 않게.
    setModelOfferDue(false);
    void assistantService.answerModelOffer(accept).catch(() => undefined);
  }, []);

  const companion = useCompanionController({
    roomId,
    roomTitle,
    enabled: aiOn && !paused,
    reportContext: buildReportContext,
    missedReport: buildMissedReport,
    modelOfferDue,
    answerModelOffer,
    scrollToLatest,
  });

  // 분석기 — AI 를 켠 동안, 앱이 앞에 있을 때.
  const analyzer = useRef<RoomAnalyzer | null>(null);
  const [foreground, setForeground] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setForeground((n) => n + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!aiOn) return undefined;
    let alive = true;
    void assistantService
      .modelOfferDue()
      .then((due) => {
        if (alive && !offerAnswered.current) setModelOfferDue(due);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [aiOn, foreground]);

  const thread = useMemo(
    () => toThreadMessages(messages, selfId, editedAt),
    [messages, selfId, editedAt],
  );
  const threadRef = useRef(thread);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const kick = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void analyzer.current?.sync(threadRef.current, visible.current);
    }, SYNC_DEBOUNCE_MS);
  }, []);

  // 목록에서 사라진 글 메시지(나 · 상대가 지움, 사라지는 메시지) — 그 메시지를 근거로 한 기억 · 제안을 지운다.
  // 목록은 위로 올릴 때 옛 쪽을 더할 뿐 빼지 않으므로 사라진 것은 지워진 것이다(사진은 묶음으로 합쳐지며 id 가
  // 바뀌므로 글 메시지만 본다). 분석기가 아직 열리는 중이거나 AI 를 끈 방이어도 서비스가 저장된 기록에서 지운다 —
  // AI 를 한 번도 켜지 않은 방은 기록이 없으니 건너뛴다.
  // 글이 바뀐 메시지(수정)도 같이 잊는다 — 잊은 뒤 이어지는 sync 가 고친 글을 수정 시각으로 다시 판정한다
  // (잊기가 분석기 줄에 먼저 선다).
  const seenTexts = useRef<ReadonlyMap<string, string>>(new Map());
  const tracksMemory = aiOn || aiSeen;
  useEffect(() => {
    threadRef.current = thread;
    const texts = threadTexts(thread);
    if (tracksMemory) {
      for (const id of staleMessageIds(seenTexts.current, texts)) {
        void assistantService.forgetMessage(roomId, id).catch(() => undefined);
      }
    }
    seenTexts.current = texts;
    kick();
  }, [thread, kick, roomId, tracksMemory]);

  const groupRef = useRef(group);
  const loadRef = useRef(loadMessage);
  useEffect(() => {
    groupRef.current = group;
    loadRef.current = loadMessage;
  }, [group, loadMessage]);
  useEffect(() => {
    if (!aiOn) return undefined;
    let alive = true;
    const load = loadRef.current;
    const opts = { group: groupRef.current, ...(load && { loadTexts: storedTexts(load) }) };
    void assistantService.openRoom(roomId, opts).then((a) => {
      if (!alive) return;
      analyzer.current = a;
      kick();
    });
    return () => {
      alive = false;
      analyzer.current = null;
      void assistantService.closeRoom(roomId);
    };
  }, [aiOn, roomId, foreground, kick]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  // 보이는 메시지 — 목록이 요구하는 대로 한 번 만든 함수를 계속 넘긴다.
  const companionRef = useRef(companion);
  useEffect(() => {
    companionRef.current = companion;
  });

  const downloadKind = useModelDownloadStore((s) => s.state.kind);
  useEffect(() => {
    if (downloadKind === 'ready') offerAccepted.current = false;
    if (downloadKind !== 'error' || !offerAccepted.current) return;
    offerAccepted.current = false;
    companionRef.current.api?.notice(MODEL_OFFER_FAILED());
  }, [downloadKind]);

  const [onViewableItemsChanged] = useState(() => (info: { viewableItems: ViewToken[] }) => {
    const ids = new Set<string>();
    for (const v of info.viewableItems) {
      const id = (v.item as { messageId?: unknown } | null)?.messageId;
      if (typeof id === 'string') ids.add(id);
    }
    visible.current = ids;
    // “!” · 말 · 카드를 보이던 제안의 근거 메시지가 화면 밖으로 나가면 접는다.
    const api = companionRef.current.api;
    const intervening = api?.phase === 'alert' || api?.phase === 'say' || api?.phase === 'present';
    if (api?.current && intervening && !ids.has(api.current.messageId)) api.fold();
    kick();
  });

  // 켜기 · 끄기.
  const [introOpen, setIntroOpen] = useState(false);
  const greet = useRef(false);
  const turnOn = useCallback(
    (download: boolean) => {
      const settings = useAssistantSettingsStore.getState();
      greet.current = true;
      void settings.setRoomAi(rowKey, true);
      // 안내 시트가 이미 모델을 물었다 — 같은 것을 카드로 또 묻지 않는다. 받지 않기로 했으면 쓰지 못하는 옛 모델
      // 파일을 지운다(새 모델 제안의 [나중에] 와 같다 — 대신 쓰는 형식이 같은 옛 모델은 남긴다).
      if (!settings.introSeen) {
        void settings.update({ introSeen: true, modelOfferAnswered: modelOfferKey() });
        if (!download) void assistantService.discardUnusableModels().catch(() => undefined);
      }
      if (download) void assistantService.downloadModel();
    },
    [rowKey],
  );
  const turnOff = useCallback(() => {
    void useAssistantSettingsStore.getState().setRoomAi(rowKey, false);
    // 떠 있던 제안을 거둔다(저장한 일정 · 약속 전 알림은 그대로).
    for (const s of openSuggestions(useAssistantStore.getState(), roomId)) {
      void assistantService.setSuggestionStatus(roomId, s.id, 'withdrawn');
    }
  }, [roomId, rowKey]);

  // 켠 직후 한 번 인사.
  useEffect(() => {
    if (!greet.current || !companion.api) return;
    greet.current = false;
    companion.api.notice(
      translate(
        "I'll keep track of plans and trips in this chat.",
        '이 방에서 약속이랑 이동을 챙겨 볼게요.',
      ),
    );
  }, [companion.api]);

  const toggleAi = useCallback(() => {
    if (aiOn) turnOff();
    else if (!introSeen) setIntroOpen(true);
    else turnOn(false);
  }, [aiOn, introSeen, turnOff, turnOn]);

  const [modelMissing, setModelMissing] = useState(true);
  // 안내 시트의 크기 — 지금 모델이 매니페스트로 바뀌면 다시 그린다. 열 때 먼저 서버에 지금 모델을 묻는다(10분에 한
  // 번) — 처음 쓰는 사람에게도 받을 모델의 크기를 보인다.
  const currentModel = useCurrentModelSpec();
  useEffect(() => {
    if (!introOpen) return;
    void assistantService
      .syncCurrentModel()
      .then(() => assistantService.refreshModelState())
      .then((ready) => setModelMissing(!ready))
      .catch(() => undefined);
  }, [introOpen]);

  const forget = useCallback(
    (messageId: string) => {
      void assistantService.forgetMessage(roomId, messageId).catch(() => undefined);
    },
    [roomId],
  );

  return {
    aiOn,
    companion,
    jumpJumpAllowed: !(aiOn && visibility === 'always'),
    toggleAi,
    introSheet: introOpen ? (
      <LimeIntroSheet
        modelMissing={modelMissing}
        modelBytes={currentModel.bytes}
        onConfirm={turnOn}
        onClose={() => setIntroOpen(false)}
      />
    ) : null,
    viewabilityConfig: VIEWABILITY,
    onViewableItemsChanged,
    forget,
  };
}
