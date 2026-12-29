"""P2-E · 비밀 그룹 K_author · Relay-Only 통합 테스트 (2026-08-04 · Step R1).

이전 · Step 2 (커밋 26c769e) · GroupAuthorKey 테이블 저장 방식 · 폐기 후 재작성.
서버는 · wrap 저장 없이 · recipient_ids 각각에게 · WSS push 만 · 한다.

`POST /groups/{gid}/author_key_relay`   · Alice → 참여자 fanout · WSS offered
`POST /groups/{gid}/author_key/revoke`  · Alice 자석 뗌 → 참여자 wipe broadcast
`POST /groups/{gid}/gkek_wrap`          · GKEK 배포 relay

서버 · 저장물 · 없음 · relay push · 목적지 수 · 응답 pushed 필드로 검증.
"""

from __future__ import annotations

import base64
import os

import pytest


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _make_wrap() -> bytes:
    """AES-GCM(K_author, GKEK) shape · nonce(12) + ct(32) + tag(16) = 60B."""
    return os.urandom(60)


def _fake_signature() -> bytes:
    """Ed25519 · 64B · 서버 · 검증 안 함 (relay-only) · 랜덤 · OK."""
    return os.urandom(64)


async def _register(client, username: str, phone: str) -> str:
    """SMS 인증 → 회원가입 → Bearer 토큰 (가입 응답에 토큰이 실려 온다)."""
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200
    reg = await client.post(
        "/register",
        json={"username": username, "password": "pw", "phone": phone},
    )
    assert reg.status_code == 200, reg.text
    body = reg.json()
    assert body["status"] == "CREATED", body
    # /login 은 이제 티켓만 주는 2단계라, 방금 SMS 를 끝낸 가입 응답의 토큰을 그대로 쓴다.
    return body["access_token"]


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


# ==========================================================================
# author_key_relay · fanout push · 저장 없음
# ==========================================================================


