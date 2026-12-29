/**
 * 모듈 고장 기록 — 사용자 손에 있는 모듈의 부품 · 펌웨어 오류를 서버로 모은다.
 *
 * 모듈은 저장 확인을 받기 전에는 기록을 지우지 않는다. 그래서 어느 단계에서 실패해도 다음 연결에서
 * 다시 올라가고, 서버가 중복을 합친다. 사용자에게 보여 줄 일이 아니므로 실패는 로그만 남긴다.
 *
 * 와이어 정본: docs/PHASE2_BLE_WIRE_SPEC.md § Fault Log.
 */

import { z } from 'zod';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';

import type { SecretModuleClient } from './secret-module-client';
import { SecretModuleRequestError } from './types';

const PAGE_FORMAT = 1;
const PAGE_FIXED_LEN = 17;
const RECORD_LEN = 24;
const SERIAL_OFFSET = 9;
const SERIAL_LEN = 4;
/** 모듈은 16건까지 보관하고 한 번에 5건씩 준다. 잘못된 응답에 매달리지 않게 상한을 둔다. */
const MAX_PAGES = 4;
const UPLOAD_TIMEOUT_MS = 15_000;

export interface ModuleFaultRecord {
  seq: number;
  boot: number;
  uptimeMs: number;
  detail: number;
  detail2: number;
  code: number;
  sub: number;
  count: number;
}

export interface ModuleFaultLogPage {
  firmwareVersion: number;
  /** 모듈 번호 4바이트의 hex. */
  serial: string;
  dropped: number;
  more: boolean;
  records: ModuleFaultRecord[];
}

/** op 0x74 응답 payload 해석. 알 수 없는 형식이면 `malformed`. */
export function parseFaultLogPage(resp: Uint8Array): ModuleFaultLogPage {
  if (resp.length < PAGE_FIXED_LEN || resp[0] !== PAGE_FORMAT) {
    throw new SecretModuleRequestError('malformed', `getFaultLog: bad page len=${resp.length}`);
  }
  const view = new DataView(resp.buffer, resp.byteOffset, resp.byteLength);
  const n = resp[16];
  if (resp.length !== PAGE_FIXED_LEN + n * RECORD_LEN) {
    throw new SecretModuleRequestError(
      'malformed',
      `getFaultLog: len=${resp.length} does not match n=${n}`,
    );
  }

  const records: ModuleFaultRecord[] = [];
  for (let i = 0; i < n; i++) {
    const at = PAGE_FIXED_LEN + i * RECORD_LEN;
    records.push({
      seq: view.getUint32(at, true),
      boot: view.getUint32(at + 4, true),
      uptimeMs: view.getUint32(at + 8, true),
      detail: view.getUint32(at + 12, true),
      detail2: view.getUint32(at + 16, true),
      code: resp[at + 20],
      sub: resp[at + 21],
      count: resp[at + 22],
    });
  }

  return {
    firmwareVersion: view.getUint32(1, true),
    serial: Array.from(resp.subarray(SERIAL_OFFSET, SERIAL_OFFSET + SERIAL_LEN))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(''),
    dropped: view.getUint16(13, true),
    more: resp[15] !== 0,
    records,
  };
}

/** op 0x74 · 0x75 요청 payload — 번호 4바이트. */
export function encodeFaultSeq(seq: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, seq, true);
  return out;
}

const responseSchema = z.object({ stored: z.number() });

let uploading = false;
/**
 * 모듈이 고장 기록 요청에 답하지 않았을 때 다시 묻기까지 쉬는 시간 (2026-11-15).
 *
 * 0x74/0x75 가 timeout 이거나 응답 tag 가 깨지면(auth_fail) 클라이언트가 세션을 버리고 링크를
 * 놓는다(dropLinkAfterSessionLoss). 재연결 → ready 마다 이 업로드가 다시 돌아 같은 일이
 * 반복된다 — 모듈이 끝내 답하지 않으면 3분에 47번 재연결하고, 상대에게 author_offline/online
 * 이 그만큼 간다(시뮬레이션). 그래서 한동안 묻지 않는다.
 *
 * 앱이 꺼질 때까지 멈추지 않는 이유: 한 번의 잠깐 유실(모듈 재부팅 중 등)로 며칠씩 기록을 못
 * 올리게 된다. 모듈은 ack 전에는 지우지 않지만 16건까지만 담고, 넘치면 가장 오래된 미확인
 * 기록을 덮어쓰며 dropped 만 센다(fault_log.c append_locked). 30분이면 무응답 모듈도 30분에
 * 재연결 한 번이다.
 */
const FAULT_LOG_PAUSE_MS = 30 * 60_000;
let pausedUntilMs = 0;

/** 테스트 전용 — 모듈 수준 상태를 되돌린다. */
export function __resetFaultLogPauseForTest(): void {
  pausedUntilMs = 0;
}

/**
 * 연결된 모듈의 고장 기록을 서버로 옮긴다. 기록이 없으면 BLE 왕복 한 번으로 끝난다.
 * 던지지 않는다 — 부트스트랩 흐름에 영향을 주면 안 된다.
 */
export async function uploadModuleFaultLog(client: SecretModuleClient): Promise<void> {
  if (uploading || Date.now() < pausedUntilMs) return;
  uploading = true;
  try {
    const records: ModuleFaultRecord[] = [];
    let page: ModuleFaultLogPage | null = null;
    let after = 0;
    for (let i = 0; i < MAX_PAGES; i++) {
      page = await client.getFaultLog(after);
      records.push(...page.records);
      if (!page.more || page.records.length === 0) break;
      after = page.records[page.records.length - 1].seq;
    }
    if (page === null || records.length === 0) return;

    await apiClient.request(endpoints.moduleFaults, {
      method: 'POST',
      body: {
        serial: page.serial,
        firmware_version: page.firmwareVersion,
        dropped: page.dropped,
        records: records.map((r) => ({
          seq: r.seq,
          boot: r.boot,
          uptime_ms: r.uptimeMs,
          detail: r.detail,
          detail2: r.detail2,
          code: r.code,
          sub: r.sub,
          count: r.count,
        })),
      },
      schema: responseSchema,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });

    await client.ackFaultLog(records[records.length - 1].seq);
    console.log(`[option-b] 모듈 고장 기록 · ${records.length}건 업로드`);
  } catch (err) {
    // 모듈이 답하지 않았거나 응답이 깨졌다 — 링크를 이미 놓았다. 다시 붙어 또 물으면 반복된다.
    // not_connected(잠깐 끊김) · malformed(옛 펌웨어) · 서버 오류는 멈추지 않는다.
    if (
      err instanceof SecretModuleRequestError &&
      (err.kind === 'timeout' || err.kind === 'auth_fail')
    ) {
      pausedUntilMs = Date.now() + FAULT_LOG_PAUSE_MS;
      console.warn(
        '[option-b] 모듈 고장 기록 · 모듈이 답하지 않음 · 30분 동안 다시 묻지 않는다',
        err,
      );
      return;
    }
    // 이 명령을 모르는 옛 펌웨어는 malformed 로 답한다 — 고장이 아니다.
    if (err instanceof SecretModuleRequestError && err.kind === 'malformed') return;
    console.warn('[option-b] 모듈 고장 기록 · 업로드 실패 · 다음 연결에서 재시도', err);
  } finally {
    uploading = false;
  }
}
