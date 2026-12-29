/**
 * SecretModuleGate · UI component · unit tests.
 */

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';

import * as pinLock from '@/features/chats/secret-pin-lock';
import { useLanguageStore } from '@/features/i18n/language-store';
import { SecretModuleGate } from '@/features/module/option-b/SecretModuleGate';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { redesignColors } from '@/theme/redesign';

beforeEach(() => {
  jest.restoreAllMocks();
  useSecretModuleStore.setState({ client: null, phase: 'idle', error: null, errorKind: null });
});

describe('SecretModuleGate', () => {
  it('shows loading spinner on idle', async () => {
    const { getByTestId, queryByText } = await render(
      <SecretModuleGate>
        <Text testID="child">child</Text>
      </SecretModuleGate>,
    );
    expect(getByTestId('secret-module-gate-loading')).toBeTruthy();
    expect(getByTestId('secret-module-gate-spinner')).toBeTruthy();
    // 자녀 · 렌더 안 됨.
    expect(queryByText('child')).toBeNull();
  });

  it('shows loading on bootstrapping phase', async () => {
    useSecretModuleStore.setState({
      client: null,
      phase: 'bootstrapping',
      error: null,
    });
    const { getByTestId } = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(getByTestId('secret-module-gate-loading')).toBeTruthy();
  });

  it('renders children on ready', async () => {
    useSecretModuleStore.setState({ client: null, phase: 'ready', error: null });
    const { getByText, queryByTestId } = await render(
      <SecretModuleGate>
        <Text>child-content</Text>
      </SecretModuleGate>,
    );
    expect(getByText('child-content')).toBeTruthy();
    expect(queryByTestId('secret-module-gate-loading')).toBeNull();
    expect(queryByTestId('secret-module-gate-error')).toBeNull();
  });

  it('모듈을 등록하지 않은 사용자에게는 스피너 대신 등록 안내를 보인다', async () => {
    useSecretModuleStore.setState({
      client: null,
      phase: 'idle',
      error: null,
      moduleExpected: false,
    });
    try {
      const { getByTestId, queryByTestId, queryByText } = await render(
        <SecretModuleGate>
          <Text>child</Text>
        </SecretModuleGate>,
      );
      expect(getByTestId('secret-module-gate-unregistered')).toBeTruthy();
      expect(getByTestId('secret-module-gate-register')).toBeTruthy();
      // 찾고 있지 않으므로 "연결 중"·"못 찾음" 스피너를 띄우지 않는다.
      expect(queryByTestId('secret-module-gate-loading')).toBeNull();
      expect(queryByText('child')).toBeNull();
    } finally {
      useSecretModuleStore.setState({ moduleExpected: null });
    }
  });

  it('shows error UI with retry button on error phase', async () => {
    useSecretModuleStore.setState({
      client: null,
      phase: 'error',
      error: 'BLE timeout',
    });
    const { getByTestId, getByText, queryByText } = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(getByTestId('secret-module-gate-error')).toBeTruthy();
    expect(getByText(/BLE timeout/)).toBeTruthy();
    expect(getByTestId('secret-module-gate-retry')).toBeTruthy();
    expect(queryByText('child')).toBeNull();
  });

  // 회귀 방어: 게이트는 비밀방 진입 시 스레드(redesignColors.background #000000 ·
  // lime #D8F859)보다 먼저 그려진다. 옛 하드코드(#111111 · #C6E96B)로 돌아가면
  // 진입할 때마다 배경·라임이 프레임 사이에서 한 번 튄다.
  it('게이트 배경·스피너가 리디자인 토큰과 일치한다 (스레드와 프레임 색 튐 방지)', async () => {
    const { getByTestId } = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    const container = StyleSheet.flatten(getByTestId('secret-module-gate-loading').props.style);
    expect(container.backgroundColor).toBe(redesignColors.background);
    expect(getByTestId('secret-module-gate-spinner').props.color).toBe(redesignColors.lime);
  });

  it('retry button calls clearError · phase → idle · loading UI', async () => {
    useSecretModuleStore.setState({
      client: null,
      phase: 'error',
      error: 'boom',
    });
    const { getByTestId, queryByTestId } = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    fireEvent.press(getByTestId('secret-module-gate-retry'));
    // clearError · phase → idle · loading UI.
    expect(useSecretModuleStore.getState().phase).toBe('idle');
    await waitFor(() => {
      expect(queryByTestId('secret-module-gate-error')).toBeNull();
    });
  });
});

