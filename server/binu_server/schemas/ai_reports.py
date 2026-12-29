"""라임이 제보 스키마 — POST /ai/reports.

모르는 최상위 필드는 다른 스키마처럼 무시한다(pydantic 기본값). 무시한 값은 저장되지 않으므로, 앱이
방 id · 상대 id 를 잘못 실어도 서버에 남지 않는다. 판정(``label``)은 JSON 그대로 저장하므로 무시하지 않고
계약(앱의 ``contract/agentplan.schema.json``)의 키 · enum · 슬롯 모양만 받는다. 앱의 ``checkPlan`` 처럼 필수
칸은 계약보다 느슨하다 — 앱은 이동만 있는 판정을 ``p`` 없이 보낸다.
"""

from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)

AI_REPORT_MAX_MESSAGES = 10
# 판정 슬롯 한 칸의 글자 수 — 계약의 maxLength 와 같다.
AI_REPORT_SLOT_MAX = 40
# 요청 본문 상한. 가장 큰 제보(글자마다 JSON 이스케이프 6바이트)가 약 130KB 다.
AI_REPORT_MAX_BODY_BYTES = 256 * 1024
# 시각(epoch ms) 상한 — 앱이 정확히 나타내는 가장 큰 정수. 범위 밖의 수는 학습 데이터 변환을 깬다.
AI_REPORT_MAX_EPOCH_MS = 2**53 - 1


def _storable(value: str) -> str:
    # Postgres 문자열에는 NUL 이 들어가지 못한다 — 그대로 두면 저장이 503 으로 실패한다.
    if "\x00" in value:
        raise ValueError("NUL is not allowed")
    # 짝 잃은 서러게이트 — 문자열 칸은 저장이 503 으로 실패하고, json 칸은 저장된 뒤 표 전체의
    # ``->>`` · ``::jsonb`` 를 깬다.
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("text is not valid unicode") from None
    return value


ReportText = Annotated[str, AfterValidator(_storable)]

_SlotText = Annotated[ReportText, Field(min_length=1, max_length=AI_REPORT_SLOT_MAX)]
_SlotSource = Annotated[str, Field(pattern=r"^(?:mem|m[0-9]+)$", max_length=AI_REPORT_SLOT_MAX)]
_Slot = tuple[_SlotText, _SlotSource]


class _Strict(BaseModel):
    """판정의 한 부분 — 모르는 키는 거절한다."""

    model_config = ConfigDict(extra="forbid")


class _ScheduleCall(_Strict):
    n: Literal["sch"]
    intent: Literal["cancel", "confirm", "propose", "reschedule"] = Field(alias="in")
    d: _Slot | None = None
    h: _Slot | None = None
    l: _Slot | None = None  # noqa: E741 — 계약의 키 이름이다.


class _App1Call(_Strict):
    n: Literal["app1"]
    tr: Literal["confirm", "context"]
    dst: _Slot


class _NoInterventionPlan(_Strict):
    i: Literal[0]
    r: Literal[
        "casual_chat",
        "no_place",
        "no_travel",
        "not_attending",
        "nothing_to_flag",
        "past_or_cancelled",
        "question_only",
        "quote_or_forward",
        "time_expression",
        "unsupported_language",
        "vague_plan",
    ]


class _InterventionPlan(_Strict):
    i: Literal[1]
    p: Literal["same", "new"] | None = None
    s: Literal["no_travel", "no_place", "not_attending"] | None = None
    t: list[_ScheduleCall | _App1Call] = Field(min_length=1, max_length=2)


_AGENT_PLAN = TypeAdapter(_NoInterventionPlan | _InterventionPlan)


class AiReportSuggestion(BaseModel):
    """제보한 라임이 제안 — 앱이 띄운 제안의 종류와 값."""

    kind: Literal["calendar", "conflict", "duplicate", "reschedule", "travel"]
    start_at: int | None = Field(default=None, ge=0, le=AI_REPORT_MAX_EPOCH_MS)
    place: ReportText | None = Field(default=None, max_length=200)
    destination: ReportText | None = Field(default=None, max_length=200)


class AiReportMessage(BaseModel):
    """최근 대화 한 줄. 누구인지는 나 · 상대로만 나눈다(이름 · id 를 받지 않는다)."""

    role: Literal["me", "peer"]
    text: ReportText = Field(min_length=1, max_length=2000)
    ts: int = Field(ge=0, le=AI_REPORT_MAX_EPOCH_MS)


class CreateAiReportPayload(BaseModel):
    """제보 한 건 — 오류 유형 · 상세 설명 · 제안 · 판단한 엔진 · 최근 대화(최대 10개)."""

    # `model_id` 는 pydantic 의 보호 이름공간(`model_`)과 겹친다 — 경고만 끈다.
    model_config = ConfigDict(protected_namespaces=())

    category: Literal[
        "not_a_plan",
        "not_confirmed",
        "wrong_date",
        "wrong_time",
        "wrong_place",
        "wrong_travel",
        # 라임이가 말하지 않은 경우.
        "missed_plan",
        "missed_change",
        "missed_travel",
        "other",
    ]
    detail: ReportText = Field(default="", max_length=1000)
    # 키는 꼭 있어야 한다 — null 은 라임이가 아무 말도 하지 않았다는 뜻이다. 기본값을 두지 않는다.
    suggestion: AiReportSuggestion | None
    engine: ReportText = Field(max_length=100)
    model_id: ReportText | None = Field(default=None, max_length=64)
    rules_version: ReportText | None = Field(default=None, max_length=20)
    label: dict[str, Any] | None = None
    app_version: ReportText | None = Field(default=None, max_length=32)
    messages: list[AiReportMessage] = Field(max_length=AI_REPORT_MAX_MESSAGES)

    @field_validator("label")
    @classmethod
    def _label_is_agent_plan(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        # 세부 오류는 버린다 — 모르는 키 이름이 loc 으로, 모르는 값이 msg 로 응답에 되돌아간다(평문일 수 있다).
        try:
            _AGENT_PLAN.validate_python(value)
        except ValidationError:
            raise ValueError("label is not an agent plan") from None
        return value
