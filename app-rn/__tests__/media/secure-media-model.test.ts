import { useLanguageStore } from '@/features/i18n/language-store';
import {
  MEDIA_ACCESS_STATUS,
  buildSecureMediaUiState,
  canRequestMediaAccess,
  deriveMediaAccessStatus,
  isMediaViewable,
  parseMediaAccessStatusToken,
  statusFromAccessResponse,
} from '@/features/media/secure-media-model';

/**
 * Protected-media access state machine (legacy ProtectedMediaAccessStatus +
 * docs/design_docs 10_STATE_MACHINE §10 + server media_receipts.py). Wire status
 * strings (`message_access_status`) are FROZEN: waiting_approval/approved/denied.
 */
describe('deriveMediaAccessStatus (wire → state, fail closed)', () => {
  it('maps the frozen message_access_status strings', () => {
    expect(deriveMediaAccessStatus({ messageAccessStatus: 'waiting_approval' })).toBe(
      MEDIA_ACCESS_STATUS.waitingApproval,
    );
    expect(deriveMediaAccessStatus({ messageAccessStatus: 'approved' })).toBe(
      MEDIA_ACCESS_STATUS.approved,
    );
    expect(deriveMediaAccessStatus({ messageAccessStatus: 'denied' })).toBe(
      MEDIA_ACCESS_STATUS.denied,
    );
  });

  it('is trimmed and case-insensitive against the wire string', () => {
    expect(deriveMediaAccessStatus({ messageAccessStatus: '  APPROVED ' })).toBe(
      MEDIA_ACCESS_STATUS.approved,
    );
  });

  it('expiry wins over any access status', () => {
    expect(deriveMediaAccessStatus({ messageAccessStatus: 'approved', expired: true })).toBe(
      MEDIA_ACCESS_STATUS.expired,
    );
  });

  it('no status → READY for plain media, REQUIRES_SENDER_APPROVAL for protected', () => {
    expect(deriveMediaAccessStatus({ messageAccessStatus: null })).toBe(MEDIA_ACCESS_STATUS.ready);
    expect(deriveMediaAccessStatus({ messageAccessStatus: '' })).toBe(MEDIA_ACCESS_STATUS.ready);
    expect(deriveMediaAccessStatus({ protectedMedia: true })).toBe(
      MEDIA_ACCESS_STATUS.requiresSenderApproval,
    );
  });

  it('fails closed on an unrecognized status (not viewable)', () => {
    const status = deriveMediaAccessStatus({ messageAccessStatus: 'revoked' });
    expect(status).toBe(MEDIA_ACCESS_STATUS.requiresSenderApproval);
    expect(isMediaViewable(status)).toBe(false);
  });
});

describe('isMediaViewable (security-critical: only APPROVED or READY)', () => {
  it('is true only for APPROVED and READY', () => {
    expect(isMediaViewable(MEDIA_ACCESS_STATUS.approved)).toBe(true);
    expect(isMediaViewable(MEDIA_ACCESS_STATUS.ready)).toBe(true);
  });

  it('is false for every gated/blocked state', () => {
    for (const s of [
      MEDIA_ACCESS_STATUS.requiresSenderApproval,
      MEDIA_ACCESS_STATUS.waitingApproval,
      MEDIA_ACCESS_STATUS.denied,
      MEDIA_ACCESS_STATUS.expired,
    ]) {
      expect(isMediaViewable(s)).toBe(false);
    }
  });
});

describe('canRequestMediaAccess (actionable ask states)', () => {
  it('is true for REQUIRES_SENDER_APPROVAL and DENIED (server allows re-request)', () => {
    expect(canRequestMediaAccess(MEDIA_ACCESS_STATUS.requiresSenderApproval)).toBe(true);
    expect(canRequestMediaAccess(MEDIA_ACCESS_STATUS.denied)).toBe(true);
  });

  it('is false while waiting, approved, ready, or expired', () => {
    for (const s of [
      MEDIA_ACCESS_STATUS.waitingApproval,
      MEDIA_ACCESS_STATUS.approved,
      MEDIA_ACCESS_STATUS.ready,
      MEDIA_ACCESS_STATUS.expired,
    ]) {
      expect(canRequestMediaAccess(s)).toBe(false);
    }
  });
});

