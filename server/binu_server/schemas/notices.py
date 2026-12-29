"""운영자가 파일로 게시하는 공개 공지. 잘못된 항목은 서비스에서 개별 제외한다."""

from datetime import datetime
from typing import Annotated

from pydantic import (
    AwareDatetime,
    BaseModel,
    StrictStr,
    StringConstraints,
    field_validator,
    model_validator,
)


class Notice(BaseModel):
    id: Annotated[StrictStr, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
    title: Annotated[
        StrictStr, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
    ]
    body: Annotated[StrictStr, StringConstraints(min_length=1, max_length=20_000)]
    starts_at: AwareDatetime
    ends_at: AwareDatetime | None = None

    @field_validator("starts_at", "ends_at", mode="before")
    @classmethod
    def require_date_string(cls, value):
        # 숫자 타임스탬프나 시간대 없는 날짜를 운영자가 실수로 입력하지 않도록 한다.
        if value is not None and not isinstance(value, str):
            raise ValueError("날짜는 시간대가 포함된 문자열이어야 합니다")
        if value is not None:
            # 날짜 파서가 숫자 문자열을 유닉스 시각으로 받아들이는 것도 막는다.
            datetime.fromisoformat(value)
        return value

    @field_validator("id", "title", "body")
    @classmethod
    def require_utf8(cls, value: str) -> str:
        # JSON 이 허용하는 단독 서로게이트도 HTTP 응답 인코딩을 깨뜨릴 수 있다.
        try:
            value.encode("utf-8")
        except UnicodeError as exc:
            raise ValueError("문자열 인코딩이 올바르지 않습니다") from exc
        return value

    @model_validator(mode="after")
    def require_valid_window(self):
        if self.ends_at is not None and self.ends_at <= self.starts_at:
            raise ValueError("종료 시각은 시작 시각보다 늦어야 합니다")
        return self


class ActiveNoticesResponse(BaseModel):
    notices: list[Notice]
    server_time: AwareDatetime
