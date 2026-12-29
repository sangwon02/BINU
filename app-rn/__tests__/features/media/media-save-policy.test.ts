import { isSaveableMedia } from '@/features/media/media-file-naming';

/** 2026-10-21 사용자 지시 — "동영상 저장 안되게 해줄래? 그냥 볼수만 있게". */
describe('isSaveableMedia', () => {
  it('동영상은 저장하지 않는다', () => {
    expect(isSaveableMedia('video/mp4')).toBe(false);
    expect(isSaveableMedia('video/quicktime')).toBe(false);
  });

  it('사진 · 문서는 예전처럼 저장할 수 있다', () => {
    expect(isSaveableMedia('image/jpeg')).toBe(true);
    expect(isSaveableMedia('application/pdf')).toBe(true);
  });

  it('DRM 보호 파일은 원래부터 저장하지 않는다', () => {
    expect(isSaveableMedia('application/vnd.binu.drm')).toBe(false);
    expect(isSaveableMedia('application/vnd.binu.drm.kauthor')).toBe(false);
  });
});
