"""HTTP-level characterization of the BINU monolith auth surface.

These tests PIN current behavior of the live ``serverPostgres`` ASGI app over
an in-memory sqlite database (see ``conftest.py``). They intentionally document
behavior as-is. (C-1 평문 저장은 해소됨 — 비밀번호는 bcrypt 해시로 저장된다.)
so a later refactor can be checked against a fixed baseline rather than a guess.

The "garbage tokens answered with HTTP 1008" smell that used to be pinned
here is gone: it was fixed on 2026-08-22 after it broke a real device. See
``test_friends_with_bad_token_is_401`` below.

회원가입은 이제 SMS 휴대폰 인증 게이트를 통과해야 한다(Issue #114): ``/register``
는 사전에 ``/auth/sms/verify`` 로 인증된 번호를 요구한다. 아래 헬퍼로 번호를 먼저
인증한 뒤 가입한다.

로그인도 **항상** 전화번호 인증을 거친다: ``/login`` 은 티켓만 주고, 토큰은
``/login/sms/request`` → ``/login/verify`` 를 통과해야 나온다. 그래서 아래 ``login``
헬퍼는 3-콜이다. 회복 경로(ID/비밀번호 찾기)의 상세 계약은
``test_auth_recovery.py`` 가 따로 덮는다.
"""

from sqlalchemy import select

from binu_server import app
from binu_server.api.deps import JWT_EXPIRE_MIN, verify_token
from binu_server.db import models
from binu_server.security.passwords import BcryptPasswordHasher

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


async def verify_phone(client, phone: str) -> None:
    """/auth/sms/request → /auth/sms/verify 로 번호를 인증 상태로 만든다(mock)."""
    req = await client.post("/auth/sms/request", json={"phone": phone})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]  # mock 모드에서만 노출
    ver = await client.post("/auth/sms/verify", json={"phone": phone, "code": code})
    assert ver.status_code == 200, ver.text


async def register(client, username: str, password: str, phone: str, nickname: str = ""):
    """번호를 인증한 뒤 회원가입 한다."""
    await verify_phone(client, phone)
    return await client.post(
        "/register",
        json={"username": username, "password": password, "nickname": nickname, "phone": phone},
    )


async def login(client, username: str, password: str = "pw") -> str:
    """이미 가입된 계정으로 로그인 → Bearer 토큰.

    /login 은 자격만 확인하고 티켓을 준다(정책: 로그인 시 항상 전화번호 인증).
    티켓으로 인증번호를 받아 /login/verify 까지 통과해야 토큰이 나온다.
    """
    start = await client.post("/login", json={"username": username, "password": password})
    assert start.status_code == 200, start.text
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    assert req.status_code == 200, req.text
    code = req.json()["dev_code"]  # mock 모드에서만 노출
    done = await client.post("/login/verify", json={"ticket": ticket, "code": code})
    assert done.status_code == 200, done.text
    return done.json()["access_token"]


# --------------------------------------------------------------------------- #
# App wiring
# --------------------------------------------------------------------------- #


