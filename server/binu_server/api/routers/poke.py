"""콕 찌르기 라우터 (2026-11-11): /pokes*. 동작은 `services/poke.py` 에 있다."""

from fastapi import APIRouter, Header

from binu_server.api.deps import manager
from binu_server.api.routers.normal_devices import me_or_pc
from binu_server.schemas.poke import PokeMessagePayload, PokeReactPayload, PokeSendPayload

router = APIRouter()


@router.get("/pokes")
async def list_pokes(authorization: str | None = Header(default=None)):
    """받은 콕 · 보낸 콕 · 열린 콕 채팅."""
    return await manager.list_pokes(await me_or_pc(authorization))


@router.post("/pokes")
async def send_poke(body: PokeSendPayload, authorization: str | None = Header(default=None)):
    return await manager.send_poke(await me_or_pc(authorization), body)


@router.post("/pokes/{poke_id}/react")
async def react_poke(
    poke_id: str, body: PokeReactPayload, authorization: str | None = Header(default=None)
):
    return await manager.react_poke(await me_or_pc(authorization), poke_id, body)


@router.post("/pokes/{poke_id}/dismiss")
async def dismiss_poke(poke_id: str, authorization: str | None = Header(default=None)):
    return await manager.dismiss_poke(await me_or_pc(authorization), poke_id)


@router.get("/pokes/rooms/{room_id}")
async def get_poke_room(room_id: str, authorization: str | None = Header(default=None)):
    return await manager.get_poke_room(await me_or_pc(authorization), room_id)


@router.post("/pokes/rooms/{room_id}/messages")
async def post_poke_message(
    room_id: str, body: PokeMessagePayload, authorization: str | None = Header(default=None)
):
    return await manager.post_poke_message(await me_or_pc(authorization), room_id, body)


@router.post("/pokes/rooms/{room_id}/leave")
async def leave_poke_room(room_id: str, authorization: str | None = Header(default=None)):
    return await manager.leave_poke_room(await me_or_pc(authorization), room_id)