describe('statusFromAccessResponse (useMedia hook response → state)', () => {
  it('prefers message_access_status when present', () => {
    expect(
      statusFromAccessResponse({ message_access_status: 'waiting_approval', status: 'pending' }),
    ).toBe(MEDIA_ACCESS_STATUS.waitingApproval);
    expect(
      statusFromAccessResponse({ message_access_status: 'approved', status: 'approved' }),
    ).toBe(MEDIA_ACCESS_STATUS.approved);
    expect(statusFromAccessResponse({ message_access_status: 'denied', status: 'denied' })).toBe(
      MEDIA_ACCESS_STATUS.denied,
    );
  });

  it('falls back to the request status when message_access_status is absent', () => {
    expect(statusFromAccessResponse({ message_access_status: null, status: 'pending' })).toBe(
      MEDIA_ACCESS_STATUS.waitingApproval,
    );
    expect(statusFromAccessResponse({ status: 'approved' })).toBe(MEDIA_ACCESS_STATUS.approved);
  });

  it('fails closed when neither field is recognized', () => {
    expect(statusFromAccessResponse({ status: 'something-else' })).toBe(
      MEDIA_ACCESS_STATUS.requiresSenderApproval,
    );
  });
});

describe('parseMediaAccessStatusToken (route param → state)', () => {
  it('accepts the known state tokens', () => {
    expect(parseMediaAccessStatusToken('APPROVED')).toBe(MEDIA_ACCESS_STATUS.approved);
    expect(parseMediaAccessStatusToken('REQUIRES_SENDER_APPROVAL')).toBe(
      MEDIA_ACCESS_STATUS.requiresSenderApproval,
    );
  });

  it('returns undefined for unknown / empty params', () => {
    expect(parseMediaAccessStatusToken('approved')).toBeUndefined(); // wrong case, not a token
    expect(parseMediaAccessStatusToken('')).toBeUndefined();
    expect(parseMediaAccessStatusToken(null)).toBeUndefined();
    expect(parseMediaAccessStatusToken(undefined)).toBeUndefined();
  });
});

describe('buildSecureMediaUiState (legacy SecureMediaViewerUiState parity)', () => {
  it('ports the fixed title and exposes viewable/canRequest flags', () => {
    const ui = buildSecureMediaUiState({
      messageId: 'm1',
      status: MEDIA_ACCESS_STATUS.approved,
    });
    expect(ui.title).toBe('Protected Media');
    expect(ui.messageId).toBe('m1');
    expect(ui.viewable).toBe(true);
    expect(ui.canRequest).toBe(false);
    expect(ui.policyLabels).toEqual([]);
  });

  it('shows the remaining-time labels in English mode', () => {
    expect(
      buildSecureMediaUiState({ messageId: 'm', status: MEDIA_ACCESS_STATUS.approved })
        .remainingTimeLabel,
    ).toBe('No time limit');
    expect(
      buildSecureMediaUiState({
        messageId: 'm',
        status: MEDIA_ACCESS_STATUS.approved,
        expiryScheduled: true,
      }).remainingTimeLabel,
    ).toBe('Expires after viewing or per policy');
  });

  it('ports the remaining-time labels 1:1 from the legacy mock (Korean mode)', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(
      buildSecureMediaUiState({ messageId: 'm', status: MEDIA_ACCESS_STATUS.approved }).title,
    ).toBe('보호 미디어');
    expect(
      buildSecureMediaUiState({ messageId: 'm', status: MEDIA_ACCESS_STATUS.approved })
        .remainingTimeLabel,
    ).toBe('남은 시간 제한 없음');
    expect(
      buildSecureMediaUiState({
        messageId: 'm',
        status: MEDIA_ACCESS_STATUS.approved,
        expiryScheduled: true,
      }).remainingTimeLabel,
    ).toBe('열람 후 또는 정책 기준으로 만료 예정');
  });

  it('carries policy labels through and gives a per-status caption', () => {
    const ui = buildSecureMediaUiState({
      messageId: 'm',
      status: MEDIA_ACCESS_STATUS.waitingApproval,
      policyLabels: ['송신자 승인'],
    });
    expect(ui.policyLabels).toEqual(['송신자 승인']);
    expect(ui.caption.length).toBeGreaterThan(0);
    expect(ui.canRequest).toBe(false);
    expect(ui.viewable).toBe(false);
  });
});
