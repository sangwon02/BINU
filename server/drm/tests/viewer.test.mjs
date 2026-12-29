import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../binu_drm/static/viewer.mjs', import.meta.url), 'utf8')
  .replace("import { CanvasPage } from './canvas-page.mjs';", '');
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ delayPage = false, missingBootstrap = false, pages = 2 } = {}) {
  const elements = new Map();
  const events = {};
  const requests = [];
  const messages = [];
  const intervals = [];
  const timers = [];
  let revoked = false, releasePage;
  const bootstrap = { textContent: JSON.stringify({
    viewer_id: 'v'.repeat(32), page_transport: 'native-upload-v1',
    access_token: 'scoped-viewer-token-with-at-least-32-chars',
    name: '<script>not markup</script>', pages, expires: Date.now() / 1000 + 300,
  }), removed: false, remove() { this.removed = true; } };
  const surface = { cleared: 0, draws: 0, clear() { this.cleared++; },
    async draw(_blob, _label, valid) { if (!valid()) return false; this.draws++; return true; } };
  const document = { hidden: false,
    getElementById(id) {
      if (id === 'viewer-session') return missingBootstrap ? null : bootstrap;
      if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '',
        addEventListener(name, fn) { events[`${id}:${name}`] = fn; } });
      return elements.get(id);
    },
    addEventListener(name, fn) { events[name] = fn; },
  };
  const context = {
    document, AbortController, Date, Blob, DOMException, atob,
    CanvasPage: function () { return surface; },
    window: { ReactNativeWebView: { postMessage(value) {
      const message = JSON.parse(value);
      messages.push(message);
      if (message.type === 'binu.drm.page') {
        const reply = () => events.message({ data: JSON.stringify({
          type: 'binu.drm.page.result', viewerId: message.viewerId,
          requestId: message.requestId, pixels: '/9j/2Q==',
        }) });
        if (delayPage) releasePage = reply;
        else Promise.resolve().then(reply);
      }
    } },
      addEventListener(name, fn) { events[name] = fn; } },
    setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {},
    setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {},
    async fetch(path, options) {
      requests.push({ path, ...options });
      return { ok: !revoked || path === '/v1/viewer',
        async json() {
          return { expires: Date.now() / 1000 + 300 };
        },
        async blob() { return {}; },
      };
    },
  };
  vm.runInNewContext(source, context);
  return { context, surface, events, elements, requests, messages, intervals, timers, bootstrap,
    revoke() { revoked = true; }, release() { releasePage(); } };
}

test('gated HTML bootstrap is removed; native bridge requests each page without credentials', async () => {
  const f = fixture();
  await flush();
  assert.equal(f.bootstrap.textContent, '');
  assert.equal(f.bootstrap.removed, true);
  assert.ok(!f.requests.some((r) => r.path.startsWith('/v1/viewer/pages/')));
  assert.deepEqual(f.messages.find((m) => m.type === 'binu.drm.page'), {
    type: 'binu.drm.page', viewerId: 'v'.repeat(32), requestId: 1, page: 1,
  });
  assert.equal(f.surface.draws, 1);
  assert.equal(f.elements.get('name').textContent, '<script>not markup</script>');
  f.events['next:click']();
  await flush();
  assert.equal(f.surface.draws, 2);
  assert.equal(f.messages.at(-1).page, 2);
});

test('without server bootstrap no page is requested or drawn', async () => {
  const f = fixture({ missingBootstrap: true });
  await flush();
  assert.equal(f.requests.length, 0);
  assert.equal(f.surface.draws, 0);
  assert.equal(f.messages.at(-1).type, 'binu.drm.closed');
});

test('heartbeat failure clears pixels and closes the server viewer', async () => {
  const f = fixture();
  await flush();
  const before = f.surface.cleared;
  f.revoke();
  f.intervals[0]();
  await flush();
  assert.ok(f.surface.cleared > before);
  assert.ok(f.requests.some((r) => r.path === '/v1/viewer' && r.method === 'DELETE'));
  assert.equal(f.messages.at(-1).type, 'binu.drm.closed');
  assert.equal(f.elements.get('next').disabled, true);
});

test('background clears pixels; returning validates access before drawing', async () => {
  const f = fixture();
  await flush();
  f.context.document.hidden = true;
  f.events.visibilitychange();
  assert.equal(f.elements.get('placeholder').hidden, false);
  f.revoke();
  f.context.document.hidden = false;
  f.events.visibilitychange();
  await flush();
  assert.equal(f.surface.draws, 1);
  assert.equal(f.messages.at(-1).type, 'binu.drm.closed');
});

test('closing while a page request is pending cannot reopen or draw', async () => {
  const f = fixture({ delayPage: true });
  f.events.keydown({ key: 'Escape' });
  f.release();
  await flush();
  assert.equal(f.surface.draws, 0);
  assert.ok(f.requests.some((r) => r.path === '/v1/viewer' && r.method === 'DELETE'));
});

test('single-page images open immediately without pagination chrome', async () => {
  const f = fixture({ pages: 1 });
  await flush();
  assert.equal(f.surface.draws, 1);
  assert.equal(f.elements.get('pagination').hidden, true);
  assert.equal(f.elements.get('placeholder').hidden, true);
});

test('multi-page documents retain navigation and accessible page status', async () => {
  const f = fixture();
  await flush();
  assert.equal(f.elements.get('pagination').hidden, false);
  assert.equal(f.elements.get('previous').disabled, true);
  assert.equal(f.elements.get('next').disabled, false);
  f.events['next:click']();
  await flush();
  assert.equal(f.elements.get('position').textContent, '2 / 2');
  assert.equal(f.elements.get('status').textContent, '2 / 2 페이지');
  assert.equal(f.elements.get('next').disabled, true);
});

test('viewer markup is a content-only canvas without branding or a duplicate close button', () => {
  const html = readFileSync(new URL('../binu_drm/templates/viewer.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /PROTECTED VIEWER|class="brand"|class="badge"|id="close"/);
  assert.match(html, /id="pagination"[^>]*hidden/);
  assert.match(html, /class="sr-only" id="name"/);
  assert.match(html, /<canvas id="page-canvas"/);
});

test('local expiry clears pixels without waiting for heartbeat', async () => {
  const f = fixture();
  await flush();
  f.timers[0]();
  assert.equal(f.messages.at(-1).type, 'binu.drm.closed');
  assert.equal(f.elements.get('next').disabled, true);
});

test('mismatched and stale bridge replies never draw a page', async () => {
  const f = fixture({ delayPage: true });
  for (const changed of [{ viewerId: 'x'.repeat(32) }, { requestId: 99 }]) {
    f.events.message({ data: JSON.stringify({ type: 'binu.drm.page.result',
      viewerId: 'v'.repeat(32), requestId: 1, pixels: '/9j/2Q==', ...changed }) });
  }
  await flush();
  assert.equal(f.surface.draws, 0);
  f.release();
  await flush();
  assert.equal(f.surface.draws, 1);
  f.release();
  await flush();
  assert.equal(f.surface.draws, 1);
});
