import { isTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { translate } from '@/features/i18n/language-store';

import { checkPlan, type AgentPlan, type Slot } from '../agent-plan';
import type { LimeRoomMessage } from '../companion/use-lime-room';
import { norm } from '../executor/normalize';
import { RULES } from '../rules/rule-engine';
import type { Suggestion } from '../suggestion';
import { analyzableText } from './analyzable-text';

/**
 * 라임이 제보 — 사용자가 고른 오류 유형 · 설명을 최근 대화와 함께 서버로 보낸다(학습 데이터). 여는 곳은 둘이다:
 *   - 카드의 [제보] — 그 제안이 틀렸다. 근거 메시지까지의 대화를 싣는다.
 *   - 라임이 누르기 — 말했어야 할 곳에서 말하지 않았다(`suggestion: null`). 그 자리로 올라가 있을 수 있어 화면에
 *     보이는 가장 새 메시지(경계)까지의 대화를 싣는다. 경계는 여는 순간 고정한다(`reportBoundary`).
 * 사용자가 화면에서 보낼 대화를 확인하고 누를 때만 나간다. 여기는 화면 없이 계산한다.
 *
 * 서버는 제보를 계속 보관하므로 **작성자가 남기지 않겠다고 한 글은 싣지 않는다**:
 *   - 사라지는 메시지 — 받은 3초펑은 껍질을 벗겨 저장해서 본문만 봐서는 모른다. 이 기기의 타이머 · 받은 사라짐
 *     신호로도 본다.
 *   - 보호 글(`protectedAuthor`) — 지금 보여도 작성자 모듈이 떨어지면 가려지는 글이다(검색 · 인용과 같은 규칙).
 * 잠긴 글 · 사진 · 카드는 글이 없어 빠진다. 이름 · 방 id · 메시지 id · 상대 id 도 싣지 않는다 — 단톡도 나/상대뿐이다.
 *
 * 제안 값 · 판정도 같은 규칙이다. 제안은 보통 동의한 메시지(‘좋아 그때 봐’)에 달리고 값은 그 앞 글에서 오므로, 근거
 * 메시지만 봐서는 싣지 않는 글의 내용이 값으로 새어 나간다(`buildReportBody`):
 *   - 장소 · 목적지 · 판정 슬롯 — 보내는 글 한 줄에 `norm` 으로 그대로 있을 때만 싣는다.
 *   - 시각 — 값이 글자가 아니라 글자로 확인할 수 없다. 시각을 만든 메시지(`timeSources`)를 모두 보낼 때만 싣는다.
 * 어느 쪽이든 확인하지 못하면 뺀다. 근거 메시지가 목록에 없으면 어떤 글인지 모르므로 대화 · 값 · 판정을 모두 뺀다.
 *
 * 경계는 제안의 근거가 아니라 사용자가 고른 자리다. 경계 메시지가 사라지거나 싣지 않는 글이면 그 판정만 빼고 대화는
 * 둔다(`readableContext`). 판정은 위 규칙을 그대로 지난다 — 슬롯이 보내는 글에 없으면 뺀다.
 */

export const REPORT_MESSAGE_LIMIT = 10;
/** 메시지 한 줄 · 상세 설명 · 제안 값의 글자 수 상한 — 서버 스키마(`schemas/ai_reports.py`)와 같다. */
export const REPORT_TEXT_MAX = 2000;
export const REPORT_DETAIL_MAX = 1000;
const REPORT_SLOT_MAX = 200;
/** 판정 슬롯 한 칸의 글자 수 상한 · 근거 모양 — 계약(`agentplan.schema.json`) · 서버 스키마와 같다. */
const LABEL_SLOT_MAX = 40;
const SLOT_SOURCE = /^(?:mem|m[0-9]+)$/;

export type ReportCategory =
  | 'not_a_plan'
  | 'not_confirmed'
  | 'wrong_date'
  | 'wrong_time'
  | 'wrong_place'
  | 'wrong_travel'
  | 'missed_plan'
  | 'missed_change'
  | 'missed_travel'
  | 'other';

/**
 * 제안 종류별 오류 유형 — 이동 제안은 날짜 · 시간을 말하지 않고, 일정 제안은 이동을 말하지 않는다. 제안이 없으면
 * (`null`) 라임이가 놓친 것을 고른다.
 */
export function reportCategories(kind: Suggestion['kind'] | null): ReportCategory[] {
  if (kind === null) return ['missed_plan', 'missed_change', 'missed_travel', 'other'];
  if (kind === 'travel') return ['not_a_plan', 'wrong_place', 'wrong_travel', 'other'];
  return ['not_a_plan', 'not_confirmed', 'wrong_date', 'wrong_time', 'wrong_place', 'other'];
}

export function reportCategoryLabel(category: ReportCategory): string {
  switch (category) {
    case 'not_a_plan':
      return translate("It wasn't a plan, but Lime stepped in", '약속이 아닌데 끼어들었어요');
    case 'not_confirmed':
      return translate("It isn't confirmed yet", '아직 확정되지 않았어요');
    case 'wrong_date':
      return translate('The date is wrong', '날짜가 틀렸어요');
    case 'wrong_time':
      return translate('The time is wrong', '시간이 틀렸어요');
    case 'wrong_place':
      return translate('The place is wrong', '장소가 틀렸어요');
    case 'wrong_travel':
      return translate("The travel suggestion doesn't fit", '이동 제안이 맞지 않아요');
    case 'missed_plan':
      return translate(
        'A plan was made, but Lime said nothing',
        '약속이 잡혔는데 챙겨 주지 않았어요',
      );
    case 'missed_change':
      return translate(
        'A plan changed or was cancelled, but Lime said nothing',
        '약속이 바뀌거나 취소됐는데 챙겨 주지 않았어요',
      );
    case 'missed_travel':
      return translate("Lime didn't pick up on a trip", '이동 이야기를 챙겨 주지 않았어요');
    case 'other':
      return translate('Other', '기타');
  }
}

export interface ReportMessage {
  role: 'me' | 'peer';
  text: string;
  ts: number;
}

/** 화면과 값 확인이 쓰는 한 줄 — `messageId` 는 이 기기에서만 쓰고 서버로 보내지 않는다. */
export interface ReportRow extends ReportMessage {
  messageId: string;
}

/** 이 기기가 아는 사라지는 메시지인가 — 본문에 껍질이 없는 받은 3초펑을 알아본다. */
export type IsDisappearing = (messageId: string) => boolean;

/** 제보 화면에 넘기는 대화 — 지금 방 목록에서 뽑는다. */
export interface ReportContext {
  messages: ReportRow[];
  /** 판정을 읽을 메시지(제안의 근거 · 경계)가 싣지 않는 글이거나 목록에 없다 — 제안 값 · 판정을 함께 뺀다. */
  anchorWithheld: boolean;
}

/** 라임이를 눌러 여는 제보의 대화 — 경계를 여는 순간에 고정해 둔다. */
export interface MissedReport extends ReportContext {
  /** 경계 메시지 — 판정을 여기서 읽는다. 서버까지 간 메시지가 하나도 없으면 null. */
  anchorMessageId: string | null;
  /** 고정한 경계로 지금 목록을 다시 본다(`readableContext`). */
  current: () => ReportContext;
}

const notDisappearing: IsDisappearing = () => false;

/** `max` 글자에서 자른다 — 이모지(서로게이트 쌍) 가운데서 자르면 깨진 글이 되어 서버가 받지 않는다. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * 서버가 받지 못하는 글자를 고친다 — NUL 은 빼고 짝 잃은 서러게이트는 U+FFFD 로 바꾼다. 상대가 보낸 글은 무엇이든
 * 될 수 있는데, 한 글자 때문에 제보 전체가 422 로 거절되면 다시 눌러도 계속 실패한다.
 */
function storableText(text: string): string {
  return text.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]|\0/g, (c) =>
    c.length === 2 ? c : c === '\0' ? '' : '�',
  );
}

