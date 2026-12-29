/**
 * 카드 검색 모델의 llama.rn 임베딩 — 판정 모델과 다른 컨텍스트(임베딩 켬 · 평균 풀링 · 512), 한 번에 하나,
 * 결과 L2 정규화, 512토큰을 넘는 글은 앞쪽 토큰만.
 */
import { initLlama } from 'llama.rn';
import { Platform } from 'react-native';

import { EmbedAbortedError } from '@/features/policy/embedding/embedder';
import {
  EMBED_MAX_CHARS,
  EMBED_MAX_TOKENS,
  LlamaEmbedder,
} from '@/features/policy/embedding/llama-embedder';

const embedding = jest.fn();
const tokenize = jest.fn();
const detokenize = jest.fn();
const release = jest.fn(() => Promise.resolve());

function make(dims = 3) {
  return new LlamaEmbedder({
    modelPath: '/models-embedding/e5.gguf',
    modelId: 'e5',
    dims,
    nCtx: 512,
  });
}

beforeEach(() => {
  embedding.mockReset().mockResolvedValue({ embedding: [3, 0, 4] });
  tokenize.mockReset().mockImplementation(async (text: string) => ({
    tokens: [...text].map((_, k) => k),
  }));
  detokenize.mockReset().mockResolvedValue('앞쪽');
  release.mockClear();
  (initLlama as jest.Mock)
    .mockReset()
    .mockResolvedValue({ embedding, tokenize, detokenize, release });
});

it('임베딩 컨텍스트를 B200 대조와 같은 설정으로 따로 올린다', async () => {
  await make().embed('query: 안녕');
  expect(initLlama).toHaveBeenCalledTimes(1);
  expect(initLlama).toHaveBeenCalledWith({
    model: '/models-embedding/e5.gguf',
    embedding: true,
    pooling_type: 'mean',
    n_ctx: 512,
    n_batch: 512,
    n_ubatch: 512,
    n_threads: 2,
    use_mmap: true,
    n_gpu_layers: Platform.OS === 'ios' ? 99 : 0,
  });
  expect(embedding).toHaveBeenCalledWith('query: 안녕');
});

it('결과를 L2 정규화한 Float32Array 로', async () => {
  const v = await make().embed('passage: 규칙');
  expect(v).toBeInstanceOf(Float32Array);
  expect(Array.from(v)).toEqual([Math.fround(0.6), 0, Math.fround(0.8)]);
});

it('한 번에 하나씩 — 모델은 한 번만 올린다', async () => {
  let active = 0;
  let most = 0;
  embedding.mockImplementation(async () => {
    active += 1;
    most = Math.max(most, active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return { embedding: [1, 0, 0] };
  });
  const e = make();
  await Promise.all([e.embed('a'), e.embed('b'), e.embed('c')]);
  expect(most).toBe(1);
  expect(embedding.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
  expect(initLlama).toHaveBeenCalledTimes(1);
});

it('512토큰을 넘는 글은 앞쪽 토큰만 넣는다(HF 자름과 같게)', async () => {
  const long = '가'.repeat(EMBED_MAX_TOKENS + 10);
  await make().embed(long);
  expect(detokenize).toHaveBeenCalledWith(Array.from({ length: EMBED_MAX_TOKENS }, (_, k) => k));
  expect(embedding).toHaveBeenCalledWith('앞쪽');
});

it('영어처럼 토큰 하나가 긴 글도 509토큰까지는 자르지 않고 토큰으로 본다(HF max_length 와 같게)', async () => {
  // 낱말 하나가 토큰 하나인 3,000자 영어 — 앞에서 코드 포인트로 자르면 509토큰에 못 미친다.
  expect(EMBED_MAX_CHARS).toBeGreaterThanOrEqual(EMBED_MAX_TOKENS * 16);
  const english = 'confidential '.repeat(240);
  tokenize.mockImplementationOnce(async (text: string) => ({
    tokens: text.split(' ').map((_, k) => k),
  }));
  await make().embed(english);
  expect(tokenize).toHaveBeenCalledWith(english);
});

it('짧은 글은 그대로, 아주 긴 글은 먼저 코드 포인트로 자른다', async () => {
  const e = make();
  await e.embed('짧은 글');
  expect(detokenize).not.toHaveBeenCalled();
  const emoji = String.fromCodePoint(0x1f600);
  tokenize.mockResolvedValueOnce({ tokens: [1, 2] });
  await e.embed(emoji.repeat(EMBED_MAX_CHARS + 5));
  expect([...tokenize.mock.calls[1][0]]).toHaveLength(EMBED_MAX_CHARS);
});

it('차원이 다르거나 길이 0 이면 던진다(검색을 건너뛴다)', async () => {
  const e = make();
  embedding.mockResolvedValueOnce({ embedding: [1, 0] });
  await expect(e.embed('a')).rejects.toThrow('dims');
  embedding.mockResolvedValueOnce({ embedding: [0, 0, 0] });
  await expect(e.embed('b')).rejects.toThrow('empty');
  // 실패해도 다음 호출은 돈다.
  await expect(e.embed('c')).resolves.toHaveLength(3);
});

it('취소된 호출은 계산하지 않는다', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(make().embed('a', controller.signal)).rejects.toBeInstanceOf(EmbedAbortedError);
  expect(embedding).not.toHaveBeenCalled();
});

it('release 는 돌던 계산이 끝난 뒤에 풀고, 줄 선 호출은 돌지 않는다', async () => {
  let finish: (v: unknown) => void = () => undefined;
  embedding.mockImplementationOnce(() => new Promise((r) => (finish = r)));
  const e = make();
  const first = e.embed('a');
  const queued = e.embed('b');
  await new Promise((r) => setTimeout(r, 0));
  const releasing = e.release();
  expect(release).not.toHaveBeenCalled();
  finish({ embedding: [1, 0, 0] });
  // 돌던 호출은 결과를 버린다(내린 뒤라).
  await expect(first).rejects.toBeInstanceOf(EmbedAbortedError);
  await expect(queued).rejects.toBeInstanceOf(EmbedAbortedError);
  await releasing;
  expect(release).toHaveBeenCalledTimes(1);
  expect(embedding).toHaveBeenCalledTimes(1);
  // 다시 부르면 다시 올린다.
  await e.embed('c');
  expect(initLlama).toHaveBeenCalledTimes(2);
});

it('모델 올리기에 실패하면 다음 호출에서 다시 시도한다', async () => {
  (initLlama as jest.Mock).mockRejectedValueOnce(new Error('oom'));
  const e = make();
  await expect(e.embed('a')).rejects.toThrow('oom');
  await expect(e.embed('b')).resolves.toHaveLength(3);
});
