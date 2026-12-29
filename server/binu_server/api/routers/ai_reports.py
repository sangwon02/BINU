"""ai_reports 라우터: 라임이 제안 제보 받기.

사용자가 직접 보낸 제보만 받는다. 쓰기 전용이다 — 평문 대화가 들어 있어 읽기 · 내보내기 라우트를 두지
않는다(``services/ai_reports.py``).
"""

import json
from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute

from binu_server.api.deps import get_current_username
from binu_server.schemas.ai_reports import AI_REPORT_MAX_BODY_BYTES, CreateAiReportPayload
from binu_server.services import ai_reports


class _BoundedRequest(Request):
    """본문을 ``AI_REPORT_MAX_BODY_BYTES`` 까지만 읽는 요청.

    FastAPI 는 본문을 읽어 검증한 뒤에야 인증을 본다. 상한이 없으면 로그인 없이 보낸 큰 JSON 이 메모리에 올라가
    파이썬 객체로 풀린다. ``Content-Length`` 가 넘으면 읽지 않고, 없으면(chunked) 읽으면서 센다.
    """

    async def body(self) -> bytes:
        if not hasattr(self, "_body"):
            declared = self.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > AI_REPORT_MAX_BODY_BYTES:
                raise HTTPException(status_code=413, detail="report is too large")
            chunks: list[bytes] = []
            size = 0
            async for chunk in self.stream():
                size += len(chunk)
                if size > AI_REPORT_MAX_BODY_BYTES:
                    raise HTTPException(status_code=413, detail="report is too large")
                chunks.append(chunk)
            self._body = b"".join(chunks)
        return self._body


class _NoEchoRoute(APIRoute):
    """거절한 값을 되돌려 주지 않는 422 — 어디가 왜 틀렸는지(type · loc · msg)만 답한다.

    FastAPI 기본 처리기는 거절한 값(``input``)을 응답에 싣는다. 필드가 빠졌으면 바디 전체다. 짝 잃은
    서러게이트(앱이 이모지 중간에서 자른 글자) · NaN 이 그 안에 있으면 응답을 만들지 못해 500 이 되고,
    uvicorn 이 남기는 연쇄 예외에 ``RequestValidationError`` 의 ``input``, 곧 평문 대화가 찍힌다.
    여기서 예외를 응답으로 바꾸므로 연쇄 예외가 생기지 않는다. json.dumps 는 ASCII 로 내보내 ``loc`` 에
    서러게이트가 있어도 실패하지 않는다. 본문 크기도 여기서 묶는다(``_BoundedRequest``).
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def no_echo_handler(request: Request) -> Response:
            try:
                return await handler(_BoundedRequest(request.scope, request.receive))
            except RequestValidationError as exc:
                errors = [
                    {key: error[key] for key in ("type", "loc", "msg")} for error in exc.errors()
                ]
                return Response(
                    json.dumps({"detail": errors}),
                    status_code=422,
                    media_type="application/json",
                )

        return no_echo_handler


router = APIRouter(route_class=_NoEchoRoute)


@router.post("/ai/reports", status_code=201)
async def create_ai_report(
    body: CreateAiReportPayload,
    authorization: str | None = Header(default=None),
):
    """제보 한 건 저장 → ``{id}``. 사용자당 최근 24시간 20건까지(넘으면 429), 본문 256KiB 까지(넘으면 413)."""
    username = await get_current_username(authorization)
    return await ai_reports.create_report(username, body)
