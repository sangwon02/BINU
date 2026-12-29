import { compareVersions, updateNeed } from '../app-update-model';

describe('compareVersions', () => {
  it('compares dotted numbers, not strings', () => {
    expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.1', '1.1')).toBeLessThan(0);
  });
});

describe('updateNeed', () => {
  it('min blocks, latest suggests, otherwise nothing', () => {
    expect(updateNeed('1.0.1', { latest: '1.0.2', min: '1.0.2' })).toBe('required');
    expect(updateNeed('1.0.1', { latest: '1.0.2', min: '1.0.0' })).toBe('optional');
    expect(updateNeed('1.0.2', { latest: '1.0.2', min: null })).toBe('none');
    expect(updateNeed('1.0.1', { latest: null, min: null })).toBe('none');
  });

  it('shows nothing when the version or the server answer is unknown', () => {
    expect(updateNeed(null, { latest: '9.9', min: '9.9' })).toBe('none');
    expect(updateNeed('1.0.1', null)).toBe('none');
  });
});
