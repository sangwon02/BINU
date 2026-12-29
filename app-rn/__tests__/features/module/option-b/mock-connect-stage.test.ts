/**
 * mock 클라이언트의 연결 단계 신호 — 실모듈처럼 "새로 붙을 때만" 알린다.
 *
 * ⚠️ 회귀 방어 (2026-10-19): provider 는 mock 을 `autoConnect: true` 로 만들어 status 가
 * 처음부터 ready 다. 예전엔 status 로 "이미 붙어 있음" 을 판정해서, 설정의 mock 토글로
 * 붙을 때 단계가 하나도 안 나갔고 연결 시트가 연결 중 · 보안 확인 없이 연결됨만 띄웠다.
 */

import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';
import { CONNECT_STAGE, type ConnectStage } from '@/features/module/option-b/types';

function record(client: ReturnType<typeof createMockSecretModuleClient>): ConnectStage[] {
  const seen: ConnectStage[] = [];
  client.onConnectStage?.((stage) => seen.push(stage));
  return seen;
}

function makeClient() {
  return createMockSecretModuleClient({
    autoConnect: true,
    deterministic: true,
    seed: 's',
    selfUserId: 'alice',
  });
}

describe('mock · 연결 단계 신호', () => {
  it('autoConnect 로 만들어도 첫 connect() 는 linking → verifying 을 알린다', async () => {
    const m = makeClient();
    const seen = record(m);
    await m.connect();
    expect(seen).toEqual([CONNECT_STAGE.linking, CONNECT_STAGE.verifying]);
  });

  it('이미 붙어 있으면 조용하고, 끊긴 뒤 다시 붙으면 또 알린다', async () => {
    const m = makeClient();
    const seen = record(m);
    await m.connect();
    await m.connect();
    expect(seen).toHaveLength(2);

    m.disconnect();
    await m.connect();
    expect(seen).toEqual([
      CONNECT_STAGE.linking,
      CONNECT_STAGE.verifying,
      CONNECT_STAGE.linking,
      CONNECT_STAGE.verifying,
    ]);
  });

  it('등록 연결이 연 세션을 이어받는 connect() 는 조용하다', async () => {
    const m = makeClient();
    const seen = record(m);
    await m.connectForEnrollment('DBUFWA');
    await m.connect();
    expect(seen).toEqual([]);
  });
});
