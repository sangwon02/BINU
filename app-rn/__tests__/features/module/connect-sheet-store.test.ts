import { SHEET_OPEN_MS } from '@/components/use-sheet-entrance';
import {
  ATTACHED_AUTO_CLOSE_MS,
  CONNECT_SHEET_MIN_DWELL_MS,
  DETACHED_AUTO_CLOSE_MS,
  useConnectSheetStore,
} from '@/features/module/connect-sheet-store';
import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import type { ConnectStage } from '@/features/module/option-b/types';

/**
 * 연결 시트가 무엇을 언제 보여 주는가.
 *
 * 지키는 것:
 *  - 한 프레임에 몰려 온 단계 신호도 하나씩, 최소 노출 시간을 지켜 보인다 (Codex P1)
 *  - 실패 · Hide 뒤 자동 재시도는 진행 시트를 다시 열지 않는다 (2026-08-31 회귀 방어)
 *  - 해제는 기다리던 연결됨보다 앞선다
 */

const sheet = () => useConnectSheetStore.getState();
const kind = () => sheet().sheet?.kind ?? null;
const visible = () => sheet().sheet?.visible ?? false;
/** 해제 안내가 붙잡혀 있는 시간 — 올라오는 동안 + 0.5초 (QA 2026-10-17). */
const DETACHED_HOLD = SHEET_OPEN_MS + DETACHED_AUTO_CLOSE_MS;

beforeEach(() => {
  jest.useFakeTimers();
  sheet().resetForSession();
});

afterEach(() => {
  sheet().resetForSession();
  jest.useRealTimers();
});

