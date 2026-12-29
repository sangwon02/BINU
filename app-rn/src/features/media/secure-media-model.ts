import type { MediaAccessRequestResponse } from '@/api/schemas/media';
import { translate } from '@/features/i18n/language-store';

/**
 * Protected-media access state machine. Ported from the legacy
 * `ProtectedMediaAccessStatus` enum + `SecureMediaViewerUiState`
 * (app/.../media/model) and docs/design_docs 10_STATE_MACHINE §10, driven by the
 * server contract in media_receipts.py.
 *
 * `enum` is banned by the skill conventions, so states are an `as const` map.
 * The viewability gate (`isMediaViewable`) is security-critical and fails
 * closed: anything other than an explicitly viewable state is NOT shown.
 */
export const MEDIA_ACCESS_STATUS = {
  ready: 'READY',
  requiresSenderApproval: 'REQUIRES_SENDER_APPROVAL',
  waitingApproval: 'WAITING_APPROVAL',
  approved: 'APPROVED',
  denied: 'DENIED',
  expired: 'EXPIRED',
} as const;
export type MediaAccessStatus = (typeof MEDIA_ACCESS_STATUS)[keyof typeof MEDIA_ACCESS_STATUS];

/**
 * Server wire strings (FROZEN). `message.media_access_status` is set to
 * `waiting_approval` on request and `approved`/`denied` on the sender decision;
 * the `MediaAccessRequest.status` row goes `pending` → `approved`/`denied`.
 */
export const MEDIA_WIRE_STATUS = {
  pending: 'pending',
  waitingApproval: 'waiting_approval',
  approved: 'approved',
  denied: 'denied',
} as const;

export interface MediaStatusInput {
  /** `message_access_status` from the server (nullish when never requested). */
  messageAccessStatus?: string | null;
  /** `protected_media` flag — true when sender-approval is required. */
  protectedMedia?: boolean;
  /** Message expiry has elapsed (disappearing-message timer). */
  expired?: boolean;
}

/**
 * Map the server's nullable `message_access_status` to a viewer state. Expiry
 * trumps everything; an unrecognized status fails closed to a non-viewable,
 * re-requestable state rather than silently rendering protected bytes.
 */
export function deriveMediaAccessStatus(input: MediaStatusInput): MediaAccessStatus {
  if (input.expired) return MEDIA_ACCESS_STATUS.expired;

  const raw = input.messageAccessStatus?.trim().toLowerCase();
  switch (raw) {
    case MEDIA_WIRE_STATUS.waitingApproval:
      return MEDIA_ACCESS_STATUS.waitingApproval;
    case MEDIA_WIRE_STATUS.approved:
      return MEDIA_ACCESS_STATUS.approved;
    case MEDIA_WIRE_STATUS.denied:
      return MEDIA_ACCESS_STATUS.denied;
    case undefined:
    case '':
      return input.protectedMedia
        ? MEDIA_ACCESS_STATUS.requiresSenderApproval
        : MEDIA_ACCESS_STATUS.ready;
    default:
      // Fail closed: unknown server status must not be viewable.
      return MEDIA_ACCESS_STATUS.requiresSenderApproval;
  }
}

/**
 * THE security gate: media bytes may be rendered only when the access state is
 * explicitly viewable. Default/unknown → false.
 */
export function isMediaViewable(status: MediaAccessStatus): boolean {
  return status === MEDIA_ACCESS_STATUS.approved || status === MEDIA_ACCESS_STATUS.ready;
}

/**
 * States from which the viewer can (re)ask the sender for access. The server
 * permits a fresh request whenever no `pending` row exists, so DENIED can
 * re-request; WAITING already has one pending.
 */
export function canRequestMediaAccess(status: MediaAccessStatus): boolean {
  return (
    status === MEDIA_ACCESS_STATUS.requiresSenderApproval || status === MEDIA_ACCESS_STATUS.denied
  );
}

const STATUS_TOKENS = new Set<string>(Object.values(MEDIA_ACCESS_STATUS));

/**
 * Parse a route/navigation param into a viewer state, or undefined if it is not
 * one of the known tokens (the screen then defaults to REQUIRES_SENDER_APPROVAL).
 */
