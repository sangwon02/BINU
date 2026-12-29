/**
 * 모델 레지스트리 — 판정 종류(`tasks`)와 카드 검색 모델 항목.
 */
import {
  DEFAULT_EMBEDDING_MODEL_ID,
  DEFAULT_MODEL_ID,
  EMBEDDING_MODELS,
  MODELS,
  embeddingModelAvailable,
  embeddingModelSpec,
  modelSpec,
  modelSupports,
  modelTasks,
  sessionFormat,
} from '@/features/assistant/engine/model-registry';

describe('tasks', () => {
  it('모델마다 배운 판정 — 보안 파일 판정(pol)은 pol1 만', () => {
    const tasks = Object.fromEntries(
      Object.values(MODELS).map((spec) => [spec.id, modelTasks(spec)]),
    );
    expect(tasks).toEqual({
      'qwen3.5-0.8b-q8_0': ['v1'],
      'student-v1-q3-0.6b-lr5e-5-q8_0': ['v1'],
      'student-ep3-q35-0.8b-s1-q8_0': ['ep'],
      'student-pol1-q35-0.8b-q8_0': ['ep', 'pol'],
    });
  });

  it('앱 기본 모델(ep3)은 에피소드 일정 판정만 — pol2 전까지 보안 파일 판정의 AI 단계는 꺼진다', () => {
    expect(DEFAULT_MODEL_ID).toBe('student-ep3-q35-0.8b-s1-q8_0');
    expect(modelSupports(modelSpec(), 'pol')).toBe(false);
    expect(modelSupports(modelSpec(), 'ep')).toBe(true);
    expect(modelSupports(modelSpec(), 'v1')).toBe(false);
  });

  it('pol1 은 에피소드 일정 판정과 보안 파일 판정을 같이 한다(기본이 되면 AI 단계가 켜진다)', () => {
    const pol1 = modelSpec('student-pol1-q35-0.8b-q8_0');
    expect(modelSupports(pol1, 'pol')).toBe(true);
    expect(modelSupports(pol1, 'ep')).toBe(true);
    expect(modelSupports(pol1, 'v1')).toBe(false);
  });

  it('배운 판정에는 템플릿이 정한 일정 입력 형식이 들어 있다 — 분석기가 넣는 입력을 모델이 안다', () => {
    for (const spec of Object.values(MODELS)) {
      expect(modelTasks(spec)).toContain(sessionFormat(spec.template));
    }
  });

  it('적지 않은 항목은 v1 로 본다', () => {
    expect(modelTasks({})).toEqual(['v1']);
    expect(modelSupports({}, 'pol')).toBe(false);
    expect(modelSupports({ tasks: ['v1', 'pol'] }, 'pol')).toBe(true);
    expect(modelSupports({ tasks: ['ep'] }, 'v1')).toBe(false);
  });
});

describe('카드 검색 모델', () => {
  it('multilingual-e5-small q8_0 — 임베딩 · 384차원 · 512 · 평균 풀링', () => {
    const spec = embeddingModelSpec();
    expect(DEFAULT_EMBEDDING_MODEL_ID).toBe('multilingual-e5-small-q8_0');
    expect(spec).toMatchObject({
      id: 'multilingual-e5-small-q8_0',
      kind: 'embedding',
      file: 'multilingual-e5-small-q8_0.gguf',
      dims: 384,
      nCtx: 512,
      pooling: 'mean',
    });
    expect(() => embeddingModelSpec('nope')).toThrow();
  });

  it('파일 정보는 B200 · 개발 서버에 올린 GGUF 와 같다', () => {
    const spec = embeddingModelSpec();
    expect(spec.bytes).toBe(132440576);
    expect(spec.md5).toBe('7dc598bb7a4e0a51ea5fc64bcb7c60f8');
    expect(spec.sha256).toBe('ce1cad0c319d6e3949379fa7bcf86a0f66ef205ba888aaa9cd1a83ecf1760ce8');
    expect(embeddingModelAvailable(spec)).toBe(true);
  });

  it('파일 정보를 채우기 전(자리표시)에는 쓸 수 없다', () => {
    expect(embeddingModelAvailable({ bytes: 0, md5: '' })).toBe(false);
    expect(embeddingModelAvailable({ bytes: 1, md5: '' })).toBe(false);
    expect(embeddingModelAvailable({ bytes: 1, md5: 'abc' })).toBe(true);
  });

  it('판정 모델 목록(MODELS)에는 넣지 않는다', () => {
    for (const id of Object.keys(EMBEDDING_MODELS)) expect(MODELS[id]).toBeUndefined();
    expect(() => modelSpec(DEFAULT_EMBEDDING_MODEL_ID)).toThrow();
  });
});
