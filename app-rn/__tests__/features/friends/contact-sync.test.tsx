/**
 * 연락처로 친구 자동 추가 (2026-10-30) — `contact-sync.ts` · `useContactAutoAdd`.
 *
 * 지키는 것:
 * - 번호는 한국 휴대폰 꼴로 맞춘다(+82 · 하이픈 정리, 유선 · 해외는 뺀다) · 겹치지 않게.
 * - 연락처 권한이 없으면 아무것도 보내지 않는다 · 있으면 2000개씩 나눠 보내고 새로 추가한 수를 센다.
 * - 처음 한 번 묻는다(새 서버일 때만) — "추가하기" 면 권한을 받고 바로 맞춘다, "나중에" 면 다시 안 묻는다.
 * - 켜져 있으면 하루에 한 번만 맞춘다.
 *
 * 2026-10-31 리뷰 수정:
 * - F2 동의는 계정 것 — 다른 계정의 저장값은 "아직 안 물음" 으로 읽고 다시 묻는다.
 * - F19 맞추기는 한 번에 하나 — 겹친 부름은 같은 맞추기를 기다린다(요청이 두 번 나가지 않는다).
 * - F20 한도(429 · truncated)에 걸려도 그 전까지 추가한 수를 잃지 않고, 오늘은 더 보내지 않는다 ·
 *   다음 날 멈춘 자리부터. 그 밖의 실패는 늘어나는 간격 뒤에 다시. 옛 서버(404)면 "아직 안 물음".
 * - F21 서버가 `features` 에 contacts_sync 를 싣지 않으면 묻지 않는다.
 * - F34 처음 묻기가 앱이 앞에 없어 건너뛰어지면 다시 'active' 가 됐을 때 묻는다.
 * - F35 OS 가 더는 권한을 묻지 않으면 "설정 열기" 를 안내한다.
 * - F37 묶음마다 제한 시간을 건다. F39 `+82 010-…` · `0082 …` 도 맞춘다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */
import { act, renderHook } from '@testing-library/react-native';
import { Alert, AppState, Linking, type AppStateStatus } from 'react-native';

import { ApiRequestError } from '@/api/client';
import { useToastStore } from '@/components/toast';
import {
  CONTACT_AUTO_ADD_STORAGE_KEY,
  CONTACT_SYNC_CHUNK,
  CONTACT_SYNC_INTERVAL_MS,
  CONTACT_SYNC_RETRY_BASE_MS,
  CONTACT_SYNC_RETRY_MAX_MS,
  CONTACT_SYNC_TIMEOUT_MS,
  contactPhones,
  contactSyncRetryDelay,
  deviceRegion,
  hydrateContactAutoAdd,
  normalizeContactPhone,
  normalizeKrMobile,
  parseStoredContactAutoAdd,
  syncContactsNow,
  useContactAutoAddStore,
} from '@/features/friends/contact-sync';
import { useContactAutoAdd } from '@/features/friends/use-contact-auto-add';

const mockPermission = { status: 'granted', canAskAgain: true };
const mockContacts: { phoneNumbers?: { number?: string }[] }[] = [];
const mockRequestPermission = jest.fn(async () => ({ status: 'granted' }));
jest.mock('expo-contacts/legacy', () => ({
  Fields: { PhoneNumbers: 'phoneNumbers' },
  getPermissionsAsync: async () => mockPermission,
  requestPermissionsAsync: () => mockRequestPermission(),
  getContactsAsync: async () => ({ data: mockContacts }),
}));

const mockSecureStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

interface SyncResponse {
  matched: number;
  added: { username: string }[];
  already: number;
  truncated?: boolean;
}
const mockRequest = jest.fn(
  async (..._args: unknown[]): Promise<SyncResponse> => ({ matched: 0, added: [], already: 0 }),
);
jest.mock('@/api/client', () => {
  const actual = jest.requireActual('@/api/client');
  return { ...actual, apiClient: { request: (...args: unknown[]) => mockRequest(...args) } };
});