export function parseMediaAccessStatusToken(
  raw: string | null | undefined,
): MediaAccessStatus | undefined {
  return raw && STATUS_TOKENS.has(raw) ? (raw as MediaAccessStatus) : undefined;
}

/** Map a useMedia hook response (request/approve/deny) to a viewer state. */
export function statusFromAccessResponse(
  response: Pick<MediaAccessRequestResponse, 'message_access_status' | 'status'> & {
    status?: string | null;
  },
): MediaAccessStatus {
  if (response.message_access_status && response.message_access_status.trim().length > 0) {
    return deriveMediaAccessStatus({ messageAccessStatus: response.message_access_status });
  }
  switch (response.status?.trim().toLowerCase()) {
    case MEDIA_WIRE_STATUS.approved:
      return MEDIA_ACCESS_STATUS.approved;
    case MEDIA_WIRE_STATUS.denied:
      return MEDIA_ACCESS_STATUS.denied;
    case MEDIA_WIRE_STATUS.pending:
      return MEDIA_ACCESS_STATUS.waitingApproval;
    default:
      return MEDIA_ACCESS_STATUS.requiresSenderApproval;
  }
}

export interface SecureMediaUiInput {
  messageId: string;
  status: MediaAccessStatus;
  /** Disappearing-message timer is scheduled for this message. */
  expiryScheduled?: boolean;
  policyLabels?: string[];
}

export interface SecureMediaUiState {
  messageId: string;
  title: string;
  status: MediaAccessStatus;
  viewable: boolean;
  canRequest: boolean;
  remainingTimeLabel: string;
  caption: string;
  policyLabels: string[];
}

// 문구는 { en, ko } 쌍으로 두고 view-model 을 만드는 순간의 언어로 고른다.
const TITLE = { en: 'Protected Media', ko: '보호 미디어' };
// Remaining-time labels ported 1:1 from legacy AppMockData.secureMediaViewerUiState.
const REMAINING_SCHEDULED = {
  en: 'Expires after viewing or per policy',
  ko: '열람 후 또는 정책 기준으로 만료 예정',
};
const REMAINING_NONE = { en: 'No time limit', ko: '남은 시간 제한 없음' };

// Per-state viewer copy — matches docs §10 "화면 반영" (gate-card / viewer status).
const CAPTION: Record<MediaAccessStatus, { en: string; ko: string }> = {
  [MEDIA_ACCESS_STATUS.ready]: { en: 'Showing protected media.', ko: '보호 미디어를 표시합니다.' },
  [MEDIA_ACCESS_STATUS.requiresSenderApproval]: {
    en: 'This protected media needs the sender’s approval.',
    ko: '송신자 승인이 필요한 보호 미디어입니다.',
  },
  [MEDIA_ACCESS_STATUS.waitingApproval]: {
    en: 'Waiting for the other person to approve.',
    ko: '상대의 승인을 기다리는 중입니다.',
  },
  [MEDIA_ACCESS_STATUS.approved]: {
    en: 'Approved. Showing protected media.',
    ko: '승인되었습니다. 보호 미디어를 표시합니다.',
  },
  [MEDIA_ACCESS_STATUS.denied]: {
    en: 'The request was declined, so this can’t be opened.',
    ko: '승인이 거절되어 열 수 없습니다.',
  },
  [MEDIA_ACCESS_STATUS.expired]: {
    en: 'This protected media has expired.',
    ko: '만료된 보호 미디어입니다.',
  },
};

function pick(text: { en: string; ko: string }): string {
  return translate(text.en, text.ko);
}

/** Build the viewer view-model (legacy SecureMediaViewerUiState parity). */
export function buildSecureMediaUiState(input: SecureMediaUiInput): SecureMediaUiState {
  return {
    messageId: input.messageId,
    title: pick(TITLE),
    status: input.status,
    viewable: isMediaViewable(input.status),
    canRequest: canRequestMediaAccess(input.status),
    remainingTimeLabel: pick(input.expiryScheduled ? REMAINING_SCHEDULED : REMAINING_NONE),
    caption: pick(CAPTION[input.status]),
    policyLabels: input.policyLabels ?? [],
  };
}
