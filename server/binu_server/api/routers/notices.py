"""인증 없이 읽는 운영자 공지. 파일 편집만 지원하고 쓰기 API 는 제공하지 않는다."""

from fastapi import APIRouter, Response

from binu_server.schemas.notices import ActiveNoticesResponse
from binu_server.services.notices import active_notices

router = APIRouter()


@router.get("/notices/active", response_model=ActiveNoticesResponse)
def get_active_notices(response: Response) -> ActiveNoticesResponse:
    # 중간 캐시가 표시 기간이나 파일 수정을 가리지 않게 한다.
    response.headers["Cache-Control"] = "no-store"
    return active_notices()
