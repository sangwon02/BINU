"""HTTP-level tests for the Lime report path (``POST /ai/reports``).

제보에는 평문 대화가 들어 있다 — 저장 · 검증 · 한도뿐 아니라 내용이 로그에 남지 않는지, 계정을 지우면
함께 지워지는지까지 여기서 본다.

여기서는 ``users`` 행을 직접 지운다(탈퇴는 ``test_account_deletion.py``). SQLite 는 외래키를 기본으로 무시하므로
이 파일에서는 켜 둔다(``tests/services/test_rooms.py`` 와 같다). 그래야 CASCADE 가 실제로 돈다.
"""

import json
import logging
from datetime import timedelta

import pytest
import pytest_asyncio
from sqlalchemy import Select, delete, event, func, select, text, update
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import CreateTable

import binu_server.services.ai_reports as ai_reports_service
from binu_server.db import models
from binu_server.db.models import AiReport, User, now_utc
from binu_server.schemas.ai_reports import AI_REPORT_MAX_BODY_BYTES

MARKER = "REPORT-TEXT-MARKER-7f3a"
PLAN = {
    "i": 1,
    "p": "same",
    "t": [
        {
            "n": "sch",
            "in": "confirm",
            "d": ["내일", "mem"],
            "h": ["3시", "m12"],
            "l": ["강남역", "mem"],
        },
    ],
}


@pytest_asyncio.fixture
async def session_factory():
    """통합 테스트 기본 fixture 와 같은 인메모리 SQLite — 외래키만 켠다."""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_fk(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()

    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)
    factory = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
    )
    try:
        yield factory
    finally:
        await engine.dispose()


async def _account(client, username, phone):
    req = await client.post("/auth/sms/request", json={"phone": phone})
    await client.post("/auth/sms/verify", json={"phone": phone, "code": req.json()["dev_code"]})
    await client.post(
        "/register",
        json={"username": username, "password": "Test1234!", "nickname": username, "phone": phone},
    )
    start = await client.post("/login", json={"username": username, "password": "Test1234!"})
    ticket = start.json()["ticket"]
    req = await client.post("/login/sms/request", json={"ticket": ticket})
    done = await client.post(
        "/login/verify", json={"ticket": ticket, "code": req.json()["dev_code"]}
    )
    return {"Authorization": f"Bearer {done.json()['access_token']}"}


def _plan_with(place):
    """슬롯 값 하나를 바꾼 판정 — 값이 계약 모양을 지나는지 볼 때 쓴다."""
    return {"i": 1, "p": "same", "t": [{"n": "sch", "in": "confirm", "l": [place, "mem"]}]}


def _message(body="내일 3시에 보자", role="peer"):
    return {"role": role, "text": body, "ts": 1789990000000}


def _body(**overrides):
    body = {
        "category": "wrong_time",
        "detail": "시간이 달라요",
        "suggestion": {
            "kind": "calendar",
            "start_at": 1790000000000,
            "place": "강남역",
            "destination": None,
        },
        "engine": "rules+qwen",
        "model_id": "qwen3.5-0.8b-q8_0",
        "rules_version": "1.2.0",
        "label": PLAN,
        "app_version": "1.0.3",
        "messages": [_message(), _message("좋아", role="me")],
    }
    body.update(overrides)
    return body


async def _post(client, auth, **overrides):
    return await client.post("/ai/reports", json=_body(**overrides), headers=auth)


async def _post_raw(client, auth, raw):
    """json= 으로는 보낼 수 없는 바디(NaN · 짝 잃은 서러게이트)를 그대로 보낸다."""
    return await client.post(
        "/ai/reports", content=raw, headers={**auth, "Content-Type": "application/json"}
    )


async def _rows(client):
    async with client.session_factory() as session:
        return (await session.execute(select(AiReport).order_by(AiReport.id))).scalars().all()


