"""API 문서(/openapi.json · /docs · /redoc)는 BINU_ENV=development 에서만 열린다."""

import pytest

from binu_server.main import create_app

DOC_PATHS = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}


def _paths(app):
    return {getattr(r, "path", None) for r in app.routes}


@pytest.mark.parametrize("env", [None, "", "production", "staging"])
def test_docs_closed_outside_development(monkeypatch, env):
    if env is None:
        monkeypatch.delenv("BINU_ENV", raising=False)
    else:
        monkeypatch.setenv("BINU_ENV", env)
    app = create_app()
    assert not (_paths(app) & DOC_PATHS)
    assert "/health" in _paths(app)


@pytest.mark.parametrize("env", ["development", " Development "])
def test_docs_open_in_development(monkeypatch, env):
    monkeypatch.setenv("BINU_ENV", env)
    assert DOC_PATHS <= _paths(create_app())
