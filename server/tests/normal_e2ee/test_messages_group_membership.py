"""일반 단톡(`g_`) 봉투의 멤버십 검사 (2026-10-21).

방을 나간 사람에게도 단톡 봉투가 계속 배달됐다 — 보내는 앱이 멤버 목록을 넉넉하게(Sender
Chain 포함) 잡아 fan-out 하고, 이 엔드포인트는 멤버십을 보지 않았다. 에뮬 5대 실측: 나간
사람이 나간 뒤 메시지를 그대로 받아 저장했다.
"""

from sqlalchemy import select

from binu_server.db.models import Room, RoomMember
from binu_server.db.normal_e2ee import MessageQueue

GROUP = "g_" + "a" * 64


async def _make_group(session_factory, members: list[str]) -> None:
    async with session_factory() as db:
        db.add(Room(id=GROUP, name="5인 테스트방", conversation_type="group"))
        await db.flush()
        for username in members:
            db.add(RoomMember(room_id=GROUP, username=username))
        await db.commit()


async def _queued_for(session_factory, recipient: str) -> list[MessageQueue]:
    async with session_factory() as db:
        return list(
            (await db.execute(select(MessageQueue).where(MessageQueue.recipient_id == recipient)))
            .scalars()
            .all()
        )


async def _setup(client, session_factory, register_user):
    alice = await register_user(client, "alice", "pw", "01000000401")
    await register_user(client, "bobby", "pw", "01000000402")
    carol = await register_user(client, "carol", "pw", "01000000403")
    await _make_group(session_factory, ["alice", "bobby"])
    return alice, carol


async def test_group_envelope_to_member_is_queued(
    client, session_factory, register_user, auth_headers, b64
):
    alice, _ = await _setup(client, session_factory, register_user)
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"g"), "conversation_id": GROUP},
        headers=auth_headers(alice),
    )
    assert resp.status_code == 200
    assert "skipped" not in resp.json()
    assert len(await _queued_for(session_factory, "bobby")) == 1


async def test_group_envelope_to_someone_who_left_is_not_delivered(
    client, session_factory, register_user, auth_headers, b64
):
    """나간 사람(carol) 몫은 큐에 넣지 않는다. 보내는 앱이 실패로 보지 않게 200 이다."""
    alice, _ = await _setup(client, session_factory, register_user)
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "carol", "envelope_base64": b64(b"g"), "conversation_id": GROUP},
        headers=auth_headers(alice),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["skipped"] == "recipient_not_member"
    assert isinstance(body["delivery_receipt_id"], str)
    assert await _queued_for(session_factory, "carol") == []


async def test_group_envelope_from_non_member_is_rejected(
    client, session_factory, register_user, auth_headers, b64
):
    _, carol = await _setup(client, session_factory, register_user)
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "alice", "envelope_base64": b64(b"g"), "conversation_id": GROUP},
        headers=auth_headers(carol),
    )
    assert resp.status_code == 403
    assert await _queued_for(session_factory, "alice") == []


async def test_group_without_server_room_is_not_checked(
    client, register_user, auth_headers, session_factory, b64
):
    """서버에 방 행이 없는 옛 형태는 멤버십을 보지 않고 그대로 보낸다 (호환). 차단한 쌍 · 비공개
    계정의 승인 전 사람만 거른다 (2026-10-29 · `test_messages_relationship_gate.py`)."""
    alice = await register_user(client, "alice", "pw", "01000000404")
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bobby",
            "envelope_base64": b64(b"g"),
            "conversation_id": "g_" + "b" * 64,
        },
        headers=auth_headers(alice),
    )
    assert resp.status_code == 200
    assert len(await _queued_for(session_factory, "bobby")) == 1


async def test_secret_group_envelope_to_someone_who_left_is_not_delivered(
    client, session_factory, register_user, auth_headers, b64
):
    """비밀 단톡도 방 행이 있으면 같은 검사를 받는다 — 나간 사람이 다시 초대됐을 때 나가 있던
    동안의 대화가 열리던 문제 (2026-10-21 · 에뮬 실측)."""
    alice, _ = await _setup(client, session_factory, register_user)
    secret = "sg_" + "d" * 64
    async with session_factory() as db:
        db.add(Room(id=secret, name="비밀방", conversation_type="group"))
        await db.flush()
        for username in ("alice", "bobby"):
            db.add(RoomMember(room_id=secret, username=username))
        await db.commit()
    for recipient, expected in (("bobby", 1), ("carol", 0)):
        resp = await client.post(
            "/messages/send",
            json={
                "recipient_id": recipient,
                "envelope_base64": b64(b"s"),
                "conversation_id": secret,
            },
            headers=auth_headers(alice),
        )
        assert resp.status_code == 200, resp.text
        assert len(await _queued_for(session_factory, recipient)) == expected
    assert resp.json()["skipped"] == "recipient_not_member"


async def test_one_to_one_and_secret_group_without_room_are_not_checked(
    client, session_factory, register_user, auth_headers, b64
):
    alice, _ = await _setup(client, session_factory, register_user)
    for payload in (
        {"recipient_id": "carol", "envelope_base64": b64(b"1:1")},
        {
            "recipient_id": "carol",
            "envelope_base64": b64(b"s"),
            "conversation_id": "sg_" + "c" * 64,
        },
    ):
        resp = await client.post("/messages/send", json=payload, headers=auth_headers(alice))
        assert resp.status_code == 200, resp.text
    assert len(await _queued_for(session_factory, "carol")) == 2