async def test_report_is_stored_for_the_caller_and_returns_its_id(client):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice)

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert resp.json() == {"id": row.id}
    assert isinstance(row.id, int)
    assert row.username == "alice"
    assert row.created_at is not None
    assert row.category == "wrong_time"
    assert row.detail == "시간이 달라요"
    assert row.suggestion == _body()["suggestion"]
    assert row.engine == "rules+qwen"
    assert row.model_id == "qwen3.5-0.8b-q8_0"
    assert row.rules_version == "1.2.0"
    assert row.label == PLAN
    assert row.app_version == "1.0.3"
    assert row.messages == _body()["messages"]


async def test_only_required_fields_are_enough_and_label_stays_sql_null(client):
    alice = await _account(client, "alice", "01000000001")

    resp = await client.post(
        "/ai/reports",
        json={
            "category": "other",
            "suggestion": {"kind": "travel"},
            "engine": "rules",
            "messages": [],
        },
        headers=alice,
    )

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert row.detail == ""
    assert row.suggestion == {
        "kind": "travel",
        "start_at": None,
        "place": None,
        "destination": None,
    }
    assert row.messages == []
    assert (row.model_id, row.rules_version, row.app_version) == (None, None, None)
    # JSON `null` 이 아니라 SQL NULL — 라벨 있는 행만 고르기 쉽게.
    async with client.session_factory() as session:
        missing = await session.scalar(
            select(func.count()).select_from(AiReport).where(text("label IS NULL"))
        )
    assert missing == 1


async def test_null_suggestion_is_stored_as_sql_null(client):
    """라임이가 말하지 않은 제보 — 값이 없다는 표시가 JSON `null` 이 아니라 SQL NULL 이어야 한다."""
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice, category="missed_plan", suggestion=None, label=None)

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert row.suggestion is None
    async with client.session_factory() as session:
        missing = await session.scalar(
            select(func.count()).select_from(AiReport).where(text("suggestion IS NULL"))
        )
    assert missing == 1


async def test_missing_suggestion_key_is_rejected(client):
    """키가 빠진 것은 옛 앱이나 잘못 만든 본문이다 — null 과 구별해 거절한다."""
    alice = await _account(client, "alice", "01000000001")
    body = _body()
    del body["suggestion"]

    resp = await client.post("/ai/reports", json=body, headers=alice)

    assert resp.status_code == 422
    assert [error["loc"] for error in resp.json()["detail"]] == [["body", "suggestion"]]
    assert await _rows(client) == []


@pytest.mark.parametrize("category", ["missed_plan", "missed_change", "missed_travel"])
async def test_missed_categories_are_accepted(client, category):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice, category=category, suggestion=None)

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert row.category == category


@pytest.mark.parametrize(
    "category",
    [
        "not_a_plan",
        "not_confirmed",
        "wrong_date",
        "wrong_time",
        "wrong_place",
        "wrong_travel",
        "other",
    ],
)
async def test_suggestion_categories_are_accepted(client, category):
    alice = await _account(client, "alice", "01000000001")

    assert (await _post(client, alice, category=category)).status_code == 201


