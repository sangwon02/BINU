# BINU Server (FastAPI)

하드웨어 모듈 기반 E2EE 메신저의 백엔드. FastAPI + WebSocket + PostgreSQL(asyncpg).
2.5k 줄 모놀리스를 FastAPI best-practice 패키지(`binu_server/`)로 분해했다 — `server/` 최상위에 `.py` 파일은 없다.

> 실행 순서는 루트 [`../README.md`](../README.md) 를 먼저 본다.

---

## 1. 구조 (`binu_server/` 패키지)

| 경로 | 역할 |
|---|---|
| `binu_server/__init__.py` | `app` 노출 (`uvicorn binu_server:app`) |
| `binu_server/main.py` | `create_app()` — lifespan(`init_db`/`close_db`) + 라우터 조립 |
| `binu_server/api/deps.py` | 토큰 발급/검증, `get_current_username`, 설정 플래그 |
| `binu_server/api/routers/` | 도메인별 APIRouter: `auth` · `sms_auth` · `devices_keys` · `friends` · `me` · `conversations` · `group_conversations` · `groups` · `messaging` · `media_uploads` · `ai_reports` · `push` · `ws` |
| `binu_server/api/routers/normal_e2ee/` | 정상채팅 Signal 계층: `identity` · `prekeys` · `messages` · `groups` · `delivery_tokens` · `media` · `kauthor` · `module_identity` |
| `binu_server/realtime/manager.py` | `ConnectionManager` (13개 도메인 Mixin 합성) + `manager` 인스턴스 |
| `binu_server/services/` | 도메인 Mixin: `auth` · `devices` · `friends` · `rooms` · `messaging` · `policy_keys` · `presence` · `profile` · `conversations` · `group_conversations` · `read_receipts` · `media_uploads` · `push` (+ 비Mixin 모듈 `sms` · `phone_verification` · `peer_kauthor` · `profile_validation` · `ai_reports`) |
| `binu_server/db/` | `session`(엔진/세션/`get_db`/`init_db`) · `models`(SQLModel ORM) · `normal_e2ee`(Signal 계층 테이블) · `schema_tools` |
| `binu_server/security/` | `PasswordHasher`(bcrypt) · `JwtTokenService`(fail-fast) · `SecurityProvider` |
| `binu_server/schemas/` | Pydantic 요청/응답 패키지 (`auth` · `sms` · `friends` · `conversations` · `group` · `messaging` · `media` · `push` · `profile` · `normal_e2ee` · `kauthor` · `devices` · `ai_reports`) |
| `binu_server/serialization.py` | 순수 직렬화 헬퍼 |
| `binu_server/helpers.py` | `_evt` / `extract_token` / `now_utc` 등 |

라우트 핸들러는 얇게 유지되고 모든 로직은 service/realtime 계층에 위임된다.

---

## 2. 설치 · 실행 (Python 3.12 + [uv](https://docs.astral.sh/uv/))

```bash
cd server
uv sync                                   # 가상환경 + 의존성
cp .env.example .env                      # 아래 §3 환경변수 설정
uv run uvicorn binu_server:app --host 0.0.0.0 --port 5000 --ws-max-size 33554432
```

- 진입점은 **`binu_server:app`** (app factory = `binu_server.main.create_app`).
- 헬스체크: `GET http://localhost:5000/health` → `200 {"status":"healthy","database":"connected"}`.
- **스키마 관리에 마이그레이션 툴이 없다(Alembic 미도입).** 부팅 시 `init_db()` 가
  `SQLModel.metadata.create_all` 로 **없는 테이블만** 만들고, 기존 테이블의 컬럼 변경은
  `binu_server/db/session.py` 에 손으로 쓴 DDL 블록(`_repair_legacy_schema` ·
  `_ensure_binu3_lite_v2_columns`)이 매 부팅마다 실행한다.
  **모델에 컬럼을 추가하면 그 블록에도 `ADD COLUMN IF NOT EXISTS` 를 손으로 넣어야 한다** —
  `create_all` 은 이미 있는 테이블을 건드리지 않아, 빼먹으면 로컬은 멀쩡하고 운영
  Postgres 에서만 `UndefinedColumn` 500 이 난다. 부팅 직후 `ensure_binu3_lite_v2_baseline()`
  이 정책 없는 방에 기본 `conversation_policies` 행을 채운다.

