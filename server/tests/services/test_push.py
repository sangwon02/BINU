"""FCM 푸시(Issue #34) — 토큰 등록/해제 + 오프라인 팬아웃 + 비밀방 차단.

가장 중요한 테스트는 `test_secret_room_never_pushes` 다. 서버는 비밀방 평문을 볼 수
없고(암호문만 보관), 보안 체크리스트 30_SECURITY_COMM_REVIEW_CHECKLIST_KO.md 의
P0(notification body)/P1(notification extras)이 plaintext 를 금지한다. 그래서 비밀방은
"본문 없는 알림" 조차 보내지 않고 아예 발송하지 않는다.

격리: test_messaging.py 와 동일한 in-memory sqlite + 세션메이커 몽키패치 레시피.
FcmSender 는 실제 HTTP 를 치지 않도록 스파이로 갈아끼운다(PUSH_MODE=mock 이어도
`fcm_sender.send` 호출 여부/인자를 검사하려면 스파이가 필요하다).
"""

import json
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas.push import PushTokenRegisterReq
from binu_server.services import push as push_module
from binu_server.services.push import (
    ANDROID_NORMAL_MESSAGE_CHANNEL_ID,
    FcmSender,
    PushSendError,
    PushTokenUnregistered,
    is_dead_token_error,
    preview_body,
)

_NORMAL = "r_normal01"
_SECRET = "r_secret01"


class _SpySender:
    """fcm_sender 대역. 보낸 것을 기록하고, 지정된 토큰에는 예외를 던진다."""

    def __init__(self, *, unregistered: set[str] | None = None, failing: set[str] | None = None):
        self.sent: list[dict] = []
        self._unregistered = unregistered or set()
        self._failing = failing or set()

    def send(
        self,
        token: str,
        *,
        title: str,
        body: str,
        data: dict,
        badge: int | None = None,
        notify_sound: str | None = None,
        image: str | None = None,
    ) -> None:
        if token in self._unregistered:
            raise PushTokenUnregistered("gone")
        if token in self._failing:
            raise PushSendError("boom")
        record = {"token": token, "title": title, "body": body, "data": data}
        if image:
            record["image"] = image
        if badge is not None:
            record["badge"] = badge
        if notify_sound is not None:
            record["notify_sound"] = notify_sound
        self.sent.append(record)

    def send_live_activity(self, token: str, *, live_activity_token: str, aps: dict) -> None:
        if live_activity_token in self._unregistered:
            raise PushTokenUnregistered("gone")
        if live_activity_token in self._failing:
            raise PushSendError("boom")
        self.sent.append({"token": token, "la": live_activity_token, "aps": aps})

    def send_badge_only(self, token: str, *, badge: int) -> None:
        self.sent.append({"token": token, "badge_only": badge})


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """사용자 alice/bob + 일반방/비밀방 (둘 다 alice·bob 멤버). 소켓은 하나도 없다
    → bob 은 항상 '오프라인' 이라 푸시 대상이 된다."""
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
            ]
        )
        s.add_all(
            [
                models.Room(id=_NORMAL, name="normal-room", conversation_type="normal"),
                models.Room(id=_SECRET, name="secret-room", conversation_type="secret"),
            ]
        )
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_NORMAL, username="alice"),
                models.RoomMember(room_id=_NORMAL, username="bob"),
                models.RoomMember(room_id=_SECRET, username="alice"),
                models.RoomMember(room_id=_SECRET, username="bob"),
            ]
        )
        await s.commit()

    spy = _SpySender()
    monkeypatch.setattr(push_module, "fcm_sender", spy)
    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker, spy=spy)
    finally:
        await engine.dispose()


async def _room(harness, room_id: str) -> models.Room:
    async with harness.sessionmaker() as s:
        return (await s.execute(select(models.Room).where(models.Room.id == room_id))).scalar_one()


async def _register(harness, username: str, device_id: str, token: str) -> None:
    await harness.manager.register_push_token(
        username, token=token, platform="android", device_id=device_id
    )


# ---------------------------------------------------------------------------
# preview_body — 알림 본문 · Phase 0 (2026-08-02) 이후 · content-free 강제
# ---------------------------------------------------------------------------
# Signal 급 · 아키텍처 · 이행 · 서버 · 평문 · 미리보기 · 원천 봉쇄. preview_body
# 는 · 텍스트/미디어 · 인자와 · 무관하게 · 항상 · "새 메시지" 반환.
def test_preview_body_always_content_free():
    assert preview_body("  안녕  ", has_media=False) == "새 메시지"
    assert preview_body("가" * 500, has_media=False) == "새 메시지"
    assert preview_body(None, has_media=True) == "새 메시지"
    assert preview_body("   ", has_media=True) == "새 메시지"
    assert preview_body(None, has_media=False) == "새 메시지"


# ---------------------------------------------------------------------------
# 토큰 등록/해제
# ---------------------------------------------------------------------------
async def test_register_upserts_on_same_device(harness):
    await _register(harness, "bob", "dev1", "tokA")
    await _register(harness, "bob", "dev1", "tokB")  # 토큰 로테이션
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert len(rows) == 1, "같은 (username, device_id) 는 새 행이 아니라 갱신이어야 한다"
    assert rows[0].token == "tokB"


async def test_register_keeps_devices_separate(harness):
    await _register(harness, "bob", "dev1", "tokA")
    await _register(harness, "bob", "dev2", "tokB")
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert {r.token for r in rows} == {"tokA", "tokB"}


async def test_unregister_is_idempotent(harness):
    await _register(harness, "bob", "dev1", "tokA")
    await harness.manager.unregister_push_token("bob", device_id="dev1")
    # 없는 행을 또 지워도 터지지 않는다 — 로그아웃을 막으면 안 된다.
    await harness.manager.unregister_push_token("bob", device_id="dev1")
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert rows == []


async def test_unregister_only_touches_own_row(harness):
    await _register(harness, "alice", "shared-dev", "tokAlice")
    await _register(harness, "bob", "shared-dev", "tokBob")
    await harness.manager.unregister_push_token("bob", device_id="shared-dev")
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert [r.token for r in rows] == ["tokAlice"]


