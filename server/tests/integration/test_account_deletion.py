"""회원 탈퇴(``DELETE /me``) · 사용자 신고(``POST /reports``) — 2026-12-10.

SQLite 는 외래키를 기본으로 무시한다. 삭제 순서가 틀리면 운영 Postgres 에서만 실패하므로 여기서는 켜 둔다.
"""

import re

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, text

from binu_server.api.deps import create_access_token
from binu_server.db import models
from binu_server.db import normal_devices as nd
from binu_server.db import normal_e2ee as ne
from binu_server.db.models import (
    Follow,
    MediaUpload,
    RetiredUsername,
    Room,
    RoomMember,
    User,
    UserReport,
)
from binu_server.services import account_deletion

GROUP = "g_" + "a" * 64
SECRET_GROUP = "sg_" + "b" * 64


def _auth(username: str) -> dict:
    return {"Authorization": f"Bearer {create_access_token(username)}"}


@pytest.fixture
async def world(client):
    """alice(탈퇴할 사람) · bobby(친구) · carol(단톡 멤버). alice 가 두 단톡의 방장."""
    async with client.session_factory() as db:
        await db.execute(text("PRAGMA foreign_keys=ON"))
        for name in ("alice", "bobby", "carol"):
            db.add(User(username=name, password="x", nickname=name, phone=None, handle=f"{name}_h"))
        await db.flush()
        alice = await db.get(User, "alice")
        alice.phone = "01077001122"
        db.add(Follow(follower_username="alice", followee_username="bobby"))
        db.add(Follow(follower_username="bobby", followee_username="alice"))
        for gid in (GROUP, SECRET_GROUP):
            db.add(
                Room(id=gid, name="방", conversation_type="group", owner_username="alice", title="방")
            )
            await db.flush()
            db.add(RoomMember(room_id=gid, username="alice", role="owner"))
            db.add(RoomMember(room_id=gid, username="bobby", role="member"))
        db.add(RoomMember(room_id=GROUP, username="carol", role="admin"))
        for name in ("alice", "bobby"):
            db.add(ne.NormalIdentity(user_id=name, identity_pub_base64="AA=="))
        db.add(ne.MessageQueue(recipient_id="alice", envelope_base64="x", delivery_receipt_id="r1"))
        db.add(ne.MessageQueue(recipient_id="bobby", envelope_base64="x", delivery_receipt_id="r2"))
        db.add(nd.NormalReadCursor(reader_user_id="alice", peer_user_id="bobby", up_to_ts=1))
        db.add(nd.NormalReadCursor(reader_user_id="bobby", peer_user_id="alice", up_to_ts=1))
        db.add(nd.NormalReadCursor(reader_user_id="bobby", peer_user_id=GROUP, up_to_ts=1))
        await db.commit()
    return client


async def _delete_me(client, username="alice"):
    return await client.delete("/me", headers=_auth(username))


async def test_deletes_everything_that_belongs_to_me_and_nothing_else(world):
    assert (await _delete_me(world)).status_code == 204
    async with world.session_factory() as db:
        for column in (*account_deletion.OWNED_COLUMNS, *account_deletion.user_fk_columns()):
            left = await db.scalar(select(func.count()).where(column == "alice"))
            assert left == 0, f"{column} 에 남음"
        assert await db.get(User, "alice") is None
        assert await db.get(User, "bobby") is not None
        assert await db.get(ne.NormalIdentity, "bobby") is not None
        receipts = (await db.execute(select(ne.MessageQueue.delivery_receipt_id))).scalars().all()
        assert receipts == ["r2"]
        cursors = (await db.execute(select(nd.NormalReadCursor.peer_user_id))).scalars().all()
        assert cursors == [GROUP]  # 남은 사람의 단톡 읽은 곳은 그대로
        # 방장은 넘어간다 — 부방장 먼저, 없으면 먼저 들어온 사람
        assert (await db.get(Room, GROUP)).owner_username == "carol"
        assert (await db.get(Room, SECRET_GROUP)).owner_username == "bobby"


