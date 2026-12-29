import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';

import { useToastStore } from '@/components/toast';
import { useChatDraftStore } from '@/features/chats/chat-draft-store';
import { NEW_CONVERSATION_MODE, conversationRoute } from '@/features/chats/new-conversation';
import { useOpenChatRoom } from '@/features/chats/use-open-chat-room';
import { useStartSecretConversation } from '@/features/chats/use-start-secret-conversation';
import { useT } from '@/features/i18n/language-store';
import { hapticWarning } from '@/lib/haptics';
import { useAuthStore } from '@/store/auth-store';

import { getPolicySnapshot, usePolicyStore } from '../policy-store';
import { putDraftHandoff, removeDraftHandoff } from '../send/draft-handoff';
import { POLICY_MODULE_STATE, usePolicyModuleState } from '../send/policy-module-state';
import {
  POLICY_SEND_PHASE,
  PolicySendSheet,
  type PolicySendPhase,
} from '../send/policy-send-sheet';
import type { PolicyHit, PrevMessage } from '../types';
import { resolveDeepCheck, type DeepCheck } from './deep-check';
import {
  feedbackOnCleared,
  feedbackOnHits,
  feedbackOnSend,
  initialDraftFeedback,
} from './draft-session';
import {
  policyCheckTimeoutText,
  policyHintText,
  policyLimeLine,
  policySecretFailedText,
  type PolicyLimeLine,
} from './policy-copy';
import { usePolicySessionStore } from './policy-session-store';
import { runRuleStage, type RuleStageResult } from './rule-stage';

/**
 * 보내기 전 보안 확인 — AI 를 켠 일반 1:1 방의 입력창(설계서 v1.8 "전송 검사" · 9절, 제안서 §5).
 *
 * - 입력이 500ms 멈추면 1단계(규칙)를 돌려 알리고(`alert` — 라임이가 전한다), 초안당 한 번 진동한다. 2단계(카드
 *   검색 + 판정)가 있으면 이어서 돌리고, 결과가 늦게 오면(그사이 초안이 바뀌면) 버린다.
 * - 알림 번호는 진동한 순간 · 걸린 것이 없다가 생긴 순간에 바뀐다(라임이가 새로 말한다). 그 밖에 걸린 것이 늘면
 *   글만 바뀐다.
 * - SEND 때 걸린 게 있으면 카드로 한 번 묻는다. 입력 중 진동을 줬으면 카드는 진동 없이.
 * - 2단계가 아직이면 잠깐(200ms 뒤부터 '확인 중', 최대 1.5초) 기다리고, 넘기면 알린 뒤 다음 SEND 는 보낸다.
 * - 막지 않는다: [그대로 보내기] 는 늘 있고, 실패는 모두 "걸린 것 없음" 이다.
 * - 카드 · '확인 중' 이 떠 있는 동안의 SEND 는 보내지 않고, 카드 버튼은 카드마다 한 번만 돈다. 글이 나갔거나
 *   바뀌면(입력창이 비거나 다른 글) 그 글의 카드 · 기다림 · 비밀방 열기를 거둔다.
 * - 바깥 · 뒤로 · 끌기 = 취소는 닫기를 **시작한 순간** 건다 — 내려가는 200ms 동안 온 결과가 보내거나
 *   카드를 띄우거나 비밀방으로 데려가지 않는다.
 * - 걸린 값 · 초안은 메모리에서만 쓴다(감지 기록 없음).
 */

/** 한 덩어리를 다 쓴 시점으로 보는 입력 멈춤(설계서 v1.8 초기값). */
export const POLICY_PAUSE_MS = 500;
/** SEND 때 2단계를 기다리는 최대 시간(설계서 v1.8 초기값). */
export const POLICY_SEND_WAIT_MS = 1500;
/**
 * SEND 때 '확인 중' 을 띄우기까지 — 카드 검색만으로 끝나는 대부분은 이 안에 끝나 시트가 번쩍이지 않는다.
 * 그동안 보내기는 잠깐 미뤄진다.
 */
export const POLICY_CHECKING_DELAY_MS = 200;