/** 작성자가 남기지 않겠다고 한 글인가(맨 위 주석). */
function isWithheld(m: LimeRoomMessage, isDisappearing: IsDisappearing): boolean {
  return (
    m.protectedAuthor === true ||
    isDisappearing(m.messageId) ||
    (m.bodyText !== null && isTtlBodyText(m.bodyText))
  );
}

/** `from` 에서 옛 쪽으로 실을 수 있는 글 메시지 `limit` 개 — 오래된 것부터. */
function reportRows(
  newestFirst: readonly LimeRoomMessage[],
  selfId: string,
  from: number,
  limit: number,
  isDisappearing: IsDisappearing,
): ReportRow[] {
  const self = selfId.toLowerCase();
  const out: ReportRow[] = [];
  for (let i = from; i < newestFirst.length && out.length < limit; i += 1) {
    const m = newestFirst[i];
    if (m.messageId.startsWith('local-') || isWithheld(m, isDisappearing)) continue;
    const text = analyzableText(m.bodyText);
    if (text === null) continue;
    // NUL 뿐이던 글은 고치면 빈 글이다 — 서버는 빈 글을 받지 않는다.
    const stored = storableText(text);
    if (stored === '') continue;
    out.push({
      messageId: m.messageId,
      role: m.senderId.toLowerCase() === self ? 'me' : 'peer',
      text: cutText(stored, REPORT_TEXT_MAX),
      ts: m.timestamp,
    });
  }
  return out.reverse();
}

