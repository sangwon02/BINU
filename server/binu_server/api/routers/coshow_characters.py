"""CO-SHOW 캐릭터 보관함 라우터 (2026-11-12). 동작은 `services/coshow_characters.py` 에 있다."""

from fastapi import APIRouter, Header

from binu_server.api.deps import get_current_username
from binu_server.schemas.coshow_characters import CoshowCharacterIngestReq
from binu_server.services import coshow_characters

router = APIRouter()


@router.post("/coshow/characters")
async def ingest_coshow_character(
    body: CoshowCharacterIngestReq, x_coshow_key: str | None = Header(default=None)
):
    """CO-SHOW 이벤트 서버 전용 — `@handle` 보관함에 캐릭터를 넣는다. 아바타는 바꾸지 않는다."""
    coshow_characters.check_key(x_coshow_key)
    return await coshow_characters.ingest(body.handle, body.pack, body.preview_png)


@router.get("/me/coshow-characters")
async def list_my_coshow_characters(authorization: str | None = Header(default=None)):
    """내 보관함 (최근 것부터)."""
    username = await get_current_username(authorization)
    return {"characters": await coshow_characters.list_mine(username)}


@router.delete("/me/coshow-characters/{character_id}")
async def delete_my_coshow_character(
    character_id: str, authorization: str | None = Header(default=None)
):
    username = await get_current_username(authorization)
    await coshow_characters.delete_mine(username, character_id)
    return {"ok": True}
