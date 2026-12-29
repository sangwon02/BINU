"""CO-SHOW 캐릭터 보관함 (2026-11-12).

CO-SHOW 부스(이벤트 서버)에서 관람객이 사진으로 픽셀 캐릭터를 만들고 자기 BINU `@handle` 을 적으면,
이벤트 서버가 그 캐릭터를 여기로 보낸다. 앱은 캐릭터 화면에서 받은 캐릭터를 보여 주고, 본인이 고르면
그 칸 데이터를 아바타 조합(`/me/pixel-recipe` 의 `chibi`)에 실어 올린다 — 고르기 전에는 아무것도
바뀌지 않는다. 그래서 남의 핸들을 적어도 그 사람 보관함에 하나 쌓일 뿐, 아바타는 못 바꾼다.

- 보내기는 서버끼리 나눈 키(`BINU_COSHOW_INGEST_KEY`)로만. 키가 없으면 이 기능은 꺼진다(503).
- 칸 데이터(치비 팩 v1)는 모양을 검사하고 아는 칸만 남겨 보관한다 — 앱이 그대로 칠한다.
- 한 사람에 최근 `KEEP_PER_USER` 개만 남긴다.
- 받은 순서대로 "Co-Show-1", "Co-Show-2" … 이름을 붙인다. 남아 있는 것 중 가장 큰 번호 + 1 이라
  지워도 앞 번호를 다시 쓰지 않는다(맨 마지막 것까지 다 지우면 1부터 다시 센다).
"""

from __future__ import annotations

import base64
import binascii
import hmac
import json
import os
import re
import secrets
from datetime import UTC
from typing import Any

from fastapi import HTTPException
from sqlalchemy import delete, func, select

from binu_server.db.models import User, UserCoshowCharacter
from binu_server.db.session import get_db

KEEP_PER_USER = 20
TITLE_PREFIX = "Co-Show-"
PACK_MAX_BYTES = 6 * 1024
PREVIEW_MAX_BYTES = 48 * 1024
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

# 앱 모션 엔진 칸 범위 (scene-frame.ts: 18x20 칸, 머리카락은 x 1..16, y 0..13)
_HAIR_X = range(-1, 19)
_HAIR_Y = range(-1, 20)


def ingest_key() -> str:
    return (os.getenv("BINU_COSHOW_INGEST_KEY") or "").strip()


def check_key(given: str | None) -> None:
    key = ingest_key()
    if not key:
        raise HTTPException(status_code=503, detail="coshow ingest disabled")
    if not given or not hmac.compare_digest(given.encode(), key.encode()):
        raise HTTPException(status_code=401, detail="bad coshow key")


def _color(value: Any) -> str:
    if not isinstance(value, str) or not _HEX.match(value):
        raise ValueError("color")
    return value.lower()


def _colors(value: Any, n: int) -> list[str]:
    if not isinstance(value, list) or len(value) != n:
        raise ValueError("colors")
    return [_color(c) for c in value]


def _cells(value: Any) -> list[list[Any]]:
    if not isinstance(value, list) or len(value) > 400:
        raise ValueError("cells")
    out = []
    for cell in value:
        if not isinstance(cell, list) or len(cell) != 3:
            raise ValueError("cell")
        x, y, c = cell
        if not isinstance(x, int) or not isinstance(y, int) or x not in _HAIR_X or y not in _HAIR_Y:
            raise ValueError("cell xy")
        out.append([x, y, _color(c)])
    return out


def clean_pack(pack: dict[str, Any]) -> dict[str, Any]:
    """치비 팩 v1 검사 → 아는 칸만 남긴 사본. 틀리면 422."""
    try:
        if pack.get("v") != 1:
            raise ValueError("version")
        torso = pack.get("torso")
        if not isinstance(torso, list) or len(torso) != 4:
            raise ValueError("torso")
        cleaned = {
            "v": 1,
            "skin": _color(pack.get("skin")),
            "hair": _color(pack.get("hair")),
            "hairFront": _cells(pack.get("hairFront")),
            "hairBack": _cells(pack.get("hairBack")),
            "torso": [_colors(row, 6) for row in torso],
            "sleeve": _colors(pack.get("sleeve"), 4),
            "leg": _colors(pack.get("leg"), 3),
            "shoe": _color(pack.get("shoe")),
        }
        if pack.get("eye") is not None:
            cleaned["eye"] = _color(pack.get("eye"))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"bad pack ({exc})") from None
    if len(_encode(cleaned).encode()) > PACK_MAX_BYTES:
        raise HTTPException(status_code=413, detail="pack too large")
    return cleaned


def clean_preview(preview: str | None) -> str | None:
    if not preview:
        return None
    try:
        raw = base64.b64decode(preview, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=422, detail="bad preview") from None
    if len(raw) > PREVIEW_MAX_BYTES or not raw.startswith(_PNG_MAGIC):
        raise HTTPException(status_code=422, detail="bad preview")
    return preview


