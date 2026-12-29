/**
 * PC 비누 · Electron main — 창 하나 + 엔진 하나. 화면(renderer)은 preload 가 내놓은 명령만 쓸 수 있다.
 *
 * 같은 맥에서 두 개를 띄울 때는 `--profile=a`, `--profile=b` 처럼 프로필을 나눈다(저장 폴더 · 연결이 따로).
 * 창을 닫아도 앱은 남아 계속 받는다(Mac 은 Dock, Windows 는 트레이). 끝내기 = Cmd+Q · 트레이 '종료'.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, extname, join } from 'node:path';

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  safeStorage,
  shell,
  Tray,
} from 'electron';

import { PcEngine, UNSUPPORTED_TEXT, type PcAlert, type PcMessage } from '../engine/engine';
import type { MediaThumbnail } from '@/crypto/normal/media';
import { TTL_PRESETS_SEC } from '@/features/chats/normal-ttl-body-codec';
import { updateNeed } from '@/features/app-update/app-update-model';

import { mediaOf, previewOf, SEND_LIMIT, type MediaKind, type OutgoingMedia } from '../engine/media';
import { EncryptedFileStore } from '../engine/store';
import { LANG_NAME, TRANSLATE_TEXT_MAX, type TranslateLang } from '../engine/translate-lang';
import { closePopup, showAlert } from './alert';
import { watchModule } from './module-scan';
import { Translator } from './translate';

// shortcut: 지금은 개발 서버만, 운영 서버 주소는 운영 빌드를 만들 때 정한다.
const SERVER = process.env.BINU_PC_API_URL ?? 'http://localhost:8000';
const MAX_TEXT = 9_000; // 입력 4000자(답장 · 수정 봉투 안에서 줄바꿈 · 따옴표는 두 배) + 인용 120자

const profileArg = process.argv.find((a) => a.startsWith('--profile='))?.slice('--profile='.length);
const profile = profileArg && /^[a-z0-9_-]{1,32}$/i.test(profileArg) ? profileArg : 'default';
// 화면에 보이는 이름은 BINU. 이 내부 이름은 바꾸지 않는다 — macOS 키체인의 저장소 열쇠 이름이 여기서
// 나와서, 바꾸면 이미 연결된 PC 가 저장된 대화를 못 연다.
app.setName('BINU PC');
app.setPath('userData', join(app.getPath('appData'), 'BINU PC', profile));
// Windows 알림은 앱 ID 가 있어야 뜬다. 설치판은 설치 파일이 시작 메뉴 바로 가기에 붙이는 appId
// (package.json build.appId)와 같아야 하고, 개발 실행은 실행 파일 경로를 쓴다 — 개발 실행은 Electron 실행
// 파일이 시작 메뉴에 고정돼 있어야 알림이 뜬다.
if (process.platform === 'win32') {
  app.setAppUserModelId(app.isPackaged ? 'com.klstudio.binu.pc' : process.execPath);
}
// 화면이 사진 · 영상을 `binu-media://m/<방>/<메시지>` 로 부른다 — main 이 받아 열어 준다(열쇠는 main 에만).
protocol.registerSchemesAsPrivileged([
  { scheme: 'binu-media', privileges: { standard: true, secure: true, stream: true } },
]);

const PHOTO_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
};
const VIDEO_EXT: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime' };
const SEND_MAX_FILES = 10; // 휴대폰 묶음 상한과 같게
// shortcut: PC 에서 보내는 큰 영상은 512 MiB 까지(암호문을 메모리에 모아 올린다), 더 크면 스트리밍 업로드로.
const LARGE_SEND_MAX = 512 * 1024 * 1024;
/** 큰 영상 구간 응답 한 번의 최대 길이 — 재생기가 이어서 다음 구간을 달라고 한다. */
const LARGE_SLICE = 8 * 1024 * 1024;

type LargeFile = { large: true; path: string; size: number; mime: string; name: string; preview?: MediaThumbnail };

