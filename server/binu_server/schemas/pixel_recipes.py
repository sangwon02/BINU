"""내 아바타 조합 (2026-11-11) — `/me/pixel-recipe` · `/pixel-recipes/query` 요청 body."""

from typing import Annotated, Any

from pydantic import BaseModel, Field, StringConstraints

# 한 번에 물을 수 있는 사람 수. 단톡 멤버 상한보다 넉넉하다.
PIXEL_RECIPE_QUERY_MAX = 100


class PixelRecipePutReq(BaseModel):
    """`PUT /me/pixel-recipe` — 내 아바타 조합을 올린다. 칸 이름 · 값은 앱이 정한다."""

    recipe: dict[str, Any]


class PixelRecipeQueryReq(BaseModel):
    """`POST /pixel-recipes/query` — 이 사람들의 아바타 조합을 묻는다."""

    usernames: list[
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    ] = Field(max_length=PIXEL_RECIPE_QUERY_MAX)