async def test_old_token_stops_working_and_me_says_the_account_is_gone(world):
    """앱은 ``GET /me`` 404 를 보고 로컬 대화 · 키를 지운다 — 응답을 못 받았어도 다음 실행에 정리된다."""
    await _delete_me(world)
    assert (await world.get("/me", headers=_auth("alice"))).status_code == 404
    assert (await world.get("/friends", headers=_auth("alice"))).status_code == 404
    assert (await _delete_me(world)).status_code == 404
    body = {"recipient_id": "bobby", "envelope_base64": "QQ=="}
    sent = await world.post("/messages/send", json=body, headers=_auth("alice"))
    assert sent.status_code == 404


@pytest.mark.parametrize("kind", [None, "secret"])
async def test_nobody_can_send_to_or_find_a_deleted_account(world, kind):
    await _delete_me(world)
    body = {"recipient_id": "alice", "envelope_base64": "QQ==", "message_kind": kind}
    sent = await world.post("/messages/send", json=body, headers=_auth("bobby"))
    assert (sent.status_code, sent.json()["detail"]) == (403, "recipient_private")
    async with world.session_factory() as db:
        queued = await db.scalar(
            select(func.count()).where(ne.MessageQueue.recipient_id == "alice")
        )
    assert queued == 0
    assert (await world.get("/friends/alice/profile", headers=_auth("bobby"))).status_code == 404
    assert (await world.get("/friends", headers=_auth("bobby"))).json() == []
    # 단톡은 계속 된다 — 나간 사람 몫만 건너뛴다(옛 앱도 실패로 보지 않는다)
    to_left = {"recipient_id": "alice", "envelope_base64": "QQ==", "conversation_id": GROUP}
    skipped = await world.post("/messages/send", json=to_left, headers=_auth("bobby"))
    assert (skipped.status_code, skipped.json()["skipped"]) == (200, "recipient_not_member")


async def test_offline_group_member_can_still_seal_for_the_deleted_account(world):
    """나간 줄 모르는 휴대폰은 그 사람 몫까지 봉인한다 — 키 조회가 404 면 단톡 전송 전체가 실패로 남는다."""
    await _delete_me(world)
    found = await world.get("/identity/alice", headers=_auth("bobby"))
    assert (found.status_code, found.json()["identity_pub_base64"]) == (200, "AA==")
    assert (await world.get("/identity/nobody", headers=_auth("bobby"))).status_code == 404


async def test_a_group_that_vanished_meanwhile_does_not_answer_404(world, monkeypatch):
    """앱은 `/me` 404 를 "계정 없음" 으로 읽고 대화를 지운다 — 방 때문에 404 가 나가면 안 된다."""
    from binu_server.realtime.manager import manager

    real = manager.remove_group_member

    async def gone(room_id, *args, **kwargs):
        if room_id == GROUP:
            raise HTTPException(status_code=404, detail="Conversation not found")
        return await real(room_id, *args, **kwargs)

    monkeypatch.setattr(manager, "remove_group_member", gone)
    assert (await _delete_me(world)).status_code == 204
    async with world.session_factory() as db:
        assert await db.get(User, "alice") is None
        assert (await db.get(Room, SECRET_GROUP)).owner_username == "bobby"


async def test_photos_i_already_sent_can_still_be_opened(world):
    """상대가 아직 안 연 사진 · 영상 — 암호문은 남고 내 이름만 지워진다. 받을 사람이 없는 것은 지운다."""
    async with world.session_factory() as db:
        db.add(ne.MediaAttachment(attachment_id="p1", owner_user_id="alice", storage_key="p1"))
        for media_id, room, status in (
            ("v-dm", "bobby", "ready"),
            ("v-group", GROUP, "ready"),
            ("v-nobody", "ghost", "ready"),
            ("v-half", "bobby", "pending"),
        ):
            db.add(
                MediaUpload(
                    media_id=media_id, room_id=room, owner="alice", declared_size=1, status=status
                )
            )
        await db.commit()
    await _delete_me(world)
    async with world.session_factory() as db:
        assert (await db.scalar(select(ne.MediaAttachment.owner_user_id))) == ""
        rows = dict((await db.execute(select(MediaUpload.media_id, MediaUpload.owner))).all())
    assert rows.pop("v-group") in {"bobby", "carol"}
    assert rows == {"v-dm": "bobby"}


