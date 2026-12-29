/**
 * 모듈 고장 기록 — 펌웨어 와이어 해석과, "서버 저장 뒤에만 지운다" 는 순서를 본다.
 */

import { apiClient } from '@/api/client';
import {
  __resetFaultLogPauseForTest,
  encodeFaultSeq,
  parseFaultLogPage,
  uploadModuleFaultLog,
  type ModuleFaultLogPage,
} from '@/features/module/option-b/module-fault-log';
import type { SecretModuleClient } from '@/features/module/option-b/secret-module-client';
import { SecretModuleRequestError } from '@/features/module/option-b/types';

jest.mock('@/api/client', () => ({ apiClient: { request: jest.fn() } }));

const request = apiClient.request as jest.Mock;

function u32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function wirePage(n: number): Uint8Array {
  const out = [1, ...u32(0x00010002), ...u32(7), 0xde, 0xad, 0xbe, 0xef, 0x03, 0x01, 1, n];
  for (let i = 0; i < n; i++) {
    out.push(...u32(10 + i), ...u32(6), ...u32(4242), ...u32(0xfffffffb), ...u32(0x1234));
    out.push(0x10, 3, 9, 0);
  }
  return Uint8Array.from(out);
}

function page(seqs: number[], more = false): ModuleFaultLogPage {
  return {
    firmwareVersion: 1,
    serial: 'deadbeef',
    dropped: 0,
    more,
    records: seqs.map((seq) => ({
      seq,
      boot: 1,
      uptimeMs: 2,
      detail: 3,
      detail2: 4,
      code: 5,
      sub: 6,
      count: 7,
    })),
  };
}

function fakeClient(pages: ModuleFaultLogPage[]) {
  const getFaultLog = jest.fn();
  pages.forEach((p) => getFaultLog.mockResolvedValueOnce(p));
  const ackFaultLog = jest.fn().mockResolvedValue(undefined);
  return {
    client: { getFaultLog, ackFaultLog } as unknown as SecretModuleClient,
    getFaultLog,
    ackFaultLog,
  };
}