@pytest.mark.parametrize("kind", ["calendar", "conflict", "duplicate", "reschedule", "travel"])
async def test_suggestion_kinds_are_accepted(client, kind):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice, suggestion={"kind": kind})

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert row.suggestion["kind"] == kind


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"suggestion": {"kind": "travel", "start_at": 10**300}}, id="start-huge"),
        pytest.param({"suggestion": {"kind": "travel", "start_at": -1}}, id="start-negative"),
        pytest.param({"messages": [{"role": "me", "text": "x", "ts": 10**4000}]}, id="ts-huge"),
        pytest.param({"messages": [{"role": "me", "text": "x", "ts": -1}]}, id="ts-negative"),
    ],
)
async def test_times_outside_the_epoch_range_are_refused(client, overrides):
    alice = await _account(client, "alice", "01000000001")

    assert (await _post(client, alice, **overrides)).status_code == 422
    assert await _rows(client) == []


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"suggestion": {"kind": "travel", "place": "X9"}}, id="place"),
        pytest.param({"suggestion": {"kind": "travel", "destination": "X9"}}, id="destination"),
        pytest.param({"model_id": "X9"}, id="model-id"),
        pytest.param({"rules_version": "X9"}, id="rules-version"),
        pytest.param({"app_version": "X9"}, id="app-version"),
    ],
)
async def test_lone_surrogate_is_refused_in_every_text_field(client, overrides):
    """저장되면 json 칸 하나가 표 전체의 ``->>`` · ``::jsonb`` 를 깬다. 문자열 칸은 503 이 된다."""
    alice = await _account(client, "alice", "01000000001")
    raw = json.dumps(_body(**overrides)).replace('"X9"', r'"X\ud83d"')

    resp = await client.post(
        "/ai/reports",
        content=raw,
        headers={**alice, "Content-Type": "application/json"},
    )

    assert resp.status_code == 422
    assert await _rows(client) == []


@pytest.mark.parametrize(
    ("category", "suggestion"),
    [
        pytest.param("other", None, id="other-without-suggestion"),
        pytest.param("other", {"kind": "travel"}, id="other-with-suggestion"),
        pytest.param("missed_plan", {"kind": "calendar"}, id="missed-with-suggestion"),
        pytest.param("wrong_time", None, id="wrong-without-suggestion"),
    ],
)
async def test_category_and_suggestion_are_not_tied_together(client, category, suggestion):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice, category=category, suggestion=suggestion)

    assert resp.status_code == 201, resp.text


async def test_login_is_required(client):
    assert (await client.post("/ai/reports", json=_body())).status_code == 401
    bad = {"Authorization": "Bearer not-a-token"}
    assert (await client.post("/ai/reports", json=_body(), headers=bad)).status_code == 401
    assert await _rows(client) == []


@pytest.mark.parametrize(
    "overrides",
    [
        pytest.param({"category": "wrong_person"}, id="category"),
        pytest.param({"messages": [_message()] * 11}, id="too-many-messages"),
        pytest.param({"messages": [_message("가" * 2001)]}, id="text-too-long"),
        pytest.param({"messages": [_message("")]}, id="text-empty"),
        pytest.param({"messages": [_message(role="friend")]}, id="role"),
        pytest.param({"detail": "가" * 1001}, id="detail-too-long"),
        pytest.param({"detail": "a\x00b"}, id="detail-nul"),
        pytest.param({"messages": [_message("a\x00b")]}, id="text-nul"),
        pytest.param({"suggestion": {"kind": "weather"}}, id="kind"),
        pytest.param({"suggestion": {"kind": "travel", "place": "가" * 201}}, id="place-too-long"),
        pytest.param(
            {"suggestion": {"kind": "travel", "destination": "가" * 201}},
            id="destination-too-long",
        ),
        pytest.param({"engine": "x" * 101}, id="engine-too-long"),
        pytest.param({"model_id": "x" * 65}, id="model-id-too-long"),
        pytest.param({"rules_version": "x" * 21}, id="rules-version-too-long"),
        pytest.param({"app_version": "x" * 33}, id="app-version-too-long"),
        pytest.param({"label": ["not", "an", "object"]}, id="label-not-object"),
    ],
)
async def test_invalid_body_is_rejected(client, overrides):
    alice = await _account(client, "alice", "01000000001")

    assert (await _post(client, alice, **overrides)).status_code == 422
    assert await _rows(client) == []


