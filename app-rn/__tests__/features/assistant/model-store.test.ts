import { getFreeDiskStorageAsync, getInfoAsync, moveAsync } from 'expo-file-system/legacy';
import { Platform } from 'react-native';

import {
  MODEL_SPACE_MARGIN,
  ModelDownloadPausedError,
  ModelNoSpaceError,
  ModelStore,
  serverModelSource,
  type ModelManifest,
} from '@/features/assistant/engine/model-store';
import { modelSpec } from '@/features/assistant/engine/model-registry';

/**
 * 모델 저장소 — 파일 시스템을 메모리 맵으로 바꿔 받기 · 이어받기 · 확인 흐름만 본다.
 * 진짜 다운로드 · md5 계산은 네이티브(expo-file-system)가 한다.
 */

type FakeFile = { size: number; md5: string; text?: string };
const mockFiles = new Map<string, FakeFile>();
let mockNextDownload: { status: number; size: number; md5: string } | null = null;
let mockResumeWorks = true;
let mockResumeStatus = 206;
/** 이어받기 중에 멈춤을 흉내 — resumeAsync 가 결과 없이 끝난다(Expo 문서). */
let mockPauseDuringResume: (() => Promise<void>) | null = null;
/** 받기 · 이어받기 응답을 바꾼다(끊김 · 오류 본문) — 없으면 `mockNextDownload` 로 다 받는다. */
let mockDownloadImpl: ((fileUri: string) => Promise<object | undefined>) | null = null;
let mockResumeImpl: ((fileUri: string) => Promise<object | undefined>) | null = null;
/** 남은 공간 — null 이면 못 잰다. */
let mockFree: number | null = null;
/** 폴더 읽기 · 파일 지우기 실패를 흉내 낸다. */
let mockListFails = false;
let mockUndeletable = new Set<string>();
const mockCreated: {
  url: string;
  resumeData?: string;
  headers?: Record<string, string>;
  md5?: boolean;
}[] = [];
const mockRequest = jest.fn();
let mockToken: string | null = 'tok';
jest.mock('@/api/client', () => ({
  apiClient: { request: (...a: unknown[]) => mockRequest(...a) },
  getAuthToken: () => mockToken,
  serverBaseUrl: 'https://dev.example',
}));

// iOS 해시(새 File API, 조각 읽기) — 테스트는 iOS 로 돈다(안드로이드는 `asAndroid`).
jest.mock('expo-file-system', () => ({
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
  documentDirectory: 'file:///doc/',
  getInfoAsync: jest.fn(async (uri: string, opts?: { md5?: boolean }) => {
    const f = mockFiles.get(uri);
    return f
      ? { exists: true, size: f.size, ...(opts?.md5 ? { md5: f.md5 } : {}) }
      : { exists: false };
  }),
  getFreeDiskStorageAsync: jest.fn(async () => {
    if (mockFree === null) throw new Error('cannot determine disk capacity');
    return mockFree;
  }),
  makeDirectoryAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async (uri: string) => {
    if (mockUndeletable.has(uri)) throw new Error('permission denied');
    mockFiles.delete(uri);
  }),
  readDirectoryAsync: jest.fn(async (dir: string) => {
    if (mockListFails) throw new Error('cannot read directory');
    return [...mockFiles.keys()]
      .filter((uri) => uri.startsWith(dir) && !uri.slice(dir.length).includes('/'))
      .map((uri) => uri.slice(dir.length));
  }),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    mockFiles.set(to, mockFiles.get(from)!);
    mockFiles.delete(from);
  }),
  readAsStringAsync: jest.fn(async (uri: string) => mockFiles.get(uri)?.text ?? ''),
  writeAsStringAsync: jest.fn(
    async (uri: string, text: string) =>
      void mockFiles.set(uri, { size: text.length, md5: '', text }),
  ),
  createDownloadResumable: jest.fn(
    (
      url: string,
      fileUri: string,
      o: { headers?: Record<string, string>; md5?: boolean },
      cb?: (p: object) => void,
      resumeData?: string,
    ) => {
      mockCreated.push({ url, resumeData, headers: o.headers, md5: o.md5 });
      const finish = () => {
        const d = mockNextDownload!;
        mockFiles.set(fileUri, { size: d.size, md5: d.md5 });
        cb?.({ totalBytesWritten: d.size, totalBytesExpectedToWrite: d.size });
        // 안드로이드 네이티브는 `md5: true` 면 받은 파일의 md5 를 같이 돌려준다.
        return { status: d.status, uri: fileUri, ...(o.md5 ? { md5: d.md5 } : {}) };
      };
      return {
        downloadAsync: jest.fn(async () =>
          mockDownloadImpl ? mockDownloadImpl(fileUri) : finish(),
        ),
        resumeAsync: jest.fn(async () => {
          if (mockPauseDuringResume) {
            await mockPauseDuringResume();
            return undefined;
          }
          if (mockResumeImpl) return mockResumeImpl(fileUri);
          if (!mockResumeWorks) throw new Error('expired');
          const r = finish();
          return { ...r, status: mockResumeStatus };
        }),
        pauseAsync: jest.fn(async () => ({ resumeData: 'RESUME' })),
      };
    },
  ),
}));