# ---------------------------------------------------------------------------
# 팬아웃
# ---------------------------------------------------------------------------
async def test_secret_room_never_pushes(harness):
    """P0/P1: 비밀방은 본문 없는 알림조차 보내지 않는다."""
    await _register(harness, "bob", "dev1", "tokBob")
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _SECRET),
        sender="alice",
        sender_label="Alice",
        text="평문이 새면 안 됨",
    )
    assert sent == 0
    assert harness.spy.sent == []


async def test_normal_room_pushes_offline_member_content_free(harness):
    # Phase 0 · content-free 강제 이후 · 본문 · "새 메시지" · 고정 · 평문 · 절대 노출 X.
    await _register(harness, "bob", "dev1", "tokBob")
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="안녕"
    )
    assert sent == 1
    (msg,) = harness.spy.sent
    assert msg["token"] == "tokBob"
    assert msg["title"] == "Alice"
    assert msg["body"] == "새 메시지"
    # data 에는 방 id 만 — 본문을 extras 에 싣지 않는다(P1).
    assert msg["data"] == {"conversationId": _NORMAL, "sender": "alice"}
    assert "안녕" not in str(msg["data"])
    assert "안녕" not in msg["body"]


async def test_content_free_push_sends_generic_body_no_plaintext(harness):
    # Phase 8: 일반 relay(E2E 무저장) 방은 서버에 평문이 없다 — content_free 로 발신자
    # (제목)만 알리고 본문은 고정 문구. text=None 이어도 푸시가 나가야 한다(제목만 허용).
    await _register(harness, "bob", "dev1", "tokBob")
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL),
        sender="alice",
        sender_label="Alice",
        text=None,
        content_free=True,
    )
    assert sent == 1
    (msg,) = harness.spy.sent
    assert msg["title"] == "Alice"
    assert msg["body"] == "새 메시지"
    assert msg["data"] == {"conversationId": _NORMAL, "sender": "alice"}


async def test_sender_is_never_pushed(harness):
    await _register(harness, "alice", "dev-alice", "tokAlice")
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="내 메시지"
    )
    assert sent == 0, "보낸 사람 본인에게는 푸시하지 않는다"


async def test_online_member_is_not_pushed(harness):
    await _register(harness, "bob", "dev1", "tokBob")
    harness.manager.user_conns["bob"].add(object())  # WS 소켓이 있다 = 온라인
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="안녕"
    )
    assert sent == 0, "온라인이면 WS 로 이미 받았으므로 푸시하지 않는다(중복 알림 방지)"


async def test_no_token_no_push(harness):
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="안녕"
    )
    assert sent == 0


async def test_media_only_message_uses_content_free_body(harness):
    # Phase 0 · content-free 강제 · 미디어든 텍스트든 항상 "새 메시지".
    await _register(harness, "bob", "dev1", "tokBob")
    await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL),
        sender="alice",
        sender_label="Alice",
        text=None,
        has_media=True,
    )
    assert harness.spy.sent[0]["body"] == "새 메시지"


async def test_body_always_content_free(harness):
    # Phase 0 · 평문 텍스트가 주어져도 · 서버 · 미리보기 · 절대 · 노출 · 안 함.
    await _register(harness, "bob", "dev1", "tokBob")
    await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="비밀 대화 내용"
    )
    assert harness.spy.sent[0]["body"] == "새 메시지"
    assert "비밀 대화 내용" not in harness.spy.sent[0]["body"]


async def test_unregistered_token_is_pruned(harness, monkeypatch):
    await _register(harness, "bob", "dev1", "tokDead")
    monkeypatch.setattr(push_module, "fcm_sender", _SpySender(unregistered={"tokDead"}))
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="안녕"
    )
    assert sent == 0
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert rows == [], "FCM 이 거부한 토큰 행은 지워야 한다"


async def test_transient_failure_keeps_token(harness, monkeypatch):
    await _register(harness, "bob", "dev1", "tokFlaky")
    monkeypatch.setattr(push_module, "fcm_sender", _SpySender(failing={"tokFlaky"}))
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="안녕"
    )
    assert sent == 0
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert len(rows) == 1, "일시적 발송 실패로 토큰을 지우면 안 된다"


# ---------------------------------------------------------------------------
# FcmSender 자체
# ---------------------------------------------------------------------------
def test_mock_mode_never_sends():
    """PUSH_MODE=mock 이면 서비스계정이 없어도 예외 없이 no-op."""
    FcmSender(mode="mock", service_account={}).send(
        "tok", title="t", body="b", data={"conversationId": "r1"}
    )


def test_live_mode_without_credentials_raises():
    # `service_account={}` = "자격증명 없음" 을 명시. `None` 을 넘기면 생성자가
    # _load_service_account() 로 폴백해 개발자 로컬 .env 의 실제 키를 집어와, 테스트가
    # 진짜 FCM 을 때린다(환경 의존 = 비헤르메틱).
    with pytest.raises(PushSendError, match="service account not configured"):
        FcmSender(mode="live", service_account={}).send("tok", title="t", body="b", data={})


def test_env_credentials_never_leak_into_tests(monkeypatch):
    """개발자 로컬 .env 에 live 키가 있어도 테스트가 실제 발송하지 않는다.

    conftest 가 PUSH_MODE=mock 을 os.environ 에 먼저 박고, python-dotenv 의
    load_dotenv() 는 이미 있는 값을 덮지 않는다. 이 보장이 깨지면 CI/로컬이 Firebase 를
    친다 — 그래서 여기서 못박는다.
    """
    monkeypatch.setattr(
        push_module.urllib.request,
        "urlopen",
        lambda *a, **k: pytest.fail("테스트가 실제 FCM 을 호출했다"),
    )
    assert push_module.fcm_sender.is_live is False
    push_module.fcm_sender.send("tok", title="t", body="b", data={})


def test_is_live_flag():
    assert FcmSender(mode="live", service_account={}).is_live is True
    assert FcmSender(mode="mock", service_account={}).is_live is False
    assert FcmSender(mode="MOCK", service_account={}).is_live is False


