import { File } from 'expo-file-system';
import {
  createDownloadResumable,
  deleteAsync,
  documentDirectory,
  getFreeDiskStorageAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
  type DownloadProgressData,
  type DownloadResumable,
  type FileSystemDownloadResult,
} from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { z } from 'zod';

import { apiClient, getAuthToken, serverBaseUrl } from '@/api/client';
import { endpoints } from '@/api/endpoints';

/**
 * 모델 파일 저장소 — AI 를 처음 켤 때 한 번 받아 앱 데이터 폴더에 둔다.
 *
 * - 받는 곳: 서버 `GET /ai/model?id=<앱이 아는 모델 id>`(로그인 필요)가 크기 · md5 와 받을 주소를 준다 — S3
 *   서명 주소, 또는 로컬 백엔드(개발 서버)면 서버 중계 주소(`requires_auth`, 로그인 토큰을 붙인다). 서버는 파일만
 *   내려주고 모델을 돌리지 않는다. 받는 요청에 대화 내용은 없다.
 * - 두는 곳: `documentDirectory/models/` — OS 가 공간이 모자랄 때 지우는 캐시 폴더가 아니라서 앱을 다시 켜도,
 *   앱을 업데이트해도 남는다. 앱을 지우거나(안드로이드) 데이터를 지우면 다시 받는다.
 * - 끊기면 이어서 받는다. 안드로이드는 받는 대로 `.part` 에 바로 쓰므로 멈춤 · 네트워크 끊김 · 앱 종료 뒤에도
 *   **지금 `.part` 크기부터** 잇는다(`Range`). iOS 는 받는 조각이 URLSession 임시 폴더에 있어 멈출 때 받은 이어받기
 *   정보(`*.resume.json`)로만 잇는다 — 멈추지 않고 끊기거나 앱이 죽으면 처음부터. 이어받기가 HTTP 오류(만료된 서명
 *   403 · 지운 파일 404/410 · 범위 416)로 끝나면 새 주소로 처음부터 받는다.
 * - 받기 전에 남은 공간을 본다 — 남은 만큼 받고도 여유(`MODEL_SPACE_MARGIN`)가 없으면 `ModelNoSpaceError`.
 * - 다 받으면 md5 를 기기에서 확인하고 맞을 때만 제자리로 옮긴다. 800MB 를 JS 로 읽지 않고, 파일 전체를 메모리에
 *   올리지도 않는다 — 안드로이드는 받는 작업이 IO 스레드에서 같이 계산하고, iOS 는 조각으로 읽는다(`fileMd5`).
 * - 멈추면(`pause`) 이어받기 정보를 남기고 `ModelDownloadPausedError` 로 끝난다 — 처음부터 다시 받지 않는다.
 * - 받기 전에 같은 폴더의 다른 모델 파일을 지운다(`removeOtherModels`) — 쓰지 못하는 옛 모델 파일이 수백 MB 남아 공간
 *   검사를 막기 때문이다. 단 `keep` 에 든 파일(형식이 같아 새 모델을 받는 동안 대신 쓰는 옛 모델)은 다 받은 뒤에
 *   지운다 — 공간이 모자라면 그때 먼저 지운다. 라임이의 새 모델 제안(`hasOtherModel`)을 미루면 쓰지 못하는 옛 파일만
 *   지운다.
 *
 * TODO: 클라우드 백업에서 빼기(iOS isExcludedFromBackup · Android 백업 규칙) — 네이티브 설정이 필요하다.
 */

/** 서버 응답 — `url` 은 S3 서명 주소(절대) 또는 서버 중계 경로(`/ai/models/…`, `requires_auth`). */
export const serverModelManifestSchema = z.object({
  id: z.string(),
  bytes: z.number().int().positive(),
  md5: z.string().min(1),
  url: z.string().min(1),
  requires_auth: z.boolean().optional(),
});

/** 받을 것 — 절대 주소와 그 요청에 붙일 헤더. */
export interface ModelManifest {
  id: string;
  bytes: number;
  md5: string;
  url: string;
  headers: Record<string, string>;
}

/**
 * 받는 곳 — 지금은 우리 서버. 출시 때 스토어 배달(Play 의 AI 팩 · Apple 호스팅 에셋)로 바꿀 자리 — 그때 이
 * 인터페이스의 구현만 바꾸면 된다(받은 파일을 두는 곳 · 이어받기 · md5 확인 · 엔진은 그대로).
 */
