import type { App1Emission } from '../executor/apply-plan';

/**
 * app1(협력사 자율주행 버스 앱) 호출 출력 — 설계 v1.8 1 · 5절 `App1Output`.
 *
 * 1차 PoC 는 app1 을 열지 않고 이 값을 기기 안 기록(`logs` app1)에만 남긴다. 위치는 버스 화면을 붙일 때
 * 같이 켜므로 지금은 구하지 않는다(`origin: null`).
 */

export const APP1_SCHEMA = 'app1.v0';
/** 같은 방 · 같은 목적지의 문맥 출력은 30분 안에 다시 내지 않는다(초기값). */
export const CONTEXT_SKIP_MS = 30 * 60 * 1000;

export type OriginStatus = 'ok' | 'permission_off' | 'stale' | 'low_power';

export interface App1Output {
  app1_call: true;
  data: {
    schema: typeof APP1_SCHEMA;
    trigger: App1Emission['trigger'] | 'reminder';
    plan_id: string | null;
    event_id: string | null;
    destination: { text: string; source: string | null };
    arrive_by: string | null;
    origin: { lat: number; lng: number; accuracy_m: number; captured_at: string } | null;
    origin_status: OriginStatus;
  };
}

/** 기기 시간대 오프셋을 붙인 ISO 8601(‘2026-12-05T18:00:00+09:00’). */
export function isoWithOffset(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
  );
}

export function buildApp1Output(params: {
  trigger: App1Output['data']['trigger'];
  destination: string;
  sourceMessageId: string | null;
  planKey: string | null;
  eventId: string | null;
  arriveBy: number | null;
  lowPower?: boolean;
}): App1Output {
  return {
    app1_call: true,
    data: {
      schema: APP1_SCHEMA,
      trigger: params.trigger,
      plan_id: params.planKey,
      event_id: params.eventId,
      destination: { text: params.destination, source: params.sourceMessageId },
      arrive_by: params.arriveBy === null ? null : isoWithOffset(params.arriveBy),
      origin: null,
      origin_status: params.lowPower ? 'low_power' : 'permission_off',
    },
  };
}