def test_fcm_payload_shape(monkeypatch):
    """실제로 FCM 에 나가는 JSON. channel_id 가 빠지면 앱이 죽어 있을 때 뜨는 알림이
    안드로이드 기본 채널("Miscellaneous")로 떨어져 사용자가 채팅 알림만 못 끈다.
    앱 상수(NORMAL_MESSAGE_CHANNEL_ID)와 문자열이 같아야 하며, 어긋나도 예외가 안 나고
    조용히 잘못된 채널로 가므로 여기서 못박는다."""
    captured: dict = {}

    class _FakeResp:
        def read(self):
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def _fake_urlopen(request, timeout=None):
        captured["url"] = request.full_url
        captured["body"] = json.loads(request.data.decode())
        return _FakeResp()

    sender = FcmSender(mode="live", service_account={"project_id": "binu-5c562"})
    monkeypatch.setattr(sender, "_mint_access_token", lambda: "fake-token")
    monkeypatch.setattr(push_module.urllib.request, "urlopen", _fake_urlopen)

    sender.send("tok", title="Alice", body="안녕", data={"conversationId": "r1", "sender": "alice"})

    assert captured["url"].endswith("/v1/projects/binu-5c562/messages:send")
    msg = captured["body"]["message"]
    assert msg["token"] == "tok"
    assert msg["notification"] == {"title": "Alice", "body": "안녕"}
    assert msg["android"]["priority"] == "high"
    assert msg["android"]["notification"]["channel_id"] == ANDROID_NORMAL_MESSAGE_CHANNEL_ID
    assert ANDROID_NORMAL_MESSAGE_CHANNEL_ID == "binu_normal_messages"
    # 아이폰은 sound 가 없으면 소리 · 진동 없이 조용히 쌓인다.
    assert msg["apns"]["payload"]["aps"]["sound"] == "default"
    # data 값은 FCM 규격상 전부 문자열. 본문(plaintext)은 절대 data 에 싣지 않는다.
    assert msg["data"] == {"conversationId": "r1", "sender": "alice"}
    assert "안녕" not in json.dumps(msg["data"])
    # 숫자를 넘기지 않으면 아이콘을 건드리지 않는다.
    assert "badge" not in msg["apns"]["payload"]["aps"]
    # 아이폰 알림 서비스 확장이 돌아 홈 위젯 편지 수를 올린다(앱이 꺼져 있어도).
    assert msg["apns"]["payload"]["aps"]["mutable-content"] == 1

    sender.send("tok", title="Alice", body="안녕", data={"sender": "alice"}, badge=3)
    msg = captured["body"]["message"]
    assert msg["apns"]["payload"]["aps"] == {"sound": "default", "mutable-content": 1, "badge": 3}
    # 안드로이드는 런처가 알림 개수로 센다 — 합계를 실으면 알림마다 더해진다.
    assert "notification_count" not in msg["android"]["notification"]
    # mutable-content 는 아이폰(APNs)에만 싣는다.
    assert "mutable-content" not in json.dumps(msg["android"])
    # 게임 알림음을 등록하지 않은 기기(옛 앱)는 예전 채널 · 기본음 그대로다 (2026-10-30).
    assert msg["android"]["notification"] == {"channel_id": ANDROID_NORMAL_MESSAGE_CHANNEL_ID}


# ---------------------------------------------------------------------------
# push_content_free_to_recipient — Signal 스택(`POST /messages/send`) 알림 제목
# ---------------------------------------------------------------------------
# ⚠️ 회귀 방어 (2026-10-17 아이폰 제보): 제목에 username(난수)이 그대로 떴다.
# 잠금화면 제목은 사람이 읽는 nickname 이고, 앱 라우팅용 data.sender 만 username 이다.
async def test_content_free_push_title_is_sender_nickname(harness):
    await _register(harness, "bob", "dev1", "tokBob")

    sent = await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert sent == 1
    assert harness.spy.sent == [
        {
            "token": "tokBob",
            "title": "Alice",
            "body": "새 메시지",
            # 1:1 은 보낸 사람이 곧 방 id — 알림을 누르면 그 방이 열린다(2026-11-10).
            "data": {"conversationId": "alice", "sender": "alice"},
        }
    ]


async def test_content_free_push_title_falls_back_to_username(harness):
    async with harness.sessionmaker() as s:
        alice = (
            await s.execute(select(models.User).where(models.User.username == "alice"))
        ).scalar_one()
        alice.nickname = ""
        await s.commit()
    await _register(harness, "bob", "dev1", "tokBob")

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert harness.spy.sent[0]["title"] == "alice"


# ---------------------------------------------------------------------------
# 토큰 삭제 판정 (2026-10-20) — 토큰이 죽었을 때만 지운다
# ---------------------------------------------------------------------------
def _fcm_error(status: str, message: str, error_code: str | None = None) -> str:
    details = (
        [{"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": error_code}]
        if error_code
        else []
    )
    return json.dumps(
        {"error": {"code": 0, "message": message, "status": status, "details": details}}
    )


def test_dead_token_errors():
    assert is_dead_token_error(
        404, _fcm_error("NOT_FOUND", "Requested entity was not found.", "UNREGISTERED")
    )
    assert is_dead_token_error(
        403, _fcm_error("PERMISSION_DENIED", "SenderId mismatch", "SENDER_ID_MISMATCH")
    )
    assert is_dead_token_error(
        400,
        _fcm_error(
            "INVALID_ARGUMENT",
            "The registration token is not a valid FCM registration token",
            "INVALID_ARGUMENT",
        ),
    )


def test_request_errors_are_not_dead_tokens():
    """우리 payload 가 틀린 400 · APNs 인증 실패 · 쿼터 초과로 토큰을 지우면, 그 사람은
    앱을 다시 열어 등록하기 전까지 알림을 영영 못 받는다."""
    assert not is_dead_token_error(
        400,
        _fcm_error(
            "INVALID_ARGUMENT",
            "Invalid value at 'message.data[0].value' (TYPE_STRING)",
            "INVALID_ARGUMENT",
        ),
    )
    assert not is_dead_token_error(
        401, _fcm_error("UNAUTHENTICATED", "Auth error from APNS", "THIRD_PARTY_AUTH_ERROR")
    )
    assert not is_dead_token_error(
        429, _fcm_error("RESOURCE_EXHAUSTED", "Quota exceeded", "QUOTA_EXCEEDED")
    )
    assert not is_dead_token_error(400, "<html>bad gateway</html>")