describe('connect-sheet-store', () => {
  it('한 프레임에 몰린 linking → verifying → 성공도 단계마다 차례로 보인다', () => {
    sheet().stage('linking');
    sheet().stage('verifying');
    sheet().succeeded();
    const id = sheet().sheet?.id;

    expect(kind()).toBe('connecting');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting - 1);
    expect(kind()).toBe('connecting');
    jest.advanceTimersByTime(1);
    expect(kind()).toBe('verifying');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.verifying - 1);
    expect(kind()).toBe('verifying');
    jest.advanceTimersByTime(1);
    expect(kind()).toBe('attached');

    // 브릿지가 뒤늦게 옮겨 오는 READY 경계는 이미 처리했다 — 같은 시트 그대로.
    sheet().statusEdge('attached');
    expect(sheet().sheet).toEqual({ kind: 'attached', id, visible: true });
  });

  it('느린 연결은 실제 시간만큼 머물고, 다음 단계는 곧바로 넘어간다', () => {
    sheet().stage('linking');
    jest.advanceTimersByTime(3000);
    expect(kind()).toBe('connecting');

    sheet().stage('verifying');
    expect(kind()).toBe('verifying');

    sheet().succeeded();
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.verifying);
    expect(kind()).toBe('attached');
  });

  it('번호 힌트가 없어 verifying 부터 오면 거기서 연다', () => {
    sheet().stage('verifying');
    expect(kind()).toBe('verifying');
  });

  it('회차 안의 linking(후보 교체)은 보이는 단계를 되돌리지 않는다', () => {
    sheet().stage('linking');
    sheet().stage('verifying');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting);
    expect(kind()).toBe('verifying');

    sheet().stage('linking');
    jest.advanceTimersByTime(5000);
    expect(kind()).toBe('verifying');
  });

  it('Hide 하면 그 회차가 성공해도 연결됨 시트는 뜨지 않는다', () => {
    sheet().stage('linking');
    const id = sheet().sheet!.id;
    sheet().close(id);
    sheet().exited(id);
    expect(sheet().sheet).toBeNull();

    sheet().stage('verifying');
    sheet().succeeded();
    sheet().statusEdge('attached');
    jest.advanceTimersByTime(5000);
    expect(sheet().sheet).toBeNull();
  });

  it('성공을 받은 뒤 Hide 해도 READY 경계가 연결됨을 다시 열지 않는다', () => {
    sheet().stage('linking');
    sheet().succeeded(); // 연결됨은 최소 노출을 기다리는 중
    sheet().close(sheet().sheet!.id);
    sheet().statusEdge('attached');
    expect(visible()).toBe(false);
  });

  it('실패하면 조용히 닫고, 자동 재시도는 진행 시트를 다시 열지 않는다', () => {
    sheet().stage('linking');
    const id = sheet().sheet!.id;
    sheet().failed();
    expect(visible()).toBe(false);
    sheet().exited(id);

    // 백오프 재시도가 다시 모듈을 잡아도 진행 시트는 없다 (2026-08-31).
    sheet().stage('linking');
    sheet().stage('verifying');
    jest.advanceTimersByTime(5000);
    expect(sheet().sheet).toBeNull();

    // 결국 붙으면 연결됨은 알린다.
    sheet().succeeded();
    sheet().statusEdge('attached');
    expect(kind()).toBe('attached');
  });

  it('실제로 떨어졌다 붙으면 해제 안내를 이어받아 다시 진행을 보여 준다', () => {
    sheet().stage('linking');
    sheet().succeeded();
    jest.advanceTimersByTime(5000);
    sheet().statusEdge('attached');

    sheet().statusEdge('detached');
    const id = sheet().sheet!.id;
    expect(kind()).toBe('detached');

    // 해제 안내가 제 시간(올라오는 동안 + 0.5초)을 채운 뒤 같은 시트에서 진행으로 이어진다.
    sheet().stage('linking');
    expect(kind()).toBe('detached');
    jest.advanceTimersByTime(DETACHED_HOLD);
    expect(sheet().sheet).toEqual({ kind: 'connecting', id, visible: true });
    // 진행 단계의 최소 노출은 보이기 시작한 때부터 센다.
    sheet().stage('verifying');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting - 1);
    expect(kind()).toBe('connecting');
    jest.advanceTimersByTime(1);
    expect(kind()).toBe('verifying');
  });

  it('해제 안내는 다 올라오고 0.5초 뒤 스스로 내려간다 (QA 2026-10-17)', () => {
    sheet().statusEdge('detached');
    jest.advanceTimersByTime(DETACHED_HOLD - 1);
    expect(visible()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(visible()).toBe(false);
  });

  it('해제 안내를 붙잡는 동안 READY 가 오면 0.5초를 채운 뒤 연결됨으로 바뀐다', () => {
    sheet().statusEdge('detached');
    const id = sheet().sheet!.id;
    sheet().statusEdge('attached');
    expect(kind()).toBe('detached');
    jest.advanceTimersByTime(DETACHED_HOLD);
    expect(sheet().sheet).toEqual({ kind: 'attached', id, visible: true });
  });

  it('해제 안내를 사용자가 닫으면 기다리던 연결됨도 버린다', () => {
    sheet().statusEdge('detached');
    const id = sheet().sheet!.id;
    sheet().statusEdge('attached');
    sheet().close(id);
    sheet().exited(id);
    jest.advanceTimersByTime(DETACHED_HOLD);
    expect(sheet().sheet).toBeNull();
  });

  it('진행 단계에서 해제 안내로 되돌아가도 0.5초 뒤 스스로 내려간다', () => {
    sheet().statusEdge('detached');
    sheet().stage('linking');
    jest.advanceTimersByTime(DETACHED_HOLD);
    expect(kind()).toBe('connecting');

    sheet().failed();
    expect(kind()).toBe('detached');
    jest.advanceTimersByTime(DETACHED_HOLD);
    expect(visible()).toBe(false);
  });

  it('해제 안내를 이어받은 회차가 실패하면 해제 안내로 돌아간다', () => {
    sheet().statusEdge('detached');
    sheet().stage('linking');
    sheet().failed();
    expect(kind()).toBe('detached');
    expect(visible()).toBe(true);
  });

  it('해제는 기다리던 연결됨보다 앞선다', () => {
    sheet().stage('linking');
    sheet().stage('verifying');
    sheet().succeeded();
    sheet().statusEdge('attached'); // 삼킴

    sheet().statusEdge('detached');
    expect(kind()).toBe('detached');
    jest.advanceTimersByTime(5000);
    // 연결됨은 끝내 안 뜬다 — 해제 안내가 0.5초 뒤 스스로 내려갈 뿐이다.
    expect(kind()).toBe('detached');
    expect(visible()).toBe(false);
  });

  it('진행 시트 없이 붙은 연결(등록 화면 등)은 READY 경계가 연결됨을 연다', () => {
    sheet().statusEdge('attached');
    expect(kind()).toBe('attached');
  });

  it('등록 화면 진입은 진행 시트만 거둔다', () => {
    sheet().stage('linking');
    sheet().cancelProgress();
    expect(visible()).toBe(false);

    sheet().statusEdge('detached');
    sheet().cancelProgress();
    expect(kind()).toBe('detached');
    expect(visible()).toBe(true);
  });

  it('멈춘 동안(로그아웃) 온 신호는 모두 버리고, 다시 그릴 때 처음 상태로 시작한다', () => {
    sheet().stage('linking');
    sheet().setSuspended(true);
    expect(sheet().sheet).toBeNull();

    sheet().stage('verifying');
    sheet().succeeded();
    sheet().statusEdge('detached');
    jest.advanceTimersByTime(5000);
    expect(sheet().sheet).toBeNull();

    sheet().setSuspended(false);
    sheet().stage('linking');
    expect(kind()).toBe('connecting');
  });
});

