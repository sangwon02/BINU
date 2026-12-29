"""정상 채팅 /messages/send + WS subscribe 테스트.

WebSocket 테스트는 starlette TestClient 가 신형 httpx 와 API 불일치를 일으켜
직접 사용할 수 없다. 대신 subscribe 라우터가 사용하는 헬퍼(_drain_pending,
_ack_receipt) 를 직접 검증한다 — 큐 flush · ack 삭제 · TTL 동작을 커버한다.
"""

from binu_server.db import session as database  # noqa: F401  -- 향후 실제 WS 테스트 배선용


async def test_send_message_queues_envelope(client, register_user, auth_headers, b64):
    token = await register_user(client, "alice", "pw", "01000000301")
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"opaque")},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert isinstance(body["delivery_receipt_id"], str)


async def test_send_message_requires_auth(client, b64):
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"x")},
    )
    assert resp.status_code == 401


async def test_send_message_with_valid_delivery_token(
    client, register_user, auth_headers, b64
):
    token_a = await register_user(client, "alice", "pw", "01000000302")
    token_b = await register_user(client, "bobby", "pw", "01000000303")
    tok_issue = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(token_b),
    )
    delivery_token = tok_issue.json()["token"]
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bobby",
            "envelope_base64": b64(b"x"),
            "delivery_token": delivery_token,
        },
        headers=auth_headers(token_a),
    )
    assert resp.status_code == 200


async def test_send_message_with_invalid_delivery_token_403(
    client, register_user, auth_headers, b64
):
    token = await register_user(client, "alice", "pw", "01000000304")
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bobby",
            "envelope_base64": b64(b"x"),
            "delivery_token": "00" * 32,
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 403


async def test_send_message_with_revoked_token_403(
    client, register_user, auth_headers, b64
):
    token_a = await register_user(client, "alice", "pw", "01000000305")
    token_b = await register_user(client, "bobby", "pw", "01000000306")
    issue = await client.post(
        "/delivery_tokens/issue",
        json={"for_user": "bobby"},
        headers=auth_headers(token_b),
    )
    tok = issue.json()["token"]
    await client.post(
        "/delivery_tokens/revoke",
        json={"token": tok},
        headers=auth_headers(token_b),
    )
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bobby",
            "envelope_base64": b64(b"x"),
            "delivery_token": tok,
        },
        headers=auth_headers(token_a),
    )
    assert resp.status_code == 403


async def test_two_recipients_dont_leak(client, register_user, auth_headers, b64):
    token_a = await register_user(client, "alice", "pw", "01000000307")
    await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"for_bobby")},
        headers=auth_headers(token_a),
    )
    from sqlalchemy import select as _select

    from binu_server.db.normal_e2ee import MessageQueue

    async with client.session_factory() as db:
        rows = (
            (
                await db.execute(
                    _select(MessageQueue).where(MessageQueue.recipient_id == "carol")
                )
            )
            .scalars()
            .all()
        )
    assert rows == []


async def test_drain_pending_flushes_and_ack_removes(
    client, session_factory, register_user, auth_headers, b64
):
    """subscribe 헬퍼 직접 검증 — pending flush + ack 로 큐 삭제."""
    token_a = await register_user(client, "alice", "pw", "01000000308")
    send = await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"hello_bobby")},
        headers=auth_headers(token_a),
    )
    receipt_id = send.json()["delivery_receipt_id"]

    from binu_server.api.routers.normal_e2ee.messages import (
        _ack_receipt,
        _drain_pending,
    )

    original_local = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    try:
        pending = await _drain_pending("bobby")
        assert len(pending) == 1
        assert pending[0]["delivery_receipt_id"] == receipt_id
        assert pending[0]["envelope_base64"] == b64(b"hello_bobby")
        # Live Activity 로 알리지 않은 봉투에는 표시가 없다 (아이폰 다이내믹 아일랜드 배너 중복).
        assert "live_activity_alerted" not in pending[0]
        ok = await _ack_receipt("bobby", receipt_id)
        assert ok is True
        # 재드레인 시 큐가 비어있어야 한다.
        assert await _drain_pending("bobby") == []
    finally:
        database.AsyncSessionLocal = original_local


