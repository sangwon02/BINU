import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';

/**
 * 점프점프 켜고 끄기 (2026-11-12) — 설정 › 채팅. 기기 설정이라 계정을 바꿔도 그대로다(채팅 아바타
 * 모션 스위치와 같다). 기본은 켜짐.
 */
const KEY = 'enabled.v1';
let storage: ReturnType<typeof createMMKV> | null = null;
const jumpJumpStorage = () => (storage ??= createMMKV({ id: 'binu.jumpjump' }));

function readEnabled(): boolean {
  try {
    return jumpJumpStorage().getBoolean(KEY) ?? true;
  } catch {
    return true;
  }
}

interface JumpJumpSettingsState {
  enabled: boolean;
  setEnabled(next: boolean): void;
}

export const useJumpJumpSettings = create<JumpJumpSettingsState>((set) => ({
  enabled: readEnabled(),
  setEnabled: (next) => {
    try {
      jumpJumpStorage().set(KEY, next);
    } catch {
      // 저장이 실패해도 이번 실행 동안은 고른 대로 둔다.
    }
    set({ enabled: next });
  },
}));
