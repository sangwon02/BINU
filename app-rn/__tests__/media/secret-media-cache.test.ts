import { MEDIA_KIND, type MediaSnapshot } from '@/features/media/media-envelope';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';

/**
 * RAM-only secret media cache (legacy SecretMediaCache parity). Plaintext bytes
 * live only here, never on disk, and MUST be zero-filled (`bytes.fill(0)`) the
 * moment an entry is removed/cleared — the context gate (module-off / leave /
 * peer-off) wipes them and the viewer auto-closes on the version bump.
 */
function snap(bytes: number[], kind = MEDIA_KIND.image): MediaSnapshot {
  return { kind, mime: 'image/png', name: 'a.png', bytes: new Uint8Array(bytes) };
}

const cache = () => useSecretMediaCache.getState();

afterEach(() => {
  useSecretMediaCache.getState().clearAll();
});

describe('secret-media-cache put/get', () => {
  it('stores and returns a bundle and reports presence', () => {
    cache().put('m1', 'c1', [snap([1, 2, 3])]);
    expect(cache().has('m1')).toBe(true);
    expect(Array.from(cache().getBundle('m1')![0].bytes)).toEqual([1, 2, 3]);
    expect(cache().getBundle('absent')).toBeUndefined();
    expect(cache().has('absent')).toBe(false);
  });

  it('bumps version on every mutation (drives viewer auto-close)', () => {
    const v0 = cache().version;
    cache().put('m1', 'c1', [snap([1])]);
    const v1 = cache().version;
    cache().remove('m1');
    const v2 = cache().version;
    expect(v1).toBeGreaterThan(v0);
    expect(v2).toBeGreaterThan(v1);
  });
});

describe('secret-media-cache zeroizes on removal (fail-closed wipe)', () => {
  it('remove() zero-fills the underlying plaintext bytes', () => {
    const s = snap([1, 2, 3]);
    cache().put('m1', 'c1', [s]);
    cache().remove('m1');
    expect(cache().has('m1')).toBe(false);
    expect(Array.from(s.bytes)).toEqual([0, 0, 0]); // wiped in place
  });

  it('put() replacing a messageId zeroizes the prior bytes', () => {
    const old = snap([7, 7, 7]);
    cache().put('m1', 'c1', [old]);
    cache().put('m1', 'c1', [snap([9, 9, 9])]);
    expect(Array.from(old.bytes)).toEqual([0, 0, 0]);
    expect(Array.from(cache().getBundle('m1')![0].bytes)).toEqual([9, 9, 9]);
  });

  it('clearConversation() wipes only the matching conversation', () => {
    const a = snap([1, 1]);
    const b = snap([2, 2]);
    cache().put('mA', 'c1', [a]);
    cache().put('mB', 'c2', [b]);
    cache().clearConversation('c1');
    expect(cache().has('mA')).toBe(false);
    expect(Array.from(a.bytes)).toEqual([0, 0]);
    expect(cache().has('mB')).toBe(true);
    expect(Array.from(b.bytes)).toEqual([2, 2]);
  });

  it('clearAll() wipes every entry', () => {
    const a = snap([1]);
    const b = snap([2]);
    cache().put('mA', 'c1', [a]);
    cache().put('mB', 'c2', [b]);
    cache().clearAll();
    expect(cache().has('mA')).toBe(false);
    expect(cache().has('mB')).toBe(false);
    expect(Array.from(a.bytes)).toEqual([0]);
    expect(Array.from(b.bytes)).toEqual([0]);
  });
});
