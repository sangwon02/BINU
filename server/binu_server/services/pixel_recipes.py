"""내 아바타 조합 보관 · 조회 (2026-11-11).

아바타는 각 앱 MMKV 에만 있어서 상대 앱은 아이디로 만든 기본 아바타를 그렸다. 이제 앱이 저장할 때
조합을 여기에 올리고(`put_recipe`), 상대 앱이 채팅 모션 · 콕 화면을 열 때 읽어 간다(`query_recipes`).

- 조합은 앱이 만든 JSON 그대로 보관한다. 서버는 크기만 본다 — 칸 검사는 읽는 앱이 한다.
- 같은 조합을 다시 올리면 `version` 을 올리지 않는다. 바뀌면 1 올린다.
- 읽기는 로그인한 누구나 된다. 다만 어느 쪽으로든 차단한 사이면 없는 것처럼 뺀다.
"""

from __future__ import annotations

import json
from typing import Any

from fastapi import HTTPException
from sqlalchemy import and_, or_, select, update
from sqlalchemy.exc import IntegrityError

from binu_server.db.models import UserBlock, UserPixelRecipe, now_utc
from binu_server.db.session import get_db

# 조합 JSON 의 상한. 옵션 조합만이면 200B 남짓, CO-SHOW 캐릭터 칸 데이터(`chibi`, 1~3KB)를 실으면
# 더 크다 (2026-11-12 4096 -> 8192).
RECIPE_MAX_BYTES = 8192


def _encode(recipe: dict[str, Any]) -> str:
    return json.dumps(recipe, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _row_out(row: UserPixelRecipe) -> dict[str, Any]:
    return {
        "username": row.username,
        "version": row.version,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


async def put_recipe(username: str, recipe: dict[str, Any]) -> dict[str, Any]:
    encoded = _encode(recipe)
    if len(encoded.encode("utf-8")) > RECIPE_MAX_BYTES:
        raise HTTPException(status_code=413, detail="recipe too large")
    # 바뀐 경우만 한 문장으로 고친다 — 동시에 두 번 올려도 version 이 두 번 오른다. 줄이 없으면 만들고,
    # 첫 INSERT 가 겹치면 한 번 더 돌아 UPDATE 로 맞춘다.
    for attempt in range(2):
        try:
            async with get_db() as db:
                await db.execute(
                    update(UserPixelRecipe)
                    .where(
                        UserPixelRecipe.username == username,
                        UserPixelRecipe.recipe_json != encoded,
                    )
                    .values(
                        recipe_json=encoded,
                        version=UserPixelRecipe.version + 1,
                        updated_at=now_utc(),
                    )
                    .execution_options(synchronize_session=False)
                )
                row = (
                    await db.execute(
                        select(UserPixelRecipe)
                        .where(UserPixelRecipe.username == username)
                        .execution_options(populate_existing=True)
                    )
                ).scalar_one_or_none()
                if row is None:
                    row = UserPixelRecipe(username=username, recipe_json=encoded, version=1)
                    db.add(row)
                    await db.flush()
                return _row_out(row)
        except IntegrityError:
            if attempt == 1:
                raise
    raise RuntimeError("unreachable")


async def query_recipes(viewer: str, usernames: list[str]) -> list[dict[str, Any]]:
    wanted = list(dict.fromkeys(u for u in usernames if u))
    if not wanted:
        return []
    async with get_db() as db:
        blocked_rows = await db.execute(
            select(UserBlock.blocker_username, UserBlock.blocked_username).where(
                or_(
                    and_(
                        UserBlock.blocker_username == viewer,
                        UserBlock.blocked_username.in_(wanted),
                    ),
                    and_(
                        UserBlock.blocked_username == viewer,
                        UserBlock.blocker_username.in_(wanted),
                    ),
                )
            )
        )
        hidden = {b if a == viewer else a for a, b in blocked_rows.all()}
        visible = [u for u in wanted if u not in hidden]
        if not visible:
            return []
        rows = (
            (await db.execute(select(UserPixelRecipe).where(UserPixelRecipe.username.in_(visible))))
            .scalars()
            .all()
        )
    out: list[dict[str, Any]] = []
    for row in rows:
        try:
            recipe = json.loads(row.recipe_json)
        except (TypeError, ValueError):
            continue
        if not isinstance(recipe, dict):
            continue
        out.append({**_row_out(row), "recipe": recipe})
    return out
