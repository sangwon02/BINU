/**
 * 보안 파일 상태 — 계정마다 한 건, 암호화 MMKV 저장, 솔트 지문이 다르면 버린다.
 * SecureStore 는 Map 으로(sign-out-local-preferences.test 와 같은 틀), MMKV 는 jest.setup 의 메모리 mock.
 */
import { createMMKV } from 'react-native-mmkv';

import { POLICY_SALT_KEY } from '@/features/policy/policy-salt';
import {
  __resetPolicyStorageForTests,
  POLICY_STORAGE_KEY_NAME,
  readPolicyJson,
  writePolicyJson,
} from '@/features/policy/policy-storage';
import { POLICY_NO_RULE, POLICY_SKIP } from '@/features/policy/parse';
import {
  clearAllPolicyData,
  getPolicySnapshot,
  POLICY_SAVE_FAILED,
  summarizePolicy,
  usePolicyStore,
} from '@/features/policy/policy-store';
import type { CardVectorSet } from '@/features/policy/types';

const mockSecureStore = new Map<string, string>();
const mockSetFailures = { remaining: 0 };

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (mockSetFailures.remaining > 0) {
      mockSetFailures.remaining -= 1;
      throw new Error('keychain busy');
    }
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

const store = () => usePolicyStore.getState();

/** 앱을 다시 켠 것처럼 — 메모리 · 저장소 핸들만 버리고 디스크(MMKV mock · SecureStore Map)는 남긴다. */
function restartApp(): void {
  store().reset();
  __resetPolicyStorageForTests();
}

const OWN_FILE = `# 보안 파일
이름: 내 파일
> 메모: 이 줄은 저장하지 않는다

## 카드: 코드명
규칙: 프로젝트 코드명을 말하지 않는다
위반: 그거 코드명이 블루문이야

## 바로 경고
- 용어: 블루문 프로젝트
- 형식: 사번 = E\\d{6}

## AI 확인
- 용어: 김씨
`;

beforeEach(() => {
  mockSecureStore.clear();
  mockSetFailures.remaining = 0;
  createMMKV({ id: 'binu.policy' }).clearAll();
  restartApp();
});

