/**
 * 갤러리 저장 임시 파일 위생 (2026-09-08).
 *
 * 배경: `saveMediaToGallery` 는 캐시에 임시 파일을 쓴 뒤 `MediaLibrary.saveToLibraryAsync`
 * 에 넘기는데, MediaLibrary 는 갤러리로 **복사**한다(이동이 아니다). 그런데 임시 파일을
 * 지우지 않아 저장할 때마다 원본 크기 사본이 캐시에 하나씩 영구히 쌓였다. 파일명이
 * `binu-<messageId>.<ext>` 라 large-media-transfer 의 부팅 sweep 이 보는 프리픽스
 * (`normal-media-`·`secret-media-`·`secret-large-`)에도 안 걸려 재부팅으로도 회수되지
 * 않았다. 바로 옆 `shareMediaBytes` 는 같은 자리에서 `finally` 로 지우고 있었다.
 *
 * 함께 못 박는 것: 파일명 정규화. `entry.name` 은 상대가 보낸 값이라 경로 구분자가
 * 남으면 캐시 밖으로 쓰기가 샌다(`sanitizeMediaFileName` 주석 참고).
 */

const mockWritten: { uri: string; contents: string }[] = [];
const mockDeleted: string[] = [];
const mockSavedToLibrary: string[] = [];
let mockSaveShouldThrow = false;

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64' },
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(async (uri: string, contents: string) => {
    mockWritten.push({ uri, contents });
  }),
  deleteAsync: jest.fn(async (uri: string) => {
    mockDeleted.push(uri);
  }),
}));

jest.mock('expo-media-library/legacy', () => ({
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  saveToLibraryAsync: jest.fn(async (uri: string) => {
    if (mockSaveShouldThrow) throw new Error('save failed');
    mockSavedToLibrary.push(uri);
  }),
}));

// jest.mock 은 호이스팅되지만 위 mock 상태 변수는 아니다 — import 를 맨 위로 올리면
// 팩토리가 TDZ 의 mockWritten 을 건드려 ReferenceError 가 난다. 그래서 선언 뒤에 둔다.
// eslint-disable-next-line import/first
import * as MediaLibrary from 'expo-media-library/legacy';

// eslint-disable-next-line import/first
import { saveMediaToGallery } from '@/features/media/normal-media-transfer';

const entry = (name: string) => ({
  bytes: new Uint8Array([1, 2, 3]),
  mime: 'image/jpeg',
  name,
});

describe('saveMediaToGallery · 임시 파일 위생', () => {
  beforeEach(() => {
    mockWritten.length = 0;
    mockDeleted.length = 0;
    mockSavedToLibrary.length = 0;
    mockSaveShouldThrow = false;
    (MediaLibrary.requestPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true });
  });

  it('저장에 성공하면 캐시 임시 파일을 지운다', async () => {
    await expect(saveMediaToGallery(entry('binu-m1.jpg'))).resolves.toBe(true);

    expect(mockWritten).toHaveLength(1);
    expect(mockSavedToLibrary).toEqual([mockWritten[0].uri]);
    // 핵심 — 갤러리가 복사해 갔으니 캐시 사본은 남으면 안 된다.
    expect(mockDeleted).toEqual([mockWritten[0].uri]);
  });

  it('저장이 실패해도 임시 파일을 지운다 (finally)', async () => {
    mockSaveShouldThrow = true;

    await expect(saveMediaToGallery(entry('binu-m2.jpg'))).rejects.toThrow('save failed');

    // 실패 경로에서 안 지우면 실패할수록 캐시가 불어난다.
    expect(mockDeleted).toEqual([mockWritten[0].uri]);
  });

  it('상대가 보낸 파일명의 경로 구분자를 캐시 경로에 그대로 붙이지 않는다', async () => {
    await saveMediaToGallery(entry('../../evil/pwn.jpg'));

    expect(mockWritten).toHaveLength(1);
    // 지켜야 하는 성질은 "`..` 이라는 글자가 없다" 가 아니라 **캐시 디렉터리를 벗어나는
    // 경로가 만들어지지 않는다** 이다. 구분자가 `_` 로 치환되면 `..` 이 남아 있어도
    // 한 개의 평범한 파일명일 뿐이라 상위로 못 올라간다.
    const uri = mockWritten[0].uri;
    expect(uri.startsWith('file:///cache/')).toBe(true);
    const fileName = uri.slice('file:///cache/'.length);
    expect(fileName).not.toMatch(/[\/]/);
    expect(fileName.length).toBeGreaterThan(0);
  });

  it('권한을 거부하면 false 를 주고 아무 파일도 쓰지 않는다', async () => {
    (MediaLibrary.requestPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false });

    await expect(saveMediaToGallery(entry('binu-m3.jpg'))).resolves.toBe(false);

    expect(mockWritten).toHaveLength(0);
    expect(mockDeleted).toHaveLength(0);
  });
});
