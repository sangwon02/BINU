/**
 * 방 안 시스템 알림 — "OOO님이 나갔습니다".
 *
 * 문장은 **각 기기가 만든다.** 서버도 같은 문장을 만들지만, 그걸 그대로 그리면 서버가
 * 쓴 평문 줄이 비밀방 대화 흐름에 섞이고 서버가 "누가 언제 나갔다" 를 방에 밀어 넣는
 * 권한을 갖는다. 서버에서 오는 것은 사실뿐이다(누가 · 나갔나 강퇴됐나).
 */

import {
  inviteNoticeText,
  leaveNoticeText,
  systemNoticeDisplayText,
  UNKNOWN_NOTICE_USER,
  useSystemNoticeStore,
} from '@/features/chats/system-notice-store';
import { useLanguageStore } from '@/features/i18n/language-store';

const ROOM = `sg_${'a'.repeat(64)}`;

beforeEach(() => useSystemNoticeStore.setState({ byRoom: {} }));

describe('leaveNoticeText', () => {
  it('스스로 나간 것과 내보내진 것을 구분한다', () => {
    expect(leaveNoticeText({ displayName: '캐롤', kicked: false })).toBe('캐롤님이 나갔습니다.');
    expect(leaveNoticeText({ displayName: '캐롤', kicked: true })).toBe('캐롤님이 내보내졌습니다.');
  });
});

describe('systemNoticeDisplayText — 저장은 한국어, 그릴 때 표시 언어', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('영어 모드: 나감 · 강퇴 · 초대 줄을 영어로', () => {
    expect(systemNoticeDisplayText(leaveNoticeText({ displayName: '캐롤', kicked: false }))).toBe(
      '캐롤 left.',
    );
    expect(systemNoticeDisplayText(leaveNoticeText({ displayName: 'Bob', kicked: true }))).toBe(
      'Bob was removed.',
    );
    expect(systemNoticeDisplayText(inviteNoticeText({ displayName: 'Dave' }))).toBe(
      'Dave was invited.',
    );
    expect(
      systemNoticeDisplayText(leaveNoticeText({ displayName: UNKNOWN_NOTICE_USER, kicked: false })),
    ).toBe('Unknown user left.');
    // 모르는 문장은 그대로.
    expect(systemNoticeDisplayText('그냥 문장')).toBe('그냥 문장');
  });

  it('한국어 모드: 저장된 문장 그대로', () => {
    useLanguageStore.setState({ language: 'ko' });
    const text = leaveNoticeText({ displayName: UNKNOWN_NOTICE_USER, kicked: true });
    expect(text).toBe('알 수 없는 사용자님이 내보내졌습니다.');
    expect(systemNoticeDisplayText(text)).toBe(text);
    expect(systemNoticeDisplayText('캐롤님이 초대되었습니다.')).toBe('캐롤님이 초대되었습니다.');
  });
});

describe('useSystemNoticeStore', () => {
  it('방별로 쌓인다', () => {
    const { add } = useSystemNoticeStore.getState();
    add(ROOM, { text: '캐롤님이 나갔습니다.', ts: 1000, sortTs: 1000, byUserId: null });
    add('other', {
      text: '데이브님이 나갔습니다.',
      ts: 1000,
      sortTs: 1000,
      byUserId: null,
    });

    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(1);
    expect(useSystemNoticeStore.getState().byRoom.other).toHaveLength(1);
  });

  it('같은 사건이 두 경로로 들어와도 한 줄만 남는다', () => {
    // 목록 동기화와 방 안 구독이 같은 프레임을 각각 받는 경우가 있다.
    const { add } = useSystemNoticeStore.getState();
    add(ROOM, { text: '캐롤님이 나갔습니다.', ts: 1000, sortTs: 1000, byUserId: null });
    add(ROOM, { text: '캐롤님이 나갔습니다.', ts: 1500, sortTs: 1500, byUserId: null });

    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(1);
  });

  it('시간이 충분히 벌어지면 다른 사건으로 본다 — 나갔다 다시 들어와 또 나갈 수 있다', () => {
    const { add } = useSystemNoticeStore.getState();
    add(ROOM, { text: '캐롤님이 나갔습니다.', ts: 1000, sortTs: 1000, byUserId: null });
    add(ROOM, { text: '캐롤님이 나갔습니다.', ts: 60_000, sortTs: 60_000, byUserId: null });

    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(2);
  });

  it('사건 id 가 다르면 같은 사람이 다시 나간 것으로 보고 따로 남긴다 (2026-10-14)', () => {
    const { add } = useSystemNoticeStore.getState();
    const base = { text: '캐롤님이 나갔습니다.', byUserId: 'carol' };
    add(ROOM, { ...base, ts: 1000, sortTs: 1000, eventId: 'leave-1' });
    add(ROOM, { ...base, ts: 90_000, sortTs: 90_000, eventId: 'leave-2' });

    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(2);
  });

  it('사건 id 가 같으면 시각이 달라도 같은 신호의 재생이라 한 줄만 남는다', () => {
    const { add } = useSystemNoticeStore.getState();
    const base = { text: '캐롤님이 나갔습니다.', byUserId: 'carol', eventId: 'leave-1' };
    add(ROOM, { ...base, ts: 1000, sortTs: 1000 });
    add(ROOM, { ...base, ts: 9_999_999, sortTs: 9_999_999 });

    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(1);
  });

  it('한 방에 무한히 쌓이지 않는다', () => {
    const { add } = useSystemNoticeStore.getState();
    for (let i = 0; i < 40; i++) {
      add(ROOM, {
        text: `사용자${i}님이 나갔습니다.`,
        ts: i * 10_000,
        sortTs: i * 10_000,
        byUserId: null,
      });
    }
    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toHaveLength(20);
    // 오래된 것부터 버린다.
    expect(useSystemNoticeStore.getState().byRoom[ROOM]?.[0]?.text).toBe(
      '사용자20님이 나갔습니다.',
    );
  });

  it('방을 비울 수 있다', () => {
    const { add, clearRoom } = useSystemNoticeStore.getState();
    add(ROOM, { text: '캐롤님이 나갔습니다.', ts: 1000, sortTs: 1000, byUserId: null });
    clearRoom(ROOM);
    expect(useSystemNoticeStore.getState().byRoom[ROOM]).toBeUndefined();
  });
});
