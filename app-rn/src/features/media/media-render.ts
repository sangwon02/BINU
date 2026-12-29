import { toBase64 } from '@/crypto/encoding';
import { translate } from '@/features/i18n/language-store';

import { MEDIA_KIND, type MediaKind, type MediaSnapshot } from './media-envelope';

/**
 * Pure render helpers for the secure media viewer. Image renders RAM-only via a
 * `data:` URI (no plaintext ever written to disk). PDF (react-native-pdf) and
 * video (expo-video, #62) need a URI source, so the viewer writes plaintext to
 * an app-private cache file scoped to the viewer mount and deletes it on unmount
 * / module-off (§S15 fail-closed). Only non-preview documents (HWP/Word/…) still
 * fall back to a card. All kinds decode + cache + zeroize identically.
 */

/** Kinds the Expo viewer renders inline via a RAM `data:` URI (image only). */
export function isImageRenderable(kind: MediaKind): boolean {
  return kind === MEDIA_KIND.image;
}

/** RAM-only `data:` URI for an image snapshot. Never touches the filesystem. */
export function imageDataUri(snapshot: MediaSnapshot): string {
  const mime = snapshot.mime.length > 0 ? snapshot.mime : 'image/jpeg';
  return `data:${mime};base64,${toBase64(snapshot.bytes)}`;
}

/** Placeholder copy for kinds with no inline renderer (non-preview documents). */
export function mediaRenderPlaceholder(kind: MediaKind): string {
  if (kind === MEDIA_KIND.document) {
    return translate(
      'This document can’t be previewed in the app.',
      '이 문서는 이 앱에서 미리보기를 지원하지 않아요.',
    );
  }
  return '';
}