const spec = { ...modelSpec(), bytes: 100, md5: '' };
const manifest = (over: Partial<ModelManifest> = {}): ModelManifest => ({
  id: spec.id,
  bytes: 100,
  md5: 'abc',
  url: 'https://s3.example/model?sig=1',
  headers: {},
  ...over,
});
const PART = `file:///doc/models/${spec.file}.part`;
const RESUME = `file:///doc/models/${spec.file}.resume.json`;
const flush = () => new Promise((r) => setTimeout(r, 0));

const originalOs = Platform.OS;
function asAndroid() {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
}

beforeEach(() => {
  mockFiles.clear();
  mockCreated.length = 0;
  mockResumeWorks = true;
  mockResumeStatus = 206;
  mockPauseDuringResume = null;
  mockDownloadImpl = null;
  mockResumeImpl = null;
  mockFree = 10e9;
  mockListFails = false;
  mockUndeletable = new Set();
  mockNextDownload = { status: 200, size: 100, md5: 'abc' };
});
afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOs });
});

const store = (m: ModelManifest = manifest()) =>
  new ModelStore(spec, { source: { manifest: async () => m }, dir: 'file:///doc/models/' });

describe('ModelStore', () => {
  it('처음에는 없음 → 받고 md5 확인 뒤 제자리 · 다시 부르면 받지 않는다', async () => {
    const s = store();
    expect(await s.state()).toEqual({ kind: 'absent' });
    const progress = jest.fn();
    const path = await s.download(progress);
    expect(path).toBe(`file:///doc/models/${spec.file}`);
    expect(await s.state()).toEqual({ kind: 'ready', path });
    expect(progress).toHaveBeenLastCalledWith(100, 100);
    // iOS 옛 API 의 md5 는 파일 전체를 메모리에 올린다 — 끄고 새 File API 로 확인한다.
    expect(mockCreated[0].md5).toBe(false);
    await s.download();
    expect(mockCreated).toHaveLength(1);
  });

  it('md5 가 다르면 지우고 실패', async () => {
    mockNextDownload = { status: 200, size: 100, md5: 'zzz' };
    const s = store();
    await expect(s.download()).rejects.toThrow('md5');
    expect(await s.state()).toEqual({ kind: 'absent' });
  });

  it('서버 모델이 앱이 기대하는 버전 · 크기가 아니면 받지 않는다', async () => {
    await expect(store(manifest({ id: 'other' })).download()).rejects.toThrow('server model');
    await expect(store(manifest({ bytes: 5 })).download()).rejects.toThrow('server model');
    expect(mockCreated).toHaveLength(0);
  });

  it('iOS — 이어받기 정보가 있으면 이어서 받고, 이어받기가 실패하면(정보를 다시 못 씀) 처음부터', async () => {
    mockFiles.set(RESUME, { size: 6, md5: '', text: 'RESUME' });
    mockFiles.set(PART, { size: 40, md5: '' });
    expect(await store().state()).toEqual({ kind: 'partial', received: 40, total: 100 });

    mockResumeWorks = false;
    await store().download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['RESUME', undefined]);
    expect(mockFiles.has(RESUME)).toBe(false);
  });

  it('이어받기가 HTTP 오류(만료된 서명 403)로 끝나면 이어받기 정보를 버리고 새 주소로 처음부터', async () => {
    mockFiles.set(RESUME, { size: 6, md5: '', text: 'RESUME' });
    mockResumeStatus = 403;
    await store().download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['RESUME', undefined]);
    expect(await store().state()).toMatchObject({ kind: 'ready' });
  });

  it('이어받는 중에 멈추면 새로 받지 않고 멈춤으로 끝난다(이어받기 정보는 남는다)', async () => {
    mockFiles.set(RESUME, { size: 6, md5: '', text: 'RESUME' });
    const s = store();
    mockPauseDuringResume = () => s.pause();
    await expect(s.download()).rejects.toBeInstanceOf(ModelDownloadPausedError);
    expect(mockCreated).toHaveLength(1);
    expect(mockFiles.has(RESUME)).toBe(true);
  });

  it('iOS — 조각이 아직 .part 로 안 옮겨졌어도 이어받기 정보가 있으면 받던 중', async () => {
    mockFiles.set(RESUME, { size: 6, md5: '', text: 'RESUME' });
    expect(await store().state()).toEqual({ kind: 'partial', received: 0, total: 100 });
  });

  it('서버 오류 상태면 실패하고 오류 본문이 담긴 .part 는 지운다', async () => {
    mockNextDownload = { status: 403, size: 7, md5: '' };
    await expect(store().download()).rejects.toThrow('403');
    expect(mockFiles.has(PART)).toBe(false);
  });

  it('iOS — 받다 끊기면 받던 작업을 놓는다(조각은 URLSession 임시 폴더에 있어 다음엔 처음부터)', async () => {
    mockDownloadImpl = async () => {
      throw new Error('connection reset');
    };
    const s = store();
    await expect(s.download()).rejects.toThrow('connection reset');
    expect(await s.state()).toEqual({ kind: 'absent' });
  });

  it('지우기는 파일 · 받던 조각 · 이어받기 정보를 모두 지운다', async () => {
    const s = store();
    await s.download();
    await s.remove();
    expect(mockFiles.size).toBe(0);
  });

  it('주소를 묻는 사이 멈추면 받기를 시작하지 않는다', async () => {
    let answer: (m: ModelManifest) => void = () => undefined;
    const s = new ModelStore(spec, {
      source: { manifest: () => new Promise((r) => (answer = r)) },
      dir: 'file:///doc/models/',
    });
    const downloading = s.download();
    await flush();
    await s.pause();
    answer(manifest());
    await expect(downloading).rejects.toBeInstanceOf(ModelDownloadPausedError);
    expect(mockCreated).toHaveLength(0);
  });

  it('받은 매니페스트의 헤더를 받기 요청에 싣는다', async () => {
    await store(manifest({ headers: { Authorization: 'Bearer tok' } })).download();
    expect(mockCreated[0].headers).toEqual({ Authorization: 'Bearer tok' });
  });

  it('다 받고 확인 전에 멈췄으면(.part 가 다 찼다) 다시 받지 않고 확인만', async () => {
    mockFiles.set(PART, { size: 100, md5: 'abc' });
    await store().download();
    expect(mockCreated).toHaveLength(0);
    expect(await store().state()).toMatchObject({ kind: 'ready' });
  });
});