async def test_drain_marks_only_live_activity_alerted_receipts(
    client, session_factory, register_user, auth_headers, b64
):
    """다이내믹 아일랜드로 실제로 알린 봉투에만 표시를 단다 (2026-10-27)."""
    from binu_server.api.routers.normal_e2ee.messages import _drain_pending
    from binu_server.services import live_activity_alerts

    token_a = await register_user(client, "alice", "pw", "01000000377")
    receipts = []
    for body in (b"alerted", b"not-alerted"):
        resp = await client.post(
            "/messages/send",
            json={"recipient_id": "bobby", "envelope_base64": b64(body)},
            headers=auth_headers(token_a),
        )
        receipts.append(resp.json()["delivery_receipt_id"])
    live_activity_alerts.reset()
    live_activity_alerts.note_alerted(receipts[0])

    original_local = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    try:
        pending = await _drain_pending("bobby")
    finally:
        database.AsyncSessionLocal = original_local
        live_activity_alerts.reset()
    flags = {item["delivery_receipt_id"]: item.get("live_activity_alerted") for item in pending}
    assert flags == {receipts[0]: True, receipts[1]: None}


async def test_reaper_removes_expired(
    client, session_factory, register_user, auth_headers, b64
):
    """TTL(하한 7일) 지난 queue 항목은 _drain_pending 호출 시 삭제된다."""
    token_a = await register_user(client, "alice", "pw", "01000000311")
    await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"old")},
        headers=auth_headers(token_a),
    )

    from datetime import datetime, timedelta, timezone

    from sqlalchemy import select as _select
    from sqlalchemy import update as _update

    from binu_server.db.normal_e2ee import MessageQueue

    # queued_at 를 7일 하한보다 더 오래 전으로 이동 + ttl_ms 를 짧게.
    async with session_factory() as db:
        await db.execute(
            _update(MessageQueue).values(
                queued_at=datetime.now(timezone.utc) - timedelta(days=8),
                ttl_ms=1,
            )
        )
        await db.commit()

    from binu_server.api.routers.normal_e2ee.messages import _drain_pending

    original_local = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    try:
        drained = await _drain_pending("bobby")
        # TTL 지난 항목은 drain 시점에 삭제됐고, 남은 큐는 비어야 한다.
        assert drained == []
    finally:
        database.AsyncSessionLocal = original_local

    async with session_factory() as db:
        rows = (
            (
                await db.execute(
                    _select(MessageQueue).where(MessageQueue.recipient_id == "bobby")
                )
            )
            .scalars()
            .all()
        )
    assert rows == []


async def test_reaper_keeps_rows_stamped_with_old_48h_ttl(
    client, session_factory, register_user, auth_headers, b64
):
    """48h 로 저장된 옛 행도 7일까지는 남는다 (2026-10-20 · 48h → 7일).

    앱을 이틀 넘게 안 연 사람은 접속하는 순간 drain 보다 삭제가 먼저 돌아 그동안 온
    메시지를 통째로 잃었다. 기본값만 바꾸면 이미 쌓인 행(ttl_ms=48h)은 그대로
    지워지므로 판정 쪽에 하한을 둔다.
    """
    token_a = await register_user(client, "alice", "pw", "01000000312")
    await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"three-days-old")},
        headers=auth_headers(token_a),
    )

    from datetime import datetime, timedelta, timezone

    from sqlalchemy import update as _update

    from binu_server.api.routers.normal_e2ee.messages import _drain_pending
    from binu_server.db.normal_e2ee import MessageQueue

    async with session_factory() as db:
        await db.execute(
            _update(MessageQueue).values(
                queued_at=datetime.now(timezone.utc) - timedelta(days=3),
                ttl_ms=48 * 60 * 60 * 1000,
            )
        )
        await db.commit()

    original_local = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    try:
        drained = await _drain_pending("bobby")
    finally:
        database.AsyncSessionLocal = original_local
    assert [item["envelope_base64"] for item in drained] == [b64(b"three-days-old")]


