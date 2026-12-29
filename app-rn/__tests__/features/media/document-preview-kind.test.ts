/**
 * documentPreviewKindOf — 문서를 앱 안에서 보여줄 수 있는지 판정하는 순수 규칙.
 *
 * 핵심 계약: **확장자가 MIME 을 이긴다.** 안드로이드 픽커가 문서를
 * `application/octet-stream` 으로 넘기는 일이 흔해서, MIME 만 보면 멀쩡한 PDF 가
 * 미리보기 없는 카드로 떨어진다.
 */

import {
  DOCUMENT_PREVIEW_KIND,
  documentPreviewKindOf,
} from '@/features/media/document-preview-kind';

describe('documentPreviewKindOf', () => {
  it('PDF — MIME 으로도 확장자로도 잡는다', () => {
    expect(documentPreviewKindOf('application/pdf')).toBe(DOCUMENT_PREVIEW_KIND.pdf);
    expect(documentPreviewKindOf('application/pdf; charset=binary')).toBe(
      DOCUMENT_PREVIEW_KIND.pdf,
    );
    expect(documentPreviewKindOf('application/octet-stream', '계약서.pdf')).toBe(
      DOCUMENT_PREVIEW_KIND.pdf,
    );
    expect(documentPreviewKindOf('application/octet-stream', 'REPORT.PDF')).toBe(
      DOCUMENT_PREVIEW_KIND.pdf,
    );
  });

  it('텍스트 계열 — text/*, json/xml, 접미사 계열, 소스코드 확장자', () => {
    expect(documentPreviewKindOf('text/plain')).toBe(DOCUMENT_PREVIEW_KIND.text);
    expect(documentPreviewKindOf('text/csv')).toBe(DOCUMENT_PREVIEW_KIND.text);
    expect(documentPreviewKindOf('application/json')).toBe(DOCUMENT_PREVIEW_KIND.text);
    expect(documentPreviewKindOf('application/ld+json')).toBe(DOCUMENT_PREVIEW_KIND.text);
    expect(documentPreviewKindOf('application/octet-stream', 'notes.md')).toBe(
      DOCUMENT_PREVIEW_KIND.text,
    );
    expect(documentPreviewKindOf('application/octet-stream', 'server.log')).toBe(
      DOCUMENT_PREVIEW_KIND.text,
    );
  });

  it('RN 에 렌더러가 없는 것들은 none — 카드 + 공유 시트로 간다', () => {
    expect(documentPreviewKindOf('application/x-hwp', '보고서.hwp')).toBe(
      DOCUMENT_PREVIEW_KIND.none,
    );
    expect(
      documentPreviewKindOf(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '이력서.docx',
      ),
    ).toBe(DOCUMENT_PREVIEW_KIND.none);
    expect(documentPreviewKindOf('application/x-zip-compressed', 'bundle.zip')).toBe(
      DOCUMENT_PREVIEW_KIND.none,
    );
    expect(documentPreviewKindOf('application/octet-stream')).toBe(DOCUMENT_PREVIEW_KIND.none);
  });

  it('경로 문자가 섞인 파일명도 확장자를 제대로 뽑는다', () => {
    // sanitize 가 `/` 를 `_` 로 바꾸므로 확장자는 마지막 점 뒤가 그대로 남는다.
    expect(documentPreviewKindOf('application/octet-stream', '../../etc/passwd.txt')).toBe(
      DOCUMENT_PREVIEW_KIND.text,
    );
  });

  it('확장자가 없으면 MIME 으로 떨어진다', () => {
    expect(documentPreviewKindOf('application/pdf', 'no-extension-name')).toBe(
      DOCUMENT_PREVIEW_KIND.pdf,
    );
  });
});