const mockCapable = { value: true };
jest.mock('@/features/friends/use-social-capability', () => ({
  useContactSyncCapability: () => mockCapable.value,
}));

const mockAuth = { status: 'authenticated', username: 'me' };
jest.mock('@/store/auth-store', () => ({
  useAuthStore: (select: (s: { status: string; username: string }) => unknown) => select(mockAuth),
}));

const mockInvalidate = jest.fn();
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));

function requestBodies(): string[][] {
  return mockRequest.mock.calls.map(
    ([, opts]) => (opts as { body: { phones: string[] } }).body.phones,
  );
}

function pushPhones(count: number): void {
  for (let i = 0; i < count; i += 1) {
    mockContacts.push({ phoneNumbers: [{ number: `0109${String(i).padStart(7, '0')}` }] });
  }
}

beforeEach(() => {
  mockPermission.status = 'granted';
  mockPermission.canAskAgain = true;
  mockContacts.length = 0;
  mockSecureStore.clear();
  mockRequest.mockReset();
  mockRequest.mockResolvedValue({ matched: 0, added: [], already: 0 });
  mockRequestPermission.mockClear();
  mockRequestPermission.mockResolvedValue({ status: 'granted' });
  mockInvalidate.mockClear();
  mockCapable.value = true;
  mockAuth.status = 'authenticated';
  mockAuth.username = 'me';
  useToastStore.setState({ current: null });
  useContactAutoAddStore.setState({
    owner: 'me',
    enabled: null,
    lastSyncAt: 0,
    retryAt: 0,
    failures: 0,
    resumeAt: 0,
    hydrated: true,
  });
});

