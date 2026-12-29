# BINU

BLE 보안 모듈이 붙어 있을 때만 비밀 대화가 열리는 메신저입니다.
일반 채팅, 단체방, PC 연결, 비밀 대화를 지원합니다.

| 폴더 | 내용 |
|---|---|
| `app-rn/` | 휴대폰 앱 (Expo 56 · React Native) |
| `desktop/` | PC 앱 (Electron). `app-rn/src` 의 암호화 코드를 같이 씁니다 |
| `server/` | 서버 (FastAPI · PostgreSQL). 암호문만 중계합니다 |
| `firmware_optb/` | 모듈 펌웨어 (nRF52840 · Zephyr / NCS 3.2.4) |
| `security/` | 비밀 대화 암호화 설계서와 구현 기록 |
| `docs/` | 프로토콜 · BLE 명령 · 모듈 저장소 · 모듈 등록 문서 |

## 방 종류

| 방 | id | 암호화 |
|---|---|---|
| 비밀 1:1 | `se_…` | 모듈 키 + 방 비밀번호 + 서버 비밀값, 안쪽은 Signal |
| 비밀 단체방 | `sg_e_…` | 위와 같고 멤버마다 따로 잠금, 안쪽은 Sender Keys |
| 일반 대화 | 접두어 없음, 단체방은 `g_…` | Signal |

비밀방은 두 사람의 앱과 서버가 모두 이 코드로 만든 것이어야 열립니다.
코드에는 `sd_…` · `sg_…` 방을 여는 부분도 있습니다. 먼저 배포한 앱에서 만든 방을 열기 위한 호환 코드이고, 새로 만드는 방에는 쓰지 않습니다.

## 실행

Node 20 이상, Python 3.12 와 [uv](https://docs.astral.sh/uv/), Docker 가 필요합니다.

```bash
# 1. 서버
cd server
cp .env.example .env          # DATABASE_URL, JWT_SECRET 을 채웁니다
uv sync
uv run uvicorn binu_server:app --host 0.0.0.0 --port 8000 --ws-max-size 33554432

# 2. 휴대폰 앱
cd app-rn
npx -y npm@10 ci
cp .env.example .env          # EXPO_PUBLIC_SERVER_* 에 서버 주소를 적습니다
npx expo run:android          # BLE 때문에 실제 휴대폰이 필요합니다

# 3. PC 앱 (app-rn 을 먼저 설치)
cd desktop
npm ci
npm run build
BINU_PC_API_URL=http://localhost:8000 npm run app
```

내 컴퓨터에서만 시험할 때는 `server/.env` 에 `BINU_EXPOSE_DEV_SMS_CODE=1` 을 넣으면 문자 없이 가입할 수 있습니다. 밖에서 접속되는 서버에는 넣지 않습니다.

안드로이드 빌드에는 `app-rn/google-services.json`, iOS 빌드에는 `app-rn/GoogleService-Info.plist` 가 필요합니다.
Firebase 콘솔에서 받아 넣고, 저장소에는 올리지 않습니다.

펌웨어는 Windows PowerShell 에서 빌드합니다. PCB 에 구울 때는 `-Pcb` 가 꼭 필요합니다.

```powershell
cd firmware_optb
.\build.ps1 -Pcb
.\flash.ps1
```

`flash.ps1 -EraseAll` · `-Recover` 는 모듈 안의 키를 지웁니다. 지운 키로 잠근 대화는 다시 열 수 없습니다.

## 검사

```bash
cd app-rn && npm run typecheck && npm test
cd server && uv run ruff check . && uv run pytest -q
cd desktop && npm run typecheck && npm run build
python3 firmware_optb/tests/room_author/run.py
```