describe('ModelStore — 옛 모델 지우기', () => {
  const DIR = 'file:///doc/models/';
  const OLD = `${DIR}qwen3.5-0.8b-q8_0.gguf`;
  const file = { size: 1, md5: '' };
  const leftovers = [OLD, `${OLD}.part`, `${OLD}.resume.json`, `${DIR}older.gguf`];

  it('다른 모델과 그 받던 조각 · 이어받기 정보를 지운다', async () => {
    for (const uri of leftovers) mockFiles.set(uri, file);
    const path = await store().download();
    expect([...mockFiles.keys()]).toEqual([path]);
  });

  it('keep 에 든 옛 모델(받는 동안 대신 쓰는 것)은 받는 동안 남기고, 다 받으면 지운다', async () => {
    const KEPT = `${DIR}student-ep-old.gguf`;
    mockFiles.set(KEPT, file);
    mockFiles.set(OLD, file);
    let keptDuring = false;
    (getFreeDiskStorageAsync as jest.Mock).mockImplementationOnce(async () => {
      keptDuring = mockFiles.has(KEPT) && !mockFiles.has(OLD);
      return 10e9;
    });
    const path = await store().download(undefined, { keep: ['student-ep-old.gguf'] });
    expect(keptDuring).toBe(true);
    expect([...mockFiles.keys()]).toEqual([path]);
  });

  it('keep 때문에 공간이 모자라면 남긴 옛 모델도 지우고 다시 잰다', async () => {
    const KEPT = `${DIR}student-ep-old.gguf`;
    mockFiles.set(KEPT, file);
    const free = async () => (mockFiles.has(KEPT) ? 0 : 10e9);
    (getFreeDiskStorageAsync as jest.Mock)
      .mockImplementationOnce(free)
      .mockImplementationOnce(free);
    const path = await store().download(undefined, { keep: ['student-ep-old.gguf'] });
    expect([...mockFiles.keys()]).toEqual([path]);
  });

  it('cleanupAfter 가 거짓이면 다 받은 뒤 아무것도 지우지 않는다 — 지우기 바로 전에 본다', async () => {
    const KEPT = `${DIR}student-ep-old.gguf`;
    mockFiles.set(KEPT, file);
    mockFiles.set(OLD, file);
    let current = true;
    const cleanupAfter = jest.fn(() => current);
    (getFreeDiskStorageAsync as jest.Mock).mockImplementationOnce(async () => {
      // 받는 사이 지금 모델이 바뀌었다(되돌리기).
      current = false;
      return 10e9;
    });
    const path = await store().download(undefined, { keep: ['student-ep-old.gguf'], cleanupAfter });
    expect(cleanupAfter).toHaveBeenCalledTimes(1);
    // 받기 전에 지운 쓰지 못하는 옛 파일은 그대로 지워졌고, 남긴 옛 모델은 남는다.
    expect([...mockFiles.keys()].sort()).toEqual([KEPT, path].sort());
  });

  it('이미 받은 모델이어도 cleanupAfter 가 거짓이면 남긴 옛 모델을 지우지 않는다', async () => {
    const KEPT = `${DIR}student-ep-old.gguf`;
    const s = store();
    mockFiles.set(s.path, { size: 100, md5: 'abc' });
    mockFiles.set(KEPT, file);
    await s.download(undefined, { keep: ['student-ep-old.gguf'], cleanupAfter: () => false });
    expect([...mockFiles.keys()].sort()).toEqual([KEPT, s.path].sort());
  });

  it('공간이 모자라도 cleanupAfter 가 거짓이면 남긴 옛 모델을 지우지 않고 공간 부족으로 끝난다', async () => {
    const KEPT = `${DIR}student-ep-old.gguf`;
    mockFiles.set(KEPT, file);
    mockFree = 0;
    await expect(
      store().download(undefined, { keep: ['student-ep-old.gguf'], cleanupAfter: () => false }),
    ).rejects.toBeInstanceOf(ModelNoSpaceError);
    expect(mockFiles.has(KEPT)).toBe(true);
  });

  it('바깥에서 keep 을 주면 그 모델 파일 · 받던 조각은 남긴다', async () => {
    const KEPT = `${DIR}student-ep-old.gguf`;
    for (const uri of [KEPT, `${KEPT}.part`, OLD]) mockFiles.set(uri, file);
    await store().removeOtherModels(['student-ep-old.gguf']);
    expect([...mockFiles.keys()].sort()).toEqual([KEPT, `${KEPT}.part`].sort());
  });

  it('공간을 재기 전에 지운다 — 쓰지 못하는 옛 모델 때문에 받기가 막히지 않는다', async () => {
    mockFiles.set(OLD, file);
    (getFreeDiskStorageAsync as jest.Mock).mockImplementationOnce(async () =>
      mockFiles.has(OLD) ? 0 : 10e9,
    );
    const path = await store().download();
    expect([...mockFiles.keys()]).toEqual([path]);
  });

  it('이미 받은 모델이 있어도 남은 옛 모델을 지운다 — 지우기 전에 앱이 죽은 경우', async () => {
    const s = store();
    mockFiles.set(s.path, { size: 100, md5: 'abc' });
    mockFiles.set(OLD, file);
    await expect(s.download()).resolves.toBe(s.path);
    expect([...mockFiles.keys()]).toEqual([s.path]);
  });

  it('모델 파일이 아닌 것 · 모델 폴더 밖의 것은 건드리지 않는다', async () => {
    const kept = [
      `${DIR}notes.txt`,
      `${DIR}backup.part`,
      `${DIR}gguf`,
      'file:///doc/other/old.gguf',
      `${DIR}nested/old.gguf`,
    ];
    for (const uri of [OLD, ...kept]) mockFiles.set(uri, file);
    const path = await store().download();
    expect([...mockFiles.keys()].sort()).toEqual([...kept, path].sort());
  });

  it('다른 모델이 남았는지 안다 — 이 모델의 파일 · 모델이 아닌 파일은 세지 않는다', async () => {
    const s = store();
    for (const uri of [s.path, `${s.path}.part`, `${s.path}.resume.json`, `${DIR}notes.txt`]) {
      mockFiles.set(uri, file);
    }
    await expect(s.hasOtherModel()).resolves.toBe(false);
    mockFiles.set(OLD, file);
    await expect(s.hasOtherModel()).resolves.toBe(true);
  });

  it('받다 만 옛 모델 조각도 다른 모델로 친다 — 지울 것과 같은 기준이다', async () => {
    mockFiles.set(`${OLD}.part`, file);
    await expect(store().hasOtherModel()).resolves.toBe(true);
  });

  it('폴더를 읽지 못하면 다른 모델이 없는 것으로 친다', async () => {
    mockFiles.set(OLD, file);
    mockListFails = true;
    await expect(store().hasOtherModel()).resolves.toBe(false);
  });

  it('바깥에서 지워도 다른 모델만 지운다 — 이 모델 · 받던 조각은 남는다', async () => {
    const s = store();
    const kept = [s.path, `${s.path}.part`, `${s.path}.resume.json`, `${DIR}notes.txt`];
    for (const uri of [OLD, `${OLD}.part`, `${OLD}.resume.json`, ...kept]) {
      mockFiles.set(uri, file);
    }
    await s.removeOtherModels();
    expect([...mockFiles.keys()].sort()).toEqual([...kept].sort());
  });

  it('지우기가 실패해도 던지지 않는다', async () => {
    mockFiles.set(OLD, file);
    mockUndeletable.add(OLD);
    await expect(store().removeOtherModels()).resolves.toBeUndefined();
    expect(mockFiles.has(OLD)).toBe(true);
  });

  it('md5 확인에 실패해도 옛 모델은 이미 지웠다 — 이 앱은 그 파일을 쓸 수 없다', async () => {
    mockFiles.set(OLD, file);
    mockNextDownload = { status: 200, size: 100, md5: 'zzz' };
    await expect(store().download()).rejects.toThrow('md5');
    expect(mockFiles.has(OLD)).toBe(false);
  });

  it('공간이 모자라 끝나도 옛 모델은 이미 지웠다', async () => {
    mockFiles.set(OLD, file);
    mockFree = 0;
    await expect(store().download()).rejects.toBeInstanceOf(ModelNoSpaceError);
    expect(mockFiles.has(OLD)).toBe(false);
  });

  it('멈춰서 끝나도 옛 모델은 이미 지웠다', async () => {
    mockFiles.set(OLD, file);
    mockFiles.set(RESUME, { size: 6, md5: '', text: 'RESUME' });
    const s = store();
    mockPauseDuringResume = () => s.pause();
    await expect(s.download()).rejects.toBeInstanceOf(ModelDownloadPausedError);
    expect(mockFiles.has(OLD)).toBe(false);
  });

  it('제자리로 옮기지 못하면 받은 파일을 두고, 다음 받기는 확인만 해서 끝낸다', async () => {
    (moveAsync as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const s = store();
    await expect(s.download()).rejects.toThrow('disk full');
    expect(mockFiles.has(PART)).toBe(true);
    const made = mockCreated.length;
    await expect(s.download()).resolves.toBe(s.path);
    expect(mockCreated).toHaveLength(made);
  });

  it('폴더를 못 읽어도 받기는 성공이다', async () => {
    mockFiles.set(OLD, file);
    mockListFails = true;
    const path = await store().download();
    expect(await store().state()).toEqual({ kind: 'ready', path });
    expect(mockFiles.has(OLD)).toBe(true);
  });

  it('하나를 못 지워도 받기는 성공이고 나머지는 지운다', async () => {
    for (const uri of leftovers) mockFiles.set(uri, file);
    mockUndeletable = new Set([OLD]);
    const path = await store().download();
    expect([...mockFiles.keys()].sort()).toEqual([OLD, path].sort());
  });
});

describe('ModelStore — 남은 공간', () => {
  it('남은 공간이 모자라면 받기를 시작하지 않고 비워야 할 크기를 알려 준다', async () => {
    mockFree = MODEL_SPACE_MARGIN + 50; // 100 바이트를 받기에 50 모자란다
    const err = await store()
      .download()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelNoSpaceError);
    expect((err as ModelNoSpaceError).freeUp).toBe(50);
    expect(mockCreated).toHaveLength(0);
  });

  it('공간을 못 재면 그냥 받는다', async () => {
    mockFree = null;
    await store().download();
    expect(mockCreated).toHaveLength(1);
  });

  it('안드로이드 — 이어받을 때는 남은 만큼만 있으면 된다', async () => {
    asAndroid();
    mockFiles.set(PART, { size: 40, md5: '' });
    mockFree = MODEL_SPACE_MARGIN + 60;
    await store().download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['40']);
  });
});

