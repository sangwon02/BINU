"""운영자 공지의 공개 라우트·표시 경계·파일 편집·잘못된 입력을 검증한다."""

import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from binu_server import app
from binu_server.services import notices

NOW = datetime(2026, 11, 10, 3, tzinfo=timezone.utc)
ENTRY = {
    "id": "점검-1",
    "title": "서비스 점검 안내",
    "body": "첫 번째 줄\n두 번째 줄",
    "starts_at": "2026-11-10T11:00:00+09:00",
    "ends_at": "2026-11-11T22:00:00+09:00",
}


@pytest.fixture
def notice_file(tmp_path, monkeypatch):
    path = tmp_path / "notices.json"
    monkeypatch.setenv("BINU_NOTICE_FILE", str(path))
    monkeypatch.setattr(notices, "now_utc", lambda: NOW)
    return path


def write_notices(path, entries):
    path.write_text(json.dumps({"notices": entries}), encoding="utf-8")


async def get_notices():
    # 수명주기를 실행하지 않아 DB 연결이나 서버 프로세스가 필요 없다.
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/notices/active")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    return response.json()


async def test_public_route_filters_boundaries_and_sorts_by_instant(notice_file):
    write_notices(
        notice_file,
        [
            {**ENTRY, "id": "이전", "starts_at": "2026-11-10T01:00:00Z"},
            {**ENTRY, "id": "종료", "ends_at": "2026-11-10T12:00:00+09:00"},
            {**ENTRY, "id": "예정", "starts_at": "2026-11-10T12:00:01+09:00"},
            {**ENTRY, "id": "최신", "starts_at": "2026-11-09T22:00:00-05:00"},
            {**ENTRY, "id": "무기한", "ends_at": None},
        ],
    )
    response = await get_notices()
    assert datetime.fromisoformat(response["server_time"]) == NOW
    assert [entry["id"] for entry in response["notices"]] == ["최신", "무기한", "이전"]
    assert response["notices"][0]["body"] == ENTRY["body"]
    assert response["notices"][1]["ends_at"] is None


async def test_missing_file_is_empty_without_warning(notice_file, caplog):
    assert (await get_notices())["notices"] == []
    assert not caplog.records


async def test_file_changes_removal_and_expiry_apply_without_restart(notice_file, monkeypatch):
    write_notices(notice_file, [ENTRY])
    assert len((await get_notices())["notices"]) == 1
    write_notices(notice_file, [{**ENTRY, "title": "수정된 제목"}])
    assert (await get_notices())["notices"][0]["title"] == "수정된 제목"
    monkeypatch.setattr(notices, "now_utc", lambda: datetime.fromisoformat(ENTRY["ends_at"]))
    assert (await get_notices())["notices"] == []
    monkeypatch.setattr(notices, "now_utc", lambda: NOW)
    notice_file.unlink()
    assert (await get_notices())["notices"] == []


@pytest.mark.parametrize("contents", ["{본문비공개", "null", "[]", "{}", '{"notices":{}}'])
async def test_invalid_document_is_empty_and_does_not_log_contents(notice_file, caplog, contents):
    notice_file.write_text(contents, encoding="utf-8")
    assert (await get_notices())["notices"] == []
    assert caplog.records
    assert all(record.levelname == "WARNING" for record in caplog.records)
    assert "본문비공개" not in caplog.text


@pytest.mark.parametrize(
    "bad_entry",
    [
        None,
        [],
        {"body": "본문비공개"},
        {**ENTRY, "id": ""},
        {**ENTRY, "id": "가" * 129},
        {**ENTRY, "title": " "},
        {**ENTRY, "title": "가" * 161},
        {**ENTRY, "title": 123},
        {**ENTRY, "body": "가" * 20_001},
        {**ENTRY, "body": ""},
        {**ENTRY, "body": "\ud800"},
        {**ENTRY, "starts_at": None},
        {**ENTRY, "starts_at": 1794279600},
        {**ENTRY, "starts_at": "1794279600"},
        {**ENTRY, "starts_at": "2026-11-10T11:00:00"},
        {**ENTRY, "starts_at": "날짜오류"},
        {**ENTRY, "ends_at": "2026-11-11T22:00:00"},
        {**ENTRY, "ends_at": ENTRY["starts_at"]},
        {**ENTRY, "ends_at": "2026-11-09T12:00:00+09:00"},
    ],
)
async def test_invalid_entries_are_skipped_individually(notice_file, caplog, bad_entry):
    write_notices(notice_file, [bad_entry, ENTRY])
    assert [entry["id"] for entry in (await get_notices())["notices"]] == [ENTRY["id"]]
    assert "순번=0" in caplog.text
    assert ENTRY["body"] not in caplog.text
    assert "본문비공개" not in caplog.text


async def test_length_limits_and_omitted_end_are_valid(notice_file):
    entry = {**ENTRY, "id": "가" * 128, "title": "가" * 160, "body": "가" * 20_000}
    del entry["ends_at"]
    write_notices(notice_file, [entry])
    response = (await get_notices())["notices"]
    assert len(response) == 1
    assert response[0]["ends_at"] is None


async def test_unreadable_or_non_utf8_file_is_empty(notice_file, monkeypatch, caplog):
    notice_file.write_bytes(b"\xff\xfe")
    assert (await get_notices())["notices"] == []

    def deny_read(*args, **kwargs):
        raise PermissionError("본문비공개")

    monkeypatch.setattr(Path, "read_text", deny_read)
    assert (await get_notices())["notices"] == []
    assert "본문비공개" not in caplog.text


async def test_default_file_path_is_under_persistent_server_var(notice_file, monkeypatch):
    monkeypatch.delenv("BINU_NOTICE_FILE")
    assert (
        notices.DEFAULT_NOTICE_FILE
        == Path(notices.__file__).resolve().parents[2] / "var/notices.json"
    )
    monkeypatch.setattr(notices, "DEFAULT_NOTICE_FILE", notice_file)
    write_notices(notice_file, [ENTRY])
    assert len((await get_notices())["notices"]) == 1


async def test_empty_list_and_write_methods(notice_file):
    write_notices(notice_file, [])
    assert (await get_notices())["notices"] == []
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            assert (await client.request(method, "/notices/active")).status_code == 405
