import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { useT } from '@/features/i18n/language-store';
import {
  DENSITY,
  MasticonSprite,
  SPRITE_BOX,
  useMotionAllowed,
} from '@/features/jumpjump/masticon-sprite';
import { redesignColors } from '@/theme/redesign';

import { assistantService } from '../assistant-service';
import { useCurrentModelSpec } from '../engine/current-model';
import { useAssistantSettingsStore } from '../assistant-settings-store';
import { useAssistantStore } from '../assistant-store';
import type { MissedReport, ReportContext } from '../report/report-model';
import { isOpen, type Suggestion, type SuggestionStatus } from '../suggestion';
import { BANG_SIZE, BangMark, MINI_BANG_SIZE } from './bang-mark';
import {
  closeCompanion,
  companionPose,
  foldCompanion,
  initialCompanion,
  listScrollCompanion,
  openCompanion,
  parkCompanion,
  POLICY_HOP_MS,
  POLICY_SQUASH_MS,
  policyAlertCompanion,
  policyClearCompanion,
  policyReshowCompanion,
  policyResumeCompanion,
  policyTalking,
  signalCompanion,
  stepCompanion,
  suggestCompanion,
  type CompanionPhase,
  type CompanionPose,
  type CompanionState,
} from './companion-model';
import { LimeCardHost } from './lime-card-host';
import { MODEL_OFFER, MODEL_OFFER_SIZE, sayText } from './lime-copy';
import {
  LIME_HEAD,
  POLICY_HOP,
  PolicySay,
  policyPlacement,
  type LimePolicyNotice,
} from './lime-policy-say';
import { LimeSay } from './lime-say';
import { openLimeReport } from './open-lime-report';
import { useLimeGlowStore } from './use-lime-glow';

/**
 * 라임이 무대 — 규칙은 `companion-model.ts`, 여기는 그 규칙을 방 화면에 잇는다.
 *
 * - `useCompanionController`: 스레드가 부른다(목록 `onScroll` · 아래 여백에 바로 잇기 위해). 방의 제안을
 *   스토어에서 받아 한 번에 하나씩 라임이에게 넘긴다. 스레드는 **단계가 바뀔 때만** 다시 그려진다(“!” · 말 · 카드).
 * - `CompanionStage`: 목록 영역 위 오버레이(`box-none`). 80ms 마다 상태를 굴리고 그림(자리 · 프레임)은 무대만
 *   다시 그린다 — 걷기 · 졸기 프레임마다 1,600줄짜리 스레드가 다시 그려지지 않게. 라임이를 누르면 제안이 있을 때는
 *   카드를 펼치고, 없을 때는 제보 화면을 연다 — 말했어야 할 곳에서 말하지 않은 것을 알릴 수 있게.
 * - `CompanionScope`: 스레드 화면을 감싸 터치를 **보기만** 한다(사람 신호 — 걷기 · 졸기를 멈춘다).
 * - 보안 알림: 스레드가 `controller.policy(알림)` 으로 넘긴다(AI 를 켠 일반 1:1). 라임이 줄 안에만 그리므로
 *   목록 아래 여백(`inset`)에 더하지 않는다 — 말풍선이 떠도 목록은 그대로다(`lime-policy-say.tsx`). 보안 말풍선이
 *   말하는 동안은 다음 제안 · 잠깐 말(`notice`)이 기다린다 — 한 번에 하나만 말한다. 무대가 숨어 있던 동안(픽셀
 *   움직임 · 검색) 말풍선 때가 지나갔으면 다시 나올 때 뛰지 않고 4초 말한다.
 * - 라임이 줄은 목록이 맨 아래일 때만 비어 있다 — 스레드가 목록 위치를 `controller.listScroll` 로 넘기면, 올려
 *   보는 동안 보안 알림은 작은 “!” 만 두고 맨 아래로 돌아오면 말한다. 작은 “!” 를 누르면 `scrollToLatest` 로
 *   내린 뒤 말한다.
 *
 * AI 를 켠 일반 1:1 · 일반 단톡만 감싼다. 컨트롤러가 꺼져 있으면(`enabled: false`) 아무것도 그리지 않는다.
 */

