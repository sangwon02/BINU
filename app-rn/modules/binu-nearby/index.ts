/**
 * `modules/binu-nearby` · Expo Module JS entry.
 *
 * 앱 코드에서는 `@/features/nearby/nearby-native` 를 통해 접근 · 이 파일 자체를 import 하지
 * 않는다. Expo autolinking 이 `expo-module.config.json` 을 스캔해 native 층을 등록하기
 * 위해서만 존재 (`modules/binu-widget` 와 같은 구조).
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

import type { NearbyNativeModule } from '@/features/nearby/nearby-native';

const BinuNearby = requireOptionalNativeModule<NearbyNativeModule>('BinuNearby');

export default BinuNearby;
