import type { ChibiLook, SceneId, SceneLook } from './scene-frame';

export type InteractionKind =
  | 'wave'
  | 'think'
  | 'cheer'
  | 'pat'
  | 'call'
  | 'thanks'
  | 'sleep'
  | 'what'
  | 'love'
  | 'fight'
  | 'miss'
  | 'food'
  | 'bday'
  | 'laugh'
  | 'ok';

export interface InteractionMatch {
  readonly kind: InteractionKind;
  readonly start: number;
  readonly end: number;
}

export interface InteractionRow {
  readonly messageId: string;
  readonly senderId: string;
  readonly timestamp: number;
  readonly text: string | null;
  readonly hidden?: boolean;
  readonly failed?: boolean;
}

export interface InteractionGuards {
  readonly enabled: boolean;
  readonly viewing: boolean;
  readonly searching: boolean;
  readonly tapToReveal: boolean;
  readonly limeBusy: boolean;
  readonly nearBottom: boolean;
  readonly selfId: string;
}

export interface InteractionEvent {
  readonly kind: InteractionKind;
  readonly messageId: string;
  readonly senderId: string;
  readonly ids: readonly string[];
  readonly match: InteractionMatch;
}

function firstMatch(
  text: string,
  words: readonly string[],
  kind: InteractionKind,
  allowed: (start: number, end: number, word: string) => boolean,
): InteractionMatch | null {
  let first: InteractionMatch | null = null;
  for (const word of words) {
    let start = text.indexOf(word);
    while (start >= 0) {
      const end = start + word.length;
      if (allowed(start, end, word) && (first === null || start < first.start)) {
        first = { kind, start, end };
        break;
      }
      start = text.indexOf(word, end);
    }
  }
  return first;
}

