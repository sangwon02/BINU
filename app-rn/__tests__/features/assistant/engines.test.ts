import { initLlama } from 'llama.rn';

import { parsePlanText, type JudgeRequest } from '@/features/assistant/engine/agent-engine';
import { LlamaEngine, interveneProbability } from '@/features/assistant/engine/llama-engine';
import {
  DEFAULT_MODEL_ID,
  MODELS,
  isPlaceholder,
  modelSpec,
  sessionFormat,
} from '@/features/assistant/engine/model-registry';
import { RulesFallbackEngine } from '@/features/assistant/engine/rules-fallback-engine';
import { ScriptedEngine } from '@/features/assistant/engine/scripted-engine';
import { buildMessages } from '@/features/assistant/engine/templates';
import { TEACHER_SYSTEM } from '@/features/assistant/contract/teacher-prompt';
import { RuleEngine } from '@/features/assistant/rules/rule-engine';
import type { PlanItem } from '@/features/assistant/memory/room-memory';

const engine = new RuleEngine();

function request(text: string, route: string, plan: PlanItem | null = null): JudgeRequest {
  const target = { id: 7, sender: 'peer' as const, text, ts: 0 };
  return {
    input: `[target] m7 peer: ${text}`,
    route,
    target,
    recent: [],
    tags: engine.tag(text),
    plan,
  };
}

describe('parsePlanText', () => {
  it('JSON 이 아니면 format:json', () => {
    expect(parsePlanText('{"i":1,')).toEqual({ plan: null, reject: 'format:json' });
  });
  it('형식이 틀리면 사유', () => {
    expect(parsePlanText('{"i":0,"r":"bogus"}').reject).toBe('format:i0');
  });
  it('i 가 정수 글자가 아니면(1.0 · 1e0) Python 처럼 거부', () => {
    expect(parsePlanText('{"i":1.0,"p":"new","t":[{"n":"sch","in":"confirm"}]}').reject).toBe(
      'format:i',
    );
    expect(parsePlanText('{"i":1e0,"p":"new","t":[{"n":"sch","in":"confirm"}]}').reject).toBe(
      'format:i',
    );
    // 키 순서가 달라도 본다 — 안쪽의 "in" 과 섞이지 않는다.
    expect(parsePlanText('{"p":"new","i":1.0,"t":[{"n":"sch","in":"confirm"}]}').reject).toBe(
      'format:i',
    );
    expect(parsePlanText('{"p":"new","i":1,"t":[{"n":"sch","in":"confirm"}]}').reject).toBeNull();
  });
  it('겹친 키는 마지막 값, 이스케이프한 키도 풀어서 본다(Python json.loads 와 같다)', () => {
    expect(parsePlanText('{"i":0,"i":0.0,"r":"no_travel"}').reject).toBe('format:i');
    expect(parsePlanText('{"i":0.0,"i":0,"r":"no_travel"}').reject).toBeNull();
    expect(parsePlanText('{"\\u0069":1.0,"p":"new","t":[{"n":"sch","in":"confirm"}]}').reject).toBe(
      'format:i',
    );
    // 문자열 안의 따옴표 · 괄호 · 쉼표에 속지 않는다.
    expect(
      parsePlanText('{"t":[{"n":"sch","in":"confirm","d":["a\\",}]{","m1"]}],"p":"new","i":1.0}')
        .reject,
    ).toBe('format:i');
  });
  it('-0 은 Python 에서 int 0 이다', () => {
    expect(parsePlanText('{"i":-0,"r":"no_travel"}').reject).toBeNull();
  });
  it('맞으면 판정', () => {
    expect(parsePlanText(' {"i":0,"r":"no_travel"} ').plan).toEqual({ i: 0, r: 'no_travel' });
  });
});