const TICK_MS = 80;
/** 무대 아래(입력창 윗변)에서 머리 위 “!” · 말풍선까지. */
const HEAD = LIME_HEAD;
const TOAST_MS = 2_500;
const NOTICE_MS = 2_500;
const NO_REPORT_CONTEXT = (): ReportContext => ({ messages: [], anchorWithheld: true });
const NO_MISSED_REPORT = (): MissedReport => ({
  ...NO_REPORT_CONTEXT(),
  anchorMessageId: null,
  current: NO_REPORT_CONTEXT,
});
const NO_ANSWER = (): void => undefined;

export interface CompanionApi {
  roomId: string;
  roomTitle: string | null;
  phase: CompanionPhase;
  visible: boolean;
  current: Suggestion | null;
  /** 접힌 “!” 옆 숫자 — 열린 제안 수. */
  openCount: number;
  /** 말풍선 문구 — 인사 · ‘버스 준비 중’ 같은 잠깐 말이 있으면 그것. */
  say: string | null;
  toast: string | null;
  /** 무대가 처음 그릴 상태. */
  initial: CompanionState;
  /** 시간을 굴린다(무대의 시계) — 굴린 뒤 상태. */
  step(now: number): CompanionState;
  signal(): void;
  open(): void;
  /** 카드를 닫는다 — 제안 상태를 바꾸고 평소로. */
  resolve(status: SuggestionStatus | null, id?: string): void;
  /** 그 자리에서 잠깐 말한다(인사 · ‘버스 연결은 준비 중이에요’). 보여 주던 제안이 있으면 닫는다. */
  notice(text: string, status?: SuggestionStatus, id?: string): void;
  /** 근거 메시지가 화면 밖으로 나갔다 — 접는다. */
  fold(): void;
  showToast(text: string): void;
  setOverlayHeight(h: number): void;
  /** 제보에 실을 대화 — 카드를 누를 때 그 제안의 근거 메시지로 뽑는다. */
  reportContext(anchorMessageId: string): ReportContext;
  /** 라임이를 눌러 여는 제보의 대화 — 화면에 보이는 곳까지, 경계를 여는 순간에 고정한다. */
  missedReport(): MissedReport;
  /** 지금 새 모델 제안을 띄우나 — 말 · 카드 · 토스트가 먼저다. */
  modelOffer: boolean;
  answerModelOffer(accept: boolean): void;
  /** 보안 알림 — 말풍선 글 · 스크린리더 문장. 없으면 null. */
  policy: LimePolicyNotice | null;
  /** 보안 알림이 “!” · 말풍선으로 말하는 중 — 그동안 메시지 끌어오기를 쉰다. */
  policyTalking: boolean;
  /** 보안 알림이 바뀔 때마다 오른다 — 무대가 시계를 기다리지 않고 바로 그린다. */
  policyRev: number;
  /** 마지막으로 보안 알림이 바뀐 때 — 그 순간의 모습을 그린다. */
  policyAt: number;
  /** 지금 상태(굴리지 않고 읽기만). */
  peek(): CompanionState;
  /** 작은 “!” · 라임이를 눌렀다 — 보안 말풍선을 다시 4초. */
  reshowPolicy(): void;
  /** 동작 줄이기 · 스크린리더. */
  reduced: boolean;
}

const CompanionContext = createContext<CompanionApi | null>(null);

export interface CompanionController {
  api: CompanionApi | null;
  /** 목록 아래 여백(`inverted` 목록의 `paddingTop`) — 라임이 키 + 떠 있는 “!” · 말풍선 · 카드. */
  inset: number;
  /** 사람 신호 — 목록 `onScroll` 등. */
  signal: () => void;
  /** 라임이가 개입 중인가 — 그동안 메시지 끌어오기를 건너뛴다. */
  busy: () => boolean;
  /**
   * 보안 알림을 넘긴다(없으면 null) — 번호가 바뀌면 새 알림(멈춤 · “!” · 점프 · 말풍선), 같으면 글만 바꾼다.
   * 렌더마다 같은 함수다. 꺼져 있어도 받아 둔다(다시 켜지면 그때의 모습으로 그린다).
   */
  policy: (notice: LimePolicyNotice | null) => void;
  /**
   * 목록 위치(`contentOffset.y` — inverted 라 0 이 맨 아래) — 목록 `onScroll` · 끝 이벤트에 잇는다. 렌더마다 같은
   * 함수다. 꺼져 있어도 받아 둔다.
   */
  listScroll: (offset: number) => void;
}

