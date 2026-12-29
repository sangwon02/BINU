"""로그인 2단계 · ID 찾기 · 비밀번호 찾기 · username 정책의 HTTP 계약 테스트.

정책(2026-08): 로그인은 **항상** 전화번호 인증을 거친다. ``/login`` 은 자격만 확인해
불투명 티켓을 주고, ``/login/sms/request`` → ``/login/verify`` 를 통과해야 토큰이
나온다. 계정을 잃어버린 사용자를 위해 같은 SMS 인프라 위에 ID 찾기(번호 → 아이디)와
비밀번호 찾기(아이디+번호 → 재설정)를 얹었다.

여기서 핀 고정하는 것:
  - 1단계가 토큰을 주지 않는다는 사실(이게 깨지면 정책 자체가 무너진다)
  - 티켓·인증번호의 1회용 성질(재사용 404)
  - purpose 스코프 격리 — 로그인용 인증이 회원가입 게이트를 열지 못한다
  - 실패 응답 문구 — 앱의 한국어 매퍼가 substring 으로 매칭하므로 계약이다
  - 오입력 잠금(2026-10-29) — 목적별로 1시간에 5번. 잠기면 verify 429 'too many attempts',
    request 429 'resend available in {n}s'(구 앱이 이미 아는 문구), 다른 목적은 그대로

test_auth_endpoints.py 와 같은 SMS mock 하니스를 쓴다(dev_code 가 응답에 실려 온다).
"""

import pytest

from binu_server.api.deps import JWT_EXPIRE_MIN, verify_token
from binu_server.services import phone_verification as pv
from binu_server.services.phone_verification import store as phone_store

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


async def _verify_phone(client, phone: str) -> None:
    """회원가입용(purpose=register) 번호 인증을 마친다."""
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    ver = await client.post(
        "/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]}
    )
    assert ver.status_code == 200, ver.text


async def _register(client, username: str, phone: str, password: str = "pw") -> dict:
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={"username": username, "password": password, "nickname": username, "phone": phone},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "CREATED", body
    return body


async def _login(client, username: str, password: str = "pw") -> str:
    """로그인 3-콜 — 자격 확인 → 인증번호 발송 → 인증번호 확인 → 토큰."""
    start = await client.post("/login", json={"username": username, "password": password})
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    assert req.status_code == 200, req.text
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    assert done.status_code == 200, done.text
    return done.json()["access_token"]


class FakeClock:
    def __init__(self) -> None:
        self.t = 1_000_000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += seconds


@pytest.fixture
def clock(monkeypatch):
    """인증 스토어의 시계만 가짜로 바꾼다(쿨다운·1시간 창). 티켓은 실제 시계라 살아 있다."""
    fake = FakeClock()
    monkeypatch.setattr(phone_store, "_time", fake)
    return fake


@pytest.fixture
def default_caps(monkeypatch):
    """환경변수로 바뀌어 있어도 기본 정책(코드당 5회 · 구 목적 시간당 5회)으로 본다."""
    monkeypatch.setattr(pv, "MAX_ATTEMPTS", 5)
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 5)


def _wrong(code: str) -> str:
    """확실히 틀린 인증번호."""
    return "000000" if code != "000000" else "111111"


# --------------------------------------------------------------------------- #
# POST /login — 1단계
# --------------------------------------------------------------------------- #