@pytest.mark.parametrize(
    "label",
    [
        pytest.param({"i": 0, "r": "casual_chat"}, id="no-intervention"),
        pytest.param(PLAN, id="schedule"),
        pytest.param(
            {"i": 1, "t": [{"n": "app1", "tr": "context", "dst": ["강남역", "m3"]}]},
            id="travel-without-p",
        ),
        pytest.param(
            {
                "i": 1,
                "p": "new",
                "s": "no_place",
                "t": [
                    {"n": "sch", "in": "cancel"},
                    {"n": "app1", "tr": "confirm", "dst": ["강남역", "mem"]},
                ],
            },
            id="two-calls",
        ),
        pytest.param(_plan_with("가" * 40), id="longest-slot"),
    ],
)
async def test_agent_plan_is_stored_as_sent(client, label):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice, label=label)

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert row.label == label


@pytest.mark.parametrize(
    "label",
    [
        pytest.param({"start_at": 1790000000000}, id="no-i"),
        pytest.param({**PLAN, "room_id": "g_abc"}, id="stray-room-id"),
        pytest.param({"i": 0, "r": "casual_chat", "peer_id": "bob"}, id="stray-peer-id"),
        pytest.param({"html": "<script>alert(1)</script>"}, id="stray-html"),
        pytest.param({"i": 2, "r": "casual_chat"}, id="i"),
        pytest.param({"i": 0, "r": "because"}, id="r"),
        pytest.param({**PLAN, "p": "other"}, id="p"),
        pytest.param({**PLAN, "s": "other"}, id="s"),
        pytest.param({"i": 1, "p": "same", "t": []}, id="no-calls"),
        pytest.param(
            {"i": 1, "p": "same", "t": [{"n": "sch", "in": "cancel"}] * 3},
            id="too-many-calls",
        ),
        pytest.param({"i": 1, "p": "same", "t": [{"n": "web"}]}, id="unknown-tool"),
        pytest.param({"i": 1, "p": "same", "t": [{"n": "sch", "in": "move"}]}, id="in"),
        pytest.param(
            {"i": 1, "p": "same", "t": [{"n": "sch", "in": "cancel", "x": 1}]},
            id="stray-key-in-call",
        ),
        pytest.param(
            {"i": 1, "p": "same", "t": [{"n": "app1", "tr": "later", "dst": ["a", "m1"]}]},
            id="tr",
        ),
        pytest.param(_plan_with("a\x00b"), id="slot-nul"),
        pytest.param(_plan_with(""), id="slot-empty"),
        pytest.param(_plan_with("가" * 41), id="slot-too-long"),
        pytest.param(
            {"i": 1, "p": "same", "t": [{"n": "sch", "in": "cancel", "l": ["강남역"]}]},
            id="slot-short",
        ),
        pytest.param(
            {"i": 1, "p": "same", "t": [{"n": "sch", "in": "cancel", "l": ["a", "m1", "b"]}]},
            id="slot-long",
        ),
        pytest.param(
            {"i": 1, "p": "same", "t": [{"n": "sch", "in": "cancel", "l": ["a", "메시지 원문"]}]},
            id="slot-source-is-text",
        ),
    ],
)
async def test_label_must_be_an_agent_plan(client, label):
    alice = await _account(client, "alice", "01000000001")

    assert (await _post(client, alice, label=label)).status_code == 422
    assert await _rows(client) == []


@pytest.mark.parametrize(
    "raw_label",
    [
        pytest.param('{"i": NaN, "r": "casual_chat"}', id="nan"),
        pytest.param('{"a": ' * 1000 + "1" + "}" * 1000, id="deep-nesting"),
    ],
)
async def test_label_refuses_what_postgres_or_a_reader_would_trip_on(client, raw_label):
    alice = await _account(client, "alice", "01000000001")
    raw = json.dumps(_body(label=None)).replace('"label": null', f'"label": {raw_label}')

    assert (await _post_raw(client, alice, raw)).status_code == 422
    assert await _rows(client) == []