describe('ModelStore — 안드로이드 이어받기', () => {
  beforeEach(asAndroid);

  it('이어받다 네트워크가 끊기면 .part 를 두고 실패, 다음 받기는 지금 .part 크기부터 잇는다', async () => {
    mockFiles.set(RESUME, { size: 2, md5: '', text: '40' });
    mockFiles.set(PART, { size: 40, md5: '' });
    mockResumeImpl = async (uri) => {
      mockFiles.set(uri, { size: 70, md5: '' }); // 끊기기 전까지 받은 30 바이트는 붙어 있다
      throw new Error('timeout');
    };
    const s = store();
    await expect(s.download()).rejects.toThrow('timeout');
    expect(await s.state()).toEqual({ kind: 'partial', received: 70, total: 100 });

    mockResumeImpl = null;
    await s.download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['40', '70']);
    expect(await s.state()).toMatchObject({ kind: 'ready' });
  });

  it('처음 받다 끊겨도(이어받기 정보 없음) 받은 데부터 잇는다', async () => {
    mockDownloadImpl = async (uri) => {
      mockFiles.set(uri, { size: 60, md5: '' });
      throw new Error('connection reset');
    };
    const s = store();
    await expect(s.download()).rejects.toThrow('connection reset');
    expect(mockFiles.has(RESUME)).toBe(false);
    expect(await s.state()).toEqual({ kind: 'partial', received: 60, total: 100 });

    mockDownloadImpl = null;
    await s.download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual([undefined, '60']);
  });

  it('저장한 이어받기 값이 아니라 지금 .part 크기부터 — 멈춘 뒤 더 써진 바이트를 겹쳐 받지 않는다', async () => {
    mockFiles.set(RESUME, { size: 2, md5: '', text: '40' });
    mockFiles.set(PART, { size: 48, md5: '' });
    await store().download();
    expect(mockCreated[0].resumeData).toBe('48');
  });

  it('멈춘 작업이 쓰기를 다 끝낸 뒤에 .part 크기를 잰다', async () => {
    let finishOld: () => void = () => undefined;
    mockDownloadImpl = (uri) => {
      mockFiles.set(uri, { size: 30, md5: '' });
      return new Promise<undefined>((r) => (finishOld = () => r(undefined)));
    };
    const s = store();
    const first = s.download();
    await flush();
    await s.pause();
    mockDownloadImpl = null;
    const second = s.download();
    await flush();
    // 앞 작업이 아직 끝나지 않았다 — 크기를 재지 않고 기다린다.
    expect(mockCreated).toHaveLength(1);
    mockFiles.set(PART, { size: 34, md5: '' }); // 멈춘 뒤 버퍼에서 더 쓴 바이트
    finishOld();
    await expect(first).rejects.toBeInstanceOf(ModelDownloadPausedError);
    await second;
    expect(mockCreated[1].resumeData).toBe('34');
  });

  it('이어받기가 403(만료된 서명)이면 오류 본문이 붙은 .part 를 버리고 처음부터', async () => {
    mockFiles.set(PART, { size: 40, md5: '' });
    mockResumeImpl = async (uri) => {
      mockFiles.set(uri, { size: 340, md5: '' });
      return { status: 403, uri };
    };
    await store().download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['40', undefined]);
    expect(await store().state()).toMatchObject({ kind: 'ready' });
  });

  it('서버가 Range 를 무시하고 200 으로 통째로 보내 뒤에 붙었으면 처음부터', async () => {
    mockFiles.set(PART, { size: 40, md5: '' });
    mockResumeImpl = async (uri) => {
      mockFiles.set(uri, { size: 140, md5: 'zzz' });
      return { status: 200, uri, md5: 'zzz' };
    };
    await store().download();
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['40', undefined]);
    expect(await store().state()).toMatchObject({ kind: 'ready' });
  });

  it('본문 없이 끝난 일시 오류(503)는 .part 를 두고 실패 · 오류 본문이 붙었으면 처음부터', async () => {
    mockFiles.set(PART, { size: 40, md5: '' });
    mockResumeImpl = async (uri) => ({ status: 503, uri });
    await expect(store().download()).rejects.toThrow('503');
    expect(mockFiles.get(PART)?.size).toBe(40);
    expect(mockCreated).toHaveLength(1);

    mockResumeImpl = async (uri) => {
      mockFiles.set(uri, { size: 45, md5: '' });
      return { status: 503, uri };
    };
    mockNextDownload = { status: 503, size: 5, md5: '' };
    await expect(store().download()).rejects.toThrow('503');
    expect(mockCreated.map((c) => c.resumeData)).toEqual(['40', '40', undefined]);
    // 새로 받은 오류 본문도 다음 받기가 잇지 않게 지웠다.
    expect(mockFiles.has(PART)).toBe(false);
  });

  it('md5 는 받는 작업이 계산한 값으로 확인한다 — 받은 뒤 파일을 다시 해시하지 않는다', async () => {
    jest.mocked(getInfoAsync).mockClear();
    await store().download();
    expect(mockCreated[0].md5).toBe(true);
    expect(getInfoAsync).not.toHaveBeenCalledWith(expect.anything(), { md5: true });
    expect(await store().state()).toMatchObject({ kind: 'ready' });

    mockFiles.clear();
    mockNextDownload = { status: 200, size: 100, md5: 'zzz' };
    await expect(store().download()).rejects.toThrow('md5');
    expect(mockFiles.has(PART)).toBe(false);
  });
});

