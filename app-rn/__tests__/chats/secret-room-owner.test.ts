/**
 * 비밀방 "방장" 배지 — 비밀 1:1 은 같은 상대와도 방이 매번 새로 생겨서, 목록/헤더에
 * 방장이 안 보이면 어느 방이 내가 만든 방인지(= 폭파할 수 있는 방인지) 알 수 없다.
 *
 * ⚠️ 회귀 방어: 방장을 **모를 때는 배지를 그리지 않는다**. 모르는 것을 "상대가
 * 방장"으로 단정하면, 실제로는 내가 만든 방인데 폭파 버튼이 없는 이유를 잘못 설명하게 된다.
 */

import {
  SECRET_OWNER_ROLE,
  isRoomOwnerSender,
  ownerLineLabel,
  secretOwnerBadgeLabel,
  secretOwnerRole,
} from '@/features/chats/secret-room-owner';

describe('secretOwnerRole', () => {
  it('내가 만든 방이면 MINE', () => {
    expect(secretOwnerRole('alice', 'alice')).toBe(SECRET_OWNER_ROLE.mine);
  });

  it('대소문자는 무시한다 — 서버 username 표기가 흔들려도 소유권 판정은 같아야 한다', () => {
    expect(secretOwnerRole('Alice', 'alice')).toBe(SECRET_OWNER_ROLE.mine);
    expect(secretOwnerRole('alice', 'ALICE')).toBe(SECRET_OWNER_ROLE.mine);
  });

  it('다른 사람이 만든 방이면 PEER', () => {
    expect(secretOwnerRole('bob', 'alice')).toBe(SECRET_OWNER_ROLE.peer);
  });

  it('방장을 모르면(null/빈 값, 로그인 미확정) null — 배지 자체를 그리지 않는다', () => {
    expect(secretOwnerRole(null, 'alice')).toBeNull();
    expect(secretOwnerRole(undefined, 'alice')).toBeNull();
    expect(secretOwnerRole('', 'alice')).toBeNull();
    expect(secretOwnerRole('bob', '')).toBeNull();
    expect(secretOwnerRole('bob', undefined)).toBeNull();
  });
});

describe('secretOwnerBadgeLabel', () => {
  it('내 방은 이름 없이 "내가 방장"', () => {
    expect(secretOwnerBadgeLabel(SECRET_OWNER_ROLE.mine)).toBe('👑 내가 방장');
    // peerLabel 을 줘도 내 방 문구는 바뀌지 않는다.
    expect(secretOwnerBadgeLabel(SECRET_OWNER_ROLE.mine, 'bob')).toBe('👑 내가 방장');
  });

  it('상대 방은 이름을 실어 주고, 이름이 없으면 "상대가 방장"으로 떨어진다', () => {
    expect(secretOwnerBadgeLabel(SECRET_OWNER_ROLE.peer, 'bob')).toBe('👑 bob 방장');
    expect(secretOwnerBadgeLabel(SECRET_OWNER_ROLE.peer)).toBe('👑 상대가 방장');
    expect(secretOwnerBadgeLabel(SECRET_OWNER_ROLE.peer, '   ')).toBe('👑 상대가 방장');
  });

  it('role 이 null 이면 문구도 null', () => {
    expect(secretOwnerBadgeLabel(null)).toBeNull();
    expect(secretOwnerBadgeLabel(null, 'bob')).toBeNull();
  });
});

/**
 * 채팅 목록 아래 줄의 방장 표시 — 앱 문구가 영어라 "Owner · 이름". 왕관 이모지는 쓰지 않는다.
 */
describe('ownerLineLabel', () => {
  it('"Owner · 이름" 으로 쓴다', () => {
    expect(ownerLineLabel('가람')).toBe('Owner · 가람');
    expect(ownerLineLabel('  가람 ')).toBe('Owner · 가람');
  });
});

/**
 * 단톡방 말풍선 위 발신자 이름 옆 "Owner" 표시의 판정.
 * 이름 문자열은 건드리지 않는다(예전 "👑 이름" 은 아바타 이니셜까지 이모지로 만들었다).
 */
describe('isRoomOwnerSender', () => {
  it('방장 메시지면 true', () => {
    expect(isRoomOwnerSender('alice', 'alice')).toBe(true);
  });

  it('방장이 아니면 false', () => {
    expect(isRoomOwnerSender('bob', 'alice')).toBe(false);
  });

  it('대소문자는 무시한다 — 서버 표기가 흔들려도 판정은 같아야 한다', () => {
    expect(isRoomOwnerSender('Alice', 'alice')).toBe(true);
  });

  it('방장을 모르거나 발신자가 비면 false — 잘못 단정하는 것보다 침묵', () => {
    expect(isRoomOwnerSender('alice', null)).toBe(false);
    expect(isRoomOwnerSender('alice', undefined)).toBe(false);
    expect(isRoomOwnerSender('', 'alice')).toBe(false);
  });
});
