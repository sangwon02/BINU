import type { AgentPlan, ScheduleCall, Slot } from '../agent-plan';
import { explicitRoute } from '../analyzer/travel-route';
import type { ChatMsg } from '../executor/apply-plan';
import type { PlanItem } from '../memory/room-memory';
import type { Tag } from '../rules/rule-engine';
import {
  directOutput,
  type AgentEngine,
  type JudgeOutput,
  type JudgeRequest,
} from './agent-engine';

/**
 * 규칙 대체 엔진 — 모델을 아직 받지 않았거나 저전력 모드일 때 쓴다. 정밀도가 낮다(개발자 화면에 표시).
 *
 * 일정만 다룬다. 이동 연계(누가 가는지 · ‘거기’ 가 어디인지)는 문맥 판단이라 모델이 있어야 한다. 예외는 출발지 ·
 * 목적지를 밝힌 이동 질문(‘항공대에서 국민대까지 얼마나 걸려?’ — `explicitRoute`)이다: 목적지로 이동 연계(context)를 낸다.
 *   - 날짜 · 시간이 있는 새 약속: 묻는 말(물음표 · ‘어때’)이거나 만남 말이 없으면 제안(propose — 라임이는
 *     말하지 않는다), 묻지 않고 정하는 말(‘토요일 2시에 송정역에서 봐’ · ‘내일 3시 회의입니다’)이면 합의(confirm).
 *   - 제안 중인 약속에 짧은 동의(‘좋아 그때 봐’) → 합의. 기억의 값으로 채운다.
 *   - 취소 · 못 감 → 취소. 합의된 약속에 새 날짜 · 시간 → 변경. 거절 · 취소된 약속에 새 날짜 · 시간 → 역제안.
 * 값은 학습 데이터와 같은 규칙으로 원문에서 글자 그대로 옮긴다(붙어 있는 날짜 · 시간 태그는 한 덩어리로).
 *
 * 에피소드 형식에서도 같다 — 분석기가 대상의 id 를 에피소드 줄 번호로 넘기므로 `m<id>` 근거가 그 줄을 가리키고,
 * 기억 값(`mem`)은 `[plan]` 에 늘 그려지므로 근거가 된다. 에피소드 안의 판정 경로(`ep.open`)는 위 규칙 어디에도
 * 맞지 않으면 개입 안 함이다. 동의 앞머리(`agree_lead` — ‘ㅇㅋ 연락 줘’)는 교사가 vague_plan 으로 보는 말이라
 * 합의로 올리지 않는다(`agree` 만). 예외는 `isLeadAgreement` 의 두 꼴이다(rules 0.3.3).
 *
 * 묻는 말(‘괜찮아?’ · ‘가능?’)은 동의 낱말이 있어도 합의가 아니다.
 */

const CANCEL = /취소|못\s*가|못\s*갈|못\s*볼|못\s*만나|다음에/;
const ASKING = /\?|어때|어떄|어떠|괜찮을까|될까|할까|볼까|갈까/;
/** 정하는 끝맺음 — 규칙 태그에 없는 ‘봐’(보+아) 같은 말까지. */
const SETTLING =
  /(봐|봬|보자|만나|만나자|모이자|갈게|갈께|올게|하자|가자|입니다|이에요|예요)요?[\s.!~ㅎㅋ^]*$/;

/**
 * 끝말 동의의 앞말로 받는 낱말 — 사람(난 · 저도), 맞장구(어 · 응 · ㅇㅋ), 강조 · 비속어(완전 · ㅈㄴ · ㅅㅂ), 그 약속을
 * 가리키는 말(그날 · 그때 · 그 시간). 같은 글자 늘임은 세 번까지만 받는다 — 한 덩어리를 여러 낱말로 쪼개 보는
 * 백트래킹을 막는다.
 */