describe('가져오기', () => {
  it('예시 파일을 쓰면 저장되고, 다시 켜면 되살아난다', async () => {
    await store().hydrate('alice');
    const result = await store().applyPreset('변호사');
    expect(result.ok).toBe(true);
    const saved = store().policy;
    expect(saved).toMatchObject({ name: '변호사 예시', job: '변호사', source: { kind: 'preset' } });

    restartApp();
    expect(store().policy).toBeNull();
    await store().hydrate('alice');
    expect(store().policy).toEqual(saved);
    expect(summarizePolicy(store().policy)).toEqual({
      name: '변호사 예시',
      cards: 7,
      nowItems: 0,
      checkItems: 1,
    });
  });

  it('막힌 파일은 이유 하나만 돌려주고 지금 정책을 바꾸지 않는다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('회사원');
    const before = store().policy;

    const result = await store().importText('# 보안 파일\n직군: 학생\n## 메모\n아무 말\n', {
      kind: 'file',
      fileName: 'bad.md',
    });

    expect(result).toEqual({ ok: false, errors: [{ line: 0, message: POLICY_NO_RULE }] });
    expect(store().policy).toBe(before);
    restartApp();
    await store().hydrate('alice');
    expect(store().policy?.name).toBe('회사원 예시');
  });

  it('처음부터 막힌 파일이면 아무것도 저장하지 않는다', async () => {
    await store().hydrate('alice');
    await store().importText('아무 글', { kind: 'file', fileName: 'x.txt' });
    expect(store().policy).toBeNull();
    expect(await readPolicyJson('alice')).toBeNull();
    expect(mockSecureStore.has(POLICY_SALT_KEY)).toBe(false);
  });

  it('새로 올리면 바꿔 쓴다(사용자당 하나)', async () => {
    await store().hydrate('alice');
    await store().applyPreset('공무원');
    await store().importText(OWN_FILE, { kind: 'file', fileName: 'mine.md' });
    expect(store().policy).toMatchObject({ name: '내 파일', source: { fileName: 'mine.md' } });
    restartApp();
    await store().hydrate('alice');
    expect(store().policy?.name).toBe('내 파일');
  });

  it('이름 줄이 없으면 파일 이름 · 뺀 곳은 줄 번호와 이유만 저장하고 다시 켜도 남는다', async () => {
    await store().hydrate('alice');
    const result = await store().importText(
      '## 코드명\n규칙: 코드명을 말하지 않는다\n## 메모\n## 바로 경고\n- 용어: 극비\n',
      { kind: 'file', fileName: '우리팀 수칙.md' },
    );
    expect(result.ok).toBe(true);
    const saved = store().policy;
    expect(saved).toMatchObject({
      name: '우리팀 수칙',
      job: '기타',
      skipped: {
        total: 2,
        first: [
          { line: 3, message: POLICY_SKIP.noRule },
          { line: 5, message: POLICY_SKIP.shortTerm },
        ],
      },
    });
    const raw = (await readPolicyJson('alice')) ?? '';
    expect(raw).not.toContain('극비');
    restartApp();
    await store().hydrate('alice');
    expect(store().policy).toEqual(saved);
  });

  it('뺀 곳 요약이 없는 예전 저장분도 읽는다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('변호사');
    const raw = JSON.parse((await readPolicyJson('alice')) ?? '{}') as Record<string, unknown>;
    delete raw.skipped;
    await writePolicyJson('alice', JSON.stringify(raw));
    restartApp();
    await store().hydrate('alice');
    expect(store().policy?.name).toBe('변호사 예시');
    expect(store().policy?.skipped).toBeUndefined();
  });

  it('저장한 것에는 평문 용어 · 원본 줄이 없다', async () => {
    await store().hydrate('alice');
    await store().importText(OWN_FILE, { kind: 'file', fileName: 'mine.md' });
    const raw = (await readPolicyJson('alice')) ?? '';
    expect(raw).not.toBe('');
    expect(raw).not.toContain('블루문프로젝트');
    expect(raw).not.toContain('블루문 프로젝트');
    expect(raw).not.toContain('김씨');
    expect(raw).not.toContain('이 줄은 저장하지 않는다');
    expect(summarizePolicy(store().policy)).toEqual({
      name: '내 파일',
      cards: 1,
      nowItems: 2,
      checkItems: 1,
    });
  });

  it('솔트를 못 만들면 저장 실패 문장을 돌려주고 그대로 둔다', async () => {
    await store().hydrate('alice');
    mockSetFailures.remaining = 1;
    const result = await store().applyPreset('공무원');
    expect(result).toEqual({ ok: false, errors: [{ line: 0, message: POLICY_SAVE_FAILED }] });
    expect(store().policy).toBeNull();
  });

  it('계정을 모르면 저장하지 않는다', async () => {
    const result = await store().applyPreset('공무원');
    expect(result.ok).toBe(false);
  });
});

describe('저장분 믿지 않기', () => {
  it('솔트가 바뀌면(지움 · 다른 기기) 정책을 버리고 저장분도 지운다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('공무원');
    restartApp();
    mockSecureStore.set(POLICY_SALT_KEY, 'ff'.repeat(16));

    await store().hydrate('alice');

    expect(store().policy).toBeNull();
    expect(store().hydrated).toBe(true);
    expect(await readPolicyJson('alice')).toBeNull();
  });

  it('솔트가 없어져도 버린다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('공무원');
    restartApp();
    mockSecureStore.delete(POLICY_SALT_KEY);
    await store().hydrate('alice');
    expect(store().policy).toBeNull();
  });

  it('모양이 깨진 저장분은 버린다', async () => {
    await writePolicyJson('alice', '{"v":2}');
    await store().hydrate('alice');
    expect(store().policy).toBeNull();
    expect(await readPolicyJson('alice')).toBeNull();

    await writePolicyJson('alice', 'not json');
    restartApp();
    await store().hydrate('alice');
    expect(store().policy).toBeNull();
  });
});