export interface ModelSource {
  manifest(modelId: string): Promise<ModelManifest>;
}

export const serverModelSource: ModelSource = {
  manifest: async (modelId) => {
    const m = await apiClient.request(endpoints.aiModel, {
      query: { id: modelId },
      schema: serverModelManifestSchema,
    });
    const absolute = /^https?:\/\//.test(m.url);
    const token = m.requires_auth ? getAuthToken() : null;
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    return {
      id: m.id,
      bytes: m.bytes,
      md5: m.md5,
      url: absolute ? m.url : `${serverBaseUrl}${m.url}`,
      headers,
    };
  },
};

export type ModelState =
  | { kind: 'absent' }
  | { kind: 'partial'; received: number; total: number }
  | { kind: 'ready'; path: string };

export class ModelMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelMismatchError';
  }
}

/** 받는 중에 멈췄다(앱이 백그라운드 · 설정에서 멈춤) — 다음에 이어서 받는다. */
export class ModelDownloadPausedError extends Error {
  constructor() {
    super('model download paused');
    this.name = 'ModelDownloadPausedError';
  }
}

/** 남은 공간이 모자라 받기를 시작하지 않았다 — `freeUp` 바이트를 더 비우면 받을 수 있다. */
export class ModelNoSpaceError extends Error {
  constructor(readonly freeUp: number) {
    super(`not enough storage for the model: free up ${freeUp} bytes`);
    this.name = 'ModelNoSpaceError';
  }
}

/** 다 받은 뒤에도 남겨 둘 공간 — 앱 DB · 사진 저장 · OS 가 쓸 자리. */
export const MODEL_SPACE_MARGIN = 200 * 1024 * 1024;

/** 이어받기가 이 상태로 끝나면 주소가 죽었거나(만료된 서명 · 지운 파일) 범위가 틀렸다 — 처음부터. */
const RESTART_STATUSES = new Set([403, 404, 410, 416]);

/**
 * 파일 md5 — 조각으로 읽는 네이티브 해시. 안드로이드는 보통 받는 작업이 계산한 값을 쓴다 — 여기 옛 API
 * (`getInfoAsync`)는 엑스포 공용 스레드에서 돌아 그동안 다른 비동기 호출(보안 저장소 등)이 기다리므로 받지 않고
 * 확인만 할 때만 쓴다. iOS 옛 API 는 파일 전체를 메모리에 올린다(800MB → 앱이 죽을 수 있다). iOS 는 새
 * `File.md5`(64KB 씩)를 쓴다 — 동기라 한 번 1~2초 멈춘다(받은 직후 ‘확인 중’ 화면에서 한 번).
 */
export async function fileMd5(uri: string): Promise<string | null> {
  if (Platform.OS === 'ios') {
    try {
      return new File(uri).md5 ?? null;
    } catch {
      return null;
    }
  }
  const info = await getInfoAsync(uri, { md5: true });
  return info.exists ? (info.md5 ?? null) : null;
}

const ok = (status: number | undefined) => status !== undefined && status >= 200 && status < 300;

/**
 * 저장소가 쓰는 모델 정보 — 판정 모델(`ModelSpec`)과 카드 검색 모델(`EmbeddingModelSpec`)이 같은 길로 받는다.
 * 받는 폴더(`dir`)는 모델 종류마다 따로 둔다 — `removeOtherModels` 가 같은 폴더의 다른 `*.gguf` 를 지운다.
 */
export interface ModelFileSpec {
  id: string;
  file: string;
  bytes: number;
  md5: string;
}

export interface ModelStoreOptions {
  source?: ModelSource;
  dir?: string;
}

/** `ModelStore.download` 의 선택. */
export interface ModelDownloadOptions {
  /** 받는 동안 남길 다른 모델 파일 이름(지금 대신 쓰는 옛 모델) — 다 받으면 지운다. */
  keep?: readonly string[];
  /**
   * 받기 시작한 뒤 다른 모델 파일(`keep` 포함)을 지워도 되나 — 지우기 바로 전에 본다(기본 늘 참). 받는 사이 지금
   * 모델이 바뀌었으면(되돌리기) 남겨 둔 옛 모델이 다시 지금 모델일 수 있다 — 그때는 아무것도 지우지 않고, 부른 쪽이
   * 받아 둔 모델을 다시 본다.
   */
  cleanupAfter?: () => boolean;
}