@pytest.mark.parametrize(
    "raw",
    [
        # 앱이 이모지 중간에서 자른 글자 — 기본 처리기는 응답을 만들지 못해 500 이 된다.
        pytest.param(
            json.dumps(_body(messages=[_message(MARKER)])).replace(MARKER, MARKER + r"\ud83d"),
            id="lone-surrogate-in-text",
        ),
        pytest.param(
            json.dumps(_body(detail=MARKER)).replace(MARKER, MARKER + r"\ud83d"),
            id="lone-surrogate-in-detail",
        ),
        pytest.param(
            json.dumps(_body(label={MARKER: 1})).replace(MARKER, MARKER + r"\ud83d"),
            id="lone-surrogate-in-label-key",
        ),
        pytest.param(
            json.dumps(_body(label=_plan_with(MARKER))).replace(MARKER, MARKER + r"\ud83d"),
            id="lone-surrogate-in-label-value",
        ),
        pytest.param(
            json.dumps(_body(label={"x": float("nan"), "y": MARKER})),
            id="nan-in-label",
        ),
        # 모르는 키 이름 · 모르는 enum 값도 평문일 수 있다 — 오류의 loc · msg 로 되돌아가면 안 된다.
        pytest.param(json.dumps(_body(label={**PLAN, MARKER: 1})), id="unknown-key-in-label"),
        pytest.param(json.dumps(_body(label={**PLAN, "p": MARKER})), id="unknown-enum-in-label"),
        pytest.param(json.dumps(_body(label={"i": MARKER})), id="unknown-tag-in-label"),
        # 필드가 빠지면 기본 처리기의 input 은 바디 전체다.
        pytest.param(
            json.dumps({"detail": MARKER, "messages": [_message(MARKER)]}),
            id="missing-fields",
        ),
        pytest.param(
            json.dumps(
                {
                    key: value
                    for key, value in _body(detail=MARKER, messages=[_message(MARKER)]).items()
                    if key != "suggestion"
                }
            ),
            id="missing-suggestion-key",
        ),
        pytest.param(json.dumps(_body(suggestion=MARKER)), id="suggestion-not-object"),
        pytest.param(json.dumps(_body(suggestion={"kind": MARKER})), id="suggestion-unknown-kind"),
        pytest.param(
            json.dumps(_body(messages=[_message(MARKER + "가" * 2000)])),
            id="text-too-long",
        ),
        pytest.param('{"detail": "' + MARKER, id="broken-json"),
    ],
)
async def test_rejected_body_is_neither_echoed_nor_logged(client, caplog, capsys, raw):
    """거절해도 평문이 응답 · 로그로 돌아 나오지 않는다. 500 이면 테스트 클라이언트가 예외로 터진다."""
    caplog.set_level(logging.DEBUG, logger="binu_server")
    alice = await _account(client, "alice", "01000000001")

    resp = await _post_raw(client, alice, raw)

    assert resp.status_code == 422, resp.text
    assert MARKER not in resp.text
    assert all(set(error) == {"type", "loc", "msg"} for error in resp.json()["detail"])
    out, err = capsys.readouterr()
    assert MARKER not in caplog.text + out + err
    assert await _rows(client) == []


async def test_ten_messages_at_full_length_are_accepted(client):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(
        client,
        alice,
        detail="가" * 1000,
        messages=[_message("가" * 2000)] * 10,
    )

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    assert len(row.messages) == 10


async def test_the_worst_case_real_report_fits_the_body_limit(client):
    """모든 글자가 JSON 이스케이프 6바이트인 제보 — 앱이 보낼 수 있는 가장 큰 본문."""
    alice = await _account(client, "alice", "01000000001")
    worst = "\x01" * 2000
    body = _body(
        detail=worst[:1000],
        suggestion={"kind": "travel", "place": worst[:200], "destination": worst[:200]},
        label=_plan_with(worst[:40]),
        messages=[_message(worst)] * 10,
    )

    assert 129_000 < len(json.dumps(body)) <= AI_REPORT_MAX_BODY_BYTES
    assert (await _post(client, alice, **body)).status_code == 201