/** 말풍선 미리보기(10KB 안 JPEG) — 휴대폰이 원본을 받기 전에 그린다. 못 만들면 없이 보낸다. */
async function thumbOf(path: string, bytes: Uint8Array, photo: boolean): Promise<MediaThumbnail | undefined> {
  try {
    const full = photo
      ? nativeImage.createFromBuffer(Buffer.from(bytes))
      : await nativeImage.createThumbnailFromPath(path, { width: 640, height: 640 });
    if (full.isEmpty()) return undefined;
    const { width, height } = full.getSize();
    const small = full.resize(width >= height ? { width: 160 } : { height: 160 });
    for (const quality of [70, 50, 35]) {
      const jpeg = small.toJPEG(quality);
      if (jpeg.length < 10 * 1024) {
        return { inlineBlob: new Uint8Array(jpeg), width, height, format: 'image' };
      }
    }
  } catch {
    // 미리보기는 덤이다 — 없이 보낸다.
  }
  return undefined;
}

/** 보낼 파일 하나 — 종류 · 크기를 본다. 못 보내면 이유 문구. 아이폰 HEIC 는 JPEG 로 바꿔 보낸다(안드로이드 · PC 가 못 그린다). */
async function prepareMedia(path: string): Promise<OutgoingMedia | LargeFile | string> {
  const name = basename(path);
  const ext = extname(path).slice(1).toLowerCase();
  const mime = PHOTO_EXT[ext] ?? VIDEO_EXT[ext];
  const stat = statSync(path);
  if (!stat.isFile()) return `${name}: 폴더는 보낼 수 없어요`;
  const size = stat.size;
  if (size === 0) return `${name}: 빈 파일은 보낼 수 없어요`;
  if (mime === undefined) {
    if (size > SEND_LIMIT.file) return `${name}: 48MB 보다 큰 파일은 보낼 수 없어요`;
    // 종류는 받는 쪽이 이름의 확장자로 안다(휴대폰 `documentPreviewKindOf`).
    return { bytes: new Uint8Array(readFileSync(path)), mime: 'application/octet-stream', name };
  }
  const photo = mime.startsWith('image/');
  if (photo && size > SEND_LIMIT.photo) return `${name}: 48MB 보다 큰 사진은 보낼 수 없어요`;
  if (!photo && size > LARGE_SEND_MAX) return `${name}: 512MB 보다 큰 동영상은 휴대폰에서 보내 주세요`;
  if (!photo && size > SEND_LIMIT.video) {
    // 큰 영상 — 휴대폰처럼 청크로 봉인해 올린다(media_ref).
    const preview = await thumbOf(path, new Uint8Array(0), false);
    return { large: true, path, size, mime, name, ...(preview ? { preview } : {}) };
  }
  let bytes = new Uint8Array(readFileSync(path));
  let out = { mime, name };
  if (ext === 'heic') {
    const img = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (img.isEmpty()) return `${name}: 이 사진은 열 수 없어요`;
    bytes = new Uint8Array(img.toJPEG(90));
    out = { mime: 'image/jpeg', name: name.replace(/\.heic$/i, '.jpg') };
  }
  const thumbnail = await thumbOf(path, bytes, photo);
  return { bytes, ...out, ...(thumbnail ? { thumbnail } : {}) };
}

