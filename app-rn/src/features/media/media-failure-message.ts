import { translate } from '@/features/i18n/language-store';

import {
  drmServerTooLargeMessage,
  drmTooLargeMessage,
  isDrmServerTooLargeMessage,
  isDrmTooLargeMessage,
} from './drm-policy';

/**
 * 첨부 실패 원인 → 사용자에게 보여줄 한 줄(부르는 순간의 언어).
 *
 * 왜 필요한가 — 첨부 경로의 실패는 전부 `'전송 중 오류가 발생했습니다'` 한 문장으로
 * 뭉개져 있었다. 100MB 를 넘겨 막힌 것과, 네트워크가 끊긴 것과, 봉투가 손상된 것이
 * 같은 문장으로 보이면 사용자는 재시도해야 할지 파일을 줄여야 할지 알 수 없다.
 * 오류 → 문구 매핑은 렌더와 무관한 순수 판정이라 React 밖에 둔다(#16: 이 저장소는
 * 컴포넌트를 렌더해 검증할 수 없다).
 *
 * `name` 으로 분기하는 이유: 오류 클래스가 crypto/api/미디어 세 레이어에 흩어져
 * 있어 `instanceof` 로 묶으면 이 모듈이 그 셋을 모두 import 해야 하고, 그러면
 * 순수 모듈이 네이티브 의존을 끌고 들어온다.
 */

/**
 * 문구에 박는 상한(MB). **`MEDIA_MAX_TOTAL_BYTES` 와 같은 값이어야 한다.**
 *
 * 상수를 import 하지 않고 숫자를 다시 쓰는 이유는 이 모듈의 순수성 때문이다 —
 * 위 주석대로 crypto 레이어를 끌어오면 네이티브 의존이 딸려 들어온다. 대신
 * `media-failure-message.test.ts` 가 두 값이 어긋나면 실패한다(2026-08-16 에
 * 상한을 100→200 으로 올리면서 이 문구만 100 으로 남아 있던 자리다).
 */
const MAX_MB = 200;

const BYTES_PER_MB = 1024 * 1024;

/**
 * 크기 초과 문구 — 실제로 걸린 한도를 적는다. 사진 · 파일은 48MB, 보호 문서는 25MB 처럼 길마다 한도가
 * 달라서, 숫자 하나를 박아 두면 "200MB 까지 된다" 는데 48MB 에서 막히는 일이 생긴다.
 */
export function mediaTooLargeText(kind: string | undefined, limitBytes: number): string {
  const mb = Math.floor(limitBytes / BYTES_PER_MB);
  if (kind === 'image') {
    return translate(
      `This photo is too large. You can send up to ${mb}MB.`,
      `사진이 너무 커요. ${mb}MB까지 보낼 수 있어요.`,
    );
  }
  if (kind === 'video') {
    return translate(
      `This video is too large. You can send up to ${mb}MB.`,
      `동영상이 너무 커요. ${mb}MB까지 보낼 수 있어요.`,
    );
  }
  return translate(
    `This file is too large. You can send up to ${mb}MB.`,
    `파일이 너무 커요. ${mb}MB까지 보낼 수 있어요.`,
  );
}

const MESSAGE_BY_ERROR_NAME: Record<string, { en: string; ko: string }> = {
  MediaDigestMismatch: {
    en: 'This file is damaged (integrity check failed). Please download it again.',
    ko: '파일이 손상됐습니다(무결성 검사 실패). 다시 받아 주세요.',
  },
  MediaDecryptFail: { en: 'Couldn’t decrypt the file.', ko: '파일을 복호화하지 못했습니다.' },
  MediaInvalidPadding: {
    en: 'This file is damaged. Please download it again.',
    ko: '파일이 손상됐습니다. 다시 받아 주세요.',
  },
  MediaInvalidBody: { en: 'Invalid attachment format.', ko: '첨부 형식이 올바르지 않습니다.' },
  ApiRequestError: {
    en: 'Couldn’t reach the server. Please try again in a moment.',
    ko: '서버와 통신하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  },
};

/** 전송(업로드) 실패 문구. */
export function describeMediaSendFailure(error: unknown): string {
  if (error instanceof Error && isDrmTooLargeMessage(error.message)) return drmTooLargeMessage();
  if (error instanceof Error && isDrmServerTooLargeMessage(error.message)) {
    return drmServerTooLargeMessage();
  }
  return describe(
    error,
    translate(
      'Couldn’t upload. Please try again in a moment.',
      '업로드하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    ),
  );
}

/** 수신(다운로드·복호) 실패 문구. */
export function describeMediaDownloadFailure(error: unknown): string {
  return describe(
    error,
    translate(
      'Couldn’t download the file. Please try again in a moment.',
      '파일을 받지 못했습니다. 잠시 후 다시 시도해 주세요.',
    ),
  );
}

/** 저장(갤러리·공유 시트) 실패 문구. */
export function describeMediaSaveFailure(error: unknown): string {
  return describe(error, translate('Couldn’t save.', '저장하지 못했습니다.'));
}

function describe(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (error.name === 'MediaPickerTooLarge' || error.name === 'MediaSizeExceeded') {
    const { kind, limit, maxBytes } = error as Error & {
      kind?: string;
      limit?: number;
      maxBytes?: number;
    };
    return mediaTooLargeText(kind, limit ?? maxBytes ?? MAX_MB * BYTES_PER_MB);
  }
  const mapped = MESSAGE_BY_ERROR_NAME[error.name];
  if (mapped !== undefined) return translate(mapped.en, mapped.ko);
  // 알 수 없는 오류라도 원문 일부는 남긴다 — 사용자가 스크린샷을 보내면 그게 유일한 단서다.
  const detail = error.message.trim();
  return detail.length > 0 ? `${fallback} (${detail.slice(0, 80)})` : fallback;
}