// 분석용 본문만 받는다. 인용문과 숨긴 글은 호출하는 쪽에서 먼저 빼야 한다.
export function matchInteraction(text: string | null): InteractionMatch | null {
  if (text === null || text.length === 0 || [...text].length > 40) return null;
  const question = /[?？]/.test(text);
  // 2026-11-13 — 메시지 전체가 ㅋ 5개 이상 · ㅇㅋ · 오케이 · 좋아(요)일 때만(너무 자주 쓰는 말이라).
  const whole = text.trim();
  const laugh = /^(ㅋ{5,})[\p{P}~～ㅎ]*$/u.exec(whole);
  if (laugh)
    return {
      kind: 'laugh',
      start: text.indexOf(laugh[1]),
      end: text.indexOf(laugh[1]) + laugh[1].length,
    };
  const ok = /^((?:ㅇㅋ)+|오케이|오키|오키도키|ok|okay|좋아요|좋아)[\p{P}~～]*$/iu.exec(whole);
  if (ok)
    return { kind: 'ok', start: text.indexOf(ok[1]), end: text.indexOf(ok[1]) + ok[1].length };

  // 생일 축하 (2026-11-13) — 그냥 축하보다 먼저 고른다.
  const bday = firstMatch(
    text,
    [
      '생일 축하',
      '생일축하',
      '생축',
      'HBD',
      'hbd',
      '해피버스데이',
      '해피 버스데이',
      'happy birthday',
      'Happy birthday',
    ],
    'bday',
    () => true,
  );
  if (bday) return bday;

  if (!question) {
    const cheer = firstMatch(
      text,
      ['합격', '축하', 'ㅊㅋ', '추카'],
      'cheer',
      (start, end, word) => {
        if (word === '합격' && /[불미탈]$/.test(text.slice(0, start).trimEnd())) return false;
        const tail = text.slice(end).trimStart();
        if (word === '합격')
          return !/^(?:(?:이|은|을|도)\s*)?(?:못|안|실패|취소|여부|발표|할까)/.test(tail);
        return !/^(?:(?:는|를|도)\s*)?안/.test(tail);
      },
    );
    if (cheer) return cheer;

    const pat = firstMatch(text, ['힘들', '피곤', '지쳐', '지쳤', '지친'], 'pat', (start, end) => {
      if (/안$/.test(text.slice(0, start).trimEnd())) return false;
      return !/^\s*(?:하)?\s*(?:지\s*않|게)/.test(text.slice(end));
    });
    if (pat) return pat;
  }

  const think = firstMatch(text, ['고민'], 'think', (_start, end) => {
    const tail = text.slice(end);
    if (tail.startsWith('정')) return false;
    return !/^\s*(?:거리\s*)?(?:(?:이|은)\s*)?(?:없|끝|해결|안)/.test(tail);
  });
  if (think) return think;

  // 잘자 (2026-11-13) — 잘 자랐다 · 잘 자라(키우기)는 아니다.
  const sleep = firstMatch(
    text,
    ['잘자', '잘 자', '굿밤', '굿나잇', '굿나이트', '좋은 꿈', '좋은꿈'],
    'sleep',
    (_start, end, word) => !(word.startsWith('잘') && /^[라랐랑]/.test(text.slice(end))),
  );
  if (sleep) return sleep;

  // 보고 싶어 (2026-11-13) — 영화 · 드라마처럼 볼거리를 말하면 아니다.
  if (!/(영화|드라마|공연|전시|경기|이거|그거|저거|사진|영상)/.test(text)) {
    const miss = firstMatch(
      text,
      ['보고 싶어', '보고싶어', '보고 싶다', '보고싶다', '보고싶당', '보고 싶당', '보고파'],
      'miss',
      (start) => !/안$/.test(text.slice(0, start).trimEnd()),
    );
    if (miss) return miss;
  }

  // 사랑해 · 하트 (2026-11-13)
  const love = firstMatch(
    text,
    ['사랑해', '사랑합니다', '사랑행', 'ㅅㄹㅎ', '♥', '❤', '💕', '💖', '💗', '😍'],
    'love',
    () => true,
  );
  if (love) return love;

  // 화이팅 · 힘내 (2026-11-13)
  const fight = firstMatch(
    text,
    ['화이팅', '파이팅', '홧팅', '힘내', 'fighting'],
    'fight',
    () => true,
  );
  if (fight) return fight;

  // 배고파 · 밥 (2026-11-13) — 배고프지 않아 · 안 배고파는 아니다.
  const food = firstMatch(
    text,
    [
      '배고파',
      '배고프',
      '배고픔',
      '밥 먹자',
      '밥먹자',
      '밥 먹었',
      '밥먹었',
      '밥 먹으러',
      '밥먹으러',
      '점심 먹자',
      '저녁 먹자',
      '맛있겠다',
      '냠냠',
    ],
    'food',
    (start, end) =>
      !/안$/.test(text.slice(0, start).trimEnd()) && !/^\s*지\s*않/.test(text.slice(end)),
  );
  if (food) return food;

  // 감사 · 고마워 (2026-11-10) — 인사 몸짓에 THANKS! 말풍선. 감사원 · 감사관(감사 기관)은 아니다.
  // ㄱㅅ · ㄳ · 땡큐 (2026-11-13).
  const thanks = firstMatch(
    text,
    ['감사', '고마워', '고맙', 'ㄱㅅ', 'ㄳ', '땡큐', '땡스', '생큐'],
    'thanks',
    (_start, end, word) => {
      if (word === '감사') return !/^(?:원|관|팀|실|보고|위원)/.test(text.slice(end));
      return !/^\s*(?:지\s*않|긴\s*뭐)/.test(text.slice(end));
    },
  );
  if (thanks) return thanks;

  // 뭐해? (2026-11-13) — 뭐해야(할 일) · 뭐해도는 아니다.
  const what = firstMatch(
    text,
    ['뭐해', '뭐 해', '머해', '모해', '뭐함', '뭐하니', '뭐하고 있', '뭐하는 중'],
    'what',
    (_start, end) => !/^[야도]/.test(text.slice(end)),
  );
  if (what) return what;

  const wave = firstMatch(text, ['안녕'], 'wave', (start, end) => {
    return (start === 0 || /\s/.test(text[start - 1])) && text[end] !== '히';
  });
  if (wave) return wave;
  // ㅎㅇ · 하이 · 반가워 (2026-11-13) — 하이라이트 · 하이볼처럼 이어지는 말은 아니다.
  const hi = firstMatch(text, ['ㅎㅇ', '하이', '반가워', '반갑'], 'wave', (start, end, word) => {
    if (word !== '하이') return true;
    const before = start === 0 || /[\s\p{P}]/u.test(text[start - 1]);
    const after = end === text.length || /[\s\p{P}~～ㅎ요]/u.test(text[end]);
    return before && after;
  });
  if (hi) return hi;

  const call = text.trim();
  if (!/^야아*[\p{P}~～]*$/u.test(call)) return null;
  const start = text.length - text.trimStart().length;
  const letters = /^야아*/.exec(call)![0];
  return { kind: 'call', start, end: start + letters.length };
}