const END_LEAD_WORD =
  '난|나는|나도|나두|나야|나|전|저는|저도|저두|저야|저|우린|우리는?|둘 ?다|다|' +
  '어{1,3}|오{1,3}|아|앗|헐|와|우와|음|흠|응{1,3}|웅{1,3}|엉|네{1,3}|넹|넵|예|ㅇㅇ|ㅇㅋ|그래|그럼|' +
  '완전|진짜|진심|너무|넘나|넘|개|존나|존|ㅈㄴ|졸라|겁나|엄청|레알|ㄹㅇ|ㅅㅂ|ㅆㅂ|씨발|시발|핵|쌉|킹|대박|딱|당연히|물론|' +
  '그날|그때는?|그 ?날은?|그 ?시간(?:에|은|이면)?|시간은?|그 ?일정(?:은|이면)?';
/** 앞말은 구분자(띄어쓰기 · 문장부호 · ㅋㅎ)를 한 칸으로 줄이고 `LEAD_MAX` 글자 안일 때만 잰다. */
const END_LEAD = new RegExp(`^(?:(?:${END_LEAD_WORD}) ?){1,4}$`);
const LEAD_SEPARATORS = /[\s,!~.ㅋㅎ^]+/g;
const LEAD_MAX = 24;
/** 맞장구 끝말 — 앞 말이 거절 · 푸념이어도 붙는다(‘아 나도 ㅠㅠ’ · ‘ㄹㅇ 인정’). 모델 몫이다. */
const ECHO_END = /^(?:나도|나두|저도요?|저두|인정|킹정|ㅇㅈ)$/;
/** 동의 뒤의 울음(ㅠ · 우는 이모지) — 공감(‘아 괜찮아 ㅠㅠ’)이지 수락이 아니다. */
const SAD_TAIL = /[ㅠㅜ]|\uD83D[\uDE2D\uDE22\uDE1E\uDE14\uDE25\uDE13]/;

/**
 * 동의 앞머리 가운데 규칙 대체 엔진이 합의로 읽는 두 꼴.
 *   - 동의 + 가자(`agree.go` — ‘좋아 가자’ · ‘응 갈게’).
 *   - 끝말 동의(`agree.end` — ‘난 좋아’ · ‘나도 ㅇㅋ’ · ‘그날 ㄱㅊ’). 앞말이 모두 `END_LEAD_WORD` 일 때만 — ‘날씨 좋다’ ·
 *     ‘다른 날이 좋아’ 처럼 앞말이 다른 것을 가리키면 모델 몫이다. 맞장구 끝말(`ECHO_END`)도 모델 몫이다.
 * 줄에 동의 · 만남 말 밖의 태그가 없고(묻지 않는 ‘그 시간 괜찮아’ 의 ‘시간 괜찮’ 은 괜찮다), 울음으로 끝나지 않을 때만.
 */
function isLeadAgreement(text: string, tags: Tag[], asking: boolean): boolean {
  const allowed = (t: Tag) =>
    t.kind === 'agree' ||
    t.kind === 'agree_lead' ||
    t.kind === 'meet' ||
    (t.kind === 'ask_time' && !asking);
  if (!tags.every(allowed)) return false;
  if (tags.some((t) => t.ruleId === 'agree.go')) return !SAD_TAIL.test(text);
  const end = tags.find((t) => t.ruleId === 'agree.end');
  if (!end) return false;
  if (ECHO_END.test(text.slice(end.start, end.end)) || SAD_TAIL.test(text.slice(end.end))) {
    return false;
  }
  const lead = text.slice(0, end.start).replace(LEAD_SEPARATORS, ' ').trim();
  return lead.length <= LEAD_MAX && END_LEAD.test(lead);
}

/**
 * 진행 중 약속을 꺼낸 줄 — 앞 줄 가운데 약속 값(날짜 · 시간 · 장소)이 글자 그대로 든 가장 늦은 줄. 제안한 사람이
 * 다시 묻는 말(‘그 시간 괜찮아’)을 동의로 읽지 않게 쓴다. 앞 줄을 모르면 undefined.
 */
function proposerOf(recent: readonly ChatMsg[], plan: PlanItem): ChatMsg | undefined {
  const values = [plan.d?.v, plan.h?.v, plan.l?.v].filter((v): v is string => !!v);
  return [...recent].reverse().find((m) => values.some((v) => m.text.includes(v)));
}

