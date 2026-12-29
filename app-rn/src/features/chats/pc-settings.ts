/** PC 비누 — 내 PC 가 알아야 하는 것: '모듈 없으면 가리기' 를 켠 방 · 내 모듈 번호 · 다가올 일정. */

import { bytesToHex } from '@noble/ciphers/utils.js';

import { syncPcSettings } from '@/features/linked-devices/phone-device-service';
import { getStoredFingerprint } from '@/features/module/option-b/module-fingerprint-store';
import {
  getStoredSerialHint,
  serialHintForAnchor,
} from '@/features/module/option-b/module-serial-hint-store';
import { useSecretModuleStore } from '@/features/module/option-b/secret-module-store';
import { scheduleForPc } from '@/features/schedule/pc-schedule';
import { useScheduleStore } from '@/features/schedule/schedule-store';
import { useAuthStore } from '@/store/auth-store';

import { useModuleGateRoomStore } from './module-gate-room-store';

/** 이 폰에 등록된 모듈의 번호(광고에 실리는 4바이트 · hex). 모르면 null. */
async function moduleNumber(): Promise<string | null> {
  const anchor = await getStoredFingerprint().catch(() => null);
  const serial = serialHintForAnchor(await getStoredSerialHint(), anchor);
  return serial === null ? null : bytesToHex(serial);
}

export async function loadPcSettings() {
  await useModuleGateRoomStore.getState().hydrate();
  const { allOn, overrides } = useModuleGateRoomStore.getState();
  return {
    hide: { all: allOn, rooms: overrides },
    module: await moduleNumber(),
    events: await scheduleForPc(),
  };
}

/** 지금 값을 한 번 보내고, 바뀔 때마다 다시 보낸다. 멈추는 함수를 돌려준다. */
export function watchPcSettings(): () => void {
  let sent: string | null = null;
  let stopped = false;
  const check = () =>
    void loadPcSettings().then((now) => {
      const key = JSON.stringify(now);
      // 로그아웃이 비운 값은 보내지 않는다 — PC 가 '가리기 꺼짐' 으로 알면 안 된다.
      if (stopped || key === sent || useAuthStore.getState().signingOut) return;
      sent = key;
      syncPcSettings();
    });
  check();
  const offGate = useModuleGateRoomStore.subscribe(check);
  const offSchedule = useScheduleStore.subscribe(check);
  // 모듈이 붙을 때 번호를 처음 알게 되거나 다른 모듈로 바뀔 수 있다.
  const offModule = useSecretModuleStore.subscribe((s, prev) => {
    if (s.phase !== prev.phase) check();
  });
  return () => {
    stopped = true;
    offGate();
    offSchedule();
    offModule();
  };
}