def _encode(obj: dict[str, Any]) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def preview_grid(preview: str | None) -> dict[str, Any] | None:
    """미리보기 PNG → 앱이 칸 단위로 칠할 데이터 (안드로이드는 작은 그림을 늘리면 번진다).

    {"size": 128, "palette": ["#rrggbb", ...], "indices": base64(칸마다 1바이트, 0 = 투명,
    k = palette[k-1])}. 색이 255 개를 넘거나 정사각형이 아니면 None.
    """
    if not preview:
        return None
    try:
        from io import BytesIO

        from PIL import Image

        img = Image.open(BytesIO(base64.b64decode(preview))).convert("RGBA")
    except Exception:  # noqa: BLE001 — 망가진 미리보기는 그냥 뺀다
        return None
    w, h = img.size
    if w != h or w > 256:
        return None
    palette: dict[tuple[int, int, int], int] = {}
    out = bytearray()
    for r, g, b, a in img.getdata():
        if a < 128:
            out.append(0)
            continue
        k = palette.get((r, g, b))
        if k is None:
            if len(palette) >= 255:
                return None
            k = palette[(r, g, b)] = len(palette) + 1
        out.append(k)
    return {
        "size": w,
        "palette": [f"#{r:02x}{g:02x}{b:02x}" for r, g, b in palette],
        "indices": base64.b64encode(bytes(out)).decode(),
    }


def _out(row: UserCoshowCharacter) -> dict[str, Any]:
    created = row.created_at
    # sqlite 는 시간대를 잃는다 — UTC 로 저장했으니 붙여서 내보낸다(앱이 현지 시각으로 바꾼다)
    if created is not None and created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    return {
        "id": row.id,
        "pack": json.loads(row.pack_json),
        "preview_png": row.preview_png,
        "preview_grid": preview_grid(row.preview_png),
        "title": row.title,
        "created_at": created.isoformat() if created else None,
    }


async def ingest(handle: str, pack: dict[str, Any], preview: str | None) -> dict[str, Any]:
    cleaned = clean_pack(pack)
    preview = clean_preview(preview)
    wanted = handle.strip().lstrip("@").lower()
    if not wanted:
        raise HTTPException(status_code=404, detail="unknown handle")
    async with get_db() as db:
        user = (
            await db.execute(select(User).where(func.lower(User.handle) == wanted))
        ).scalar_one_or_none()
        if user is None:
            raise HTTPException(status_code=404, detail="unknown handle")
        titles = (
            (
                await db.execute(
                    select(UserCoshowCharacter.title).where(
                        UserCoshowCharacter.username == user.username
                    )
                )
            )
            .scalars()
            .all()
        )
        numbers = [
            int(t[len(TITLE_PREFIX) :])
            for t in titles
            if t and t.startswith(TITLE_PREFIX) and t[len(TITLE_PREFIX) :].isdigit()
        ]
        row = UserCoshowCharacter(
            id=secrets.token_hex(8),
            username=user.username,
            pack_json=_encode(cleaned),
            preview_png=preview,
            title=f"{TITLE_PREFIX}{max(numbers, default=0) + 1}",
        )
        db.add(row)
        await db.flush()
        # 최근 KEEP_PER_USER 개만 남긴다
        keep = (
            (
                await db.execute(
                    select(UserCoshowCharacter.id)
                    .where(UserCoshowCharacter.username == user.username)
                    .order_by(UserCoshowCharacter.created_at.desc(), UserCoshowCharacter.id.desc())
                    .limit(KEEP_PER_USER)
                )
            )
            .scalars()
            .all()
        )
        await db.execute(
            delete(UserCoshowCharacter).where(
                UserCoshowCharacter.username == user.username,
                UserCoshowCharacter.id.not_in(keep),
            )
        )
        return {
            "id": row.id,
            "title": row.title,
            "handle": user.handle,
            "nickname": user.nickname or "",
        }


async def list_mine(username: str) -> list[dict[str, Any]]:
    async with get_db() as db:
        rows = (
            (
                await db.execute(
                    select(UserCoshowCharacter)
                    .where(UserCoshowCharacter.username == username)
                    .order_by(UserCoshowCharacter.created_at.desc(), UserCoshowCharacter.id.desc())
                )
            )
            .scalars()
            .all()
        )
    return [_out(r) for r in rows]


async def delete_mine(username: str, character_id: str) -> None:
    async with get_db() as db:
        result = await db.execute(
            delete(UserCoshowCharacter).where(
                UserCoshowCharacter.username == username,
                UserCoshowCharacter.id == character_id,
            )
        )
        if not result.rowcount:
            raise HTTPException(status_code=404, detail="not found")
