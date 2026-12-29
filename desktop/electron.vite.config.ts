import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// 휴대폰 앱의 공용 암호 코드를 그대로 가져온다(`@/…` = app-rn/src). PC 에는 react-native-quick-crypto 가
// 없으므로 빈 모듈로 바꾼다 — 공용 코드가 불러 보다 실패하면 순수 JS(@noble)로 간다.
const alias = [
  {
    find: /^@\/features\/i18n\/language-store$/,
    replacement: resolve(__dirname, 'src/stubs/language.ts'),
  },
  { find: /^@\//, replacement: `${resolve(__dirname, '../app-rn/src')}/` },
  {
    find: /^react-native-quick-crypto(\/.*)?$/,
    replacement: resolve(__dirname, 'src/stubs/no-native-crypto.ts'),
  },
  // 이모티콘 그림 코드(veil-masticon)가 부르는 앱 상태 구독 — PC 에선 빈 구현.
  { find: /^react-native$/, replacement: resolve(__dirname, 'src/stubs/react-native.ts') },
];

export default defineConfig({
  main: { resolve: { alias } },
  preload: {},
  // 화면도 휴대폰 이모티콘 그림 코드를 쓴다. app-rn 쪽 파일이 부르는 react 는 PC 것 하나로 맞춘다.
  renderer: { plugins: [react()], resolve: { alias, dedupe: ['react', 'react-dom'] } },
});
