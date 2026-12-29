"""PC 비누 · 기기별 메시지함 (`/v2/normal/envelopes` · `/v2/normal/subscribe`)."""

import asyncio
import json

import pytest

from binu_server.api.routers import normal_device_mailbox as mailbox
from tests.normal_e2ee.test_pc_pairing import _link, _phone


@pytest.fixture(autouse=True)
def _pc_enabled(monkeypatch):
    monkeypatch.setenv("BINU_PC_ENABLED", "1")
    from binu_server.api.routers import pc as pc_router

    pc_router._starts.clear()


class FakeWebSocket:
    def __init__(
        self,
        token: str,
        frames: list[dict],
        origin: str | None = None,
        query: dict[str, str] | None = None,
    ):
        self.headers = {"authorization": f"Bearer {token}"}
        self.query_params = query or {}
        if origin:
            self.headers["origin"] = origin
        self._inbox: asyncio.Queue = asyncio.Queue()
        for frame in frames:
            self._inbox.put_nowait(frame)
        self.sent: list[dict] = []
        self.closed_with: int | None = None

    async def accept(self) -> None:
        pass

    async def receive(self) -> dict:
        return await self._inbox.get()

    async def send_json(self, data: dict) -> None:
        self.sent.append(data)

    async def close(self, code: int = 1000) -> None:
        self.closed_with = code


def text(payload) -> dict:
    return {"type": "websocket.receive", "text": json.dumps(payload)}


DISCONNECT = {"type": "websocket.disconnect", "code": 1000}


async def _setup(client, register_user):
    """alice = 신형 휴대폰 + PC, bobby = 신형 휴대폰, carol = 구형 휴대폰."""
    alice_h, alice_priv = await _phone(client, register_user, "alice", "01011112222")
    claimed, _ = await _link(client, alice_h, alice_priv)
    bobby_h, _ = await _phone(client, register_user, "bobby", "01033334444")
    carol = await register_user(client, "carol", "pw", "01055556666")
    pc_h = {"Authorization": f"Bearer {claimed['pc_token']}"}
    return alice_h, pc_h, claimed, bobby_h, {"Authorization": f"Bearer {carol}"}


async def _etags(client, h, *users):
    r = await client.post("/v2/normal/device-lists", json={"user_ids": list(users)}, headers=h)
    return {x["user_id"]: x["device_set_etag"] for x in r.json()["lists"]}


def _env(user, device, cid, route="direct", body="ct", group_id=None):
    return {
        "recipient_user_id": user,
        "recipient_device_id": device,
        "client_envelope_id": cid,
        "route": route,
        "group_id": group_id,
        "envelope_base64": body,
    }


async def test_pc_sends_to_peer_and_own_phone_each_device_acks_alone(client, register_user):
    alice_h, pc_h, claimed, bobby_h, _ = await _setup(client, register_user)
    etags = await _etags(client, pc_h, "alice", "bobby")
    r = await client.post(
        "/v2/normal/envelopes",
        json={
            "device_set_etags": etags,
            "envelopes": [
                _env("bobby", "phone", "m1", body="to-bobby"),
                _env("alice", "phone", "m1", route="own", body="own-sync"),
            ],
        },
        headers=pc_h,
    )
    assert r.status_code == 200, r.text
    receipts = {x["recipient_user_id"]: x["delivery_receipt_id"] for x in r.json()["results"]}

    # 재전송해도 두 번 쌓이지 않는다
    again = await client.post(
        "/v2/normal/envelopes",
        json={"device_set_etags": etags, "envelopes": [_env("bobby", "phone", "m1")]},
        headers=pc_h,
    )
    assert again.json()["results"][0]["status"] == "duplicate"
    assert again.json()["results"][0]["delivery_receipt_id"] == receipts["bobby"]

    bobby_token = bobby_h["Authorization"][7:]
    ws = FakeWebSocket(
        bobby_token,
        [text({"delivery_receipt_id": receipts["bobby"]}), text({"type": "drain"}), DISCONNECT],
    )
    await mailbox.subscribe_normal_device_messages(ws)
    first = ws.sent[0]
    assert first["envelope_base64"] == "to-bobby"
    assert (first["sender_user_id"], first["sender_device_id"]) == ("alice", claimed["device_id"])
    assert ws.sent[1] == {
        "type": "ack_result",
        "delivery_receipt_id": receipts["bobby"],
        "ok": True,
    }
    assert len(ws.sent) == 2  # drain 해도 받은 것은 다시 안 온다

    # alice 휴대폰 몫(own)은 그대로 남아 있다
    ws = FakeWebSocket(alice_h["Authorization"][7:], [DISCONNECT])
    await mailbox.subscribe_normal_device_messages(ws)
    assert [x["envelope_base64"] for x in ws.sent] == ["own-sync"]
    assert ws.sent[0]["route"] == "own"


