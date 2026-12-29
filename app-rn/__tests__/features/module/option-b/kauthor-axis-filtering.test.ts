/**
 * K_author 재획득 축은 **아는 방만** 쏜다.
 *
 * ⚠️ 회귀 방어 (2026-08-16 실측):
 * 복구 프레임에 conversation_ids 가 없으면 축을 도출한다 — `H(나,상대)` · `H(상대,나)`
 * 두 방과 v2 하위호환 축(내 이름). 예전엔 존재 여부와 무관하게 셋을 **전부** 쏘았다.
 * 비밀 1:1 은 보통 방이 하나라 나머지는 상대 모듈에서 구조적으로 UNKNOWN_ROOM(0x03)이
 * 나는데, 그 실패가 요청자에게 전달되지 않아(서버가 에러 프레임을 스키마에서 떨군다)
 * 축마다 5초 타임아웃을 그대로 먹는다. 재시도까지 20초 동안 BLE 링크가 잠기고, 그
 * 사이 도착한 진짜 메시지는 K_author 가 없어 저장조차 되지 않는다.
 *
 * fail-open 이 중요하다 — 아는 방 목록이 비었으면(콜드부팅) 거르지 않는다. 걸러서
 * 아무 축도 안 남으면 정당한 복구가 영영 안 돈다.
 */

import { secretDirectKAuthorAxesFor } from '@/features/module/option-b/kauthor-relay-dispatcher';
import { secretDirectRoomIdsFor } from '@/features/chats/secret-direct-room-id';
import { useSecretPeerConversationsStore } from '@/features/chats/secret-peer-conversations-store';
import { useSecretSignalMessageStore } from '@/features/chats/secret-signal-message-store-instance';
import { useAuthStore } from '@/store/auth-store';

const SELF = 'alice';
const AUTHOR = 'bob';

function setKnownRooms(roomIds: string[]): void {
  useSecretPeerConversationsStore.setState({
    records: Object.fromEntries(
      roomIds.map((id) => [id, { peer: AUTHOR, createdBy: SELF, createdAt: 0 }]),
    ) as never,
  });
}

beforeEach(() => {
  useAuthStore.setState({ username: SELF });
  useSecretSignalMessageStore.setState({ conversationSummaries: [] } as never);
  useSecretPeerConversationsStore.setState({ records: {} });
});

describe('secretDirectKAuthorAxesFor', () => {
  it('프레임이 방을 지목하면 그것만 쓴다 — 도출하지 않는다', () => {
    const declared = [`sd_${'a'.repeat(64)}`];
    expect(secretDirectKAuthorAxesFor(AUTHOR, declared)).toEqual(declared);
  });

  it('아는 방이 하나면 그 축 하나만 쏜다 — 없는 축에 5초를 버리지 않는다', () => {
    const [roomA, roomB] = secretDirectRoomIdsFor(SELF, AUTHOR);
    setKnownRooms([roomA]);

    const axes = secretDirectKAuthorAxesFor(AUTHOR, []);

    expect(axes).toEqual([roomA]);
    expect(axes).not.toContain(roomB);
    expect(axes).not.toContain(SELF); // v2 축은 옛 대화가 있을 때만
  });

  it('두 방을 다 알면 둘 다 쏜다', () => {
    const rooms = secretDirectRoomIdsFor(SELF, AUTHOR);
    setKnownRooms([...rooms]);

    const axes = secretDirectKAuthorAxesFor(AUTHOR, []);

    for (const r of rooms) expect(axes).toContain(r);
  });

  it('옛 peer 축 대화가 있을 때만 v2 축(내 이름)을 넣는다', () => {
    setKnownRooms([AUTHOR]); // peer 축 대화 id = 상대 이름
    expect(secretDirectKAuthorAxesFor(AUTHOR, [])).toContain(SELF);
  });

  it('아는 방 목록이 비면 거르지 않는다 (fail-open · 콜드부팅)', () => {
    const rooms = secretDirectRoomIdsFor(SELF, AUTHOR);

    const axes = secretDirectKAuthorAxesFor(AUTHOR, []);

    for (const r of rooms) expect(axes).toContain(r);
    expect(axes).toContain(SELF);
  });

  it('아는 방이 있는데 도출값과 하나도 안 겹치면 도출값으로 되돌아간다', () => {
    setKnownRooms([`sd_${'f'.repeat(64)}`]); // 이 작성자와 무관한 방
    const rooms = secretDirectRoomIdsFor(SELF, AUTHOR);

    const axes = secretDirectKAuthorAxesFor(AUTHOR, []);

    for (const r of rooms) expect(axes).toContain(r);
  });

  it('지운 방 표식은 아는 방이 아니다 (2026-10-20) — 지운 방의 상대 키를 다시 받아 오지 않는다', () => {
    // 예전엔 지우면 기록이 없어져 자연히 빠졌다. 표식으로 남긴 뒤에도 같은 결과여야 한다.
    const [live, deleted] = secretDirectRoomIdsFor(SELF, AUTHOR);
    useSecretPeerConversationsStore.setState({
      records: {
        [live]: { peer: AUTHOR, createdBy: SELF, createdAt: 0 },
        [deleted]: { peer: AUTHOR, createdBy: AUTHOR, createdAt: 0, deletedAt: 1 },
      },
    });

    expect(secretDirectKAuthorAxesFor(AUTHOR, [])).toEqual([live]);
  });
});