async def test_oversized_body_is_refused_before_reading_it(client):
    """로그인 없이 보내도 413 이다 — 본문을 읽어 검증하기 전에 끊는다."""
    consumed = 0

    async def chunks():
        nonlocal consumed
        for _ in range(100):
            consumed += 1
            yield b"x" * (64 * 1024)

    oversized = await client.post(
        "/ai/reports",
        content=b"x",
        headers={"Content-Type": "application/json", "Content-Length": str(1024 * 1024)},
    )
    assert oversized.status_code == 413

    # Content-Length 없이 chunked 로 오면 읽으면서 세다 넘는 순간 끊는다.
    chunked = await client.post(
        "/ai/reports", content=chunks(), headers={"Content-Type": "application/json"}
    )
    assert chunked.status_code == 413
    assert consumed < 100


async def test_body_at_the_limit_is_read_and_goes_on_to_validation(client):
    raw = b" " * AI_REPORT_MAX_BODY_BYTES

    resp = await client.post(
        "/ai/reports", content=raw, headers={"Content-Type": "application/json"}
    )

    assert resp.status_code == 422


async def test_unknown_fields_are_dropped_and_not_stored(client):
    alice = await _account(client, "alice", "01000000001")

    resp = await _post(client, alice, room_id="room-secret", peer_id="peer-secret")

    assert resp.status_code == 201, resp.text
    [row] = await _rows(client)
    stored = json.dumps(row.model_dump(), default=str)
    assert "room-secret" not in stored
    assert "peer-secret" not in stored


async def test_limit_is_per_user_and_rolls_over_24_hours(client):
    alice = await _account(client, "alice", "01000000001")
    bobby = await _account(client, "bobby", "01000000002")

    for _ in range(20):
        assert (await _post(client, alice)).status_code == 201
    over = await _post(client, alice)
    assert over.status_code == 429
    assert over.json()["detail"] == "too many reports"
    assert len(await _rows(client)) == 20

    # 다른 사람은 영향이 없다.
    assert (await _post(client, bobby)).status_code == 201

    # 달력 하루가 아니라 최근 24시간 — 가장 오래된 한 건이 빠지면 딱 한 건 더 된다.
    oldest = (await _rows(client))[0].id
    async with client.session_factory() as session:
        await session.execute(
            update(AiReport)
            .where(AiReport.id == oldest)
            .values(created_at=now_utc() - timedelta(hours=24, minutes=1))
        )
        await session.commit()
    assert (await _post(client, alice)).status_code == 201
    assert (await _post(client, alice)).status_code == 429


async def test_limit_locks_the_user_row_on_postgres(client, monkeypatch):
    """SQLite 는 잠금을 무시한다 — 나란히 온 요청이 한도를 넘지 못하게 하는 문장을 Postgres 로 직접 본다."""
    alice = await _account(client, "alice", "01000000001")
    statements = []
    execute = AsyncSession.execute

    async def spy(self, statement, *args, **kwargs):
        statements.append(statement)
        return await execute(self, statement, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "execute", spy)
    assert (await _post(client, alice)).status_code == 201

    compiled = [
        str(statement.compile(dialect=postgresql.dialect()))
        for statement in statements
        if isinstance(statement, Select)
    ]
    assert any("FROM users" in sql and "FOR NO KEY UPDATE" in sql for sql in compiled)


async def test_deleting_the_account_removes_its_reports(client):
    alice = await _account(client, "alice", "01000000001")
    bobby = await _account(client, "bobby", "01000000002")
    await _post(client, alice)
    await _post(client, alice)
    await _post(client, bobby)

    async with client.session_factory() as session:
        await session.execute(delete(User).where(User.username == "alice"))
        await session.commit()

    assert [row.username for row in await _rows(client)] == ["bobby"]