---

## 3. 환경변수 (`.env`)

| 변수 | 설명 |
|---|---|
| `DATABASE_URL` | PostgreSQL 비동기 URL. 예: `postgresql+asyncpg://USER:PASS@HOST:5432/DBNAME` |
| `JWT_SECRET` | JWT 서명 키. **기본값이 없어 미설정 시 부팅 거부**(C-2 fail-fast). 권장: `openssl rand -hex 32` |
| `JWT_ALGORITHM` | 기본 `HS256` |
| `JWT_EXPIRE_MIN` | 액세스 토큰 수명(분). 기본 `43200`(30일). 갱신(`POST /auth/refresh`) 경로를 짧은 수명으로 시험할 때만 쓴다 |
| `BINU_ENFORCE_MODULE_BINDING` | 모듈-폰 바인딩 강제 모드 (`legacy` / `enforce`) |
| `BINU_MEDIA_BACKEND` | `local`(기본) / `s3`. s3 면 `BINU_S3_BUCKET` · `BINU_S3_PREFIX` · `BINU_S3_LARGE_PREFIX` · `AWS_REGION` |
| `BINU_MEDIA_ROOT` | local 백엔드 저장 루트 (기본 `./var/media`) |
| `BINU_ENV` | `production` 이면 부팅 시 배포 설정을 검사하고 못 맞추면 **부팅 거부**(SMS_MODE=live + SOLAPI 자격증명 필수). `development` 일 때만 API 문서(`/docs` · `/redoc` · `/openapi.json`)가 열린다 |
| `SMS_MODE` | `mock`(기본, 로그만) / `live`. live 면 `SOLAPI_API_KEY` · `SOLAPI_API_SECRET` · `SOLAPI_SENDER` |
| `TWILIO_API_KEY_SID` · `TWILIO_API_KEY_SECRET` · `TWILIO_VERIFY_SERVICE_SID` | 미국(+1) 번호 인증 문자(Twilio Verify, live 일 때만). 셋 다 있어야 켜지고, 없으면 미국 번호는 400. 한국 번호는 늘 SOLAPI |
| `BINU_EXPOSE_DEV_SMS_CODE` | 🔴 **로컬 전용.** 인증번호를 HTTP 응답(`dev_code`)에 실어 보낸다. 배포에 넣으면 번호만 아는 사람이 문자 없이 계정을 탈취한다. 기본 꺼짐 — `SMS_MODE` 와 무관하게 동작한다 |
| `SMS_CODE_TTL_SEC` 외 | 인증코드 정책 — `SMS_VERIFIED_TTL_SEC` · `SMS_RESEND_COOLDOWN_SEC` · `SMS_MAX_ATTEMPTS` · 시간당 상한 `SMS_MAX_SENDS_PER_HOUR` · `SMS_MAX_FAILS_PER_HOUR`(휴대폰 로그인, 기본 5) · `SMS_LEGACY_MAX_FAILS_PER_HOUR`(구 경로, 기본 5) |
| `SMS_DAILY_PER_DEVICE` · `SMS_DAILY_PER_PHONE` · `SMS_DAILY_PER_IP` | 인증문자 하루 발송 한도 — 기기 · 받는 번호 · 접속 IP 마다(기본 3 · 3 · 20, 한국 시간 자정 초기화). 다 쓰면 429 |
| `PUSH_MODE` | FCM 원격 푸시. `mock`(기본) / `live`. live 면 `FIREBASE_SERVICE_ACCOUNT_JSON` 또는 `GOOGLE_APPLICATION_CREDENTIALS` |
| `BINU_PUBLIC_BASE_URL` | 이 서버의 공개 https 주소. 알림에 보낸 사람 프사를 싣는다. 비우면 프사 없이 나간다 |

전체 목록·기본값·주석은 [`.env.example`](.env.example) 이 정본이다.
`.env` 는 절대 커밋하지 않는다(`.gitignore` 확인).

---

## 4. 테스트 / 게이트

```bash
uv run pytest -q              # 특성화 + 단위 + 통합(in-memory sqlite + httpx ASGITransport)
bash scripts/gate.sh          # ruff + black + pytest (커밋 게이트)
```

