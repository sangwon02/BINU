/**
 * `modules/binu-identity` · Expo Module JS entry.
 *
 * 앱 코드에서는 `@/crypto/normal/identity` 를 통해 접근 · 이 파일 자체를 import 하지
 * 않는다. Expo autolinking 이 · `expo-module.config.json` 을 스캔해 · native 층을
 * 등록하기 위해서만 존재.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

import type { BinuIdentityNativeModule } from '@/crypto/normal/identity';

const BinuIdentity = requireOptionalNativeModule<BinuIdentityNativeModule>('BinuIdentity');

export default BinuIdentity;
