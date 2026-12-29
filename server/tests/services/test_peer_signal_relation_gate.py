"""peer 축 신호의 관계 게이트 — **비친구 그룹 멤버**가 막히지 않는지 (2026-08-09).

## 고치는 결함

비밀채팅 "바로가기" 카드를 그룹에 뿌리면, 그 카드를 탭한 사람이 카드 발신자에게
peer 축 `secret_conversation_started` 로 소유권("이 방의 방장은 카드 발신자다")을
알린다. 그룹에 뿌린 카드는 발신 시점에 대상이 없어(누가 탭할지 모른다) 발신 기기가
스스로 1:1 레코드를 만들 수 없으므로, **그 통지가 대칭을 세우는 유일한 축**이다.

그런데 게이트가 친구(양방향 follow)만 통과시켰다. 그룹에는 초대 링크·QR 로 들어온
비친구 멤버가 섞이므로, 그런 멤버가 탭하면 통지가 403 으로 버려지고 → 카드 발신자
기기는 방장을 모른 채 남았다가 → 탭한 쪽의 첫 비밀 메시지가 도착하는 순간 앱의 A1
폴백이 "먼저 보낸 쪽이 방장" 이라고 추정을 박는다. 결과적으로 같은 방의 방장이 두
기기에서 정반대로 굳었고, 재연결 재발신도 403 이라 복구축이 없었다.

## 이 스위트가 못으로 박는 것

`_peer_signal_relation_ok` 의 통과/거부 조합. 게이트만 검증하면 되므로 수신자
소켓은 붙이지 않는다 — 게이트를 통과하면 `_queue_signal_for_peer` 는 온라인 소켓이
없어 조용히 끝나고(무저장 라이브 릴레이), 막히면 403 을 던진다. 즉 "예외가 나는가"
가 곧 게이트 판정이다.

권한이 넓어지지 않는다는 근거도 함께 박는다: 방 축(`_queue_signal_for_room`)은
signal_type 을 제한하지 않고 방 멤버십만 보므로 같은 방 멤버는 이미 임의의 신호를
방 전원에게 보낼 수 있다. 아무 관계도 없는 사용자(친구도 아니고 방도 안 겹침)는
그대로 403 이어야 한다.
"""

from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager

# 그룹방 — alice(카드 발신자) · bob(비친구 멤버) · carol(친구 멤버) 가 함께 있다.
_GROUP = "g_" + "a" * 64
# 아무도 안 겹치는 별개 방 — mallory 전용(방 공유 폴백이 헛돌지 않는지).
_OTHER = "g_" + "b" * 64