부팅/임포트 스모크(재구조화 회귀 점검):

```bash
JWT_SECRET=x DATABASE_URL="postgresql+asyncpg://u:p@localhost/testdb" \
  uv run python -c "import binu_server as b; print(len(b.app.routes))"
```

기대 라우트 수는 여기에 적지 않는다 — `tests/integration/test_auth_endpoints.py` 의
`test_app_exposes_*_routes` 가 정본이고, 증감 이유가 그 테스트 주석에 누적돼 있다.

Docker 배포 시 [`docker-compose.yml`](docker-compose.yml)이 BINU API와
[`drm/`](drm/README.md)의 API·격리 렌더러·내부 게이트웨이를 함께 기동합니다.
앱은 BINU `/drm/*`에만 접속하며 DRM 포트는 호스트에 공개하지 않습니다.

---

## 5. API

### REST (주요)

| 메서드 · 경로 | 설명 |
|---|---|
| `POST /register` · `POST /login` (+ 2단계 SMS 로그인 · 아이디찾기 · 비번찾기) | 회원가입 / 로그인(JWT bearer 발급, `expires_in_minutes=43200`=30일 · `POST /auth/refresh` 로 같은 로그인을 30일씩 연장) |
| `POST /auth/sms/request` · `POST /auth/sms/verify` | 가입 게이트 휴대폰 본인인증 (SOLAPI) |
| `GET /health` | 헬스체크 |
| `POST /devices/register` · `DELETE /devices/binding` | 디바이스/모듈 키 등록 · 바인딩 해제 |
| `GET /keys/{device_id}` · `GET /keys/by-user/{username}` | 공개키 조회 |
| `GET /friends` · `GET /friends/requests` · `POST /friends/requests` · `.../accept` · `.../reject` | 친구 그래프 |
| `GET /me` · `PATCH /me/{handle,nickname,bio}` · `POST/DELETE /me/profile-image` | 프로필 |
| `GET /conversations` · `POST /conversations/direct` | 대화 목록 · DM 생성 |
| `GET/PUT /conversations/{room_id}/policy` | 대화 정책(사라지는 메시지 등) |
| `POST /conversations/group` · `.../members` · `.../invites` · `.../notice` 등 | 단톡방 관리 |
| `GET/PUT /conversations/{room_id}/copresence` · `GET/PUT /peers/{user}/copresence` | 동시 접속 요구 |
| `POST /groups/create` · `GET/PUT /groups/{id}/state` · `DELETE /groups/{id}` | 봉인 그룹(P2-B GroupState, blob 은 opaque) |
| `POST /groups/{id}/{master_key_dist,author_key_relay,author_key/revoke,gkek_wrap}` | 그룹 키 릴레이 |
| `GET /conversations/{room_id}/messages` · `GET /.../pending` | 메시지/대기 큐 조회 |
| `POST /messages` · `PATCH/DELETE /messages/{id}` · `POST /messages/{id}/read` | 메시지 송신/수정/삭제/읽음 |
| `POST /signals` | 모듈 on/off·heartbeat 등 시그널 |
| `POST /media/uploads` · `PUT/GET /media/uploads/{id}/content` · `.../complete` · `.../download-url` | 대용량 암호문 blob 업로드 |
| `POST /push/register` · `POST /push/unregister` | FCM 토큰 등록/해제 |
| `POST /ai/reports` | 라임이 제보 저장(쓰기 전용 · 사용자당 24시간 20건 · 본문 256KiB). 평문 대화가 들어 있다 |

정상채팅 Signal 계층(`normal_e2ee/`)은 별도 표면이다: `/identity/*` · `/prekeys/*` ·
`POST /messages/send` · `WS /messages/subscribe` · `/groups/sender_key_dist*` ·
`/delivery_tokens/*` · `/media/{upload_ticket,upload,download,blob}/*` ·
`/module_identity/*` · `WS /kauthor/relay`. 서버는 이 경로에서 봉투를 **opaque 하게 중계만** 한다.

인증이 필요한 엔드포인트는 `Authorization: Bearer <access_token>` 헤더를 요구한다.
전체 목록은 `/docs`(Swagger UI) 가 정본이다. `BINU_ENV=development` 일 때만 열린다.

비밀 대화(`se_` · `sg_e_` 방):

