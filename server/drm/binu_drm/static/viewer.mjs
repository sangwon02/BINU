import { CanvasPage } from './canvas-page.mjs';

const el = (id) => document.getElementById(id);
const surface = new CanvasPage(el('page-canvas'));
let token = '', viewerId = '', pages = 0, page = 1, expires = 0, closed = false, generation = 0;
let pageRequest, heartbeat, expiryTimer;
let pendingPage;

function notify(type) {
  window.ReactNativeWebView?.postMessage(JSON.stringify({ type }));
}

// Native uploads the local encrypted package on every page request. Neither the
// BINU token nor the package (nor K_author) enters this WebView.
function requestPixels(nextPage, requestId, signal) {
  return new Promise((resolve, reject) => {
    if (!window.ReactNativeWebView) return reject(new Error('BINU 앱에서 다시 열어 주세요.'));
    const cancel = () => {
      if (pendingPage?.requestId === requestId) pendingPage = null;
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', cancel, { once: true });
    pendingPage = { requestId, resolve, reject,
      cleanup() { signal.removeEventListener('abort', cancel); } };
    window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'binu.drm.page', viewerId, requestId, page: nextPage,
    }));
  });
}

function receivePixels(event) {
  if (closed || !pendingPage) return;
  try {
    const result = JSON.parse(event.data);
    if (result.type !== 'binu.drm.page.result' || result.viewerId !== viewerId ||
        result.requestId !== pendingPage.requestId) return;
    if (typeof result.pixels !== 'string' || result.pixels.length > 35 * 1024 * 1024 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(result.pixels)) throw new Error('잘못된 페이지 응답입니다.');
    const decoded = atob(result.pixels);
    const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0));
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('잘못된 페이지 응답입니다.');
    const pixels = new Blob([bytes], { type: 'image/jpeg' });
    bytes.fill(0);
    const current = pendingPage;
    pendingPage = null;
    current.cleanup();
    current.resolve(pixels);
  } catch {
    finish('페이지를 표시할 수 없습니다. 앱에서 다시 열어 주세요.');
  }
}
// Android dispatches to document; iOS dispatches to window. Request IDs dedupe.
window.addEventListener('message', receivePixels);
document.addEventListener('message', receivePixels);

function buttons(busy = false) {
  el('previous').disabled = busy || closed || !token || page <= 1;
  el('next').disabled = busy || closed || !token || page >= pages;
}

async function api(path, { method = 'GET', body, signal, keepalive = false } = {}) {
  const response = await fetch(path, {
    method, body, signal, keepalive, credentials: 'omit', cache: 'no-store',
    headers: { 'X-DRM-Request': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (!response.ok) throw new Error('열람이 만료되었거나 권한을 확인할 수 없습니다. 앱에서 다시 열어 주세요.');
  return response;
}

function finish(message = '뷰어가 닫혔습니다.') {
  if (closed) return;
  closed = true;
  generation++;
  pageRequest?.abort();
  clearInterval(heartbeat);
  clearTimeout(expiryTimer);
  surface.clear();
  el('placeholder').hidden = false;
  el('placeholder').textContent = message;
  el('status').textContent = message;
  buttons();
  // Capture the scoped token inside fetch before erasing our only application reference.
  if (token) void api('/v1/viewer', { method: 'DELETE', keepalive: true }).catch(() => {});
  token = '';
  notify('binu.drm.closed');
}

async function check() {
  if (closed || !token) return false;
  if (Date.now() / 1000 >= expires) throw new Error('열람 시간이 만료되었습니다. 앱에서 다시 열어 주세요.');
  const status = await (await api('/v1/viewer/status')).json();
  if (closed) return false;
  expires = Math.min(expires, status.expires);
  return true;
}

async function show(nextPage) {
  if (closed || !token || document.hidden) return;
  const current = ++generation;
  pageRequest?.abort();
  pageRequest = new AbortController();
  surface.clear();
  el('placeholder').hidden = false;
  el('placeholder').textContent = '불러오는 중…';
  buttons(true);
  try {
    const pixels = await requestPixels(nextPage, current, pageRequest.signal);
    if (!await check() || current !== generation || document.hidden) return;
    const drawn = await surface.draw(pixels, `${nextPage} / ${pages} 페이지`,
      () => !closed && !document.hidden && current === generation && Date.now() / 1000 < expires);
    if (!drawn) return;
    page = nextPage;
    el('placeholder').hidden = true;
    el('position').textContent = `${page} / ${pages}`;
    el('status').textContent = `${page} / ${pages} 페이지`;
  } catch (error) {
    if (error.name !== 'AbortError' && current === generation) finish(error.message);
  } finally {
    if (current === generation) buttons();
  }
}

el('previous').addEventListener('click', () => void show(page - 1));
el('next').addEventListener('click', () => void show(page + 1));
document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('dragstart', (event) => event.preventDefault());
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && ['s', 'p'].includes(event.key.toLowerCase())) event.preventDefault();
  if (event.key === 'Escape') finish();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    generation++;
    pageRequest?.abort();
    surface.clear();
    el('placeholder').hidden = false;
    el('placeholder').textContent = '열람 권한을 다시 확인합니다.';
  } else if (!closed && token) {
    void check().then((ok) => { if (ok) return show(page); }).catch((error) => finish(error.message));
  }
});
window.addEventListener('pagehide', () => finish());

async function start() {
  const bootstrap = el('viewer-session');
  if (!bootstrap) return finish('BINU 앱에서 보호된 파일을 선택해 열어 주세요.');
  let encoded = bootstrap.textContent;
  // Only the gated POST response carries a scoped credential. Remove its DOM copy immediately.
  bootstrap.textContent = '';
  bootstrap.remove();
  try {
    const result = JSON.parse(encoded);
    encoded = null;
    if (typeof result.access_token !== 'string' || result.access_token.length < 32 ||
        result.page_transport !== 'native-upload-v1' ||
        typeof result.viewer_id !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(result.viewer_id) ||
        !Number.isInteger(result.pages) || result.pages < 1 || !Number.isFinite(result.expires)) {
      throw new Error('뷰어 세션이 올바르지 않습니다. 앱에서 다시 열어 주세요.');
    }
    token = result.access_token;
    viewerId = result.viewer_id;
    if (closed) {
      void api('/v1/viewer', { method: 'DELETE', keepalive: true }).catch(() => {});
      token = '';
      return;
    }
    pages = result.pages;
    el('pagination').hidden = pages === 1;
    expires = result.expires;
    el('name').textContent = result.name;
    expiryTimer = setTimeout(() => finish('열람 시간이 만료되었습니다.'), Math.max(0, expires * 1000 - Date.now()));
    heartbeat = setInterval(() => {
      void check().catch((error) => finish(error.message));
    }, 10000);
    notify('binu.drm.ready');
    await show(1);
  } catch (error) {
    finish(error.message);
  } finally {
    encoded = null;
  }
}
void start();