function samePose(a: CompanionPose | null, b: CompanionPose): boolean {
  return (
    a !== null &&
    a.frame === b.frame &&
    Math.abs(a.x - b.x) < 0.25 &&
    (a.bang?.lift ?? -1) === (b.bang?.lift ?? -1) &&
    (a.bang?.mini ?? null) === (b.bang?.mini ?? null) &&
    a.glow === b.glow &&
    a.bubble === b.bubble &&
    (a.policy?.hopAt ?? null) === (b.policy?.hopAt ?? null) &&
    (a.policy?.bang ?? null) === (b.policy?.bang ?? null) &&
    (a.policy?.say?.at ?? null) === (b.policy?.say?.at ?? null) &&
    (a.policy?.say?.folding ?? null) === (b.policy?.say?.folding ?? null) &&
    (a.policy?.mini ?? null) === (b.policy?.mini ?? null)
  );
}

function roundPose(p: CompanionPose): CompanionPose {
  const snap = (v: number) => Math.round(v * DENSITY) / DENSITY;
  return {
    ...p,
    x: snap(p.x),
    bang: p.bang ? { ...p.bang, lift: Math.round(p.bang.lift) } : null,
  };
}

export function useCompanionController({
  roomId,
  roomTitle,
  enabled,
  reportContext = NO_REPORT_CONTEXT,
  missedReport = NO_MISSED_REPORT,
  modelOfferDue = false,
  answerModelOffer = NO_ANSWER,
  scrollToLatest,
}: {
  roomId: string;
  roomTitle: string | null;
  enabled: boolean;
  /** 목록을 맨 아래로 내린다 — 올려 보던 중에 작은 “!” 를 누르면 내린 뒤 말한다. */
  scrollToLatest?: () => void;
  /** 스레드 목록을 쥔 `useLimeRoom` 이 넘긴다 — 렌더마다 같은 함수여야 한다. */
  reportContext?: (anchorMessageId: string) => ReportContext;
  /** 위와 같다 — 스레드가 보이는 메시지를 쥐고 있다. */
  missedReport?: () => MissedReport;
  /** 새 모델을 권할 때다(`assistantService.modelOfferDue`). */
  modelOfferDue?: boolean;
  /** 렌더마다 같은 함수여야 한다. */
  answerModelOffer?: (accept: boolean) => void;
}): CompanionController {
  const reduced = !useMotionAllowed();
  const visibility = useAssistantSettingsStore((s) => s.visibility);
  const suggestions = useAssistantStore((s) => s.byRoom[roomId]);
  const [initial] = useState(() => initialCompanion(Date.now(), reduced));
  const state = useRef<CompanionState>(initial);
  const [phase, setPhase] = useState<CompanionPhase>('home');
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [overlayHeight, setOverlayHeight] = useState(0);
  const [policyNotice, setPolicyNotice] = useState<LimePolicyNotice | null>(null);
  const [policyView, setPolicyView] = useState({ rev: 0, at: 0 });
  const [policyTalks, setPolicyTalks] = useState(false);
  const policyTalksRef = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  /** 떠 있는 잠깐 말 · 보안 말풍선이 끝나길 기다리는 잠깐 말 · 띄운 차례(늦게 온 지우기 시계가 새 말을 지우지 않게). */
  const noticeShown = useRef<string | null>(null);
  const noticeHeld = useRef<string | null>(null);
  const noticeGen = useRef(0);
  /** 무대가 숨은(꺼진) 때 — 켜져 있으면 null. */
  const hiddenAt = useRef<number | null>(null);

  const list = useMemo(() => suggestions ?? [], [suggestions]);
  const current = list.find((s) => s.id === currentId) ?? null;
  const openList = useMemo(() => list.filter(isOpen), [list]);

  const setStatus = useCallback(
    (id: string, status: SuggestionStatus) => {
      void assistantService.setSuggestionStatus(roomId, id, status).catch(() => undefined);
    },
    [roomId],
  );

  /** 상태를 바꾼다 — 단계 · 제안이 바뀔 때만 스레드를 다시 그린다. */
  const apply = useCallback((next: CompanionState) => {
    state.current = next;
    setPhase(next.phase);
    setCurrentId(next.suggestionId);
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(setTimeout(fn, ms));
  }, []);

  /** 잠깐 말을 띄운다(null 이면 거둔다) — 2.5초 뒤 지운다. */
  const showNotice = useCallback(
    (text: string | null) => {
      noticeGen.current += 1;
      const gen = noticeGen.current;
      noticeShown.current = text;
      setNoticeText(text);
      if (text === null) return;
      later(() => {
        if (noticeGen.current !== gen) return;
        noticeShown.current = null;
        setNoticeText(null);
      }, NOTICE_MS);
    },
    [later],
  );

  /**
   * 보안 말풍선이 말하는지 — 바뀔 때만 스레드에 알린다(끌어오기를 쉬게). 말하기 시작하면 떠 있던 잠깐 말(일정 겹침
   * 등)을 거두었다가, 말을 마치면 다시 한다 — 한 번에 하나만 말한다.
   */
  const syncPolicyTalks = useCallback(
    (s: CompanionState, now: number) => {
      const talks = policyTalking(s, now);
      if (talks === policyTalksRef.current) return;
      policyTalksRef.current = talks;
      setPolicyTalks(talks);
      if (talks) {
        const shown = noticeShown.current;
        if (shown === null) return;
        noticeHeld.current = shown;
        showNotice(null);
        return;
      }
      const held = noticeHeld.current;
      if (held === null) return;
      noticeHeld.current = null;
      showNotice(held);
    },
    [showNotice],
  );

  /** 보안 알림이 바뀌었다 — 무대가 80ms 시계를 기다리지 않고 바로 그리게 번호를 올린다. */
  const applyPolicy = useCallback(
    (next: CompanionState, now: number) => {
      apply(next);
      syncPolicyTalks(next, now);
      setPolicyView((v) => ({ rev: v.rev + 1, at: now }));
    },
    [apply, syncPolicyTalks],
  );

  const policy = useCallback(
    (notice: LimePolicyNotice | null) => {
      const now = Date.now();
      const s = state.current;
      setPolicyNotice(notice);
      if (notice === null) {
        if (s.policy !== null) applyPolicy(policyClearCompanion(s, now), now);
        return;
      }
      if (s.policy?.id !== notice.id) {
        applyPolicy(policyAlertCompanion(s, now, notice.id, notice.loud), now);
      }
    },
    [applyPolicy],
  );

  const scrollRef = useRef(scrollToLatest);
  useEffect(() => {
    scrollRef.current = scrollToLatest;
  }, [scrollToLatest]);

  const reshowPolicy = useCallback(() => {
    const now = Date.now();
    const s = state.current;
    const next = policyReshowCompanion(s, now);
    if (next === s) return;
    // 올려 보던 목록 — 맨 아래로 내린 뒤 말한다(라임이 줄에 대화가 지나가지 않게).
    if (s.listAway && !next.listAway) scrollRef.current?.();
    applyPolicy(next, now);
  }, [applyPolicy]);

  const listScroll = useCallback(
    (offset: number) => {
      const now = Date.now();
      const s = state.current;
      const next = listScrollCompanion(s, now, offset);
      if (next === s) return;
      // 보안 알림이 그대로면 스레드를 다시 그리지 않는다(스크롤마다 오는 값이다).
      if (next.policy === s.policy) state.current = next;
      else applyPolicy(next, now);
    },
    [applyPolicy],
  );

  // 동작 줄이기가 바뀌면 상태에도.
  useEffect(() => {
    state.current = { ...state.current, reduced };
  }, [reduced]);

  // 꺼졌다 켜지면(픽셀 움직임 · 검색이 끝났다) — 숨은 동안 보안 말풍선 때가 지나갔으면 지금 다시 말한다(뛰지 않는다).
  // 그리기 전에 맞춘다 — 다시 나온 무대가 지난 점프 · 끝나 가는 말풍선을 한 번도 그리지 않게.
  useLayoutEffect(() => {
    if (!enabled) {
      if (hiddenAt.current === null) hiddenAt.current = Date.now();
      return;
    }
    const since = hiddenAt.current;
    hiddenAt.current = null;
    if (since === null) return;
    const now = Date.now();
    const next = policyResumeCompanion(state.current, now, since);
    if (next !== state.current) applyPolicy(next, now);
  }, [enabled, applyPolicy]);

  // 제안 → 라임이에게(한 번에 하나). 아직 안 보인 것(`pending`) 중 오래된 것부터. 다시 들어온 방에서 전에 말한
  // (`shown`) 제안만 남아 있으면 접힌 “!” 로 둔다.
  useEffect(() => {
    if (!enabled) return;
    const s = state.current;
    const now = Date.now();
    if (s.phase === 'alert' || s.phase === 'say' || s.phase === 'present') {
      // 보여 주던 제안이 거둬졌으면(약속 취소 · 다른 곳에서 처리) 닫는다.
      const shown = list.find((x) => x.id === s.suggestionId);
      if (!shown || !isOpen(shown)) apply(closeCompanion(s, now));
      return;
    }
    // 보안 말풍선이 말하는 동안은 다음 제안을 꺼내지 않는다 — 말을 마치면(`policyTalks`) 다시 본다.
    if (policyTalking(s, now)) return;
    const next = list
      .filter((x) => x.status === 'pending')
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (next) {
      apply(suggestCompanion(s, now, next.id));
      setStatus(next.id, 'shown');
      return;
    }
    if (openList.length === 0) {
      if (s.phase === 'pending') apply(closeCompanion(s, now));
      return;
    }
    if (s.phase === 'home') {
      const latest = [...openList].sort((a, b) => b.createdAt - a.createdAt)[0];
      apply(parkCompanion(s, now, latest.id));
    }
    // 단계가 바뀔 때도 다시 본다 — 하나가 접히거나 닫히면 줄 선 다음 제안을 꺼낸다.
  }, [enabled, phase, policyTalks, list, openList, apply, setStatus]);

  // 근거 말풍선 테두리 — “!” 와 카드 동안.
  const glowId = current && (phase === 'alert' || phase === 'present') ? current.messageId : null;
  useEffect(() => {
    useLimeGlowStore.getState().setGlow(enabled ? glowId : null);
  }, [enabled, glowId]);
  useEffect(() => () => useLimeGlowStore.getState().setGlow(null), []);

  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    },
    [],
  );

  const say = noticeText ?? (current && phase === 'say' ? sayText(current, roomTitle) : null);

  // 스크린리더 — 말풍선이 뜨면 한 번 읽는다.
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!say || announced.current === say) return;
    announced.current = say;
    AccessibilityInfo.announceForAccessibility(say);
  }, [say]);

  /** 무대의 시계 — 같은 약속 알림(duplicate)은 말만 하고 접지 않고 닫는다. */
  const step = useCallback(
    (now: number) => {
      const prev = state.current;
      let next = stepCompanion(prev, now);
      if (prev.phase === 'say' && next.phase === 'pending') {
        const shown = useAssistantStore
          .getState()
          .byRoom[roomId]?.find((x) => x.id === prev.suggestionId);
        if (shown?.kind === 'duplicate') {
          setStatus(shown.id, 'dismissed');
          next = closeCompanion(next, now);
        }
      }
      if (next.phase !== prev.phase || next.suggestionId !== prev.suggestionId) apply(next);
      else state.current = next;
      syncPolicyTalks(state.current, now);
      return state.current;
    },
    [apply, roomId, setStatus, syncPolicyTalks],
  );

  const signal = useCallback(() => {
    if (!enabled) return;
    // 걷기 · 졸기만 바뀐다 — 스레드를 다시 그리지 않는다.
    state.current = signalCompanion(state.current, Date.now());
  }, [enabled]);

  // 제안이 먼저다. 접힌 “!” 곁에서는 띄운다 — 답하지 않은 제안이 남은 방에서 영영 못 묻는 일이 없게.
  const modelOffer =
    enabled &&
    modelOfferDue &&
    (phase === 'home' || phase === 'pending') &&
    toast === null &&
    noticeText === null;

  // 새 모델 제안의 크기 — 지금 모델이 매니페스트로 바뀌면 따라간다.
  const offerBytes = useCurrentModelSpec().bytes;
  const offerAnnounced = useRef(false);
  useEffect(() => {
    if (!modelOffer || offerAnnounced.current) return;
    offerAnnounced.current = true;
    AccessibilityInfo.announceForAccessibility(
      `${MODEL_OFFER(assistantService.usingOlderModel())} ${MODEL_OFFER_SIZE(offerBytes)}`,
    );
  }, [modelOffer, offerBytes]);

  // ‘알릴 때만’ 이어도 보안 알림은 라임이가 전한다.
  const visible =
    enabled &&
    (visibility === 'always' ||
      phase !== 'home' ||
      toast !== null ||
      noticeText !== null ||
      modelOffer ||
      policyNotice !== null);

  const api = useMemo<CompanionApi | null>(() => {
    if (!enabled) return null;
    return {
      roomId,
      roomTitle,
      phase,
      visible,
      current,
      openCount: openList.length,
      say,
      toast,
      initial,
      step,
      signal,
      open: () => {
        let s = state.current;
        // 접힌 것을 눌렀는데 그 제안이 이미 끝났으면 가장 최근 열린 제안으로.
        const target = list.find((x) => x.id === s.suggestionId);
        if (s.phase === 'pending' && (!target || !isOpen(target))) {
          const latest = [...openList].sort((a, b) => b.createdAt - a.createdAt)[0];
          if (!latest) return;
          s = { ...s, suggestionId: latest.id };
        }
        apply(openCompanion(s, Date.now()));
      },
      // `id` 를 주면 그 제안만 — 저장을 기다리는 사이 다른 제안이 떠 있으면 그것은 닫지 않는다.
      resolve: (status, id = state.current.suggestionId ?? undefined) => {
        if (id && status) setStatus(id, status);
        if (id !== undefined && state.current.suggestionId !== id) return;
        setOverlayHeight(0);
        apply(closeCompanion(state.current, Date.now()));
      },
      notice: (text, status, id = state.current.suggestionId ?? undefined) => {
        if (id && status) setStatus(id, status);
        if (id === undefined || state.current.suggestionId === id) {
          setOverlayHeight(0);
          if (state.current.phase !== 'home') apply(closeCompanion(state.current, Date.now()));
        }
        // 보안 말풍선이 말하는 중이면 끝난 뒤에 한다.
        if (policyTalksRef.current) noticeHeld.current = text;
        else showNotice(text);
      },
      fold: () => apply(foldCompanion(state.current, Date.now())),
      showToast: (text) => {
        setToast(text);
        later(() => setToast(null), TOAST_MS);
      },
      setOverlayHeight,
      reportContext,
      missedReport,
      modelOffer,
      answerModelOffer,
      policy: policyNotice,
      policyTalking: policyTalks,
      policyRev: policyView.rev,
      policyAt: policyView.at,
      peek: () => state.current,
      reshowPolicy,
      reduced,
    };
  }, [
    policyNotice,
    policyTalks,
    policyView,
    reshowPolicy,
    reduced,
    enabled,
    visible,
    phase,
    toast,
    roomId,
    roomTitle,
    current,
    openList,
    list,
    say,
    initial,
    step,
    signal,
    apply,
    setStatus,
    later,
    showNotice,
    reportContext,
    missedReport,
    modelOffer,
    answerModelOffer,
  ]);

  const showBang = phase === 'alert' || phase === 'pending';
  const showOverlay =
    phase === 'say' || phase === 'present' || noticeText !== null || toast !== null || modelOffer;
  const inset = !visible
    ? 0
    : HEAD +
      (showBang ? (phase === 'pending' ? MINI_BANG_SIZE.height : BANG_SIZE.height) + 6 : 0) +
      (showOverlay ? overlayHeight + 8 : 0);

  const busy = useCallback(
    () => enabled && (phase === 'alert' || phase === 'say' || phase === 'present' || policyTalks),
    [enabled, phase, policyTalks],
  );

  return { api, inset, signal, busy, policy, listScroll };
}