export interface PolicyComposerCheckInput {
  /** AI 를 켠 일반 1:1 · 입력창이 열려 있고 상대를 안다 — 아니면 아무것도 하지 않는다. */
  enabled: boolean;
  /** 방 열쇠(`chatRowKey`) — 같은 방에서 이미 알린 것을 가린다. */
  roomKey: string;
  peerUserId: string;
  draft: string;
  /** 이 방의 직전 메시지 — 2단계 입력. */
  prev: PrevMessage | null;
  /** 이 상대와 비밀방을 열 수 있다(서로 친구 · 차단 아님). */
  secretAllowed: boolean;
  /** 원래 방 초안 열쇠(`chatDraftKey`) — 비밀방으로 넘긴 뒤 지울 곳. */
  sourceDraftKey: string;
  /**
   * 카드에서 [그대로 보내기] · 확인이 깨끗하게 끝났을 때 — 입력창 보내기와 같은 길(보내며 입력창을 비운다).
   * 비우기 전까지 같은 글로 온 누름은 이미 나간 글로 보고 거른다.
   */
  onSendAnyway: (text: string) => void;
  /** 2단계 — 넘기지 않으면 `resolveDeepCheck()`, null 이면 1단계만. */
  deepCheck?: DeepCheck | null;
}

/** 라임이가 전할 입력 중 알림. */
export interface PolicyLimeAlert {
  /** 새 알림마다 바뀐다(진동한 순간 · 걸린 것이 생긴 순간) — 같은 번호면 글만 바뀐 것이다. */
  id: number;
  /** 진동과 함께 왔다 — 라임이가 “!” 하며 뛴다. 이 방에서 이미 알린 것이면 false(조용히 말한다). */
  loud: boolean;
  /** 말풍선 한 줄. */
  line: PolicyLimeLine;
  /** 스크린리더가 읽는 온 문장(모듈 꼬리 포함). */
  label: string;
}

export interface PolicyComposerCheck {
  /** 입력 중 알림 — 걸린 게 없으면 null. 스레드가 라임이에게 넘긴다. */
  alert: PolicyLimeAlert | null;
  /** SEND 카드 — 스레드가 화면 어딘가에 그린다. */
  sheet: ReactNode;
  /** 입력창 보내기 직전 — true 면 이번 누름은 보내지 않는다(카드 · 확인 중). */
  interceptSend: (text: string) => boolean;
}

const NO_HITS: readonly PolicyHit[] = [];

/** 지금 알리는 것 — 걸린 것 + 알림 번호. */
interface Shown {
  hits: readonly PolicyHit[];
  id: number;
  loud: boolean;
}

const NO_SHOWN: Shown = { hits: NO_HITS, id: 0, loud: false };

/** 2단계 한 번 — 초안 하나에 하나. */
interface DeepRun {
  draft: string;
  controller: AbortController;
  done: boolean;
  hit: PolicyHit | null;
  /** 모델이 내려가 멈췄다(백그라운드 등) — 끝나지 않은 검사다. 다음 SEND 가 새로 한다. */
  interrupted: boolean;
  /** 끝나거나 끊기면 풀린다(실패도 풀린다). */
  settled: Promise<void>;
}

interface SheetState {
  /** 띄울 때마다 새 번호 — 버튼은 자기 시트에서 한 번만 돈다. */
  id: number;
  visible: boolean;
  phase: PolicySendPhase;
  text: string;
  hits: readonly PolicyHit[];
}