| 메서드 · 경로 | 설명 |
|---|---|
| `GET /me/account-secret/{version}` | 계정마다 고정된 32B 비밀값. 가입할 때 만들고, 방 키를 만드는 재료 중 하나다. 응답은 `no-store` |
| `POST /epoch/body/prekeys/{upload,inventory,reset}` · `POST /epoch/body/prekeys/{user}/claim` | 비밀 1:1 본문용 prekey |
| `POST/GET /epoch/messages` · `DELETE /epoch/messages/{receipt_id}` | 비밀 1:1 암호문 수신함. 받은 쪽이 확인(ACK)하면 암호문을 지운다 |
| `WS /epoch/relay` | 시간 구간 키(`K_epoch`) 요청 · 응답 실시간 중계. 저장하지 않는다 |

### WebSocket — `ws://localhost:5000/ws`

연결 시 `Authorization: Bearer <access_token>` 필요. 메시지는 `{"type": ...}` JSON.

| `type` | 용도 |
|---|---|
| `create_room` · `join` · `leave` | 방 생성/참여/퇴장 |
| `msg` · `room_dm` | 방 브로드캐스트 / 방 내 DM |
| `my_rooms` · `history` | 내 방 목록 / 히스토리 조회 |
| `room_active` · `room_inactive` | 비밀방 화면 진입/이탈 신호 |
| `module_off` · `module_heartbeat` | 자석 분리(키 차단) / 모듈 생존 신호 |
| `friend_follow` · `friend_unfollow` · `following_list` · `followers_list` | 친구 관계 |
| `get_online_friends` · `presence_friends_subscribe` · `presence_friends_unsubscribe` | 프레즌스 |

---

## 6. 데이터 모델 (주요 테이블)

`binu_server/db/models.py` (SQLModel ORM):

| 테이블 | 내용 |
|---|---|
| `users` | username(PK) · password · nickname · phone · handle · bio · profile_image_url |
| `rooms` · `room_members` · `room_invites` | 방 메타(최근 메시지 캐시 포함) · 멤버십/권한 · 초대 토큰 |
| `chat_logs` | 채팅 로그. 정상/비밀 경로는 서버 무저장으로 전환돼, 살아 있는 건 Phase 6 이전 legacy row 뿐 |
| `follows` | 친구(팔로우) 관계 |
| `devices` · `peer_kauthor_meta` | 디바이스/모듈 키 바인딩 · 1:1 K_author 메타 |
| `conversation_policies` · `read_receipts` | 대화 정책(사라지는 메시지 등) · 읽음 영수증 |
| `outbound_messages` · `media_uploads` · `push_tokens` · `groups` | 오프라인 전송 큐 · 대용량 blob 예약 · FCM 토큰 · 봉인 그룹 GroupState |

`binu_server/db/normal_e2ee.py` (정상채팅 Signal 계층):

| 테이블 | 내용 |
|---|---|
| `normal_identities` · `normal_module_identities` | Identity Key · 모듈 Identity |
| `normal_signed_prekeys` · `normal_one_time_prekeys` | Signed PreKey · OTP (atomic pop) |
| `normal_message_queue` · `normal_delivery_tokens` | 봉투 릴레이 큐 · 배달 토큰 |
| `normal_media_attachments` | 첨부 blob 메타 (본문은 봉투 안) |
| `ai_reports` | 라임이 제보 — 사용자가 직접 보낸 평문 대화 · 제안(없을 수 있다) · 판정  |

비밀 대화 테이블(`db/account_secrets.py` · `db/epoch_prekeys.py` · `db/epoch_messages.py`): `account_secrets` · `epoch_body_signed_prekeys` · `epoch_body_one_time_prekeys` · `epoch_body_prekey_recovery` · `epoch_messages`. 부팅할 때 없으면 만든다.

> 폐기된 테이블: `media_access_requests` · `secret_conversation_keys` · `per_sender_keys`
> (그리고 `users.friend_code` 컬럼). `init_db` 가 부팅 때 DROP 한다.

서버는 메시지를 **암호문으로만 저장**하며 평문(메시지/키)에 접근하지 못한다. 예외는 하나, 사용자가
라임이 제보 화면에서 직접 보낸 제보(`ai_reports`)다. 그 제보에 실린 대화는 평문으로 저장된다.