def test_app_exposes_125_routes():
    # +1 (2026-08): GET /handle/check — @핸들 사전 중복확인(Bearer 필수).
    # 67 application routes (66 HTTP + 1 websocket) + 4 FastAPI defaults
    # (/openapi.json, /docs, /docs/oauth2-redirect, /redoc) + 1 /static mount == 72.
    # Merge of group-chat (Issue #17) into main, which carries:
    #   - SMS 본인인증 (Issue #114): /auth/sms/request, /auth/sms/verify
    #   - 미디어 파일 스토리지 (Issue #10): (폐기 · Phase 6 · 2026-08-03)
    #     POST /media · GET /media/{media_id} · POST /media/{message_id}/
    #     {request-access,approve,deny} · 5 라우터 · 삭제 (-5).
    #   - 그룹 단톡방 풀 패키지 (Issue #17): POST /conversations/group, GET
    #     /conversations/group/search, POST /conversations/join, GET/POST
    #     /conversations/{id}/members, DELETE /conversations/{id}/members/{user},
    #     PATCH /conversations/{id}/owner, POST/DELETE
    #     /conversations/{id}/admins{,/{user}}, PATCH
    #     /conversations/{id}/{notice,info,settings}, POST/GET
    #     /conversations/{id}/invites, DELETE /conversations/{id}/invites/{token}
    #   - 프로필 사진 StaticFiles 마운트 (/static).
    #   - FCM 푸시 (Issue #34): POST /push/register, POST /push/unregister. (+2 → 67)
    #   - 대용량 미디어 presigned 업로드 (비밀채팅 동영상): POST /media/uploads,
    #     PUT/GET /media/uploads/{id}/content, POST /media/uploads/{id}/complete,
    #     GET /media/uploads/{id}/download-url. (+5 → 72)
    #   - 비밀 단체채팅 MLS-lite (secret_group): POST /conversations/secret-group,
    #     GET /conversations/{id}/secret-group, GET .../keys, POST/DELETE
    #     .../members{,/{user}}, POST .../rekey, PUT .../sender-keys/{sender},
    #     POST .../messages, POST .../blast. (+9 → 81)
    #     GET .../messages 는 폐기 — 서버 무저장 규율 (docs/SECRET_GROUP_CHAT_ARCHITECTURE.md).
    #   - 동시 접속 요구(co-presence): PUT /conversations/{id}/copresence. (+1 → 82)
    #   - Phase 1 M8 정상채팅 Signal Protocol (PROTOCOL_SPEC §13):
    #     POST /identity/register, GET /identity/{user_id};
    #     POST /prekeys/upload, GET /prekeys/{user_id}, POST /prekeys/replenish,
    #     GET /prekeys/inventory;
    #     POST /messages/send, WS /messages/subscribe;
    #     POST /groups/sender_key_dist (P2-B 이후 SKDM 만 유지);
    #     POST /delivery_tokens/issue, POST /delivery_tokens/revoke;
    #     POST /media/upload_ticket, PUT /media/upload/{attachment_id},
    #     GET /media/download/{attachment_id}, GET /media/blob/{attachment_id},
    #     DELETE /media/{attachment_id}. (+16 → 97)
    #   - Phase 2 비밀채팅 K_author 배포 + Mutual Auth (BLE Wire Spec):
    #     POST /module_identity/register, GET /module_identity/{user_id};
    #     WS /kauthor/relay — 원거리 K_author 릴레이 (서버는 opaque 전달만). (+3 → 100)
    #   - 동시 접속 요구 조회: GET /conversations/{id}/copresence. PUT 만 있어서 앱이
    #     방에 들어올 때 현재 설정을 읽을 방법이 없었다(헤더 버튼이 서버와 어긋남). (+1 → 101)
    #   - UnknownGroup 자동 복구 · SKDM 재요청 relay (Fix B, 2026-08-02):
    #     POST /groups/{group_id}/sender_key_dist/request. 수신자가 로컬 Sender
    #     Chain 없이 그룹 메시지를 받았을 때 sender 에게 WS signal 을 push 하여
    #     새 SKDM 을 배포시킨다. Zero-knowledge · 서버는 봉투를 만들지 않는다. (+1 → 102)
    #   - P2-B 봉인 GroupState (2026-08-03): POST /groups/create,
    #     PUT /groups/{group_id}/state, GET /groups/{group_id}/state. 서버는 pinned
    #     Ed25519 pub 로 signature 검증만 · blob 은 opaque. 정상 · 비밀 그룹 공통.
    #     기존 POST /groups/invite · POST /groups/leave · GET /groups/{gid}/members
    #     4 라우터 · 폐기 (봉인 GroupState 로 이관). 순증 · +3 − 4 = -1 · 106.
    #     (+3 → 105 · POST /groups/create 는 옛/새 · 같은 path · 개수 안 변함) (-4 → 106)
    #   - P2-B Step 2 · POST /groups/{group_id}/master_key_dist · owner 가 초대
    #     시점에 · 새 멤버에게 · 그룹 마스터키 봉인 배포. (+1 → 107)
    #     (Phase 8 · 5 라우터 · 는 · revert 됨 · 06db807. 이 카운트는 · master_key_dist ·
    #     까지만 · 포함. signals · peer 축 · 재배선 · 은 · 라우트 · 개수 · 무변화 ·
    #     PostSignal · body · schema · 만 · 확장 · optional · peer_user_id.)
    # Phase 6 (2026-08-03) · 인라인 /media 라우터 5개 폐기 · 107 → 102.
    # P2-E 착수 (2026-08-03) · legacy secret_group_conversations 라우터 9개 폐기
    # (create · summary · keys · members · rekey · sender-keys · messages · blast ·
    # DELETE members). 비밀 그룹은 P2-B unified groups + K_author 재봉인으로 재설계.
    # 102 → 93.
    #
    # P2-E Step 2 (2026-08-03) · groups 라우터 4개 신설: 93 → 97.
    #
    # P2-E Step R1 (2026-08-04) · relay-only 전환:
    # - PUT /author_key · 삭제 (POST /author_key_relay 로 대체 · +0)
    # - GET /author_keys · 완전 삭제 (-1 · 저장 없어서 fetch 없음)
    # - POST /author_key/revoke · 유지 (저장 삭제 로직만 · relay push 로 변경)
    # - POST /gkek_wrap · 유지
    # 97 → 96 (GET 삭제 · PUT → POST · 수 변화 없음).
    #
    # peer 축 copresence (2026-08-06) · GET+PUT /peers/{peer_user_id}/copresence
    # 신설 · 96 → 98. P2-CD 에서 방 축을 410 으로 막으며 대체 경로를 만들지 않아,
    # 비밀 1:1 의 "내 메시지 잠금" 을 **켤 방법이 없었다** (서버 강제 로직은 살아
    # 있는데 문이 없는 상태). 방 축 410 라우트는 구클라 신호용으로 유지한다.
    #
    # 그룹 폭파 (2026-08-06) · DELETE /groups/{group_id} 신설 · 98 → 99.
    # 방장 서명(pinned_owner_pub_key)으로만 인가한다 — 서버는 방장이 누구인지
    # 모른다 (owner_id 는 봉인 blob 안). 참여자 폐기 지시는 기존 `room_blast`
    # 신호 릴레이가 맡고, 이 라우트는 group row 자체를 없애 오프라인 멤버의
    # 목록에서도 사라지게 하는 몫이다.
    #
    # 로그인/회원가입 정책 개편 (2026-08-05 · f93fcda 백포트): 로그인 2단계
    # POST /login/sms/request, POST /login/verify; ID 찾기 POST
    # /auth/find-id/{request,verify}; 비밀번호 찾기 POST
    # /auth/reset-password/{request,verify,confirm}. 99 → 106.
    #
    # 1:1 세션 재수립 요청 (2026-08-16): POST /messages/session_reset/request 신설.
    # 107 → 108. 수신자가 자기 Signal 세션을 잃으면 발신자는 그 사실을 알 방법이
    # 없어 ek_pub 없는 봉투를 계속 보내고 수신자는 전부 버린다(영구 단방향 불통).
    # 그룹 축의 sender_key_dist/request 와 같은 자가치유를 1:1 에 만든 것이다.
    #
    # 보낸 친구 요청 조회 (2026-08-18): GET /friends/requests/sent 신설. 108 -> 109.
    # `GET /friends/requests` 는 나를 향한 요청만 내려준다 — 내가 보낸 요청도 같은
    # Follow 테이블에 있는데 조회 경로가 없어서, 앱이 요청을 보내고 나면 누구에게
    # 보냈는지 확인할 방법이 없었다.
    #
    # 친구 삭제 (2026-08-20): DELETE /friends/{friend_id} 신설. 109 -> 110.
    # 양방향 Follow 를 함께 지운다 — 한쪽만 지우면 삭제한 사람이 곧바로 "받은 요청"
    # 으로 되살아난다(나를 팔로우하는데 내가 되걸지 않은 상태 = 받은 요청의 정의).
    # Stateless DRM relay: protect, open/close viewer, and re-upload per page.
    #
    # 앱 아이콘 숫자 (2026-10-20): POST /push/badge 신설. 114 -> 115.
    # 아이폰 편지 Live Activity (2026-10-23): POST /push/live-activity ·
    # POST /push/live-activity/sync. 115 -> 117.
    # (친구 교환 QR 의 /friends/exchange* 4개 · PATCH /me/equipped-item 은 develop 에만
    # 잠깐 있다가 2026-10-24 에 뺐다 — QR 은 친구 추가만 한다.)
    #
    # 토큰 갱신 (2026-10-27): POST /auth/refresh 신설. 117 -> 118. 수명 7일 토큰에 갱신
    # 경로가 없어 매일 쓰는 사람도 로그인 7일째에 로그아웃됐다(위젯을 누르면 튕긴다는 제보).
    # 아이디 검색 (2026-10-27): GET /users/search 신설. 118 -> 119. 두 PR 이 같은 날
    # 따로 숫자를 올려서, 합친 뒤에야 119 가 됐다.
    # 한 방향 추가 · 비공개 · 차단 (2026-10-27): DELETE /follows/{username} · POST /blocks ·
    # DELETE /blocks/{username} · GET /blocks · PATCH /me/privacy 신설. 119 -> 124.
    # 휴대폰 번호 + 인증번호 로그인·가입 (2026-10-27): POST /auth/phone/request ·
    # POST /auth/phone/verify · POST /auth/phone/signup 신설. 비밀번호 없이 번호 인증만으로
    # 로그인하고, 계정이 없으면 가입 티켓으로 이름만 받아 가입한다. 구 앱의 /login · /register 는
    # 그대로 둔다. 두 브랜치가 119 에서 따로 올려(124 · 122) 합친 뒤에 127 이 됐다.
    # '작성 중' 표시 (2026-10-30): POST /typing 신설. 127 -> 128. 저장 없는 실시간 릴레이다.
    # 주변 찾기 임시 코드 (2026-10-30): POST /nearby/code · POST /nearby/resolve 신설. 128 -> 130.
    # 아이폰이 광고에 username 을 다 못 실어 짧은 코드를 알린다(services/nearby_codes.py).
    # 연락처 친구 자동 추가 (2026-10-30): POST /friends/contacts/sync 신설. 130 -> 131.
    # 기기 안 AI 모델 파일 (2026-10-30): GET /ai/model · POST /ai/models ·
    # PUT|GET /ai/models/{id}/content · POST /ai/models/{id}/complete. 131 -> 136.
    # 서버는 파일만 보관 · 발급한다(모델을 돌리지 않는다).
    # 단톡 멤버 모듈 상태 (2026-11-02): GET /conversations/{id}/module-states 신설. 136 -> 137.
    # 라임이 제보 (2026-11-06): POST /ai/reports 신설. 137 -> 138.
    # 운영자 공지 (2026-11-10): GET /notices/active 신설. 138 -> 139.
    # 콕 찌르기 (2026-11-11): GET|POST /pokes · POST /pokes/{id}/react · POST /pokes/{id}/dismiss ·
    # GET /pokes/rooms/{id} · POST /pokes/rooms/{id}/messages · POST /pokes/rooms/{id}/leave
    # 신설. 139 -> 146. 메모리뿐인 1회성 방이다(services/poke.py).
    # 내 아바타 조합 (2026-11-11): PUT /me/pixel-recipe · POST /pixel-recipes/query 신설.
    # 146 -> 148. 상대 앱이 채팅 모션 · 콕 화면에 내 아바타를 그린다(services/pixel_recipes.py).
    # CO-SHOW 캐릭터 보관함 (2026-11-12): POST /coshow/characters · GET /me/coshow-characters ·
    # DELETE /me/coshow-characters/{id} 신설. 148 -> 151 (services/coshow_characters.py).
    # 지금 AI 모델 매니페스트 (2026-11-16): GET|POST /ai/model/current 신설. 151 -> 153.
    # B200 이 서명한 봉투를 올리고 앱이 직접 검증한다(services/ai_model_manifests.py).
    # PC 비누 연결 기기 (2026-11-24): PUT /v2/normal/devices/phone · GET /v2/normal/users/{id}/devices ·
    # POST /v2/normal/device-lists · GET /v2/normal/users/{id}/devices/{device}/prekeys 신설. 153 -> 157.
    # BINU_PC_ENABLED=1 이 아니면 전부 404 다(routers/normal_devices.py).
    # 같은 날 QR 연결 · PC 키: /pc/pairings(4) · /pc/links(3) · DELETE /pc/self ·
    # PUT /v2/normal/devices/self/keys · GET /v2/normal/devices/self/prekeys/inventory. 157 -> 167.
    # 같은 날 기기별 메시지함: POST /v2/normal/envelopes · WS /v2/normal/subscribe. 167 -> 169.
    # 일반 1:1 읽음 커서 (2026-11-27): GET /v2/normal/read-cursors. 169 -> 170.
    # 새 버전 안내 (2026-12-01): GET /app/version 신설. 170 -> 171.
    # 서버 파일(app_version.json)의 최신 · 최소 버전을 앱에 알려 준다(services/app_version.py).
    # 회원 탈퇴 · 사용자 신고 (2026-12-10): DELETE /me · POST /reports 신설. 171 -> 173.
    # PC 내 프로필 (2026-12-10): GET /pc/profile 신설. 173 -> 174.
    # 모듈 확인 (2026-12-11): POST /me/module-seen 신설. 174 -> 175.
    assert len(app.routes) == 184


