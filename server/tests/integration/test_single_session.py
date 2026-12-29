"""단일 세션 정책 — 새 기기에서 로그인하면 이전 기기의 로그인이 끊긴다.

정책(2026-09-08): 한 계정은 한 기기에서만 로그인 상태를 유지한다. `/login/verify` 가
성공할 때마다 `users.session_epoch` 를 +1 하고 그 값을 새 토큰의 `ses` 클레임에 싣기
때문에, 앞서 발급된 토큰은 세대가 어긋나 401 이 된다.

401 의 detail 을 `session superseded` 로 따로 두는 이유는 앱이 만료("다시 로그인해
주세요")와 강제 로그아웃("다른 기기에서 로그인되어 로그아웃되었습니다")을 다른
문구로 보여 주기 때문이다 — 이 문자열은 앱(api/client.ts)과의 계약이라 여기서 못박는다.
"""

import os

import jwt

from binu_server.api.deps import SESSION_SUPERSEDED_DETAIL

from .test_auth_endpoints import login, register

_SECRET = os.environ["JWT_SECRET"]


def _claims(token: str) -> dict:
    return jwt.decode(token, _SECRET, algorithms=["HS256"])


async def test_second_login_invalidates_the_first_token(client):
    await register(client, "alice", "pw", "01000000001")
    first = await login(client, "alice")
    # 첫 토큰은 이 시점까지는 멀쩡하다.
    assert (await client.get("/friends", headers={"Authorization": f"Bearer {first}"})).status_code == 200

    second = await login(client, "alice")

    stale = await client.get("/friends", headers={"Authorization": f"Bearer {first}"})
    assert stale.status_code == 401
    assert stale.json() == {"detail": SESSION_SUPERSEDED_DETAIL}
    # 새 기기는 정상 동작한다 — 정책이 양쪽을 다 끊어 버리면 안 된다.
    assert (await client.get("/friends", headers={"Authorization": f"Bearer {second}"})).status_code == 200


async def test_each_login_advances_the_session_epoch(client):
    await register(client, "bobby", "pw", "01000000002")
    first = _claims(await login(client, "bobby"))["ses"]
    second = _claims(await login(client, "bobby"))["ses"]
    assert second == first + 1


async def test_register_token_works_without_an_explicit_login(client):
    # 가입 응답의 토큰은 세대 0 이고, 신설 컬럼 기본값도 0 이라 그대로 통과해야 한다.
    resp = await register(client, "carol", "pw", "01000000003")
    token = resp.json()["access_token"]
    assert _claims(token)["ses"] == 0
    assert (await client.get("/friends", headers={"Authorization": f"Bearer {token}"})).status_code == 200


async def test_legacy_token_without_ses_claim_still_works(client):
    """정책 도입 **전에** 발급된 토큰(클레임 없음)은 0 으로 읽어 통과시킨다.

    배포 순간 전 사용자가 한꺼번에 로그아웃되지 않게 하려는 의도다. 그 계정이 어디서든
    한 번 로그인하면 세대가 1 이 되어 옛 토큰은 그때 무효가 된다(아래에서 확인).
    """
    await register(client, "dave", "pw", "01000000004")
    legacy = jwt.encode({"sub": "dave"}, _SECRET, algorithm="HS256")
    assert (await client.get("/friends", headers={"Authorization": f"Bearer {legacy}"})).status_code == 200

    await login(client, "dave")
    after = await client.get("/friends", headers={"Authorization": f"Bearer {legacy}"})
    assert after.status_code == 401
    assert after.json() == {"detail": SESSION_SUPERSEDED_DETAIL}


async def test_epoch_is_per_account(client):
    """한 계정의 로그인이 **다른** 계정을 끊지 않는다."""
    await register(client, "erin", "pw", "01000000005")
    await register(client, "frank", "pw", "01000000006")
    erin = await login(client, "erin")
    await login(client, "frank")
    assert (await client.get("/friends", headers={"Authorization": f"Bearer {erin}"})).status_code == 200
