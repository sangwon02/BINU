/**
 * 비밀방 안에 있다가 모듈이 떨어지면 — 스피너로 남지 않고 호출부(대화 목록 이동)를 부른다.
 *
 * 회귀 배경 (2026-10-14): 방 안에서 자석을 떼면 방이 "모듈 연결 중…" 스피너로 바뀌어
 * 그대로 남았다. 모듈 없이는 그 방에서 할 수 있는 것이 없으므로 목록으로 돌아가야 한다.
 * 처음 들어올 때 연결을 기다리는 경우(알림 탭 · 앱 시작 직후)는 지금처럼 기다린다.
 *
 * 유예(600ms)는 실제 시간으로 기다린다. 상태 변경은 비동기 act 로 감싼다 — 동기 act 를
 * 섞으면 다음 테스트의 렌더가 커밋되지 않아 결과가 순서에 따라 달라졌다.
 */

import { act, cleanup, render, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { SecretModuleGate } from '@/features/module/option-b/SecretModuleGate';
import {
  useSecretModuleStore,
  type SecretModulePhase,
} from '@/features/module/option-b/secret-module-store';

/** 게이트의 유예(600ms)보다 넉넉히 긴 대기. */
const PAST_GRACE_MS = 900;

jest.setTimeout(15_000);

/** 기존 게이트 테스트와 같이 비동기 act 로 감싼다 — 동기 act 는 다음 테스트의 렌더를 막았다. */
async function setPhase(phase: SecretModulePhase): Promise<void> {
  await act(async () => {
    useSecretModuleStore.setState({ client: null, phase, error: null });
  });
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function gate(onModuleLost?: () => void, isFocused?: boolean) {
  return (
    <SecretModuleGate
      {...(onModuleLost && { onModuleLost })}
      {...(isFocused !== undefined && { isFocused })}
    >
      <Text>room</Text>
    </SecretModuleGate>
  );
}

async function renderGate(onModuleLost?: () => void, isFocused?: boolean) {
  return render(gate(onModuleLost, isFocused));
}

beforeEach(() => {
  useSecretModuleStore.setState({ client: null, phase: 'ready', error: null });
});

afterEach(async () => {
  await cleanup();
});

it('방 안에서 모듈이 떨어지면 잠깐의 유예 뒤 한 번 나간다', async () => {
  const onModuleLost = jest.fn();
  await renderGate(onModuleLost);

  await setPhase('idle');
  expect(onModuleLost).not.toHaveBeenCalled();
  await waitFor(() => expect(onModuleLost).toHaveBeenCalledTimes(1), { timeout: 3_000 });

  // 재연결 시도로 phase 가 계속 바뀌어도 다시 부르지 않는다.
  await setPhase('bootstrapping');
  await setPhase('error');
  await wait(PAST_GRACE_MS);
  expect(onModuleLost).toHaveBeenCalledTimes(1);
});

it('유예 안에 다시 ready 가 되면 나가지 않는다', async () => {
  const onModuleLost = jest.fn();
  await renderGate(onModuleLost);

  await setPhase('idle');
  await wait(200);
  await setPhase('ready');
  await wait(PAST_GRACE_MS);

  expect(onModuleLost).not.toHaveBeenCalled();
});

it('처음부터 연결을 기다리는 방은 내보내지 않는다 (알림 탭 · 앱 시작 직후)', async () => {
  useSecretModuleStore.setState({ client: null, phase: 'bootstrapping', error: null });
  const onModuleLost = jest.fn();
  const view = await renderGate(onModuleLost);

  await setPhase('idle');
  await wait(PAST_GRACE_MS);

  expect(onModuleLost).not.toHaveBeenCalled();
  expect(view.getByTestId('secret-module-gate-loading')).toBeTruthy();
});

it('호출부가 넘기지 않으면 예전처럼 스피너로 기다린다', async () => {
  const view = await renderGate();

  await setPhase('idle');
  await wait(PAST_GRACE_MS);

  expect(view.getByTestId('secret-module-gate-loading')).toBeTruthy();
});

describe('방 위에 다른 화면이 떠 있을 때 (포커스 없음)', () => {
  it('보던 화면에서 끌고 가지 않고, 돌아왔을 때도 모듈이 없으면 그때 나간다', async () => {
    const onModuleLost = jest.fn();
    const view = await renderGate(onModuleLost, true);

    // 친구 프로필을 띄운 채 모듈이 떨어진다.
    await act(async () => {
      view.rerender(gate(onModuleLost, false));
    });
    await setPhase('idle');
    await wait(PAST_GRACE_MS);
    expect(onModuleLost).not.toHaveBeenCalled();

    // 방으로 돌아온다.
    await act(async () => {
      view.rerender(gate(onModuleLost, true));
    });
    await waitFor(() => expect(onModuleLost).toHaveBeenCalledTimes(1), { timeout: 3_000 });
  });

  it('떠나 있는 동안 모듈이 다시 붙었으면 돌아와도 나가지 않는다', async () => {
    const onModuleLost = jest.fn();
    const view = await renderGate(onModuleLost, true);

    await act(async () => {
      view.rerender(gate(onModuleLost, false));
    });
    await setPhase('idle');
    await wait(200);
    await setPhase('ready');
    await act(async () => {
      view.rerender(gate(onModuleLost, true));
    });
    await wait(PAST_GRACE_MS);

    expect(onModuleLost).not.toHaveBeenCalled();
  });
});