describe('SecretModuleGate · 표시 언어', () => {
  it('영어 모드 — 연결 중 문구와 오류 화면이 영어다', async () => {
    const loading = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(loading.getByText('Connecting to module…')).toBeTruthy();
    await loading.unmount();

    // 한글이 섞인 모듈 내부 사유는 errorKind 로 고른 영어 문장으로 바꾼다.
    useSecretModuleStore.setState({
      phase: 'error',
      error: 'SecretModuleRequestError(not_connected): connectForEnrollment: 판정 실패',
      errorKind: 'not_connected',
    });
    const failed = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(failed.getByText('Secret Chat Locked')).toBeTruthy();
    expect(
      failed.getByText('Couldn’t connect to the module. Make sure it’s attached to your phone.'),
    ).toBeTruthy();
    expect(failed.getByRole('button', { name: 'Try Again' })).toBeTruthy();
  });

  it('한국어 모드 — 문구가 그대로다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    const loading = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(loading.getByText('모듈 연결 중…')).toBeTruthy();
    await loading.unmount();

    useSecretModuleStore.setState({
      phase: 'error',
      error: 'SecretModuleRequestError(not_connected): connectForEnrollment: 판정 실패',
      errorKind: 'not_connected',
    });
    const failed = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(failed.getByText('비밀 채팅 잠금')).toBeTruthy();
    expect(
      failed.getByText('SecretModuleRequestError(not_connected): connectForEnrollment: 판정 실패'),
    ).toBeTruthy();
    expect(failed.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });
});

describe('SecretModuleGate · 사용자가 해야 풀리는 오류 (not_owner · not_bound)', () => {
  // 부트스트랩이 자동 재시도를 멈추는 두 경우다. 원문 대신 할 일을 말하고, [모듈 등록] 을 준다
  // (2026-11-15 — 앵커 없는 폰이 다른 폰에 등록된 자기 모듈을 만나면 이제 여기서 멈춘다).
  const rawNotOwner =
    'SecretModuleRequestError(not_owner): released non-owner module · MAC=IOS-UUID-A';
  afterEach(() => {
    useLanguageStore.setState({ language: 'en' });
  });

  it.each([
    ['ko', '이 모듈은 다른 폰에 등록돼 있어요. 모듈 등록에서 옛 초기화 코드를 넣어 가져오세요.'],
    [
      'en',
      'This module is registered to another phone. Open Register Module and enter its old reset code.',
    ],
  ] as const)('%s — not_owner 는 안내 문장과 [모듈 등록] 을 보인다', async (language, line) => {
    useLanguageStore.setState({ language });
    useSecretModuleStore.setState({ phase: 'error', error: rawNotOwner, errorKind: 'not_owner' });
    const view = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(view.getByText(line)).toBeTruthy();
    expect(view.queryByText(rawNotOwner)).toBeNull();
    expect(view.getByTestId('secret-module-gate-error-register')).toBeTruthy();
    expect(view.getByTestId('secret-module-gate-retry')).toBeTruthy();
  });

  it('다른 오류에는 [모듈 등록] 을 보이지 않는다', async () => {
    useSecretModuleStore.setState({
      phase: 'error',
      error: 'SecretModuleRequestError(timeout): op=0x20',
      errorKind: 'timeout',
    });
    const view = await render(
      <SecretModuleGate>
        <Text>child</Text>
      </SecretModuleGate>,
    );
    expect(view.queryByTestId('secret-module-gate-error-register')).toBeNull();
  });
});

/**
 * 방별 PIN 2차 인증.
 *
 * ⚠️ 회귀 방어: Option B 이관 때 비밀방 진입이 `/gate`(LockedRoomGate) → `/chat?secret=1`
 * 로 바뀌면서 PIN 검사가 통째로 사라졌었다. 옛 게이트가 "모듈 언랩 + PIN" 두 관문을
 * 들고 있었는데 언랩만 옮겨졌기 때문. 설정 UI 는 남아 있어 사용자는 잠갔다고 믿지만
 * 실제로는 무검사 통과였다. 아래 테스트가 그 우회를 RED 로 만든다.
 */