async def test_login_step1_returns_ticket_and_masked_phone_without_token(client):
    await _register(client, "alice", "01012345678")
    resp = await client.post("/login", json={"username": "alice", "password": "pw"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "PHONE_VERIFICATION_REQUIRED"
    assert isinstance(body["ticket"], str) and body["ticket"]
    # 번호는 마스킹해서만 돌려준다 — 비밀번호만 아는 공격자에게 전체 번호를 주지 않는다.
    assert body["phone_masked"] == "010****5678"
    assert body["expires_in_sec"] == 300
    # 정책의 핵심: 1단계는 토큰을 주지 않는다.
    assert "access_token" not in body


async def test_login_step1_wrong_password_is_401(client):
    await _register(client, "alice", "01012345678")
    resp = await client.post("/login", json={"username": "alice", "password": "nope"})
    assert resp.status_code == 401
    assert resp.json() == {"detail": "invalid credentials"}


# --------------------------------------------------------------------------- #
# POST /login/sms/request, POST /login/verify — 2단계
# --------------------------------------------------------------------------- #


async def test_login_sms_request_without_valid_ticket_is_404(client):
    for ticket in ("", "made-up-ticket"):
        resp = await client.post("/login/sms/request", json={"ticket": ticket})
        assert resp.status_code == 404, resp.text
        assert resp.json() == {"detail": "invalid or expired ticket"}


async def test_login_verify_without_valid_ticket_is_404(client):
    for ticket in ("", "made-up-ticket"):
        resp = await client.post("/login/verify", json={"ticket": ticket, "code": "123456"})
        assert resp.status_code == 404, resp.text
        assert resp.json() == {"detail": "invalid or expired ticket"}


async def test_login_verify_wrong_code_then_right_code_then_ticket_is_dead(client):
    await _register(client, "alice", "01012345678")
    start = await client.post("/login", json={"username": "alice", "password": "pw"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]

    # 오타 한 번으로 티켓을 태우면 처음부터 다시 해야 한다 → 실패해도 티켓은 살아 있다.
    bad = await client.post("/login/verify", json={"ticket": ticket, "code": "000000"})
    assert bad.status_code == 400
    assert bad.json() == {"detail": "code mismatch"}

    ok = await client.post("/login/verify", json={"ticket": ticket, "code": code})
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["token_type"] == "bearer"
    assert isinstance(body["access_token"], str) and body["access_token"]
    # 로그인 토큰도 가입 · 갱신과 같은 수명(JWT_EXPIRE_MIN · 기본 30일)을 안내하고 그대로 발급한다.
    assert body["expires_in_minutes"] == JWT_EXPIRE_MIN
    claims = verify_token(body["access_token"])
    assert claims["exp"] - claims["iat"] == JWT_EXPIRE_MIN * 60

    # 성공한 티켓은 1회용 — 같은 티켓으로 토큰을 두 번 받을 수 없다.
    again = await client.post("/login/verify", json={"ticket": ticket, "code": code})
    assert again.status_code == 404
    assert again.json() == {"detail": "invalid or expired ticket"}


async def test_login_token_is_accepted_by_authenticated_endpoint(client):
    await _register(client, "alice", "01012345678")
    token = await _login(client, "alice")
    resp = await client.get("/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["username"] == "alice"


async def test_login_verification_does_not_open_register_gate(client):
    """purpose 격리 — 로그인용 인증이 회원가입 게이트를 통과시키면 안 된다."""
    await _register(client, "alice", "01012345678")
    start = await client.post("/login", json={"username": "alice", "password": "pw"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    code = req.json()["dev_code"]

    # 로그인용으로 발급된 코드를 회원가입 검증(purpose=register)에 들이밀어도 통하지 않는다.
    leaked = await client.post("/auth/sms/verify", json={"phone": "01012345678", "code": code})
    assert leaked.status_code == 404
    assert leaked.json() == {"detail": "no verification in progress"}

    # 로그인을 끝까지 통과해도 회원가입 게이트는 여전히 닫혀 있다.
    done = await client.post("/login/verify", json={"ticket": ticket, "code": code})
    assert done.status_code == 200, done.text
    resp = await client.post(
        "/register",
        json={"username": "mallory", "password": "pw", "phone": "01012345678"},
    )
    assert resp.status_code == 403
    assert resp.json() == {"detail": "phone not verified"}


# --------------------------------------------------------------------------- #
# ID 찾기
# --------------------------------------------------------------------------- #


async def test_find_id_unknown_phone_is_404(client):
    # 미가입 번호에 문자를 쏴봐야 사용자는 답을 못 얻고 크레딧만 나간다 → 발송 전에 끊는다.
    resp = await client.post("/auth/find-id/request", json={"phone": "01099999999"})
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no account for this phone"}


async def test_find_id_invalid_phone_is_400(client):
    resp = await client.post("/auth/find-id/request", json={"phone": "12345"})
    assert resp.status_code == 400
    assert resp.json() == {"detail": "invalid phone number"}


async def test_find_id_returns_username_and_handle(client):
    created = await _register(client, "alice", "01012345678")
    req = await client.post("/auth/find-id/request", json={"phone": "01012345678"})
    assert req.status_code == 200, req.text
    assert req.json()["status"] == "SENT"

    resp = await client.post(
        "/auth/find-id/verify",
        json={"phone": "01012345678", "code": req.json()["dev_code"]},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"username": "alice", "handle": created["handle"]}


async def test_find_id_wrong_code_is_400(client):
    await _register(client, "alice", "01012345678")
    req = await client.post("/auth/find-id/request", json={"phone": "01012345678"})
    assert req.status_code == 200, req.text
    resp = await client.post(
        "/auth/find-id/verify", json={"phone": "01012345678", "code": "000000"}
    )
    assert resp.status_code == 400
    assert resp.json() == {"detail": "code mismatch"}


async def test_find_id_verify_without_request_is_404(client):
    await _register(client, "alice", "01012345678")
    resp = await client.post(
        "/auth/find-id/verify", json={"phone": "01012345678", "code": "123456"}
    )
    assert resp.status_code == 404
    assert resp.json() == {"detail": "no verification in progress"}


# --------------------------------------------------------------------------- #
# 비밀번호 찾기
# --------------------------------------------------------------------------- #


async def test_reset_password_request_mismatched_account_is_404(client):
    """아이디와 번호가 같은 계정을 가리키지 않으면 어느 쪽이 틀렸는지 알려주지 않는다."""
    await _register(client, "alice", "01012345678")
    await _register(client, "bobby", "01012340000")

    wrong_phone = await client.post(
        "/auth/reset-password/request", json={"username": "alice", "phone": "01012340000"}
    )
    assert wrong_phone.status_code == 404
    assert wrong_phone.json() == {"detail": "no matching account"}

    unknown_user = await client.post(
        "/auth/reset-password/request", json={"username": "ghost", "phone": "01012345678"}
    )
    assert unknown_user.status_code == 404
    assert unknown_user.json() == {"detail": "no matching account"}


async def test_reset_password_full_flow_swaps_password(client):
    await _register(client, "alice", "01012345678", password="oldpw")

    req = await client.post(
        "/auth/reset-password/request", json={"username": "alice", "phone": "01012345678"}
    )
    assert req.status_code == 200, req.text
    verified = await client.post(
        "/auth/reset-password/verify",
        json={"username": "alice", "phone": "01012345678", "code": req.json()["dev_code"]},
    )
    assert verified.status_code == 200, verified.text
    reset_ticket = verified.json()["reset_ticket"]
    assert verified.json()["expires_in_sec"] == 300

    confirmed = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": reset_ticket, "new_password": "newpw"},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json() == {"status": "OK", "username": "alice"}

    # 새 비밀번호로는 로그인 2단계까지 통과하고, 옛 비밀번호는 1단계에서 막힌다.
    assert await _login(client, "alice", "newpw")
    stale = await client.post("/login", json={"username": "alice", "password": "oldpw"})
    assert stale.status_code == 401
    assert stale.json() == {"detail": "invalid credentials"}


async def test_reset_ticket_is_single_use(client):
    await _register(client, "alice", "01012345678", password="oldpw")
    req = await client.post(
        "/auth/reset-password/request", json={"username": "alice", "phone": "01012345678"}
    )
    verified = await client.post(
        "/auth/reset-password/verify",
        json={"username": "alice", "phone": "01012345678", "code": req.json()["dev_code"]},
    )
    reset_ticket = verified.json()["reset_ticket"]

    first = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": reset_ticket, "new_password": "newpw"},
    )
    assert first.status_code == 200, first.text

    second = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": reset_ticket, "new_password": "evennewer"},
    )
    assert second.status_code == 404
    assert second.json() == {"detail": "invalid or expired reset ticket"}


async def test_reset_password_confirm_rejects_unknown_ticket(client):
    resp = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": "made-up-ticket", "new_password": "newpw"},
    )
    assert resp.status_code == 404
    assert resp.json() == {"detail": "invalid or expired reset ticket"}


async def test_reset_password_confirm_rejects_blank_and_oversized_password(client):
    await _register(client, "alice", "01012345678", password="oldpw")
    req = await client.post(
        "/auth/reset-password/request", json={"username": "alice", "phone": "01012345678"}
    )
    verified = await client.post(
        "/auth/reset-password/verify",
        json={"username": "alice", "phone": "01012345678", "code": req.json()["dev_code"]},
    )
    reset_ticket = verified.json()["reset_ticket"]

    blank = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": reset_ticket, "new_password": "   "},
    )
    assert blank.status_code == 400
    assert blank.json() == {"detail": "password required"}

    # bcrypt 전환 대비 상한(utf-8 72바이트). 검증 실패는 티켓을 태우지 않는다.
    too_long = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": reset_ticket, "new_password": "x" * 73},
    )
    assert too_long.status_code == 400
    assert too_long.json() == {"detail": "password too long"}

    ok = await client.post(
        "/auth/reset-password/confirm",
        json={"reset_ticket": reset_ticket, "new_password": "newpw"},
    )
    assert ok.status_code == 200, ok.text


async def test_reset_password_verify_wrong_code_is_400(client):
    await _register(client, "alice", "01012345678")
    req = await client.post(
        "/auth/reset-password/request", json={"username": "alice", "phone": "01012345678"}
    )
    assert req.status_code == 200, req.text
    resp = await client.post(
        "/auth/reset-password/verify",
        json={"username": "alice", "phone": "01012345678", "code": "000000"},
    )
    assert resp.status_code == 400
    assert resp.json() == {"detail": "code mismatch"}


# --------------------------------------------------------------------------- #
# username(ID) 정책
# --------------------------------------------------------------------------- #


async def test_register_rejects_username_policy_violations(client):
    # 실패해도 계정이 생기지 않으므로 인증된 번호 하나를 세 번 재사용할 수 있다.
    await _verify_phone(client, "01012345678")
    cases = {
        "Alice": "아이디에 대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.",
        "bob": "아이디는 4자 이상이어야 합니다.",
        "a-b-c": "아이디는 영문 소문자/숫자/마침표/언더스코어만 사용할 수 있습니다.",
        "a" * 31: "아이디는 최대 30자입니다.",
    }
    for username, detail in cases.items():
        resp = await client.post(
            "/register",
            json={"username": username, "password": "pw", "phone": "01012345678"},
        )
        assert resp.status_code == 400, (username, resp.text)
        assert resp.json() == {"detail": detail}


async def test_register_accepts_dots_and_underscores(client):
    # handle 과 달리 username 에는 마침표 위치 규칙(시작/끝/연속)을 걸지 않는다.
    body = await _register(client, "a.b_1", "01012345678")
    assert body["status"] == "CREATED"


async def test_username_check_reports_policy_reason(client):
    resp = await client.get("/username/check", params={"username": "Alice"})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "available": False,
        "reason": "INVALID",
        "message": "아이디에 대문자는 사용할 수 없습니다. 영문 소문자만 허용됩니다.",
    }