/**
 * 제보에 실을 대화 — 근거 메시지까지의 최근 글 메시지 `limit` 개, 오래된 것부터. 근거 메시지가 목록에 없으면
 * (지웠거나 아직 안 불렀다) 싣지 않는다 — 다른 때의 대화가 그 제안의 학습 표본으로 남는다. `newestFirst` 는 스레드
 * 목록(최신이 앞).
 */
export function reportMessages(
  newestFirst: readonly LimeRoomMessage[],
  selfId: string,
  anchorMessageId: string | null,
  limit: number = REPORT_MESSAGE_LIMIT,
  isDisappearing: IsDisappearing = notDisappearing,
): ReportRow[] {
  const anchor = newestFirst.findIndex((m) => m.messageId === anchorMessageId);
  if (anchor < 0) return [];
  return reportRows(newestFirst, selfId, anchor, limit, isDisappearing);
}

/** 판정을 읽을 메시지가 싣지 않는 글이거나 목록에 없는가. */
function isAnchorWithheld(
  newestFirst: readonly LimeRoomMessage[],
  anchorMessageId: string | null,
  isDisappearing: IsDisappearing,
): boolean {
  const anchor = newestFirst.find((m) => m.messageId === anchorMessageId);
  return anchor === undefined || isWithheld(anchor, isDisappearing);
}

export function reportContext(
  newestFirst: readonly LimeRoomMessage[],
  selfId: string,
  anchorMessageId: string | null,
  isDisappearing: IsDisappearing = notDisappearing,
): ReportContext {
  return {
    messages: reportMessages(
      newestFirst,
      selfId,
      anchorMessageId,
      REPORT_MESSAGE_LIMIT,
      isDisappearing,
    ),
    anchorWithheld: isAnchorWithheld(newestFirst, anchorMessageId, isDisappearing),
  };
}

/**
 * 라임이를 눌러 여는 제보가 끝날 메시지(경계) — 화면에 보이는 가장 새 메시지, 보이는 것이 없으면 가장 새 메시지.
 * 보내는 중(`local-`)은 id 가 바뀌므로 어느 쪽도 될 수 없다.
 */
export function reportBoundary(
  newestFirst: readonly LimeRoomMessage[],
  onScreen: ReadonlySet<string>,
): string | null {
  const sent = newestFirst.filter((m) => !m.messageId.startsWith('local-'));
  return (sent.find((m) => onScreen.has(m.messageId)) ?? sent[0])?.messageId ?? null;
}

/**
 * 라임이를 눌러 연 제보의 `current` — 읽을 수 있는 줄을 개수 · 경계와 상관없이 **모두** 돌려준다. `narrowContext` 는
 * 보여 준 줄에서 빼기만 하므로 새 글은 들어오지 않고, 지웠거나 고쳤거나 가려진 줄만 빠진다. 경계 메시지가 사라져도
 * 나머지 줄은 남는다 — 근거가 사라지면 모두 비우는 `reportContext` 와 다른 점이다. 그때 빠지는 것은 판정뿐이다.
 */
export function readableContext(
  newestFirst: readonly LimeRoomMessage[],
  selfId: string,
  boundaryMessageId: string | null,
  isDisappearing: IsDisappearing = notDisappearing,
): ReportContext {
  return {
    messages: reportRows(newestFirst, selfId, 0, Infinity, isDisappearing),
    anchorWithheld: isAnchorWithheld(newestFirst, boundaryMessageId, isDisappearing),
  };
}

/**
 * 보여 준 대화에서 그 사이 달라진 줄을 뺀다 — `live`(지금 목록)에 같은 글로 남은 줄만 둔다. 줄을 더하지는 않는다:
 * 새 줄 · 고친 글은 사용자가 확인한 글이 아니다. 근거 메시지는 한 번 빠지면 돌아오지 않는다.
 */
export function narrowContext(shown: ReportContext, live: ReportContext): ReportContext {
  const texts = new Map(live.messages.map((m) => [m.messageId, m.text]));
  return {
    messages: shown.messages.filter((m) => texts.get(m.messageId) === m.text),
    anchorWithheld: shown.anchorWithheld || live.anchorWithheld,
  };
}

