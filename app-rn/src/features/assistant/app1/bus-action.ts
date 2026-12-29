import type { App1Output } from './app1-output';

/**
 * 자율주행 버스 열기 — 라임이 카드의 ‘알아보기’와 약속 전 알림을 눌렀을 때 app1 출력을 넘기는 자리.
 *
 * 1차는 버스 화면이 없어 `RecordOnlyBusAction` 이 기기 안 기록(`logs` app1)에만 남긴다. 버스 화면을 붙일 때 이
 * 구현만 바꾼다(링크 방식이면 `Linking.openURL` + iOS `LSApplicationQueriesSchemes` · Android `<queries>`).
 * 결과의 `connected` 가 false 면 라임이가 “버스 연결은 준비 중이에요” 라고 말한다.
 */

export interface BusActionContext {
  from: 'card' | 'reminder';
  roomId: string;
}

export interface BusActionResult {
  /** 버스 화면을 실제로 열었나. */
  connected: boolean;
}

export interface BusAction {
  open(output: App1Output, ctx: BusActionContext): Promise<BusActionResult>;
}

export class RecordOnlyBusAction implements BusAction {
  constructor(
    private readonly record: (output: App1Output, ctx: BusActionContext) => Promise<void>,
  ) {}

  async open(output: App1Output, ctx: BusActionContext): Promise<BusActionResult> {
    await this.record(output, ctx);
    return { connected: false };
  }
}
