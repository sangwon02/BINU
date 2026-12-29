"""특성화 테스트: ConnectionManager 의 디바이스 등록 · 조회 DB 메서드 (add-only 안전망).

왜: 이후 이 메서드들을 모놀리스에서 서비스 계층으로 추출할 때 동작이 바뀌지
않았음을 보장하는 안전망. 현재 동작을 "있는 그대로" 박제한다.

P2-CD Step 2 (2026-08-03) · put/get_per_sender_key 관련 테스트는 폐기됐다 —
PerSenderKey 테이블 · 메서드 · 스키마 모두 서버에서 제거됐다 (K_author 는 peer 축).

격리: 모놀리스는 import 시 database.py 가 Postgres 엔진을 만들고, 대상 메서드는
`get_db()`(→ database.AsyncSessionLocal)·serverPostgres.AsyncSessionLocal 을
통해 세션을 연다. 따라서 자체 in-memory sqlite 엔진을 만들고 ORM 메타데이터로
create_all 한 뒤, 두 세션메이커를 모두 몽키패치한다.
"""

from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from binu_server.api import deps
from binu_server.db import models
from binu_server.db import session as database
from binu_server.realtime.manager import ConnectionManager
from binu_server.schemas import DeviceRegisterReq

_ROOM = "r_group01"


@pytest_asyncio.fixture
async def harness(monkeypatch):
    """in-memory sqlite + 세션메이커 몽키패치 + 기본 시드(users/room/members)."""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    sessionmaker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)

    monkeypatch.setattr(database, "AsyncSessionLocal", sessionmaker)

    # 기본 시드: 사용자 3명, 그룹방 1개(멤버 alice·bob; carol 은 비멤버).
    async with sessionmaker() as s:
        s.add_all(
            [
                models.User(username="alice", password="x", nickname="Alice"),
                models.User(username="bob", password="x", nickname="Bob"),
                models.User(username="carol", password="x", nickname="Carol"),
            ]
        )
        s.add(models.Room(id=_ROOM, name="group-room", conversation_type="group"))
        await s.flush()
        s.add_all(
            [
                models.RoomMember(room_id=_ROOM, username="alice"),
                models.RoomMember(room_id=_ROOM, username="bob"),
            ]
        )
        await s.commit()

    manager = ConnectionManager()
    try:
        yield SimpleNamespace(manager=manager, sessionmaker=sessionmaker)
    finally:
        await engine.dispose()


def _device_payload(**kwargs) -> DeviceRegisterReq:
    kwargs.setdefault("device_name", "phone")
    return DeviceRegisterReq(**kwargs)


async def _seed_device(sessionmaker, **kwargs):
    kwargs.setdefault("device_name", "seed")
    async with sessionmaker() as s:
        s.add(models.Device(**kwargs))
        await s.commit()


# ---------------------------------------------------------------------------
# register_device
# ---------------------------------------------------------------------------


