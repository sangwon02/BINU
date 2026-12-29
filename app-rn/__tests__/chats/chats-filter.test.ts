import { chatRowKey, type ChatRow } from '@/features/chats/chats-model';
import {
  CHATS_FILTER,
  filterChatRows,
  unreadBadgeLabel,
  unreadCountByFilter,
  visibleFilterChips,
} from '@/features/chats/chats-selectors';
import { MODULE_STATUS } from '@/features/module/types';

function row(
  id: string,
  isSecret: boolean,
  isSecretGroup = false,
  secretVisible?: boolean | null,
): ChatRow {
  return {
    id,
    rowKey: chatRowKey({ id, isSecret, isSecretGroup, isGroup: false }),
    title: id,
    preview: '',
    timeLabel: '',
    unreadCount: 0,
    isSecret,
    isSecretGroup,
    isGroup: false,
    memberCount: null,
    lastMessageAt: null,
    peerUsername: null,
    ownerUsername: null,
    isOwnedByMe: false,
    secretVisible,
  };
}

const ROWS = [row('n1', false), row('s1', true), row('n2', false), row('sg1', false, true)];

describe('filterChatRows', () => {
  it('ALL returns every row', () => {
    expect(filterChatRows(ROWS, CHATS_FILTER.all).map((r) => r.id)).toEqual([
      'n1',
      's1',
      'n2',
      'sg1',
    ]);
  });
  it('NORMAL excludes both secret 1:1 and secret group rows', () => {
    expect(filterChatRows(ROWS, CHATS_FILTER.normal).map((r) => r.id)).toEqual(['n1', 'n2']);
  });
  it('SECRET includes secret 1:1 AND secret group rows', () => {
    expect(filterChatRows(ROWS, CHATS_FILTER.secret).map((r) => r.id)).toEqual(['s1', 'sg1']);
  });
});

// 레거시 패리티 — ConversationsRemoteMappers.kt `secretVisible ?: true` +
// ChatsHomeViewModel isVisibleInList. 서버가 secret_visible=false 를 명시한
// 비밀 행만 숨고, null/미지정은 노출이다. 현 서버는 false 를 발행하지 않아
// 오늘은 no-op 방어선이지만, 계약이 살아나면 이 동작이 정본이다.
describe('filterChatRows — secret_visible 레거시 패리티', () => {
  const rows = [
    row('n1', false),
    row('s-hidden', true, false, false),
    row('s-null', true, false, null),
    row('s-unset', true),
    row('sg-hidden', false, true, false),
    row('sg-visible', false, true, true),
  ];

  it('secret_visible=false 인 비밀 행은 ALL 에서 숨는다 (null/미지정은 노출)', () => {
    expect(filterChatRows(rows, CHATS_FILTER.all).map((r) => r.id)).toEqual([
      'n1',
      's-null',
      's-unset',
      'sg-visible',
    ]);
  });

  it('SECRET 필터에서도 숨는다', () => {
    expect(filterChatRows(rows, CHATS_FILTER.secret).map((r) => r.id)).toEqual([
      's-null',
      's-unset',
      'sg-visible',
    ]);
  });

  it('일반 행은 secret_visible=false 라도 절대 숨지 않는다 (레거시도 SECRET 한정)', () => {
    const normalFalse = [row('n-false', false, false, false)];
    expect(filterChatRows(normalFalse, CHATS_FILTER.all).map((r) => r.id)).toEqual(['n-false']);
    expect(filterChatRows(normalFalse, CHATS_FILTER.normal).map((r) => r.id)).toEqual(['n-false']);
  });

  it('모듈 미연결 숨김과 독립적으로 동작한다', () => {
    expect(filterChatRows(rows, CHATS_FILTER.all, { moduleReady: false }).map((r) => r.id)).toEqual(
      ['n1'],
    );
  });
});

describe('visibleFilterChips', () => {
  it('hides the 비밀채팅 chip when the module is off', () => {
    const chips = visibleFilterChips(MODULE_STATUS.off);
    expect(chips.map((c) => c.filter)).toEqual([CHATS_FILTER.all, CHATS_FILTER.normal]);
  });
  it('shows the 비밀채팅 chip when the module is ready', () => {
    const chips = visibleFilterChips(MODULE_STATUS.ready);
    expect(chips.map((c) => c.filter)).toEqual([
      CHATS_FILTER.all,
      CHATS_FILTER.normal,
      CHATS_FILTER.secret,
    ]);
    expect(chips.find((c) => c.filter === CHATS_FILTER.all)?.label).toBe('All');
    expect(chips.find((c) => c.filter === CHATS_FILTER.secret)?.label).toBe('Secret');
  });
});

/**
 * 탭 배지(All / General / Secret) 숫자.
 *
 * 배지는 **그 탭을 눌렀을 때 실제로 보게 될 목록**의 안읽음 합이어야 한다 — 화면이
 * 넘기는 값이 필터 이전의 전체 행이라, 여기서 탭마다 다시 걸러 세지 않으면 세 배지가
 * 전부 같은 숫자가 된다. 모듈이 꺼져 비밀방이 아예 숨겨진 상태에서 Secret 만 숫자를
 * 들고 있으면 "안 보이는데 안읽음이 있다" 가 되는 것도 같은 이유로 막는다.
 */
describe('unreadCountByFilter · unreadBadgeLabel', () => {
  const rows = [
    { ...row('n1', false), unreadCount: 2 },
    { ...row('s1', true), unreadCount: 5 },
    { ...row('n2', false), unreadCount: 0 },
  ];

  it('탭마다 그 탭에 보이는 행만 센다', () => {
    const counts = unreadCountByFilter(rows, {});
    expect(counts.all).toBe(7);
    expect(counts.normal).toBe(2);
    expect(counts.secret).toBe(5);
  });

  it('세션 로컬 추적분과 서버 값 중 큰 쪽을 쓴다 (합산하면 이중 계산)', () => {
    // 비밀 1:1 의 로컬 버킷은 `secret:` prefix 축이다 (unread-store 규칙).
    const counts = unreadCountByFilter(rows, { n1: 4, 'secret:s1': 1 });
    expect(counts.normal).toBe(4);
    expect(counts.secret).toBe(5);
    expect(counts.all).toBe(9);
  });

  it('모듈이 꺼져 비밀방이 숨는 상태면 Secret 배지도 0 이다', () => {
    const counts = unreadCountByFilter(rows, {}, { moduleReady: false });
    expect(counts.secret).toBe(0);
    expect(counts.all).toBe(2);
  });

  it('배지 문구는 99 까지 숫자, 넘으면 99+', () => {
    expect(unreadBadgeLabel(1)).toBe('1');
    expect(unreadBadgeLabel(99)).toBe('99');
    expect(unreadBadgeLabel(100)).toBe('99+');
  });
});