def _http_error(code: int, body: str):
    import io
    import urllib.error

    return urllib.error.HTTPError("https://fcm", code, "err", {}, io.BytesIO(body.encode()))


@pytest.mark.parametrize(
    ("code", "body", "dead"),
    [
        (404, _fcm_error("NOT_FOUND", "not found", "UNREGISTERED"), True),
        (
            400,
            _fcm_error("INVALID_ARGUMENT", "Invalid JSON payload received.", "INVALID_ARGUMENT"),
            False,
        ),
    ],
)
def test_send_raises_unregistered_only_for_dead_tokens(monkeypatch, code, body, dead):
    sender = FcmSender(mode="live", service_account={"project_id": "binu-5c562"})
    monkeypatch.setattr(sender, "_mint_access_token", lambda: "fake-token")

    def _boom(request, timeout=None):
        raise _http_error(code, body)

    monkeypatch.setattr(push_module.urllib.request, "urlopen", _boom)
    with pytest.raises(PushSendError) as info:
        sender.send("tok", title="t", body="b", data={})
    assert isinstance(info.value, PushTokenUnregistered) is dead


def test_send_wraps_read_timeout(monkeypatch):
    """응답을 읽다가 난 TimeoutError 는 URLError 로 감싸지지 않는다 — PushSendError 로."""
    sender = FcmSender(mode="live", service_account={"project_id": "binu-5c562"})
    monkeypatch.setattr(sender, "_mint_access_token", lambda: "fake-token")

    def _timeout(request, timeout=None):
        raise TimeoutError("The read operation timed out")

    monkeypatch.setattr(push_module.urllib.request, "urlopen", _timeout)
    with pytest.raises(PushSendError):
        sender.send("tok", title="t", body="b", data={})


async def test_content_free_one_bad_token_does_not_block_the_rest(harness, monkeypatch):
    """토큰 하나에서 예상 못 한 예외가 나도 나머지 기기에는 보내고 · 죽은 토큰은 지운다."""
    await _register(harness, "bob", "dev1", "tokWeird")
    await _register(harness, "bob", "dev2", "tokDead")
    await _register(harness, "bob", "dev3", "tokGood")

    class _Mixed(_SpySender):
        def send(self, token, *, title, body, data, badge=None, notify_sound=None, image=None):
            if token == "tokWeird":
                raise ValueError("unexpected")
            super().send(
                token, title=title, body=body, data=data, badge=badge, notify_sound=notify_sound
            )

    monkeypatch.setattr(push_module, "fcm_sender", _Mixed(unregistered={"tokDead"}))
    sent = await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert sent == 1
    async with harness.sessionmaker() as s:
        tokens = sorted(r.token for r in (await s.execute(select(models.PushToken))).scalars())
    assert tokens == ["tokGood", "tokWeird"]


async def test_content_free_push_ignores_legacy_socket(harness):
    """보낼지 말지는 호출측(ack 판정)이 정한다 — 레거시 /ws 가 열려 있어도 보낸다.

    그 소켓은 아이폰이 앱을 얼린 뒤에도 서버 쪽에서 한동안 열려 있어서, 예전에는
    그동안 온 메시지가 알림 없이 묻혔다.
    """
    await _register(harness, "bob", "dev1", "tokBob")
    harness.manager.user_conns["bob"].add(object())

    sent = await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert sent == 1


# ---------------------------------------------------------------------------
# 앱 아이콘 숫자 (2026-10-20) — 앱이 알려 준 숫자 + 그 뒤로 보낸 알림 수
# ---------------------------------------------------------------------------
async def _register_ios(harness, username: str, device_id: str, token: str) -> None:
    await harness.manager.register_push_token(
        username, token=token, platform="ios", device_id=device_id
    )


async def test_badge_counts_up_from_reported_number(harness):
    await _register_ios(harness, "bob", "dev1", "tokBob")
    result = await harness.manager.report_badge("bob", device_id="dev1", count=2)
    assert result == {"status": "ok", "updated": True}

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert [m["badge"] for m in harness.spy.sent] == [3, 4]


async def test_badge_report_resets_the_count(harness):
    await _register_ios(harness, "bob", "dev1", "tokBob")
    await harness.manager.report_badge("bob", device_id="dev1", count=5)
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")
    # 앱을 열어 다 읽었다.
    await harness.manager.report_badge("bob", device_id="dev1", count=0)
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert [m["badge"] for m in harness.spy.sent] == [6, 1]


async def test_no_badge_until_the_app_reports(harness):
    """숫자를 알려 주지 않는 옛 앱 — 알림에 숫자를 싣지 않는다 (아이콘이 그대로)."""
    await _register_ios(harness, "bob", "dev1", "tokBob")

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert "badge" not in harness.spy.sent[0]


async def test_android_never_gets_a_badge(harness):
    await _register(harness, "bob", "dev1", "tokBob")
    await harness.manager.report_badge("bob", device_id="dev1", count=2)

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert "badge" not in harness.spy.sent[0]


async def test_failed_push_is_not_counted(harness, monkeypatch):
    await _register_ios(harness, "bob", "dev1", "tokBob")
    await harness.manager.report_badge("bob", device_id="dev1", count=1)
    flaky = _SpySender(failing={"tokBob"})
    monkeypatch.setattr(push_module, "fcm_sender", flaky)
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    good = _SpySender()
    monkeypatch.setattr(push_module, "fcm_sender", good)
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert good.sent[0]["badge"] == 2


async def test_badge_is_per_device_and_per_user(harness):
    await _register_ios(harness, "bob", "dev1", "tokPhone")
    await _register_ios(harness, "bob", "dev2", "tokPad")
    await harness.manager.report_badge("bob", device_id="dev1", count=4)
    # 남의 기기 숫자는 못 바꾼다 — username 은 Bearer 에서 온다.
    result = await harness.manager.report_badge("alice", device_id="dev1", count=99)
    assert result["updated"] is False

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    by_token = {m["token"]: m.get("badge") for m in harness.spy.sent}
    assert by_token == {"tokPhone": 5, "tokPad": None}


async def test_badge_report_without_token_row_is_ok(harness):
    result = await harness.manager.report_badge("bob", device_id="nope", count=3)
    assert result == {"status": "ok", "updated": False}