/** connect() 를 손으로 끝내는 가짜 클라이언트 — bootstrap 이 부르는 것만 있다. */
function fakeClient() {
  const handlers = new Set<(stage: ConnectStage) => void>();
  const finish: { resolve: () => void; reject: (e: Error) => void } = {
    resolve: () => undefined,
    reject: () => undefined,
  };
  const client = {
    connect: jest.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish.resolve = resolve;
          finish.reject = reject;
        }),
    ),
    status: () => 'ready',
    getKSeal: jest.fn(async () => ({ bytes: new Uint8Array(32).fill(1) })),
    onConnectStage(handler: (stage: ConnectStage) => void) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  } as unknown as SecretModuleClient;
  return {
    client,
    emit: (stage: ConnectStage) => handlers.forEach((h) => h(stage)),
    listeners: () => handlers.size,
    finish,
  };
}

describe('runBootstrap → 연결 시트', () => {
  beforeEach(() => {
    useSecretModuleStore.setState({
      client: null,
      phase: 'idle',
      error: null,
      errorKind: null,
      enrollmentFlowActive: false,
    });
  });

  it('이번 실행의 단계와 완료를 넘기고, 끝나면 구독을 푼다', async () => {
    const f = fakeClient();
    useSecretModuleStore.getState().setClient(f.client);
    const run = useSecretModuleStore.getState().runBootstrap();

    f.emit('linking');
    expect(kind()).toBe('connecting');
    f.emit('verifying');
    f.finish.resolve();
    await run;

    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting);
    expect(kind()).toBe('verifying');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.verifying);
    expect(kind()).toBe('attached');
    expect(f.listeners()).toBe(0);
  });

  it('실패하면 진행 시트를 거둔다', async () => {
    const f = fakeClient();
    useSecretModuleStore.getState().setClient(f.client);
    const run = useSecretModuleStore
      .getState()
      .runBootstrap()
      .catch(() => undefined);

    f.emit('linking');
    f.finish.reject(new Error('link lost'));
    await run;
    expect(visible()).toBe(false);
  });

  it('갈아끼운 클라이언트의 늦은 신호는 무시한다', async () => {
    const old = fakeClient();
    useSecretModuleStore.getState().setClient(old.client);
    void useSecretModuleStore
      .getState()
      .runBootstrap()
      .catch(() => undefined);

    useSecretModuleStore.getState().setClient(fakeClient().client);
    old.emit('linking');
    expect(sheet().sheet).toBeNull();
  });

  it('등록 화면이 켜져 있는 동안은 넘기지 않는다', async () => {
    const f = fakeClient();
    useSecretModuleStore.getState().setClient(f.client);
    const run = useSecretModuleStore.getState().runBootstrap();
    useSecretModuleStore.getState().setEnrollmentFlowActive(true);

    f.emit('linking');
    expect(sheet().sheet).toBeNull();

    f.finish.resolve();
    await run;
  });

  it('무효가 된 앞 실행이 늦게 실패해도 뒤 실행의 ready 를 덮지 않는다', async () => {
    const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
    const client = {
      connect: jest.fn(
        () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
      ),
      status: () => 'ready',
      getKSeal: jest.fn(async () => ({ bytes: new Uint8Array(32).fill(1) })),
    } as unknown as SecretModuleClient;
    useSecretModuleStore.getState().setClient(client);
    const runA = useSecretModuleStore
      .getState()
      .runBootstrap()
      .catch(() => undefined);
    // 세션이 끊겨 훅이 새로 부트스트랩한다.
    useSecretModuleStore.getState().markDisconnected();
    const runB = useSecretModuleStore.getState().runBootstrap();
    pending[1].resolve();
    await runB;
    expect(useSecretModuleStore.getState().phase).toBe('ready');

    pending[0].reject(new Error('stale link'));
    await runA;
    expect(useSecretModuleStore.getState().phase).toBe('ready');
    expect(useSecretModuleStore.getState().searchFailures).toBe(0);
  });

  it('성공 직후 READY 가 옮겨지기 전에 끊기면 기다리던 연결됨을 버리고, 다음 READY 는 삼키지 않는다', async () => {
    const f = fakeClient();
    useSecretModuleStore.getState().setClient(f.client);
    const run = useSecretModuleStore.getState().runBootstrap();
    f.emit('linking');
    f.finish.resolve();
    await run; // 성공 — 연결됨은 최소 노출을 기다리는 중
    useSecretModuleStore.getState().markDisconnected();
    expect(visible()).toBe(false);
    jest.advanceTimersByTime(5000);
    expect(visible()).toBe(false);

    // 나중에 진짜로 붙었을 때의 READY 경계는 연결됨을 연다.
    sheet().statusEdge('attached');
    expect(kind()).toBe('attached');
    expect(visible()).toBe(true);
  });

  it('설정의 mock 토글 — 처음부터 ready 인 mock 도 연결 중 → 보안 확인 → 연결됨을 보여 준다', async () => {
    // 토글 직전 READY → off 경계가 연 해제 안내는 교체(`swapModuleClient`)가 거둔다.
    sheet().statusEdge('detached');
    sheet().resetForSession();

    const mock = createMockSecretModuleClient({
      autoConnect: true,
      deterministic: true,
      seed: 's',
      selfUserId: 'alice',
    });
    jest
      .spyOn(mock, 'getKSeal')
      .mockResolvedValue({ bytes: new Uint8Array(32).fill(1) } as Awaited<
        ReturnType<SecretModuleClient['getKSeal']>
      >);
    useSecretModuleStore.getState().setClient(mock);
    await useSecretModuleStore.getState().runBootstrap();

    expect(kind()).toBe('connecting');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.connecting);
    expect(kind()).toBe('verifying');
    jest.advanceTimersByTime(CONNECT_SHEET_MIN_DWELL_MS.verifying);
    expect(kind()).toBe('attached');

    // 브릿지가 뒤늦게 옮겨 오는 READY 경계는 이미 처리했다.
    const id = sheet().sheet?.id;
    sheet().statusEdge('attached');
    expect(sheet().sheet).toEqual({ kind: 'attached', id, visible: true });
  });
});

