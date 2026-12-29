/**
 * 알림 하나. 맥은 정식 서명(Apple Developer ID)이 없는 앱의 알림을 막는다(`failed`) — 그때는 카카오톡처럼
 * 화면 오른쪽 위에 작은 창을 직접 띄운다. 소리는 화면(renderer)이 낸다.
 */

import { BrowserWindow, Notification, screen } from 'electron';

const WIDTH = 340;
const HEIGHT = 84;
const MARGIN = 12;
const SHOW_MS = 5_000;

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// 색 · 모서리는 renderer/styles.css 와 같다.
const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  body { margin: 0; cursor: pointer; user-select: none; font-family: Pretendard, -apple-system, 'Apple SD Gothic Neo', sans-serif; }
  a { display: block; box-sizing: border-box; height: 100vh; padding: 16px 18px; border-radius: 6px;
      border: 1px solid #333736; border-left: 3px solid #d8f859; background: #232321; text-decoration: none; }
  b, span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  b { color: #fff; font-size: 15px; font-weight: 600; }
  span { margin-top: 7px; color: #c5c6cb; font-size: 14px; }
</style><a href="binu:open" draggable="false"><b>${esc(title)}</b><span>${esc(body)}</span></a>`;

// shortcut: 직접 띄우는 창은 한 번에 하나 — 새 알림이 앞의 것을 대신한다. 여러 개를 쌓아 보여야 하면 목록으로.
let current: BrowserWindow | null = null;

function popup(title: string, body: string, onClick: () => void): BrowserWindow {
  current?.destroy();
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    x: workArea.x + workArea.width - WIDTH - MARGIN,
    y: workArea.y + MARGIN,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    // 하던 일의 키보드 입력을 빼앗지 않는다. 첫 클릭은 그대로 받는다.
    focusable: false,
    acceptFirstMouse: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: { sandbox: true, javascript: false },
  });
  current = win;
  win.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 누르면 링크(`binu:open`)로 가려 한다 — 이동은 막고 그 방을 연다.
  win.webContents.on('will-navigate', (e) => {
    e.preventDefault();
    win.destroy();
    onClick();
  });
  const timer = setTimeout(() => win.destroy(), SHOW_MS);
  win.on('closed', () => {
    clearTimeout(timer);
    if (current === win) current = null;
  });
  win.once('ready-to-show', () => win.showInactive());
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(title, body))}`);
  return win;
}

/** 알림을 띄우고, 걷는 함수를 돌려준다. */
export function showAlert(title: string, body: string, onClick: () => void): () => void {
  let win: BrowserWindow | null = null;
  let closed = false;
  const fallback = () => {
    if (!closed) win = popup(title, body, onClick);
  };
  const n = Notification.isSupported() ? new Notification({ title, body, silent: true }) : null;
  n?.on('click', onClick);
  n?.on('failed', fallback);
  if (n === null) fallback();
  else n.show();
  return () => {
    closed = true;
    n?.close();
    if (win !== null && !win.isDestroyed()) win.destroy();
  };
}

/** 앱이 끝날 때 — 남은 창이 앱을 붙잡지 않게. */
export function closePopup(): void {
  current?.destroy();
}