class TestRegisterDevice:
    async def test_new_device_legacy_no_fingerprint(self, harness):
        device = await harness.manager.register_device("alice", _device_payload())
        assert device.username == "alice"
        assert device.device_name == "phone"
        assert device.is_active is True
        # legacy 경로: 바인딩 메타데이터는 비어 있다.
        assert device.module_public_key_fingerprint is None
        assert device.bound_at is None
        assert device.module_id is None
        # device_id 미지정 → 서버가 생성.
        assert device.device_id

    async def test_explicit_device_id_is_used(self, harness):
        device = await harness.manager.register_device(
            "alice", _device_payload(device_id="dev-explicit")
        )
        assert device.device_id == "dev-explicit"

    async def test_unknown_user_404(self, harness):
        with pytest.raises(HTTPException) as exc:
            await harness.manager.register_device("ghost", _device_payload())
        assert exc.value.status_code == 404
        assert exc.value.detail == "User not found"

    async def test_device_belongs_to_another_user_403(self, harness):
        await _seed_device(
            harness.sessionmaker, device_id="dev-shared", username="bob", device_name="bobs"
        )
        with pytest.raises(HTTPException) as exc:
            await harness.manager.register_device("alice", _device_payload(device_id="dev-shared"))
        assert exc.value.status_code == 403
        assert exc.value.detail == "Device belongs to another user"

    async def test_fingerprint_is_normalized_and_binds(self, harness):
        device = await harness.manager.register_device(
            "alice",
            _device_payload(
                device_id="dev-fp",
                module_public_key_fingerprint="  AbCd  ",
                module_id="mod-1",
            ),
        )
        assert device.module_public_key_fingerprint == "abcd"
        assert device.bound_at is not None
        assert device.module_id == "mod-1"

    async def test_fingerprint_conflict_with_other_device_409(self, harness):
        await _seed_device(
            harness.sessionmaker,
            device_id="dev-bob",
            username="bob",
            module_public_key_fingerprint="ff00",
        )
        with pytest.raises(HTTPException) as exc:
            await harness.manager.register_device(
                "alice",
                _device_payload(device_id="dev-alice", module_public_key_fingerprint="ff00"),
            )
        assert exc.value.status_code == 409
        assert exc.value.detail["error"] == "module_already_bound"

    async def test_binding_mismatch_on_existing_device_409(self, harness):
        await harness.manager.register_device(
            "alice",
            _device_payload(device_id="dev-1", module_public_key_fingerprint="aa11"),
        )
        with pytest.raises(HTTPException) as exc:
            await harness.manager.register_device(
                "alice",
                _device_payload(device_id="dev-1", module_public_key_fingerprint="bb22"),
            )
        assert exc.value.status_code == 409
        assert exc.value.detail["error"] == "module_binding_mismatch"

    async def test_reregister_same_fingerprint_is_idempotent(self, harness):
        first = await harness.manager.register_device(
            "alice",
            _device_payload(device_id="dev-1", module_public_key_fingerprint="aa11"),
        )
        bound_at_first = first.bound_at
        second = await harness.manager.register_device(
            "alice",
            _device_payload(
                device_id="dev-1", device_name="renamed", module_public_key_fingerprint="aa11"
            ),
        )
        assert second.device_id == "dev-1"
        assert second.module_public_key_fingerprint == "aa11"
        assert second.device_name == "renamed"
        assert second.bound_at == bound_at_first

    async def test_strict_mode_requires_fingerprint_422(self, harness, monkeypatch):
        monkeypatch.setattr(deps, "BINU_ENFORCE_MODULE_BINDING", "strict")
        with pytest.raises(HTTPException) as exc:
            await harness.manager.register_device("alice", _device_payload())
        assert exc.value.status_code == 422
        assert exc.value.detail["error"] == "module_fingerprint_required"

    async def test_strict_mode_with_fingerprint_ok(self, harness, monkeypatch):
        monkeypatch.setattr(deps, "BINU_ENFORCE_MODULE_BINDING", "strict")
        device = await harness.manager.register_device(
            "alice",
            _device_payload(device_id="dev-strict", module_public_key_fingerprint="cc33"),
        )
        assert device.module_public_key_fingerprint == "cc33"


# ---------------------------------------------------------------------------
# get_device_public_key / get_active_device_public_key
# ---------------------------------------------------------------------------


class TestGetDevicePublicKey:
    async def test_found(self, harness):
        await harness.manager.register_device(
            "alice", _device_payload(device_id="dev-1", device_enc_public_key="PUB")
        )
        device = await harness.manager.get_device_public_key("dev-1")
        assert device.device_id == "dev-1"
        assert device.device_enc_public_key == "PUB"

    async def test_chat_enc_public_key_round_trips(self, harness):
        await harness.manager.register_device(
            "alice",
            _device_payload(
                device_id="dev-chat",
                device_enc_public_key="PUB",
                chat_enc_public_key="CHATPUB",
            ),
        )
        device = await harness.manager.get_device_public_key("dev-chat")
        assert device.chat_enc_public_key == "CHATPUB"
        assert device.device_enc_public_key == "PUB"

    async def test_chat_enc_public_key_defaults_none(self, harness):
        await harness.manager.register_device("alice", _device_payload(device_id="dev-nochat"))
        device = await harness.manager.get_device_public_key("dev-nochat")
        assert device.chat_enc_public_key is None

    async def test_not_found_404(self, harness):
        with pytest.raises(HTTPException) as exc:
            await harness.manager.get_device_public_key("missing")
        assert exc.value.status_code == 404
        assert exc.value.detail == "Device not found"


class TestGetActiveDevicePublicKey:
    async def test_returns_active_and_skips_inactive(self, harness):
        await harness.manager.register_device("alice", _device_payload(device_id="dev-active"))
        await _seed_device(
            harness.sessionmaker,
            device_id="dev-inactive",
            username="alice",
            is_active=False,
        )
        device = await harness.manager.get_active_device_public_key("alice")
        assert device.device_id == "dev-active"
        assert device.is_active is True

    async def test_no_active_device_404(self, harness):
        # carol 은 디바이스가 없고, 비활성 디바이스만 있어도 404.
        await _seed_device(
            harness.sessionmaker,
            device_id="dev-c-inactive",
            username="carol",
            is_active=False,
        )
        with pytest.raises(HTTPException) as exc:
            await harness.manager.get_active_device_public_key("carol")
        assert exc.value.status_code == 404
        assert exc.value.detail == "Active device not found"
