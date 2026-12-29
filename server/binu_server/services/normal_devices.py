"""PC 비누 · 계정별 연결 기기 목록.

"유효한 PC" 의 조건은 한 곳에서만 정한다 — 목록 · 번들 · (다음 단계의) 큐가 모두 이 함수를 쓴다.
  - 해제되지 않았고 만료되지 않았다
  - 승인 당시 로그인 세대 == 지금 계정의 세대 (다른 휴대폰 로그인 → 전부 무효)
  - 승인한 휴대폰 신원 키 == 지금 계정의 휴대폰 신원 키
  - 휴대폰이 지금 세대에서 신형(normal_md_v2)으로 등록돼 있다
"""

from __future__ import annotations

import hashlib
import json
from datetime import timedelta

from sqlalchemy import or_, select

from binu_server.db.models import User
from binu_server.db.normal_devices import PHONE_DEVICE_ID, NormalDevice
from binu_server.db.normal_e2ee import NormalIdentity
from binu_server.helpers import now_utc
from binu_server.security.pc_tokens import hash_secret, is_pc_token

MAX_PCS_PER_ACCOUNT = 3
# 기기 메시지함이 글을 들고 있는 동안(7일 + 정리 여유 1일) — 그 안에 끝난 PC 의 인증서는 아직 필요하다.
FORMER_PC_DAYS = 8


def _pc_entry(pc: NormalDevice) -> dict:
    return {
        "device_id": pc.device_id,
        "kind": "pc",
        "identity_pub_base64": pc.identity_pub_base64,
        "device_certificate": pc.device_certificate,
        "certificate_expires_ms": pc.certificate_expires_ms,
    }


async def load_device_list(db, user_id: str) -> dict | None:
    """계정의 기기 목록. 계정이 없으면 None.

    다른 사람에게도 보이는 정보라 PC 이름(label)은 넣지 않는다 — 이름은 본인용 `/pc/links` 에서만.
    """
    user = await db.get(User, user_id)
    if user is None:
        return None
    identity = await db.get(NormalIdentity, user_id)
    phone_identity = await phone_md2_identity(db, user)
    md2 = phone_identity is not None
    devices: list[dict] = []
    if identity is not None:
        devices.append(
            {
                "device_id": PHONE_DEVICE_ID,
                "kind": "phone",
                "identity_pub_base64": identity.identity_pub_base64,
            }
        )
    if md2:
        for pc in await active_pcs(db, user, phone_identity):
            devices.append(_pc_entry(pc))
    canonical = json.dumps({"md2": md2, "devices": devices}, sort_keys=True)
    return {
        "user_id": user_id,
        "normal_md_v2": md2,
        "device_set_etag": hashlib.sha256(canonical.encode()).hexdigest()[:32],
        "devices": devices,
    }


async def load_former_pcs(db, listed: dict) -> list[dict]:
    """얼마 전까지 유효했던 PC(해제 · 만료 · 다시 로그인). `listed` = 그 계정의 `load_device_list`.

    해제하기 전에 그 PC 가 보낸 글을 아직 못 받은 기기가 보낸 이를 확인하는 데만 쓴다. `devices` 와 섞지 않는다 —
    옛 앱도 그 목록의 기기로 새 글을 보낸다.
    """
    phone = next((d for d in listed["devices"] if d["device_id"] == PHONE_DEVICE_ID), None)
    if phone is None:
        return []
    since = now_utc() - timedelta(days=FORMER_PC_DAYS)
    rows = await db.execute(
        select(NormalDevice).where(
            NormalDevice.user_id == listed["user_id"],
            NormalDevice.kind == "pc",
            NormalDevice.device_id.not_in([d["device_id"] for d in listed["devices"]]),
            NormalDevice.approved_by_identity_base64 == phone["identity_pub_base64"],
            NormalDevice.expires_at > since,
            or_(NormalDevice.revoked_at.is_(None), NormalDevice.revoked_at > since),
        )
    )
    return [_pc_entry(pc) for pc in rows.scalars()]


async def phone_md2_identity(db, user: User) -> str | None:
    """휴대폰이 지금 세대에서 신형으로 등록돼 있으면 그 신원 키(base64), 아니면 None."""
    identity = await db.get(NormalIdentity, user.username)
    phone = await db.get(NormalDevice, (user.username, PHONE_DEVICE_ID))
    if identity is None or phone is None or phone.revoked_at is not None:
        return None
    if phone.bound_session_epoch != user.session_epoch:
        return None
    return identity.identity_pub_base64


async def resolve_pc_token(db, token: str) -> NormalDevice | None:
    """PC 토큰 → 유효한 PC 행. 해제 · 만료 · 다른 로그인 · 휴대폰 신원 변경이면 None."""
    if not is_pc_token(token):
        return None
    row = (
        await db.execute(select(NormalDevice).where(NormalDevice.token_hash == hash_secret(token)))
    ).scalar_one_or_none()
    if row is None or row.kind != "pc":
        return None
    user = await db.get(User, row.user_id)
    if user is None:
        return None
    phone_identity = await phone_md2_identity(db, user)
    if phone_identity is None:
        return None
    active = await active_pcs(db, user, phone_identity)
    return row if any(pc.device_id == row.device_id for pc in active) else None


async def active_pcs(db, user: User, phone_identity_b64: str) -> list[NormalDevice]:
    rows = await db.execute(
        select(NormalDevice)
        .where(
            NormalDevice.user_id == user.username,
            NormalDevice.kind == "pc",
            NormalDevice.revoked_at.is_(None),
            NormalDevice.expires_at > now_utc(),
            NormalDevice.bound_session_epoch == user.session_epoch,
            NormalDevice.approved_by_identity_base64 == phone_identity_b64,
        )
        .order_by(NormalDevice.created_at)
    )
    return list(rows.scalars().all())
