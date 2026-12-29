/**
 * Media · barrel export (PROTOCOL_SPEC § 11).
 *
 * Consumers should import from `@/crypto/normal/media` · never reach into
 * `media.ts` / `padding.ts` directly.
 */

export {
  MEDIA_MAX_SIZE,
  MEDIA_MAX_TOTAL_BYTES,
  MEDIA_THUMBNAIL_FORMAT,
  MediaError,
  MediaDigestMismatch,
  MediaDecryptFail,
  MediaInvalidPadding,
  MediaInvalidBody,
  MediaSizeExceeded,
  THUMBNAIL_MAX_INLINE_BYTES,
  decodeMediaBody,
  encodeMediaBody,
  mediaOpen,
  mediaSeal,
  zeroizeMediaBody,
} from './media';

export type {
  MediaBody,
  MediaSealInput,
  MediaSealResult,
  MediaThumbnail,
  MediaThumbnailFormat,
} from './media';

export { MEDIA_BUCKET, padMedia, unpadMedia } from './padding';