/** 저장 창에 처음 보일 이름 — 경로로 읽힐 글자를 지우고, 사진 · 영상 확장자가 아니면 종류에 맞게 붙인다. */
function saveNameOf(name: string | null, kind: MediaKind, ts: number): string {
  const day = new Date(ts).toLocaleString('sv-SE').replace(/[-:]/g, '').replace(' ', '_');
  const clean = (name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(-120);
  const base = clean === '' ? `BINU_${day}` : clean;
  if (kind === 'file') return base;
  const known = kind === 'photo' ? PHOTO_EXT : VIDEO_EXT;
  return known[extname(base).slice(1).toLowerCase()] ? base : `${base}.${kind === 'photo' ? 'jpg' : 'mp4'}`;
}

/** 영상 넘기기(탐색)는 범위 요청으로 온다 — 연 원본에서 그 부분만. */
function mediaResponse(bytes: Uint8Array, mime: string, range: string | null): Response {
  const headers = { 'content-type': mime, 'accept-ranges': 'bytes' };
  const r = /^bytes=(\d*)-(\d*)$/.exec(range ?? '');
  if (r === null || (r[1] === '' && r[2] === '')) {
    return new Response(bytes.slice(), {
      headers: { ...headers, 'content-length': String(bytes.length) },
    });
  }
  const size = bytes.length;
  const start = r[1] === '' ? Math.max(0, size - Number(r[2])) : Number(r[1]);
  const end = r[1] !== '' && r[2] !== '' ? Math.min(Number(r[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  }
  return new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: {
      ...headers,
      'content-length': String(end - start + 1),
      'content-range': `bytes ${start}-${end}/${size}`,
    },
  });
}

/** 저장소 열쇠 — OS 보호 저장소(macOS 키체인)로 감싸 둔다. 없으면 평문으로 대신하지 않고 멈춘다. */
function masterKey(): Buffer {
  const path = join(app.getPath('userData'), 'master.key');
  if (existsSync(path)) return Buffer.from(safeStorage.decryptString(readFileSync(path)), 'base64');
  const key = randomBytes(32);
  writeFileSync(path, safeStorage.encryptString(key.toString('base64')), { mode: 0o600 });
  return key;
}

const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

/** 진짜 끝내는 중(Cmd+Q · 트레이 '종료') — 아니면 창 닫기는 숨기기다. */
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});

function showWindow(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Windows 트레이(열기 · 종료). 아이콘을 못 읽으면 null — 그땐 창 닫기가 예전처럼 앱을 끝낸다. */
function createTray(win: BrowserWindow): Tray | null {
  if (process.platform !== 'win32') return null;
  // 설치판은 설치 파일에 함께 넣은 아이콘(package.json build.win.extraResources), 개발 실행은 앱 아이콘 그대로.
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray-icon.png')
    : join(__dirname, '../../../app-rn/assets/images/icon.png');
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  if (img.isEmpty()) return null;
  const tray = new Tray(img);
  tray.setToolTip('BINU');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '열기', click: () => showWindow(win) },
      { label: '종료', click: () => app.quit() },
    ]),
  );
  tray.on('click', () => showWindow(win));
  return tray;
}

