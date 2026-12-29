import type { PresetJob } from '../types';

import { PRESET_LAWYER_TEXT } from './preset-lawyer';
import { PRESET_OFFICE_WORKER_TEXT } from './preset-office-worker';
import { PRESET_PUBLIC_SERVANT_TEXT } from './preset-public-servant';

export { PRESET_BASE_TEXT as BASE_POLICY_TEXT } from './preset-base';

export interface PolicyPreset {
  job: PresetJob;
  /** 파일 원문 — "예시 선택" 은 이걸 사용자 파일처럼 가져오고, "예시 파일 받기" 는 그대로 내보낸다. */
  text: string;
  /** 내보낼 때 파일 이름 — 몇몇 안드로이드 앱이 한글 이름을 깨뜨려 ASCII 로 둔다. */
  shareFileName: string;
}

/** 직군 예시 파일 세 개(기본 파일은 앱에 들어 있어 따로 쓰지 않는다). */
export const POLICY_PRESETS: Readonly<Record<PresetJob, PolicyPreset>> = {
  공무원: {
    job: '공무원',
    text: PRESET_PUBLIC_SERVANT_TEXT,
    shareFileName: 'binu-security-file-public-servant.md',
  },
  회사원: {
    job: '회사원',
    text: PRESET_OFFICE_WORKER_TEXT,
    shareFileName: 'binu-security-file-office-worker.md',
  },
  변호사: {
    job: '변호사',
    text: PRESET_LAWYER_TEXT,
    shareFileName: 'binu-security-file-lawyer.md',
  },
};

/** testID · 파일 이름에 쓰는 ASCII 이름. */
export const PRESET_SLUG: Readonly<Record<PresetJob, string>> = {
  공무원: 'public-servant',
  회사원: 'office-worker',
  변호사: 'lawyer',
};