function mayPlay(guards: InteractionGuards): boolean {
  return (
    guards.enabled &&
    guards.viewing &&
    !guards.searching &&
    !guards.tapToReveal &&
    !guards.limeBusy &&
    guards.selfId.trim().length > 0
  );
}

function sameSender(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function callRows(
  rows: readonly InteractionRow[],
  consumed: ReadonlySet<string>,
): readonly InteractionRow[] | null {
  const three = rows.slice(0, 3);
  if (three.length !== 3) return null;
  if (
    three.some(
      (row) =>
        row.hidden ||
        row.failed ||
        consumed.has(row.messageId) ||
        !sameSender(row.senderId, three[0].senderId) ||
        !Number.isFinite(row.timestamp) ||
        matchInteraction(row.text)?.kind !== 'call',
    )
  )
    return null;
  if (new Set(three.map((row) => row.messageId)).size !== 3) return null;
  const timestamps = three.map((row) => row.timestamp);
  return Math.max(...timestamps) - Math.min(...timestamps) <= 5_000 ? three : null;
}

/** 방별로 유지하며, 입장할 때 첫 목록을 기준점으로 삼는다. 평문은 보관하지 않는다. */
export class InteractionDirector {
  private baselineTimestamp: number | null = null;
  /** 이번에 방에 들어올 때 기기에 남아 있던 "마지막으로 본 시각" — 그 뒤 글은 30초가 지나도 새 글이다. */
  private entrySeenUntil: number | null = null;
  private readonly seen = new Set<string>();
  private readonly consumedCalls = new Set<string>();

  resetBaseline(): void {
    this.baselineTimestamp = null;
  }

  observe(
    rows: readonly InteractionRow[],
    guards: InteractionGuards,
    now: number,
  ): InteractionEvent | null {
    if (rows.length === 0) return null;
    // 최신 행 뒤에 끼어든 새 글도 찾되, 기존 목록 아래에 붙은 과거 쪽은 제외한다.
    const lastKnownIndex = rows.reduce(
      (last, row, index) => (this.seen.has(row.messageId) ? index : last),
      -1,
    );
    const newest = rows.find(
      (row, index) =>
        !this.seen.has(row.messageId) && (lastKnownIndex < 0 || index < lastKnownIndex),
    );
    for (const row of rows) this.seen.add(row.messageId);
    const calls = callRows(rows, this.consumedCalls);
    // 버린 호출도 소비해야 네 번째 글이나 가드 해제 때 밀려 나오지 않는다.
    if (calls) for (const row of calls) this.consumedCalls.add(row.messageId);

    if (this.baselineTimestamp === null) {
      const timestamps = rows.map((row) => row.timestamp).filter(Number.isFinite);
      if (timestamps.length > 0) this.baselineTimestamp = Math.min(...timestamps);
      return null;
    }
    if (!newest || !Number.isFinite(newest.timestamp) || newest.timestamp < this.baselineTimestamp)
      return null;

    const match = newest.hidden || newest.failed ? null : matchInteraction(newest.text);
    const immediateCall = match?.kind === 'call' && /[!！]/.test(newest.text ?? '');
    // 단독 호출도 소비해 뒤의 세 행 호출에 다시 쓰이지 않게 한다.
    if (immediateCall) this.consumedCalls.add(newest.messageId);
    if (
      !match ||
      (match.kind === 'call' &&
        !immediateCall &&
        !calls?.some((row) => row.messageId === newest.messageId)) ||
      !mayPlay(guards) ||
      !Number.isFinite(now) ||
      (Math.abs(now - newest.timestamp) > 30_000 &&
        !(this.entrySeenUntil !== null && newest.timestamp > this.entrySeenUntil)) ||
      (!sameSender(newest.senderId, guards.selfId) && !guards.nearBottom)
    )
      return null;

    return {
      kind: match.kind,
      messageId: newest.messageId,
      senderId: newest.senderId,
      ids: match.kind === 'call' && calls ? calls.map((row) => row.messageId) : [newest.messageId],
      match,
    };
  }

  /**
   * 방에 들어왔다(다른 화면 · 백그라운드에 있다 돌아온 것 포함, 2026-11-12). 마지막으로 본 시각
   * `seenUntil` 뒤에 상대가 보낸 인터랙션 글 중 **맨 마지막 것만** 재생하고(`event`), 나머지는 눌러서
   * 다시 볼 수 있게 돌려준다(`extra`). `seenUntil` 이 null(이 방을 처음 본다)이면 고르지 않는다.
   * 이번 목록은 모두 본 것으로 적어 다음 `observe` 에서 다시 나오지 않는다.
   *
   * shortcut: 세 줄 호출은 들어올 때 고르지 않는다('야!' 같은 단독 호출은 고른다) — 필요하면 그때 넣는다.
   */
  enter(
    rows: readonly InteractionRow[],
    guards: InteractionGuards,
    seenUntil: number | null,
  ): { event: InteractionEvent | null; extra: InteractionEvent[] } {
    for (const row of rows) this.seen.add(row.messageId);
    const calls = callRows(rows, this.consumedCalls);
    if (calls) for (const row of calls) this.consumedCalls.add(row.messageId);
    const timestamps = rows.map((row) => row.timestamp).filter(Number.isFinite);
    // 기록이 없으면(빈 방) 기준점을 맨 앞으로 — 다음에 오는 글은 모두 새 글이다.
    this.baselineTimestamp = timestamps.length > 0 ? Math.min(...timestamps) : -Infinity;
    this.entrySeenUntil = seenUntil;
    if (seenUntil === null) return { event: null, extra: [] };

    const found: InteractionEvent[] = [];
    for (const row of rows) {
      if (!Number.isFinite(row.timestamp) || row.timestamp <= seenUntil) continue;
      if (row.hidden || row.failed || sameSender(row.senderId, guards.selfId)) continue;
      const match = matchInteraction(row.text);
      if (!match) continue;
      if (match.kind === 'call') {
        if (!/[!！]/.test(row.text ?? '')) continue;
        this.consumedCalls.add(row.messageId);
      }
      found.push({
        kind: match.kind,
        messageId: row.messageId,
        senderId: row.senderId,
        ids: [row.messageId],
        match,
      });
    }
    // rows 는 최신이 앞이다.
    const [newest, ...rest] = found;
    if (!newest) return { event: null, extra: [] };
    if (!mayPlay(guards) || !guards.nearBottom) return { event: null, extra: found };
    return { event: newest, extra: rest };
  }

  replay(guards: InteractionGuards): boolean {
    // 직접 누른 재생은 글의 나이와 읽던 위치를 따지지 않는다.
    return mayPlay(guards);
  }
}

export function sceneRoles(
  kind: InteractionKind,
  authorIsMe: boolean,
  myLook: ChibiLook,
  peerLook: ChibiLook,
): { sceneId: SceneId; look: SceneLook } {
  if (kind === 'call') {
    return authorIsMe
      ? { sceneId: 'callOut', look: { a: peerLook, b: myLook } }
      : { sceneId: 'callIn', look: { a: myLook, b: peerLook } };
  }
  if (kind === 'pat' && authorIsMe) return { sceneId: 'pat', look: { a: myLook, b: peerLook } };
  return { sceneId: kind, look: { a: peerLook, b: myLook } };
}

/** 잠깐 하는 인사는 phase가 home이어도 말풍선이 떠 있다. */
export function limeBlocksMotion(
  api: { phase: string; say?: string | null; toast?: string | null; modelOffer?: boolean } | null,
): boolean {
  return (
    api !== null &&
    (api.phase === 'alert' ||
      api.phase === 'say' ||
      api.phase === 'present' ||
      api.say != null ||
      api.toast != null ||
      api.modelOffer === true)
  );
}
