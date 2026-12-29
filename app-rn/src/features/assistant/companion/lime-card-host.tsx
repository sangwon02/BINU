import { useState } from 'react';

import { wallClockOf } from '@/features/schedule/appointment-parser';
import { AddToScheduleSheet } from '@/features/schedule/components/add-to-schedule-sheet';
import { DEFAULT_DURATION_MS, defaultEventTitle } from '@/features/schedule/schedule-model';
import { useScheduleStore } from '@/features/schedule/schedule-store';

import { assistantService } from '../assistant-service';
import { useAssistantSettingsStore } from '../assistant-settings-store';
import { useCurrentModelSpec } from '../engine/current-model';
import type { Suggestion } from '../suggestion';
import { useCompanion } from './companion-scope';
import { BUS_NOT_READY, MODEL_OFFER_DOWNLOADING, MODEL_OFFER_LATER, savedText } from './lime-copy';
import { LimeCard, LimeModelOffer, LimeToast } from './lime-card';
import { openLimeReport } from './open-lime-report';

/**
 * 카드의 버튼 — 넣기 · 바꾸기 · 알아보기 · 닫기.
 *
 * - [넣기]: 날짜 · 시각이 다 있고 오전/오후를 짐작하지 않았으면 바로 저장(약속 전 알림 · 휴대폰 캘린더까지),
 *   아니면 고치기 시트를 채워 연다. 알약 · ‘고치기’도 시트로.
 * - [바꾸기]: 저장해 둔 같은 약속을 새 시각 · 장소로 옮긴다.
 * - [알아보기]: 버스 열기(`bus-action`). 1차는 기록만 하고 라임이가 “버스 연결은 준비 중이에요” 라고 말한다.
 * - 보조 버튼: 닫는다(다시 띄우지 않는다).
 * - [제보]: 그 제안으로 제보 화면을 연다(`openLimeReport`). 제안은 그대로라 돌아와서 위 버튼을 누를 수 있다.
 * - 새 모델 제안: 제안 카드와 별개로, 띄울 제안이 없을 때 뜬다. 답하면 라임이가 그 자리에서 한마디 한다.
 */

const SHEET_DEFAULT_HOUR = 18;

/** 날짜 · 시각을 하나도 못 읽었을 때 시트의 처음 값 — 30분 넘게 남은 다음 정각(14:25 → 15:00, 14:40 → 16:00). */
export function nextRoundHour(now: number): number {
  const d = new Date(now + 30 * 60_000);
  const onHour = d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
  d.setMinutes(0, 0, 0);
  if (!onHour) d.setHours(d.getHours() + 1);
  return d.getTime();
}

export function canSaveDirectly(s: Suggestion): boolean {
  return (
    s.startAt != null &&
    s.endAt != null &&
    !s.meridiemGuessed &&
    (s.missing?.length ?? 0) === 0 &&
    s.startAt > Date.now()
  );
}

