"""디바이스 등록·키 메서드 (ConnectionManager 에서 추출한 DevicesKeysMixin).

왜: 모놀리스 ConnectionManager 에서 디바이스/copresence 도메인 메서드를 떼어내
표면을 줄인다. 동작은 그대로 — 메서드 본문을 옮기기만 한다. ConnectionManager 가
이 Mixin 을 상속하므로 self.lock / self.module_off_users / self._assert_room_member
같은 공유 상태·헬퍼는 런타임에 그대로 해결된다(상속).

P2-CD Step 2 · put/get_per_sender_key (Option A K_A/K_B wrap) 은 폐기됐다.
K_author 는 peer 축으로 재설계 · 서버는 wrap 을 저장하지 않는다 (모듈 NVS 소유).

register_device 는 binu_server.api.deps 의 모듈 전역 BINU_ENFORCE_MODULE_BINDING 을
참조한다. 그 값은 런타임(및 특성화 테스트의 monkeypatch)으로 바뀌므로, 호출 시점에
지연 import 하여 현재 값을 읽는다 — 모듈 로드시 import 하면 순환 import + 패치 미반영
문제가 생긴다.
"""

import uuid

from fastapi import HTTPException
from sqlalchemy import and_, desc, select

from binu_server.db.models import Device, RoomMember, User
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.schemas import DeviceRegisterReq


