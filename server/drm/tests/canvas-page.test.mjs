import assert from 'node:assert/strict';
import test from 'node:test';
import { CanvasPage } from '../binu_drm/static/canvas-page.mjs';

function harness(decode) {
  const draws = [];
  const canvas = { width: 0, height: 0, hidden: true, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    getContext() { return { drawImage: (...args) => draws.push(args) }; },
  };
  return { canvas, draws, surface: new CanvasPage(canvas, decode) };
}
function bitmap(width = 640, height = 480) {
  return { width, height, closed: false, close() { this.closed = true; } };
}

test('draws decoded pixels directly and releases the bitmap', async () => {
  const image = bitmap();
  const { surface, canvas, draws } = harness(async () => image);
  assert.equal(await surface.draw(new Blob(), '문서 1페이지'), true);
  assert.equal(draws[0][0], image);
  assert.deepEqual([canvas.width, canvas.height, canvas.hidden], [640, 480, false]);
  assert.equal(canvas.attributes['aria-label'], '문서 1페이지');
  assert.equal(image.closed, true);
  surface.clear();
  assert.deepEqual([canvas.width, canvas.height, canvas.hidden], [0, 0, true]);
});

test('closing or expiring while decoding cannot redraw the cleared document', async () => {
  let resolve;
  const { surface, canvas, draws } = harness(() => new Promise((done) => { resolve = done; }));
  const pending = surface.draw(new Blob(), 'expired');
  surface.clear();
  const image = bitmap();
  resolve(image);
  assert.equal(await pending, false);
  assert.equal(draws.length, 0);
  assert.equal(canvas.hidden, true);
  assert.equal(image.closed, true);
});

test('a delayed earlier page cannot overwrite a newer page', async () => {
  const pending = [];
  const { surface, draws } = harness(() => new Promise((done) => pending.push(done)));
  const first = surface.draw(new Blob(), 'page 1');
  const second = surface.draw(new Blob(), 'page 2');
  const older = bitmap();
  const newer = bitmap(800, 600);
  pending[1](newer);
  assert.equal(await second, true);
  pending[0](older);
  assert.equal(await first, false);
  assert.deepEqual(draws.map(([image]) => image), [newer]);
  assert.equal(older.closed, true);
});

test('a failed access check discards the decoded page', async () => {
  const image = bitmap();
  const { surface, draws } = harness(async () => image);
  assert.equal(await surface.draw(new Blob(), 'revoked', () => false), false);
  assert.equal(draws.length, 0);
  assert.equal(image.closed, true);
});

test('oversized pages fail without leaving pixels or bitmap memory', async () => {
  const image = bitmap(9000, 9000);
  const { surface, canvas } = harness(async () => image);
  await assert.rejects(surface.draw(new Blob(), 'too big'), /크기/);
  assert.equal(image.closed, true);
  assert.deepEqual([canvas.width, canvas.height, canvas.hidden], [0, 0, true]);
});

test('drawing errors release bitmap memory and clear the surface', async () => {
  const image = bitmap();
  const { surface, canvas } = harness(async () => image);
  canvas.getContext = () => ({ drawImage() { throw new Error('drawing failed'); } });
  await assert.rejects(surface.draw(new Blob(), 'failed'), /drawing failed/);
  assert.equal(image.closed, true);
  assert.equal(canvas.hidden, true);
});
