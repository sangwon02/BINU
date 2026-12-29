"""Manual browser QA only: python -m tests.browser_fixture is NOT a deployment command.

Run from drm/ using: PYTHONPATH=.:tests python tests/browser_fixture.py
Only loopback is bound. Test authentication is isolated from the deployed API.
No fixture routes or auth overrides are installed in the production image.
"""

import hashlib
import tempfile
from pathlib import Path

import httpx
import uvicorn
from conftest import LocalProcessor

from binu_drm.app import create_app
from binu_drm.config import Settings


def main():
    with tempfile.TemporaryDirectory(prefix="binu-viewer-browser-") as root:
        settings = Settings(
            data_dir=Path(root),
            binu_base_url="https://fixture.invalid",
            public_url="http://127.0.0.1:18082",
            allow_http=True,
            renderer_token="browser-fixture-only-" * 3,
            master_key_hex="ab" * 32,
            master_fingerprint_hex=hashlib.sha256(bytes.fromhex("ab" * 32)).hexdigest(),
        )

        def identity(request):
            if request.headers.get("authorization") == "Bearer browser-fixture-owner":
                return httpx.Response(200, json={"username": "viewer_qa"})
            return httpx.Response(401)

        app = create_app(
            settings,
            auth_transport=httpx.MockTransport(identity),
            processor=LocalProcessor(settings),
        )
        uvicorn.run(app, host="127.0.0.1", port=18082, access_log=False)


if __name__ == "__main__":
    main()
