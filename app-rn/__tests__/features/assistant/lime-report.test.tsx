/**
 * 라임이 제보 — 보낼 대화 창 · 오류 유형 · 카드 버튼 · 제보 화면(안내 · 보내기 · 실패 · 한도 · 초안 없음).
 */
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import React from 'react';
import { AccessibilityInfo, AppState, type AppStateStatus } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiRequestError, apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { LimeCard } from '@/features/assistant/companion/lime-card';
import type { LimeRoomMessage } from '@/features/assistant/companion/use-lime-room';
import { DEFAULT_MODEL_ID } from '@/features/assistant/engine/model-registry';
import { LimeReportScreen } from '@/features/assistant/report/lime-report-screen';
import {
  useLimeReportDraftStore,
  type LimeReportDraft,
} from '@/features/assistant/report/report-draft-store';
import {
  buildReportBody,
  narrowContext,
  readableContext,
  reportBoundary,
  reportCategories,
  reportCategoryLabel,
  reportContext,
  reportMessages,
  type ReportContext,
  type ReportRow,
} from '@/features/assistant/report/report-model';
import { RULES } from '@/features/assistant/rules/rule-engine';
import type { Suggestion, SuggestionKind } from '@/features/assistant/suggestion';
import { FRIEND_CARD_TAG } from '@/features/chats/chat-card';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { useRoomLockStore } from '@/features/chats/room-lock-store';
import { useLanguageStore } from '@/features/i18n/language-store';

const mockRedirect = jest.fn();
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  Redirect: ({ href }: { href: string }) => {
    mockRedirect(href);
    return null;
  },
}));
const mockAnalysisOf = jest.fn();
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: {
    analysisOf: (...a: unknown[]) => mockAnalysisOf(...a),
    currentEngine: () => ({ id: 'rules-fallback' }),
    // 규칙으로 판정 중 — 제보의 `model_id` 는 지금 모델(`reportModelId`).
    activeModelSpec: () => null,
  },
}));

const msg = (messageId: string, bodyText: string | null, senderId = 'bob'): LimeRoomMessage => ({
  messageId,
  senderId,
  bodyText,
  timestamp: Number(messageId.replace(/\D/g, '')) || 1,
});

/** m<n> … m1 — 최신이 앞(스레드 목록 모양). */
const thread = (n: number): LimeRoomMessage[] =>
  Array.from({ length: n }, (_, i) => msg(`m${n - i}`, `글 ${n - i}`));

const calendar: Suggestion = {
  id: 's1',
  roomId: 'r1',
  messageId: 'm2',
  kind: 'calendar',
  status: 'shown',
  planKey: 'r1:1',
  createdAt: 1,
  startAt: 1_800_000_000_000,
  endAt: 1_800_003_600_000,
  timeSources: ['m1'],
  place: '을지로 3가',
};

const travel: Suggestion = {
  ...calendar,
  id: 's2',
  kind: 'travel',
  planKey: null,
  startAt: undefined,
  place: undefined,
  destination: '을지로 3가',
};

describe('보낼 대화', () => {
  it('근거 메시지까지 최근 10개, 오래된 것부터', () => {
    const out = reportMessages(thread(12), 'me', 'm12');
    expect(out.map((m) => m.text)).toEqual([
      '글 3',
      '글 4',
      '글 5',
      '글 6',
      '글 7',
      '글 8',
      '글 9',
      '글 10',
      '글 11',
      '글 12',
    ]);
  });

  it('근거 메시지 뒤의 글은 싣지 않는다 · limit 을 지킨다', () => {
    expect(reportMessages(thread(8), 'me', 'm5', 3).map((m) => m.text)).toEqual([
      '글 3',
      '글 4',
      '글 5',
    ]);
  });

  it('근거 메시지가 목록에 없으면 싣지 않는다 — 다른 때의 대화를 그 제안의 표본으로 남기지 않는다', () => {
    expect(reportMessages(thread(12), 'me', 'gone')).toEqual([]);
  });

  it('글 메시지만 센다 — 사진 · 카드 · 잠긴 글 · 빈 글 · 보내는 중은 자리를 차지하지 않는다', () => {
    const out = reportMessages(
      [
        msg('local-9', '보내는 중', 'me'),
        msg('m8', '좋아'),
        msg('m7', '\x1EMEDIA\x1E{"v":1}'),
        msg('m6', `${FRIEND_CARD_TAG}\nusername=bob`),
        msg('m5', null),
        msg('m4', '   '),
        msg('m3', '토요일?'),
        msg('m2', '그때 봐'),
      ],
      'me',
      'local-9',
      2,
    );
    expect(out.map((m) => m.text)).toEqual(['토요일?', '좋아']);
  });

  it('사라지는 메시지는 어떤 경로든 싣지 않는다 — 껍질이 남은 글 · 이 기기의 타이머', () => {
    const out = reportMessages(
      [
        msg('m3', '남는 글'),
        msg('m2', encodeTtlBodyText(3, '사라질 글')),
        msg('m1', '받은 3초펑(껍질 없음)'),
      ],
      'me',
      'm3',
      10,
      (id) => id === 'm1',
    );
    expect(out.map((m) => m.text)).toEqual(['남는 글']);
  });

  it('보호 글은 지금 보여도 싣지 않는다', () => {
    const out = reportMessages(
      [msg('m2', '남는 글'), { ...msg('m1', '보호된 글'), protectedAuthor: true }],
      'me',
      'm2',
    );
    expect(out.map((m) => m.text)).toEqual(['남는 글']);
  });

  it('한 줄은 2000자까지 — 이모지 가운데서 자르지 않는다', () => {
    const [plain] = reportMessages([msg('m1', 'ㄱ'.repeat(2500))], 'me', 'm1');
    expect(plain.text).toHaveLength(2000);
    const [emoji] = reportMessages([msg('m1', `${'ㄱ'.repeat(1999)}😀끝`)], 'me', 'm1');
    expect(emoji.text).toBe('ㄱ'.repeat(1999));
  });

  it('서버가 받지 못하는 글자는 고친다 — 글 하나 때문에 제보 전체가 거절되지 않게', () => {
    const out = reportMessages(
      [
        msg('m4', '내일\u0000보자'),
        msg('m3', '앞\ud83d뒤\ude00끝😀'),
        msg('m2', '\u0000'),
        msg('m1', '좋아'),
      ],
      'me',
      'm4',
    );
    expect(out.map((m) => m.text)).toEqual(['좋아', '앞�뒤�끝😀', '내일보자']);
  });

  it('나/상대(대소문자 무시)만 나눈다 — 이름 · id 는 없고 답장은 인용을 뺀다', () => {
    const reply = encodeReplyBodyText(
      { messageId: 'm1', senderId: 'bob', snippet: '인용된 글' },
      '좋아 그때 봐',
    );
    const out = reportMessages([msg('m2', reply, 'ME'), msg('m1', '언제 볼까?')], 'me', 'm2');
    expect(out).toEqual([
      { messageId: 'm1', role: 'peer', text: '언제 볼까?', ts: 1 },
      { messageId: 'm2', role: 'me', text: '좋아 그때 봐', ts: 2 },
    ]);
  });

  it('근거 메시지가 싣지 않는 글이면 표시한다', () => {
    const messages = [msg('m2', '좋아'), msg('m1', '내일 3시')];
    expect(reportContext(messages, 'me', 'm1').anchorWithheld).toBe(false);
    expect(reportContext(messages, 'me', 'm1', (id) => id === 'm1').anchorWithheld).toBe(true);
  });

  it('근거 메시지가 목록에 없으면 어떤 글인지 모른다 — 싣지 않는 글로 본다', () => {
    expect(reportContext(thread(3), 'me', 'gone')).toEqual({ messages: [], anchorWithheld: true });
  });
});

