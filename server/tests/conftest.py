"""Shared pytest fixtures for the BINU server characterization + unit suite.

The monolith (`serverPostgres.py`) creates a SQLAlchemy async engine at import
time via `database.py`, which only needs a *valid* URL — not a live database.
We set safe env defaults here so importing server modules never reaches a real
Postgres. Tests that exercise DB behaviour use an in-memory SQLite engine built
from the ORM metadata directly (see `sqlite_sessionmaker`).
"""

import os

import pytest

os.environ.setdefault("JWT_SECRET", "test-secret-do-not-use-in-prod")
os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://u:p@localhost/testdb")
# SMS 는 테스트에서 절대 실발송하지 않는다(mock). 실 크레딧이 .env 로 새지 않도록 강제.
os.environ.setdefault("SMS_MODE", "mock")
# 인증번호를 응답(dev_code)으로 돌려받아야 테스트가 로그인 2단계를 통과할 수 있다.
# 이 노출은 SMS_MODE 와 분리된 **명시적** 플래그다 — 배포 .env 에 이 줄이 없으면
# 인증번호는 절대 응답에 실리지 않는다(services/sms.py::expose_dev_code).
os.environ.setdefault("BINU_EXPOSE_DEV_SMS_CODE", "1")
# FCM 푸시도 마찬가지. 기존 send_rest_message 테스트는 소켓을 하나도 등록하지 않으므로
# 수신자 전원이 "오프라인" 으로 판정돼 푸시 경로를 탄다 — mock 이 아니면 Firebase 를 친다.
os.environ.setdefault("PUSH_MODE", "mock")
# bcrypt cost 를 최소로 낮춘다(C-1 배선 이후). 운영 기본 12 로는 register/login 을
# 도는 통합 테스트마다 수백 ms 가 붙는다. Fake 해셔로 갈아끼우지 않는 이유는
# **실제 bcrypt 경로**(해시 형식·verify·needs_rehash)를 그대로 돌리기 위해서다.
os.environ.setdefault("BCRYPT_ROUNDS", "4")
# API 문서(/openapi.json · /docs)는 BINU_ENV=development 에서만 열린다(main.py). 라우트 수 · openapi 를 보는
# 테스트가 있어 dev 와 같게 둔다. 이 값은 SMS 의 production 검사 말고는 쓰이지 않는다.
os.environ.setdefault("BINU_ENV", "development")
# 인증문자 하루 한도(기기 3 · 번호 3 · IP 20 — services/sms_daily_quota.py)는 테스트에서 넉넉히 둔다. 테스트
# 클라이언트는 모두 같은 IP 라, 사용자를 여럿 만드는 테스트가 한도에 걸려 엉뚱한 곳에서 실패한다. 한도 자체는
# tests/integration/test_sms_daily_quota.py 가 값을 직접 정해 확인한다.
for _name in ("SMS_DAILY_PER_DEVICE", "SMS_DAILY_PER_PHONE", "SMS_DAILY_PER_IP"):
    os.environ.setdefault(_name, "100000")


@pytest.fixture(autouse=True)
def _reset_sms_daily_quota():
    """인증문자 하루 한도 수는 프로세스 전역이라 테스트마다 비운다."""
    from binu_server.services.sms_daily_quota import sms_daily_quota

    sms_daily_quota.reset()
    yield
    sms_daily_quota.reset()