async def test_stale_etag_old_phone_and_bad_routes_are_rejected(client, register_user):
    alice_h, pc_h, claimed, bobby_h, carol_h = await _setup(client, register_user)
    stale = await client.post(
        "/v2/normal/envelopes",
        json={"device_set_etags": {"bobby": "old"}, "envelopes": [_env("bobby", "phone", "x")]},
        headers=pc_h,
    )
    assert stale.status_code == 409
    assert stale.json()["detail"] == "devices_changed"
    assert stale.json()["lists"][0]["user_id"] == "bobby"

    etags = await _etags(client, pc_h, "carol", "alice", "bobby")
    old_phone = await client.post(
        "/v2/normal/envelopes",
        json={"device_set_etags": etags, "envelopes": [_env("carol", "phone", "x")]},
        headers=pc_h,
    )
    assert old_phone.status_code == 409  # 구형은 휴대폰을 거쳐 구형 경로로

    bad = [
        _env("bobby", "phone", "x", route="own"),
        _env("alice", "phone", "x", route="direct"),
        _env("alice", claimed["device_id"], "x", route="own"),
        _env("bobby", "phone", "x", route="group", group_id="sg_secret"),
    ]
    for env in bad:
        r = await client.post(
            "/v2/normal/envelopes",
            json={"device_set_etags": etags, "envelopes": [env]},
            headers=pc_h,
        )
        assert r.status_code == 400, env

    # 신형 등록 안 한 휴대폰은 이 경로로 못 보낸다
    r = await client.post(
        "/v2/normal/envelopes",
        json={"device_set_etags": etags, "envelopes": [_env("bobby", "phone", "x")]},
        headers=carol_h,
    )
    assert r.status_code == 409


async def test_subscribe_rejects_old_phone_accepts_app_origin_and_closes_on_revoke(
    client, register_user, monkeypatch
):
    alice_h, pc_h, claimed, _, carol_h = await _setup(client, register_user)
    old = FakeWebSocket(carol_h["Authorization"][7:], [DISCONNECT])
    await mailbox.subscribe_normal_device_messages(old)
    assert old.closed_with == 1008

    # 안드로이드 앱은 Origin 을 붙인다 — 토큰이 맞으면 받는다.
    android = FakeWebSocket(
        pc_h["Authorization"][7:], [DISCONNECT], origin="https://dev.example.com"
    )
    await mailbox.subscribe_normal_device_messages(android)
    assert android.closed_with is None

    monkeypatch.setattr(mailbox, "REVALIDATE_SEC", 0.02)
    live = FakeWebSocket(pc_h["Authorization"][7:], [])
    task = asyncio.create_task(mailbox.subscribe_normal_device_messages(live))
    await asyncio.sleep(0.05)
    assert live.closed_with is None
    await client.delete(f"/pc/links/{claimed['device_id']}", headers=alice_h)
    for _ in range(100):  # 닫힐 때까지 최대 2초 — 고정 0.1초는 느린 CI 에서 모자랐다
        if live.closed_with is not None:
            break
        await asyncio.sleep(0.02)
    assert live.closed_with == 1008
    live._inbox.put_nowait(DISCONNECT)
    await task