# --------------------------------------------------------------------------- #
# GET /health
# --------------------------------------------------------------------------- #


async def test_health_ok(client):
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "healthy", "database": "connected"}


# --------------------------------------------------------------------------- #
# POST /register  (SMS-gated)
# --------------------------------------------------------------------------- #


async def test_register_creates_user(client):
    resp = await register(client, "alice", "pw123", "01000000001", nickname="Al")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "CREATED"
    # 가입 페이로드에 handle 을 안 보냈으므로 서버가 자동 생성한 user_xxxxxx 가 돌아온다.
    assert isinstance(body["handle"], str) and body["handle"].startswith("user_")
    # 방금 SMS 인증을 끝냈으므로 가입 응답이 토큰을 함께 준다 — 곧바로 재차 SMS 를
    # 요구하지 않는다(실발송 크레딧 낭비 방지).
    assert body["token_type"] == "bearer"
    assert isinstance(body["access_token"], str) and body["access_token"]
    # 안내 값과 실제 발급 수명이 같은 상수(JWT_EXPIRE_MIN · 기본 30일)를 따른다. 기본값
    # 자체는 test_token_refresh.py 가 env 없이 띄운 프로세스에서 못박는다.
    assert body["expires_in_minutes"] == JWT_EXPIRE_MIN
    claims = verify_token(body["access_token"])
    assert claims["exp"] - claims["iat"] == JWT_EXPIRE_MIN * 60


