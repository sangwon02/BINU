/**
 * 받는 사이 되돌리기 — 진짜 모델 저장소(`ModelStore`)에 파일 시스템만 메모리 맵으로 바꿔 끼운다
 * (`model-store.test.ts` 와 같은 방식). ep3 를 쓰다 서버가 pol2 를 알려 받는 사이, 서버가 다시 ep3 로 되돌리면(더 큰
 * seq) 다 받은 뒤의 옛 모델 지우기가 되돌린 ep3 파일을 지우지 않아야 한다.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';

import { toBase64 } from '@/crypto/encoding';
import { AssistantService } from '@/features/assistant/assistant-service';
import { InMemoryAssistantDao } from '@/features/assistant/db/assistant-db';
import { CurrentModel } from '@/features/assistant/engine/current-model';
import { useModelDownloadStore } from '@/features/assistant/engine/model-download-store';
import {
  DEFAULT_MODEL_ID,
  MODELS,
  modelSpec,
  setRuntimeModels,
  type ModelSpec,
} from '@/features/assistant/engine/model-registry';
import { AI_MANIFEST_DOMAIN } from '@/features/assistant/engine/signed-manifest';

import golden from '../../fixtures/ai-manifest-golden.json';

type FakeFile = { size: number; md5: string };
const mockFiles = new Map<string, FakeFile>();
/** 받는 중인 받기를 끝낸다 — 받기가 시작되면 채워진다. */
let mockFinish: (() => void) | null = null;

const mockRequest = jest.fn();
jest.mock('@/api/client', () => ({
  ...jest.requireActual('@/api/client'),
  apiClient: { request: (...a: unknown[]) => mockRequest(...a) },
  getAuthToken: () => 'tok',
  serverBaseUrl: 'https://dev.example',
}));

jest.mock('expo-file-system', () => ({
  ...jest.requireActual('expo-file-system'),
  File: class {
    path: string;
    constructor(path: string) {
      this.path = path;
    }
    get md5() {
      return mockFiles.get(this.path)?.md5 ?? null;
    }
  },
}));

jest.mock('expo-file-system/legacy', () => ({
  ...jest.requireActual('expo-file-system/legacy'),
  documentDirectory: 'file:///doc/',
  getInfoAsync: jest.fn(async (uri: string) => {
    const f = mockFiles.get(uri);
    return f ? { exists: true, size: f.size } : { exists: false };
  }),
  getFreeDiskStorageAsync: jest.fn(async () => 10e9),
  makeDirectoryAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async (uri: string) => {
    mockFiles.delete(uri);
  }),
  readDirectoryAsync: jest.fn(async (dir: string) =>
    [...mockFiles.keys()]
      .filter((uri) => uri.startsWith(dir) && !uri.slice(dir.length).includes('/'))
      .map((uri) => uri.slice(dir.length)),
  ),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    mockFiles.set(to, mockFiles.get(from)!);
    mockFiles.delete(from);
  }),
  readAsStringAsync: jest.fn(async () => ''),
  writeAsStringAsync: jest.fn(async () => undefined),
  createDownloadResumable: jest.fn((url: string, fileUri: string) => {
    // 받을 주소 끝이 모델 id 다(아래 `mockRequest`).
    const spec = jest
      .requireActual<
        typeof import('@/features/assistant/engine/model-registry')
      >('@/features/assistant/engine/model-registry')
      .modelSpec(url.slice(url.lastIndexOf('/') + 1));
    return {
      downloadAsync: () =>
        new Promise((resolve) => {
          mockFinish = () => {
            mockFiles.set(fileUri, { size: spec.bytes, md5: spec.md5 });
            resolve({ status: 200, uri: fileUri });
          };
        }),
      resumeAsync: jest.fn(),
      pauseAsync: jest.fn(async () => ({})),
    };
  }),
}));

const SEED = hexToBytes(golden.seed_hex);
const TEST_KEYS = { [golden.kid]: golden.public_hex };
const POL2 = 'student-pol2-q35-0.8b-q8_0';
const EP3 = MODELS[DEFAULT_MODEL_ID];
const DIR = 'file:///doc/models/';
const EP3_FILE = `${DIR}${EP3.file}`;
const POL2_FILE = `${DIR}${POL2}.gguf`;