describe('제안 없는 제보의 경계', () => {
  it('화면에 보이는 가장 새 메시지에서 끝난다 — 올라가 있으면 그 자리다', () => {
    expect(reportBoundary(thread(8), new Set(['m2', 'm4', 'm3']))).toBe('m4');
  });

  it('보이는 것이 없으면 가장 새 메시지다', () => {
    expect(reportBoundary(thread(8), new Set())).toBe('m8');
    expect(reportBoundary(thread(8), new Set(['다른 방의 글']))).toBe('m8');
  });

  it('보내는 중(`local-`)은 경계가 되지 않는다', () => {
    const list = [msg('local-9', '보내는 중', 'me'), ...thread(3)];
    expect(reportBoundary(list, new Set(['local-9', 'm2']))).toBe('m2');
    expect(reportBoundary(list, new Set(['local-9']))).toBe('m3');
    expect(reportBoundary(list, new Set())).toBe('m3');
  });

  it('서버까지 간 메시지가 없으면 경계도 대화도 없다', () => {
    expect(reportBoundary([], new Set())).toBeNull();
    expect(reportBoundary([msg('local-1', '보내는 중', 'me')], new Set(['local-1']))).toBeNull();
    expect(reportContext([], 'me', null)).toEqual({ messages: [], anchorWithheld: true });
  });

  it('경계에서 옛 쪽으로 글 메시지 10개 — 근거 메시지 창과 같다', () => {
    const list = thread(15);
    const boundary = reportBoundary(list, new Set(['m12', 'm11']));
    expect(reportContext(list, 'me', boundary).messages.map((m) => m.messageId)).toEqual(
      reportMessages(list, 'me', 'm12').map((m) => m.messageId),
    );
    expect(reportMessages(list, 'me', 'm12')).toHaveLength(10);
  });

  it('`current` 는 개수 · 경계와 상관없이 읽을 수 있는 줄을 모두 돌려준다', () => {
    const live = readableContext(thread(12), 'me', 'm5');
    expect(live.messages.map((m) => m.messageId)).toEqual(
      Array.from({ length: 12 }, (_, i) => `m${i + 1}`),
    );
    expect(live.anchorWithheld).toBe(false);
  });

  it('경계 메시지가 사라지면 줄은 두고 판정만 뺀다 — 근거 메시지가 사라진 제보와 다르다', () => {
    const shown = reportContext(thread(3), 'me', 'm3');
    const live = readableContext([msg('m2', '글 2'), msg('m1', '글 1')], 'me', 'm3');
    expect(live.anchorWithheld).toBe(true);
    const next = narrowContext(shown, live);
    expect(next.messages.map((m) => m.text)).toEqual(['글 1', '글 2']);
    expect(next.anchorWithheld).toBe(true);
    // 근거 메시지가 사라진 제보는 지금처럼 전부 비운다.
    expect(narrowContext(shown, reportContext(thread(2), 'me', 'm3')).messages).toEqual([]);
  });

  it('경계가 정해지지 않았으면(방이 비었다) 판정이 없다', () => {
    expect(readableContext([], 'me', null)).toEqual({ messages: [], anchorWithheld: true });
  });

  it('싣지 않는 글은 같은 규칙으로 빠진다 — 사라지는 글 · 보호 글 · 잠긴 글 · 사진', () => {
    const live = readableContext(
      [
        msg('local-7', '보내는 중', 'me'),
        msg('m6', '남는 글'),
        msg('m5', encodeTtlBodyText(3, '사라질 글')),
        { ...msg('m4', '보호된 글'), protectedAuthor: true },
        msg('m3', '받은 3초펑(껍질 없음)'),
        msg('m2', null),
        msg('m1', '\x1EMEDIA\x1E{"v":1}'),
      ],
      'me',
      'm6',
      (id) => id === 'm3',
    );
    expect(live.messages.map((m) => m.text)).toEqual(['남는 글']);
  });

  it('경계가 싣지 않는 글이어도 줄은 숨기지 않는다', () => {
    const list = [{ ...msg('m3', '보호된 글'), protectedAuthor: true as const }, ...thread(2)];
    const context = reportContext(list, 'me', 'm3');
    expect(context.anchorWithheld).toBe(true);
    expect(context.messages.map((m) => m.text)).toEqual(['글 1', '글 2']);
    expect(readableContext(list, 'me', 'm3').anchorWithheld).toBe(true);
  });
});

