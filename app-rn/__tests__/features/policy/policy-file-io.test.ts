/**
 * 보안 파일 고르기 · 예시 파일 내보내기 — 확장자 · 크기 · 읽기 오류(UTF-8 아님 포함), 캐시 사본은 늘 지운다.
 */
import { deleteAsync, readAsStringAsync, writeAsStringAsync } from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { PolicyFileError, pickPolicyFile, sharePresetFile } from '@/features/policy/policy-file-io';
import { POLICY_PRESETS } from '@/features/policy/presets/presets';

const mockGetDocumentAsync = jest.fn();

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (opts?: unknown) => mockGetDocumentAsync(opts),
}));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

const mockRead = jest.mocked(readAsStringAsync);
const mockDelete = jest.mocked(deleteAsync);
const mockWrite = jest.mocked(writeAsStringAsync);
const mockAvailable = jest.mocked(Sharing.isAvailableAsync);
const mockShare = jest.mocked(Sharing.shareAsync);

function picked(name: string, size: number | undefined = 100) {
  return {
    canceled: false,
    assets: [{ name, size, uri: `file:///cache/DocumentPicker/${name}`, mimeType: undefined }],
  };
}

async function pickError(): Promise<PolicyFileError> {
  try {
    await pickPolicyFile();
  } catch (err) {
    if (err instanceof PolicyFileError) return err;
    throw err;
  }
  throw new Error('던지지 않았다');
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAvailable.mockResolvedValue(true);
  mockRead.mockResolvedValue('# 보안 파일\n이름: 내 파일\n');
  mockDelete.mockResolvedValue(undefined);
});

describe('pickPolicyFile', () => {
  it('아무 MIME 으로 열고, 고르지 않으면 null', async () => {
    mockGetDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickPolicyFile()).resolves.toBeNull();
    expect(mockGetDocumentAsync).toHaveBeenCalledWith({
      type: '*/*',
      copyToCacheDirectory: true,
      multiple: false,
    });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it.each(['policy.md', 'POLICY.MD', 'notes.txt'])(
    '%s 는 읽고 캐시 사본을 지운다',
    async (name) => {
      mockGetDocumentAsync.mockResolvedValue(picked(name));
      await expect(pickPolicyFile()).resolves.toEqual({
        fileName: name,
        text: '# 보안 파일\n이름: 내 파일\n',
      });
      expect(mockRead).toHaveBeenCalledWith(`file:///cache/DocumentPicker/${name}`, {
        encoding: 'utf8',
      });
      expect(mockDelete).toHaveBeenCalledWith(`file:///cache/DocumentPicker/${name}`, {
        idempotent: true,
      });
    },
  );

  it.each(['policy.pdf', 'policy.md.docx', 'policy'])('%s 는 확장자 오류', async (name) => {
    mockGetDocumentAsync.mockResolvedValue(picked(name));
    const err = await pickError();
    expect(err.kind).toBe('type');
    expect(err.message).toBe('.md · .txt 파일만 올릴 수 있어요.');
    expect(err.fileName).toBe(name);
    expect(mockRead).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('200KB + BOM 을 넘으면 읽기 전에 크기 오류', async () => {
    mockGetDocumentAsync.mockResolvedValue(picked('big.md', 204804));
    const err = await pickError();
    expect(err.kind).toBe('size');
    expect(err.message).toBe('파일이 200KB보다 커요.');
    expect(err.fileName).toBe('big.md');
    expect(mockRead).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('딱 200KB + 3 은 읽는다(정확한 한도는 파서가)', async () => {
    mockGetDocumentAsync.mockResolvedValue(picked('edge.md', 204803));
    await expect(pickPolicyFile()).resolves.not.toBeNull();
  });

  it('크기를 모르면 읽어 본다', async () => {
    mockGetDocumentAsync.mockResolvedValue(picked('unknown.md', undefined));
    await expect(pickPolicyFile()).resolves.not.toBeNull();
  });

  it('읽기 실패는 read 오류 · 그래도 사본은 지운다', async () => {
    mockGetDocumentAsync.mockResolvedValue(picked('broken.md'));
    mockRead.mockRejectedValue(new Error('io'));
    const err = await pickError();
    expect(err.kind).toBe('read');
    expect(err.message).toBe('파일을 읽지 못했어요.');
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('UTF-8 이 아닌 글(깨진 글자 U+FFFD)은 read 오류', async () => {
    mockGetDocumentAsync.mockResolvedValue(picked('ansi.txt'));
    mockRead.mockResolvedValue(`# ${String.fromCodePoint(0xfffd)}${String.fromCodePoint(0xfffd)}`);
    const err = await pickError();
    expect(err.kind).toBe('read');
    expect(err.fileName).toBe('ansi.txt');
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('사본 지우기가 실패해도 읽은 글은 돌려준다', async () => {
    mockGetDocumentAsync.mockResolvedValue(picked('ok.md'));
    mockDelete.mockRejectedValue(new Error('busy'));
    await expect(pickPolicyFile()).resolves.toMatchObject({ fileName: 'ok.md' });
  });
});

describe('sharePresetFile', () => {
  it('예시 파일 글을 그대로 캐시에 쓰고 공유 창을 연다', async () => {
    await expect(sharePresetFile('변호사', '예시 보안 파일 보내기')).resolves.toBe(true);
    const uri = 'file:///cache/binu-security-file-lawyer.md';
    expect(mockWrite).toHaveBeenCalledWith(uri, POLICY_PRESETS['변호사'].text, {
      encoding: 'utf8',
    });
    expect(mockShare).toHaveBeenCalledWith(uri, {
      mimeType: 'text/markdown',
      UTI: 'public.plain-text',
      dialogTitle: '예시 보안 파일 보내기',
    });
  });

  it('파일 이름은 ASCII', () => {
    for (const preset of Object.values(POLICY_PRESETS)) {
      expect(preset.shareFileName).toMatch(/^[a-z0-9-]+\.md$/);
    }
  });

  it('공유를 못 쓰는 기기면 false · 쓰지도 않는다', async () => {
    mockAvailable.mockResolvedValue(false);
    await expect(sharePresetFile('공무원', 'x')).resolves.toBe(false);
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockShare).not.toHaveBeenCalled();
  });
});
