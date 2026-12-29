/**
 * `resolveDeepCheck` — 카드 검색 모델을 쓸 수 있는 판 + `pol` 을 배운 판정 모델일 때만 2단계를 준다.
 * 여기서는 두 서비스를 바꿔 끼워 갈래마다 본다(진짜 레지스트리 · 서비스로 도는 것은 `deep-check.test.ts`).
 */
import { resolveDeepCheck } from '@/features/policy/check/deep-check';
import type { RuleStageResult } from '@/features/policy/check/rule-stage';
import { FakeEmbedder } from '@/features/policy/embedding/embedder';
import { FakePolicyJudge, type PolicyJudge } from '@/features/policy/judge/policy-judge';

const mockAvailable = jest.fn<boolean, []>();
const mockEmbedder = jest.fn<Promise<FakeEmbedder | null>, []>();
jest.mock('@/features/policy/embedding/embedding-service', () => ({
  policyEmbeddingService: {
    isAvailable: () => mockAvailable(),
    embedder: () => mockEmbedder(),
  },
}));
const mockPolicyJudge = jest.fn<PolicyJudge | null, []>();
jest.mock('@/features/assistant/assistant-service', () => ({
  assistantService: { policyJudge: () => mockPolicyJudge() },
}));

const judge = new FakePolicyJudge([{ kind: 'violation', index: 0 }]);
const NO_RULES: RuleStageResult = { immediate: [], needsJudge: [] };

beforeEach(() => {
  mockAvailable.mockReset().mockReturnValue(true);
  mockEmbedder.mockReset().mockResolvedValue(null);
  mockPolicyJudge.mockReset().mockReturnValue(judge);
});

describe('resolveDeepCheck', () => {
  it('카드 검색 모델을 쓸 수 없으면(자리표시 · pol 없음) null', () => {
    mockAvailable.mockReturnValue(false);
    expect(resolveDeepCheck()).toBeNull();
    expect(mockPolicyJudge).not.toHaveBeenCalled();
  });

  it("판정 모델이 없거나 'pol' 을 배우지 않았으면 null", () => {
    mockPolicyJudge.mockReturnValue(null);
    expect(resolveDeepCheck()).toBeNull();
  });

  it('라임이 서비스가 깨져 있어도 null — 입력창은 1단계만 돈다', () => {
    mockPolicyJudge.mockImplementation(() => {
      throw new Error('not ready');
    });
    expect(resolveDeepCheck()).toBeNull();
  });

  it('둘 다 있으면 2단계 하나를 계속 준다 — 판정기는 검사 때마다 다시 묻는다', async () => {
    const first = resolveDeepCheck();
    expect(first).not.toBeNull();
    expect(resolveDeepCheck()).toBe(first);
    const signal = new AbortController().signal;

    // 받아 둔 검색 모델이 없으면 검색 · 판정을 건너뛴다.
    await expect(first!({ draft: '안녕', prev: null, rules: NO_RULES }, signal)).resolves.toEqual({
      hit: null,
      judged: false,
    });
    expect(mockEmbedder).toHaveBeenCalledTimes(1);

    // 그사이 판정 모델이 내려가면(저전력 · 모드) 그 검사는 검색도 하지 않는다.
    mockPolicyJudge.mockReturnValue(null);
    mockEmbedder.mockResolvedValue(new FakeEmbedder(() => [1, 0]));
    await expect(first!({ draft: '안녕', prev: null, rules: NO_RULES }, signal)).resolves.toEqual({
      hit: null,
      judged: false,
    });
    expect(mockEmbedder).toHaveBeenCalledTimes(1);
  });
});