async def test_username_is_never_reused_but_phone_and_handle_are_free(world):
    from binu_server.realtime.manager import manager

    assert await manager.register_user("system", "password1") == ("ALREADY", None)
    await _delete_me(world)
    assert await manager.register_user("alice", "password1") == ("ALREADY", None)
    taken = (await world.get("/username/check", params={"username": "alice"})).json()
    assert taken["available"] is False
    status, _ = await manager.register_user("", phone="01077001122", handle="alice_h")
    assert status == "CREATED"
    async with world.session_factory() as db:
        assert (await db.execute(select(RetiredUsername.username))).scalars().all() == ["alice"]


async def test_pc_token_cannot_delete_the_account(world):
    answer = await world.delete("/me", headers={"Authorization": "Bearer pc_whatever"})
    assert answer.status_code == 401
    async with world.session_factory() as db:
        assert await db.get(User, "alice") is not None


def test_every_column_that_names_a_user_is_accounted_for():
    """새 표가 사용자 이름을 담으면 여기서 걸린다 — 지울지(OWNED_COLUMNS) 남길지(아래) 정한다."""
    kept = {
        "rooms.owner_username",  # 나가기가 방장을 넘긴다
        "normal_media_attachments.owner_user_id",  # 비운다(UPDATE)
        "rooms.notice_set_by",  # 단톡 공지는 남은 사람의 것
        "rooms.last_message_from",  # 비운다(UPDATE)
        "chat_logs.to_user",  # 상대가 쓴 글
        "ai_models.uploaded_by",
        "ai_model_manifests.created_by",
        "normal_message_queue.sender_hint",  # 상대가 아직 안 받은 글 — 7일 안에 만료
        "normal_device_queue.sender_user_id",  # 위와 같다
        "normal_device_queue.sender_device_id",
        "normal_device_queue.recipient_device_id",
        "user_reports.target_username",  # 신고 기록은 남는다
        "retired_usernames.username",
        "users.username",
        "groups.pinned_owner_pub_key",
        "normal_devices.approved_by_identity_base64",
        "pc_pairings.approved_device_id",
        "pc_pairings.approved_at",
        "rooms.is_owner_only_post",
    }
    handled = {f"{c.table.name}.{c.name}" for c in account_deletion.user_fk_columns()} | {
        f"{c.class_.__tablename__}.{c.key}" for c in account_deletion.OWNED_COLUMNS
    }
    names = re.compile(
        r"user|owner|sender|recipient|requester|reporter|target|author|approved|peer|_by$"
    )
    found = {
        f"{t.name}.{c.name}"
        for t in models.Base.metadata.tables.values()
        for c in t.columns
        if names.search(c.name)
    }
    assert found - handled - kept == set()


async def test_report_is_stored_and_limited(world):
    body = {"target_username": "bobby", "reason": "spam", "detail": "광고만 보내요"}
    first = await world.post("/reports", json=body, headers=_auth("alice"))
    assert first.status_code == 201
    for bad, status in (
        ({**body, "target_username": "alice"}, 400),
        ({**body, "target_username": "nobody"}, 404),
        ({**body, "reason": "etc"}, 422),
        ({**body, "detail": "가" * 301}, 422),
    ):
        answer = await world.post("/reports", json=bad, headers=_auth("alice"))
        assert answer.status_code == status, bad
    for _ in range(19):
        assert (await world.post("/reports", json=body, headers=_auth("alice"))).status_code == 201
    assert (await world.post("/reports", json=body, headers=_auth("alice"))).status_code == 429
    assert (await world.post("/reports", json=body, headers=_auth("carol"))).status_code == 201


async def test_reports_about_me_stay_and_my_reports_go(world):
    for reporter, target in (("alice", "bobby"), ("bobby", "alice")):
        body = {"target_username": target, "reason": "other"}
        assert (await world.post("/reports", json=body, headers=_auth(reporter))).is_success
    await _delete_me(world)
    async with world.session_factory() as db:
        rows = (await db.execute(select(UserReport.reporter_username))).scalars().all()
    assert rows == ["bobby"]
