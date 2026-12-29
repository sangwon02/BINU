import {
  MAX_FIND_URL_LENGTH,
  QR_HORIZONTAL_INSET_PT,
  buildFindUrl,
  moduleCount,
  normalizeFriendUsername,
  parseFindUrl,
  qrLayout,
} from '@/features/friend-qr/qr-model';

describe('friend QR url', () => {
  it('round-trips a username', () => {
    const url = buildFindUrl('u2g000r35oliq');
    expect(url).toBe('binu://find?u=u2g000r35oliq');
    expect(parseFindUrl(url)).toBe('u2g000r35oliq');
  });

  it('accepts scheme/host in any case and an empty or "/" path', () => {
    expect(parseFindUrl('BINU://FIND?u=hana')).toBe('hana');
    expect(parseFindUrl('binu://find/?u=hana')).toBe('hana');
  });

  it.each([
    ['another scheme', 'https://find?u=hana'],
    ['another host', 'binu://chat?u=hana'],
    ['a path', 'binu://find/x?u=hana'],
    ['no query', 'binu://find'],
    ['an empty value', 'binu://find?u='],
    ['another parameter', 'binu://find?c=hana'],
    ['two parameters', 'binu://find?u=hana&u=jun'],
    ['a fragment', 'binu://find?u=hana#x'],
    ['bad percent encoding', 'binu://find?u=%E0%A4%A'],
    ['characters outside the username set', 'binu://find?u=ha%20na'],
    ['not a string', 42],
  ])('rejects %s', (_label, raw) => {
    expect(parseFindUrl(raw)).toBeNull();
  });

  it('rejects overly long input before parsing', () => {
    expect(parseFindUrl(`binu://find?u=${'a'.repeat(MAX_FIND_URL_LENGTH)}`)).toBeNull();
    expect(normalizeFriendUsername('a'.repeat(65))).toBeNull();
    expect(normalizeFriendUsername('user_name.ok-1')).toBe('user_name.ok-1');
  });
});

describe('qrLayout', () => {
  it('uses 4pt modules when they fit (65 modules → 260 + 2×16)', () => {
    expect(qrLayout(65, 390, 3)).toEqual({ module: 4, size: 260, padding: 16, outer: 292 });
  });

  it('shrinks to the device pixel grid on a narrow screen', () => {
    // (320 - 72) / (85 + 8) = 2.67pt → 8px → 8/3pt.
    const layout = qrLayout(85, 320, 3);
    expect(layout.module).toBeCloseTo(8 / 3);
    expect(layout.outer).toBeLessThanOrEqual(320 - QR_HORIZONTAL_INSET_PT);
  });

  it('keeps the quiet zone at 4 modules and never collapses below one pixel', () => {
    const layout = qrLayout(moduleCount(buildFindUrl('u2g000r35oliq')), 375, 2);
    expect(layout.padding).toBeCloseTo(layout.module * 4);
    expect(qrLayout(177, 100, 2).module).toBe(0.5);
  });
});
