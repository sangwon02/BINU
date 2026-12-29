import { fontAssets } from '@/theme/fonts';
import { fontFamily } from '@/theme/typography';

/**
 * Font-registration parity guard. expo-font registers each font under the KEY
 * we give `useFonts`, and screens reference those same strings via
 * `typography.fontFamily`. If the registration keys ever drift from the
 * typography family names, text silently falls back to the system font — the
 * exact bug this migration must avoid. This test fails on any such drift.
 */
describe('font registration (expo-font key parity)', () => {
  it('registers exactly the family names typography references', () => {
    expect(Object.keys(fontAssets).sort()).toEqual(Object.values(fontFamily).sort());
  });

  it('maps every typography family to a bundled font asset', () => {
    Object.values(fontFamily).forEach((family) => {
      expect(fontAssets[family]).toBeDefined();
    });
    expect(Object.keys(fontAssets)).toHaveLength(5);
  });
});
