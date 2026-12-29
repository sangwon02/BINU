import hashlib

import pytest

from binu_drm.store import Store


def test_config_requires_https_and_random_renderer_secret(settings):
    settings.validate()
    settings.public_url = "http://localhost:18080"
    with pytest.raises(ValueError):
        settings.validate()
    settings.allow_http = True
    settings.validate()
    settings.binu_base_url = "https://user:password@example.com"
    with pytest.raises(ValueError):
        settings.validate()
    settings.renderer_token = ""
    with pytest.raises(ValueError):
        settings.validate(renderer=True)


def test_master_comes_only_from_environment_and_wrong_pair_fails(settings):
    first = Store(settings)
    assert Store(settings).master == first.master
    assert not settings.data_dir.exists()
    settings.master_key_hex = "cd" * 32
    with pytest.raises(ValueError, match="fingerprint mismatch"):
        Store(settings)
    settings.master_fingerprint_hex = hashlib.sha256(bytes.fromhex("cd" * 32)).hexdigest()
    assert Store(settings).master == bytes.fromhex("cd" * 32)
    settings.master_key_hex = ""
    with pytest.raises(ValueError, match="DRM_MASTER_KEY"):
        settings.validate()


def test_data_directory_lock(client, settings):
    from binu_drm.runtime import Runtime

    with pytest.raises(RuntimeError, match="one DRM API worker"):
        Runtime(settings, client.app.state.runtime.auth)