async def test_reregistering_keeps_the_badge_base(harness):
    """앱이 앞으로 나올 때마다 토큰을 다시 올린다 — 숫자 기준을 지우면 안 된다."""
    await _register_ios(harness, "bob", "dev1", "tokBob")
    await harness.manager.report_badge("bob", device_id="dev1", count=7)
    await _register_ios(harness, "bob", "dev1", "tokBob2")

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert harness.spy.sent[0]["badge"] == 8


# ---------------------------------------------------------------------------
# 편지 Live Activity — 아이폰 다이내믹 아일랜드 (2026-10-23)
# ---------------------------------------------------------------------------
async def _la_rows(harness) -> list[models.LiveActivityToken]:
    async with harness.sessionmaker() as s:
        return list((await s.execute(select(models.LiveActivityToken))).scalars().all())


async def _ios_with_start_token(harness) -> None:
    await _register_ios(harness, "bob", "dev1", "tokBob")
    await harness.manager.register_live_activity_token(
        "bob", device_id="dev1", token="laStart", activity_id=None
    )


async def test_ios_with_live_activity_token_still_gets_the_normal_banner(harness):
    """메시지 알림은 배너뿐이다 (2026-11-09) — 토큰을 올린 아이폰에도 다이내믹 아일랜드를 띄우지 않는다."""
    await _ios_with_start_token(harness)

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert harness.spy.sent[0]["title"] == "Alice"
    assert all("la" not in m for m in harness.spy.sent)


async def test_without_start_token_ios_gets_the_normal_banner(harness):
    await _register_ios(harness, "bob", "dev1", "tokBob")

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert harness.spy.sent[0]["title"] == "Alice"
    assert await _la_rows(harness) == []


async def test_android_never_gets_a_live_activity(harness):
    await _register(harness, "bob", "dev1", "tokBob")
    await harness.manager.register_live_activity_token(
        "bob", device_id="dev1", token="laStart", activity_id=None
    )

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert "la" not in harness.spy.sent[0]


async def test_sync_forgets_activities_that_are_no_longer_on_screen(harness):
    await _ios_with_start_token(harness)
    for sender, token in (("alice", "laA"), ("carol", "laC")):
        await harness.manager.register_live_activity_token(
            "bob", device_id="dev1", token=token, activity_id=sender
        )

    result = await harness.manager.sync_live_activities(
        "bob", device_id="dev1", active_ids=["carol"]
    )

    assert result["removed"] == 1
    assert sorted(r.activity_id for r in await _la_rows(harness)) == ["", "carol"]
    await harness.manager.sync_live_activities("bob", device_id="dev1", active_ids=[])
    assert [r.activity_id for r in await _la_rows(harness)] == [""], "push-to-start 토큰은 남는다"


# ---------------------------------------------------------------------------
# 친구 요청 알림 (2026-10-23) — QR · 아이디로 보낸 요청 모두
# ---------------------------------------------------------------------------
async def test_friend_request_push_goes_to_every_device(harness):
    await _register(harness, "bob", "dev1", "tokBob1")
    await _register(harness, "bob", "dev2", "tokBob2")
    sent = await harness.manager.push_friend_request(
        "bob", requester_label="Alice", request_id="follow-alice-bob"
    )
    assert sent == 2
    assert {m["token"] for m in harness.spy.sent} == {"tokBob1", "tokBob2"}
    first = harness.spy.sent[0]
    assert first["title"] == "친구 요청"
    assert first["body"] == "Alice님이 친구 요청을 보냈어요"
    # 앱은 type 으로 받은 요청 화면을 연다. 방 id(conversationId)를 싣지 않아 채팅방으로 가지 않는다.
    # followState 는 기본이 승인 대기 요청이다 (2026-10-27).
    assert first["data"] == {
        "type": "friend_request",
        "requestId": "follow-alice-bob",
        "followState": "pending",
    }
    assert "badge" not in first, "친구 요청은 안읽음 숫자가 아니다"


async def test_friend_follow_push_uses_the_added_copy_and_carries_the_state(harness):
    """공개 계정에 바로 추가된 경우 (2026-10-27) — 타입은 그대로, 문구 · followState 만 다르다."""
    await _register(harness, "bob", "dev1", "tokBob1")
    sent = await harness.manager.push_friend_request(
        "bob", requester_label="Alice", request_id="follow-alice-bob", follow_state="following"
    )
    assert sent == 1
    [message] = harness.spy.sent
    assert (message["title"], message["body"]) == ("새 친구", "Alice님이 회원님을 추가했어요")
    assert message["data"] == {
        "type": "friend_request",
        "requestId": "follow-alice-bob",
        "followState": "following",
    }


async def test_friend_request_push_without_token_sends_nothing(harness):
    sent = await harness.manager.push_friend_request(
        "bob", requester_label="Alice", request_id="follow-alice-bob"
    )
    assert sent == 0
    assert harness.spy.sent == []


async def test_friend_request_push_prunes_rejected_token(harness, monkeypatch):
    await _register(harness, "bob", "dev1", "tokDead")
    monkeypatch.setattr(push_module, "fcm_sender", _SpySender(unregistered={"tokDead"}))
    sent = await harness.manager.push_friend_request(
        "bob", requester_label="Alice", request_id="follow-alice-bob"
    )
    assert sent == 0
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    assert rows == []


async def test_friend_request_push_never_raises(harness, monkeypatch):
    # 요청 뒤에 create_task 로 띄우므로 어떤 실패도 밖으로 던지지 않는다.
    await _register(harness, "bob", "dev1", "tokFlaky")
    monkeypatch.setattr(push_module, "fcm_sender", _SpySender(failing={"tokFlaky"}))
    assert (
        await harness.manager.push_friend_request(
            "bob", requester_label="Alice", request_id="follow-alice-bob"
        )
        == 0
    )

    def _broken_db():
        raise RuntimeError("db down")

    monkeypatch.setattr(push_module, "get_db", _broken_db)
    assert (
        await harness.manager.push_friend_request(
            "bob", requester_label="Alice", request_id="follow-alice-bob"
        )
        == 0
    )


