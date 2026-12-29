/**
 * `modules/binu-module-watch` · Expo Module JS entry. 앱 코드는 `@/features/module/background-module-watch` 를
 * 쓴다 — 이 파일은 Expo autolinking 이 네이티브 층을 등록하기 위해서만 있다(`modules/binu-nearby` 와 같은 구조).
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

export default requireOptionalNativeModule('BinuModuleWatch');