const ALWAYS = () => true;

export class ModelStore {
  private readonly dir: string;
  private readonly source: ModelSource;
  private active: DownloadResumable | null = null;
  /** 지금 받는 네이티브 작업 — 멈추면 `settled` 가 그 끝을 기다린다. */
  private running: Promise<unknown> | null = null;
  /** 멈춘 작업이 파일 쓰기를 다 끝냈을 때 — 다음 받기는 그 뒤에 `.part` 크기를 잰다. */
  private settled: Promise<void> = Promise.resolve();
  /** `pause` · `remove` 마다 오른다 — 받던 작업이 끝났을 때 멈춘 것인지 알아본다. */
  private ticket = 0;

  constructor(
    private readonly spec: ModelFileSpec,
    {
      source = serverModelSource,
      dir = `${documentDirectory ?? ''}models/`,
    }: ModelStoreOptions = {},
  ) {
    this.dir = dir;
    this.source = source;
  }

  /** 다 받은 모델 파일 경로(file:// 주소). */
  get path(): string {
    return `${this.dir}${this.spec.file}`;
  }

  private get partPath(): string {
    return `${this.path}.part`;
  }

  private get resumePath(): string {
    return `${this.path}.resume.json`;
  }

  async state(): Promise<ModelState> {
    const done = await getInfoAsync(this.path);
    if (done.exists && done.size === this.spec.bytes) return { kind: 'ready', path: this.path };
    const part = await getInfoAsync(this.partPath);
    if (part.exists) return { kind: 'partial', received: part.size, total: this.spec.bytes };
    // iOS 는 받는 중인 조각을 URLSession 임시 폴더에 두고 다 받은 뒤에야 .part 로 옮긴다 — 이어받기 정보나 받는
    // 중인 작업이 있으면 받던 중이다.
    if (this.active || (await getInfoAsync(this.resumePath)).exists) {
      return { kind: 'partial', received: 0, total: this.spec.bytes };
    }
    return { kind: 'absent' };
  }

