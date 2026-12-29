import Constants from 'expo-constants';
import { z } from 'zod';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';

import { assistantService } from '../assistant-service';
import { modelSpec } from '../engine/model-registry';
import type { LimeReportDraft } from './report-draft-store';
import {
  buildReportBody,
  narrowContext,
  reportModelId,
  type ReportCategory,
  type ReportContext,
} from './report-model';

/** 망이 반쯤 끊겨도 ‘보내는 중’ 에 멈추지 않게(`RequestOptions.timeoutMs`). */
const REPORT_TIMEOUT_MS = 20_000;

const reportResponseSchema = z.object({ id: z.union([z.string(), z.number()]) });

/**
 * 제보를 보낸다 — 판정 기록은 이 기기의 저장소에서 읽어 함께 싣는다. 못 읽어도 제보는 보낸다. `shown` 은 화면에 보여
 * 준 대화고, 판정을 읽는 사이 사라진 글은 여기서도 뺀다. 실패하면 `ApiRequestError` 를 그대로 던진다(429 는 하루 한도).
 *
 * 제안 없는 제보의 판정은 경계 메시지의 것이라, 그 글이 보내는 줄에 없으면(고쳐서 빠졌다 · 사진 · 잠긴 글) 싣지 않는다.
 */
export async function submitLimeReport(
  draft: LimeReportDraft,
  shown: ReportContext,
  category: ReportCategory,
  detail: string,
): Promise<void> {
  const { suggestion, anchorMessageId } = draft;
  const analysis =
    anchorMessageId === null
      ? null
      : await assistantService.analysisOf(anchorMessageId).catch(() => null);
  const { messages, anchorWithheld } = narrowContext(shown, draft.current());
  const boundarySent = suggestion !== null || messages.some((m) => m.messageId === anchorMessageId);
  const engine = analysis?.engineId ?? assistantService.currentEngine().id;
  await apiClient.request(endpoints.aiReports, {
    method: 'POST',
    body: buildReportBody({
      suggestion,
      messages,
      anchorWithheld: anchorWithheld || !boundarySent,
      category,
      detail,
      engine,
      modelId: reportModelId(
        engine,
        assistantService.activeModelSpec()?.id ?? null,
        modelSpec().id,
      ),
      label: (analysis?.result as { label?: unknown } | undefined)?.label ?? null,
      appVersion: Constants.expoConfig?.version ?? null,
    }),
    schema: reportResponseSchema,
    timeoutMs: REPORT_TIMEOUT_MS,
  });
}
