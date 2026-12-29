"""`GET /users/search` 배선 — 인증 · 입력 검증 · 속도 제한 · 응답 모양.

일치 규칙과 정렬은 tests/services/test_user_search.py 가 본다. 여기서는 HTTP 층만 고정한다:
  1. 토큰 없으면 401
  2. q 64자 초과 · limit 범위(1~30) 밖이면 422
  3. 10초에 20번을 넘기면 429 + Retry-After
  4. 응답은 배열이 아니라 `{items, truncated}` 객체
"""

from collections import OrderedDict

import pytest

from binu_server.api.deps import create_access_token
from binu_server.db import models
from binu_server.services import friends as friends_service


@pytest.fixture(autouse=True)
def _fresh_rate_limit(monkeypatch):
    """속도 제한 기록은 프로세스 전역이다 — 앞 테스트가 남긴 횟수가 뒤 테스트를 막지 않게."""
    monkeypatch.setattr(friends_service, "_user_search_hits", OrderedDict())


async def _seed(client) -> str:
    async with client.session_factory() as s:
        s.add_all(
            [
                models.User(username="searcher01", password="x", nickname="찾는 사람"),
                models.User(
                    username="target0001",
                    password="x",
                    nickname="찾을 사람",
                    handle="find_me",
                    phone="01000003101",
                    bio="안 보여야 하는 상태메시지",
                ),
            ]
        )
        await s.commit()
    return create_access_token("searcher01")


def _auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def test_requires_bearer_token(client):
    resp = await client.get("/users/search", params={"q": "find"})
    assert resp.status_code == 401


async def test_returns_items_object(client):
    token = await _seed(client)
    resp = await client.get("/users/search", params={"q": "@Find"}, headers=_auth(token))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["truncated"] is False
    assert body["items"] == [
        {
            "user_id": "target0001",
            "username": "target0001",
            "handle": "find_me",
            "nickname": "찾을 사람",
            "profile_image_url": None,
            "relation": "none",
            "is_online": False,
            # 2026-10-27 — 한 방향 추가 · 비공개 칸.
            "follow_relation": "none",
            "is_private": False,
        }
    ]


async def test_missing_query_is_empty_not_an_error(client):
    token = await _seed(client)
    resp = await client.get("/users/search", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"items": [], "truncated": False}


@pytest.mark.parametrize(
    "params",
    [
        {"q": "a" * 65},
        {"q": "find", "limit": 0},
        {"q": "find", "limit": 31},
        {"q": "find", "limit": "many"},
    ],
)
async def test_invalid_params_are_422(client, params):
    token = await _seed(client)
    resp = await client.get("/users/search", params=params, headers=_auth(token))
    assert resp.status_code == 422


async def test_rate_limited_after_twenty_searches(client):
    token = await _seed(client)
    for _ in range(20):
        resp = await client.get("/users/search", params={"q": "find"}, headers=_auth(token))
        assert resp.status_code == 200, resp.text
    resp = await client.get("/users/search", params={"q": "find"}, headers=_auth(token))
    assert resp.status_code == 429
    assert 1 <= int(resp.headers["retry-after"]) <= 10
