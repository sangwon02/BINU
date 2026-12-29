"""`POST /messages/send` 의 원격 알림(FCM) 배선.

⚠️ 회귀 방어: 일반채팅이 Signal 스택으로 컷오버되면서 **원격 알림이 통째로 끊겨
있었다.** FCM 발송 호출부가 레거시 `services/messaging.py` 한 곳뿐이라, 신규
`/messages/send` 는 WS 전달만 하고 FCM 을 부르지 않았다. 사용자에게는 "앱을 꺼두면
알림이 아예 안 온다" 로 나타난다.

여기서 고정하는 계약:
  1. 일반 프레임(conversation_id=None) → content-free FCM 발송
  2. **비밀 프레임(conversation_id 있음) → 절대 발송 안 함** (비밀채팅 무알림 규율)
  3. FCM 실패가 메시지 전송(HTTP 200)을 깨뜨리지 않는다
  4. 소켓이 열려 있으면 ack 를 기다렸다가, ack 가 없을 때만 보낸다 (2026-10-20)
  5. `silent=true`(메시지 수정본)는 알리지 않는다 — 큐 · 실시간 전달은 그대로 (2026-10-31)
"""

import asyncio

import pytest

from binu_server.realtime.manager import manager as realtime_manager

pytestmark = pytest.mark.asyncio


class _Spy:
    def __init__(self, *, boom: bool = False):
        self.calls: list[dict] = []
        self._boom = boom

    async def __call__(
        self,
        recipient_id: str,
        *,
        sender: str,
        conversation_id: str | None = None,
        delivery_receipt_id: str | None = None,
    ) -> int:
        call = {"recipient_id": recipient_id, "sender": sender}
        if conversation_id is not None:
            call["conversation_id"] = conversation_id
        self.calls.append(call)
        if self._boom:
            raise RuntimeError("fcm exploded")
        return 1


async def _settle() -> None:
    """send 가 fire-and-forget 으로 띄운 태스크가 끝나도록 이벤트 루프를 넘긴다."""
    for _ in range(5):
        await asyncio.sleep(0)


async def test_normal_frame_triggers_content_free_push(
    client, register_user, auth_headers, b64, monkeypatch
):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000901")
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bob", "envelope_base64": b64(b"hello")},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert spy.calls == [{"recipient_id": "bob", "sender": "alice"}]


async def test_secret_1to1_never_pushes(
    client, register_user, auth_headers, b64, monkeypatch
):
    """비밀 1:1 은 `message_kind='secret'` 로 표시된다 — 알림이 나가면 안 된다.

    P2-CD Step 9 이후 비밀 1:1 은 conversation_id 를 쓰지 않는다 (그룹 전용 슬롯).
    옛 테스트는 `conversation_id='r_…'` 를 실어 이 규율을 검증하는 척했지만,
    실제 앱이 보내는 형태가 아니라서 서버가 비밀 1:1 에 알림을 보내던 회귀를
    잡지 못했다.
    """
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000902")
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bob",
            "envelope_base64": b64(b"secret"),
            "message_kind": "secret",
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert spy.calls == []


async def test_secret_group_never_pushes(
    client, register_user, auth_headers, b64, monkeypatch
):
    """비밀 그룹(sg_ 접두)도 무알림 — kind 를 싣지 않으므로 접두로 가린다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000904")
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bob",
            "envelope_base64": b64(b"secret-group"),
            "conversation_id": "sg_" + "cd" * 32,
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert spy.calls == []


async def test_normal_group_does_push(
    client, register_user, auth_headers, b64, monkeypatch
):
    """정상 그룹은 알림이 나가야 한다.

    옛 판정(`conversation_id is None`)은 그룹이 항상 conversation_id 를 싣는다는
    이유만으로 정상 그룹 알림까지 통째로 막고 있었다 (기능 손실).
    """
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000905")
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bob",
            "envelope_base64": b64(b"group-hello"),
            "conversation_id": "g_" + "ab" * 32,
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert spy.calls == [
        {"recipient_id": "bob", "sender": "alice", "conversation_id": "g_" + "ab" * 32}
    ]


async def test_push_failure_does_not_break_send(
    client, register_user, auth_headers, b64, monkeypatch
):
    """FCM 이 터져도 메시지 전송은 성공해야 한다 (best-effort)."""
    spy = _Spy(boom=True)
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000903")
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bob", "envelope_base64": b64(b"hello")},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert len(spy.calls) == 1


# ---------------------------------------------------------------------------
# 4. ack 기준 판정 (2026-10-20)
#
# 예전에는 레거시 /ws 소켓이 하나라도 있으면 알림을 건너뛰었다. 그 소켓은 아이폰이
# 앱을 백그라운드에서 얼린 뒤에도 · 망이 바뀐 뒤에도 서버 쪽에서 한동안 열려 있어,
# 그동안 온 메시지가 알림 없이 큐에만 쌓였다 ("보냈는데 안 왔다").
# ---------------------------------------------------------------------------


class _Socket:
    async def send_json(self, data):
        pass


@pytest.fixture
def short_grace(monkeypatch):
    from binu_server.api.routers.normal_e2ee import messages

    monkeypatch.setattr(messages, "PUSH_ACK_GRACE_SEC", 0.05)
    return messages


async def _send(client, register_user, auth_headers, b64, phone: str) -> str:
    token = await register_user(client, "alice", "pw", phone)
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bob", "envelope_base64": b64(b"hello")},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    return resp.json()["delivery_receipt_id"]


async def test_live_subscriber_that_acks_gets_no_push(
    client, register_user, auth_headers, b64, monkeypatch, short_grace
):
    """앱이 받아서 ack 했으면 알림을 보내지 않는다 — 앱이 직접 로컬 알림을 띄운다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)
    ws = _Socket()
    await short_grace._register("bob", ws, subscriber=True)
    try:
        receipt = await _send(client, register_user, auth_headers, b64, "01000000906")
        assert await short_grace._ack_receipt("bob", receipt) is True
        await asyncio.sleep(0.15)
    finally:
        await short_grace._unregister("bob", ws)

    assert spy.calls == []


