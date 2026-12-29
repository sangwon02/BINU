import { norm } from '../executor/normalize';
import { RuleEngine, type Tag } from '../rules/rule-engine';

/**
 * 출발지 · 목적지를 밝힌 이동 질문 — ‘항공대에서 국민대까지 얼마나 걸려?’ · ‘전남대에서 광주송정역 가는 데 몇 분 걸려?’.
 *
 * 학생 모델은 ‘내가 그곳에 가는 이동’ 일 때만 이동 연계(app1)를 배웠다 — 맥락 없이 두 장소 사이를 묻는 말은 개입 안
 * 함으로 판정한다. 그래도 이런 질문에는 라임이가 ‘A에서 B까지 얼마나 걸리는지 알아볼까요?’ 라고 답하는 게 맞아서,
 * 규칙으로 직접 찾는다(규칙 대체 엔진의 이동 판정 · 모델이 이동 연계를 내지 않았을 때의 덮어쓰기 · 라임이 문구의 출발지).
 *
 * 조건: 이동 질문 태그(travel_q)가 있고, 장소 태그 뒤에 ‘에서 · 부터’ 가 붙은 출발지가 있고, 그 뒤에 다른 장소가 있다.
 * 목적지는 ‘까지 · 로 · 으로 · 가는 · 가려면 · 에 가’ 가 붙은 장소를 먼저, 없으면 출발지 다음 장소다. 겹친 장소 태그
 * (‘강남’ · ‘강남역’)는 가장 긴 것 하나만 본다.
 */
export interface ExplicitRoute {
  origin: string;
  destination: string;
  destinationStart: number;
  destinationEnd: number;
}

const ORIGIN_TAIL = /^\s*(?:에서|부터)/;
const DEST_TAIL = /^\s*(?:까지|으로|로|가는|가려면|에\s*가)/;

/** 겹친 장소 태그는 가장 긴 것 하나만 — 위치 순. */
function places(tags: Tag[]): Tag[] {
  const sorted = tags
    .filter((t) => t.kind === 'place')
    .sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const out: Tag[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && t.start < last.end) {
      if (t.end - t.start > last.end - last.start) out[out.length - 1] = t;
      continue;
    }
    out.push(t);
  }
  return out;
}

export function explicitRoute(text: string, tags: Tag[]): ExplicitRoute | null {
  if (!tags.some((t) => t.kind === 'travel_q')) return null;
  // ‘어제 강남역에서 홍대까지 1시간 걸렸어’ — 이미 다녀온 이동이다. 모델의 ‘개입 안 함’ 을 덮어쓰지 않는다.
  if (tags.some((t) => t.kind === 'past')) return null;
  const ps = places(tags);
  const oi = ps.findIndex((p) => ORIGIN_TAIL.test(text.slice(p.end)));
  if (oi < 0) return null;
  const origin = ps[oi];
  const rest = ps.slice(oi + 1);
  if (rest.length === 0) return null;
  const dest = rest.find((p) => DEST_TAIL.test(text.slice(p.end))) ?? rest[0];
  const originText = text.slice(origin.start, origin.end);
  const destText = text.slice(dest.start, dest.end);
  if (norm(originText) === norm(destText)) return null;
  return {
    origin: originText,
    destination: destText,
    destinationStart: dest.start,
    destinationEnd: dest.end,
  };
}

let engine: RuleEngine | null = null;

/** 원문만 있을 때 — 계약 규칙으로 태그를 달아 찾는다. */
export function routeOf(text: string): ExplicitRoute | null {
  engine ??= new RuleEngine();
  return explicitRoute(text, engine.tag(text));
}
