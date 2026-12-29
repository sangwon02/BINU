/**
 * useNormalMediaDownload · state transitions during download (§ 11.3).
 *
 * 커버리지:
 *   1. body/messageId 이 · null · 초기 · idle · download() 은 · no-op
 *   2. success · loading → ready · localUri 확보
 *   3. failure · error state · error 노출
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockDownloadNormalMedia = jest.fn();
const mockFileCtor = jest.fn();
const mockFileOpen = jest.fn();
const mockFileCreate = jest.fn();
const mockFileDelete = jest.fn();
const mockHandleWriteBytes = jest.fn();
const mockHandleClose = jest.fn();

jest.mock('@/features/media/normal-media-download', () => ({
  downloadNormalMedia: (...args: unknown[]) => mockDownloadNormalMedia(...args),
}));
jest.mock('expo-file-system', () => {
  class FileMock {
    uri: string;
    constructor(_dir: string, name: string) {
      this.uri = `file:///cache/${name}`;
      mockFileCtor();
    }
    delete = () => mockFileDelete();
    create = (opts?: unknown) => mockFileCreate(opts);
    open = (_mode: unknown) => {
      mockFileOpen();
      return {
        writeBytes: (b: Uint8Array) => mockHandleWriteBytes(b),
        close: () => mockHandleClose(),
      };
    };
  }
  return {
    File: FileMock,
    FileMode: { WriteOnly: 'w', ReadOnly: 'r' },
    Paths: { cache: '/cache' },
  };
});

// eslint-disable-next-line import/first
import { useNormalMediaDownload } from '@/features/chats/use-normal-media-download';

const bodyStub = {
  contentType: 'image/jpeg',
  originalSize: 4,
  attachmentId: 'srv-att-D',
  digest: new Uint8Array(32).fill(1),
  mediaKey: new Uint8Array(32).fill(2),
  mediaNonce: new Uint8Array(12).fill(3),
};
const messageId = new Uint8Array(16).fill(0xaa);

beforeEach(() => {
  mockDownloadNormalMedia.mockReset();
  mockFileCtor.mockReset();
  mockFileOpen.mockReset();
  mockFileCreate.mockReset();
  mockFileDelete.mockReset();
  mockHandleWriteBytes.mockReset();
  mockHandleClose.mockReset();
});

describe('useNormalMediaDownload', () => {
  it('body 없으면 · idle · download() no-op', async () => {
    const { result } = await renderHook(() => useNormalMediaDownload(null, messageId));
    expect(result.current.state).toBe('idle');
    await act(async () => {
      await result.current.download();
    });
    expect(mockDownloadNormalMedia).not.toHaveBeenCalled();
  });

  it('성공 · loading → ready · localUri 확보', async () => {
    let resolveDl: (v: unknown) => void = () => {};
    const dlPromise = new Promise((r) => {
      resolveDl = r;
    });
    mockDownloadNormalMedia.mockImplementationOnce(() => dlPromise);
    const { result } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));

    let doneP: Promise<void> = Promise.resolve();
    await act(async () => {
      doneP = result.current.download();
    });
    await waitFor(() => expect(result.current.state).toBe('loading'));

    await act(async () => {
      resolveDl({ bytes: new Uint8Array([9, 9, 9]), contentType: 'image/jpeg' });
      await doneP;
    });

    expect(result.current.state).toBe('ready');
    expect(result.current.localUri).toMatch(/normal-media-/);
    expect(mockHandleWriteBytes).toHaveBeenCalled();
  });

  it('실패 · error state · error 노출', async () => {
    const err = new Error('digest mismatch');
    mockDownloadNormalMedia.mockRejectedValueOnce(err);
    const { result } = await renderHook(() => useNormalMediaDownload(bodyStub, messageId));
    await act(async () => {
      await result.current.download();
    });
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(err);
    expect(result.current.localUri).toBeNull();
  });
});