describe('serverModelSource', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    mockToken = 'tok';
  });

  it('앱이 아는 모델 id 로 묻고, 서버 중계 주소면 서버 주소 · 로그인 토큰을 붙인다', async () => {
    mockRequest.mockResolvedValue({
      id: 'qwen3.5-0.8b-q8_0',
      bytes: 100,
      md5: 'abc',
      url: '/ai/models/qwen3.5-0.8b-q8_0/content',
      requires_auth: true,
    });
    const m = await serverModelSource.manifest('qwen3.5-0.8b-q8_0');
    expect(mockRequest).toHaveBeenCalledWith(
      '/ai/model',
      expect.objectContaining({ query: { id: 'qwen3.5-0.8b-q8_0' } }),
    );
    expect(m).toEqual({
      id: 'qwen3.5-0.8b-q8_0',
      bytes: 100,
      md5: 'abc',
      url: 'https://dev.example/ai/models/qwen3.5-0.8b-q8_0/content',
      headers: { Authorization: 'Bearer tok' },
    });
  });

  it('S3 서명 주소면 그대로, 토큰을 붙이지 않는다', async () => {
    mockRequest.mockResolvedValue({
      id: 'm',
      bytes: 1,
      md5: 'abc',
      url: 'https://s3.example/ai-models/abc?sig=1',
      requires_auth: false,
    });
    const m = await serverModelSource.manifest('m');
    expect(m.url).toBe('https://s3.example/ai-models/abc?sig=1');
    expect(m.headers).toEqual({});
  });
});
