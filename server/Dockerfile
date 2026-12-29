# BINU Server — FastAPI 백엔드 컨테이너 이미지
# 빌드:  docker build -t binu-server .
# 실행:  docker run --env-file .env -p 5000:5000 binu-server
#
# 진입점은 binu_server:app (app factory). uv 로 uv.lock 기반 재현 가능한 설치.

FROM python:3.12-slim

# uv (빠른 파이썬 패키지 매니저) — 공식 정적 바이너리를 복사
COPY --from=ghcr.io/astral-sh/uv:0.5 /uv /uvx /bin/

# 런타임 시스템 라이브러리
#  - libpq5        : psycopg2-binary / asyncpg (PostgreSQL 클라이언트)
#  - libjpeg/zlib  : Pillow (프로필 이미지 crop·재인코딩 — services/profile.py)
RUN apt-get update && apt-get install -y --no-install-recommends \
        libpq5 \
        libjpeg62-turbo \
        zlib1g \
    && rm -rf /var/lib/apt/lists/*

# 왜 LibreOffice 스택이 없나 (2026-08-09):
# 예전 이미지에는 문서 미리보기(HWP/Word/Excel/PPT/PDF → PNG)용으로
# libreoffice-core/writer/calc/impress + default-jre-headless + fonts-noto-cjk +
# H2Orestart(.oxt) 레이어가 있었다(≈1GB). 이 레이어는 오직 `services/doc_conversion.py`
# 가 PATH 의 `soffice` 를 부르기 위한 것이었는데,
#   1) 그 모듈이 Phase 6 (2026-08-03) 에 코드베이스에서 삭제됐고,
#   2) 미리보기를 띄우던 legacy 스레드는 앱 킬스위치(NORMAL_E2EE_ENABLED=true)로
#      더 이상 렌더되지 않아 호출 경로 자체가 도달 불가다.
# 따라서 통째로 제거했다. `soffice`·JRE·CJK 폰트를 참조하는 코드는 서버에 없다
# (`grep -rn "soffice\|doc_conversion" binu_server` → 0건).

WORKDIR /app

# 파이썬 환경 설정
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH="/app/.venv/bin:$PATH"

# 1) 의존성 레이어 (소스보다 먼저 — 캐시 재사용 극대화)
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

# 2) 애플리케이션 소스
COPY . .

# 컨테이너 포트 (README / 구상도 기준 5000)
EXPOSE 5000

# ws-max-size 33554432 = 32MB (미디어 envelope 통과용, README §2 참고)
CMD ["uvicorn", "binu_server:app", \
     "--host", "0.0.0.0", \
     "--port", "5000", \
     "--ws-max-size", "33554432"]
