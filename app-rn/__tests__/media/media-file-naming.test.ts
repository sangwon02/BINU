import { useLanguageStore } from '@/features/i18n/language-store';
import {
  extensionForMime,
  formatFileSize,
  mediaBubbleLabel,
  mediaFileKindOf,
  mediaFileName,
  mediaKindLabel,
  MEDIA_FILE_KIND,
  MEDIA_SAVE_TARGET,
  mediaSaveTargetFor,
  sanitizeMediaFileName,
  saveRequestSubjectLabel,
} from '@/features/media/media-file-naming';

describe('mediaFileKindOf', () => {
  it('classifies by MIME prefix and treats everything else as a document', () => {
    expect(mediaFileKindOf('image/png')).toBe(MEDIA_FILE_KIND.image);
    expect(mediaFileKindOf('video/mp4')).toBe(MEDIA_FILE_KIND.video);
    expect(mediaFileKindOf('audio/opus')).toBe(MEDIA_FILE_KIND.audio);
    expect(mediaFileKindOf('application/haansofthwp')).toBe(MEDIA_FILE_KIND.document);
    expect(mediaFileKindOf('')).toBe(MEDIA_FILE_KIND.document);
  });

  it('ignores MIME parameters and case', () => {
    expect(mediaFileKindOf('IMAGE/JPEG; charset=binary')).toBe(MEDIA_FILE_KIND.image);
  });
});

describe('mediaSaveTargetFor (갤러리는 사진·동영상 전용)', () => {
  it('routes documents and audio to the share sheet', () => {
    // 이게 문서 저장이 승인 후에도 실패하던 핵심 — MediaLibrary 는 hwp/pdf 를 거부한다.
    expect(mediaSaveTargetFor('application/pdf')).toBe(MEDIA_SAVE_TARGET.share);
    expect(mediaSaveTargetFor('application/haansofthwp')).toBe(MEDIA_SAVE_TARGET.share);
    expect(mediaSaveTargetFor('audio/opus')).toBe(MEDIA_SAVE_TARGET.share);
  });

  it('keeps photos and videos on the gallery path', () => {
    expect(mediaSaveTargetFor('image/jpeg')).toBe(MEDIA_SAVE_TARGET.gallery);
    expect(mediaSaveTargetFor('video/mp4')).toBe(MEDIA_SAVE_TARGET.gallery);
  });
});