async def test_register_without_verified_phone_is_403(client):
    # 인증 안 한 번호로는 가입 불가 — SMS 게이트의 핵심.
    resp = await client.post(
        "/register",
        json={"username": "mallory", "password": "pw", "phone": "01000000099"},
    )
    assert resp.status_code == 403
    assert resp.json() == {"detail": "phone not verified"}


async def test_register_missing_phone_is_403(client):
    resp = await client.post("/register", json={"username": "nophone", "password": "pw"})
    assert resp.status_code == 403
    assert resp.json() == {"detail": "phone not verified"}


async def test_register_duplicate_username_returns_already(client):
    first = await register(client, "alice", "pw123", "01000000002")
    assert first.json()["status"] == "CREATED"
    # 같은 username, 다른(인증된) 번호로 재시도 → ALREADY (응답에 handle 없음).
    second = await register(client, "alice", "pw123", "01000000003")
    assert second.status_code == 200
    assert second.json() == {"status": "ALREADY"}


async def test_register_duplicate_phone_returns_409(client):
    # 한 번호 = 한 계정. 같은 번호로 다른 username 가입 시도 → 409.
    await register(client, "user_a", "pw", "01000000004")
    await verify_phone(client, "01000000004")
    resp = await client.post(
        "/register",
        json={"username": "user_b", "password": "pw", "phone": "01000000004"},
    )
    assert resp.status_code == 409
    assert resp.json() == {"detail": "phone already registered"}