  /**
   * 받아서 확인까지 — 끝나면 파일 경로. 이미 있으면 바로 돌려준다. `keep` 은 받는 동안 남길 다른 모델 파일 이름(지금
   * 대신 쓰는 옛 모델) — 다 받으면 지운다. `cleanupAfter` 가 거짓이면 그때 지우지 않는다(`ModelDownloadOptions`).
   */
  async download(
    onProgress?: (received: number, total: number) => void,
    { keep = [], cleanupAfter = ALWAYS }: ModelDownloadOptions = {},
  ): Promise<string> {
    // 멈춤 표는 들어올 때 받는다 — 주소를 묻는 사이 멈춰도 받기를 시작하지 않게.
    const ticket = this.ticket;
    const paused = () => ticket !== this.ticket;
    // 이미 다 받았어도 지운다 — 지우기 전에 앱이 죽었거나 못 지웠으면 여기서 다시 지운다.
    await this.removeOtherModels(keep);
    if ((await this.state()).kind === 'ready') {
      if (cleanupAfter()) await this.removeOtherModels();
      return this.path;
    }
    const manifest = await this.source.manifest(this.spec.id);
    if (manifest.id !== this.spec.id || manifest.bytes !== this.spec.bytes) {
      throw new ModelMismatchError(
        `server model ${manifest.id} (${manifest.bytes}) != app ${this.spec.id}`,
      );
    }
    if (this.spec.md5 && manifest.md5 !== this.spec.md5) {
      throw new ModelMismatchError('server md5 differs from the app registry');
    }
    await makeDirectoryAsync(this.dir, { intermediates: true }).catch(() => undefined);

    const android = Platform.OS === 'android';
    const progress = (p: DownloadProgressData) =>
      onProgress?.(p.totalBytesWritten, p.totalBytesExpectedToWrite || manifest.bytes);
    // md5 — 안드로이드는 받는 작업이 IO 스레드에서 같이 계산한다(받은 뒤 엑스포 공용 스레드를 몇 초 막지 않게).
    // iOS 옛 API 는 파일 전체를 메모리에 올려 계산하므로 끈다(`fileMd5`).
    const options = { headers: manifest.headers, md5: android };
    if (paused()) throw new ModelDownloadPausedError();
    // 안드로이드는 멈춘 뒤에도 버퍼에 남은 몇 KB 를 더 쓴다 — 그 작업이 끝난 뒤에 크기를 잰다.
    await this.settled;
    const part = await getInfoAsync(this.partPath);
    const partSize = part.exists ? part.size : 0;
    // 다 받고 확인 전에 멈췄다(받기가 끝나는 순간 멈춤 · 앱 종료) — 다시 받지 않고 확인만.
    let finished = partSize === manifest.bytes;
    // 안드로이드는 저장한 이어받기 값이 아니라 지금 .part 크기부터 잇는다(멈춘 뒤 더 써진 바이트를 겹쳐 받지 않게 ·
    // 끊겨서 이어받기 정보가 없어도). iOS 는 멈출 때 받은 이어받기 정보로만.
    const resumeData = android
      ? partSize > 0 && partSize < manifest.bytes
        ? String(partSize)
        : null
      : await this.readResume();
    if (paused()) throw new ModelDownloadPausedError();
    // iOS 는 임시 폴더의 조각 크기를 몰라 전부로 잰다. 남겨 둔 옛 모델 때문에 모자라면 그것부터 지우고 다시 잰다.
    if (!finished) {
      const remaining = manifest.bytes - (android && resumeData ? partSize : 0);
      try {
        await this.checkSpace(remaining);
      } catch (err) {
        if (!(err instanceof ModelNoSpaceError) || keep.length === 0 || !cleanupAfter()) throw err;
        await this.removeOtherModels();
        await this.checkSpace(remaining);
      }
    }
    if (paused()) throw new ModelDownloadPausedError();

    let result: FileSystemDownloadResult | undefined;
    if (!finished && resumeData) {
      this.active = createDownloadResumable(
        manifest.url,
        this.partPath,
        options,
        progress,
        resumeData,
      );
      const resumed = await this.run(this.active.resumeAsync()).catch((err: unknown) => {
        this.active = null;
        // 안드로이드: 네트워크가 끊겼다 — 받은 데까지는 .part 에 붙어 있다. 지우지 않고 다음 받기에 그 크기부터.
        // iOS: 실패한 이어받기 정보는 다시 못 쓴다(URLSession 임시 조각이 없어졌을 수 있다) — 아래에서 처음부터.
        if (android && !paused()) throw err;
        return null;
      });
      if (paused()) throw new ModelDownloadPausedError();
      if (resumed !== null) {
        this.active = null;
        finished = await this.resumedOk(resumed, partSize, android);
        result = resumed;
      }
    }
    if (!finished) {
      await deleteAsync(this.resumePath, { idempotent: true });
      await deleteAsync(this.partPath, { idempotent: true });
      if (paused()) throw new ModelDownloadPausedError();
      this.active = createDownloadResumable(manifest.url, this.partPath, options, progress);
      try {
        result = await this.run(this.active.downloadAsync());
      } catch (err) {
        // 네트워크 끊김 · 공간 부족 — 안드로이드는 받은 데까지 .part 에 남아 다음 받기에 잇는다.
        this.active = null;
        throw paused() ? new ModelDownloadPausedError() : err;
      }
      if (paused()) throw new ModelDownloadPausedError();
      if (!ok(result?.status)) {
        this.active = null;
        // 오류 응답의 본문이 .part 에 쓰였다 — 다음 받기가 그것을 잇지 않게 지운다.
        if (result) await deleteAsync(this.partPath, { idempotent: true });
        throw new Error(`model download failed: ${result?.status ?? 'cancelled'}`);
      }
    }
    this.active = null;
    await deleteAsync(this.resumePath, { idempotent: true });

    const size = (await getInfoAsync(this.partPath)) as { exists: boolean; size?: number };
    // 안드로이드는 받는 작업이 계산해 둔 값 — 없으면(받지 않고 확인만) 파일을 읽어 계산한다.
    const md5 =
      size.exists && size.size === manifest.bytes
        ? (result?.md5 ?? (await fileMd5(this.partPath)))
        : null;
    if (md5 !== manifest.md5) {
      await deleteAsync(this.partPath, { idempotent: true });
      throw new ModelMismatchError('downloaded model failed the md5 check');
    }
    await moveAsync({ from: this.partPath, to: this.path });
    // 받는 동안 남겨 둔 옛 모델 — 이제 쓰지 않는다. 받는 사이 지금 모델이 바뀌었으면 남긴다(되돌리기 대상일 수 있다).
    if (keep.length > 0 && cleanupAfter()) await this.removeOtherModels();
    return this.path;
  }

