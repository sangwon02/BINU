import { MEDIA_KIND, type MediaSnapshot } from '@/features/media/media-envelope';
import {
  imageDataUri,
  isImageRenderable,
  mediaRenderPlaceholder,
} from '@/features/media/media-render';

function snap(bytes: number[], mime = 'image/png', kind = MEDIA_KIND.image): MediaSnapshot {
  return { kind, mime, name: 'a.png', bytes: new Uint8Array(bytes) };
}

describe('isImageRenderable (image now; video/PDF → Phase-4 #62)', () => {
  it('is true only for image', () => {
    expect(isImageRenderable(MEDIA_KIND.image)).toBe(true);
    expect(isImageRenderable(MEDIA_KIND.video)).toBe(false);
    expect(isImageRenderable(MEDIA_KIND.pdf)).toBe(false);
  });
});

describe('imageDataUri (RAM-only, no file)', () => {
  it('builds a base64 data URI with the snapshot mime', () => {
    expect(imageDataUri(snap([1, 2, 3]))).toBe('data:image/png;base64,AQID');
  });

  it('defaults the mime when missing', () => {
    expect(imageDataUri(snap([1, 2, 3], ''))).toBe('data:image/jpeg;base64,AQID');
  });
});

describe('mediaRenderPlaceholder', () => {
  it('returns card copy for non-preview document only; empty for image/pdf/video (all inline now)', () => {
    expect(mediaRenderPlaceholder(MEDIA_KIND.document).length).toBeGreaterThan(0);
    expect(mediaRenderPlaceholder(MEDIA_KIND.video)).toBe('');
    expect(mediaRenderPlaceholder(MEDIA_KIND.pdf)).toBe('');
    expect(mediaRenderPlaceholder(MEDIA_KIND.image)).toBe('');
  });
});
