import { router, type Href } from 'expo-router';

import { allowNavigate } from '@/lib/navigate-once';

import { useLimeReportDraftStore, type LimeReportDraft } from '../report/report-draft-store';
import type { Suggestion } from '../suggestion';
import type { CompanionApi } from './companion-scope';
import { REPORT_SENT } from './lime-copy';

/** 타입 라우트(`.expo/types`)는 expo 를 돌려야 새 화면을 안다 — 그 전에도 타입이 맞게. */
const REPORT_ROUTE = '/lime-report' as Href & string;

type ReportHost = Pick<CompanionApi, 'roomId' | 'reportContext' | 'missedReport' | 'showToast'>;

/**
 * 제보 화면을 연다 — 카드의 [제보] 는 그 제안으로, 제안이 없을 때 라임이를 누르면 `null` 로. 보낼 대화는 지금 목록에서
 * 뽑아 메모리로 넘긴다(라우트 파라미터에 글을 싣지 않는다).
 *
 * 이동이 허용될 때만 초안을 만든다. 화면은 초안을 한 번만 받으므로, 두 번 눌렀을 때 초안까지 바꾸면 그 화면이 스토어에서
 * 끊겨 `refresh` 가 닿지 않고 [제보하기] 가 계속 막힌다.
 */
export function openLimeReport(api: ReportHost, suggestion: Suggestion | null): void {
  if (!allowNavigate(REPORT_ROUTE)) return;
  const onSent = () => api.showToast(REPORT_SENT());
  const draft: LimeReportDraft =
    suggestion === null
      ? { roomId: api.roomId, suggestion, ...api.missedReport(), onSent }
      : {
          roomId: suggestion.roomId,
          suggestion,
          anchorMessageId: suggestion.messageId,
          ...api.reportContext(suggestion.messageId),
          current: () => api.reportContext(suggestion.messageId),
          onSent,
        };
  useLimeReportDraftStore.getState().open(draft);
  router.push(REPORT_ROUTE);
}