# ---------------------------------------------------------------------------
# 알림 문구 언어 (2026-10-24) — 토큰 행마다 앱 설정 언어로. NULL · "ko" = 예전 한국어.
# ---------------------------------------------------------------------------
async def _register_lang(
    harness, username: str, device_id: str, token: str, *, language, platform: str = "android"
) -> None:
    await harness.manager.register_push_token(
        username, token=token, platform=platform, device_id=device_id, language=language
    )


async def _languages(harness) -> dict[str, str | None]:
    async with harness.sessionmaker() as s:
        rows = (await s.execute(select(models.PushToken))).scalars().all()
    return {r.device_id: r.language for r in rows}


async def test_register_stores_language(harness):
    await _register_lang(harness, "bob", "dev1", "tokA", language="en")
    await _register(harness, "bob", "dev2", "tokB")  # 언어를 보내지 않는 옛 앱
    assert await _languages(harness) == {"dev1": "en", "dev2": None}


async def test_reregister_updates_language(harness):
    await _register_lang(harness, "bob", "dev1", "tokA", language="en")
    await _register_lang(harness, "bob", "dev1", "tokA", language="ko")
    assert await _languages(harness) == {"dev1": "ko"}
    await _register_lang(harness, "bob", "dev1", "tokA", language="en")
    assert await _languages(harness) == {"dev1": "en"}


async def test_register_unknown_language_is_null(harness):
    await _register_lang(harness, "bob", "dev1", "tokA", language="ja")
    assert await _languages(harness) == {"dev1": None}


async def test_content_free_push_body_follows_each_device_language(harness):
    await _register_lang(harness, "bob", "dev-en", "tokEn", language="en")
    await _register_lang(harness, "bob", "dev-ko", "tokKo", language="ko")
    await _register(harness, "bob", "dev-old", "tokOld")  # NULL = 한국어

    sent = await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert sent == 3
    by_token = {m["token"]: m for m in harness.spy.sent}
    assert by_token["tokEn"] == {
        "token": "tokEn",
        "title": "Alice",
        "body": "New message",
        "data": {"conversationId": "alice", "sender": "alice"},
    }
    assert by_token["tokKo"]["body"] == "새 메시지"
    assert by_token["tokOld"]["body"] == "새 메시지"
    # 제목 · data 는 언어와 무관하게 같다.
    assert {m["title"] for m in harness.spy.sent} == {"Alice"}
    assert {json.dumps(m["data"]) for m in harness.spy.sent} == {
        '{"conversationId": "alice", "sender": "alice"}'
    }


async def test_english_ios_banner_keeps_the_badge(harness):
    await _register_lang(harness, "bob", "dev1", "tokBob", language="en", platform="ios")
    await harness.manager.report_badge("bob", device_id="dev1", count=1)

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert harness.spy.sent == [
        {
            "token": "tokBob",
            "title": "Alice",
            "body": "New message",
            "data": {"conversationId": "alice", "sender": "alice"},
            "badge": 2,
        }
    ]


async def test_friend_request_push_follows_each_device_language(harness):
    await _register_lang(harness, "bob", "dev-en", "tokEn", language="en")
    await _register_lang(harness, "bob", "dev-ko", "tokKo", language="ko")
    await _register(harness, "bob", "dev-old", "tokOld")

    sent = await harness.manager.push_friend_request(
        "bob", requester_label="Alice", request_id="follow-alice-bob"
    )

    assert sent == 3
    by_token = {m["token"]: m for m in harness.spy.sent}
    assert by_token["tokEn"] == {
        "token": "tokEn",
        "title": "Contact Request",
        "body": "Alice sent you a contact request",
        "data": {
            "type": "friend_request",
            "requestId": "follow-alice-bob",
            "followState": "pending",
        },
    }
    for token in ("tokKo", "tokOld"):
        assert by_token[token]["title"] == "친구 요청"
        assert by_token[token]["body"] == "Alice님이 친구 요청을 보냈어요"
        assert by_token[token]["data"] == by_token["tokEn"]["data"]


@pytest.mark.parametrize("content_free", [False, True])
async def test_legacy_room_push_follows_each_device_language(harness, content_free):
    await _register_lang(harness, "bob", "dev-en", "tokEn", language="en")
    await _register(harness, "bob", "dev-old", "tokOld")

    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL),
        sender="alice",
        sender_label="Alice",
        text="안녕",
        content_free=content_free,
    )

    assert sent == 2
    by_token = {m["token"]: m for m in harness.spy.sent}
    assert by_token["tokEn"]["body"] == "New message"
    assert by_token["tokOld"]["body"] == "새 메시지"
    for m in harness.spy.sent:
        assert m["title"] == "Alice"
        assert m["data"] == {"conversationId": _NORMAL, "sender": "alice"}
        assert "안녕" not in m["body"]


async def test_secret_room_never_pushes_in_english_either(harness):
    await _register_lang(harness, "bob", "dev1", "tokBob", language="en")
    sent = await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _SECRET), sender="alice", sender_label="Alice", text="비밀"
    )
    assert sent == 0
    assert harness.spy.sent == []


def test_sqlite_boot_adds_language_column_to_existing_table():
    """이미 있는 push_tokens(언어 컬럼 없음)에 부팅 DDL 이 NULL 허용 컬럼만 붙인다 — 기존 행은 그대로."""
    from sqlalchemy import create_engine, text

    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE push_tokens (id INTEGER PRIMARY KEY, username VARCHAR(100),"
                " device_id VARCHAR(64), token TEXT, platform VARCHAR(10), badge_base INTEGER,"
                " badge_pushed INTEGER NOT NULL DEFAULT 0)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO push_tokens (username, device_id, token, platform)"
                " VALUES ('bob', 'dev1', 'tokBob', 'android')"
            )
        )
        database._ensure_sqlite_additive_columns(conn)
        database._ensure_sqlite_additive_columns(conn)  # 두 번 돌아도 그대로
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(push_tokens)"))}
        rows = conn.execute(text("SELECT token, language FROM push_tokens")).fetchall()
    engine.dispose()
    assert "language" in cols
    assert [tuple(r) for r in rows] == [("tokBob", None)]