describe('templates', () => {
  it('사전학습 모델은 교사 프롬프트를 시스템으로 받는다', () => {
    expect(buildMessages('teacher-fewshot-v1', 'X')).toEqual([
      { role: 'system', content: TEACHER_SYSTEM },
      { role: 'user', content: 'X' },
    ]);
  });
  it('학습한 모델은 판정 입력만 받는다', () => {
    expect(buildMessages('student-v1', 'X')).toEqual([{ role: 'user', content: 'X' }]);
  });
  it('에피소드 모델도 입력(머리 + 줄 + 꼬리)을 사용자 차례 하나로 받는다 — 시스템 없음', () => {
    expect(buildMessages('student-ep', '[task] judge-ep\nX')).toEqual([
      { role: 'user', content: '[task] judge-ep\nX' },
    ]);
  });
  it('에피소드 모델 항목 — 템플릿이 입력 형식을 정하고, 파일 정보가 채워져 있다', () => {
    const ep = modelSpec('student-ep3-q35-0.8b-s1-q8_0');
    expect(ep).toMatchObject({
      stage: 'sft',
      template: 'student-ep',
      file: 'student-ep3-q35-0.8b-s1-q8_0.gguf',
      bytes: 811843232,
      md5: '9714b44fafdf48fcda366dcefc4c71c6',
      nCtx: 2048,
      theta: { confirm: 0.5, context: 0.5 },
    });
    expect(ep.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionFormat(ep.template)).toBe('ep');
    expect(sessionFormat('student-v1')).toBe('v1');
    expect(sessionFormat('teacher-fewshot-v1')).toBe('v1');
    expect(isPlaceholder(ep)).toBe(false);
    expect(isPlaceholder({ ...ep, bytes: 0, md5: '', sha256: '' })).toBe(true);
    expect(isPlaceholder({ ...ep, bytes: 1, md5: 'a', sha256: 'b' })).toBe(false);
  });
  it('pol1 은 일정 · 보안 파일 판정을 같이 배운 모델 — 기본은 아직 ep3(일정 합의 F1 이 목표보다 낮다)', () => {
    expect(DEFAULT_MODEL_ID).toBe('student-ep3-q35-0.8b-s1-q8_0');
    expect(modelSpec().tasks).toEqual(['ep']);
    const pol1 = modelSpec('student-pol1-q35-0.8b-q8_0');
    expect(pol1).toMatchObject({
      id: 'student-pol1-q35-0.8b-q8_0',
      stage: 'sft',
      template: 'student-ep',
      tasks: ['ep', 'pol'],
      file: 'student-pol1-q35-0.8b-q8_0.gguf',
      bytes: 811843168,
      md5: '62dfa9c5d268714fd740692cc0729ff4',
      sha256: '03da2a7f8f9e33a1323512ccb5b011bd1069b14f7bd0f90930f79c7b11ea8f35',
      nCtx: 2048,
      theta: { confirm: 0.5, context: 0.5 },
    });
    expect(isPlaceholder(pol1)).toBe(false);
    // 분석기 입력 형식은 템플릿이 정한다 — 기본 모델도 약속 에피소드 형식이다.
    expect(sessionFormat(pol1.template)).toBe('ep');
    // ep3 는 일정 판정만 — 남겨 두되 보안 파일 판정은 하지 않는다.
    expect(modelSpec('student-ep3-q35-0.8b-s1-q8_0').tasks).toEqual(['ep']);
  });
  it('레지스트리 — 고정 창 학생 · 사전학습 모델도 남겨 둔다', () => {
    expect(modelSpec('student-v1-q3-0.6b-lr5e-5-q8_0')).toMatchObject({
      stage: 'sft',
      template: 'student-v1',
      file: 'student-v1-q3-0.6b-lr5e-5-q8_0.gguf',
      bytes: 639446944,
      nCtx: 2048,
    });
    expect(modelSpec('qwen3.5-0.8b-q8_0').template).toBe('teacher-fewshot-v1');
    expect(() => modelSpec('nope')).toThrow();
    for (const spec of Object.values(MODELS)) expect(spec.nCtx).toBeGreaterThanOrEqual(2048);
  });
});

