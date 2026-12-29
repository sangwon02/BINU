import { EncodingType, readAsStringAsync } from 'expo-file-system/legacy';

import { fromBase64 } from '@/crypto/encoding';

/**
 * Read a picker-returned local file uri into raw bytes. Kept in its own module
 * (no `expo-media-library` import) so callers on the send path — including the
 * secret thread — can pull only `expo-file-system` and stay test-loadable.
 */
export async function readPickedBytes(uri: string): Promise<Uint8Array> {
  const base64 = await readAsStringAsync(uri, { encoding: EncodingType.Base64 });
  return fromBase64(base64);
}