function start(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    dialog.showErrorBox('BINU', '이 컴퓨터에서는 안전한 저장소를 쓸 수 없어 실행할 수 없어요.');
    app.quit();
    return;
  }
  const engine = new PcEngine({
    server: SERVER,
    store: new EncryptedFileStore(join(app.getPath('userData'), 'data'), masterKey()),
    label:
      hostname()
        .replace(/\.local$/, '')
        .slice(0, 64) || 'PC',
  });

  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#030303',
    title: profile === 'default' ? 'BINU' : `BINU (${profile})`,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 개발 확인(BINU_PC_DEBUG_DIR) 때는 창이 가려져 있어도 그린다 — 안 그러면 스스로 찍은 그림이 멈춘다.
      backgroundThrottling: !process.env.BINU_PC_DEBUG_DIR,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));

  // 방 키 — 1:1 은 상대 아이디(30자 이하), 일반 단톡은 g_ + 64 hex(66자).
  const ROOM_MAX = 100;
  // 사라지는 메시지 초 — 화면이 주는 값만. 아니면 0(안 사라진다).
  const ttlOf = (v: unknown) => TTL_PRESETS_SEC.find((sec) => sec === v) ?? 0;
  ipcMain.handle('pc:snapshot', () => engine.snapshot());
  ipcMain.handle('pc:pair', () => engine.startPairing());
  // 사진 · 영상 글(열쇠가 든 문자열)은 화면에 주지 않는다 — 종류 · 비율만.
  ipcMain.handle('pc:messages', (_e, room: unknown) => {
    if (!isText(room, ROOM_MAX)) return [];
    const unread = engine.groupUnread(room);
    return engine.messages(room).map((m) => {
      const media = mediaOf(m.text);
      const n = unread.get(`${m.from}/${m.id}`);
      const named = { ...m, name: engine.nameOf(m.from), ...(n !== undefined && { unread: n }) };
      return media === null ? named : { ...named, text: null, media };
    });
  });
  ipcMain.handle('pc:find', (_e, q: unknown) => (isText(q, 200) ? engine.find(q) : []));
  ipcMain.handle('pc:react', (_e, room: unknown, id: unknown, emoji: unknown) => {
    if (isText(room, ROOM_MAX) && isText(id, 64) && isText(emoji, 32)) engine.react(room, id, emoji);
  });
  ipcMain.handle('pc:delete', (_e, room: unknown, id: unknown, from: unknown, everyone: unknown) => {
    if (isText(room, ROOM_MAX) && isText(id, 64) && isText(from, 64)) {
      engine.deleteMessage(room, id, from, everyone === true);
    }
  });
  ipcMain.handle('pc:recipes', (_e, users: unknown) =>
    Array.isArray(users) && users.length <= 100 && users.every((u) => isText(u, 64))
      ? engine.recipes(users as string[])
      : {},
  );
  // 사진 · 영상 · 파일 보내기 — 고르기 · 끌어다 놓기. 하나씩 올려 보내고, 못 보낸 것의 이유를 돌려준다.
  const sendFiles = async (room: string, paths: string[], ttl: number) => {
    const problems: string[] = [];
    let count = 0;
    for (const path of paths.slice(0, SEND_MAX_FILES)) {
      const file = await prepareMedia(path).catch(() => `${basename(path)}: 읽지 못했어요`);
      if (typeof file === 'string') {
        problems.push(file);
        continue;
      }
      const sent =
        'large' in file
          ? engine.sendLargeVideo(
              room,
              file,
              file.preview && {
                bytes: file.preview.inlineBlob,
                width: file.preview.width,
                height: file.preview.height,
              },
              ttl,
            )
          : engine.sendMedia(room, file, ttl);
      await sent.then(
        () => (count += 1),
        () => problems.push(`${file.name}: 보내지 못했어요`),
      );
    }
    if (paths.length > SEND_MAX_FILES) problems.push(`한 번에 ${SEND_MAX_FILES}개까지 보낼 수 있어요`);
    return { problems, sent: count };
  };
  const nothing = { problems: [], sent: 0 };
  ipcMain.handle('pc:pick-media', async (_e, room: unknown, ttl: unknown) => {
    if (!isText(room, ROOM_MAX)) return nothing;
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
    });
    return picked.canceled ? nothing : sendFiles(room, picked.filePaths, ttlOf(ttl));
  });
  // 끌어다 놓은 파일 경로(preload 가 OS 파일에서 얻는다).
  ipcMain.handle('pc:drop-media', (_e, room: unknown, paths: unknown, ttl: unknown) =>
    isText(room, ROOM_MAX) && Array.isArray(paths) && paths.every((p) => isText(p, 4096))
      ? sendFiles(room, paths as string[], ttlOf(ttl))
      : nothing,
  );
  const cacheDir = join(app.getPath('userData'), 'media-cache');
  mkdirSync(cacheDir, { recursive: true });
  // 사진 · 영상 · 파일 저장 — 자리는 저장 창에서 사용자가 고른다. 'saved' | 'canceled' | 'failed'.
  const saving = new Set<string>(); // 받는 중인 자리 — 다른 파일을 같은 이름으로 또 고르면 앞 것을 덮어쓴다
  ipcMain.handle('pc:save-media', async (_e, room: unknown, id: unknown) => {
    const m = isText(room, ROOM_MAX) ? engine.messages(room).find((x) => x.id === id) : undefined;
    const media = mediaOf(m?.text ?? null);
    if (m === undefined || media === null || media.locked) return 'failed';
    const picked = await dialog.showSaveDialog(win, {
      defaultPath: join(app.getPath('downloads'), saveNameOf(media.name, media.kind, m.ts)),
    });
    const path = picked.filePath;
    if (picked.canceled || !path) return 'canceled';
    if (saving.has(path)) return 'failed';
    saving.add(path);
    return engine
      .saveMedia(room as string, m.id, cacheDir, path)
      .then(
        () => 'saved',
        () => 'failed',
      )
      .finally(() => saving.delete(path));
  });
  protocol.handle('binu-media', async (req) => {
    const [room, id] = new URL(req.url).pathname.slice(1).split('/').map(decodeURIComponent);
    if (!isText(room, ROOM_MAX) || !isText(id, 64)) return new Response(null, { status: 404 });
    // 화면이 그리는 것은 사진 · 영상뿐이다 — 파일은 저장으로만 나간다.
    const kind = mediaOf(engine.messages(room).find((m) => m.id === id)?.text ?? null)?.kind;
    if (kind !== 'photo' && kind !== 'video') return new Response(null, { status: 404 });
    const small = engine.openMedia(room, id);
    if (small !== null) {
      const media = await small.catch(() => null);
      return media
        ? mediaResponse(media.bytes, media.mime, req.headers.get('range'))
        : new Response(null, { status: 404 });
    }
    // 큰 영상 — 요청한 구간만 풀어 준다(최대 LARGE_SLICE). 평문은 디스크에 쓰지 않는다.
    const large = await engine.openLargeMedia(room, id, cacheDir).catch(() => null);
    if (large === null) return new Response(null, { status: 404 });
    const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? '');
    const start = r ? Number(r[1]) : 0;
    if (start >= large.size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${large.size}` } });
    }
    const end = Math.min(r?.[2] ? Number(r[2]) : large.size - 1, start + LARGE_SLICE - 1, large.size - 1);
    const part = await large.read(start, end);
    return new Response(new Uint8Array(part), {
      status: 206,
      headers: {
        'content-type': large.mime,
        'accept-ranges': 'bytes',
        'content-length': String(part.length),
        'content-range': `bytes ${start}-${end}/${large.size}`,
      },
    });
  });
  ipcMain.handle('pc:send', (_e, room: unknown, text: unknown, ttl: unknown) => {
    if (isText(room, ROOM_MAX) && isText(text, MAX_TEXT)) {
      return engine.sendText(room, text, ttlOf(ttl));
    }
    return undefined;
  });
  // 지금 화면에 열려 있는 방. 창이 앞에 있을 때만 읽음 처리하고, 그 방 알림은 띄우지 않는다.
  let viewing: string | null = null;
  const looking = () => win.isVisible() && win.isFocused() && !win.isMinimized();
  ipcMain.handle('pc:read', (_e, room: unknown) => {
    viewing = isText(room, ROOM_MAX) ? room : null; // null = 대화를 닫았다
    if (viewing === null) return;
    if (looking()) engine.markRead(viewing);
  });
  win.on('focus', () => {
    if (viewing !== null) engine.markRead(viewing);
  });
  ipcMain.handle('pc:unlink', () => engine.unlink());
  ipcMain.handle('pc:friends', () => engine.friends());
  ipcMain.handle('pc:search', (_e, q: unknown) => (isText(q, 64) ? engine.searchPeople(q) : []));
  ipcMain.handle('pc:requests', () => engine.friendRequests());
  ipcMain.handle('pc:add-friend', (_e, u: unknown) =>
    isText(u, 64) ? engine.addFriend(u) : false,
  );
  ipcMain.handle('pc:accept-friend', (_e, id: unknown) =>
    isText(id, 200) ? engine.acceptFriend(id) : false,
  );
  ipcMain.handle('pc:mute', (_e, room: unknown, on: unknown) => {
    if (isText(room, ROOM_MAX)) engine.setMuted(room, on === true);
  });
  ipcMain.handle('pc:pin', (_e, room: unknown, on: unknown) => {
    if (isText(room, ROOM_MAX)) engine.setPinned(room, on === true);
  });
  ipcMain.handle('pc:alerts', (_e, kind: unknown, on: unknown) => {
    if (kind === 'popup' || kind === 'sound') engine.setAlerts(kind, on === true);
  });
  ipcMain.handle('pc:clear-room', (_e, room: unknown) => {
    if (isText(room, ROOM_MAX)) engine.clearRoom(room);
  });
  ipcMain.handle('pc:leave-room', (_e, room: unknown) => {
    if (isText(room, ROOM_MAX)) engine.leaveRoom(room);
  });
  const isUsers = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length > 0 && v.length <= 100 && v.every((u) => isText(u, 64));
  ipcMain.handle('pc:create-group', (_e, title: unknown, members: unknown) =>
    isText(title, 30) && isUsers(members) ? engine.createGroup(title, members) : null,
  );
  ipcMain.handle('pc:invite', (_e, room: unknown, members: unknown) => {
    if (isText(room, ROOM_MAX) && isUsers(members)) engine.inviteToGroup(room, members);
  });
  // title null = 이름은 그대로(이름 없는 방에서 설명만 바꿀 때).
  ipcMain.handle('pc:group-info', (_e, room: unknown, title: unknown, description: unknown) =>
    isText(room, ROOM_MAX) &&
    (title === null || isText(title, 255)) &&
    typeof description === 'string' &&
    description.length <= 2000
      ? engine.updateGroupInfo(room, title, description)
      : false,
  );
  ipcMain.handle('pc:typers', (_e, room: unknown) =>
    isText(room, ROOM_MAX) ? engine.typers(room) : [],
  );
  ipcMain.handle('pc:typing', (_e, room: unknown, on: unknown) =>
    isText(room, ROOM_MAX) ? engine.sendTyping(room, on === true) : undefined,
  );
  ipcMain.handle('pc:poke', (_e, u: unknown) => (isText(u, 64) ? engine.pokes.poke(u) : null));
  const isPokeText = (v: unknown): v is string | null => v === null || isText(v, 500);
  ipcMain.handle('pc:poke-react', (_e, id: unknown, text: unknown) =>
    isText(id, 64) && isPokeText(text) ? engine.pokes.react(id, text) : null,
  );
  ipcMain.handle('pc:poke-dismiss', (_e, id: unknown) =>
    isText(id, 64) ? engine.pokes.dismiss(id) : undefined,
  );
  ipcMain.handle('pc:poke-send', (_e, id: unknown, text: unknown) =>
    isText(id, 64) && isPokeText(text) ? engine.pokes.send(id, text) : false,
  );
  ipcMain.handle('pc:poke-leave', (_e, id: unknown) =>
    isText(id, 64) ? engine.pokes.leave(id) : false,
  );
  ipcMain.handle('pc:lime-turn', (_e, room: unknown, on: unknown) =>
    isText(room, ROOM_MAX) ? engine.lime.turn(room, on === true) : undefined,
  );
  ipcMain.handle('pc:lime-answer', (_e, room: unknown, id: unknown, v: unknown) => {
    if (!isText(room, ROOM_MAX) || !isText(id, 400)) return;
    if (v === null) return engine.lime.answer(room, id, null);
    const { title, startAt, place } = v as Record<string, unknown>;
    if (!isText(title, 100) || !Number.isFinite(startAt)) return;
    if (place !== '' && !isText(place, 100)) return;
    engine.lime.answer(room, id, { title, startAt: startAt as number, place });
  });
  ipcMain.handle('pc:event-remove', (_e, id: unknown) =>
    isText(id, 64) ? engine.lime.remove(id) : undefined,
  );
  ipcMain.handle('pc:block', (_e, u: unknown, on: unknown) =>
    isText(u, 64) ? engine.setBlocked(u, on === true) : false,
  );
  ipcMain.handle('pc:profile', () => engine.profile());
  ipcMain.handle('pc:card-photo', (_e, url: unknown) =>
    isText(url, 500) ? engine.cardPhoto(url).catch(() => null) : null,
  );
  ipcMain.handle('pc:set-nickname', (_e, name: unknown) =>
    isText(name, 30) ? engine.setNickname(name) : false,
  );
  // 화면이 줄여서 준 JPEG · null = 지우기. 서버가 받는 크기는 500KB 까지.
  ipcMain.handle('pc:set-photo', (_e, jpeg: unknown) =>
    jpeg === null || (jpeg instanceof Uint8Array && jpeg.length > 0 && jpeg.length <= 500_000)
      ? engine.setPhoto(jpeg)
      : false,
  );
  // 대화 번역 — 이 PC 안에서만. 언어팩은 계정과 상관없어 연결을 풀어도 남긴다.
  const translator = new Translator(join(app.getPath('userData'), 'translate'));
  const isLang = (v: unknown): v is TranslateLang =>
    typeof v === 'string' && Object.hasOwn(LANG_NAME, v);
  const isLangs = (v: unknown): v is TranslateLang[] =>
    Array.isArray(v) && v.length <= 5 && v.every(isLang);
  ipcMain.handle('pc:translate-missing', (_e, sources: unknown, target: unknown) =>
    isLangs(sources) && isLang(target) ? translator.missing(sources, target) : 0,
  );
  ipcMain.handle('pc:translate-prepare', (_e, sources: unknown, target: unknown) =>
    isLangs(sources) && isLang(target)
      ? translator.prepare(sources, target).then(
          () => true,
          () => false,
        )
      : false,
  );
  ipcMain.handle('pc:translate', (_e, texts: unknown, source: unknown, target: unknown) =>
    Array.isArray(texts) &&
    texts.length <= 100 &&
    texts.every((t) => isText(t, TRANSLATE_TEXT_MAX)) &&
    isLang(source) &&
    isLang(target)
      ? translator.translate(texts, source, target).catch(() => null)
      : null,
  );
  ipcMain.handle('pc:dismiss-notice', () => engine.dismissNotice());
  // 링크는 기본 브라우저로. 화면이 무엇을 주든 웹 주소만 연다(file: · 다른 앱 실행 주소는 안 됨).
  ipcMain.handle('pc:open-link', async (_e, url: unknown) => {
    if (isText(url, MAX_TEXT) && /^https?:\/\//i.test(url) && URL.canParse(url))
      await shell.openExternal(new URL(url).href);
  });
  // 새 버전 안내 — 휴대폰과 같은 서버 파일(var/app_version.json)의 pc 칸. 못 읽으면 안내하지 않는다.
  ipcMain.handle('pc:update', async () => {
    try {
      const res = await fetch(`${SERVER}/app/version`, { signal: AbortSignal.timeout(5_000) });
      const { pc } = (await res.json()) as {
        pc?: { latest: string | null; min: string | null; url: string };
      };
      const need = updateNeed(app.getVersion(), pc ?? null);
      return pc === undefined || need === 'none'
        ? null
        : { url: pc.url, required: need === 'required' };
    } catch {
      return null;
    }
  });
  ipcMain.handle('pc:copy-qr', () => {
    const qr = engine.snapshot().qr;
    if (qr !== null) clipboard.writeText(qr.text);
  });
  const tray = createTray(win);
  win.on('close', (e) => {
    if (quitting || (process.platform !== 'darwin' && tray === null)) return;
    e.preventDefault();
    win.hide();
  });
  app.on('activate', () => showWindow(win)); // Mac Dock 아이콘
  app.on('second-instance', () => showWindow(win));

  // 안 읽은 수 — Mac Dock 숫자, Windows 트레이 글.
  const badge = () => {
    const total = engine.snapshot().rooms.reduce((sum, r) => sum + r.unread, 0);
    app.setBadgeCount(total);
    tray?.setToolTip(total > 0 ? `BINU · 안 읽은 메시지 ${total}개` : 'BINU');
  };

  // 새 메시지 알림 — 한 방에 잇달아 오면(다시 연결할 때 쌓인 것 등) 잠깐 모아 한 번만.
  const pending = new Map<string, { last: PcMessage; count: number; timer: NodeJS.Timeout }>();
  const shown = new Map<string, () => void>(); // 방 → 알림 걷기
  /** 알림을 띄우고 소리를 낸다(이 PC 설정). 걷는 함수를 돌려준다. */
  const announce = (title: string, body: string, room: string | null): (() => void) => {
    const { popup, sound } = engine.snapshot().alerts;
    if (!popup) return () => undefined;
    if (sound) win.webContents.send('pc:sound');
    return showAlert(title, body, () => {
      showWindow(win);
      if (room !== null) win.webContents.send('pc:open', room);
    });
  };
  engine.on('alert', (a: PcAlert) => {
    if (a.quiet !== true || !looking()) announce(a.title, a.body, a.room);
  });
  engine.on('friends', () => win.webContents.send('pc:friends-changed'));
  const notify = (room: string) => {
    const p = pending.get(room);
    pending.delete(room);
    if (p === undefined || (looking() && viewing === room)) return;
    // 사라지는 메시지는 알림 센터에 글이 남지 않게.
    const preview =
      p.last.text === null
        ? UNSUPPORTED_TEXT
        : p.last.ttl
          ? '사라지는 메시지가 왔어요'
          : previewOf(p.last.text);
    // 단톡은 누가 보냈는지 앞에(방 이름은 제목).
    const text = engine.snapshot().rooms.find((r) => r.peer === room)?.group
      ? `${engine.nameOf(p.last.from)}: ${preview}`
      : preview;
    const body =
      p.count > 1 ? `새 메시지 ${p.count}개` : text.length > 100 ? `${text.slice(0, 100)}…` : text;
    shown.get(room)?.();
    shown.set(room, announce(engine.roomName(room), body, room));
  };
  engine.on('incoming', (room: string, m: PcMessage) => {
    if (looking() && viewing === room) return;
    const p = pending.get(room);
    if (p !== undefined) clearTimeout(p.timer);
    pending.set(room, {
      last: m,
      count: (p?.count ?? 0) + 1,
      timer: setTimeout(() => notify(room), 400),
    });
  });

  engine.on('changed', () => {
    win.webContents.send('pc:changed');
    badge();
    // 그 방을 다 읽었으면(휴대폰에서 읽음 등) 남은 알림을 걷는다.
    for (const r of engine.snapshot().rooms) {
      if (r.unread === 0) {
        shown.get(r.peer)?.();
        shown.delete(r.peer);
      }
    }
  });
  engine.on('room', (room: string) => win.webContents.send('pc:room', room));
  engine.on('typing', (room: string) => win.webContents.send('pc:typing-changed', room));
  win.on('closed', () => {
    engine.stop();
    translator.stop();
    closePopup();
    tray?.destroy();
  });
  void engine.start().then(() => {
    if (process.env.BINU_PC_AUTOPAIR === '1' && engine.snapshot().phase === 'unpaired') {
      void engine.startPairing();
    }
  });
  win.webContents.once('did-finish-load', () => {
    void watchModule(
      win,
      () => engine.moduleToWatch(),
      (attached) => engine.reportModule(attached),
    );
  });
  const debugDir = process.env.BINU_PC_DEBUG_DIR;
  if (debugDir) debugCaptures(win, engine, debugDir);
  // 개발 확인용 — `상대|글` 을 주면 연결되자마자 한 번 보낸다(창에 타이핑하지 않고 PC → 상대 확인).
  const debugSend = process.env.BINU_PC_DEBUG_SEND?.split('|');
  if (debugSend?.length === 2) {
    const once = () => {
      if (!engine.snapshot().online) return;
      engine.off('changed', once);
      void engine.sendText(debugSend[0]!, debugSend[1]!);
    };
    engine.on('changed', once);
  }
}

/**
 * 개발 확인용(환경 변수를 줄 때만) — 화면이 바뀔 때마다 창을 그림으로 남기고 QR 내용을 파일로 쓴다.
 * 화면 녹화 권한 없이 앱 스스로 찍으므로 사용자 화면을 건드리지 않는다.
 */
function debugCaptures(win: BrowserWindow, engine: PcEngine, dir: string): void {
  let n = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const shoot = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      const qr = engine.snapshot().qr;
      if (qr !== null) writeFileSync(join(dir, 'qr.txt'), qr.text);
      void win.webContents.capturePage().then((img) => {
        writeFileSync(join(dir, `shot-${String(++n).padStart(2, '0')}.png`), img.toPNG());
      });
    }, 800);
  };
  engine.on('changed', shoot);
  engine.on('room', shoot);
  win.webContents.on('did-finish-load', shoot);
  // 화면 조작이 필요한 확인(탭 누르기 등)은 BINU_PC_DEBUG_JS 로 — 바뀐 화면은 5초마다 찍는다.
  const js = process.env.BINU_PC_DEBUG_JS;
  if (js) win.webContents.on('did-finish-load', () => void win.webContents.executeJavaScript(js));
  setInterval(shoot, 5_000);
  win.webContents.on('console-message', (e) =>
    console.log(`[renderer] ${e.level}: ${e.message} @${e.sourceId}:${e.lineNumber}`),
  );
  win.webContents.on('render-process-gone', (_e, d) => console.log('[renderer] gone:', d.reason));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(start);
}