@pytest.mark.asyncio
async def test_author_key_relay_ok_no_recipients(client):
    """recipient_ids 빈 배열 · 200 · pushed=0."""
    token = await _register(client, "alice", "01000006001")
    group_id = "sg_a11ce00001"
    resp = await client.post(
        f"/groups/{group_id}/author_key_relay",
        json={
            "wrap_base64": _b64(_make_wrap()),
            "signature_base64": _b64(_fake_signature()),
            "recipient_ids": [],
        },
        headers=_headers(token),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "ok"
    assert body["pushed"] == 0


@pytest.mark.asyncio
async def test_author_key_relay_ok_with_recipients(client):
    """recipient_ids · 3명 · self 제외 · pushed=2."""
    token = await _register(client, "alice", "01000006002")
    group_id = "sg_a11ce00002"
    resp = await client.post(
        f"/groups/{group_id}/author_key_relay",
        json={
            "wrap_base64": _b64(_make_wrap()),
            "signature_base64": _b64(_fake_signature()),
            "recipient_ids": ["alice", "bob", "charlie"],
        },
        headers=_headers(token),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["pushed"] == 2  # alice(self) 제외 · bob · charlie 만


@pytest.mark.asyncio
async def test_author_key_relay_wrap_any_bytes_accepted(client):
    """서버는 wrap 형식 검증 안 함 (relay-only · opaque). 30B 도 · 통과."""
    token = await _register(client, "alice", "01000006003")
    resp = await client.post(
        "/groups/sg_a11ce00003/author_key_relay",
        json={
            "wrap_base64": _b64(os.urandom(30)),  # 60B 아니어도 · relay 는 OK
            "signature_base64": _b64(_fake_signature()),
            "recipient_ids": [],
        },
        headers=_headers(token),
    )
    assert resp.status_code == 200
    assert resp.json()["pushed"] == 0


@pytest.mark.asyncio
async def test_author_key_relay_no_identity_required(client):
    """NormalIdentity 등록 없이도 · relay 통과 (서버 서명 검증 안 함)."""
    token = await _register(client, "alice", "01000006004")
    # identity 미등록 상태
    resp = await client.post(
        "/groups/sg_a11ce00004/author_key_relay",
        json={
            "wrap_base64": _b64(_make_wrap()),
            "signature_base64": _b64(_fake_signature()),
            "recipient_ids": [],
        },
        headers=_headers(token),
    )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_author_key_relay_requires_auth(client):
    """JWT 없이는 401."""
    resp = await client.post(
        "/groups/sg_a11ce00099/author_key_relay",
        json={
            "wrap_base64": _b64(_make_wrap()),
            "signature_base64": _b64(_fake_signature()),
            "recipient_ids": [],
        },
    )
    assert resp.status_code == 401


# ==========================================================================
# author_key/revoke · relay only · 저장물 없음
# ==========================================================================


@pytest.mark.asyncio
async def test_revoke_relay_ok_with_recipients(client):
    """revoke · 저장 없이 · recipient_ids 에 push · pushed 카운트."""
    token = await _register(client, "alice", "01000006011")
    resp = await client.post(
        "/groups/sg_a11ce00011/author_key/revoke",
        json={"recipient_ids": ["alice", "bob", "charlie"]},
        headers=_headers(token),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["pushed"] == 2  # self 제외


@pytest.mark.asyncio
async def test_revoke_relay_ok_no_prior_state(client):
    """이전 · relay 없어도 · revoke · 200 (저장 안 하니 · 항상 · relay 시도 가능)."""
    token = await _register(client, "alice", "01000006012")
    resp = await client.post(
        "/groups/sg_a11ce00012/author_key/revoke",
        json={"recipient_ids": []},
        headers=_headers(token),
    )
    assert resp.status_code == 200
    assert resp.json()["pushed"] == 0


@pytest.mark.asyncio
async def test_revoke_relay_requires_auth(client):
    resp = await client.post(
        "/groups/sg_a11ce00013/author_key/revoke",
        json={"recipient_ids": []},
    )
    assert resp.status_code == 401


# ==========================================================================
# gkek_wrap · relay only (기존 유지)
# ==========================================================================


@pytest.mark.asyncio
async def test_gkek_wrap_relay_ok(client):
    """recipient != self · pushed=1."""
    token = await _register(client, "alice", "01000006021")
    resp = await client.post(
        "/groups/sg_a11ce00021/gkek_wrap",
        json={
            "recipient_id": "bob",
            "wrapped_gkek_base64": _b64(os.urandom(92)),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["pushed"] == 1


@pytest.mark.asyncio
async def test_gkek_wrap_relay_self_recipient_skipped(client):
    """recipient == self · pushed=0 (자기에게 · 안 보냄)."""
    token = await _register(client, "alice", "01000006022")
    resp = await client.post(
        "/groups/sg_a11ce00022/gkek_wrap",
        json={
            "recipient_id": "alice",
            "wrapped_gkek_base64": _b64(os.urandom(92)),
        },
        headers=_headers(token),
    )
    assert resp.status_code == 200
    assert resp.json()["pushed"] == 0


@pytest.mark.asyncio
async def test_gkek_wrap_requires_auth(client):
    resp = await client.post(
        "/groups/sg_a11ce00023/gkek_wrap",
        json={
            "recipient_id": "bob",
            "wrapped_gkek_base64": _b64(os.urandom(92)),
        },
    )
    assert resp.status_code == 401


# ==========================================================================
# 저장 확인 · 폐기된 endpoint 는 404
# ==========================================================================


@pytest.mark.asyncio
async def test_old_put_endpoint_gone(client):
    """이전 · PUT /author_key · 삭제 · 404 (POST /author_key_relay 로 대체)."""
    token = await _register(client, "alice", "01000006031")
    resp = await client.put(
        "/groups/sg_a11ce00031/author_key",
        json={
            "wrap_base64": _b64(_make_wrap()),
            "signature_base64": _b64(_fake_signature()),
            "recipient_ids": [],
        },
        headers=_headers(token),
    )
    assert resp.status_code in (404, 405)  # 라우터 삭제 · 405 Method Not Allowed 도 허용


@pytest.mark.asyncio
async def test_old_get_endpoint_gone(client):
    """이전 · GET /author_keys · 삭제 · 404 (저장 없으니 · fetch 없음)."""
    token = await _register(client, "alice", "01000006032")
    resp = await client.get(
        "/groups/sg_a11ce00032/author_keys",
        headers=_headers(token),
    )
    assert resp.status_code == 404