describe('계정 · 로그아웃 · 전체 삭제', () => {
  it('다른 계정은 이전 계정의 정책을 보지 못한다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('회사원');
    restartApp();

    await store().hydrate('bob');
    expect(store().policy).toBeNull();
    await store().applyPreset('공무원');
    restartApp();

    await store().hydrate('alice');
    expect(store().policy?.name).toBe('회사원 예시');
  });

  it('reset 은 메모리만 — 같은 계정이 다시 읽으면 남아 있다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('회사원');
    store().reset();
    expect(store()).toMatchObject({ account: null, policy: null, salt: null, hydrated: false });
    await store().hydrate('alice');
    expect(store().policy?.name).toBe('회사원 예시');
  });

  it('clearAllPolicyData 는 저장분 · 저장소 열쇠 · 솔트까지 지운다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('회사원');
    expect(mockSecureStore.has(POLICY_SALT_KEY)).toBe(true);
    expect(mockSecureStore.has(POLICY_STORAGE_KEY_NAME)).toBe(true);

    await clearAllPolicyData();

    expect(store().policy).toBeNull();
    expect(mockSecureStore.has(POLICY_SALT_KEY)).toBe(false);
    expect(mockSecureStore.has(POLICY_STORAGE_KEY_NAME)).toBe(false);
    await store().hydrate('alice');
    expect(store().policy).toBeNull();
  });

  it('remove 는 이 계정 것만 지운다', async () => {
    await store().hydrate('bob');
    await store().applyPreset('공무원');
    restartApp();
    await store().hydrate('alice');
    await store().applyPreset('회사원');

    await store().remove();

    expect(store().policy).toBeNull();
    expect(await readPolicyJson('alice')).toBeNull();
    expect(await readPolicyJson('bob')).not.toBeNull();
  });

  it('로그아웃 뒤 늦게 끝난 읽기가 정책을 되살리지 않는다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('회사원');
    restartApp();
    const pending = store().hydrate('alice');
    store().reset();
    await pending;
    expect(store()).toMatchObject({ account: null, policy: null });
  });

  it('같은 계정 hydrate 는 한 번만 읽는다', async () => {
    const a = store().hydrate('alice');
    const b = store().hydrate('alice');
    expect(b).toBe(a);
    await a;
    expect(store().hydrated).toBe(true);
  });
});

describe('벡터 · 사본', () => {
  const VECTORS: CardVectorSet = {
    modelId: 'fake',
    dims: 2,
    cardIds: ['my-01'],
    counts: [1],
    data: 'AQI=',
  };

  it('내 항목 벡터는 정책과 함께 저장되고, 다시 켜면 돌아온다', async () => {
    await store().hydrate('alice');
    await store().importText(OWN_FILE, { kind: 'file', fileName: 'mine.md' });
    store().setUserVectors(VECTORS);
    expect(store().policy?.vectors).toEqual(VECTORS);
    // 쓰기는 줄을 서서 비동기로 돈다.
    await new Promise((resolve) => setTimeout(resolve, 0));
    restartApp();
    await store().hydrate('alice');
    expect(store().policy?.vectors).toEqual(VECTORS);
  });

  it('그 사이 정책이 바뀌면 옛 정책 + 벡터로 덮지 않는다', async () => {
    await store().hydrate('alice');
    await store().importText(OWN_FILE, { kind: 'file', fileName: 'mine.md' });
    const importing = store().applyPreset('공무원');
    store().setUserVectors(VECTORS);
    await importing;
    await new Promise((resolve) => setTimeout(resolve, 0));
    restartApp();
    await store().hydrate('alice');
    expect(store().policy?.name).toBe('공무원 예시');
  });

  it('기본 항목 벡터는 메모리만', () => {
    store().setBaseVectors(VECTORS);
    expect(getPolicySnapshot().baseVectors).toEqual(VECTORS);
    store().reset();
    expect(getPolicySnapshot().baseVectors).toBeNull();
  });

  it('사본에는 기본 항목 3개 · 내 정책 · 솔트가 있다', async () => {
    await store().hydrate('alice');
    await store().applyPreset('공무원');
    const snap = getPolicySnapshot();
    expect(snap.base.map((c) => c.id)).toEqual(['base-01', 'base-02', 'base-03']);
    expect(snap.user?.name).toBe('공무원 예시');
    expect(snap.salt).toHaveLength(16);
  });

  it('summarizePolicy(null)', () => {
    expect(summarizePolicy(null)).toEqual({ name: null, cards: 0, nowItems: 0, checkItems: 0 });
  });
});