export function LimeCardHost() {
  const api = useCompanion();
  const add = useScheduleStore((s) => s.add);
  const update = useScheduleStore((s) => s.update);
  const [busy, setBusy] = useState(false);
  /** 고치기 시트 — 연 순간의 기본 시각과 함께. */
  const [editing, setEditing] = useState<{ s: Suggestion; start: number } | null>(null);
  // 새 모델 제안의 크기 — 지금 모델이 매니페스트로 바뀌면 다시 그린다.
  const currentModel = useCurrentModelSpec();
  if (!api) return null;
  // 새 모델 제안은 접힌 “!” 곁에서도 뜬다 — 그때 제안 카드까지 펼치지 않는다.
  const s = api.phase === 'present' && !api.toast ? api.current : null;

  const title = defaultEventTitle(api.roomTitle ?? '');
  /** 옮길 때는 저장해 둔 일정의 제목을 그대로(사용자가 고친 제목을 기본 제목으로 덮지 않는다). */
  const titleFor = (x: Suggestion) =>
    (x.kind === 'reschedule' &&
      useScheduleStore.getState().events.find((e) => e.id === x.sameEventId)?.title) ||
    title;
  const options = () => {
    const settings = useAssistantSettingsStore.getState();
    return {
      lead: { minutes: settings.leadMinutes, busPrompt: settings.busSuggestions },
      phoneCalendar: settings.phoneCalendar,
    };
  };

  const openSheet = (x: Suggestion) =>
    setEditing({
      s: x,
      start:
        x.startAt ??
        x.guessAt ??
        (x.dayAt != null ? x.dayAt + SHEET_DEFAULT_HOUR * 3_600_000 : nextRoundHour(Date.now())),
    });

  type Values = { title: string; startAt: number; endAt: number; place?: string };

  /** 새 일정으로 넣는다 — 끝나면 **그 제안만** 받아들인 것으로 둔다(사이에 다른 제안이 떴으면 그대로 둔다). */
  const save = async (from: Suggestion, values: Values) => {
    const saved = await add(
      {
        ...values,
        conversationId: from.roomId,
        addedBy: 'lime',
        ...(from.planKey && { planKey: from.planKey }),
        sourceMessageId: from.messageId,
      },
      options(),
    );
    api.resolve('accepted', from.id);
    api.showToast(savedText(saved.startAt, saved.leadNotificationId !== undefined));
  };

  /** 저장해 둔 같은 약속을 옮긴다. 그 사이 캘린더에서 지웠으면 새 일정으로 넣는다. */
  /**
   * `fromSheet` — 시트에서 고친 값이면 장소를 비운 것도 그대로(지운다). 카드에서 바로 옮길 때 장소를 모르면 둔다.
   * 저장해 둔 일정이 처음부터 없을 때만 새로 넣는다 — 있었는데 옮기지 못했으면(그 사이 지움 · 로그아웃) 넣지 않는다.
   */
  const move = async (from: Suggestion, values: Values, fromSheet = false) => {
    const existed =
      from.sameEventId !== undefined &&
      useScheduleStore.getState().events.some((e) => e.id === from.sameEventId);
    if (!existed) {
      await save(from, values);
      return;
    }
    const moved = await update(
      from.sameEventId as string,
      {
        title: values.title,
        startAt: values.startAt,
        endAt: values.endAt,
        ...(fromSheet ? { place: values.place } : values.place && { place: values.place }),
      },
      { lead: options().lead },
    );
    if (!moved) {
      api.resolve('dismissed', from.id);
      return;
    }
    api.resolve('accepted', from.id);
    api.showToast(savedText(moved.startAt, moved.leadNotificationId !== undefined));
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      console.warn('[lime] card action failed', err);
    } finally {
      setBusy(false);
    }
  };

  const primary = (x: Suggestion) => {
    switch (x.kind) {
      case 'calendar':
      case 'conflict':
      case 'reschedule':
        // 시각을 짐작했거나 빠졌으면 바로 넣지 · 옮기지 않고 시트에서 확인받는다.
        if (!canSaveDirectly(x)) {
          openSheet(x);
          return;
        }
        void run(() =>
          (x.kind === 'reschedule' ? move : save)(x, {
            title: titleFor(x),
            startAt: x.startAt as number,
            endAt: x.endAt ?? (x.startAt as number) + DEFAULT_DURATION_MS,
            ...(x.place && { place: x.place }),
          }),
        );
        return;
      case 'travel':
        void run(async () => {
          const result = await assistantService.openBusFromSuggestion(x);
          if (result?.connected) api.resolve(null, x.id);
          else api.notice(BUS_NOT_READY(), 'accepted', x.id);
        });
        return;
      case 'duplicate':
        api.resolve('dismissed', x.id);
    }
  };

  const answerOffer = (accept: boolean) => {
    api.answerModelOffer(accept);
    api.notice(accept ? MODEL_OFFER_DOWNLOADING() : MODEL_OFFER_LATER());
  };

  return (
    <>
      {api.toast ? <LimeToast text={api.toast} /> : null}
      {api.modelOffer ? (
        <LimeModelOffer
          bytes={currentModel.bytes}
          usingOld={assistantService.usingOlderModel()}
          onDownload={() => answerOffer(true)}
          onLater={() => answerOffer(false)}
        />
      ) : null}
      {s ? (
        <LimeCard
          suggestion={s}
          title={title}
          busy={busy}
          onPrimary={() => primary(s)}
          onSecondary={() => api.resolve('dismissed', s.id)}
          onReport={() => openLimeReport(api, s)}
          {...(s.kind !== 'travel' &&
            s.kind !== 'duplicate' && {
              onEdit: () => openSheet(s),
            })}
        />
      ) : null}
      {editing ? (
        <AddToScheduleSheet
          appointment={{
            when: wallClockOf(new Date(editing.start)),
            hasExplicitDate: editing.s.startAt != null || editing.s.dayAt != null,
            meridiemGuessed: editing.s.meridiemGuessed ?? false,
            matched: '',
            ...(editing.s.place && { place: editing.s.place }),
            spans: [],
          }}
          peerName={api.roomTitle ?? ''}
          initialTitle={titleFor(editing.s)}
          conversationId={editing.s.roomId}
          onClose={() => setEditing(null)}
          onSubmit={(values) =>
            editing.s.kind === 'reschedule'
              ? move(editing.s, values, true)
              : save(editing.s, values)
          }
        />
      ) : null}
    </>
  );
}