describe('번호 맞추기', () => {
  it('한국 휴대폰 꼴로 — +82 · 하이픈 정리, 유선 · 해외 · 이상한 값은 뺀다', () => {
    expect(normalizeKrMobile('010-1234-5678')).toBe('01012345678');
    expect(normalizeKrMobile('+82 10 1234 5678')).toBe('01012345678');
    expect(normalizeKrMobile('011-234-5678')).toBe('0112345678');
    expect(normalizeKrMobile('02-123-4567')).toBeNull();
    expect(normalizeKrMobile('+1 415 555 0100')).toBeNull();
    expect(normalizeKrMobile('')).toBeNull();
  });

  it('F39 — 국가번호 뒤에 0 을 남긴 번호 · 0082 접두도 맞춘다 (2026-10-31)', () => {
    expect(normalizeKrMobile('+82 010-1234-5678')).toBe('01012345678');
    expect(normalizeKrMobile('0082 10 1234 5678')).toBe('01012345678');
    expect(normalizeKrMobile('0082-010-1234-5678')).toBe('01012345678');
    // 국가번호에서 온 게 아니면 001 을 줄이지 않는다(국제전화 접두 001 등).
    expect(normalizeKrMobile('001-1-415-555-0100')).toBeNull();
    expect(normalizeKrMobile('+82 2 123 4567')).toBeNull();
  });

  it('연락처 → 겹치지 않는 번호', () => {
    expect(
      contactPhones([
        { phoneNumbers: [{ number: '010-1111-2222' }, { number: '02-123-4567' }] },
        { phoneNumbers: [{ number: '+82 10 1111 2222' }, { number: '010 3333 4444' }] },
        {},
      ]),
    ).toEqual(['01011112222', '01033334444']);
  });

  it('해외 휴대폰 — 국제 표준 꼴(+국가번호), 유선 · 잘못된 번호는 버림 (2026-12-22)', () => {
    // 국가번호가 붙은 번호는 지역과 상관없이 그 나라로 읽는다.
    expect(normalizeContactPhone('+44 7911 123456', 'KR')).toBe('+447911123456');
    expect(normalizeContactPhone('+81 90-1234-5678', 'KR')).toBe('+819012345678');
    expect(normalizeContactPhone('001-1-415-555-2671', 'KR')).toBe('+14155552671');
    // 국가번호 없이 저장한 번호는 휴대폰 지역으로 읽는다.
    expect(normalizeContactPhone('(415) 555-2671', 'US')).toBe('+14155552671');
    expect(normalizeContactPhone('07911 123456', 'GB')).toBe('+447911123456');
    // 유선 · 잘못된 번호 · 한국 유선은 보내지 않는다.
    expect(normalizeContactPhone('020 7946 0958', 'GB')).toBeNull();
    expect(normalizeContactPhone('+1 555', 'US')).toBeNull();
    expect(normalizeContactPhone('+82 2 123 4567', 'US')).toBeNull();
    expect(normalizeContactPhone('hello', 'US')).toBeNull();
  });

  it('한국 휴대폰은 휴대폰 지역이 미국이어도 지금처럼 010 꼴', () => {
    expect(normalizeContactPhone('010-1234-5678', 'US')).toBe('01012345678');
    expect(normalizeContactPhone('+82 10 1234 5678', 'US')).toBe('01012345678');
    expect(normalizeContactPhone('010-1234-5678', 'KR')).toBe('01012345678');
  });

  it('연락처 → 한국 · 해외 번호를 함께, 겹치지 않게', () => {
    expect(
      contactPhones(
        [
          { phoneNumbers: [{ number: '010-1111-2222' }, { number: '(415) 555-2671' }] },
          { phoneNumbers: [{ number: '+1 415-555-2671' }, { number: '020 7946 0958' }] },
        ],
        'US',
      ),
    ).toEqual(['01011112222', '+14155552671']);
  });

  it('휴대폰 지역 — 언어 설정의 지역, 모르면 KR', () => {
    const spy = jest.spyOn(Intl, 'DateTimeFormat');
    const as = (locale: string) =>
      spy.mockReturnValueOnce({
        resolvedOptions: () => ({ locale }),
      } as unknown as Intl.DateTimeFormat);
    as('en-US');
    expect(deviceRegion()).toBe('US');
    as('ja-JP');
    expect(deviceRegion()).toBe('JP');
    as('en');
    expect(deviceRegion()).toBe('KR');
    as('zh-Hans-CN');
    expect(deviceRegion()).toBe('CN');
    spy.mockRestore();
  });

  it('저장값 — 깨졌거나 없거나 다른 계정 · 주인 없는 예전 값이면 "아직 안 물음"', () => {
    const empty = { enabled: null, lastSyncAt: 0, retryAt: 0, failures: 0, resumeAt: 0 };
    expect(parseStoredContactAutoAdd(null, 'me')).toEqual(empty);
    expect(parseStoredContactAutoAdd('{bad', 'me')).toEqual(empty);
    expect(parseStoredContactAutoAdd('{"enabled":true,"lastSyncAt":5}', 'me')).toEqual(empty);
    expect(
      parseStoredContactAutoAdd('{"owner":"other","enabled":true,"lastSyncAt":5}', 'me'),
    ).toEqual(empty);
    expect(
      parseStoredContactAutoAdd(
        '{"owner":"me","enabled":true,"lastSyncAt":5,"retryAt":7,"failures":2,"resumeAt":3}',
        'me',
      ),
    ).toEqual({ enabled: true, lastSyncAt: 5, retryAt: 7, failures: 2, resumeAt: 3 });
  });

  it('실패 뒤 대기 — 5분에서 두 배씩, 6시간까지', () => {
    expect(contactSyncRetryDelay(1)).toBe(CONTACT_SYNC_RETRY_BASE_MS);
    expect(contactSyncRetryDelay(2)).toBe(CONTACT_SYNC_RETRY_BASE_MS * 2);
    expect(contactSyncRetryDelay(50)).toBe(CONTACT_SYNC_RETRY_MAX_MS);
  });
});

