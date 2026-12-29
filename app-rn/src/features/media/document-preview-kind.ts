/**
 * 문서 첨부를 **앱 안에서 실제로 보여줄 수 있는지** 판정하는 순수 규칙.
 *
 * 왜 필요한가 — 전체화면 뷰어는 사진·동영상만 렌더하고 나머지(`MEDIA_FILE_KIND.document`)
 * 는 종류를 가리지 않고 📄 카드 한 장으로 끝냈다. 그래서 PDF 를 받아도 "저장을 눌러 다른
 * 앱으로 열기" 말고는 방법이 없었다. 비밀채팅에서 그건 곧 **평문을 외부 앱으로 내보내는
 * 것**이라, 그냥 열어 보고 싶을 뿐인 사람에게 가장 비싼 길을 강요하는 셈이었다.
 *
 * 그래서 앱 안에서 렌더 가능한 두 갈래만 따로 뽑는다:
 *   - `pdf`  — `react-native-pdf`(pdfium). 이미 의존성에 있고 레거시 뷰어가 쓰던 경로다.
 *   - `text` — 그냥 문자열로 읽어 보여줄 수 있는 것들(txt·md·csv·json·xml·소스코드…).
 * 나머지(hwp·docx·xlsx·zip…)는 RN 에 렌더러가 없다. 서버 변환은 E2E 무저장 원칙상
 * 불가능하다(서버는 암호문만 본다) — 그건 계속 카드 + 공유 시트로 간다.
 *
 * MIME 만 믿지 않고 파일명 확장자도 함께 본다. 안드로이드 픽커가 문서를
 * `application/octet-stream` 으로 넘기는 일이 흔해서, MIME 만 보면 멀쩡한 PDF 가
 * 미리보기 없는 카드로 떨어진다.
 */

import { extensionForMime, sanitizeMediaFileName } from './media-file-naming';

export const DOCUMENT_PREVIEW_KIND = {
  pdf: 'pdf',
  text: 'text',
  /** 앱 안에서 보여줄 방법이 없음 — 카드 + 공유 시트. */
  none: 'none',
} as const;
export type DocumentPreviewKind =
  (typeof DOCUMENT_PREVIEW_KIND)[keyof typeof DOCUMENT_PREVIEW_KIND];

/**
 * 문자열로 읽어도 되는 확장자.
 *
 * ⚠️ 여기 없는 것을 넣을 땐 "바이너리를 UTF-8 로 읽으면 화면이 깨진 글자로 가득 찬다"
 * 는 것만 기억하면 된다. 애매하면 넣지 않는 쪽이 낫다 — 카드로 떨어질 뿐이다.
 */
const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'log',
  'json',
  'xml',
  'yaml',
  'yml',
  'ini',
  'conf',
  'html',
  'htm',
  'css',
  'js',
  'ts',
  'py',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
  'rs',
  'go',
  'sh',
  'sql',
  'srt',
  'vtt',
]);

function normalizeMime(contentType: string): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

/** 파일명에서 확장자만(소문자). 없으면 ''. */
function extensionOfName(filename: string | undefined): string {
  const name = sanitizeMediaFileName(filename ?? '');
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/**
 * 앱 안에서 어떤 방식으로 보여줄 수 있는가.
 *
 * 판정 순서가 중요하다: 확장자를 MIME 보다 **먼저** 본다. 원본 파일명은 보낸 사람이
 * 고른 진짜 이름이고, MIME 은 픽커가 추측해 붙인 값이라 octet-stream 으로 뭉개지는
 * 일이 잦기 때문이다.
 */
export function documentPreviewKindOf(
  contentType: string,
  filename?: string | undefined,
): DocumentPreviewKind {
  const ext = extensionOfName(filename) || extensionForMime(contentType);
  if (ext === 'pdf') return DOCUMENT_PREVIEW_KIND.pdf;
  if (TEXT_EXTENSIONS.has(ext)) return DOCUMENT_PREVIEW_KIND.text;

  const mime = normalizeMime(contentType);
  if (mime === 'application/pdf') return DOCUMENT_PREVIEW_KIND.pdf;
  if (mime.startsWith('text/')) return DOCUMENT_PREVIEW_KIND.text;
  // `application/ld+json`, `image/svg+xml` 같은 접미사 계열도 결국 텍스트다.
  if (mime.endsWith('+json') || mime.endsWith('+xml')) return DOCUMENT_PREVIEW_KIND.text;
  if (mime === 'application/json' || mime === 'application/xml') {
    return DOCUMENT_PREVIEW_KIND.text;
  }
  return DOCUMENT_PREVIEW_KIND.none;
}

/**
 * 텍스트 미리보기를 켜도 되는 최대 크기.
 *
 * 통째로 문자열로 올려 렌더하므로 상한이 필요하다. 로그 파일 하나가 수십 MB 인 일은
 * 드물지 않고, 그걸 `<Text>` 한 덩어리로 올리면 그대로 OOM 이다. 넘으면 미리보기
 * 없이 카드로 떨어진다(저장은 그대로 된다).
 */
export const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

/** 화면에 올릴 최대 글자 수 — 상한 안쪽 파일이라도 한 번 더 자른다. */
export const TEXT_PREVIEW_MAX_CHARS = 200_000;