_SIGNAL = "secret_conversation_started"


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """in-memory sqlite + 세션메이커 몽키패치.

    시드:
      - alice · bob · carol · mallory
      - 그룹방 _GROUP: alice · bob · carol  (bob 은 **비친구** 멤버)
      - 별개 방 _OTHER: mallory 혼자        (alice 와 아무 접점 없음)
      - follow: alice ↔ carol (양방향 = 친구), alice → mallory (단방향뿐)
    """
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    sessionmaker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)

    monkeypatch.setattr(database, "AsyncSessionLocal", sessionmaker)

    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
                models.User(username="carol", password="x", nickname="Carol"),
                models.User(username="mallory", password="x", nickname="Mallory"),
            ]
        )
        s.add_all(
            [
                models.Room(id=_GROUP, name="group", conversation_type="group"),
                models.Room(id=_OTHER, name="other", conversation_type="group"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_GROUP, username="alice"),
                models.RoomMember(room_id=_GROUP, username="bob"),
                models.RoomMember(room_id=_GROUP, username="carol"),
                models.RoomMember(room_id=_OTHER, username="mallory"),
            ]
        )
        s.add_all(
            [
                models.Follow(follower_username="alice", followee_username="carol"),
                models.Follow(follower_username="carol", followee_username="alice"),
                # 단방향뿐 — 친구가 아니다.
                models.Follow(follower_username="alice", followee_username="mallory"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


async def _leave_group(sessionmaker, username: str) -> None:
    """_GROUP 에서 한 명을 빼낸다 (row id 에 기대지 않는다)."""
    async with sessionmaker() as s:
        member = (
            (
                await s.execute(
                    select(models.RoomMember).where(
                        and_(
                            models.RoomMember.room_id == _GROUP,
                            models.RoomMember.username == username,
                        )
                    )
                )
            )
            .scalars()
            .one()
        )
        await s.delete(member)
        await s.commit()


async def _relay(manager, *, sender: str, peer: str) -> None:
    """peer 축 신호 한 건 릴레이 시도. 게이트에 막히면 HTTPException(403)."""
    await manager._queue_signal_for_peer(
        peer,
        sender,
        _SIGNAL,
        peer,
        {"created_by": sender},
    )


# ---------------------------------------------------------------------------
# 통과해야 하는 관계
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_non_friend_group_member_may_signal(harness):
    """**이 결함의 회귀 못** — bob 은 alice 와 친구가 아니지만 같은 그룹 멤버다.

    bob 이 그룹에 뿌려진 바로가기 카드를 탭하고 alice 에게 소유권을 알리는 경로.
    예전엔 여기서 403 이 나서 alice 기기가 방장을 영영 몰랐다.
    """
    await _relay(harness.manager, sender="bob", peer="alice")


@pytest.mark.asyncio
async def test_group_membership_works_in_both_directions(harness):
    """방 공유는 대칭이다 — alice → bob 도 같은 이유로 통과해야 한다.

    (재연결 재발신은 양쪽 기기 모두에서 돌 수 있다.)
    """
    await _relay(harness.manager, sender="alice", peer="bob")


@pytest.mark.asyncio
async def test_friends_without_shared_room_still_pass(harness):
    """원래 게이트(친구)는 그대로 — 1:1 카드 경로가 회귀하지 않는지."""
    # carol 을 그룹에서 빼서 "방은 안 겹치고 친구이기만 한" 관계로 만든다.
    await _leave_group(harness.sessionmaker, "carol")

    await _relay(harness.manager, sender="carol", peer="alice")


# ---------------------------------------------------------------------------
# 막아야 하는 관계 — 완화가 스팸/DoS 통로를 열지 않았는지
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_stranger_is_still_rejected(harness):
    """친구도 아니고 방도 안 겹치면 그대로 403 (단방향 follow 로는 부족)."""
    with pytest.raises(HTTPException) as exc:
        await _relay(harness.manager, sender="mallory", peer="alice")
    assert exc.value.status_code == 403
    assert exc.value.detail == "Peer relation not established"


@pytest.mark.asyncio
async def test_membership_in_a_different_room_does_not_count(harness):
    """방을 "하나라도 공유" 여야 한다 — 각자 다른 방에 있는 건 접점이 아니다."""
    with pytest.raises(HTTPException) as exc:
        await _relay(harness.manager, sender="mallory", peer="bob")
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_self_relay_is_unchanged(harness):
    """자기 자신은 방을 자명하게 공유하지만 폴백에서 제외한다.

    이 완화의 대상(그룹 카드 소유권 통지)이 아니고, self 릴레이를 새로 열 이유도
    없다 — 친구 게이트만 보던 기존 동작 그대로 403.
    """
    with pytest.raises(HTTPException) as exc:
        await _relay(harness.manager, sender="alice", peer="alice")
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_leaving_the_group_closes_the_channel(harness):
    """방을 나가면 통로도 닫힌다 — 멤버십은 지금 시점으로 판정한다."""
    await _leave_group(harness.sessionmaker, "bob")

    with pytest.raises(HTTPException) as exc:
        await _relay(harness.manager, sender="bob", peer="alice")
    assert exc.value.status_code == 403


# ---------------------------------------------------------------------------
# 일반 신호는 일반 1:1 규칙 (2026-10-27) — 위 테스트들은 비밀 신호(소유권 통지)다
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_normal_signal_from_a_stranger_to_a_public_account_passes(harness):
    """mallory 는 alice 의 친구도 방 멤버도 아니지만, 공개 계정 alice 에게 일반 1:1 을 보낼 수
    있으니 그 반응 · 읽음 같은 일반 신호도 간다. 같은 관계의 비밀 신호는 그대로 403(위)."""
    await harness.manager._queue_signal_for_peer("alice", "mallory", "reaction", "m1", {})


@pytest.mark.asyncio
async def test_normal_signal_to_a_private_account_needs_its_approval(harness):
    async with harness.sessionmaker() as s:
        bob = await s.get(models.User, "bob")
        bob.is_private = True
        await s.commit()

    # mallory 는 bob 과 아무 관계가 없다 — 403.
    with pytest.raises(HTTPException) as exc:
        await harness.manager._queue_signal_for_peer("bob", "mallory", "edit", "m1", {})
    assert exc.value.status_code == 403
    # alice 는 bob 과 같은 그룹 멤버라 방 공유로 통과한다(비공개여도).
    await harness.manager._queue_signal_for_peer("bob", "alice", "edit", "m1", {})


@pytest.mark.asyncio
async def test_non_friend_member_reaches_a_private_member_through_the_shared_room(harness):
    """공개 계정으로 초대받았든 링크로 들어왔든, 비친구 멤버 bob 은 자기를 추가하지 않은 비공개
    멤버 carol 과 같은 방 폴백으로 신호를 주고받는다 — 일반 신호 · 비밀 신호 둘 다 (2026-11-05).
    방을 나가면 닫힌다."""
    async with harness.sessionmaker() as s:
        carol = await s.get(models.User, "carol")
        carol.is_private = True
        await s.commit()

    for sender, peer in (("bob", "carol"), ("carol", "bob")):
        await harness.manager._queue_signal_for_peer(peer, sender, "read_cursor", "m1", {})
        await _relay(harness.manager, sender=sender, peer=peer)

    await _leave_group(harness.sessionmaker, "bob")
    with pytest.raises(HTTPException) as exc:
        await harness.manager._queue_signal_for_peer("carol", "bob", "read_cursor", "m1", {})
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_blocked_pair_is_dropped_even_inside_a_shared_room(harness):
    """같은 방 폴백도 차단을 넘지 못한다 — 403 이 아니라 조용히 False."""
    async with harness.sessionmaker() as s:
        s.add(models.UserBlock(blocker_username="alice", blocked_username="bob"))
        await s.commit()

    assert (
        await harness.manager._queue_signal_for_peer("alice", "bob", _SIGNAL, "alice", {}) is False
    )
    assert await harness.manager._queue_signal_for_peer("bob", "alice", "edit", "m1", {}) is False


@pytest.mark.asyncio
async def test_blocker_secret_signal_is_403_like_no_relation(harness):
    """막은 쪽이 보내는 비밀 신호는 예전(관계 없음)처럼 403 이다 — 조용히 False 를 주면 앱이 "상대가
    꺼져 있다" 로 읽고 대기 중인 비밀 방 폭파를 30초마다 30일 동안 다시 보낸다. 403 이면 앱이
    관계 없음으로 표시하고 그만둔다. 막은 쪽은 이미 알고 있으니 드러나는 것도 없다."""
    async with harness.sessionmaker() as s:
        s.add(models.UserBlock(blocker_username="alice", blocked_username="bob"))
        await s.commit()

    for signal_type in (_SIGNAL, "room_blast"):
        with pytest.raises(HTTPException) as exc:
            await harness.manager._queue_signal_for_peer(
                "bob", "alice", signal_type, "alice", {"created_by": "alice"}
            )
        assert (exc.value.status_code, exc.value.detail) == (
            403,
            "Peer relation not established",
        ), signal_type
    # 막힌 쪽(bob)이 보내면 그대로 조용히 False — 403 이면 bob 이 차단을 알아챈다.
    assert (
        await harness.manager._queue_signal_for_peer("alice", "bob", "room_blast", "bob", {})
        is False
    )


# ---------------------------------------------------------------------------
# 강퇴 폐기 지시(`room_kick_blast`)는 그 방 멤버십으로 본다 (2026-10-27)
# ---------------------------------------------------------------------------


async def _set_role(sessionmaker, username: str, role: str) -> None:
    async with sessionmaker() as s:
        member = (
            (
                await s.execute(
                    select(models.RoomMember).where(
                        and_(
                            models.RoomMember.room_id == _GROUP,
                            models.RoomMember.username == username,
                        )
                    )
                )
            )
            .scalars()
            .one()
        )
        member.role = role
        await s.commit()


async def _kick(manager, *, sender: str, peer: str, room: str = _GROUP) -> bool:
    """앱 `kick-member.ts` 가 보내는 모양 그대로 — peer 축, 지울 방은 payload.room_id."""
    return await manager._queue_signal_for_peer(
        peer, sender, "room_kick_blast", room, {"room_id": room}
    )


class _LiveSocket:
    def __init__(self) -> None:
        self.frames: list[dict] = []

    async def send_json(self, data: dict) -> None:
        self.frames.append(data)


@pytest.mark.asyncio
@pytest.mark.parametrize(("blocker", "blocked"), [("alice", "bob"), ("bob", "alice")])
async def test_kick_blast_reaches_a_blocked_member_of_that_group(harness, blocker, blocked):
    """방장 alice 가 bob 을 강퇴한다 — 둘 사이에 차단이 있어도(어느 쪽이든) 폐기 지시는 가야 bob
    기기에서 그룹 대화가 지워진다. 단톡은 차단의 영향을 받지 않는다. 막혀 버리면 강퇴를 예상한
    멤버가 방장을 먼저 차단해 그룹 기록을 지킬 수 있었다."""
    await _set_role(harness.sessionmaker, "alice", "owner")
    async with harness.sessionmaker() as s:
        s.add(models.UserBlock(blocker_username=blocker, blocked_username=blocked))
        await s.commit()
    bob_ws = _LiveSocket()
    harness.manager.user_conns["bob"].add(bob_ws)

    assert await _kick(harness.manager, sender="alice", peer="bob") is True

    [frame] = bob_ws.frames
    assert (frame["signal_type"], frame["room_id"], frame["sender"]) == (
        "room_kick_blast",
        _GROUP,
        "alice",
    )


@pytest.mark.asyncio
async def test_kick_blast_needs_the_owner_and_the_target_in_that_room(harness):
    """멤버십 분기는 강퇴할 수 있는 경우만 연다 — 방장이 그 방 멤버에게. 아니면 403."""
    await _set_role(harness.sessionmaker, "alice", "owner")

    # 방장이 아닌 멤버(carol) — 강퇴는 방장만 한다(`remove_group_member`).
    with pytest.raises(HTTPException) as exc:
        await _kick(harness.manager, sender="carol", peer="bob")
    assert exc.value.status_code == 403
    # 대상이 그 방 멤버가 아니다 — mallory 는 공개 계정이라 일반 규칙이면 통과했을 것이다.
    with pytest.raises(HTTPException) as exc:
        await _kick(harness.manager, sender="alice", peer="mallory")
    assert exc.value.status_code == 403
    # 방장이 멤버가 아닌 방을 지목했다.
    with pytest.raises(HTTPException) as exc:
        await _kick(harness.manager, sender="alice", peer="bob", room=_OTHER)
    assert exc.value.status_code == 403

    # 통과 — bob 이 꺼져 있으면 예전처럼 False(오프라인 큐 없음).
    assert await _kick(harness.manager, sender="alice", peer="bob") is False


@pytest.mark.asyncio
async def test_kick_blast_from_an_admin_is_denied(harness):
    """부방장(admin)도 강퇴 지시는 못 보낸다 — 강퇴는 방장 전용이다. 서버 `remove_group_member`
    가 방장만 받고, 앱도 방장에게만 강퇴 버튼을 보이며(그룹 화면 `owner &&`), 받는 앱은 방장이
    보낸 지시만 따른다(`isAuthorizedBlast` · `owner_username`). 여기서 열면 지워지지 않을 지시를
    릴레이하거나, 옛 앱의 다른 경로로 흘려보낼 뿐이다."""
    await _set_role(harness.sessionmaker, "alice", "owner")
    await _set_role(harness.sessionmaker, "carol", "admin")

    with pytest.raises(HTTPException) as exc:
        await _kick(harness.manager, sender="carol", peer="bob")
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_kick_blast_without_a_group_room_keeps_the_block_rule(harness):
    """그룹 방을 지목하지 않은 강퇴 프레임은 멤버십 분기를 타지 않는다 — 차단이면 조용히 False."""
    await _set_role(harness.sessionmaker, "alice", "owner")
    async with harness.sessionmaker() as s:
        s.add(models.UserBlock(blocker_username="bob", blocked_username="alice"))
        await s.commit()
    bob_ws = _LiveSocket()
    harness.manager.user_conns["bob"].add(bob_ws)

    assert (
        await harness.manager._queue_signal_for_peer("bob", "alice", "room_kick_blast", "x", {})
        is False
    )
    assert bob_ws.frames == []
