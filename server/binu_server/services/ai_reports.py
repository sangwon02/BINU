"""라임이 제안 제보 — 사용자가 보낸 제보를 학습 데이터로 보관한다.

앱의 판단은 기기 안에서만 돌고 대화를 보내지 않는다. 서버에 오는 것은 사용자가 제보 화면에서 직접
보낸 제보뿐이다. 라임이가 말하지 않은 경우에는 사용자가 라임이를 눌러 보내므로 제안이 없다
(``suggestion`` null). 제보에는 E2EE 앱의 **평문 대화**가 들어 있으므로 아래를 지킨다.

  - 로그에 내용을 남기지 않는다 — 바디 · ``detail`` · ``messages`` 어느 것도. DB 오류 문구에도 바인딩된
    값이 실리므로 오류 종류만 남긴다.
  - 읽기 · 내보내기 라우트를 두지 않는다. 학습용 사본은 별도 스크립트로 서버
    DB 에서 읽기 전용으로 뜬다 — ``username`` 을 빼고, 저장소 밖에 둔다.
  - 보낸 사람이 탈퇴하면 함께 지운다(``services/account_deletion.py``). 보관 기한도, 제보 하나만 지우는
    길도 아직 없다.
  - 서버에 컬럼 암호화 도구가 없어 평문으로 저장한다.

한도는 사용자당 최근 24시간 20건이다. 재시작해도 이어지고 시간대를 타지 않도록 메모리 카운터
(``services/sms_daily_quota.py``) 대신 저장된 행을 센다.
"""

import logging
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError

from binu_server.db.models import AiReport, User, now_utc
from binu_server.db.session import get_db
from binu_server.schemas.ai_reports import CreateAiReportPayload

logger = logging.getLogger(__name__)

AI_REPORT_LIMIT = 20
AI_REPORT_WINDOW = timedelta(hours=24)


async def create_report(username: str, payload: CreateAiReportPayload) -> dict:
    """제보 한 건 저장 — 최근 24시간에 이미 20건이면 429, DB 오류면 503."""
    since = now_utc() - AI_REPORT_WINDOW
    try:
        async with get_db() as db:
            # 같은 사용자의 동시 요청을 한 줄로 세운다 — 세는 것과 넣는 것 사이가 벌어지면 한도를 넘는다.
            # FOR NO KEY UPDATE: 다른 표의 FK 확인(FOR KEY SHARE)은 막지 않는다. SQLite 는 무시한다.
            await db.execute(
                select(User.username)
                .where(User.username == username)
                .with_for_update(key_share=True)
            )
            recent = await db.scalar(
                select(func.count())
                .select_from(AiReport)
                .where(AiReport.username == username, AiReport.created_at > since)
            )
            if recent >= AI_REPORT_LIMIT:
                raise HTTPException(status_code=429, detail="too many reports")
            row = AiReport(
                username=username,
                category=payload.category,
                detail=payload.detail,
                suggestion=(
                    payload.suggestion.model_dump() if payload.suggestion is not None else None
                ),
                engine=payload.engine,
                model_id=payload.model_id,
                rules_version=payload.rules_version,
                label=payload.label,
                app_version=payload.app_version,
                messages=[message.model_dump() for message in payload.messages],
            )
            db.add(row)
            await db.flush()
            report_id = row.id
    except (SQLAlchemyError, OSError) as exc:
        # DB 오류 문구(str(exc))에는 바인딩된 값이 실린다 — 그대로 올리면 평문 대화가 uvicorn 추적 정보로
        # 서버 로그에 남는다. 오류 종류만 남기고 503 으로 답한다(`services/friends.py` 연락처 맞추기와 같다).
        # exc_info 를 붙이지 않는다 — 추적 정보에도 같은 문구가 실린다. OSError 는 DB 연결 실패다
        # (asyncpg 는 SQLAlchemy 오류로 감싸지 않고 그대로 던진다).
        logger.warning("ai report store failed user=%s error=%s", username, type(exc).__name__)
        raise HTTPException(status_code=503, detail="report store unavailable") from None
    return {"id": report_id}
