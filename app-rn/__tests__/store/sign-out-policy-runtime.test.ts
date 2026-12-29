/**
 * 보안 확인의 메모리 상태(방마다 이미 알린 목록 · 비밀방으로 넘기던 초안) — 로그아웃 · 전체 삭제가 비운다.
 * 정리 함수는 단계마다 `safe()` 로 감싸여 있어 실제 함수를 그대로 돌린다(sign-out-policy.test 와 같은 틀).
 */
import { assistantService } from '@/features/assistant/assistant-service';
import { usePolicySessionStore } from '@/features/policy/check/policy-session-store';
import { putDraftHandoff, takeDraftHandoff } from '@/features/policy/send/draft-handoff';
import { useCryptoStore } from '@/store/crypto-store';
import { runLocalDataWipe, runSignOutCleanup } from '@/store/sign-out-cleanup';

const mockPurges = {
  normal: jest.fn(async () => undefined),
  group: jest.fn(async () => undefined),
  reactions: jest.fn(async () => undefined),
  secret1to1: jest.fn(async () => undefined),
  secretGroup: jest.fn(async () => undefined),
  legacySecret: jest.fn(async () => undefined),
};

jest.mock('@/features/chats/normal-signal-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/normal-signal-message-store-instance'),
  purgeNormalSignalPersistence: () => mockPurges.normal(),
}));
jest.mock('@/features/chats/normal-group-store-instance', () => ({
  ...jest.requireActual('@/features/chats/normal-group-store-instance'),
  purgeNormalGroupPersistence: () => mockPurges.group(),
}));
jest.mock('@/features/chats/message-reactions-store-instance', () => ({
  ...jest.requireActual('@/features/chats/message-reactions-store-instance'),
  purgeMessageReactionsPersistence: () => mockPurges.reactions(),
}));
jest.mock('@/features/chats/secret-signal-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/secret-signal-message-store-instance'),
  purgeSecretSignalPersistence: () => mockPurges.secret1to1(),
}));
jest.mock('@/features/chats/secret-group-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/secret-group-message-store-instance'),
  purgeSecretGroupPersistence: () => mockPurges.secretGroup(),
}));
jest.mock('@/features/chats/secret-message-store-instance', () => ({
  ...jest.requireActual('@/features/chats/secret-message-store-instance'),
  purgeSecretPersistence: () => mockPurges.legacySecret(),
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

jest.setTimeout(30_000);

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(assistantService, 'resetSession').mockResolvedValue(undefined);
  jest.spyOn(assistantService, 'wipeAll').mockResolvedValue(undefined);
  mockSecureStore.clear();
  usePolicySessionStore.getState().markSeen('normal:bob', ['format:rrn', 'card:my-01']);
  putDraftHandoff({ peer: 'bob', text: '넘길 글', sourceKey: 'normal:bob', sourceSnapshot: '' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('로그아웃은 알린 목록과 넘기던 초안을 비운다', async () => {
  await runSignOutCleanup();
  expect(usePolicySessionStore.getState().seen).toEqual({});
  expect(takeDraftHandoff('bob')).toBeNull();
});

it('전체 삭제도 비운다', async () => {
  jest.spyOn(useCryptoStore.getState(), 'reset').mockResolvedValue(undefined);
  await runLocalDataWipe();
  expect(usePolicySessionStore.getState().seen).toEqual({});
  expect(takeDraftHandoff('bob')).toBeNull();
});
