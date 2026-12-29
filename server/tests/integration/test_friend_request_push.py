"""친구 요청 FCM 알림 (2026-10-23) — `POST /friends/requests` 배선.

QR 로 보낸 요청도 아이디로 보낸 요청과 같은 엔드포인트다. 예전에는 WS 이벤트만 나가서
앱이 꺼져 있으면 요청이 온 줄 몰랐다.

여기서 고정하는 계약:
  1. 새 요청 → 받는 사람에게 알림 1건 (보낸 사람 닉네임 · 요청 id)
  2. 상대 요청을 받아 친구가 확정되는 요청 → 새 요청이 아니라 알리지 않는다
  3. 이미 보낸 요청을 다시 보내도(멱등) 알림을 또 보내지 않는다
  (알림 실패가 요청을 깨뜨리지 않는 것은 tests/services/test_push.py 에서 본다)
"""

import asyncio

from binu_server.realtime.manager import manager as realtime_manager


class _Spy:
    def __init__(self):
        self.calls: list[dict] = []

    async def __call__(
        self,
        recipient_id: str,
        *,
        requester_label: str,
        request_id: str,
        follow_state: str = "pending",
    ) -> int:
        self.calls.append(
            {
                "to": recipient_id,
                "requester_label": requester_label,
                "request_id": request_id,
                "follow_state": follow_state,
            }
        )
        return 1


async def _settle() -> None:
    """요청이 fire-and-forget 으로 띄운 태스크가 끝나도록 이벤트 루프를 넘긴다."""
    for _ in range(5):
        await asyncio.sleep(0)


async def _verify_phone(client, phone: str) -> None:
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200, ver.text


async def _register(client, username: str, nickname: str, phone: str) -> None:
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={"username": username, "password": "pw", "nickname": nickname, "phone": phone},
    )
    assert resp.status_code == 200, resp.text


async def _login(client, username: str) -> str:
    start = await client.post("/login", json={"username": username, "password": "pw"})
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    assert req.status_code == 200, req.text
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    assert done.status_code == 200, done.text
    return done.json()["access_token"]


async def _request(client, token: str, target: str):
    return await client.post(
        "/friends/requests",
        json={"target_username": target},
        headers={"Authorization": f"Bearer {token}"},
    )


async def test_new_request_pushes_the_target(client, monkeypatch):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_friend_request", spy)
    await _register(client, "qrauser", "큐알 보내는 사람", "01000002101")
    await _register(client, "qrbuser", "받는 사람", "01000002102")
    token = await _login(client, "qrauser")

    resp = await _request(client, token, "qrbuser")
    assert resp.status_code == 200, resp.text
    await _settle()

    assert spy.calls == [
        {
            "to": "qrbuser",
            "requester_label": "큐알 보내는 사람",
            "request_id": "follow-qrauser-qrbuser",
            # 받는 사람이 공개 계정이라 바로 추가됐다 (2026-10-27).
            "follow_state": "following",
        }
    ]


async def test_request_that_confirms_a_friendship_is_not_pushed(client, monkeypatch):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_friend_request", spy)
    await _register(client, "qrcuser", "씨", "01000002103")
    await _register(client, "qrduser", "디", "01000002104")
    c_token = await _login(client, "qrcuser")
    d_token = await _login(client, "qrduser")

    assert (await _request(client, c_token, "qrduser")).status_code == 200
    await _settle()
    # d 가 c 에게 보내면 c 의 요청을 받아 친구가 된다 — c 에게는 '수락됨' 이지 새 요청이 아니다.
    assert (await _request(client, d_token, "qrcuser")).status_code == 200
    await _settle()

    assert [c["to"] for c in spy.calls] == ["qrduser"]


async def test_repeat_request_is_not_pushed_again(client, monkeypatch):
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_friend_request", spy)
    await _register(client, "qreuser", "이", "01000002105")
    await _register(client, "qrfuser", "에프", "01000002106")
    token = await _login(client, "qreuser")

    assert (await _request(client, token, "qrfuser")).status_code == 200
    assert (await _request(client, token, "qrfuser")).status_code == 200
    await _settle()

    assert [c["to"] for c in spy.calls] == ["qrfuser"]


async def test_request_to_a_private_account_is_pushed_as_a_pending_request(client, monkeypatch):
    """비공개 계정에는 승인 대기 요청으로 알린다 — 예전 "친구 요청" 문구 그대로 (2026-10-27)."""
    spy = _Spy()
    monkeypatch.setattr(realtime_manager, "push_friend_request", spy)
    await _register(client, "qrguser", "지", "01000002107")
    await _register(client, "qrhuser", "에이치", "01000002108")
    token = await _login(client, "qrguser")
    h_token = await _login(client, "qrhuser")
    resp = await client.patch(
        "/me/privacy", json={"is_private": True}, headers={"Authorization": f"Bearer {h_token}"}
    )
    assert resp.status_code == 200, resp.text

    resp = await _request(client, token, "qrhuser")
    assert resp.status_code == 200, resp.text
    await _settle()

    assert resp.json()["follow_state"] == "pending"
    assert [(c["to"], c["follow_state"]) for c in spy.calls] == [("qrhuser", "pending")]