async def test_next_page_follows_once_the_whole_page_is_acked(client, register_user, monkeypatch):
    monkeypatch.setattr(mailbox, "DRAIN_PAGE", 2)
    _, pc_h, _, bobby_h, _ = await _setup(client, register_user)
    etags = await _etags(client, pc_h, "bobby")
    r = await client.post(
        "/v2/normal/envelopes",
        json={
            "device_set_etags": etags,
            "envelopes": [_env("bobby", "phone", f"m{i}", body=f"b{i}") for i in range(3)],
        },
        headers=pc_h,
    )
    receipts = [x["delivery_receipt_id"] for x in r.json()["results"]]
    ws = FakeWebSocket(
        bobby_h["Authorization"][7:],
        [
            text({"delivery_receipt_id": receipts[0]}),
            text({"delivery_receipt_id": receipts[1]}),
            DISCONNECT,
        ],
    )
    await mailbox.subscribe_normal_device_messages(ws)
    bodies = [x["envelope_base64"] for x in ws.sent if "envelope_base64" in x]
    assert bodies == ["b0", "b1", "b2"]  # 세 번째는 앞 묶음 둘을 다 받은 뒤에 왔다


GROUP = "g_" + "b" * 64


async def test_pc_group_route_delivers_to_members_only_and_lists_normal_groups(
    client, register_user, session_factory
):
    """PC 비누 단톡(2026-12-04) — 66자 일반 단톡 id 로 멤버 기기에만, 비밀 단톡은 PC 목록에 없다."""
    from binu_server.db.models import Room, RoomMember

    alice_h, pc_h, _claimed, bobby_h, _ = await _setup(client, register_user)
    await _phone(client, register_user, "dave", "01077778888")
    async with session_factory() as db:
        db.add(Room(id=GROUP, name="단톡", title="우리 방", conversation_type="group"))
        db.add(Room(id="sg_" + "c" * 64, name="비밀", conversation_type="secret_group"))
        await db.flush()
        for u in ("alice", "bobby"):
            db.add(RoomMember(room_id=GROUP, username=u))
            db.add(RoomMember(room_id="sg_" + "c" * 64, username=u))
        await db.commit()

    etags = await _etags(client, pc_h, "alice", "bobby", "dave")
    r = await client.post(
        "/v2/normal/envelopes",
        json={
            "device_set_etags": etags,
            "envelopes": [
                _env("bobby", "phone", "g1", route="group", group_id=GROUP, body="to-bobby"),
                _env("dave", "phone", "g1", route="group", group_id=GROUP),
                _env("alice", "phone", "g1", route="own"),
            ],
        },
        headers=pc_h,
    )
    assert r.status_code == 200, r.text
    statuses = {x["recipient_user_id"]: x["status"] for x in r.json()["results"]}
    assert statuses == {"bobby": "queued", "dave": "skipped", "alice": "queued"}

    ws = FakeWebSocket(bobby_h["Authorization"][7:], [DISCONNECT])
    await mailbox.subscribe_normal_device_messages(ws)
    assert [(x["route"], x["envelope_base64"]) for x in ws.sent] == [("group", "to-bobby")]

    # 짧은 · 비밀 단톡 id 는 받지 않는다
    for gid in ("g_short", "sg_" + "c" * 64):
        bad = await client.post(
            "/v2/normal/envelopes",
            json={
                "device_set_etags": etags,
                "envelopes": [_env("bobby", "phone", "g2", route="group", group_id=gid)],
            },
            headers=pc_h,
        )
        assert bad.status_code == 400, gid

    # PC 토큰은 일반 단톡만 — 비밀 단톡을 달라고 해도 일반 단톡 목록이다
    for query in ("", "?type=secret_group"):
        listed = await client.get(f"/conversations{query}", headers=pc_h)
        assert listed.status_code == 200, listed.text
        assert [x["conversation_id"] for x in listed.json()] == [GROUP]
    phone = await client.get("/conversations", headers=alice_h)
    assert len(phone.json()) == 2  # 휴대폰은 예전 그대로