describe('열려 있는 사이 달라진 대화', () => {
  const row = (messageId: string, text: string): ReportRow => ({
    messageId,
    role: 'peer',
    text,
    ts: 1,
  });
  const shown: ReportContext = {
    messages: [row('m1', '첫 글'), row('m2', '둘째 글')],
    anchorWithheld: false,
  };

  it('사라진 줄을 뺀다 · 줄을 더하지 않는다', () => {
    const live = { messages: [row('m0', '새로 들어온 옛 글'), row('m2', '둘째 글')] };
    expect(narrowContext(shown, { ...live, anchorWithheld: false }).messages).toEqual([
      row('m2', '둘째 글'),
    ]);
  });

  it('고친 글은 보여 주지 않은 글이라 뺀다', () => {
    const live = { messages: [row('m1', '고친 글'), row('m2', '둘째 글')] };
    expect(narrowContext(shown, { ...live, anchorWithheld: false }).messages).toEqual([
      row('m2', '둘째 글'),
    ]);
  });

  it('근거 메시지가 한 번 빠지면 돌아오지 않는다', () => {
    const gone = narrowContext(shown, { messages: [], anchorWithheld: true });
    expect(gone).toEqual({ messages: [], anchorWithheld: true });
    expect(narrowContext(gone, shown).anchorWithheld).toBe(true);
  });
});

describe('오류 유형', () => {
  it('이동 제안은 네 가지, 나머지는 이동 항목을 뺀 전부', () => {
    expect(reportCategories('travel')).toEqual([
      'not_a_plan',
      'wrong_place',
      'wrong_travel',
      'other',
    ]);
    const kinds: SuggestionKind[] = ['calendar', 'conflict', 'duplicate', 'reschedule'];
    for (const kind of kinds) {
      expect(reportCategories(kind)).toEqual([
        'not_a_plan',
        'not_confirmed',
        'wrong_date',
        'wrong_time',
        'wrong_place',
        'other',
      ]);
    }
  });

  it('제안이 없으면 라임이가 놓친 것을 고른다 — 제안이 틀렸다는 유형은 없다', () => {
    expect(reportCategories(null)).toEqual([
      'missed_plan',
      'missed_change',
      'missed_travel',
      'other',
    ]);
  });

  it.each([
    ['missed_plan', 'A plan was made, but Lime said nothing', '약속이 잡혔는데 챙겨 주지 않았어요'],
    [
      'missed_change',
      'A plan changed or was cancelled, but Lime said nothing',
      '약속이 바뀌거나 취소됐는데 챙겨 주지 않았어요',
    ],
    ['missed_travel', "Lime didn't pick up on a trip", '이동 이야기를 챙겨 주지 않았어요'],
  ] as const)('%s 는 두 언어로 말한다', (code, english, korean) => {
    expect(reportCategoryLabel(code)).toBe(english);
    useLanguageStore.setState({ language: 'ko' });
    expect(reportCategoryLabel(code)).toBe(korean);
  });
});