async def test_live_subscriber_without_ack_gets_push_after_grace(
    client, register_user, auth_headers, b64, monkeypatch, short_grace
):
    """소켓은 열려 있는데 ack 가 없다 (앱이 얼었다 · half-open) → 기다렸다가 보낸다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)
    ws = _Socket()
    await short_grace._register("bob", ws, subscriber=True)
    try:
        await _send(client, register_user, auth_headers, b64, "01000000907")
        await _settle()
        assert spy.calls == [], "ack 를 기다리는 동안에는 보내지 않는다"
        await asyncio.sleep(0.15)
    finally:
        await short_grace._unregister("bob", ws)

    assert spy.calls == [{"recipient_id": "bob", "sender": "alice"}]


async def test_legacy_socket_alone_also_waits_for_ack(
    client, register_user, auth_headers, b64, monkeypatch, short_grace
):
    """/ws 만 있는 건 보통 메시지 소켓 재연결 중이다 — 바로 쏘면 앱 알림과 겹친다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)
    marker = object()
    realtime_manager.user_conns["bob"].add(marker)
    try:
        receipt = await _send(client, register_user, auth_headers, b64, "01000000908")
        await _settle()
        assert spy.calls == []
        assert await short_grace._ack_receipt("bob", receipt) is True
        await asyncio.sleep(0.15)
    finally:
        realtime_manager.user_conns["bob"].discard(marker)
        realtime_manager.user_conns.pop("bob", None)

    assert spy.calls == []


async def test_kauthor_socket_is_not_a_message_subscriber(
    client, register_user, auth_headers, b64, monkeypatch, short_grace
):
    """/kauthor/relay 도 같은 레지스트리에 등록되지만 메시지를 받는 소켓이 아니다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)
    ws = _Socket()
    await short_grace._register("bob", ws)
    try:
        await _send(client, register_user, auth_headers, b64, "01000000909")
        await _settle()
    finally:
        await short_grace._unregister("bob", ws)

    assert spy.calls == [{"recipient_id": "bob", "sender": "alice"}]


# ---------------------------------------------------------------------------
# 5. 메시지 수정본은 알리지 않는다 (2026-10-31 · `MessageSendReq.silent`)
#
# 수정은 새 메시지가 아닌데, 상대 폰이 잠겨 있으면 "새 메시지" 배너 · 소리 · 아이콘 숫자 ·
# 편지가 한 번 더 떴다. 앱은 수정본에만 `silent=true` 를 싣는다.
# ---------------------------------------------------------------------------


async def test_silent_frame_skips_push_but_is_still_queued(
    client, register_user, auth_headers, b64, monkeypatch
):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000910")
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bob", "envelope_base64": b64(b"edit"), "silent": True},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert spy.calls == []
    # 알림만 빠진다 — 봉투는 그대로 큐에 들어가 앱이 열리면 받는다.
    from binu_server.api.routers.normal_e2ee import messages

    assert await messages._still_queued(resp.json()["delivery_receipt_id"]) is True


async def test_silent_group_frame_skips_push(
    client, register_user, auth_headers, b64, monkeypatch
):
    """그룹 fan-out 도 멤버마다 같은 표시를 싣는다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000911")
    resp = await client.post(
        "/messages/send",
        json={
            "recipient_id": "bob",
            "envelope_base64": b64(b"group-edit"),
            "conversation_id": "g_" + "ef" * 32,
            "silent": True,
        },
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    assert "skipped" not in resp.json()
    await _settle()

    assert spy.calls == []
    from binu_server.api.routers.normal_e2ee import messages

    assert await messages._still_queued(resp.json()["delivery_receipt_id"]) is True


async def test_silent_false_still_pushes(
    client, register_user, auth_headers, b64, monkeypatch
):
    """표시가 꺼져 있으면(댓글 · 보통 메시지) 예전처럼 알린다."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_content_free_to_recipient", spy)

    token = await register_user(client, "alice", "pw", "01000000912")
    resp = await client.post(
        "/messages/send",
        json={"recipient_id": "bob", "envelope_base64": b64(b"hello"), "silent": False},
        headers=auth_headers(token),
    )
    assert resp.status_code == 200
    await _settle()

    assert spy.calls == [{"recipient_id": "bob", "sender": "alice"}]