# ---------------------------------------------------------------------------
# 알림음 (2026-10-30) — 등록 때 notify_sound("1" ~ "6")를 보낸 기기만
# ---------------------------------------------------------------------------
def test_fcm_payload_uses_the_devices_sound(monkeypatch):
    """번호를 등록한 기기 — 아이폰은 번들의 `binu_sound_<번호>.wav`, 안드로이드는 그 소리의 채널
    `binu_normal_messages_<번호>`. 앱(appSoundFile · normalMessageChannelId)과 문자열이 같아야
    한다 — 어긋나면 예외 없이 기본음 · 기본 채널로 조용히 떨어진다."""
    captured: dict = {}

    class _FakeResp:
        def read(self):
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def _fake_urlopen(request, timeout=None):
        captured["body"] = json.loads(request.data.decode())
        return _FakeResp()

    sender = FcmSender(mode="live", service_account={"project_id": "binu-5c562"})
    monkeypatch.setattr(sender, "_mint_access_token", lambda: "fake-token")
    monkeypatch.setattr(push_module.urllib.request, "urlopen", _fake_urlopen)

    for sound in ("1", "2", "3", "4", "5", "6"):
        sender.send("tok", title="A", body="새 메시지", data={"sender": "a"}, notify_sound=sound)
        msg = captured["body"]["message"]
        assert msg["apns"]["payload"]["aps"] == {
            "sound": f"binu_sound_{sound}.wav",
            "mutable-content": 1,
        }
        assert msg["android"]["notification"] == {
            "channel_id": f"binu_normal_messages_{sound}",
            "sound": f"binu_sound_{sound}",
        }

    # 모르는 값 · 개발 중에 잠깐 쓴 값("game" · "invader")은 예전 그대로.
    for odd in ("x", "7", "game", "invader", None):
        sender.send("tok", title="A", body="새 메시지", data={"sender": "a"}, notify_sound=odd)
        msg = captured["body"]["message"]
        assert msg["apns"]["payload"]["aps"]["sound"] == "default"
        assert msg["android"]["notification"] == {"channel_id": ANDROID_NORMAL_MESSAGE_CHANNEL_ID}


def test_register_schema_keeps_unknown_sound_from_failing_registration():
    base = {"token": "t", "platform": "android", "device_id": "d"}
    for sound in ("1", "2", "3", "4", "5", "6"):
        assert PushTokenRegisterReq(**base, notify_sound=sound).notify_sound == sound
    assert PushTokenRegisterReq(**base, notify_sound="7").notify_sound is None
    assert PushTokenRegisterReq(**base, notify_sound="raccoon").notify_sound is None
    assert PushTokenRegisterReq(**base).notify_sound is None


async def _register_sound(harness, username, device_id, token, *, platform="android", sound=None):
    await harness.manager.register_push_token(
        username, token=token, platform=platform, device_id=device_id, notify_sound=sound
    )


async def _token_rows(harness) -> list[models.PushToken]:
    async with harness.sessionmaker() as s:
        return list((await s.execute(select(models.PushToken))).scalars().all())


async def test_register_stores_and_overwrites_notify_sound(harness):
    await _register_sound(harness, "bob", "dev1", "tokBob", sound="2")
    assert [r.notify_sound for r in await _token_rows(harness)] == ["2"]
    # 알림음을 바꾸면 다시 등록하며 덮는다.
    await _register_sound(harness, "bob", "dev1", "tokBob", sound="6")
    assert [r.notify_sound for r in await _token_rows(harness)] == ["6"]
    # 같은 기기에 옛 앱을 다시 깔면(소리를 안 보내면) 예전 채널로 돌아간다.
    await _register_sound(harness, "bob", "dev1", "tokBob")
    assert [r.notify_sound for r in await _token_rows(harness)] == [None]
    await _register_sound(harness, "bob", "dev1", "tokBob", sound="weird")
    assert [r.notify_sound for r in await _token_rows(harness)] == [None]


async def test_content_free_push_uses_each_devices_sound(harness):
    await _register_sound(harness, "bob", "dev-new", "tokNew", sound="1")
    await _register_sound(harness, "bob", "dev-old", "tokOld")

    sent = await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert sent == 2
    by_token = {m["token"]: m for m in harness.spy.sent}
    assert by_token["tokNew"]["notify_sound"] == "1"
    assert "notify_sound" not in by_token["tokOld"]


async def test_friend_request_and_legacy_room_push_use_each_devices_sound(harness):
    await _register_sound(harness, "bob", "dev-new", "tokNew", sound="3")
    await _register_sound(harness, "bob", "dev-old", "tokOld")

    await harness.manager.push_friend_request(
        "bob", requester_label="Alice", request_id="follow-alice-bob"
    )
    await harness.manager.push_new_message_to_offline_members(
        await _room(harness, _NORMAL), sender="alice", sender_label="Alice", text="안녕"
    )

    assert len(harness.spy.sent) == 4
    for m in harness.spy.sent:
        if m["token"] == "tokNew":
            assert m["notify_sound"] == "3"
        else:
            assert "notify_sound" not in m


def test_sqlite_boot_adds_notify_sound_column_to_existing_table():
    """이미 있는 push_tokens(소리 컬럼 없음)에 부팅 DDL 이 NULL 허용 컬럼만 붙인다 — 기존 행은 그대로."""
    from sqlalchemy import create_engine, text

    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE push_tokens (id INTEGER PRIMARY KEY, username VARCHAR(100),"
                " device_id VARCHAR(64), token TEXT, platform VARCHAR(10), badge_base INTEGER,"
                " badge_pushed INTEGER NOT NULL DEFAULT 0, language VARCHAR(8))"
            )
        )
        conn.execute(
            text(
                "INSERT INTO push_tokens (username, device_id, token, platform)"
                " VALUES ('bob', 'dev1', 'tokBob', 'android')"
            )
        )
        database._ensure_sqlite_additive_columns(conn)
        database._ensure_sqlite_additive_columns(conn)  # 두 번 돌아도 그대로
        cols = {row[1] for row in conn.execute(text("PRAGMA table_info(push_tokens)"))}
        rows = conn.execute(text("SELECT token, notify_sound FROM push_tokens")).fetchall()
    engine.dispose()
    assert "notify_sound" in cols
    assert [tuple(r) for r in rows] == [("tokBob", None)]


