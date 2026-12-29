"""공개 공지 파일을 매 요청 읽어 편집 내용과 표시 기간을 즉시 반영한다."""

import json
import logging
import os
from pathlib import Path

from pydantic import ValidationError

from binu_server.helpers import now_utc
from binu_server.schemas.notices import ActiveNoticesResponse, Notice

logger = logging.getLogger(__name__)
# 컨테이너에서는 /app/var 이며 운영·개발 Compose 의 media 영속 볼륨 안이다.
DEFAULT_NOTICE_FILE = Path(__file__).resolve().parents[2] / "var" / "notices.json"


def active_notices() -> ActiveNoticesResponse:
    now = now_utc()
    response = ActiveNoticesResponse(notices=[], server_time=now)
    path = Path(os.environ.get("BINU_NOTICE_FILE") or DEFAULT_NOTICE_FILE)
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return response
    except (OSError, ValueError, UnicodeError, RecursionError):
        # 예외 문자열에는 파일 내용이 섞일 수 있어 원인과 본문을 기록하지 않는다.
        logger.warning("운영자 공지 파일을 읽을 수 없어 빈 목록을 반환합니다")
        return response

    if not isinstance(document, dict) or not isinstance(document.get("notices"), list):
        logger.warning("운영자 공지 파일의 최상위 형식이 올바르지 않습니다")
        return response

    for index, entry in enumerate(document["notices"]):
        try:
            notice = Notice.model_validate(entry)
        except ValidationError:
            logger.warning("운영자 공지 항목을 건너뜁니다: 순번=%d", index)
            continue
        if notice.starts_at <= now and (notice.ends_at is None or now < notice.ends_at):
            response.notices.append(notice)

    response.notices.sort(key=lambda notice: notice.starts_at, reverse=True)
    return response