describe('보낼 본문', () => {
  const label = {
    i: 1,
    p: 'same',
    t: [
      {
        n: 'sch',
        in: 'confirm',
        d: ['내일', 'mem'],
        h: ['3 시', 'm4'],
        l: ['을지로 3 가', 'mem'],
      },
    ],
  };
  const rows: ReportRow[] = [
    { messageId: 'm1', role: 'peer', text: '내일 3시 을지로3가 어때?', ts: 1 },
    { messageId: 'm2', role: 'me', text: '좋아', ts: 2 },
  ];
  const wire = [
    { role: 'peer', text: '내일 3시 을지로3가 어때?', ts: 1 },
    { role: 'me', text: '좋아', ts: 2 },
  ];
  const input = {
    suggestion: calendar,
    messages: rows,
    anchorWithheld: false,
    category: 'wrong_time' as const,
    detail: '  3시가 아니라 4시예요  ',
    engine: 'rules-fallback',
    modelId: DEFAULT_MODEL_ID,
    label: label as unknown,
    appVersion: '1.0.0',
  };

  it('서버 이름 그대로 — 방 · 메시지 · 제안 id 는 없다', () => {
    expect(buildReportBody(input)).toEqual({
      category: 'wrong_time',
      detail: '3시가 아니라 4시예요',
      suggestion: {
        kind: 'calendar',
        start_at: calendar.startAt,
        place: '을지로 3가',
        destination: null,
      },
      engine: 'rules-fallback',
      model_id: DEFAULT_MODEL_ID,
      rules_version: RULES.version,
      label,
      app_version: '1.0.0',
      messages: wire,
    });
  });

  it('상세 설명 · 제안 값도 서버가 받지 못하는 글자를 고친다', () => {
    const body = buildReportBody({
      ...input,
      detail: '앞\u0000뒤\ud83d',
      suggestion: { ...calendar, place: '을지\u0000로', destination: '좋\ud83d아' },
    });
    expect(body.detail).toBe('앞뒤�');
    expect(body.suggestion?.place).toBe('을지로');
    expect(body.suggestion?.destination).toBe('좋�아');
  });

  it('장소 · 목적지는 보내는 글에 없으면 그 값만 뺀다', () => {
    const body = buildReportBody({
      ...input,
      label: null,
      suggestion: { ...calendar, place: '강남역', destination: '을지로 3 가' },
    });
    expect(body.suggestion).toEqual({
      kind: 'calendar',
      start_at: calendar.startAt,
      place: null,
      destination: '을지로 3 가',
    });
  });

  it('값은 한 줄 안에 있어야 한다 — 두 글을 이어 붙여서 맞는 것은 그 글에서 온 값이 아니다', () => {
    const body = buildReportBody({
      ...input,
      label: null,
      messages: [
        { messageId: 'm1', role: 'peer', text: '을지로', ts: 1 },
        { messageId: 'm2', role: 'me', text: '3가', ts: 2 },
      ],
    });
    expect(body.suggestion?.place).toBeNull();
  });

  it('`norm` 이 비는 값은 어느 글에나 들어맞으므로 싣지 않는다', () => {
    const body = buildReportBody({ ...input, suggestion: { ...calendar, place: '!!! ...' } });
    expect(body.suggestion?.place).toBeNull();
  });

  it('판정 슬롯이 보내는 글에 없으면 판정과 시각을 함께 뺀다', () => {
    const body = buildReportBody({
      ...input,
      label: {
        i: 1,
        p: 'same',
        t: [{ n: 'app1', tr: 'confirm', dst: ['강남역', 'mem'] }],
      },
    });
    expect(body.label).toBeNull();
    expect(body.suggestion?.start_at).toBeNull();
    // 값 하나만 틀리면 그 값만 — 장소는 보내는 글에 있다.
    expect(body.suggestion?.place).toBe('을지로 3가');
  });

  it('enum · 근거 번호는 글이 아니다 — 슬롯만 비교한다', () => {
    const skip = { i: 0, r: 'casual_chat' };
    expect(buildReportBody(input).label).toEqual(label);
    expect(buildReportBody({ ...input, label: skip }).label).toEqual(skip);
  });

  it.each<[string, unknown]>([
    [
      '근거 자리에 글을 적은 판정',
      {
        i: 1,
        p: 'same',
        t: [{ n: 'sch', in: 'confirm', d: ['내일', '내일 3시에 강남역에서 볼까?'] }],
      },
    ],
    ['모르는 키가 있는 판정', { i: 0, r: 'casual_chat', room_id: 'r1' }],
    ['계약 모양이 아닌 판정', { i: 1, t: [] }],
    [
      '계약 길이를 넘는 슬롯',
      { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', d: ['내'.repeat(41), 'm1'] }] },
    ],
  ])('%s 은 판정과 시각을 함께 뺀다 — 서버가 받지 않거나 무엇을 실었는지 모른다', (_name, bad) => {
    const body = buildReportBody({
      ...input,
      label: bad,
      messages: [...rows, { messageId: 'm3', role: 'me', text: '내'.repeat(41), ts: 3 }],
    });
    expect(body.label).toBeNull();
    expect(body.suggestion?.start_at).toBeNull();
  });

  it('시각은 만든 메시지를 모두 보낼 때만 — 슬롯 없는 판정이어도 마찬가지다', () => {
    const noSlots = { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm' }] };
    const of = (timeSources: string[] | undefined, withLabel: unknown = noSlots) =>
      buildReportBody({
        ...input,
        label: withLabel,
        suggestion: { ...calendar, timeSources },
      }).suggestion?.start_at;
    expect(of(['m1'])).toBe(calendar.startAt);
    expect(of(['m1', 'm2'])).toBe(calendar.startAt);
    expect(of(['m1'], null)).toBe(calendar.startAt);
    // 보내지 않는 글 · 일부만 · 근거를 모르는 옛 제안.
    expect(of(['withheld'])).toBeNull();
    expect(of(['m1', 'withheld'])).toBeNull();
    expect(of(undefined)).toBeNull();
    expect(of([])).toBeNull();
  });

  it('시각이 없는 제안은 null', () => {
    const body = buildReportBody({ ...input, suggestion: { ...calendar, startAt: undefined } });
    expect(body.suggestion?.start_at).toBeNull();
  });

  it('근거 메시지가 사라지는 글이면 그 글에서 옮긴 값 · 판정도 뺀다', () => {
    const body = buildReportBody({ ...input, anchorWithheld: true });
    expect(body.suggestion).toEqual({
      kind: 'calendar',
      start_at: null,
      place: null,
      destination: null,
    });
    expect(body.label).toBeNull();
  });

  describe('제안이 없으면', () => {
    const missed = { ...input, suggestion: null, category: 'missed_plan' as const };

    it('`suggestion` 은 null 이고 키는 남는다 — 서버가 키를 요구한다', () => {
      expect(JSON.parse(JSON.stringify(buildReportBody(missed)))).toEqual({
        category: 'missed_plan',
        detail: '3시가 아니라 4시예요',
        suggestion: null,
        engine: 'rules-fallback',
        model_id: DEFAULT_MODEL_ID,
        rules_version: RULES.version,
        label,
        app_version: '1.0.0',
        messages: wire,
      });
    });

    it('판정은 같은 검사를 지난다 — 슬롯이 보내는 글에 없으면 뺀다', () => {
      const app1 = { i: 1, p: 'same', t: [{ n: 'app1', tr: 'confirm', dst: ['강남역', 'mem'] }] };
      expect(buildReportBody({ ...missed, label: app1 }).label).toBeNull();
    });

    it('판정 모양이 계약과 다르면 뺀다', () => {
      expect(buildReportBody({ ...missed, label: { i: 1, t: [] } }).label).toBeNull();
    });

    it('경계 메시지가 싣지 않는 글이면 판정만 빼고 대화는 둔다', () => {
      const body = buildReportBody({ ...missed, anchorWithheld: true });
      expect(body.label).toBeNull();
      expect(body.messages).toEqual(wire);
    });
  });
});

describe('카드 버튼', () => {
  const kinds: SuggestionKind[] = ['calendar', 'conflict', 'duplicate', 'reschedule', 'travel'];

  it.each(kinds)('%s 카드에 있고, 눌러도 넣기 · 취소가 불리지 않는다', async (kind) => {
    const onPrimary = jest.fn();
    const onSecondary = jest.fn();
    const onReport = jest.fn();
    const view = await render(
      <LimeCard
        suggestion={{ ...calendar, kind }}
        title="약속"
        onPrimary={onPrimary}
        onSecondary={onSecondary}
        onReport={onReport}
      />,
    );
    await fireEvent.press(view.getByTestId('lime-card-report'));
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onPrimary).not.toHaveBeenCalled();
    expect(onSecondary).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('저장 중에는 잠근다', async () => {
    const onReport = jest.fn();
    const view = await render(
      <LimeCard
        suggestion={calendar}
        title="약속"
        busy
        onPrimary={() => {}}
        onSecondary={() => {}}
        onReport={onReport}
      />,
    );
    await fireEvent.press(view.getByTestId('lime-card-report'));
    expect(onReport).not.toHaveBeenCalled();
    await view.unmount();
  });
});

/** 저장된 판정 — 슬롯이 대화에 있다. */
const PLAN = { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm', d: ['내일', 'mem'] }] };

describe('제보 화면', () => {
  /** 근거(`m2`)까지의 대화 — 장소가 앞 글에 있다. */
  const rows: ReportRow[] = [
    { messageId: 'm1', role: 'peer', text: '내일 3시 을지로 3가 어때?', ts: 1 },
    { messageId: 'm2', role: 'me', text: '좋아', ts: 2 },
  ];
  const wire = [
    { role: 'peer', text: '내일 3시 을지로 3가 어때?', ts: 1 },
    { role: 'me', text: '좋아', ts: 2 },
  ];
  const metrics = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 0, left: 0, right: 0, bottom: 0 },
  };
  const request = jest.spyOn(apiClient, 'request');
  const warn = jest.spyOn(console, 'warn');
  const back = router.back as jest.Mock;
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  const onSent = jest.fn();

  /** `live` 가 없으면 스레드 목록이 그대로다. */
  const draftOf = (
    suggestion: Suggestion = calendar,
    live: () => ReportContext = () => ({ messages: rows, anchorWithheld: false }),
  ): LimeReportDraft => ({
    roomId: suggestion.roomId,
    suggestion,
    anchorMessageId: suggestion.messageId,
    messages: rows,
    anchorWithheld: false,
    current: live,
    onSent,
  });

  /** 라임이를 눌러 연 제보 — 경계는 `m2`(그때 화면에 보이던 가장 새 메시지). */
  const missedDraft = (
    live: () => ReportContext = () => ({ messages: rows, anchorWithheld: false }),
  ): LimeReportDraft => ({
    roomId: calendar.roomId,
    suggestion: null,
    anchorMessageId: 'm2',
    messages: rows,
    anchorWithheld: false,
    current: live,
    onSent,
  });

  async function open(draft: LimeReportDraft | null = draftOf()) {
    if (draft) useLimeReportDraftStore.getState().open(draft);
    else useLimeReportDraftStore.setState({ draft: null, shown: null });
    const view = await render(
      <SafeAreaProvider initialMetrics={metrics}>
        <LimeReportScreen />
      </SafeAreaProvider>,
    );
    return view;
  }

  async function choose(view: Awaited<ReturnType<typeof open>>, code: string) {
    await fireEvent.press(view.getByTestId('lime-report-category'));
    await fireEvent.press(view.getByTestId(`lime-report-category-${code}`));
  }

  const submitDisabled = (view: Awaited<ReturnType<typeof open>>) =>
    view.getByTestId('lime-report-submit').props.accessibilityState.disabled;

  beforeEach(() => {
    warn.mockImplementation(() => {});
    request.mockReset();
    request.mockResolvedValue({ id: 7 });
    mockAnalysisOf.mockReset();
    mockAnalysisOf.mockResolvedValue(null);
    back.mockClear();
    onSent.mockClear();
    mockRedirect.mockClear();
    announce.mockClear();
  });

  afterEach(() => {
    useLimeReportDraftStore.setState({ draft: null, shown: null });
  });

  afterAll(() => {
    warn.mockRestore();
    request.mockRestore();
  });

  it('초안 없이 열리면 채팅 목록으로 간다 — 첫 렌더에서 `router.back()` 은 콜드 스타트에 던진다', async () => {
    const view = await open(null);
    expect(mockRedirect).toHaveBeenCalledWith('/chats');
    expect(back).not.toHaveBeenCalled();
    expect(view.queryByTestId('lime-report-submit')).toBeNull();
    await view.unmount();
  });

  it('상대 메시지까지 서버로 가고 학습에 쓰인다는 안내와 보낼 글 전부를 보여 준다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const view = await open();
    expect(
      view.getByText(
        '제보하면 라임이의 제안과 아래 대화(상대방 메시지 포함)가 서버로 전송되고, AI 학습에 쓰일 수 있어요.',
      ),
    ).toBeTruthy();
    expect(view.getByTestId('lime-report-message-0')).toHaveTextContent(
      /상대.*내일 3시 을지로 3가 어때\?/,
    );
    expect(view.getByTestId('lime-report-message-1')).toHaveTextContent(/나.*좋아/);
    expect(view.getByText('제보하기')).toBeTruthy();
    await view.unmount();
  });

  it('보낼 글이 없으면 없다고 말한다', async () => {
    const view = await open({
      ...draftOf(),
      messages: [],
      current: () => ({ messages: [], anchorWithheld: false }),
    });
    expect(view.getByTestId('lime-report-no-messages')).toBeTruthy();
    await view.unmount();
  });

  it('오류 유형은 펼쳐서 고르고, 제안 종류에 맞는 것만 나온다', async () => {
    const view = await open(draftOf(travel));
    expect(view.queryByTestId('lime-report-category-wrong_travel')).toBeNull();
    await fireEvent.press(view.getByTestId('lime-report-category'));
    expect(view.getByTestId('lime-report-category').props.accessibilityState.expanded).toBe(true);
    expect(view.getByTestId('lime-report-category-wrong_travel')).toBeTruthy();
    expect(view.queryByTestId('lime-report-category-wrong_date')).toBeNull();
    await fireEvent.press(view.getByTestId('lime-report-category-wrong_travel'));
    expect(view.queryByTestId('lime-report-category-wrong_travel')).toBeNull();
    expect(view.getByText("The travel suggestion doesn't fit")).toBeTruthy();
    await view.unmount();
  });

  it('유형을 고르기 전에는 보낼 수 없다', async () => {
    const view = await open();
    expect(submitDisabled(view)).toBe(true);
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    expect(request).not.toHaveBeenCalled();
    await choose(view, 'wrong_time');
    expect(submitDisabled(view)).toBe(false);
    await view.unmount();
  });

  it('보내면 대화 · 판정 · 버전을 함께 싣고, 돌아가 토스트를 띄운다', async () => {
    mockAnalysisOf.mockResolvedValue({
      messageId: 'm2',
      roomId: 'r1',
      engineId: 'llama:model',
      contractVersion: '0.2.2',
      route: 'sched.propose',
      result: { label: PLAN, reject: null, raw: '{}', timing: null },
      createdAt: 1,
    });
    const view = await open();
    await choose(view, 'wrong_time');
    await fireEvent.changeText(view.getByTestId('lime-report-detail'), '4시예요');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));

    expect(mockAnalysisOf).toHaveBeenCalledWith('m2');
    expect(request).toHaveBeenCalledTimes(1);
    const [path, options] = request.mock.calls[0];
    expect(path).toBe(endpoints.aiReports);
    expect(path).toBe('/ai/reports');
    expect(options?.method).toBe('POST');
    // 망이 반쯤 끊겨도 ‘보내는 중’ 에 멈추지 않게 — 안드로이드는 기본 제한 시간이 없다.
    expect(options?.timeoutMs).toBe(20_000);
    expect(options?.body).toEqual({
      category: 'wrong_time',
      detail: '4시예요',
      suggestion: {
        kind: 'calendar',
        start_at: calendar.startAt,
        place: '을지로 3가',
        destination: null,
      },
      engine: 'llama:model',
      // 그 판정을 한 모델.
      model_id: 'model',
      rules_version: RULES.version,
      label: PLAN,
      app_version: Constants.expoConfig?.version ?? null,
      messages: wire,
    });
    expect(onSent).toHaveBeenCalledTimes(1);
    await view.unmount();
    expect(useLimeReportDraftStore.getState().draft).toBeNull();
  });

  it('근거 메시지가 싣지 않는 글이면 제안 값 · 판정 · 시각을 보내지 않는다', async () => {
    mockAnalysisOf.mockResolvedValue({ engineId: 'rules', result: { label: PLAN } });
    const withheld = { messages: rows, anchorWithheld: true };
    const view = await open({
      ...draftOf(calendar, () => withheld),
      anchorWithheld: true,
    });
    await choose(view, 'other');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0][1]?.body).toMatchObject({
      suggestion: { kind: 'calendar', start_at: null, place: null, destination: null },
      label: null,
    });
    await view.unmount();
  });

  it('판정 기록이 없거나 못 읽어도 보낸다 — 지금 엔진 · 라벨 없음', async () => {
    mockAnalysisOf.mockRejectedValue(new Error('locked'));
    const view = await open();
    await choose(view, 'other');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0][1]?.body).toMatchObject({
      engine: 'rules-fallback',
      label: null,
      detail: '',
    });
    await view.unmount();
  });

  it('실패하면 입력을 그대로 두고 다시 보낼 수 있다', async () => {
    request.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    const view = await open();
    await choose(view, 'wrong_date');
    await fireEvent.changeText(view.getByTestId('lime-report-detail'), '날짜가 달라요');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() =>
      expect(view.getByTestId('lime-report-error')).toHaveTextContent(
        "Couldn't send the report. Please try again.",
      ),
    );
    expect(back).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    expect(view.getByTestId('lime-report-detail').props.value).toBe('날짜가 달라요');
    expect(view.getByText('The date is wrong')).toBeTruthy();
    expect(submitDisabled(view)).toBe(false);

    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(2);
    expect(onSent).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('하루 한도(429)는 내일 다시 하라고 말한다', async () => {
    request.mockRejectedValueOnce(new ApiRequestError(429, 'too many reports'));
    const view = await open();
    await choose(view, 'other');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() =>
      expect(view.getByTestId('lime-report-error')).toHaveTextContent(/try again tomorrow/),
    );
    await view.unmount();
  });

  it('실패를 VoiceOver 로도 말한다 — `accessibilityLiveRegion` 은 안드로이드 전용이다', async () => {
    request.mockRejectedValueOnce(new ApiRequestError(0, 'request timed out'));
    const view = await open();
    await choose(view, 'other');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(view.getByTestId('lime-report-error')).toBeTruthy());
    expect(announce).toHaveBeenCalledWith("Couldn't send the report. Please try again.");
    await view.unmount();
  });

  it('보내는 동안은 다시 보낼 수 없다', async () => {
    let finish: (value: unknown) => void = () => {};
    request.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const view = await open();
    await choose(view, 'other');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(submitDisabled(view)).toBe(true);
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => finish({ id: 1 }));
    await view.unmount();
  });

  it('같은 프레임에 두 번 눌러도 한 번만 보낸다 — 화면이 잠기기 전이다', async () => {
    let finish: (value: unknown) => void = () => {};
    request.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const view = await open();
    await choose(view, 'other');
    const button = view.getByTestId('lime-report-submit');
    await act(async () => {
      void fireEvent.press(button);
      void fireEvent.press(button);
    });
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => finish({ id: 1 }));
    await view.unmount();
  });

  it('보내는 사이 나갔으면 스레드까지 닫지 않고 토스트만 띄운다', async () => {
    let finish: (value: unknown) => void = () => {};
    request.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const view = await open();
    await choose(view, 'other');
    await fireEvent.press(view.getByTestId('lime-report-submit'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await view.unmount();
    await act(async () => finish({ id: 1 }));
    expect(back).not.toHaveBeenCalled();
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  describe('열려 있는 사이 스레드가 바뀌면', () => {
    const bodyMessages = () => (request.mock.calls[0][1]?.body as { messages: unknown }).messages;

    it('지워진 글은 화면에서 빠지고 보내지 않는다', async () => {
      let live: ReportContext = { messages: rows, anchorWithheld: false };
      const view = await open(draftOf(calendar, () => live));
      live = { messages: [rows[1]], anchorWithheld: false };
      await act(async () => useLimeReportDraftStore.getState().refresh());
      expect(view.getByTestId('lime-report-message-0')).toHaveTextContent(/좋아/);
      expect(view.queryByTestId('lime-report-message-1')).toBeNull();

      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(bodyMessages()).toEqual([wire[1]]);
      // 장소는 지워진 글에서 왔다.
      expect(request.mock.calls[0][1]?.body).toMatchObject({
        suggestion: { start_at: null, place: null },
      });
      await view.unmount();
    });

    it('화면이 못 따라온 변경은 보내지 않고 고친 목록을 보여 준 뒤 다시 누르게 한다', async () => {
      let live: ReportContext = { messages: rows, anchorWithheld: false };
      const view = await open(draftOf(calendar, () => live));
      await choose(view, 'other');
      live = { messages: [rows[1]], anchorWithheld: false };

      await fireEvent.press(view.getByTestId('lime-report-submit'));
      expect(request).not.toHaveBeenCalled();
      expect(view.queryByTestId('lime-report-message-1')).toBeNull();
      expect(view.getByTestId('lime-report-list-changed')).toBeTruthy();
      expect(announce).toHaveBeenCalledTimes(1);

      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(bodyMessages()).toEqual([wire[1]]);
      await view.unmount();
    });

    it('판정을 읽는 사이 사라진 글도 보내지 않는다', async () => {
      let live: ReportContext = { messages: rows, anchorWithheld: false };
      mockAnalysisOf.mockImplementation(async () => {
        live = { messages: [rows[1]], anchorWithheld: false };
        return null;
      });
      const view = await open(draftOf(calendar, () => live));
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(bodyMessages()).toEqual([wire[1]]);
      await view.unmount();
    });

    it('근거 메시지가 사라지면 대화 · 값 · 판정을 모두 뺀다', async () => {
      mockAnalysisOf.mockResolvedValue({ engineId: 'rules', result: { label: PLAN } });
      let live: ReportContext = { messages: rows, anchorWithheld: false };
      const view = await open(draftOf(calendar, () => live));
      live = { messages: [], anchorWithheld: true };
      await act(async () => useLimeReportDraftStore.getState().refresh());
      expect(view.getByTestId('lime-report-no-messages')).toBeTruthy();

      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(request.mock.calls[0][1]?.body).toMatchObject({
        suggestion: { start_at: null, place: null, destination: null },
        label: null,
        messages: [],
      });
      await view.unmount();
    });

    it('새로 들어온 글은 보여 주지도 보내지도 않는다', async () => {
      const newer: ReportRow = { messageId: 'm0', role: 'peer', text: '새 글', ts: 0 };
      const view = await open(
        draftOf(calendar, () => ({ messages: [newer, ...rows], anchorWithheld: false })),
      );
      await act(async () => useLimeReportDraftStore.getState().refresh());
      expect(view.queryByText('새 글')).toBeNull();
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(bodyMessages()).toEqual(wire);
      await view.unmount();
    });
  });

  describe('제안 없는 제보', () => {
    const sentBody = () => request.mock.calls[0][1]?.body as Record<string, unknown>;

    it('안내 · 입력 힌트 · 유형이 말하지 않은 곳을 알리는 것에 맞는다', async () => {
      useLanguageStore.setState({ language: 'ko' });
      const view = await open(missedDraft());
      expect(
        view.getByText(
          '제보하면 아래 대화(상대방 메시지 포함)가 서버로 전송되고, AI 학습에 쓰일 수 있어요.',
        ),
      ).toBeTruthy();
      expect(view.queryByText(/라임이의 제안과/)).toBeNull();
      expect(view.getByTestId('lime-report-detail').props.placeholder).toBe(
        '라임이가 무엇을 챙겨 줬으면 했는지 적어 주세요',
      );
      await fireEvent.press(view.getByTestId('lime-report-category'));
      expect(view.getByText('약속이 잡혔는데 챙겨 주지 않았어요')).toBeTruthy();
      expect(view.getByTestId('lime-report-category-missed_change')).toBeTruthy();
      expect(view.getByTestId('lime-report-category-missed_travel')).toBeTruthy();
      expect(view.getByTestId('lime-report-category-other')).toBeTruthy();
      expect(view.queryByTestId('lime-report-category-wrong_date')).toBeNull();
      expect(view.queryByTestId('lime-report-category-not_a_plan')).toBeNull();
      await view.unmount();
    });

    it('영어 문구도 따로 있다', async () => {
      const view = await open(missedDraft());
      expect(
        view.getByText(
          "If you send this report, the conversation below, including the other person's messages, goes to the server and may be used to train the AI.",
        ),
      ).toBeTruthy();
      expect(view.getByTestId('lime-report-detail').props.placeholder).toBe(
        'Tell us what Lime should have noticed',
      );
      await view.unmount();
    });

    it('제안이 있는 제보의 문구는 그대로다', async () => {
      const view = await open();
      expect(
        view.getByText(
          "If you send this report, Lime's suggestion and the conversation below, including the other person's messages, go to the server and may be used to train the AI.",
        ),
      ).toBeTruthy();
      expect(view.getByTestId('lime-report-detail').props.placeholder).toBe(
        'Tell us what went wrong',
      );
      await view.unmount();
    });

    it('`suggestion: null` 로 보내고, 판정은 경계 메시지의 것을 싣는다', async () => {
      mockAnalysisOf.mockResolvedValue({ engineId: 'llama:model', result: { label: PLAN } });
      const view = await open(missedDraft());
      await choose(view, 'missed_plan');
      await fireEvent.changeText(view.getByTestId('lime-report-detail'), '약속을 놓쳤어요');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
      expect(mockAnalysisOf).toHaveBeenCalledWith('m2');
      expect(sentBody()).toEqual({
        category: 'missed_plan',
        detail: '약속을 놓쳤어요',
        suggestion: null,
        engine: 'llama:model',
        model_id: 'model',
        rules_version: RULES.version,
        label: PLAN,
        app_version: Constants.expoConfig?.version ?? null,
        messages: wire,
      });
      expect(onSent).toHaveBeenCalledTimes(1);
      await view.unmount();
    });

    it('판정의 슬롯이 보내는 글에 없으면 판정을 뺀다', async () => {
      const elsewhere = {
        i: 1,
        p: 'same',
        t: [{ n: 'app1', tr: 'confirm', dst: ['강남역', 'mem'] }],
      };
      mockAnalysisOf.mockResolvedValue({ engineId: 'rules', result: { label: elsewhere } });
      const view = await open(missedDraft());
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(sentBody()).toMatchObject({ label: null, messages: wire });
      await view.unmount();
    });

    it('판정 기록이 없으면 지금 엔진으로 보낸다', async () => {
      const view = await open(missedDraft());
      await choose(view, 'missed_travel');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(sentBody()).toMatchObject({
        category: 'missed_travel',
        engine: 'rules-fallback',
        label: null,
      });
      await view.unmount();
    });

    it('경계가 없으면(서버까지 간 메시지가 없다) 판정을 찾지 않는다', async () => {
      const empty = { messages: [], anchorWithheld: true };
      const view = await open({
        ...missedDraft(() => empty),
        ...empty,
        anchorMessageId: null,
      });
      expect(view.getByTestId('lime-report-no-messages')).toBeTruthy();
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(mockAnalysisOf).not.toHaveBeenCalled();
      expect(sentBody()).toMatchObject({ suggestion: null, label: null, messages: [] });
      await view.unmount();
    });

    it('새 글이 와도 목록이 그대로고 ‘목록을 고쳤다’ 흐름을 타지 않는다', async () => {
      const newer: ReportRow = { messageId: 'm3', role: 'peer', text: '새 글', ts: 3 };
      const view = await open(
        missedDraft(() => ({ messages: [...rows, newer], anchorWithheld: false })),
      );
      await act(async () => useLimeReportDraftStore.getState().refresh());
      expect(view.queryByText('새 글')).toBeNull();
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(view.queryByTestId('lime-report-list-changed')).toBeNull();
      expect(sentBody().messages).toEqual(wire);
      await view.unmount();
    });

    it('경계 메시지를 지우면 그 줄만 빠지고 판정을 뺀다', async () => {
      mockAnalysisOf.mockResolvedValue({
        engineId: 'rules',
        result: { label: { i: 0, r: 'casual_chat' } },
      });
      let live: ReportContext = { messages: rows, anchorWithheld: false };
      const view = await open(missedDraft(() => live));
      live = { messages: [rows[0]], anchorWithheld: true };
      await act(async () => useLimeReportDraftStore.getState().refresh());
      expect(view.getByTestId('lime-report-message-0')).toHaveTextContent(/을지로 3가/);
      expect(view.queryByTestId('lime-report-message-1')).toBeNull();
      expect(view.queryByTestId('lime-report-no-messages')).toBeNull();

      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(sentBody()).toMatchObject({ suggestion: null, label: null, messages: [wire[0]] });
      await view.unmount();
    });

    it('경계 메시지가 싣지 않는 글이면 판정만 빼고 줄은 모두 보여 주고 보낸다', async () => {
      mockAnalysisOf.mockResolvedValue({
        engineId: 'rules',
        result: { label: { i: 0, r: 'casual_chat' } },
      });
      const view = await open({
        ...missedDraft(() => ({ messages: rows, anchorWithheld: true })),
        anchorWithheld: true,
      });
      expect(view.getByTestId('lime-report-message-1')).toBeTruthy();
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(sentBody()).toMatchObject({ label: null, messages: wire });
      await view.unmount();
    });

    it('경계 메시지를 고치면 그 판정도 뺀다 — 보여 준 글의 판정이 아니다', async () => {
      mockAnalysisOf.mockResolvedValue({
        engineId: 'rules',
        result: { label: { i: 0, r: 'casual_chat' } },
      });
      let live: ReportContext = { messages: rows, anchorWithheld: false };
      const view = await open(missedDraft(() => live));
      live = { messages: [rows[0], { ...rows[1], text: '고친 글' }], anchorWithheld: false };
      await act(async () => useLimeReportDraftStore.getState().refresh());
      await choose(view, 'other');
      await fireEvent.press(view.getByTestId('lime-report-submit'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(sentBody()).toMatchObject({ label: null, messages: [wire[0]] });
      await view.unmount();
    });
  });

  describe('방의 화면 잠금', () => {
    let appStateHandlers: ((state: AppStateStatus) => void)[] = [];
    let restoreAppState = (): void => undefined;

    beforeEach(() => {
      appStateHandlers = [];
      const listen = jest.spyOn(AppState, 'addEventListener');
      // RN 의 jest 목은 이미 jest.fn 이라 원래 구현을 다시 꽂아 되돌린다(댓글 화면 테스트와 같다).
      const original = listen.getMockImplementation();
      restoreAppState = () => {
        listen.mockImplementation(original);
      };
      listen.mockImplementation((_type, handler) => {
        appStateHandlers.push(handler as (state: AppStateStatus) => void);
        return {
          remove: () => {
            appStateHandlers = appStateHandlers.filter((h) => h !== handler);
          },
        };
      });
    });

    afterEach(() => {
      restoreAppState();
      useRoomLockStore.setState({ locked: {} });
    });

    const goBackground = () =>
      act(async () => {
        for (const handler of [...appStateHandlers]) handler('background');
      });

    it('잠긴 방이면 앱이 뒤로 갈 때 이 화면도 가리고, 누르면 쓰던 내용이 그대로다', async () => {
      useRoomLockStore.setState({ locked: { [calendar.roomId]: true } });
      const view = await open();
      await fireEvent.changeText(view.getByTestId('lime-report-detail'), '쓰던 글');
      expect(view.queryByTestId('screen-lock-cover')).toBeNull();
      await goBackground();
      expect(view.getByTestId('screen-lock-cover')).toBeTruthy();
      await fireEvent.press(view.getByTestId('screen-lock-cover'));
      expect(view.queryByTestId('screen-lock-cover')).toBeNull();
      expect(view.getByTestId('lime-report-detail').props.value).toBe('쓰던 글');
      await view.unmount();
    });

    it('제안 없는 제보도 그 방의 잠금을 따른다 — 제안이 없어도 대화 글을 보여 준다', async () => {
      useRoomLockStore.setState({ locked: { [calendar.roomId]: true } });
      const view = await open(missedDraft());
      await goBackground();
      expect(view.getByTestId('screen-lock-cover')).toBeTruthy();
      await view.unmount();
    });

    it('잠그지 않은 방 · 다른 방이 잠긴 것은 가리지 않는다', async () => {
      useRoomLockStore.setState({ locked: { other: true } });
      const view = await open();
      await goBackground();
      expect(view.queryByTestId('screen-lock-cover')).toBeNull();
      await view.unmount();
    });
  });

  it('닫히는 화면은 그 사이 새로 연 초안을 지우지 않는다', async () => {
    const view = await open();
    const next = draftOf();
    useLimeReportDraftStore.getState().open(next);
    await view.unmount();
    expect(useLimeReportDraftStore.getState().draft).toBe(next);
  });
});