async def test_register_without_username_autogenerates_one(client):
    """아이디를 안 보내면 서버가 만든다(2026-08 전환).

    로그인 식별자가 전화번호가 되면서 사용자가 아이디를 고를 이유가 없어졌다. 그래도
    축 자체는 남는다 — 비밀 1:1 방 id 와 모듈 NVS 슬롯 키가 이 값 위에 서 있다.
    """
    await verify_phone(client, "01000000021")
    resp = await client.post(
        "/register",
        json={"username": "", "password": "pw", "nickname": "n", "phone": "01000000021"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "CREATED"
    assert body["username"]
    # 핸들('user_' + 6자)과 접두를 나눠 둘이 섞이지 않게 한다.
    assert body["username"].startswith("u")
    assert body["username"] != body["handle"]


async def test_register_missing_password_is_422(client):
    # password is a required pydantic field on RegisterReq -> validation error
    # (pydantic runs before the phone gate, so no verification needed here).
    resp = await client.post("/register", json={"username": "bobby", "phone": "01000000006"})
    assert resp.status_code == 422
    body = resp.json()
    assert body["detail"][0]["type"] == "missing"
    assert body["detail"][0]["loc"] == ["body", "password"]


async def test_register_stores_password_as_bcrypt_hash(client):
    # C-1 해소: 평문은 DB 에 남지 않는다. DB 계층에서 직접 고정한다.
    await register(client, "carol", "s3cr3t!", "01000000007")
    async with client.session_factory() as db:
        user = (
            await db.execute(select(models.User).where(models.User.username == "carol"))
        ).scalar_one()
    assert user.password != "s3cr3t!"
    assert user.password.startswith("$2b$")
    # 해시는 평문을 되돌려주지 않지만, 맞는 비밀번호는 검증된다.
    assert BcryptPasswordHasher(rounds=4).verify("s3cr3t!", user.password)
    assert user.phone == "01000000007"


# --------------------------------------------------------------------------- #
# POST /login  (and register -> login round-trip)
# --------------------------------------------------------------------------- #


async def test_login_first_step_returns_phone_challenge(client):
    # 정책상 로그인 1단계는 토큰을 주지 않는다 — 자격이 맞았다는 사실만 담은 티켓과
    # "어느 번호로 보낼지" 를 사용자에게 확인시킬 마스킹 번호를 준다.
    await register(client, "dave", "pw", "01000000008")
    resp = await client.post("/login", json={"username": "dave", "password": "pw"})
    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"status", "ticket", "phone_masked", "expires_in_sec"}
    assert body["status"] == "PHONE_VERIFICATION_REQUIRED"
    assert isinstance(body["ticket"], str) and body["ticket"]
    assert body["phone_masked"] == "010****0008"
    assert body["expires_in_sec"] == 300


async def test_login_wrong_password_is_401(client):
    await register(client, "erin", "right", "01000000009")
    resp = await client.post("/login", json={"username": "erin", "password": "wrong"})
    assert resp.status_code == 401
    assert resp.json() == {"detail": "invalid credentials"}


async def test_login_unregistered_user_is_401(client):
    resp = await client.post("/login", json={"username": "ghost", "password": "x"})
    assert resp.status_code == 401
    assert resp.json() == {"detail": "not registered"}


async def test_login_empty_fields_is_400(client):
    resp = await client.post("/login", json={"username": "", "password": ""})
    assert resp.status_code == 400
    # 식별자가 전화번호로 바뀌면서 문구도 그 축을 따른다(구 아이디 축은 호환용으로만 남음).
    assert resp.json() == {"detail": "phone/password required"}


# --------------------------------------------------------------------------- #
# Authenticated call: GET /friends
# --------------------------------------------------------------------------- #


async def test_friends_with_valid_token_is_200_empty_list(client):
    await register(client, "frank", "pw", "01000000010")
    token = await login(client, "frank")

    resp = await client.get("/friends", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    # No mutual follows yet -> empty friend list.
    assert resp.json() == []


async def test_friends_without_token_is_401(client):
    resp = await client.get("/friends")
    assert resp.status_code == 401
    assert resp.json() == {"detail": "Bearer token required"}


async def test_friends_with_bad_token_is_401(client):
    """만료·위조 토큰은 401 이다 — 예전에 박제해 둔 1008 을 명시적으로 바꿈.

    ⚠️ 이 테스트는 1008 을 고정해 두고 "a refactor to 401 is a deliberate,
    visible change" 라고 적어 둥었다. 그 리팩토링을 지금 한다.

    1008 은 WebSocket close code 지 HTTP 상태가 아니다. 그래서 앱의
    `res.status === 401` 분기에 안 걸렸고, 토큰이 만료된 기기는 로그아웃도
    재로그인도 못 한 채 모든 요청이 조용히 실패했다 — 화면에는 "네트워크에
    연결되어 있지 않아요" 만 뜸다. Starlette 는 덤으로 `KeyError: 1008` 을
    던져 서버 로그까지 도배했다. (2026-08-22 실기기 재현)
    """
    resp = await client.get("/friends", headers={"Authorization": "Bearer not-a-real-token"})
    assert resp.status_code == 401
    assert resp.json() == {"detail": "Invalid token"}


async def test_login_verify_returns_display_name_and_handle(client):
    """`/login/verify` 는 표시명과 고유번호도 돌려준다.

    ⚠️ 회귀 방어: 응답에 username 만 있던 시절, 앱은 그 값을 표시명 자리에도 넣었다.
    아이디가 사용자가 정한 값일 때는 티가 안 났는데, 서버 생성값(u+12자)으로 바꾼 뒤로
    **친구 탭·설정·내 말풍선에 난수가 이름으로 떴다.** 가입은 자동 로그인을 하지 않으므로
    앱이 자기 표시명을 알게 되는 경로는 이 응답뿐이다.
    """
    await register(client, "grace", "pw", "01000000011", nickname="그레이스")

    start = await client.post("/login", json={"phone": "01000000011", "password": "pw"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )

    assert done.status_code == 200, done.text
    body = done.json()
    assert body["username"] == "grace"
    assert body["nickname"] == "그레이스"
    # 가입에서 handle 을 안 주면 서버가 만든다 — 어떤 값이든 실려 와야 한다.
    assert body["handle"]


async def test_login_verify_nickname_falls_back_to_username(client):
    """닉네임이 비면 아이디로 폴백한다 — 이름 자리가 비어 보이면 안 된다."""
    await register(client, "heidi", "pw", "01000000012")

    start = await client.post("/login", json={"phone": "01000000012", "password": "pw"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )

    assert done.json()["nickname"] == "heidi"
