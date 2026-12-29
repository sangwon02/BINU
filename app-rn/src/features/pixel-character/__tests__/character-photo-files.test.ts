/** 다운로드 취소와 늦은 완료가 보관 파일을 남기지 않는지 확인한다. */
import { createDownloadResumable, deleteAsync, moveAsync } from 'expo-file-system/legacy';

import {
  clearAllCharacterData,
  commitPendingBackup,
  discardPendingBackup,
  downloadPendingBackup,
} from '../character-photo-files';

const mockFiles = new Set<string>();
interface DownloadJob {
  uri: string;
  finish: (status?: number) => void;
  fail: () => void;
  cancel: jest.Mock<Promise<void>, []>;
}
const mockJobs: DownloadJob[] = [];

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64' },
  createDownloadResumable: jest.fn((_url: string, uri: string) => {
    let finish: DownloadJob['finish'] = () => undefined;
    let fail: DownloadJob['fail'] = () => undefined;
    const promise = new Promise<{ status: number }>((resolve, reject) => {
      finish = (status = 200) => {
        mockFiles.add(uri);
        resolve({ status });
      };
      fail = () => reject(new Error('오프라인'));
    });
    const cancel = jest.fn(async () => undefined);
    mockJobs.push({ uri, finish, fail, cancel });
    return { downloadAsync: () => promise, cancelAsync: cancel };
  }),
  deleteAsync: jest.fn(async (uri: string) => {
    mockFiles.delete(uri);
  }),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    if (!mockFiles.has(from)) throw new Error('파일 없음');
    mockFiles.delete(from);
    mockFiles.add(to);
  }),
  readDirectoryAsync: jest.fn(async () =>
    [...mockFiles].map((uri) => uri.slice('file:///docs/'.length)),
  ),
}));

beforeEach(() => {
  jest.useFakeTimers();
  mockFiles.clear();
  mockJobs.length = 0;
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

it('15초 타임아웃은 네이티브 작업을 취소하고 늦은 완료 파일도 지운다', async () => {
  const pending = downloadPendingBackup('jun', 'https://example.test/original.jpg');
  const first = mockJobs[0];
  await jest.advanceTimersByTimeAsync(14_999);
  expect(first.cancel).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(await pending).toBeNull();
  expect(first.cancel).toHaveBeenCalledTimes(1);
  expect(deleteAsync).toHaveBeenCalledWith(first.uri, { idempotent: true });
  expect(first.cancel.mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(deleteAsync).mock.invocationCallOrder[0],
  );

  const next = downloadPendingBackup('jun', 'https://example.test/new.jpg');
  const second = mockJobs[1];
  expect(second.uri).not.toBe(first.uri);
  second.finish();
  expect(await next).toBe(second.uri);
  first.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(mockFiles.has(first.uri)).toBe(false);
  expect(mockFiles.has(second.uri)).toBe(true);
});

it('진행 중 임시본을 버리면 네이티브 작업을 취소한다', async () => {
  const pending = downloadPendingBackup('jun', 'https://example.test/photo.jpg');
  const job = mockJobs[0];
  await discardPendingBackup(job.uri);
  expect(await pending).toBeNull();
  expect(job.cancel).toHaveBeenCalledTimes(1);
  job.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(mockFiles.has(job.uri)).toBe(false);
});

it('계정 전체 삭제는 다운로드부터 취소하고 늦은 파일도 지운다', async () => {
  const pending = downloadPendingBackup('jun', 'https://example.test/photo.jpg');
  const job = mockJobs[0];
  mockFiles.add('file:///docs/profile-photo-backup-old.jpg');
  mockFiles.add('file:///docs/other.db');
  await clearAllCharacterData();
  expect(await pending).toBeNull();
  expect(job.cancel).toHaveBeenCalledTimes(1);
  job.finish();
  await jest.advanceTimersByTimeAsync(0);
  expect([...mockFiles]).toEqual(['file:///docs/other.db']);
});

it('같은 계정의 동시 다운로드도 서로 다른 파일을 쓰고 선택한 파일만 보관한다', async () => {
  const first = downloadPendingBackup('jun', 'https://example.test/one.jpg');
  const second = downloadPendingBackup('jun', 'https://example.test/two.jpg');
  expect(mockJobs[0].uri).not.toBe(mockJobs[1].uri);
  mockJobs[0].finish();
  mockJobs[1].finish();
  const [firstUri, secondUri] = await Promise.all([first, second]);
  await discardPendingBackup(firstUri!);
  expect(await commitPendingBackup('jun', secondUri!)).toBe(true);
  expect(moveAsync).toHaveBeenCalledWith({
    from: secondUri,
    to: 'file:///docs/profile-photo-backup-jun.jpg',
  });
  expect([...mockFiles]).toEqual(['file:///docs/profile-photo-backup-jun.jpg']);
  expect(createDownloadResumable).toHaveBeenCalledTimes(2);
});

it.each(['http', 'network'])('%s 실패 파일을 남기지 않는다', async (failure) => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const pending = downloadPendingBackup('jun', 'https://example.test/photo.jpg');
  const job = mockJobs[0];
  if (failure === 'http') job.finish(404);
  else job.fail();
  expect(await pending).toBeNull();
  expect(mockFiles.size).toBe(0);
  warn.mockRestore();
});
