import {
  __resetInFlightSendsForTest,
  AUTO_RESEND_WINDOW_MS,
  AUTO_RETRY_FAILED_WINDOW_MS,
  INTERRUPTED_SEND_ERROR,
  isSendInFlight,
  isTransientSendError,
  PEER_KEYS_MISSING_SEND_ERROR,
  planInterruptedSends,
  RECIPIENT_PRIVATE_SEND_ERROR,
  recipientPrivateText,
  sendFailureDisplayText,
  staleOutgoingIds,
  trackSend,
  transientFailuresToRetry,
} from '@/features/chats/in-flight-sends';
import { encodeEditBodyText } from '@/features/chats/message-edit';
import { useLanguageStore } from '@/features/i18n/language-store';

beforeEach(() => __resetInFlightSendsForTest());

describe('in-flight-sends', () => {
  it('보내는 동안만 목록에 있고, 실패해도 빠진다', async () => {
    let seen = false;
    await trackSend('m1', async () => {
      seen = isSendInFlight('m1');
    });
    expect(seen).toBe(true);
    expect(isSendInFlight('m1')).toBe(false);
    await expect(
      trackSend('m2', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(isSendInFlight('m2')).toBe(false);
  });

  it('중단된 전송 = 내 pending/sending 중 지금 보내고 있지 않은 것', async () => {
    const rows = [
      { messageId: 'a', senderId: 'me', status: 'pending' },
      { messageId: 'b', senderId: 'me', status: 'sending' },
      { messageId: 'c', senderId: 'me', status: 'sent' },
      { messageId: 'd', senderId: 'bob', status: 'pending' },
      { messageId: 'e', senderId: 'me', status: 'pending' },
    ];
    let inside: string[] = [];
    await trackSend('e', async () => {
      inside = staleOutgoingIds(rows, 'me');
    });
    expect(inside).toEqual(['a', 'b']);
    expect(staleOutgoingIds(rows, '')).toEqual([]);
  });

  it('중단된 전송은 오래된 순으로 다시 보내고, 준비 안 됨 · 빈 본문 · 하루 지난 것만 실패로 둔다', () => {
    const now = 10 * AUTO_RESEND_WINDOW_MS;
    const row = (id: string, ago: number, body: string | null = id) => ({
      messageId: id,
      senderId: 'me',
      status: 'pending',
      bodyText: body,
      timestamp: now - ago,
    });
    const rows = [
      row('newer', 1_000),
      row('older', 5_000),
      row('empty', 2_000, null),
      row('stale-day', AUTO_RESEND_WINDOW_MS + 1),
      { ...row('sent', 1_000), status: 'sent' },
      { ...row('theirs', 1_000), senderId: 'bob' },
    ];
    const plan = planInterruptedSends(rows, 'me', { now, canSend: true });
    expect(plan.resend.map((r) => r.messageId)).toEqual(['older', 'newer']);
    expect(plan.fail.sort()).toEqual(['empty', 'stale-day']);

    // 보낼 준비가 안 됐으면(암호 저장소 미준비) 예전처럼 전부 실패 — 다시 보내기는 남는다.
    const notReady = planInterruptedSends(rows, 'me', { now, canSend: false });
    expect(notReady.resend).toEqual([]);
    expect(notReady.fail.sort()).toEqual(['empty', 'newer', 'older', 'stale-day']);
  });

  it('일시적 실패만 고른다 — 네트워크 · 시간 초과 · 서버 일시 오류 · 중단', () => {
    expect(isTransientSendError('API 0: request timed out')).toBe(true);
    expect(isTransientSendError('Network request failed')).toBe(true);
    expect(isTransientSendError('API 502: bad gateway')).toBe(true);
    expect(isTransientSendError(INTERRUPTED_SEND_ERROR)).toBe(true);
    expect(isTransientSendError('API 403: sender_not_member')).toBe(false);
    expect(isTransientSendError('missing user id')).toBe(false);
    expect(isTransientSendError(undefined)).toBe(false);
  });

  it('다시 보낼 실패 — 내 것 · 본문 있음 · 10분 안 · 보내는 중 아님 · 오래된 순', () => {
    const row = (id: string, over: Record<string, unknown> = {}) => ({
      messageId: id,
      senderId: 'me',
      status: 'failed',
      bodyText: 'x',
      timestamp: 1_000_000,
      errorMessage: 'API 0: request timed out',
      ...over,
    });
    const now = 1_000_000 + 60_000;
    const picked = transientFailuresToRetry(
      [
        row('b', { timestamp: 1_000_100 }),
        row('a'),
        row('peer', { senderId: 'you' }),
        row('perm', { errorMessage: 'API 403: no' }),
        row('old', { timestamp: now - AUTO_RETRY_FAILED_WINDOW_MS - 1 }),
        row('media', { bodyText: null }),
        row('sent', { status: 'sent' }),
      ],
      'me',
      now,
    ).map((r) => r.messageId);
    expect(picked).toEqual(['a', 'b']);
  });

  it('못 보낸 수정본은 자동으로 다시 보내지 않는다 — 말없이 글이 바뀌지 않게 (2026-10-31)', () => {
    const now = 1_000_000 + 60_000;
    const failed = (id: string, bodyText: string) => ({
      messageId: id,
      senderId: 'me',
      status: 'failed',
      bodyText,
      timestamp: 1_000_000,
      errorMessage: 'API 0: request timed out',
    });
    const edit = encodeEditBodyText({ messageId: 'm1', senderId: 'me' }, '7시', '8시');
    const picked = transientFailuresToRetry(
      [failed('edit', edit), failed('plain', '안녕')],
      'me',
      now,
    ).map((r) => r.messageId);
    expect(picked).toEqual(['plain']);
  });
});

describe('sendFailureDisplayText — 저장된 한국어 사유를 그릴 때 옮긴다', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('영어 모드: 아는 사유는 영어로, 모르는 사유는 그대로', () => {
    expect(sendFailureDisplayText(INTERRUPTED_SEND_ERROR)).toBe(
      'Sending was interrupted. Please send it again.',
    );
    expect(sendFailureDisplayText(PEER_KEYS_MISSING_SEND_ERROR)).toMatch(/^The recipient/);
    expect(sendFailureDisplayText('API 500: boom')).toBe('API 500: boom');
    expect(sendFailureDisplayText('toString')).toBe('toString');
  });

  it('한국어 모드: 저장값 그대로', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(sendFailureDisplayText(INTERRUPTED_SEND_ERROR)).toBe(INTERRUPTED_SEND_ERROR);
    expect(sendFailureDisplayText(PEER_KEYS_MISSING_SEND_ERROR)).toBe(
      '상대가 아직 E2EE 키를 등록하지 않았습니다 (상대 기기에서 앱 로그인 필요)',
    );
  });

  it('저장값(자동 재전송 키)은 바뀌지 않았다', () => {
    expect(INTERRUPTED_SEND_ERROR).toBe('전송이 중단됐어요. 다시 보내 주세요.');
    expect(isTransientSendError(INTERRUPTED_SEND_ERROR)).toBe(true);
  });

  // 2026-10-27 — 비공개 계정에 승인 전에 보내면 서버가 403 `recipient_private` 로 거절한다.
  // 행에는 `ApiRequestError` 메시지 원문이 저장된다 — 영어 원문 대신 안내를 그린다.
  describe('403 recipient_private (비공개 계정 · 승인 전)', () => {
    it('저장된 원문은 서버 오류 메시지 모양 그대로다', () => {
      expect(RECIPIENT_PRIVATE_SEND_ERROR).toBe('API 403: recipient_private');
    });

    it('한국어 모드: "상대가 수락하면 메시지를 보낼 수 있어요"', () => {
      useLanguageStore.setState({ language: 'ko' });
      expect(sendFailureDisplayText('API 403: recipient_private')).toBe(
        '상대가 수락하면 메시지를 보낼 수 있어요',
      );
    });

    it('영어 모드: 원문 대신 영어 안내', () => {
      expect(sendFailureDisplayText('API 403: recipient_private')).toBe(
        'You can message them once they accept your request.',
      );
    });

    it('입력창 잠금 문구와 같은 말이다 (`recipientPrivateText`)', () => {
      useLanguageStore.setState({ language: 'ko' });
      expect(sendFailureDisplayText(RECIPIENT_PRIVATE_SEND_ERROR)).toBe(recipientPrivateText());
    });

    it('다시 보내도 같은 결과라 자동 재전송 대상이 아니다', () => {
      expect(isTransientSendError(RECIPIENT_PRIVATE_SEND_ERROR)).toBe(false);
    });

    it('다른 403 은 예전처럼 원문 그대로다', () => {
      expect(sendFailureDisplayText('API 403: Peer relation not established')).toBe(
        'API 403: Peer relation not established',
      );
    });
  });
});