beforeEach(() => {
  __resetFaultLogPauseForTest();
  request.mockReset();
  request.mockResolvedValue({ stored: 1 });
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('parseFaultLogPage', () => {
  it('reads every field, including values above int32', () => {
    const parsed = parseFaultLogPage(wirePage(2));
    expect(parsed.firmwareVersion).toBe(0x00010002);
    expect(parsed.serial).toBe('deadbeef');
    expect(parsed.dropped).toBe(0x0103);
    expect(parsed.more).toBe(true);
    expect(parsed.records).toHaveLength(2);
    expect(parsed.records[1]).toEqual({
      seq: 11,
      boot: 6,
      uptimeMs: 4242,
      detail: 0xfffffffb,
      detail2: 0x1234,
      code: 0x10,
      sub: 3,
      count: 9,
    });
  });

  it('honours the byte offset of a sliced buffer', () => {
    const bytes = wirePage(1);
    const padded = new Uint8Array(bytes.length + 8);
    padded.set(bytes, 5);
    expect(parseFaultLogPage(padded.subarray(5, 5 + bytes.length)).records[0].seq).toBe(10);
  });

  it.each([
    ['too short', new Uint8Array(16)],
    ['unknown format', Uint8Array.from([2, ...new Array(16).fill(0)])],
    ['length disagrees with n', wirePage(2).slice(0, -1)],
  ])('rejects %s', (_name, bytes) => {
    expect(() => parseFaultLogPage(bytes)).toThrow(SecretModuleRequestError);
  });
});

it('encodes a sequence number as little-endian uint32', () => {
  expect(Array.from(encodeFaultSeq(0xfffffffe))).toEqual([0xfe, 0xff, 0xff, 0xff]);
});

describe('uploadModuleFaultLog', () => {
  it('does nothing further when the module has no records', async () => {
    const { client, ackFaultLog } = fakeClient([page([])]);
    await uploadModuleFaultLog(client);
    expect(request).not.toHaveBeenCalled();
    expect(ackFaultLog).not.toHaveBeenCalled();
  });

  it('walks every page, uploads once, then acknowledges the last record', async () => {
    const { client, getFaultLog, ackFaultLog } = fakeClient([page([1, 2], true), page([3])]);
    await uploadModuleFaultLog(client);
    expect(getFaultLog.mock.calls).toEqual([[0], [2]]);
    expect(request).toHaveBeenCalledTimes(1);
    const body = request.mock.calls[0][1].body;
    expect(body.serial).toBe('deadbeef');
    expect(body.records.map((r: { seq: number }) => r.seq)).toEqual([1, 2, 3]);
    expect(body.records[0]).toEqual({
      seq: 1,
      boot: 1,
      uptime_ms: 2,
      detail: 3,
      detail2: 4,
      code: 5,
      sub: 6,
      count: 7,
    });
    expect(ackFaultLog).toHaveBeenCalledWith(3);
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(
      ackFaultLog.mock.invocationCallOrder[0],
    );
  });

  it('keeps records on the module when the server fails', async () => {
    request.mockRejectedValue(new Error('offline'));
    const { client, ackFaultLog } = fakeClient([page([1])]);
    await expect(uploadModuleFaultLog(client)).resolves.toBeUndefined();
    expect(ackFaultLog).not.toHaveBeenCalled();
  });

  it('stays quiet on firmware that does not know the command', async () => {
    const getFaultLog = jest.fn().mockRejectedValue(new SecretModuleRequestError('malformed', 'x'));
    const client = { getFaultLog } as unknown as SecretModuleClient;
    await uploadModuleFaultLog(client);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('stops at the page limit if a module keeps saying there is more', async () => {
    const getFaultLog = jest
      .fn()
      .mockImplementation(async (after: number) => page([after + 1], true));
    const ackFaultLog = jest.fn().mockResolvedValue(undefined);
    await uploadModuleFaultLog({ getFaultLog, ackFaultLog } as unknown as SecretModuleClient);
    expect(getFaultLog).toHaveBeenCalledTimes(4);
  });

  it('runs one upload at a time', async () => {
    let release: (p: ModuleFaultLogPage) => void = () => undefined;
    const getFaultLog = jest.fn().mockReturnValue(
      new Promise<ModuleFaultLogPage>((resolve) => {
        release = resolve;
      }),
    );
    const client = { getFaultLog } as unknown as SecretModuleClient;
    const first = uploadModuleFaultLog(client);
    await uploadModuleFaultLog(client);
    expect(getFaultLog).toHaveBeenCalledTimes(1);
    release(page([]));
    await first;
  });
});

describe('uploadModuleFaultLog · 모듈이 답하지 않으면 이번 실행 동안 다시 묻지 않는다', () => {
  // 0x74/0x75 timeout · tag 실패는 클라이언트가 링크를 놓게 한다(session_lost). 재연결 → ready 마다
  // 다시 물으면 재연결이 반복된다 (2026-11-15).
  beforeEach(() => {
    __resetFaultLogPauseForTest();
  });

  it.each(['timeout', 'auth_fail'] as const)(
    'getFaultLog %s → 다음 호출은 묻지 않는다',
    async (kind) => {
      const getFaultLog = jest.fn().mockRejectedValue(new SecretModuleRequestError(kind, 'x'));
      const client = { getFaultLog } as unknown as SecretModuleClient;
      await uploadModuleFaultLog(client);
      await uploadModuleFaultLog(client);
      expect(getFaultLog).toHaveBeenCalledTimes(1);
    },
  );

  it('ackFaultLog timeout 도 같다', async () => {
    const { client, getFaultLog, ackFaultLog } = fakeClient([page([1]), page([1])]);
    ackFaultLog.mockRejectedValue(new SecretModuleRequestError('timeout', 'x'));
    await uploadModuleFaultLog(client);
    await uploadModuleFaultLog(client);
    expect(getFaultLog).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['not_connected (잠깐 끊김)', new SecretModuleRequestError('not_connected', 'x')],
    ['malformed (옛 펌웨어)', new SecretModuleRequestError('malformed', 'x')],
  ])('%s 는 멈추지 않는다 — 다음 연결에서 다시 묻는다', async (_label, err) => {
    const getFaultLog = jest.fn().mockRejectedValue(err);
    const client = { getFaultLog } as unknown as SecretModuleClient;
    await uploadModuleFaultLog(client);
    await uploadModuleFaultLog(client);
    expect(getFaultLog).toHaveBeenCalledTimes(2);
  });

  it('쉬는 시간은 30분이다 — 그 뒤에는 다시 묻는다', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const getFaultLog = jest
      .fn()
      .mockRejectedValueOnce(new SecretModuleRequestError('timeout', 'x'))
      .mockResolvedValue(page([]));
    const client = { getFaultLog } as unknown as SecretModuleClient;
    await uploadModuleFaultLog(client);
    now += 29 * 60_000;
    await uploadModuleFaultLog(client);
    expect(getFaultLog).toHaveBeenCalledTimes(1);
    now += 2 * 60_000;
    await uploadModuleFaultLog(client);
    expect(getFaultLog).toHaveBeenCalledTimes(2);
  });

  it('서버 오류도 멈추지 않는다 — 기록은 모듈에 남고 다음 연결에서 다시 올린다', async () => {
    request.mockRejectedValue(new Error('offline'));
    const { client, getFaultLog } = fakeClient([page([1]), page([1])]);
    await uploadModuleFaultLog(client);
    await uploadModuleFaultLog(client);
    expect(getFaultLog).toHaveBeenCalledTimes(2);
  });
});
