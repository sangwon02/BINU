"""앱 새 버전 안내 — 공개 라우트 · 파일 즉시 반영 · 잘못된 값은 꺼짐."""

import json

import httpx
import pytest

from binu_server import app
from binu_server.services.app_version import STORE_URLS


@pytest.fixture
def version_file(tmp_path, monkeypatch):
    path = tmp_path / "app_version.json"
    monkeypatch.setenv("BINU_APP_VERSION_FILE", str(path))
    return path


async def get_version():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.get("/app/version")


async def test_no_file_means_no_prompt(version_file):
    r = await get_version()
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {
        "ios": {"latest": None, "min": None, "url": STORE_URLS["ios"]},
        "android": {"latest": None, "min": None, "url": STORE_URLS["android"]},
        "pc": {"latest": None, "min": None, "url": STORE_URLS["pc"]},
    }


async def test_file_edit_shows_immediately_and_bad_values_are_dropped(version_file):
    version_file.write_text(
        json.dumps({"ios": {"latest": "1.0.2", "min": "1.0.0"}, "android": {"latest": "x.y"}}),
        encoding="utf-8",
    )
    body = (await get_version()).json()
    assert body["ios"] == {"latest": "1.0.2", "min": "1.0.0", "url": STORE_URLS["ios"]}
    assert body["android"]["latest"] is None
    version_file.write_text(
        json.dumps({"android": {"latest": "1.0.3", "url": "http://insecure.example"}}),
        encoding="utf-8",
    )
    body = (await get_version()).json()
    assert body["ios"]["latest"] is None
    assert body["android"] == {"latest": "1.0.3", "min": None, "url": STORE_URLS["android"]}


async def test_broken_file_turns_prompt_off(version_file):
    version_file.write_text("{not json", encoding="utf-8")
    body = (await get_version()).json()
    assert body["ios"]["latest"] is None and body["android"]["min"] is None