describe('extensionForMime', () => {
  it('maps the office / hangul document MIMEs that used to fall through to .bin', () => {
    expect(extensionForMime('application/haansofthwp')).toBe('hwp');
    expect(extensionForMime('application/x-hwp')).toBe('hwp');
    expect(extensionForMime('application/vnd.hancom.hwpx')).toBe('hwpx');
    expect(extensionForMime('application/msword')).toBe('doc');
    expect(
      extensionForMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ).toBe('docx');
    expect(
      extensionForMime('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    ).toBe('xlsx');
    expect(extensionForMime('application/pdf')).toBe('pdf');
    expect(extensionForMime('text/plain')).toBe('txt');
  });

  it('keeps the previously supported media extensions', () => {
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('image/png')).toBe('png');
    expect(extensionForMime('video/mp4')).toBe('mp4');
    expect(extensionForMime('audio/opus')).toBe('opus');
    expect(extensionForMime('audio/mpeg')).toBe('mp3');
  });

  it('derives an extension from the subtype when the table has no entry', () => {
    expect(extensionForMime('image/gif')).toBe('gif');
    expect(extensionForMime('application/zip')).toBe('zip');
  });

  it('falls back to bin for unusable subtypes', () => {
    expect(extensionForMime('application/vnd.some.long.thing')).toBe('bin');
    expect(extensionForMime('garbage')).toBe('bin');
    expect(extensionForMime('')).toBe('bin');
  });
});

describe('sanitizeMediaFileName', () => {
  it('strips path separators so a peer-supplied name cannot escape the cache dir', () => {
    expect(sanitizeMediaFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(sanitizeMediaFileName('a\\b:c*d?e"f<g>h|i.txt')).toBe('a_b_c_d_e_f_g_h_i.txt');
  });

  it('drops leading dots and control characters', () => {
    expect(sanitizeMediaFileName('...hidden.hwp')).toBe('hidden.hwp');
    expect(sanitizeMediaFileName('bad\u0007name.hwp')).toBe('badname.hwp');
  });

  it('returns empty for a name that sanitizes to nothing', () => {
    expect(sanitizeMediaFileName('   ')).toBe('');
    expect(sanitizeMediaFileName('')).toBe('');
  });

  it('truncates long names but keeps the extension', () => {
    const long = `${'가'.repeat(200)}.hwp`;
    const out = sanitizeMediaFileName(long);
    expect(out.length).toBeLessThanOrEqual(96);
    expect(out.endsWith('.hwp')).toBe(true);
  });
});

describe('mediaFileName', () => {
  it('keeps the original document name', () => {
    expect(mediaFileName({ filename: '계약서.hwp', contentType: 'application/haansofthwp' })).toBe(
      '계약서.hwp',
    );
  });

  it('appends the MIME extension when the name has none', () => {
    expect(mediaFileName({ filename: '계약서', contentType: 'application/haansofthwp' })).toBe(
      '계약서.hwp',
    );
  });

  it('falls back to a messageId-derived name so two files never collide', () => {
    expect(mediaFileName({ contentType: 'application/pdf', messageId: 'abcdef0123456789' })).toBe(
      'binu-abcdef01.pdf',
    );
    expect(mediaFileName({ contentType: 'image/png' })).toBe('binu-media.png');
  });
});

describe('mediaBubbleLabel', () => {
  it('shows the document filename instead of an anonymous (파일)', () => {
    expect(
      mediaBubbleLabel({ contentType: 'application/haansofthwp', filename: '계약서.hwp' }),
    ).toBe('📄 계약서.hwp');
  });

  it.each(['application/vnd.binu.drm', 'application/vnd.binu.drm.kauthor'])(
    'hides only the DRM wrapper extension in a secret chat bubble: %s',
    (contentType) => {
      expect(mediaBubbleLabel({ contentType, filename: '계약서.pdf.binu' })).toBe('📄 계약서.pdf');
      expect(mediaBubbleLabel({ contentType, filename: 'notes.binu.pdf.BINU' })).toBe(
        '📄 notes.binu.pdf',
      );
    },
  );

  it('does not alter a non-DRM filename ending in .binu', () => {
    expect(
      mediaBubbleLabel({ contentType: 'application/octet-stream', filename: 'archive.binu' }),
    ).toBe('📄 archive.binu');
  });

  it('still degrades to a kind label when no name travelled with the message', () => {
    expect(mediaBubbleLabel({ contentType: 'application/haansofthwp' })).toBe('(File)');
    expect(mediaBubbleLabel({ contentType: 'image/png', filename: 'x.png' })).toBe('(Photo)');
    expect(mediaBubbleLabel({ contentType: 'video/mp4' })).toBe('(Video)');
    expect(mediaBubbleLabel({ contentType: 'audio/opus' })).toBe('(Voice message)');
  });

  it('keeps the Korean kind labels in Korean mode', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(mediaBubbleLabel({ contentType: 'application/haansofthwp' })).toBe('(파일)');
    expect(mediaBubbleLabel({ contentType: 'image/png', filename: 'x.png' })).toBe('(사진)');
    expect(mediaBubbleLabel({ contentType: 'video/mp4' })).toBe('(동영상)');
    expect(mediaBubbleLabel({ contentType: 'audio/opus' })).toBe('(음성 메시지)');
  });
});

describe('saveRequestSubjectLabel (배너가 "사진" 으로 하드코딩돼 있던 자리)', () => {
  it('prefers the filename, then the kind, then a neutral word', () => {
    expect(saveRequestSubjectLabel({ filename: '계약서.hwp' })).toBe('계약서.hwp');
    expect(saveRequestSubjectLabel({ contentType: 'application/pdf' })).toBe('File');
    expect(saveRequestSubjectLabel({ contentType: 'image/png' })).toBe('Photo');
    expect(saveRequestSubjectLabel({})).toBe('Attachment');
  });

  it('keeps the Korean words in Korean mode', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(saveRequestSubjectLabel({ contentType: 'application/pdf' })).toBe('파일');
    expect(saveRequestSubjectLabel({ contentType: 'image/png' })).toBe('사진');
    expect(saveRequestSubjectLabel({})).toBe('첨부');
  });
});

describe('mediaKindLabel', () => {
  it('maps each kind to a short noun', () => {
    expect(mediaKindLabel('image/png')).toBe('Photo');
    expect(mediaKindLabel('video/mp4')).toBe('Video');
    expect(mediaKindLabel('audio/opus')).toBe('Voice message');
    expect(mediaKindLabel('application/pdf')).toBe('File');
  });

  it('maps each kind to a short Korean noun in Korean mode', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(mediaKindLabel('image/png')).toBe('사진');
    expect(mediaKindLabel('video/mp4')).toBe('동영상');
    expect(mediaKindLabel('audio/opus')).toBe('음성 메시지');
    expect(mediaKindLabel('application/pdf')).toBe('파일');
  });
});

describe('formatFileSize', () => {
  it('scales the unit', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatFileSize(3 * 1024 * 1024 * 1024)).toBe('3.0 GB');
  });

  it('never renders NaN', () => {
    expect(formatFileSize(Number.NaN)).toBe('0 B');
    expect(formatFileSize(-1)).toBe('0 B');
  });
});