async def test_new_rows_default_to_seven_day_ttl(
    client, session_factory, register_user, auth_headers, b64
):
    token_a = await register_user(client, "alice", "pw", "01000000313")
    await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"x")},
        headers=auth_headers(token_a),
    )
    from sqlalchemy import select as _select

    from binu_server.db.normal_e2ee import MessageQueue

    async with session_factory() as db:
        row = (await db.execute(_select(MessageQueue))).scalar_one()
    assert row.ttl_ms == 7 * 24 * 60 * 60 * 1000


async def test_ack_wrong_recipient_returns_false(
    client, session_factory, register_user, auth_headers, b64
):
    token_a = await register_user(client, "alice", "pw", "01000000310")
    send = await client.post(
        "/messages/send",
        json={"recipient_id": "bobby", "envelope_base64": b64(b"x")},
        headers=auth_headers(token_a),
    )
    receipt_id = send.json()["delivery_receipt_id"]
    from binu_server.api.routers.normal_e2ee.messages import _ack_receipt

    original_local = database.AsyncSessionLocal
    database.AsyncSessionLocal = session_factory
    try:
        # carol 이 bobby 의 receipt 를 ack 시도 → 실패(레코드 유지).
        ok = await _ack_receipt("carol", receipt_id)
        assert ok is False
    finally:
        database.AsyncSessionLocal = original_local


# ---------------------------------------------------------------------------
# POST /messages/session_reset/request · 1:1 세션 재수립 요청 (2026-08-16)
#
# 그룹 축의 sender_key_dist/request 와 같은 자가치유의 1:1 대칭. 수신자가 자기
# Signal 세션을 잃었는데(재설치 · 로그아웃 · vault 삭제) 발신자는 세션이 살아
# 있다고 믿으면, 발신자는 ek_pub 없는 continuation 봉투를 계속 보내고 수신자는
# X3DH respond 를 못 해 전부 버린다. 화면에 아무것도 안 뜨고 발신자는 그 사실을
# 모른다 — 이 요청이 그걸 알리는 유일한 경로다.
# ---------------------------------------------------------------------------


async def test_session_reset_request_ok(client, register_user, auth_headers):
    """서버는 세션 존재 여부를 알지 못하므로 검증 없이 sender 에게 signal 만 push."""
    await register_user(client, "resetalice", "pw", "01000000801")
    tb = await register_user(client, "resetbobby", "pw", "01000000802")

    resp = await client.post(
        "/messages/session_reset/request",
        json={"sender_id": "resetalice"},
        headers=auth_headers(tb),
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "ok"


async def test_session_reset_request_requires_auth(client, register_user):
    """requester 는 JWT sub 에서만 나온다 — 익명 호출로 남의 세션을 흔들 수 없다."""
    await register_user(client, "resetcarol", "pw", "01000000803")
    resp = await client.post(
        "/messages/session_reset/request",
        json={"sender_id": "resetcarol"},
    )
    assert resp.status_code == 401


async def test_session_reset_request_rejects_self(client, register_user, auth_headers):
    """자기 자신에게는 못 보낸다 — 자기 세션은 자기가 지우면 된다."""
    td = await register_user(client, "resetdave", "pw", "01000000804")
    resp = await client.post(
        "/messages/session_reset/request",
        json={"sender_id": "resetdave"},
        headers=auth_headers(td),
    )
    assert resp.status_code == 400
    assert "self" in resp.json()["detail"]


async def test_session_reset_request_requires_sender_id(client, register_user, auth_headers):
    """빈 sender_id 는 422 — 스키마가 min_length=1 을 강제한다."""
    te = await register_user(client, "reseteve", "pw", "01000000805")
    resp = await client.post(
        "/messages/session_reset/request",
        json={"sender_id": ""},
        headers=auth_headers(te),
    )
    assert resp.status_code == 422
