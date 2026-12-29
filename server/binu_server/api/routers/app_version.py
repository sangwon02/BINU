"""인증 없이 읽는 앱 최신 · 최소 버전 (services/app_version.py)."""

from fastapi import APIRouter, Response

from binu_server.services.app_version import app_version

router = APIRouter()


@router.get("/app/version")
def get_app_version(response: Response) -> dict:
    # 파일을 고친 순간부터 보이게 — 중간 캐시가 옛 숫자를 들고 있지 않게 한다.
    response.headers["Cache-Control"] = "no-store"
    return app_version()