/** 같은 종류의 태그가 공백만 사이에 두고 붙어 있으면 하나로 — ‘저녁 6시’, ‘다음 주 금요일’. */
function spanOf(text: string, tags: Tag[], kind: string): string | null {
  const ofKind = tags.filter((t) => t.kind === kind);
  if (ofKind.length === 0) return null;
  let start = ofKind[0].start;
  let end = ofKind[0].end;
  for (const t of ofKind.slice(1)) {
    if (t.start <= end) end = Math.max(end, t.end);
    else if (/^\s*$/.test(text.slice(end, t.start))) end = t.end;
    else break;
  }
  return text.slice(start, end).trim();
}

export class RulesFallbackEngine implements AgentEngine {
  readonly id = 'rules-fallback';
  readonly stage = 'none' as const;

  async warm(): Promise<void> {}

  async judge(request: JudgeRequest): Promise<JudgeOutput> {
    return directOutput(this.decide(request));
  }

  async release(): Promise<void> {}

  private decide({ route, target, recent, tags, plan }: JudgeRequest): AgentPlan {
    if (route.startsWith('travel.')) {
      const r = route === 'travel.ask' ? explicitRoute(target.text, tags) : null;
      return r
        ? {
            i: 1,
            p: 'new',
            t: [{ n: 'app1', tr: 'context', dst: [r.destination, `m${target.id}`] }],
          }
        : { i: 0, r: 'no_travel' };
    }
    const kinds = new Set(tags.map((t) => t.kind));
    const src = `m${target.id}`;
    const fromText = (kind: string): Slot | undefined => {
      const v = spanOf(target.text, tags, kind);
      return v ? [v, src] : undefined;
    };
    const fromMemory = (key: 'd' | 'h' | 'l'): Slot | undefined => {
      const s = plan?.[key];
      return s ? [s.v, 'mem'] : undefined;
    };
    const withSlots = (intent: ScheduleCall['in'], mem: boolean): ScheduleCall => {
      const call: ScheduleCall = { n: 'sch', in: intent };
      const d = fromText('date') ?? (mem ? fromMemory('d') : undefined);
      const h = fromText('time') ?? (mem ? fromMemory('h') : undefined);
      const l = fromText('place') ?? (mem ? fromMemory('l') : undefined);
      if (d) call.d = d;
      if (h) call.h = h;
      if (l) call.l = l;
      return call;
    };

    if (plan && kinds.has('change') && CANCEL.test(target.text)) {
      return { i: 1, p: 'same', t: [{ n: 'sch', in: 'cancel' }] };
    }
    const asking = ASKING.test(target.text);
    if (
      plan?.status === 'proposed' &&
      !asking &&
      (kinds.has('agree') ||
        (isLeadAgreement(target.text, tags, asking) &&
          proposerOf(recent, plan)?.sender !== target.sender))
    ) {
      return { i: 1, p: 'same', t: [withSlots('confirm', true)] };
    }
    if (
      plan &&
      (kinds.has('date') || kinds.has('time')) &&
      (kinds.has('change') || plan.status !== 'proposed')
    ) {
      return {
        i: 1,
        p: 'same',
        t: [withSlots(plan.status === 'agreed' ? 'reschedule' : 'propose', false)],
      };
    }
    if (route === 'sched.strong' || route === 'sched.datetime') {
      // ‘~에서 봐’ · ‘회의입니다’ 처럼 묻지 않고 정하는 말이면 합의. ‘어때’ · 물음표 · 시간 질문은 제안.
      const statement =
        !ASKING.test(target.text) &&
        !kinds.has('ask_time') &&
        (kinds.has('meet') || kinds.has('propose') || SETTLING.test(target.text));
      return {
        i: 1,
        p: plan ? 'same' : 'new',
        t: [withSlots(statement ? 'confirm' : 'propose', false)],
      };
    }
    return { i: 0, r: 'casual_chat' };
  }
}