describe('계정마다 따로 (F2)', () => {
  it('다른 계정이 남긴 값은 읽지 않는다 · 내 값은 읽는다 · 바꾸면 주인과 함께 적는다', async () => {
    mockSecureStore.set(
      CONTACT_AUTO_ADD_STORAGE_KEY,
      JSON.stringify({ owner: 'alice', enabled: true, lastSyncAt: 9 }),
    );
    useContactAutoAddStore.setState({ owner: null, hydrated: false });
    await hydrateContactAutoAdd('bob');
    expect(useContactAutoAddStore.getState()).toMatchObject({
      owner: 'bob',
      enabled: null,
      lastSyncAt: 0,
      hydrated: true,
    });

    useContactAutoAddStore.getState().setEnabled(false);
    await Promise.resolve();
    expect(JSON.parse(mockSecureStore.get(CONTACT_AUTO_ADD_STORAGE_KEY) ?? '{}')).toMatchObject({
      owner: 'bob',
      enabled: false,
    });

    await hydrateContactAutoAdd('alice');
    // 저장값은 이제 bob 것이다 — alice 에게도 다시 묻는다.
    expect(useContactAutoAddStore.getState()).toMatchObject({ owner: 'alice', enabled: null });
  });
});

describe('syncContactsNow', () => {
  it('권한이 없으면 아무것도 보내지 않는다', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    mockPermission.status = 'denied';
    mockContacts.push({ phoneNumbers: [{ number: '01011112222' }] });
    await expect(syncContactsNow()).resolves.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('켜져 있지 않거나 주인을 모르면 아무것도 보내지 않는다 (F2)', async () => {
    mockContacts.push({ phoneNumbers: [{ number: '01011112222' }] });
    await expect(syncContactsNow()).resolves.toBeNull();
    useContactAutoAddStore.setState({ enabled: true, owner: null });
    await expect(syncContactsNow()).resolves.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it(`${CONTACT_SYNC_CHUNK}개씩 나눠 보내고 새로 추가한 수를 센다 · 맞춘 시각을 남긴다 · 제한 시간을 건다`, async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(CONTACT_SYNC_CHUNK + 1);
    mockRequest
      .mockResolvedValueOnce({
        matched: 2,
        added: [{ username: 'a' }, { username: 'b' }],
        already: 0,
      })
      .mockResolvedValueOnce({ matched: 1, added: [{ username: 'c' }], already: 0 });
    await expect(syncContactsNow(() => 777)).resolves.toEqual({ added: 3, outcome: 'done' });
    expect(requestBodies().map((b) => b.length)).toEqual([CONTACT_SYNC_CHUNK, 1]);
    for (const [, opts] of mockRequest.mock.calls) {
      expect((opts as { timeoutMs?: number }).timeoutMs).toBe(CONTACT_SYNC_TIMEOUT_MS);
    }
    expect(useContactAutoAddStore.getState()).toMatchObject({ lastSyncAt: 777, resumeAt: 0 });
  });

  it('F19 — 겹친 부름은 같은 맞추기를 기다린다(묶음마다 요청 한 번)', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(CONTACT_SYNC_CHUNK + 1);
    mockRequest.mockResolvedValue({ matched: 1, added: [{ username: 'a' }], already: 0 });
    const [first, second] = await Promise.all([syncContactsNow(), syncContactsNow()]);
    expect(first).toEqual({ added: 2, outcome: 'done' });
    expect(second).toBe(first);
    expect(mockRequest).toHaveBeenCalledTimes(2);
    // 끝난 뒤에는 다시 돈다.
    await syncContactsNow();
    expect(mockRequest).toHaveBeenCalledTimes(4);
  });

  it('F20 — 세 번째 묶음이 429 면 앞 묶음의 수를 지키고 오늘은 그만 · 내일은 멈춘 묶음부터', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(CONTACT_SYNC_CHUNK * 2 + 10);
    mockRequest
      .mockResolvedValueOnce({ matched: 1, added: [{ username: 'a' }], already: 0 })
      .mockResolvedValueOnce({ matched: 1, added: [{ username: 'b' }], already: 0 })
      .mockRejectedValueOnce(new ApiRequestError(429, 'too many contact syncs today'));
    await expect(syncContactsNow(() => 1_000)).resolves.toEqual({ added: 2, outcome: 'limited' });
    expect(useContactAutoAddStore.getState()).toMatchObject({
      lastSyncAt: 1_000,
      resumeAt: CONTACT_SYNC_CHUNK * 2,
      failures: 0,
    });

    // 다음 맞추기는 멈춘 자리부터 돌고(앞부분은 그 뒤에), 끝까지 가면 처음으로 되돌린다.
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ matched: 0, added: [], already: 0 });
    await syncContactsNow();
    const bodies = requestBodies();
    expect(bodies[0]?.[0]).toBe(`0109${String(CONTACT_SYNC_CHUNK * 2).padStart(7, '0')}`);
    expect(bodies.flat()).toHaveLength(CONTACT_SYNC_CHUNK * 2 + 10);
    expect(useContactAutoAddStore.getState().resumeAt).toBe(0);
  });

  it('F20 — 서버가 truncated 를 싣으면 그 묶음에서 멈춘다(다음 묶음을 보내지 않는다)', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(CONTACT_SYNC_CHUNK + 5);
    mockRequest.mockResolvedValueOnce({
      matched: 1,
      added: [{ username: 'a' }],
      already: 0,
      truncated: true,
    });
    await expect(syncContactsNow()).resolves.toEqual({ added: 1, outcome: 'limited' });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(useContactAutoAddStore.getState().resumeAt).toBe(0);
  });

  it('F20 — 그 밖의 실패는 늘어나는 간격 뒤에 다시 · 성공하면 실패 기록을 지운다', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(1);
    mockRequest.mockRejectedValueOnce(new ApiRequestError(500, 'boom'));
    await expect(syncContactsNow(() => 10)).resolves.toEqual({ added: 0, outcome: 'failed' });
    expect(useContactAutoAddStore.getState()).toMatchObject({
      failures: 1,
      retryAt: 10 + CONTACT_SYNC_RETRY_BASE_MS,
      lastSyncAt: 0,
    });
    mockRequest.mockRejectedValueOnce(new Error('network'));
    await syncContactsNow(() => 20);
    expect(useContactAutoAddStore.getState()).toMatchObject({
      failures: 2,
      retryAt: 20 + CONTACT_SYNC_RETRY_BASE_MS * 2,
    });
    await syncContactsNow(() => 30);
    expect(useContactAutoAddStore.getState()).toMatchObject({
      failures: 0,
      retryAt: 0,
      lastSyncAt: 30,
    });
  });

  it('F21 — 옛 서버(404)면 "아직 안 물음" 으로 되돌린다', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(1);
    mockRequest.mockRejectedValueOnce(new ApiRequestError(404, 'Not Found'));
    await expect(syncContactsNow(() => 50)).resolves.toEqual({
      added: 0,
      outcome: 'unsupported',
    });
    expect(useContactAutoAddStore.getState()).toMatchObject({ enabled: null, lastSyncAt: 50 });
  });

  it('F21 — 옛 서버(404) 답이 오기 전에 사용자가 껐으면 끈 그대로 둔다', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(1);
    mockRequest.mockImplementationOnce(async () => {
      useContactAutoAddStore.getState().setEnabled(false);
      throw new ApiRequestError(404, 'Not Found');
    });
    await syncContactsNow(() => 50);
    expect(useContactAutoAddStore.getState().enabled).toBe(false);
  });

  it('F2 — 맞추는 도중 계정이 바뀌면 다음 묶음을 보내지 않는다', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(CONTACT_SYNC_CHUNK + 1);
    mockRequest.mockImplementationOnce(async () => {
      useContactAutoAddStore.setState({ owner: null, enabled: null });
      return { matched: 0, added: [], already: 0 };
    });
    await expect(syncContactsNow()).resolves.toBeNull();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('F2 — 하나뿐인 묶음이 가는 동안 계정이 바뀌면 결과를 새 계정에 적지 않는다', async () => {
    useContactAutoAddStore.setState({ enabled: true });
    pushPhones(1);
    mockRequest.mockImplementationOnce(async () => {
      useContactAutoAddStore.setState({
        owner: 'bob',
        enabled: true,
        lastSyncAt: 0,
        retryAt: 0,
        failures: 0,
        resumeAt: 0,
      });
      return { matched: 1, added: [{ username: 'u_friend' }], already: 0 };
    });
    await expect(syncContactsNow(() => 70)).resolves.toBeNull();
    // bob 의 첫 맞추기가 하루 밀리지 않는다.
    expect(useContactAutoAddStore.getState()).toMatchObject({
      owner: 'bob',
      lastSyncAt: 0,
      failures: 0,
    });
  });
});