/** `narrowContext` 결과가 그대로인가 — 줄은 빠지기만 하므로 수만 본다. */
export function sameContext(a: ReportContext, b: ReportContext): boolean {
  return a.messages.length === b.messages.length && a.anchorWithheld === b.anchorWithheld;
}

/** 판정이 실은 값 슬롯 — 슬롯 말고는 모두 enum 이다(`checkPlan`). */
function labelSlots(label: AgentPlan): Slot[] {
  if (label.i === 0) return [];
  return label.t.flatMap((call) =>
    call.n === 'app1'
      ? [call.dst]
      : [call.d, call.h, call.l].filter((slot): slot is Slot => slot !== undefined),
  );
}

/**
 * 판정을 보내도 되는가 — 계약 모양이고 슬롯 값이 모두 `carried` 를 지난다. 슬롯의 근거 자리는 번호 · `mem` 만 받는다:
 * 계약은 아무 글이나 허용해서 모델이 그 자리에 글을 옮겨 적어도 스키마는 통과한다.
 */
function isSendableLabel(label: unknown, carried: (value: string) => boolean): boolean {
  if (checkPlan(label) !== null) return false;
  return labelSlots(label as AgentPlan).every(
    ([value, source]) =>
      value.length <= LABEL_SLOT_MAX &&
      source.length <= LABEL_SLOT_MAX &&
      SLOT_SOURCE.test(source) &&
      carried(value),
  );
}

/** `POST /ai/reports` 본문 — 서버 스키마와 같은 이름. */
export interface LimeReportBody {
  category: ReportCategory;
  detail: string;
  /** null — 라임이가 말하지 않은 곳을 제보한다. 키는 언제나 있다(서버가 요구한다). */
  suggestion: {
    kind: Suggestion['kind'];
    start_at: number | null;
    place: string | null;
    destination: string | null;
  } | null;
  engine: string;
  model_id: string;
  rules_version: string;
  label: unknown;
  app_version: string | null;
  messages: ReportMessage[];
}

/** 모델 엔진 id 의 앞 — `llama:<모델 id>`(`LlamaEngine.id`). */
const LLAMA_ENGINE_PREFIX = 'llama:';

/**
 * 제보의 `model_id` — 그 판정을 한 모델(엔진 id `llama:<id>`), 아니면 지금 판정에 쓰는 모델, 그것도 없으면(규칙)
 * 앱이 받으려는 지금 모델.
 */
export function reportModelId(
  engine: string,
  activeModelId: string | null,
  currentModelId: string,
): string {
  if (engine.startsWith(LLAMA_ENGINE_PREFIX) && engine.length > LLAMA_ENGINE_PREFIX.length) {
    return engine.slice(LLAMA_ENGINE_PREFIX.length);
  }
  return activeModelId ?? currentModelId;
}

export function buildReportBody({
  suggestion: s,
  messages,
  anchorWithheld,
  category,
  detail,
  engine,
  modelId,
  label,
  appVersion,
}: ReportContext & {
  suggestion: Suggestion | null;
  category: ReportCategory;
  detail: string;
  engine: string;
  /** `reportModelId` 로 고른 모델. */
  modelId: string;
  /** 저장된 판정 — 없으면 null. */
  label: unknown;
  appVersion: string | null;
}): LimeReportBody {
  const sent = messages.map((m) => norm(m.text));
  /** 보내는 글 한 줄에 있는 값인가 — `norm` 이 비는 값은 어느 글에나 들어맞으므로 아니다. */
  const carried = (value: string) => {
    const key = norm(value);
    return key !== '' && sent.some((text) => text.includes(key));
  };
  const slot = (value: string | null | undefined) => {
    if (anchorWithheld || value == null) return null;
    const stored = cutText(storableText(value), REPORT_SLOT_MAX);
    return carried(stored) ? stored : null;
  };
  const labelSendable = !anchorWithheld && (label == null || isSendableLabel(label, carried));
  const sentIds = new Set(messages.map((m) => m.messageId));
  const sources = s?.timeSources ?? [];
  const timeSendable =
    labelSendable && sources.length > 0 && sources.every((id) => sentIds.has(id));
  return {
    category,
    detail: cutText(storableText(detail).trim(), REPORT_DETAIL_MAX),
    suggestion:
      s === null
        ? null
        : {
            kind: s.kind,
            start_at: timeSendable ? (s.startAt ?? null) : null,
            place: slot(s.place),
            destination: slot(s.destination),
          },
    engine,
    model_id: modelId,
    rules_version: RULES.version,
    label: labelSendable ? label : null,
    app_version: appVersion,
    messages: messages.map(({ role, text, ts }) => ({ role, text, ts })),
  };
}
