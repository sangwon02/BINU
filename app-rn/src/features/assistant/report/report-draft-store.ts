import { create } from 'zustand';

import type { Suggestion } from '../suggestion';
import { narrowContext, sameContext, type ReportContext } from './report-model';

/**
 * 제보 화면에 넘길 것 — 대화 글이라 라우트 파라미터로 보내지 않고 메모리에만 잠깐 둔다(저장하지 않는다).
 * 화면이 닫히면 비운다.
 */
export interface LimeReportDraft extends ReportContext {
  roomId: string;
  /** 제보하는 제안 — 라임이를 눌러 말하지 않은 곳을 제보하면 null. */
  suggestion: Suggestion | null;
  /** 판정을 읽을 메시지 — 제안의 근거, 제안이 없으면 고정한 경계. 경계가 없으면 null. */
  anchorMessageId: string | null;
  /** 스레드의 지금 목록으로 다시 뽑는다 — 화면이 열린 사이 지워지거나 가려진 글을 내보내지 않게. */
  current: () => ReportContext;
  /** 보낸 뒤 — 라임이가 토스트를 띄운다. */
  onSent: () => void;
}

interface LimeReportDraftState {
  draft: LimeReportDraft | null;
  /** 지금 보여 주는 대화 — 연 뒤로 사라진 글이 빠진다(`draft` 는 열 때 그대로다). */
  shown: ReportContext | null;
  open(draft: LimeReportDraft): void;
  /** 그 초안만 비운다 — 닫히는 화면이 그 사이 새로 연 초안을 지우지 않게. */
  clear(draft: LimeReportDraft): void;
  /** 스레드 목록이 바뀌었다 — 보여 주는 대화를 다시 맞춘다. */
  refresh(): void;
}

export const useLimeReportDraftStore = create<LimeReportDraftState>((set) => ({
  draft: null,
  shown: null,
  open: (draft) => set({ draft, shown: draft }),
  clear: (draft) => set((s) => (s.draft === draft ? { draft: null, shown: null } : s)),
  refresh: () =>
    set((s) => {
      if (s.draft === null || s.shown === null) return s;
      const next = narrowContext(s.shown, s.draft.current());
      return sameContext(next, s.shown) ? s : { shown: next };
    }),
}));