describe('SecretModuleGate · 방별 PIN 2차 인증', () => {
  const ready = () => useSecretModuleStore.setState({ client: null, phase: 'ready', error: null });

  it('PIN 이 걸린 방은 ready 여도 children 을 렌더하지 않고 PIN 을 묻는다', async () => {
    ready();
    jest.spyOn(pinLock, 'hasPin').mockResolvedValue(true);
    const { getByTestId, queryByText } = await render(
      <SecretModuleGate roomId="c_locked">
        <Text>secret-content</Text>
      </SecretModuleGate>,
    );
    await waitFor(() => expect(getByTestId('secret-module-gate-pin')).toBeTruthy());
    expect(queryByText('secret-content')).toBeNull();
  });

  it('PIN 이 없는 방은 그대로 통과한다', async () => {
    ready();
    jest.spyOn(pinLock, 'hasPin').mockResolvedValue(false);
    const { getByText } = await render(
      <SecretModuleGate roomId="c_open">
        <Text>secret-content</Text>
      </SecretModuleGate>,
    );
    await waitFor(() => expect(getByText('secret-content')).toBeTruthy());
  });

  // ⚠️ 이건 "이래도 된다" 가 아니라 **라우트가 roomId 를 빠뜨리면 어떻게 되는지**를
  // 고정하는 테스트다. 실제로 비밀 그룹 라우트가 이 prop 을 안 넘겨서 PIN 을 걸어도
  // 무검사로 통과하던 구멍이 있었고(2026-08-05 수정), 지금은 프로덕션 호출부 두 곳이
  // 전부 roomId 를 넘긴다. 이 케이스를 근거로 "그룹은 roomId 안 넘겨도 된다" 고 읽으면
  // 같은 구멍이 그대로 재발한다.
  it('roomId 를 빠뜨리면 PIN 을 묻지 않는다 — 그래서 라우트 쪽에서 prop 을 못 박는다', async () => {
    ready();
    const spy = jest.spyOn(pinLock, 'hasPin').mockResolvedValue(true);
    const { getByText } = await render(
      <SecretModuleGate>
        <Text>secret-content</Text>
      </SecretModuleGate>,
    );
    await waitFor(() => expect(getByText('secret-content')).toBeTruthy());
    expect(spy).not.toHaveBeenCalled();
  });

  it('secure-store 읽기 실패는 fail-CLOSED — 열지 않고 재시도를 노출한다', async () => {
    ready();
    jest.spyOn(pinLock, 'hasPin').mockRejectedValue(new Error('keystore unavailable'));
    const { getByTestId, queryByText } = await render(
      <SecretModuleGate roomId="c_locked">
        <Text>secret-content</Text>
      </SecretModuleGate>,
    );
    await waitFor(() => expect(getByTestId('secret-module-gate-pin-error')).toBeTruthy());
    expect(queryByText('secret-content')).toBeNull();
  });

  it('틀린 PIN 은 통과시키지 않고, 맞으면 children 을 연다', async () => {
    ready();
    jest.spyOn(pinLock, 'hasPin').mockResolvedValue(true);
    const verify = jest.spyOn(pinLock, 'verifyPin').mockResolvedValue(false);
    const { getByTestId, queryByText } = await render(
      <SecretModuleGate roomId="c_locked">
        <Text>secret-content</Text>
      </SecretModuleGate>,
    );
    await waitFor(() => expect(getByTestId('secret-module-gate-pin')).toBeTruthy());

    // 키패드로 4자리를 누르면 바로 확인한다(제출 버튼이 없다).
    const press = async (digits: string) => {
      for (const d of digits) {
        await act(async () => {
          fireEvent.press(getByTestId(`keypad-${d}`));
        });
      }
    };
    await press('0000');
    // 틀린 PIN — 여전히 잠김.
    expect(verify).toHaveBeenCalledWith('c_locked', '0000');
    await waitFor(() => expect(queryByText('Incorrect password.')).toBeTruthy());
    expect(queryByText('secret-content')).toBeNull();

    // 맞는 PIN — 틀린 4자리를 지우고 다시 넣으면 진입.
    verify.mockResolvedValue(true);
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        fireEvent.press(getByTestId('keypad-backspace'));
      });
    }
    await press('1234');
    await waitFor(() => expect(queryByText('secret-content')).toBeTruthy());
  });
});
