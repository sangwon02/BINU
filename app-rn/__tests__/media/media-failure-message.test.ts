import { MEDIA_MAX_TOTAL_BYTES, MediaSizeExceeded } from '@/crypto/normal/media';
import {
  describeMediaDownloadFailure,
  describeMediaSaveFailure,
  describeMediaSendFailure,
} from '@/features/media/media-failure-message';
import { MediaPickerTooLarge } from '@/features/media/normal-media-picker';
import { useLanguageStore } from '@/features/i18n/language-store';

function named(name: string, message = ''): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

describe('describeMediaSendFailure', () => {
  // ⚠️ 문구의 숫자는 하드코딩이다(이 모듈은 crypto 를 import 하지 않는다 — 순수 유지).
  // 그래서 상한을 올릴 때 문구만 옛 숫자로 남는 사고가 난다. 2026-08-16 에 100→200 으로
  // 올리면서 실제로 그럴 뻔했다. 이 테스트가 두 값을 묶어 둔다.
  it('실제 상한과 같은 숫자를 말한다 — 문구만 옛 값으로 남지 않게', () => {
    const expectedMb = `${MEDIA_MAX_TOTAL_BYTES / (1024 * 1024)}MB`;
    const over = MEDIA_MAX_TOTAL_BYTES + 1;
    expect(describeMediaSendFailure(new MediaSizeExceeded(over))).toContain(expectedMb);
    expect(
      describeMediaSendFailure(new MediaPickerTooLarge('document', over, MEDIA_MAX_TOTAL_BYTES)),
    ).toContain(expectedMb);
  });

  it('걸린 한도를 그대로 적는다', () => {
    useLanguageStore.setState({ language: 'ko' });
    const mb48 = 48 * 1024 * 1024;
    expect(describeMediaSendFailure(new MediaPickerTooLarge('image', mb48 + 1, mb48))).toBe(
      '사진이 너무 커요. 48MB까지 보낼 수 있어요.',
    );
    expect(describeMediaSendFailure(new MediaPickerTooLarge('document', mb48 + 1, mb48))).toBe(
      '파일이 너무 커요. 48MB까지 보낼 수 있어요.',
    );
    expect(describeMediaSendFailure(new MediaSizeExceeded(mb48 + 1, mb48))).toBe(
      '파일이 너무 커요. 48MB까지 보낼 수 있어요.',
    );
  });

  it('distinguishes a server/network failure', () => {
    expect(describeMediaSendFailure(named('ApiRequestError', '503'))).toContain('server');
  });

  it('shows the file-too-large message without a generic upload prefix', () => {
    const en = 'This file is too large. You can send up to 25MB.';
    expect(describeMediaSendFailure(new Error(en))).toBe(en);
    // 한국어 모드에서 만든 오류도 알아보고, 지금 언어로 보여 준다.
    expect(describeMediaSendFailure(new Error('파일이 너무 커요. 25MB까지 보낼 수 있어요.'))).toBe(
      en,
    );
  });

  it('keeps the Korean wording in Korean mode', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(describeMediaSendFailure(new Error('파일이 너무 커요. 25MB까지 보낼 수 있어요.'))).toBe(
      '파일이 너무 커요. 25MB까지 보낼 수 있어요.',
    );
    expect(describeMediaSendFailure(named('ApiRequestError', '503'))).toContain('서버');
    expect(describeMediaSendFailure('nope')).toBe(
      '업로드하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    );
  });

  it('keeps a short detail for unknown errors so a screenshot is still useful', () => {
    expect(describeMediaSendFailure(new Error('boom'))).toContain('boom');
  });

  it('falls back cleanly for non-Error throwables', () => {
    expect(describeMediaSendFailure('nope')).toBe('Couldn’t upload. Please try again in a moment.');
  });
});

describe('describeMediaDownloadFailure', () => {
  it('explains integrity and decrypt failures separately', () => {
    expect(describeMediaDownloadFailure(named('MediaDigestMismatch'))).toContain('integrity');
    expect(describeMediaDownloadFailure(named('MediaDecryptFail'))).toContain('decrypt');
  });
});

describe('describeMediaSaveFailure', () => {
  it('has its own fallback wording', () => {
    expect(describeMediaSaveFailure(named('Whatever'))).toBe('Couldn’t save.');
  });
});