export function usePolicyComposerCheck(input: PolicyComposerCheckInput): PolicyComposerCheck {
  const { enabled, draft, secretAllowed } = input;
  const t = useT();
  const username = useAuthStore((s) => s.username);
  const moduleState = usePolicyModuleState();
  const { start: startSecret } = useStartSecretConversation();
  const openRoom = useOpenChatRoom();
  const deepCheck = input.deepCheck === undefined ? resolveDeepCheck() : input.deepCheck;

  const [shown, setShown] = useState<Shown>(NO_SHOWN);
  const [sheet, setSheetState] = useState<SheetState | null>(null);
  /** 비밀방을 여는 시트 번호 — 그 시트만 돌림표 · 잠금(취소한 옛 시도가 다음 카드를 잠그지 않게). */
  const [busyId, setBusyId] = useState<number | null>(null);
  // 그려지기 전에도 읽는 시트 — 모달이 뜨기 전의 두 번째 SEND · 버튼 두 번 누름을 같은 틱에서 가린다.
  const sheetRef = useRef<SheetState | null>(null);
  const sheetSeq = useRef(0);

  const blank = !enabled || draft.trim() === '';
  // 비웠거나 꺼졌으면 안내도 지운다 — 다음 초안 첫 글자에 옛 안내가 남지 않게.
  if (blank && shown !== NO_SHOWN) setShown(NO_SHOWN);

  // 타이머 · 비동기 결과가 읽는 최신 값 — 그려진 뒤에 따라간다.
  const latest = useRef({ ...input, deepCheck, moduleState, t });
  useLayoutEffect(() => {
    latest.current = { ...input, deepCheck, moduleState, t };
  });
  const feedback = useRef(initialDraftFeedback());
  /** 지금 알림의 번호 — 비우거나 걸린 것이 없어지면 null(다음에 걸리면 새 번호). */
  const notice = useRef<{ id: number; loud: boolean } | null>(null);
  const noticeSeq = useRef(0);
  const deepRun = useRef<DeepRun | null>(null);
  const sendWait = useRef<{ text: string; cancel: () => void } | null>(null);
  /**
   * 지금 여는 비밀방(시트 번호 · 상대 · 넣어 둔 글 번호) — 시트를 닫거나 방을 나가면 비워 늦게 열린 방으로
   * 데려가지 않는다. 비어 있으면 새로 열 수 있다(거둔 옛 시도가 아직 돌아도 — 같은 상대 열기는 `start` 가
   * 하나로 묶는다).
   */
  const secretAttempt = useRef<{ id: number; peer: string; token: number } | null>(null);
  /**
   * 이 훅이 대신 보낸 글(카드 [그대로 보내기] · 확인 뒤 자동 보내기). 입력창이 한 번 비고 다시 쓰기 전까지 같은
   * 글로 온 누름은 이미 나간 글이다 — iOS 는 기다리는 동안 한 번 더 누르면 그 조합 확정이 비우기보다 늦게 와,
   * 비운 입력창에서 옛 글로 다시 묻고 보냈다(두 번 보내기).
   */
  const justSent = useRef<{ text: string; sawBlank: boolean } | null>(null);

  const abortDeep = useCallback(() => {
    deepRun.current?.controller.abort();
    deepRun.current = null;
  }, []);

  const cancelWait = useCallback(() => {
    sendWait.current?.cancel();
  }, []);

  /**
   * 비밀방 열기를 거둔다 — 넣어 둔 글도 바로 뺀다. `start` 가 끝날 때까지(BLE · 서버) 두면 그사이 목록에서
   * 연 같은 상대의 비밀방이 취소한 글을 꺼내 가고 원래 초안을 지운다.
   */
  const dropSecretAttempt = useCallback(() => {
    const a = secretAttempt.current;
    secretAttempt.current = null;
    if (a !== null) removeDraftHandoff(a.peer, a.token);
  }, []);

  /** 시트는 여기로만 바꾼다 — ref 가 먼저 바뀌어 다음 누름이 바로 본다. */
  const updateSheet = useCallback((next: (s: SheetState | null) => SheetState | null) => {
    const value = next(sheetRef.current);
    if (value === sheetRef.current) return;
    sheetRef.current = value;
    setSheetState(value);
  }, []);

  const openSheet = useCallback(
    (phase: PolicySendPhase, text: string, hits: readonly PolicyHit[]) => {
      sheetSeq.current += 1;
      const id = sheetSeq.current;
      updateSheet(() => ({ id, visible: true, phase, text, hits }));
    },
    [updateSheet],
  );

  const hideSheet = useCallback(() => {
    updateSheet((s) => (s === null || !s.visible ? s : { ...s, visible: false }));
  }, [updateSheet]);

  /** 입력 중 결과를 알린다 — 진동은 초안당 한 번, 이 방에서 처음 걸린 것일 때만. */
  const showHits = useCallback((hits: readonly PolicyHit[]) => {
    const { roomKey } = latest.current;
    const session = usePolicySessionStore.getState();
    const r = feedbackOnHits(feedback.current, hits, session.seenSet(roomKey));
    feedback.current = r.next;
    if (r.newlySeen.length > 0) session.markSeen(roomKey, r.newlySeen);
    if (r.haptic) {
      hapticWarning();
      // `accessibilityLiveRegion` 은 안드로이드 전용이다 — VoiceOver 는 진동과 함께 한 번 말해 줘야 안다.
      if (Platform.OS === 'ios') {
        const cur = latest.current;
        const shown = cur.secretAllowed ? cur.moduleState : POLICY_MODULE_STATE.none;
        const say = policyHintText(hits, shown, cur.t);
        if (say !== null) AccessibilityInfo.announceForAccessibility(say);
      }
    }
    if (hits.length === 0) {
      notice.current = null;
      setShown(NO_SHOWN);
      return;
    }
    if (notice.current === null || r.haptic) {
      noticeSeq.current += 1;
      notice.current = { id: noticeSeq.current, loud: r.haptic };
    }
    setShown({ hits, ...notice.current });
  }, []);

  /** SEND 규칙 — 카드를 띄웠으면 true. */
  const decideSend = useCallback(
    (text: string, hits: readonly PolicyHit[]): boolean => {
      const { roomKey } = latest.current;
      const session = usePolicySessionStore.getState();
      const r = feedbackOnSend(feedback.current, text, hits, session.seenSet(roomKey));
      if (r.action === 'send') return false;
      feedback.current = r.next;
      if (r.newlySeen.length > 0) session.markSeen(roomKey, r.newlySeen);
      if (r.haptic) hapticWarning();
      openSheet(POLICY_SEND_PHASE.card, text, hits);
      return true;
    },
    [openSheet],
  );

  const startDeep = useCallback(
    (text: string, rules: RuleStageResult): DeepRun | null => {
      const deep = latest.current.deepCheck;
      if (deep === null) return null;
      deepRun.current?.controller.abort();
      const controller = new AbortController();
      const run: DeepRun = {
        draft: text,
        controller,
        done: false,
        hit: null,
        interrupted: false,
        settled: Promise.resolve(),
      };
      run.settled = (async () => {
        let hit: PolicyHit | null = null;
        let interrupted = false;
        try {
          const result = await deep(
            { draft: text, prev: latest.current.prev, rules },
            controller.signal,
          );
          hit = result.hit;
          interrupted = result.interrupted === true;
        } catch {
          // 어떤 실패도 "걸린 것 없음" — 보내기를 막지 않는다.
        }
        if (controller.signal.aborted) return;
        // 모델이 내려가 멈췄다 — 끝난 검사로 남기지 않는다. 같은 글로 돌아와 누른 SEND 가 다시 확인한다.
        if (interrupted) {
          run.interrupted = true;
          if (deepRun.current === run) deepRun.current = null;
          return;
        }
        run.done = true;
        run.hit = hit;
        const cur = latest.current;
        // 늦게 온 결과 — 그사이 초안이 바뀌었으면 버린다.
        if (hit === null || !cur.enabled || cur.draft !== text) return;
        const merged = [...rules.immediate, hit];
        showHits(merged);
        // ①로 이미 띄운 카드에는 이유를 더한다(설계서 v1.8 9절 "감지가 겹칠 때").
        updateSheet((s) =>
          s !== null && s.visible && s.phase === POLICY_SEND_PHASE.card && s.text === text
            ? { ...s, hits: merged }
            : s,
        );
      })();
      deepRun.current = run;
      return run;
    },
    [showHits, updateSheet],
  );

  const sendAnyway = useCallback(
    (text: string) => {
      cancelWait();
      hideSheet();
      justSent.current = { text, sawBlank: false };
      latest.current.onSendAnyway(text);
    },
    [cancelWait, hideSheet],
  );

  /** 시트의 [그대로 보내기] — 그 시트에서 한 번만(두 번 눌러도 한 번 보낸다). */
  const sendAnywayFromSheet = useCallback(
    (id: number) => {
      const s = sheetRef.current;
      if (s === null || s.id !== id || !s.visible) return;
      sendAnyway(s.text);
    },
    [sendAnyway],
  );

  /** SEND 때 2단계가 아직이면 기다린다 — 걸리면 카드, 깨끗하면 보내기, 넘기면 알리고 다음 SEND 는 보낸다. */
  const waitForDeep = useCallback(
    (text: string, rules: RuleStageResult, run: DeepRun) => {
      let open = true;
      const timers: ReturnType<typeof setTimeout>[] = [];
      const cancel = () => {
        open = false;
        timers.forEach(clearTimeout);
        if (sendWait.current?.cancel === cancel) sendWait.current = null;
      };
      sendWait.current = { text, cancel };
      timers.push(
        setTimeout(() => {
          if (!open) return;
          openSheet(POLICY_SEND_PHASE.checking, text, NO_HITS);
        }, POLICY_CHECKING_DELAY_MS),
      );
      timers.push(
        setTimeout(() => {
          if (!open) return;
          cancel();
          feedback.current = { ...feedback.current, cardShownFor: text };
          hideSheet();
          useToastStore.getState().show(policyCheckTimeoutText(latest.current.t));
        }, POLICY_SEND_WAIT_MS),
      );
      void run.settled.then(() => {
        if (!open) return;
        cancel();
        // 기다리는 사이 모델이 내려갔다(백그라운드) — 확인하지 못한 글은 보내지 않는다. 초안은 그대로, 다음 SEND 가
        // 새로 확인한다.
        if (run.interrupted) {
          hideSheet();
          return;
        }
        const hits = run.done && run.hit !== null ? [...rules.immediate, run.hit] : rules.immediate;
        if (latest.current.enabled && decideSend(text, hits)) return;
        sendAnyway(text);
      });
    },
    [decideSend, hideSheet, openSheet, sendAnyway],
  );

  // 대신 보낸 글은 입력창이 비었다가 다시 쓰이거나(같은 글이라도 새 글) 다른 글이 되면 잊는다.
  useEffect(() => {
    const sent = justSent.current;
    if (sent === null) return;
    if (blank) sent.sawBlank = true;
    else if (sent.sawBlank || sent.text !== draft) justSent.current = null;
  }, [blank, draft]);

  // 글이 나갔거나(비움) 바뀌면 그 글의 기다림 · 카드 · 비밀방 열기를 거둔다 — 이미 나간 글을 다시 보내지 않게.
  // 초안이 바뀔 때만 본다: iOS 는 조합을 확정한 글로 묻고 입력창 글이 뒤따라 같아진다.
  useEffect(() => {
    const wait = sendWait.current;
    if (wait !== null && (blank || wait.text !== draft)) wait.cancel();
    const s = sheetRef.current;
    if (s !== null && s.visible && (blank || s.text !== draft)) {
      dropSecretAttempt();
      hideSheet();
    }
  }, [blank, draft, hideSheet, dropSecretAttempt]);

  // 입력 멈춤 — 500ms 뒤 1단계 → 2단계. 비우면 새 초안이다.
  useEffect(() => {
    if (blank) {
      feedback.current = feedbackOnCleared(feedback.current);
      notice.current = null;
      abortDeep();
      return;
    }
    // 다른 초안의 2단계는 끊는다 — 단 SEND 가 기다리는 것은 둔다.
    if (deepRun.current !== null && deepRun.current.draft !== draft && sendWait.current === null) {
      abortDeep();
    }
    const id = setTimeout(() => {
      const rules = runRuleStage(draft, getPolicySnapshot());
      showHits(rules.immediate);
      if (deepRun.current?.draft === draft) return;
      // 백그라운드면 2단계는 쉰다(내린 모델을 다시 올리지 않게) — 이 글은 SEND 때 확인한다.
      if (AppState.currentState === 'background') return;
      startDeep(draft, rules);
    }, POLICY_PAUSE_MS);
    return () => clearTimeout(id);
  }, [blank, draft, abortDeep, showHits, startDeep]);

  // 켤 때 이 계정의 보안 파일을 읽어 둔다(한 번만 — 저장소가 알아서 거른다).
  useEffect(() => {
    if (!enabled || username === '') return;
    void usePolicyStore.getState().hydrate(username);
  }, [enabled, username]);

  useEffect(
    () => () => {
      abortDeep();
      cancelWait();
      dropSecretAttempt();
    },
    [abortDeep, cancelWait, dropSecretAttempt],
  );

  const interceptSend = useCallback(
    (text: string): boolean => {
      if (!latest.current.enabled || text.trim() === '') return false;
      // 방금 대신 보낸 글이 늦게 다시 왔다 — 보내지도 묻지도 않는다.
      if (justSent.current?.text === text) return true;
      // '확인 중' · 카드가 떠 있는데 또 누름 — 모달이 그려지기 전의 두 번째 누름도 보내지 않는다.
      if (sendWait.current !== null || sheetRef.current?.visible === true) return true;
      const rules = runRuleStage(text, getPolicySnapshot());
      const known = deepRun.current?.draft === text ? deepRun.current : null;
      const deepHit = known?.done === true ? known.hit : null;
      if (decideSend(text, deepHit === null ? rules.immediate : [...rules.immediate, deepHit])) {
        return true;
      }
      // 이미 카드를 본 글 · 판정이 끝난 글은 그대로 보낸다.
      if (feedback.current.cardShownFor === text || known?.done === true) return false;
      const run = known ?? startDeep(text, rules);
      if (run === null) return false;
      waitForDeep(text, rules, run);
      return true;
    },
    [decideSend, startDeep, waitForDeep],
  );

  const goSecret = useCallback(
    async (id: number) => {
      const s = sheetRef.current;
      if (s === null || s.id !== id || !s.visible) return;
      const cur = latest.current;
      const peer = cur.peerUserId;
      if (secretAttempt.current !== null || peer === '') return;
      if (!cur.secretAllowed || cur.moduleState !== POLICY_MODULE_STATE.connected) return;
      const text = s.text;
      setBusyId(id);
      // 넘길 글을 먼저 넣어 둔다 — 비밀방 화면이 열리자마자 꺼낸다. 거둘 때는 이 번호로만.
      const token = putDraftHandoff({
        peer,
        text,
        sourceKey: cur.sourceDraftKey,
        sourceSnapshot: useChatDraftStore.getState().drafts[cur.sourceDraftKey] ?? '',
      });
      secretAttempt.current = { id, peer, token };
      let roomId: string | null = null;
      try {
        roomId = await startSecret(peer);
      } catch {
        roomId = null;
      }
      setBusyId((b) => (b === id ? null : b));
      // 기다리는 사이 시트를 닫았거나(바깥 · 뒤로 = 취소) 방을 나갔다 — 넣어 둔 글은 거둘 때 뺐다(남았으면
      // 여기서). 아무 데도 가지 않는다. 그사이 새 시도가 같은 상대로 다시 넣은 글은 둔다(번호가 다르다).
      if (secretAttempt.current?.id !== id) {
        removeDraftHandoff(peer, token);
        return;
      }
      secretAttempt.current = null;
      // 토스트는 모달 아래에 그려지므로 시트부터 내린다.
      hideSheet();
      if (roomId === null) {
        removeDraftHandoff(peer, token);
        useToastStore.getState().show(policySecretFailedText(latest.current.t));
        return;
      }
      // 이 초안의 검사 결과는 버린다 — 글은 비밀방으로 갔다.
      abortDeep();
      feedback.current = feedbackOnCleared(feedback.current);
      notice.current = null;
      setShown(NO_SHOWN);
      openRoom(conversationRoute(NEW_CONVERSATION_MODE.secret, roomId, peer));
    },
    [startSecret, openRoom, hideSheet, abortDeep],
  );

  // 바깥 · 뒤로 · 끌기로 닫기를 시작한 순간 = 취소. 내려가는 동안은 이미 닫힌 시트다 — 버튼 · 늦은 결과가
  // 이 시트를 보지 않고, 그사이 SEND 는 닫은 뒤와 같게 돈다.
  const onSheetCloseStart = useCallback(() => {
    cancelWait();
    dropSecretAttempt();
    hideSheet();
  }, [cancelWait, hideSheet, dropSecretAttempt]);

  // 내려간 뒤 — 취소는 이미 걸었다. 그사이 새로 시작한 기다림 · 새로 띄운 시트(다른 글)는 두고 닫힌 것만 치운다.
  const onSheetClose = useCallback(() => {
    updateSheet((s) => (s !== null && s.visible ? s : null));
  }, [updateSheet]);

  const shownModule = secretAllowed ? moduleState : POLICY_MODULE_STATE.none;
  const alert = useMemo((): PolicyLimeAlert | null => {
    if (blank) return null;
    const line = policyLimeLine(shown.hits, t);
    const label = policyHintText(shown.hits, shownModule, t);
    if (line === null || label === null) return null;
    return { id: shown.id, loud: shown.loud, line, label };
  }, [blank, shown, shownModule, t]);

  return {
    alert,
    sheet:
      sheet === null ? null : (
        <PolicySendSheet
          visible={sheet.visible}
          phase={sheet.phase}
          hits={sheet.hits}
          moduleState={moduleState}
          secretAllowed={secretAllowed}
          busy={busyId === sheet.id}
          onSecret={() => void goSecret(sheet.id)}
          onSendAnyway={() => sendAnywayFromSheet(sheet.id)}
          onCloseStart={onSheetCloseStart}
          onClose={onSheetClose}
        />
      ),
    interceptSend,
  };
}