class DevicesKeysMixin:
    async def _load_room_member(self, db, room_id: str, username: str) -> RoomMember:
        row = (
            await db.execute(
                select(RoomMember).where(
                    and_(RoomMember.room_id == room_id, RoomMember.username == username)
                )
            )
        ).scalar_one_or_none()
        if row is None:
            raise HTTPException(status_code=404, detail="room member not found")
        return row

    async def get_copresence_required(self, room_id: str, username: str) -> dict:
        """이 방에서 내 동시 접속 요구가 켜져 있는지.

        앱이 방에 들어올 때마다 읽는다 — 설정의 정본은 서버이고, 클라 스토어는
        재시작하면 비므로 헤더 버튼이 실제 상태와 어긋나면 안 된다("켠 줄 알았는데
        안 켜져 있는" 상태가 이 기능에서 가장 나쁘다).
        """
        async with get_db() as db:
            await self._assert_room_member(db, room_id, username)
            row = await self._load_room_member(db, room_id, username)
            required = bool(row.copresence_required)
        return {"room_id": room_id, "sender": username, "copresence_required": required}

    async def set_copresence_required(self, room_id: str, username: str, required: bool) -> dict:
        """이 방에서 내 메시지의 동시 접속 요구를 켜고 끈다 (자기 것만).

        남의 설정은 건드릴 수 없다 — 상대가 내 방어를 끄는 것을 막는다.

        토글 즉시 상대 화면에 반영한다. 켜는 순간 내가 그 방에 없으면 상대가 이미
        받아 둔 K_author 를 회수해야 하고(서버 게이트는 새 조회만 막는다), 끄는
        순간에는 반대로 다시 받아 갈 수 있어야 한다. 이 push 가 없으면 "껐는데도
        상대 화면은 계속 잠겨 있는" 상태가 방을 나갔다 들어올 때까지 남는다.
        """
        async with get_db() as db:
            await self._assert_room_member(db, room_id, username)
            row = await self._load_room_member(db, room_id, username)
            row.copresence_required = required
            await db.commit()

        if required:
            async with self.lock:
                present = room_id in self.active_rooms.get(username, set())
            if not present:
                await self._push_kauthor_presence(room_id, username, revoke=True)
        else:
            await self._push_kauthor_presence(room_id, username, revoke=False)
        return {"room_id": room_id, "sender": username, "copresence_required": required}

    async def register_device(self, username: str, payload: DeviceRegisterReq) -> Device:
        # BINU_ENFORCE_MODULE_BINDING 은 binu_server.api.deps 모듈 전역(런타임/테스트가
        # monkeypatch). 호출 시점에 지연 import 하여 현재 값을 읽는다(순환 import 방지).
        from binu_server.api.deps import BINU_ENFORCE_MODULE_BINDING

        # Phase 1 module-binding enforcement.
        # Fingerprint semantics here are deliberately scoped: it is the SHA-256
        # of whatever peer public key the app observed during BLE mutual auth
        # under the current implementation. Phase 2 firmware may redefine this
        # to a dedicated ModuleIdentity/DeviceEnc key — the column is ready but
        # the meaning will be re-pinned then.
        fingerprint = (payload.module_public_key_fingerprint or "").strip().lower() or None
        if fingerprint is None and BINU_ENFORCE_MODULE_BINDING == "strict":
            raise HTTPException(
                status_code=422,
                detail={
                    "error": "module_fingerprint_required",
                    "message": "Server is in strict binding mode; module_public_key_fingerprint is required.",
                },
            )
        if fingerprint is None:
            # Legacy acceptance path: record a visible warning so the bypass
            # channel is never silent. Phase 2 will flip the default to strict.
            print(
                f"[binding] legacy device-register accepted without fingerprint "
                f"(user={username}, device_id={payload.device_id}). "
                f"This path is allowed only while BINU_ENFORCE_MODULE_BINDING=legacy."
            )

        async with get_db() as db:
            if not (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none():
                raise HTTPException(status_code=404, detail="User not found")
            device_id = payload.device_id or str(uuid.uuid4())
            device = (
                await db.execute(select(Device).where(Device.device_id == device_id))
            ).scalar_one_or_none()

            if device and device.username != username:
                # Existing policy: a device_id cannot move across users.
                raise HTTPException(status_code=403, detail="Device belongs to another user")

            # Global fingerprint uniqueness check. Phase 1 guarantee: a
            # fingerprint observed on one (device_id, username) row cannot be
            # claimed by any other (device_id, username).
            if fingerprint is not None:
                conflicting = (
                    (
                        await db.execute(
                            select(Device).where(
                                Device.module_public_key_fingerprint == fingerprint
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                for other in conflicting:
                    if other.device_id != device_id or other.username != username:
                        raise HTTPException(
                            status_code=409,
                            detail={
                                "error": "module_already_bound",
                                "message": "This module is already bound to another device or user.",
                            },
                        )

            if device:
                # Existing device row for this user. Evaluate binding state.
                existing_fp = device.module_public_key_fingerprint
                if (
                    fingerprint is not None
                    and existing_fp is not None
                    and existing_fp != fingerprint
                ):
                    # Security: do NOT overwrite an existing binding with a different module.
                    # User must explicitly call DELETE /devices/binding first (e.g. after reflash).
                    raise HTTPException(
                        status_code=409,
                        detail={
                            "error": "module_binding_mismatch",
                            "message": "This phone is bound to a different module.",
                        },
                    )
                device.device_name = payload.device_name
                device.device_enc_public_key = payload.device_enc_public_key
                device.chat_enc_public_key = payload.chat_enc_public_key
                device.phone_binding_public_key = payload.phone_binding_public_key
                if fingerprint is not None:
                    if existing_fp is None:
                        # First-time binding on an existing device row.
                        device.module_public_key_fingerprint = fingerprint
                        device.bound_at = now_utc()
                    # module_id is display-only; refresh if the client supplied one.
                    if payload.module_id:
                        device.module_id = payload.module_id
                device.is_active = True
                device.updated_at = now_utc()
            else:
                device = Device(
                    device_id=device_id,
                    username=username,
                    device_name=payload.device_name,
                    device_enc_public_key=payload.device_enc_public_key,
                    chat_enc_public_key=payload.chat_enc_public_key,
                    phone_binding_public_key=payload.phone_binding_public_key,
                    module_id=payload.module_id if fingerprint is not None else None,
                    module_public_key_fingerprint=fingerprint,
                    bound_at=now_utc() if fingerprint is not None else None,
                    is_active=True,
                )
                db.add(device)
            await db.commit()
            await db.refresh(device)
            return device

    async def get_device_public_key(self, device_id: str) -> Device:
        async with get_db() as db:
            device = (
                await db.execute(select(Device).where(Device.device_id == device_id))
            ).scalar_one_or_none()
            if not device:
                raise HTTPException(status_code=404, detail="Device not found")
            return device

    async def get_active_device_public_key(self, username: str) -> Device:
        async with get_db() as db:
            # NOTE: `== True` 는 SQLAlchemy 컬럼 비교 관용구라 그대로 보존한다(동작 동일).
            active_filter = and_(
                Device.username == username,
                Device.is_active == True,  # noqa: E712
            )
            device = (
                (
                    await db.execute(
                        select(Device)
                        .where(active_filter)
                        .order_by(desc(Device.updated_at), desc(Device.created_at))
                    )
                )
                .scalars()
                .first()
            )
            if not device:
                raise HTTPException(status_code=404, detail="Active device not found")
            return device