def test_table_matches_postgres_and_holds_no_room_peer_or_ip():
    """테스트는 SQLite 로 돌고 운영은 Postgres 다 — Postgres DDL 을 직접 본다."""
    ddl = str(CreateTable(AiReport.__table__).compile(dialect=postgresql.dialect()))

    assert "FOREIGN KEY(username) REFERENCES users (username) ON DELETE CASCADE" in ddl
    assert "suggestion JSON," in ddl
    assert "messages JSON NOT NULL" in ddl
    assert "label JSON," in ddl
    assert {column.name for column in AiReport.__table__.columns} == {
        "id",
        "username",
        "created_at",
        "category",
        "detail",
        "suggestion",
        "engine",
        "model_id",
        "rules_version",
        "label",
        "app_version",
        "messages",
    }
    [index] = AiReport.__table__.indexes
    assert [column.name for column in index.columns] == ["username", "created_at"]


async def test_there_is_no_read_or_export_route(client):
    alice = await _account(client, "alice", "01000000001")
    report_id = (await _post(client, alice)).json()["id"]

    assert (await client.get("/ai/reports", headers=alice)).status_code == 405
    assert (await client.get(f"/ai/reports/{report_id}", headers=alice)).status_code == 404
    paths = (await client.get("/openapi.json")).json()["paths"]
    assert {path: list(ops) for path, ops in paths.items() if "report" in path} == {
        "/ai/reports": ["post"],
        "/reports": ["post"],  # 사용자 신고 — 여기도 읽기는 없다
    }


async def test_report_text_never_reaches_logs(client, caplog, capsys, monkeypatch):
    """성공 · 검증 실패 · 한도 초과 · DB 오류 어느 길로도 본문이 로그 · 표준 출력에 남지 않는다.

    SQLAlchemy 로거는 건드리지 않는다 — 운영처럼 echo=False, WARNING 수준이어야 같은 조건이다.
    """
    caplog.set_level(logging.DEBUG, logger="binu_server")
    alice = await _account(client, "alice", "01000000001")
    secret = {
        "detail": MARKER,
        "messages": [_message(MARKER)],
        "label": _plan_with(MARKER),
        "suggestion": {"kind": "travel", "place": MARKER, "destination": MARKER},
    }

    assert (await _post(client, alice, **secret)).status_code == 201
    assert (await _post(client, alice, **{**secret, "category": "wrong_person"})).status_code == 422

    monkeypatch.setattr(ai_reports_service, "AI_REPORT_LIMIT", 1)
    assert (await _post(client, alice, **secret)).status_code == 429
    monkeypatch.undo()

    # 저장 실패 — INSERT 에서 실패해야 DB 오류 문구에 값이 그대로 실린다. 표를 지우면 앞선 COUNT 에서 실패해
    # 문구에 값이 없어, 값을 로그에 남기는 코드도 이 검사를 지난다.
    async with client.session_factory() as session:
        await session.execute(
            text(
                "CREATE TRIGGER refuse_reports BEFORE INSERT ON ai_reports "
                "BEGIN SELECT RAISE(ABORT, 'refused'); END"
            )
        )
        await session.commit()
    failed = await _post(client, alice, **secret)
    assert failed.status_code == 503
    assert MARKER not in failed.text

    # 실패는 남되(이 검사가 로그를 실제로 보고 있다는 뜻이기도 하다) 종류만 남는다.
    assert "ai report store failed user=alice error=IntegrityError" in caplog.text
    out, err = capsys.readouterr()
    assert MARKER not in caplog.text
    assert MARKER not in out
    assert MARKER not in err


async def test_database_connection_failure_answers_503(client, caplog, monkeypatch):
    """asyncpg 의 연결 실패는 SQLAlchemy 오류가 아니라 OSError 로 온다."""
    alice = await _account(client, "alice", "01000000001")

    def refuse():
        raise ConnectionRefusedError("database is down")

    monkeypatch.setattr(ai_reports_service, "get_db", refuse)
    resp = await _post(client, alice, detail=MARKER)

    assert resp.status_code == 503
    assert "error=ConnectionRefusedError" in caplog.text
    assert MARKER not in caplog.text