async def test_username_check_distinguishes_empty_short_and_taken(client):
    await _register(client, "alice", "01012345678")
    assert (await client.get("/username/check", params={"username": ""})).json() == {
        "available": False,
        "reason": "EMPTY",
    }
    # 입력 중(타이핑 중)인 상태를 "잘못된 아이디" 로 몰아붙이지 않으려고 길이를 먼저 본다.
    assert (await client.get("/username/check", params={"username": "bob"})).json() == {
        "available": False,
        "reason": "TOO_SHORT",
    }
    assert (await client.get("/username/check", params={"username": "alice"})).json() == {
        "available": False,
        "reason": "TAKEN",
    }
    assert (await client.get("/username/check", params={"username": "alice2"})).json() == {
        "available": True
    }


# --------------------------------------------------------------------------- #
# canonical username · 비밀번호 길이 상한 — 가입/로그인 응답 계약
# --------------------------------------------------------------------------- #


async def test_login_verify_returns_canonical_username(client):
    """대소문자를 다르게 입력해 로그인해도 응답의 username 은 DB 저장값이다.

    앱은 이 값을 자기 아이덴티티(selfUsername · K_author self-check)로 쓴다. 서버는
    조회를 대소문자 무시로 하고 토큰 sub 에는 저장값을 쓰므로, 응답에 username 이
    없으면 앱이 "입력한 케이스" 로 세션을 굳혀 서버와 어긋난다.
    """
    await _register(client, "alice", "01012345678")
    start = await client.post("/login", json={"username": "ALICE", "password": "pw"})
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    assert done.status_code == 200, done.text
    assert done.json()["username"] == "alice"