describe('ScriptedEngine', () => {
  const scripted = new ScriptedEngine([
    { match: '좋아 그때 봐 ㅎㅎ', plan: { i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm' }] } },
    {
      match: /얼마나 걸려/g,
      plan: { i: 1, p: 'same', t: [{ n: 'app1', tr: 'context', dst: ['을지로 3가', 'm7'] }] },
    },
  ]);
  it('대본과 같은 글(공백 무시)이면 그 판정', async () => {
    expect((await scripted.judge(request('좋아  그때 봐ㅎㅎ', 'sched.open'))).plan?.i).toBe(1);
  });
  it('g 플래그 정규식도 매번 맞는다', async () => {
    for (let k = 0; k < 2; k += 1) {
      expect(
        (await scripted.judge(request('을지로 3가까지 얼마나 걸려?', 'travel.ask'))).plan?.i,
      ).toBe(1);
    }
  });
  it('대본에 없으면 개입 안 함', async () => {
    expect((await scripted.judge(request('ㅋㅋ', 'sched.open'))).plan).toEqual({
      i: 0,
      r: 'casual_chat',
    });
  });
});

describe('RulesFallbackEngine', () => {
  const fallback = new RulesFallbackEngine();
  const proposed: PlanItem = {
    id: 1,
    status: 'proposed',
    ts: 0,
    d: { v: '토요일', m: 4 },
    h: { v: '저녁 6시', m: 4 },
    l: { v: '을지로 3가', m: 5 },
  };

  it('물음표 제안 → propose(붙은 시간 태그는 한 덩어리)', async () => {
    const out = await fallback.judge(request('토요일 저녁 6시 어때?', 'sched.strong'));
    expect(out.plan).toEqual({
      i: 1,
      p: 'new',
      t: [{ n: 'sch', in: 'propose', d: ['토요일', 'm7'], h: ['저녁 6시', 'm7'] }],
    });
  });

  it('만남 말로 끝나는 한 문장 → confirm', async () => {
    const out = await fallback.judge(request('토요일 2시에 송정역에서 봐', 'sched.strong'));
    expect(out.plan).toMatchObject({ i: 1, t: [{ in: 'confirm', l: ['송정역', 'm7'] }] });
  });

  it('제안 중인 약속에 짧은 동의 → 기억 값으로 confirm', async () => {
    const out = await fallback.judge(request('좋아 그때 봐 ㅎㅎ', 'sched.open', proposed));
    expect(out.plan).toEqual({
      i: 1,
      p: 'same',
      t: [
        {
          n: 'sch',
          in: 'confirm',
          d: ['토요일', 'mem'],
          h: ['저녁 6시', 'mem'],
          l: ['을지로 3가', 'mem'],
        },
      ],
    });
  });

  it('에피소드 안의 판정(ep.open) — 동의는 합의, 동의 앞머리(agree_lead)만으로는 합의가 아니다', async () => {
    const agree = await fallback.judge(request('응 좋아', 'ep.open', proposed));
    expect(agree.plan).toMatchObject({ i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm' }] });
    const lead = await fallback.judge(request('ㅇㅋ 연락 줘', 'ep.open', proposed));
    expect(lead.plan).toEqual({ i: 0, r: 'casual_chat' });
    const nope = await fallback.judge(request('안 좋아', 'ep.open', proposed));
    expect(nope.plan).toEqual({ i: 0, r: 'casual_chat' });
  });

  it('끝말 동의(agree.end) · 동의 + 가자(agree.go) — 앞말이 사람 · 맞장구 · 강조 말뿐이면 합의(0.3.3)', async () => {
    for (const text of [
      '난 좋아',
      '나도 ㅇㅋ',
      '저는 괜찮아요',
      '다 좋아',
      '나 가능',
      'ㅅㅂ 개좋음',
      '그날 ㄱㅊ',
      '그 시간 괜찮아',
      '좋아 가자',
      '응 갈게',
    ]) {
      const out = await fallback.judge(request(text, 'ep.open', proposed));
      expect([text, out.plan]).toEqual([
        text,
        {
          i: 1,
          p: 'same',
          t: [
            {
              n: 'sch',
              in: 'confirm',
              d: ['토요일', 'mem'],
              h: ['저녁 6시', 'mem'],
              l: ['을지로 3가', 'mem'],
            },
          ],
        },
      ]);
    }
  });

  it('앞말이 다른 것을 가리키거나 · 맞장구 · 울음 · 묻는 말 · 다른 태그가 있으면 모델 몫', async () => {
    for (const text of [
      '날씨 좋다',
      '다른 날이 좋아',
      '나도 ㅠ',
      '아 나도 ㅠㅠ',
      '헐 저도요 ㅠㅠ',
      'ㄹㅇ 인정',
      'ㅇㅈ',
      '아 괜찮아 ㅠㅠ',
      '응 갈게 ㅠㅠ',
      '괜찮아?',
      '가능?',
      '엉엉',
      '불가능해요',
      '내일 3시에 일어나야 돼',
      // 시간이 붙은 끝말 동의는 규칙 엔진이 정하지 않는다 — 역제안일 수 있다
      '10시가 좋아',
    ]) {
      const out = await fallback.judge(request(text, 'ep.open', proposed));
      expect([text, out.plan]).toEqual([text, { i: 0, r: 'casual_chat' }]);
    }
  });

  it('제안한 사람이 다시 묻는 말(물음표 없이)은 합의가 아니다 — 상대의 같은 말은 합의', async () => {
    const line = (sender: 'me' | 'peer') => ({
      id: 6,
      sender,
      text: '토요일 저녁 6시 을지로 3가 어때?',
      ts: 0,
    });
    for (const text of ['그 시간 괜찮아', '그날 가능', '난 좋아']) {
      const own = await fallback.judge({
        ...request(text, 'ep.open', proposed),
        recent: [line('peer')],
      });
      expect([text, own.plan]).toEqual([text, { i: 0, r: 'casual_chat' }]);
      const other = await fallback.judge({
        ...request(text, 'ep.open', proposed),
        recent: [line('me')],
      });
      expect([text, other.plan]).toMatchObject([text, { i: 1, t: [{ in: 'confirm' }] }]);
    }
  });

  it('긴 앞말도 바로 끝난다 — 앞말 정규식이 겹쳐 쪼개지 않는다', async () => {
    for (const text of [
      '어'.repeat(300) + 'z 좋아',
      '응'.repeat(2000) + 'ㅠ 좋아',
      '어 '.repeat(500) + '좋아',
    ]) {
      const t0 = Date.now();
      const out = await fallback.judge(request(text, 'ep.open', proposed));
      expect(Date.now() - t0).toBeLessThan(100);
      expect(out.plan).toEqual({ i: 0, r: 'casual_chat' });
    }
  });

  it('제안 중인 약속에 신조어 · 강조어 · 존댓말 동의(0.3.3 agree.more · agree.then2) → 합의, 약속이 없으면 개입 안 함', async () => {
    for (const text of [
      'ㅆㄱㄴ',
      '콜이지',
      '완전 콜',
      'ㅈㄴ 좋아',
      'ㅎㅎ 네',
      '그렇게 해요',
      '네 그때 봬요',
      '그래 좋이',
      '👍',
    ]) {
      const out = await fallback.judge(request(text, 'sched.open', proposed));
      expect([text, out.plan]).toMatchObject([text, { i: 1, p: 'same', t: [{ in: 'confirm' }] }]);
    }
    expect((await fallback.judge(request('ㅆㄱㄴ', 'ep.open'))).plan).toEqual({
      i: 0,
      r: 'casual_chat',
    });
  });

  it('제안 중인 약속에 전라도 사투리 동의(0.3.4) → 기억 값으로 confirm, 물음 · 부정 · 의무 꼴은 아니다', async () => {
    // '내일 9시 을지로 어때' 로 제안된 약속에 상대가 사투리로 답한다.
    const plan: PlanItem = {
      id: 1,
      status: 'proposed',
      ts: 0,
      d: { v: '내일', m: 1 },
      h: { v: '9시', m: 1 },
      l: { v: '을지로', m: 1 },
    };
    for (const text of ['알겄어', '그러제', '글제', '괜찮애', '알았어잉', '좋제잉']) {
      const out = await fallback.judge(request(text, 'sched.open', plan));
      expect([text, out.plan]).toEqual([
        text,
        {
          i: 1,
          p: 'same',
          t: [
            {
              n: 'sch',
              in: 'confirm',
              d: ['내일', 'mem'],
              h: ['9시', 'mem'],
              l: ['을지로', 'mem'],
            },
          ],
        },
      ]);
    }
    for (const text of ['그려?', '안 괜찮혀', '가야 되제', '잉잉']) {
      const out = await fallback.judge(request(text, 'ep.open', plan));
      expect([text, out.plan]).toEqual([text, { i: 0, r: 'casual_chat' }]);
    }
  });

  it('제안 중인 약속에 동의 낱말 둘(0.3.2 agree.more) → 기억 값으로 confirm', async () => {
    const out = await fallback.judge(request('그래 좋아', 'sched.open', proposed));
    expect(out.plan).toMatchObject({ i: 1, p: 'same', t: [{ n: 'sch', in: 'confirm' }] });
  });

  it('합의된 약속의 시간 변경 → reschedule, 취소 → cancel', async () => {
    const agreed = { ...proposed, status: 'agreed' as const };
    expect(
      (await fallback.judge(request('미안 7시로 미뤄도 돼?', 'sched.agreed', agreed))).plan,
    ).toEqual({
      i: 1,
      p: 'same',
      t: [{ n: 'sch', in: 'reschedule', h: ['7시', 'm7'] }],
    });
    expect(
      (await fallback.judge(request('토요일 약속 취소됐어', 'sched.strong', agreed))).plan,
    ).toEqual({
      i: 1,
      p: 'same',
      t: [{ n: 'sch', in: 'cancel' }],
    });
  });

  it('거절된 약속에 새 날짜 → 역제안(같은 약속), 짧은 동의만으로는 되살리지 않는다', async () => {
    const cancelled = { ...proposed, status: 'cancelled' as const };
    expect(
      (await fallback.judge(request('그럼 담주 월요일?', 'sched.open', cancelled))).plan,
    ).toEqual({
      i: 1,
      p: 'same',
      t: [{ n: 'sch', in: 'propose', d: ['담주 월요일', 'm7'] }],
    });
    expect((await fallback.judge(request('ㅇㅋ', 'sched.open', cancelled))).plan).toEqual({
      i: 0,
      r: 'casual_chat',
    });
  });

  it('이동은 모델 몫 — 개입 안 함', async () => {
    expect((await fallback.judge(request('거기까지 얼마나 걸려?', 'travel.ask'))).plan).toEqual({
      i: 0,
      r: 'no_travel',
    });
  });

  it('출발지 · 목적지를 밝힌 이동 질문은 목적지로 이동 연계(context) — 규칙 0.3.5', async () => {
    expect(
      (await fallback.judge(request('항공대에서 국민대까지 얼마나 걸려?', 'travel.ask'))).plan,
    ).toEqual({ i: 1, p: 'new', t: [{ n: 'app1', tr: 'context', dst: ['국민대', 'm7'] }] });
    // 장소 제안 경로(travel.place)는 그대로 모델 몫
    expect(
      (await fallback.judge(request('항공대에서 국민대까지 얼마나 걸려?', 'travel.place'))).plan,
    ).toEqual({ i: 0, r: 'no_travel' });
  });
});

describe('LlamaEngine', () => {
  const spec = modelSpec('student-v1-q3-0.6b-lr5e-5-q8_0');
  const teacher = modelSpec('qwen3.5-0.8b-q8_0');
  const completion = jest.fn();
  const getFormattedChat = jest.fn();
  // 진짜 JSI 처럼 undefined 를 돌려준다 — 타입(Promise)대로 흉내 내면 `.catch` 가 터지는 것을 놓친다.
  const stopCompletion = jest.fn();
  const release = jest.fn(() => Promise.resolve());
  /**
   * 진짜 `getFormattedChat` 은 프롬프트 말고도 문법 · 생성 프롬프트를 함께 돌려준다 — 이것들이 완성에 넘어가면 출력에
   * `<|im_start|>assistant` 가 붙는 버그가 그대로 돌아온다(`llama-engine.ts`).
   */
  const JINJA_RESULT = {
    type: 'jinja',
    prompt: 'PROMPT',
    generation_prompt: '<|im_start|>assistant\n',
    grammar: 'root ::= "x"',
    grammar_lazy: false,
    grammar_triggers: [],
    preserved_tokens: [],
    additional_stops: ['<|im_end|>'],
    chat_format: 2,
  };

  beforeEach(() => {
    completion.mockReset();
    stopCompletion.mockReset();
    release.mockClear();
    getFormattedChat.mockReset().mockResolvedValue(JINJA_RESULT);
    (initLlama as jest.Mock)
      .mockReset()
      .mockResolvedValue({ completion, getFormattedChat, stopCompletion, release });
  });

  const result = (text: string, extra: object = {}) => ({
    text,
    content: text,
    interrupted: false,
    tokens_evaluated: 2000,
    timings: {
      cache_n: 1900,
      prompt_n: 100,
      prompt_ms: 412.4,
      predicted_n: 12,
      predicted_ms: 290.6,
    },
    completion_probabilities: [
      { content: '{"', probs: [] },
      { content: 'i', probs: [] },
      { content: '":', probs: [] },
      {
        content: '0',
        probs: [
          { tok_str: '0', prob: 0.83 },
          { tok_str: '1', prob: 0.17 },
        ],
      },
    ],
    ...extra,
  });

  it('교사 템플릿 · 생각 끔으로 프롬프트를 먼저 만들고 스키마 문법으로 부른 뒤 판정과 시간을 돌려준다', async () => {
    completion.mockResolvedValue(result('{"i":0,"r":"no_travel"}'));
    const llama = new LlamaEngine(teacher, { modelPath: '/models/x.gguf' });
    const out = await llama.judge(request('너 숙제 얼마나 걸려?', 'travel.ask'));

    expect(initLlama).toHaveBeenCalledWith(
      expect.objectContaining({ model: '/models/x.gguf', n_ctx: 4096 }),
    );
    const [messages, template, options] = getFormattedChat.mock.calls[0];
    expect(messages[0]).toEqual({ role: 'system', content: TEACHER_SYSTEM });
    expect(template).toBeNull();
    // 프롬프트를 만들 때 스키마를 넘기면 jinja 문법이 다시 끼어든다(출력에 생성 프롬프트가 붙는다).
    expect(options).toEqual({ enable_thinking: false });
    const params = completion.mock.calls[0][0];
    expect(params.prompt).toBe('PROMPT');
    // 프롬프트 글자만 넘긴다 — 나머지 결과(문법 · 생성 프롬프트)가 끼면 네이티브가 그대로 쓴다.
    expect(Object.keys(params).sort()).toEqual(
      ['n_predict', 'n_probs', 'prompt', 'response_format', 'temperature'].sort(),
    );
    expect(params.response_format.type).toBe('json_schema');
    expect(params.temperature).toBe(0);
    expect(out).toEqual({
      raw: '{"i":0,"r":"no_travel"}',
      plan: { i: 0, r: 'no_travel' },
      reject: null,
      confidence: 0.83,
      timing: {
        prefillMs: 412,
        decodeMs: 291,
        promptTokens: 2000,
        cachedTokens: 1900,
        generatedTokens: 12,
      },
    });
  });

  it('학습한 모델은 판정 입력만 프롬프트로 만든다', async () => {
    completion.mockResolvedValue(result('{"i":0,"r":"no_travel"}'));
    const judged = await new LlamaEngine(spec, { modelPath: '/m' }).judge(
      request('너 숙제 얼마나 걸려?', 'travel.ask'),
    );
    expect(initLlama).toHaveBeenCalledWith(expect.objectContaining({ n_ctx: 2048 }));
    expect(getFormattedChat.mock.calls[0][0]).toEqual([
      { role: 'user', content: '[target] m7 peer: 너 숙제 얼마나 걸려?' },
    ]);
    expect(judged.plan).toEqual({ i: 0, r: 'no_travel' });
  });

  it('모델은 한 번만 올리고 호출은 차례로 돈다', async () => {
    let finishFirst: (v: unknown) => void = () => undefined;
    completion
      .mockImplementationOnce(() => new Promise((r) => (finishFirst = r)))
      .mockResolvedValueOnce(result('{"i":0,"r":"casual_chat"}'));
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    const a = llama.judge(request('a', 'sched.open'));
    const b = llama.judge(request('b', 'sched.open'));
    await new Promise((r) => setTimeout(r, 0));
    expect(completion).toHaveBeenCalledTimes(1);
    finishFirst(result('{"i":0,"r":"no_travel"}'));
    expect((await a).plan).toEqual({ i: 0, r: 'no_travel' });
    expect((await b).plan).toEqual({ i: 0, r: 'casual_chat' });
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('형식이 틀린 출력은 판정 없이 사유를 남긴다', async () => {
    completion.mockResolvedValue(result('{"i":1,"t":[]}'));
    const out = await new LlamaEngine(spec, { modelPath: '/m' }).judge(request('a', 'sched.open'));
    expect(out.plan).toBeNull();
    expect(out.reject).toBe('format:t');
  });

  it('취소하면 멈추고 JudgeAbortedError', async () => {
    const controller = new AbortController();
    completion.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(result('', { interrupted: true }));
    });
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    await expect(llama.judge(request('a', 'sched.open'), controller.signal)).rejects.toThrow(
      'judge aborted',
    );
    expect(stopCompletion).toHaveBeenCalled();
  });

  it('프롬프트를 만드는 사이 취소되면 완성을 시작하지 않는다', async () => {
    const controller = new AbortController();
    getFormattedChat.mockImplementation(async () => {
      controller.abort();
      return { type: 'jinja', prompt: 'PROMPT' };
    });
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    await expect(llama.judge(request('a', 'sched.open'), controller.signal)).rejects.toThrow(
      'judge aborted',
    );
    expect(completion).not.toHaveBeenCalled();
  });

  it('프롬프트를 만드는 사이 모델을 내리면 완성을 시작하지 않고 내린다', async () => {
    let formatted: (v: unknown) => void = () => undefined;
    getFormattedChat.mockImplementation(() => new Promise((r) => (formatted = r)));
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    const judging = llama.judge(request('a', 'sched.open'));
    await new Promise((r) => setTimeout(r, 0));
    const releasing = llama.release();
    formatted({ type: 'jinja', prompt: 'PROMPT' });
    await expect(judging).rejects.toThrow('judge aborted');
    await releasing;
    expect(completion).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('완성이 끝나면 취소 신호를 더 듣지 않는다', async () => {
    completion.mockResolvedValue(result('{"i":0,"r":"no_travel"}'));
    const controller = new AbortController();
    await new LlamaEngine(spec, { modelPath: '/m' }).judge(
      request('a', 'sched.open'),
      controller.signal,
    );
    controller.abort();
    expect(stopCompletion).not.toHaveBeenCalled();
  });

  describe.each<[string, () => unknown]>([
    ['undefined 를 돌려줄 때', () => undefined],
    ['거부될 때', () => Promise.reject(new Error('context gone'))],
    [
      '바로 던질 때',
      () => {
        throw new Error('context gone');
      },
    ],
  ])('stopCompletion 이 %s', (_name, stop) => {
    beforeEach(() => {
      stopCompletion.mockImplementation(stop);
    });

    it('release 는 모델을 끝까지 내린다', async () => {
      const llama = new LlamaEngine(spec, { modelPath: '/m' });
      await llama.warm();
      await expect(llama.release()).resolves.toBeUndefined();
      expect(stopCompletion).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('취소 처리도 끊기지 않는다', async () => {
      const controller = new AbortController();
      completion.mockImplementation(() => {
        controller.abort();
        return Promise.resolve(result('', { interrupted: true }));
      });
      const llama = new LlamaEngine(spec, { modelPath: '/m' });
      await expect(llama.judge(request('a', 'sched.open'), controller.signal)).rejects.toThrow(
        'judge aborted',
      );
      expect(stopCompletion).toHaveBeenCalledTimes(1);
    });
  });

  it('모델 올리기에 실패해도 다음 warm 에서 다시 시도한다', async () => {
    (initLlama as jest.Mock).mockRejectedValueOnce(new Error('oom'));
    const llama = new LlamaEngine(spec, { modelPath: '/m' });
    await expect(llama.warm()).rejects.toThrow('oom');
    await expect(llama.warm()).resolves.toBeUndefined();
    await llama.release();
    expect(release).toHaveBeenCalled();
  });

  it('interveneProbability — 숫자 토큰이 없으면 null', () => {
    expect(interveneProbability({ completion_probabilities: [] })).toBeNull();
  });
});