/**
 * 2026-10-20 사용자 지시 — "모듈 연결됐는 모달창이 자동 2초뒤에 닫히도록". 연결됨이 보인 뒤
 * 2초(새로 올라온 시트면 올라오는 시간을 더해)가 지나면 스스로 내려간다.
 */
describe('연결됨 시트 자동 닫힘 (2초)', () => {
  it('진행 시트가 연결됨으로 바뀐 뒤 2초 지나면 내려간다', () => {
    sheet().stage('linking');
    sheet().stage('verifying');
    sheet().succeeded();
    jest.advanceTimersByTime(
      CONNECT_SHEET_MIN_DWELL_MS.connecting + CONNECT_SHEET_MIN_DWELL_MS.verifying,
    );
    expect(kind()).toBe('attached');

    jest.advanceTimersByTime(ATTACHED_AUTO_CLOSE_MS - 1);
    expect(visible()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(visible()).toBe(false);
  });

  it('진행 시트 없이 바로 뜬 연결됨은 다 올라온 뒤 2초를 센다', () => {
    sheet().statusEdge('attached');
    expect(kind()).toBe('attached');

    jest.advanceTimersByTime(SHEET_OPEN_MS + ATTACHED_AUTO_CLOSE_MS - 1);
    expect(visible()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(visible()).toBe(false);
  });

  it('Confirm 으로 먼저 닫으면 그대로 닫혀 있고, 다음 연결됨은 제 시간을 다시 센다', () => {
    sheet().statusEdge('attached');
    const first = sheet().sheet!.id;
    jest.advanceTimersByTime(500);
    sheet().close(first);
    sheet().exited(first);
    expect(sheet().sheet).toBeNull();

    jest.advanceTimersByTime(5000);
    sheet().statusEdge('detached');
    jest.advanceTimersByTime(DETACHED_HOLD);
    sheet().exited(first);
    sheet().statusEdge('attached');
    const second = sheet().sheet!.id;
    expect(kind()).toBe('attached');
    jest.advanceTimersByTime(SHEET_OPEN_MS + ATTACHED_AUTO_CLOSE_MS - 1);
    expect(sheet().sheet?.id).toBe(second);
    expect(visible()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(visible()).toBe(false);
  });

  it('연결됨이 떠 있는 사이 떨어지면 해제 안내로 바뀌고, 연결됨 타이머가 그 안내를 닫지 않는다', () => {
    sheet().statusEdge('attached');
    jest.advanceTimersByTime(SHEET_OPEN_MS + 1000);
    sheet().statusEdge('detached');
    expect(kind()).toBe('detached');

    // 해제 안내는 제 규칙(올라온 뒤 0.5초)대로만 내려간다.
    jest.advanceTimersByTime(DETACHED_HOLD - 1);
    expect(visible()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(visible()).toBe(false);
  });
});