/** 앱 안 id 를 가리키는 매니페스트 — 그 항목과 같은 파일 정보. */
function pointingAt(spec: ModelSpec, seq: number) {
  const p = JSON.parse(golden.valid.payload_json);
  p.seq = seq;
  Object.assign(p.model, {
    id: spec.id,
    stage: spec.stage,
    template: spec.template,
    tasks: spec.tasks,
    bytes: spec.bytes,
    md5: spec.md5,
    sha256: spec.sha256,
  });
  const payload = new TextEncoder().encode(JSON.stringify(p));
  const domain = new TextEncoder().encode(AI_MANIFEST_DOMAIN);
  const message = new Uint8Array(domain.length + payload.length);
  message.set(domain);
  message.set(payload, domain.length);
  return {
    v: 1,
    kid: golden.kid,
    payload: toBase64(payload),
    sig: toBase64(ed25519.sign(message, SEED)),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const services: AssistantService[] = [];

/** ep3 를 받아 두고 쓰다가 서버가 pol2 를 알린 상태 — pol2 를 받는 중. */
async function downloadingPol2() {
  mockFiles.set(EP3_FILE, { size: EP3.bytes, md5: EP3.md5 });
  let served: unknown = null;
  const cm = new CurrentModel({
    storage: null,
    keys: TEST_KEYS,
    // 골든 seq 는 앱 안 바닥보다 옛것이다.
    minSeq: 0,
    fetchManifest: async () => served,
    loggedIn: () => true,
    onChange: setRuntimeModels,
  });
  const s = new AssistantService({
    openDao: async () => new InMemoryAssistantDao(),
    events: () => [],
    lowPower: () => false,
    syncCurrentModel: (o) => cm.sync(o),
  });
  services.push(s);
  await expect(s.refreshModelState()).resolves.toBe(true);
  expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);

  served = golden.valid.envelope;
  await expect(s.syncCurrentModel({ force: true })).resolves.toBe(true);
  expect(modelSpec().id).toBe(POL2);
  // pol2 를 받는 동안 앱 안 ep3 로 판정한다.
  expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);

  const done = s.downloadModel();
  for (let i = 0; i < 50 && mockFinish === null; i += 1) await flush();
  expect(mockFinish).not.toBeNull();
  expect(mockFiles.has(EP3_FILE)).toBe(true);
  return {
    s,
    done,
    serve: (env: unknown) => {
      served = env;
    },
  };
}

beforeEach(() => {
  mockFiles.clear();
  mockFinish = null;
  mockRequest.mockReset();
  // GET /ai/model?id= — 받을 주소 끝에 모델 id 를 둔다.
  mockRequest.mockImplementation(async (_path: string, opts: { query: { id: string } }) => {
    const spec = modelSpec(opts.query.id);
    return { id: spec.id, bytes: spec.bytes, md5: spec.md5, url: `https://s3.example/${spec.id}` };
  });
  useModelDownloadStore.setState({ state: { kind: 'idle' } });
});

afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.resetSession()));
  setRuntimeModels({ current: null, previous: [] });
});

it('받는 사이 ep3 로 되돌리면 다 받아도 ep3 파일을 지우지 않는다 — ep3 로 판정한다', async () => {
  const { s, done, serve } = await downloadingPol2();
  // 되돌리기 — 더 큰 seq 로 앱 안 ep3.
  serve(pointingAt(EP3, 1763251999));
  await expect(s.syncCurrentModel({ force: true })).resolves.toBe(true);
  expect(modelSpec().id).toBe(DEFAULT_MODEL_ID);

  mockFinish!();
  await done;
  await flush();
  expect(mockFiles.has(EP3_FILE)).toBe(true);
  // 받은 pol2 도 지우지 않았다 — 다음 받기 · [나중에] 가 정리한다.
  expect(mockFiles.has(POL2_FILE)).toBe(true);
  expect(s.activeModelSpec()?.id).toBe(DEFAULT_MODEL_ID);
  expect(s.usingOlderModel()).toBe(false);
  expect(s.currentEngine().id).toBe(`llama:${DEFAULT_MODEL_ID}`);
  expect(useModelDownloadStore.getState().state).toEqual({ kind: 'idle' });
});

it('바뀌지 않았으면 다 받은 뒤 남겨 둔 ep3 파일을 지우고 pol2 로 판정한다', async () => {
  const { s, done } = await downloadingPol2();
  mockFinish!();
  await done;
  expect([...mockFiles.keys()]).toEqual([POL2_FILE]);
  expect(s.activeModelSpec()?.id).toBe(POL2);
  expect(s.usingOlderModel()).toBe(false);
  expect(useModelDownloadStore.getState().state).toEqual({ kind: 'ready' });
});