async def test_register_returns_stored_username(client):
    body = await _register(client, "alice", "01012345678")
    assert body["username"] == "alice"


async def test_register_rejects_password_over_72_bytes(client):
    """가입과 재설정이 같은 상한을 쓴다.

    예전엔 /auth/reset-password/confirm 에만 상한이 있어서, 73바이트 비밀번호로
    가입은 되는데 같은 비밀번호로 재설정만 400 이 나는 비대칭이 있었다.
    """
    phone = "01012345678"
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={"username": "alice", "password": "a" * 73, "nickname": "alice", "phone": phone},
    )
    assert resp.status_code == 400, resp.text
    assert resp.json() == {"detail": "password too long"}


async def test_register_accepts_password_at_72_byte_limit(client):
    phone = "01012345678"
    await _verify_phone(client, phone)
    resp = await client.post(
        "/register",
        json={"username": "alice", "password": "a" * 72, "nickname": "alice", "phone": phone},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "CREATED"


# --------------------------------------------------------------------------- #
# 전화번호 로그인 (2026-08 전환)
# --------------------------------------------------------------------------- #


async def test_login_with_phone_issues_ticket(client):
    """식별자가 전화번호다. 아이디를 몰라도 로그인 1단계가 통과해야 한다."""
    await _register(client, "grace", "01000000031")
    resp = await client.post("/login", json={"phone": "01000000031", "password": "pw"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "PHONE_VERIFICATION_REQUIRED"
    assert body["ticket"]


async def test_login_with_phone_hides_whether_account_exists(client):
    """미가입 번호와 비밀번호 오류를 **같은 401** 로 합친다.

    문구가 갈리면 번호만 넣어 보며 가입 여부를 캐낼 수 있다(계정 열거).
    """
    await _register(client, "heidi", "01000000032")

    unknown = await client.post("/login", json={"phone": "01099998888", "password": "pw"})
    wrong_pw = await client.post("/login", json={"phone": "01000000032", "password": "nope"})

    assert unknown.status_code == 401
    assert wrong_pw.status_code == 401
    assert unknown.json() == wrong_pw.json()


async def test_login_still_accepts_username_for_old_apks(client):
    """구 APK 호환 — 한 릴리스만 남긴다."""
    await _register(client, "ivan", "01000000033")
    resp = await client.post("/login", json={"username": "ivan", "password": "pw"})
    assert resp.status_code == 200, resp.text


async def test_reset_password_needs_only_phone(client):
    """비밀번호를 잊은 사람에게 아이디부터 대라고 하지 않는다."""
    await _register(client, "judy", "01000000034")

    req = await client.post("/auth/reset-password/request", json={"phone": "01000000034"})
    assert req.status_code == 200, req.text

    ver = await client.post(
        "/auth/reset-password/verify",
        json={"phone": "01000000034", "code": req.json()["dev_code"]},
    )
    assert ver.status_code == 200, ver.text
    assert ver.json()["reset_ticket"]


async def test_reset_password_unknown_phone_is_404(client):
    resp = await client.post("/auth/reset-password/request", json={"phone": "01099997777"})
    assert resp.status_code == 404, resp.text


# --------------------------------------------------------------------------- #
# 오입력 잠금 — 목적별로 1시간에 5번 (2026-10-29)
# --------------------------------------------------------------------------- #


async def test_login_verify_locks_after_five_fails_across_codes(client, clock, default_caps):
    phone = "01000000061"
    await _register(client, "alice", phone)
    ticket = (await client.post("/login", json={"username": "alice", "password": "pw"})).json()[
        "ticket"
    ]

    async def _login_code() -> str:
        req = await client.post("/login/sms/request", json={"ticket": ticket})
        assert req.status_code == 200, req.text
        return req.json()["dev_code"]

    async def _login_verify(code: str):
        return await client.post("/login/verify", json={"ticket": ticket, "code": code})

    code = await _login_code()
    for _ in range(3):
        assert (await _login_verify(_wrong(code))).json() == {"detail": "code mismatch"}
    # 재발송해도 시도 횟수는 이어진다 — 누적 5번째에 잠긴다(이 코드로는 2번째).
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    code = await _login_code()
    assert (await _login_verify(_wrong(code))).json() == {"detail": "code mismatch"}
    reached = await _login_verify(_wrong(code))
    assert reached.status_code == 429
    assert reached.json() == {"detail": "too many attempts"}
    # 맞는 코드도 거절 — 토큰이 나오지 않는다.
    locked = await _login_verify(code)
    assert locked.status_code == 429
    assert locked.json() == {"detail": "too many attempts"}
    # 재발송도 잠금이 풀릴 때까지(첫 오입력 + 1시간) 막힌다.
    unlock_in = pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC
    refused = await client.post("/login/sms/request", json={"ticket": ticket})
    assert refused.status_code == 429
    assert refused.json() == {"detail": f"resend available in {unlock_in}s"}

    # 목적 격리 — 같은 번호의 ID 찾기는 그대로 된다.
    req = await client.post("/auth/find-id/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    found = await client.post(
        "/auth/find-id/verify", json={"phone": phone, "code": req.json()["dev_code"]}
    )
    assert found.status_code == 200, found.text

    # 풀리면 같은 티켓으로 로그인이 끝난다(실패해도 티켓은 살아 있다).
    clock.advance(unlock_in)
    done = await _login_verify(await _login_code())
    assert done.status_code == 200, done.text
    assert done.json()["access_token"]


async def test_find_id_verify_locks_after_five_fails(client, clock, default_caps):
    phone = "01000000062"
    await _register(client, "alice", phone)
    req = await client.post("/auth/find-id/request", json={"phone": phone})
    code = req.json()["dev_code"]
    for _ in range(4):
        resp = await client.post(
            "/auth/find-id/verify", json={"phone": phone, "code": _wrong(code)}
        )
        assert resp.json() == {"detail": "code mismatch"}
    fifth = await client.post("/auth/find-id/verify", json={"phone": phone, "code": _wrong(code)})
    assert fifth.status_code == 429
    assert fifth.json() == {"detail": "too many attempts"}

    clock.advance(pv.RESEND_COOLDOWN_SEC)
    refused = await client.post("/auth/find-id/request", json={"phone": phone})
    assert refused.status_code == 429
    unlock_in = pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC
    assert refused.json() == {"detail": f"resend available in {unlock_in}s"}
    # 맞는 코드를 알아도(남은 코드 없음) 잠금이 먼저다.
    locked = await client.post("/auth/find-id/verify", json={"phone": phone, "code": code})
    assert locked.status_code == 429
    assert locked.json() == {"detail": "too many attempts"}

    # 로그인은 따로 센다.
    assert await _login(client, "alice")


async def test_reset_password_verify_locks_after_five_fails(client, clock, default_caps):
    phone = "01000000063"
    await _register(client, "alice", phone)
    req = await client.post("/auth/reset-password/request", json={"phone": phone})
    code = req.json()["dev_code"]

    async def _reset_verify(code: str):
        return await client.post("/auth/reset-password/verify", json={"phone": phone, "code": code})

    for _ in range(3):
        assert (await _reset_verify(_wrong(code))).json() == {"detail": "code mismatch"}
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    code = (await client.post("/auth/reset-password/request", json={"phone": phone})).json()[
        "dev_code"
    ]
    assert (await _reset_verify(_wrong(code))).json() == {"detail": "code mismatch"}
    assert (await _reset_verify(_wrong(code))).json() == {"detail": "too many attempts"}
    # 맞는 코드로도 재설정 티켓이 나오지 않는다.
    locked = await _reset_verify(code)
    assert locked.status_code == 429
    assert locked.json() == {"detail": "too many attempts"}
    assert "reset_ticket" not in locked.json()
    refused = await client.post("/auth/reset-password/request", json={"phone": phone})
    assert refused.status_code == 429
    assert refused.json() == {
        "detail": f"resend available in {pv.THROTTLE_WINDOW_SEC - pv.RESEND_COOLDOWN_SEC}s"
    }

    # 비밀번호 찾기가 잠겨도 로그인은 잠기지 않는다(목적 격리).
    assert await _login(client, "alice")


async def test_login_resend_cooldown_survives_too_many(client, clock, monkeypatch):
    # 쿨다운만 본다 — 시간당 오입력 잠금은 넉넉히 둔다.
    monkeypatch.setattr(pv, "LEGACY_MAX_FAILS_PER_HOUR", 100)
    await _register(client, "alice", "01000000064")
    ticket = (await client.post("/login", json={"username": "alice", "password": "pw"})).json()[
        "ticket"
    ]
    code = (await client.post("/login/sms/request", json={"ticket": ticket})).json()["dev_code"]
    for _ in range(pv.MAX_ATTEMPTS):
        resp = await client.post("/login/verify", json={"ticket": ticket, "code": _wrong(code)})
    assert resp.json() == {"detail": "too many attempts"}
    # 예전엔 곧바로 새 코드가 나갔다.
    again = await client.post("/login/sms/request", json={"ticket": ticket})
    assert again.status_code == 429
    assert again.json() == {"detail": f"resend available in {pv.RESEND_COOLDOWN_SEC}s"}
    clock.advance(pv.RESEND_COOLDOWN_SEC)
    again = await client.post("/login/sms/request", json={"ticket": ticket})
    assert again.status_code == 200, again.text


async def test_back_to_back_logins_are_not_held_by_cooldown(client):
    # 성공하면 쿨다운이 풀린다 — 로그인 직후 다른 기기에서 다시 로그인해도 기다리지 않는다.
    await _register(client, "alice", "01000000065")
    first = await _login(client, "alice")
    second = await _login(client, "alice")
    assert first and second and first != second
