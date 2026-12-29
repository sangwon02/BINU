import { RULES, type OpenSpec, type RouteSpec, type RulesSpec } from './rule-engine';

/**
 * 라우터 — 규칙 태그와 방별 기억으로 '멈춤 / AI 판정' 을 고른다(학습 쪽 `agent/router.py`).
 *
 * 표는 `rules.json` 의 `routes` 다. 위에서부터 처음 맞는 경로의 id 를 돌려주고, 없으면 null(멈춤 — 모델을
 * 깨우지 않는다). `all_of` 는 묶음마다 하나 이상의 종류가 있어야 하고, `plan` 은 진행 중 약속 상태,
 * `needs_place` 는 목적지로 쓸 장소(대상 · 직전 2개 메시지의 장소 태그나 기억의 장소)가 있어야 한다는 뜻이다.
 *
 * 에피소드 형식은 여는 표(`opens`)와 에피소드 안의 판정 종류(`episode.judge_kinds`)도 여기서 읽는다. `routes` 는
 * 고정 창과 같이 쓰므로 에피소드 경로(`ep.open`)는 표에 없고 코드가 정한다.
 */

/** 앞 줄의 종류 — 여는 표의 `prev_*` 조건용. `other` 는 대상과 보낸 사람이 다른 앞 줄만. */
export interface PrevKinds {
  every: ReadonlySet<string>;
  other: ReadonlySet<string>;
}

const NO_PREV: PrevKinds = { every: new Set(), other: new Set() };

const hasAny = (kinds: ReadonlySet<string>, list: readonly string[]) =>
  list.some((k) => kinds.has(k));

export class Router {
  private readonly routes: RouteSpec[];
  private readonly opens: OpenSpec[];
  private readonly judgeKinds: ReadonlySet<string>;

  constructor(spec: Pick<RulesSpec, 'routes' | 'opens' | 'episode'> = RULES) {
    this.routes = spec.routes;
    this.opens = spec.opens;
    this.judgeKinds = new Set(spec.episode.judge_kinds);
  }

  route(
    kinds: ReadonlySet<string>,
    planStatus: string | null,
    placeAvailable: boolean,
  ): string | null {
    for (const r of this.routes) {
      if ((r.all_of ?? []).some((group) => !hasAny(kinds, group))) continue;
      if (r.plan && !r.plan.includes(planStatus)) continue;
      if (r.needs_place && !placeAvailable) continue;
      return r.id;
    }
    return null;
  }

  /** 열린 에피소드 안 — 라우터 경로가 먼저이고, 없으면 판정 종류가 있을 때 `ep.open`, 그 밖은 null(쌓기만). */
  epRoute(
    kinds: ReadonlySet<string>,
    planStatus: string | null,
    placeAvailable: boolean,
  ): string | null {
    return (
      this.route(kinds, planStatus, placeAvailable) ??
      (hasAny(kinds, [...this.judgeKinds]) ? 'ep.open' : null)
    );
  }

  /** 열린 에피소드가 없을 때 이 메시지가 여는 방식(여는 표의 행), 없으면 null. 조건은 표의 열 순서대로 본다. */
  opener(
    route: string | null,
    kinds: ReadonlySet<string>,
    prev: PrevKinds = NO_PREV,
  ): OpenSpec | null {
    for (const o of this.opens) {
      if (o.routes && (route === null || !o.routes.includes(route))) continue;
      if ((o.all_of ?? []).some((group) => !hasAny(kinds, group))) continue;
      if (hasAny(kinds, o.none_of ?? [])) continue;
      if (o.prev_any && !hasAny(prev.every, o.prev_any)) continue;
      if (o.prev_other && !hasAny(prev.other, o.prev_other)) continue;
      if (hasAny(prev.every, o.prev_none ?? [])) continue;
      return o;
    }
    return null;
  }
}