def test_public_image_url_완성(monkeypatch):
    monkeypatch.setenv("BINU_PUBLIC_BASE_URL", "https://api.example.com/")
    assert (
        push_module.public_image_url("/static/profiles/a.jpg?v=1")
        == "https://api.example.com/static/profiles/a.jpg?v=1"
    )
    assert (
        push_module.public_image_url("https://cdn.example.com/a.jpg")
        == "https://cdn.example.com/a.jpg"
    )
    assert push_module.public_image_url(None) is None
    assert push_module.public_image_url("") is None


def test_public_image_url_주소를_모르면_프사_없이(monkeypatch):
    monkeypatch.delenv("BINU_PUBLIC_BASE_URL", raising=False)
    assert push_module.public_image_url("/static/profiles/a.jpg") is None
    monkeypatch.setenv("BINU_PUBLIC_BASE_URL", "http://insecure.example.com")
    assert push_module.public_image_url("/static/profiles/a.jpg") is None


def test_send_carries_sender_image_for_both_platforms(monkeypatch):
    """안드로이드는 시스템이 그리고, 아이폰은 data 의 주소를 알림 확장이 받아 그린다."""
    captured: dict = {}

    class _FakeResp:
        def read(self):
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def _fake_urlopen(request, timeout=None):
        captured["body"] = json.loads(request.data.decode())
        return _FakeResp()

    sender = FcmSender(mode="live", service_account={"project_id": "binu-5c562"})
    monkeypatch.setattr(sender, "_mint_access_token", lambda: "fake-token")
    monkeypatch.setattr(push_module.urllib.request, "urlopen", _fake_urlopen)
    url = "https://api.example.com/static/profiles/alice.jpg?v=2"

    sender.send("tok", title="Alice", body="새 메시지", data={"sender": "alice"}, image=url)

    msg = captured["body"]["message"]
    assert msg["android"]["notification"]["image"] == url
    assert msg["data"] == {"sender": "alice", "senderImage": url}
    assert msg["apns"]["payload"]["aps"]["mutable-content"] == 1


async def _set_profile_image(harness, username, url):
    async with harness.sessionmaker() as session:
        user = (
            await session.execute(select(models.User).where(models.User.username == username))
        ).scalar_one()
        user.profile_image_url = url
        await session.commit()


async def test_message_push_uses_senders_current_photo(harness, monkeypatch):
    """사진을 바꾸면 다음 알림부터 새 사진이다."""
    monkeypatch.setenv("BINU_PUBLIC_BASE_URL", "https://api.example.com")
    await _register(harness, "bob", "dev1", "tokBob")

    await _set_profile_image(harness, "alice", "/static/profiles/alice.jpg?v=1")
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")
    await _set_profile_image(harness, "alice", "/static/profiles/alice.jpg?v=2")
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert [m["image"] for m in harness.spy.sent] == [
        "https://api.example.com/static/profiles/alice.jpg?v=1",
        "https://api.example.com/static/profiles/alice.jpg?v=2",
    ]


async def test_message_push_without_photo_stays_as_before(harness, monkeypatch):
    monkeypatch.setenv("BINU_PUBLIC_BASE_URL", "https://api.example.com")
    await _register(harness, "bob", "dev1", "tokBob")

    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert "image" not in harness.spy.sent[0]


def test_only_alert_pushes_wake_the_notification_service_extension(monkeypatch):
    """mutable-content 는 alert 푸시(`send`)에만 — 알림 서비스 확장은 alert 가 있어야 돈다.

    숫자만 바꾸는 조용한 푸시는 그대로 둔다 — 확장이 돌 alert 가 없다.
    """
    bodies: list[dict] = []

    class _FakeResp:
        def read(self):
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def _fake_urlopen(request, timeout=None):
        bodies.append(json.loads(request.data.decode()))
        return _FakeResp()

    sender = FcmSender(mode="live", service_account={"project_id": "binu-5c562"})
    monkeypatch.setattr(sender, "_mint_access_token", lambda: "fake-token")
    monkeypatch.setattr(push_module.urllib.request, "urlopen", _fake_urlopen)

    sender.send("tok", title="친구 요청", body="b", data={"type": "friend_request"})
    sender.send_badge_only("tok", badge=2)

    alert, badge_only = (b["message"]["apns"]["payload"]["aps"] for b in bodies)
    assert alert["mutable-content"] == 1
    assert badge_only == {"badge": 2}


def test_copy_helpers_default_to_korean():
    assert push_module.message_body("en") == "New message"
    for lang in (None, "ko", "ja", ""):
        assert push_module.message_body(lang) == "새 메시지"
    assert push_module.friend_request_copy("Alice", "en") == (
        "Contact Request",
        "Alice sent you a contact request",
    )
    assert push_module.friend_request_copy("Alice", None) == (
        "친구 요청",
        "Alice님이 친구 요청을 보냈어요",
    )
    # 공개 계정에 바로 추가된 경우 (2026-10-27).
    assert push_module.friend_request_copy("Alice", None, follow_state="following") == (
        "새 친구",
        "Alice님이 회원님을 추가했어요",
    )
    assert push_module.friend_request_copy("Alice", "en", follow_state="following") == (
        "New Contact",
        "Alice added you",
    )
    assert push_module.friend_request_copy("Alice", "ko", follow_state="pending") == (
        "친구 요청",
        "Alice님이 친구 요청을 보냈어요",
    )
    assert preview_body("hi", has_media=False, language="en") == "New message"


# 알림을 누르면 그 방이 열린다 (2026-11-10). 편지 Live Activity 를 뺀 뒤 배너가 유일한 길이다 —
# 단톡은 방 id(`g_…`), 1:1 은 보낸 사람 username 을 `conversationId` 로 싣는다(옛 앱도 이 키를 읽는다).
async def test_content_free_push_carries_the_room_to_open(harness):
    await _register(harness, "bob", "dev1", "tokBob")

    await harness.manager.push_content_free_to_recipient(
        "bob", sender="alice", conversation_id="g_team"
    )
    await harness.manager.push_content_free_to_recipient("bob", sender="alice")

    assert [m["data"] for m in harness.spy.sent] == [
        {"conversationId": "g_team", "sender": "alice"},
        {"conversationId": "alice", "sender": "alice"},
    ]