/** 스레드 화면 전체를 감싼다 — 터치를 보기만 하고(`return false`) 원래 주인에게 보낸다. */
export function CompanionScope({
  controller,
  style,
  children,
}: {
  controller: CompanionController;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const { api } = controller;
  return (
    <CompanionContext.Provider value={api}>
      <View
        style={[styles.flex, style]}
        onStartShouldSetResponderCapture={() => {
          api?.signal();
          return false;
        }}
      >
        {children}
      </View>
    </CompanionContext.Provider>
  );
}

export function useCompanion(): CompanionApi | null {
  return useContext(CompanionContext);
}

/** 목록 영역 위에 깐다. 목록과 같은 부모 안, 목록 **뒤에** 둔다(위에 그려지게). */
export function CompanionStage() {
  const api = useContext(CompanionContext);
  if (!api || !api.visible) return null;
  return <Stage api={api} />;
}

function Stage({ api }: { api: CompanionApi }) {
  const t = useT();
  const [width, setWidth] = useState(0);
  // 보안 알림으로 막 나타났으면(‘알릴 때만’) 그 순간의 모습으로 시작한다(진동과 같이 뛴다). 오래된 알림이면 지금
  // 모습 — 숨었다 다시 나온 무대가 지난 점프를 다시 하지 않게.
  const [pose, setPose] = useState<CompanionPose>(() => {
    if (api.policy === null) return roundPose(companionPose(api.initial, api.initial.modeSince));
    const now = Date.now();
    return roundPose(companionPose(api.peek(), now - api.policyAt <= TICK_MS ? api.policyAt : now));
  });
  const step = api.step;
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      const next = roundPose(companionPose(step(now), now));
      setPose((prev) => (samePose(prev, next) ? prev : next));
    }, TICK_MS);
    return () => clearInterval(id);
  }, [step]);
  // 보안 알림이 바뀌면 바로 그린다 — 진동과 같은 순간 뛰도록(80ms 시계를 기다리지 않는다).
  const [drawnRev, setDrawnRev] = useState(api.policyRev);
  if (drawnRev !== api.policyRev) {
    setDrawnRev(api.policyRev);
    setPose(roundPose(companionPose(api.peek(), api.policyAt)));
  }

  // 제자리 점프 한 번 — 뜰 때 감속, 내려올 때 가속. 착지하면 살짝 눌렸다 돌아온다.
  const hopAt = pose.policy?.hopAt ?? null;
  const lift = useSharedValue(0);
  const squash = useSharedValue(0);
  useEffect(() => {
    if (hopAt === null) return;
    const half = POLICY_HOP_MS / 2;
    lift.value = withSequence(
      withTiming(POLICY_HOP, { duration: half, easing: Easing.out(Easing.quad) }),
      withTiming(0, { duration: half, easing: Easing.in(Easing.quad) }),
    );
    squash.value = withDelay(
      POLICY_HOP_MS,
      withSequence(
        withTiming(1, { duration: POLICY_SQUASH_MS / 2 }),
        withTiming(0, { duration: POLICY_SQUASH_MS / 2 }),
      ),
    );
  }, [hopAt, lift, squash]);
  const density = DENSITY;
  // 높이는 기기 픽셀에 맞춘다 — 픽셀 그림이 번지지 않게.
  const hopStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.round(lift.value * density) / density }],
  }));
  const squashStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: 1 + 0.08 * squash.value }, { scaleY: 1 - 0.12 * squash.value }],
  }));

  const bangHeight = pose.bang ? (pose.bang.mini ? MINI_BANG_SIZE.height : BANG_SIZE.height) : 0;
  const overlayBottom = HEAD + (bangHeight ? bangHeight + 6 : 0) + 4;
  const showCard = api.phase === 'present' || api.toast !== null || api.modelOffer;
  const policy = api.policy === null ? null : pose.policy;
  const place = policyPlacement(pose.x, width);
  // 제안이 없을 때 보안 알림이 있으면 라임이를 눌러도 다시 말한다 — 제보는 초안을 보내거나 지운 뒤에.
  const reshows = api.phase === 'home' && policy !== null;
  const reshowLabel = t('Show the security notice again', '보안 알림 다시 보기');

  return (
    <View
      pointerEvents="box-none"
      style={styles.stage}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      testID="companion-stage"
    >
      {/* 라임이와 머리에 붙은 “!” — 보안 알림 때 함께 뛴다. */}
      <Animated.View
        pointerEvents="box-none"
        style={[styles.stage, hopStyle]}
        testID={hopAt !== null ? 'companion-lime-hop' : undefined}
      >
        <Pressable
          onPress={
            api.phase !== 'home'
              ? api.open
              : reshows
                ? api.reshowPolicy
                : () => openLimeReport(api, null)
          }
          hitSlop={8}
          importantForAccessibility="yes"
          accessibilityRole="button"
          accessibilityLabel={
            api.phase !== 'home'
              ? t('Show Lime’s suggestion', '라임이 제안 보기')
              : reshows
                ? reshowLabel
                : t('Report to Lime', '라임이에게 제보하기')
          }
          style={[styles.sprite, { left: pose.x - SPRITE_BOX.width / 2, bottom: -SPRITE_BOX.pad }]}
          testID="companion-lime"
        >
          <Animated.View style={[styles.squash, squashStyle]}>
            <MasticonSprite frame={pose.frame} color={redesignColors.lime} />
          </Animated.View>
        </Pressable>

        {pose.bang ? (
          <Pressable
            onPress={api.open}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('Show Lime’s suggestion', '라임이 제안 보기')}
            style={[
              styles.bang,
              {
                left: pose.x - (pose.bang.mini ? MINI_BANG_SIZE.width : BANG_SIZE.width) / 2,
                bottom: HEAD + 4 + pose.bang.lift,
              },
            ]}
            testID={pose.bang.mini ? 'companion-bang-mini' : 'companion-bang'}
          >
            <BangMark mini={pose.bang.mini} count={api.openCount} />
          </Pressable>
        ) : null}

        {policy?.bang ? (
          <View
            pointerEvents="none"
            style={[styles.bang, { left: place.bangLeft, bottom: place.bangBottom }]}
            testID="companion-policy-bang"
          >
            <BangMark />
          </View>
        ) : null}
      </Animated.View>

      {policy?.mini ? (
        <Pressable
          onPress={api.reshowPolicy}
          hitSlop={MINI_HIT}
          accessibilityRole="button"
          accessibilityLabel={reshowLabel}
          style={[styles.bang, { left: place.bangLeft, bottom: place.miniBottom }]}
          testID="companion-policy-mini"
        >
          <BangMark mini />
        </Pressable>
      ) : null}

      {policy?.say && api.policy && width > 0 ? (
        <PolicySay
          key={policy.say.at}
          line={api.policy.line}
          label={api.policy.label}
          limeX={pose.x}
          stageWidth={width}
          folding={policy.say.folding}
          reduced={api.reduced}
        />
      ) : null}

      {api.say && width > 0 ? (
        <LimeSay
          key={api.say}
          text={api.say}
          limeX={pose.x}
          stageWidth={width}
          bottom={HEAD + 2}
          onPress={api.open}
          onHeight={api.setOverlayHeight}
        />
      ) : null}

      {showCard ? (
        <View
          style={[styles.overlay, { bottom: overlayBottom }]}
          pointerEvents="box-none"
          onLayout={(e) => api.setOverlayHeight(e.nativeEvent.layout.height)}
        >
          <LimeCardHost />
        </View>
      ) : null}
    </View>
  );
}

/** 작은 “!” 는 라임이 바로 옆이다 — 라임이 쪽(왼쪽)으로는 덜 넓혀 라임이 누르기와 겹치지 않게. */
const MINI_HIT = { top: 10, bottom: 10, left: 2, right: 10 } as const;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stage: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 },
  sprite: { position: 'absolute', width: SPRITE_BOX.width, height: SPRITE_BOX.height },
  // 착지 눌림은 발 쪽(아래 가운데)을 축으로.
  squash: { width: SPRITE_BOX.width, height: SPRITE_BOX.height, transformOrigin: '50% 100%' },
  bang: { position: 'absolute' },
  overlay: { position: 'absolute', left: 12, right: 12 },
});