describe('useContactAutoAdd', () => {
  // jest-expo 의 AppState 목은 currentState 가 평범한 값이 아니다 — getter 로 덮어 둔다.
  let originalDescriptor: PropertyDescriptor | undefined;
  let appState: AppStateStatus = 'active';
  const appStateListeners: ((next: AppStateStatus) => void)[] = [];
  beforeEach(() => {
    jest.useFakeTimers();
    appState = 'active';
    appStateListeners.length = 0;
    originalDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => appState });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListeners.push(listener as (next: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (originalDescriptor) Object.defineProperty(AppState, 'currentState', originalDescriptor);
  });

  async function flush() {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  }

  async function becomeActive() {
    appState = 'active';
    await act(async () => {
      for (const listener of appStateListeners) listener('active');
      await flush();
    });
  }

  function alertButtons(alert: jest.SpyInstance, index = 0) {
    return alert.mock.calls[index]?.[2] as { text: string; onPress?: () => void }[];
  }

  it('처음 한 번 묻는다 — "추가하기" 면 권한을 받고 바로 맞춘다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockContacts.push({ phoneNumbers: [{ number: '01011112222' }] });
    mockRequest.mockResolvedValue({ matched: 1, added: [{ username: 'a' }], already: 0 });
    const hook = await renderHook(() => useContactAutoAdd());
    expect(alert).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(4_000);
    });
    expect(alert).toHaveBeenCalledTimes(1);
    await act(async () => {
      alertButtons(alert)[1]?.onPress?.();
      await flush();
    });
    expect(useContactAutoAddStore.getState().enabled).toBe(true);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalled();
    await hook.unmount();
  });

  it('"나중에" 면 꺼 두고 다시 묻지 않는다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => {
      jest.advanceTimersByTime(4_000);
    });
    await act(async () => alertButtons(alert)[0]?.onPress?.());
    expect(useContactAutoAddStore.getState().enabled).toBe(false);
    expect(mockRequest).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('F21 — 서버가 연락처 자동 추가를 모르면(features 없음) 묻지 않는다', async () => {
    mockCapable.value = false;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    await becomeActive();
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(alert).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('F2 — 다른 계정이 켜 둔 기기에 새 계정이 로그인하면 다시 묻고, 묻기 전에는 보내지 않는다', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockContacts.push({ phoneNumbers: [{ number: '01011112222' }] });
    mockSecureStore.set(
      CONTACT_AUTO_ADD_STORAGE_KEY,
      JSON.stringify({ owner: 'alice', enabled: true, lastSyncAt: 0 }),
    );
    useContactAutoAddStore.setState({ owner: 'alice', enabled: true, hydrated: true });
    mockAuth.username = 'bob';
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => flush());
    expect(useContactAutoAddStore.getState()).toMatchObject({ owner: 'bob', enabled: null });
    expect(mockRequest).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(4_000);
    });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockRequest).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('F34 — 4초 때 앱이 앞에 없어 건너뛰었으면 다시 앞으로 나올 때 묻는다(한 번만)', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    appState = 'inactive';
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => {
      jest.advanceTimersByTime(4_000);
    });
    expect(alert).not.toHaveBeenCalled();
    await becomeActive();
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(alert).toHaveBeenCalledTimes(1);
    // 답하기 전에 또 앞으로 나와도 두 번 묻지 않는다.
    await becomeActive();
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    expect(alert).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('F35 — OS 가 더는 권한을 묻지 않으면 "설정 열기" 를 안내한다 · 고르면 켜 두고 설정 앱으로', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    mockPermission.status = 'denied';
    mockPermission.canAskAgain = false;
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => {
      jest.advanceTimersByTime(4_000);
    });
    await act(async () => {
      alertButtons(alert)[1]?.onPress?.();
      await flush();
    });
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(2);
    const settingsButtons = alertButtons(alert, 1);
    expect(settingsButtons.map((b) => b.text)).toEqual(['Cancel', 'Open Settings']);
    await act(async () => {
      settingsButtons[1]?.onPress?.();
      await flush();
    });
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(useContactAutoAddStore.getState().enabled).toBe(true);

    // 설정에서 권한을 켜고 돌아오면 바로 맞춘다.
    mockPermission.status = 'granted';
    mockContacts.push({ phoneNumbers: [{ number: '01011112222' }] });
    await becomeActive();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('F35 — 방금 OS 창에서 거절하면 그 뜻대로 끈다(설정 안내 없음)', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockPermission.status = 'undetermined';
    mockRequestPermission.mockResolvedValueOnce({ status: 'denied' });
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => {
      jest.advanceTimersByTime(4_000);
    });
    await act(async () => {
      alertButtons(alert)[1]?.onPress?.();
      await flush();
    });
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(useContactAutoAddStore.getState().enabled).toBe(false);
    await hook.unmount();
  });

  it('켜져 있으면 하루에 한 번만 맞춘다', async () => {
    mockContacts.push({ phoneNumbers: [{ number: '01011112222' }] });
    useContactAutoAddStore.setState({
      enabled: true,
      lastSyncAt: Date.now() - CONTACT_SYNC_INTERVAL_MS + 60_000,
    });
    const recent = await renderHook(() => useContactAutoAdd());
    await act(async () => flush());
    expect(mockRequest).not.toHaveBeenCalled();
    await recent.unmount();

    useContactAutoAddStore.setState({ lastSyncAt: 0 });
    const old = await renderHook(() => useContactAutoAdd());
    await act(async () => flush());
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(useContactAutoAddStore.getState().lastSyncAt).toBeGreaterThan(0);
    await old.unmount();
  });

  it('F20 — 한도에 걸려도 그 전까지 추가한 수를 알리고, 다음 앞으로 나올 때는 보내지 않는다', async () => {
    pushPhones(CONTACT_SYNC_CHUNK + 1);
    useContactAutoAddStore.setState({ enabled: true, lastSyncAt: 0 });
    mockRequest
      .mockResolvedValueOnce({
        matched: 2,
        added: [{ username: 'a' }, { username: 'b' }],
        already: 0,
      })
      .mockRejectedValueOnce(new ApiRequestError(429, 'too many'));
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => flush());
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['friends'] });
    expect(useToastStore.getState().current).toBe('Added 2 friends from your contacts.');

    await becomeActive();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });

  it('F20 — 실패했으면 대기 시간 안에는 앞으로 나와도 다시 보내지 않는다', async () => {
    pushPhones(1);
    useContactAutoAddStore.setState({ enabled: true, lastSyncAt: 0 });
    mockRequest.mockRejectedValueOnce(new ApiRequestError(503, 'down'));
    const hook = await renderHook(() => useContactAutoAdd());
    await act(async () => flush());
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await becomeActive();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });
});