  /** 받던 것을 멈추고 이어받기 정보를 남긴다(앱이 백그라운드로 갈 때). */
  async pause(): Promise<void> {
    this.ticket += 1;
    const active = this.active;
    if (!active) return;
    this.active = null;
    this.settled = (this.running ?? Promise.resolve()).then(
      () => undefined,
      () => undefined,
    );
    const saved = await active.pauseAsync();
    if (saved.resumeData) await writeAsStringAsync(this.resumePath, saved.resumeData);
  }

  /** 설정의 ‘모델 지우기’ · 다른 버전으로 바꿀 때. */
  async remove(): Promise<void> {
    await this.pause().catch(() => undefined);
    for (const p of [this.path, this.partPath, this.resumePath])
      await deleteAsync(p, { idempotent: true });
  }

  /** 이 모델이 아닌 `*.gguf` 와 그 받던 조각 · 이어받기 정보 — 폴더를 못 읽으면 없는 것으로 친다. */
  private async otherModelFiles(): Promise<string[]> {
    let names: string[];
    try {
      names = await readDirectoryAsync(this.dir);
    } catch {
      return [];
    }
    return names.filter((name) => {
      const model = name.replace(/\.(part|resume\.json)$/, '');
      return model.endsWith('.gguf') && model !== this.spec.file;
    });
  }

  /** 다른 모델의 파일이 남아 있는가 — 앱이 쓰는 모델이 바뀌었다는 표시다. */
  async hasOtherModel(): Promise<boolean> {
    return (await this.otherModelFiles()).length > 0;
  }

  /**
   * 다른 모델의 파일을 모델 폴더에서 지운다 — `keep` 에 든 모델 파일(과 그 받던 조각)은 남긴다. 못 지워도 멈추지
   * 않는다 — 남은 파일은 공간만 차지하고, 다음 받기에서 다시 지운다.
   */
  async removeOtherModels(keep: readonly string[] = []): Promise<void> {
    for (const name of await this.otherModelFiles()) {
      if (keep.includes(name.replace(/\.(part|resume\.json)$/, ''))) continue;
      await deleteAsync(`${this.dir}${name}`, { idempotent: true }).catch(() => undefined);
    }
  }

  /** 받는 네이티브 작업을 기억한다 — 멈췄을 때 그 끝을 기다릴 수 있게. */
  private run<T>(task: Promise<T>): Promise<T> {
    this.running = task;
    return task;
  }

  /**
   * 이어받기가 이어 붙었나 — 아니면 처음부터 받는다(false). iOS 는 URLSession 이 Range 를 맡아 2xx 면 온전하다.
   * 안드로이드는 응답 본문을 무엇이든 .part 끝에 붙이므로 206 만 믿는다 — 200 은 서버가 Range 를 무시하고 통째로
   * 보낸 것이라 앞 조각이 없었을 때만 맞다. 403/404/410/416 · 오류 본문이 붙었으면 그 .part 는 못 잇는다. 본문
   * 없이 끝난 일시 오류(5xx 등) · 취소는 .part 를 두고 실패한다(다음 받기에 잇는다).
   */
  private async resumedOk(
    result: FileSystemDownloadResult | undefined,
    from: number,
    android: boolean,
  ): Promise<boolean> {
    const status = result?.status;
    if (!android) return ok(status);
    if (status === 206 || (status === 200 && from === 0)) return true;
    if (status !== undefined) {
      if (RESTART_STATUSES.has(status)) return false;
      const now = await getInfoAsync(this.partPath);
      if ((now.exists ? now.size : 0) !== from) return false;
    }
    throw new Error(`model download failed: ${status ?? 'cancelled'}`);
  }

  /** 남은 만큼 받고도 여유가 남는지 — 공간을 못 재면 그냥 받는다. */
  private async checkSpace(remaining: number): Promise<void> {
    let free: number;
    try {
      free = await getFreeDiskStorageAsync();
    } catch {
      return;
    }
    const needed = remaining + MODEL_SPACE_MARGIN;
    if (Number.isFinite(free) && free < needed) throw new ModelNoSpaceError(needed - free);
  }

  private async readResume(): Promise<string | null> {
    const info = await getInfoAsync(this.resumePath);
    if (!info.exists) return null;
    return readAsStringAsync(this.resumePath).catch(() => null);
  }
}
