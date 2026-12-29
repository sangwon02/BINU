"""내 아바타 조합 라우터 (2026-11-11). 동작은 `services/pixel_recipes.py` 에 있다."""

from fastapi import APIRouter, Header

from binu_server.api.deps import get_current_username
from binu_server.api.routers.normal_devices import me_or_pc
from binu_server.schemas.pixel_recipes import PixelRecipePutReq, PixelRecipeQueryReq
from binu_server.services import pixel_recipes

router = APIRouter()


@router.put("/me/pixel-recipe")
async def put_my_pixel_recipe(
    body: PixelRecipePutReq, authorization: str | None = Header(default=None)
):
    """내 아바타 조합을 올린다. `{username, version, updated_at}` 를 돌려준다."""
    username = await get_current_username(authorization)
    return await pixel_recipes.put_recipe(username, body.recipe)


@router.post("/pixel-recipes/query")
async def query_pixel_recipes(
    body: PixelRecipeQueryReq, authorization: str | None = Header(default=None)
):
    """이 사람들의 아바타 조합. 올린 적 없거나 차단한 사이인 사람은 목록에서 빠진다."""
    viewer = await me_or_pc(authorization)
    return {"recipes": await pixel_recipes.query_recipes(viewer, body.usernames)}
