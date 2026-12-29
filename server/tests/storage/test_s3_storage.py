"""Unit tests for the S3 media storage backend.

Uses moto to mock S3 so no network access or real AWS credentials are needed.
Mirrors tests/storage/test_local_storage.py so both backends are held to the
same save/load/exists/delete contract.
"""

import boto3
import pytest
from moto import mock_aws

from binu_server.storage.s3 import S3Storage

MEDIA_ID = "0123456789abcdef0123456789abcdef"
OTHER_ID = "fedcba9876543210fedcba9876543210"
BUCKET = "binu-test-bucket"
REGION = "ap-northeast-2"


@pytest.fixture
def storage():
    with mock_aws():
        boto3.client("s3", region_name=REGION).create_bucket(
            Bucket=BUCKET,
            CreateBucketConfiguration={"LocationConstraint": REGION},
        )
        yield S3Storage(bucket=BUCKET, region_name=REGION)


async def test_save_then_load_round_trips_bytes(storage):
    data = b"\x00\x01\x02hello-binary\xff"
    await storage.save(MEDIA_ID, data)
    assert await storage.load(MEDIA_ID) == data


async def test_exists_reflects_save_and_delete(storage):
    assert await storage.exists(MEDIA_ID) is False
    await storage.save(MEDIA_ID, b"x")
    assert await storage.exists(MEDIA_ID) is True
    await storage.delete(MEDIA_ID)
    assert await storage.exists(MEDIA_ID) is False


async def test_delete_missing_is_noop(storage):
    # Best-effort: deleting something that was never stored must not raise,
    # so a failed storage delete can never block a message hard-delete.
    await storage.delete(OTHER_ID)


async def test_load_missing_raises_key_error(storage):
    with pytest.raises(KeyError):
        await storage.load(OTHER_ID)


async def test_keys_are_sharded_under_prefix(storage):
    await storage.save(MEDIA_ID, b"x")
    client = storage._client
    assert client.head_object(Bucket=BUCKET, Key=f"media/{MEDIA_ID[:2]}/{MEDIA_ID}")


@pytest.mark.parametrize(
    "bad_id",
    [
        "../etc/passwd",
        "..\\windows",
        "a/b",
        "sub/../../escape",
        "",
        "ABC-not-hex",
        "0123456789abcdef0123456789abcde",  # 31 chars
        "0123456789abcdef0123456789abcdeff",  # 33 chars
    ],
)
async def test_rejects_unsafe_media_id(storage, bad_id):
    with pytest.raises(ValueError):
        await storage.save(bad_id, b"x")
    with pytest.raises(ValueError):
        await storage.load(bad_id)


# --------------------------------------------------------------------------- #
# Large-media presign surface (head_size / presign_put / presign_get)
# --------------------------------------------------------------------------- #


async def test_head_size_none_when_absent_then_size(storage):
    assert await storage.head_size(MEDIA_ID) is None
    await storage.save(MEDIA_ID, b"12345")
    assert await storage.head_size(MEDIA_ID) == 5


async def test_presign_put_signs_key_and_returns_content_type_header(storage):
    url, headers = await storage.presign_put(MEDIA_ID, expires_in=3600)
    # SigV4 URL-encodes the key path; both raw and encoded forms are acceptable.
    assert f"{MEDIA_ID[:2]}/{MEDIA_ID}" in url.replace("%2F", "/")
    assert BUCKET in url
    assert "X-Amz-Signature" in url
    # The client MUST send exactly this header — ContentType is in the signature.
    assert headers == {"Content-Type": "application/octet-stream"}


async def test_presign_get_signs_key(storage):
    await storage.save(MEDIA_ID, b"x")
    url = await storage.presign_get(MEDIA_ID, expires_in=600)
    assert f"{MEDIA_ID[:2]}/{MEDIA_ID}" in url.replace("%2F", "/")
    assert "X-Amz-Signature" in url


async def test_presign_rejects_unsafe_media_id(storage):
    with pytest.raises(ValueError):
        await storage.presign_put("../escape", expires_in=60)
    with pytest.raises(ValueError):
        await storage.presign_get("../escape", expires_in=60)
