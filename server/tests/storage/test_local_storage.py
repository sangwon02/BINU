"""Unit tests for the local-filesystem media storage backend.

These pin the contract the upload/download endpoints rely on: round-trip
save/load, existence, best-effort delete, and — most importantly — that an
opaque ``media_id`` can never escape the storage root (path traversal).

The backend is deliberately decoupled from FastAPI/DB so it is testable in
isolation and swappable for S3/MinIO later behind the same ``MediaStorage``
protocol.
"""

import pytest

from binu_server.storage.local import LocalFilesystemStorage

MEDIA_ID = "0123456789abcdef0123456789abcdef"
OTHER_ID = "fedcba9876543210fedcba9876543210"


@pytest.fixture
def storage(tmp_path):
    return LocalFilesystemStorage(root=tmp_path)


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


async def test_files_are_sharded_under_root(storage, tmp_path):
    await storage.save(MEDIA_ID, b"x")
    # The flat root must not hold the blob directly; a 2-char shard dir keeps
    # the directory from growing unbounded.
    assert not (tmp_path / MEDIA_ID).exists()
    assert (tmp_path / MEDIA_ID[:2] / MEDIA_ID).exists()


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
    # media_id is always a server-generated uuid4().hex; anything else is an
    # attempt to escape the root and must be refused before touching disk.
    with pytest.raises(ValueError):
        await storage.save(bad_id, b"x")
    with pytest.raises(ValueError):
        await storage.load(bad_id)


# --------------------------------------------------------------------------- #
# Large-media streaming surface (head_size / save_stream / stream)
# --------------------------------------------------------------------------- #


async def _aiter(chunks):
    for chunk in chunks:
        yield chunk


async def test_head_size_none_when_absent_then_size(storage):
    assert await storage.head_size(MEDIA_ID) is None
    await storage.save(MEDIA_ID, b"12345")
    assert await storage.head_size(MEDIA_ID) == 5


async def test_save_stream_then_stream_round_trips(storage):
    parts = [b"aaa", b"", b"bbbb", b"c"]  # empty chunk must be skipped, not written
    total = await storage.save_stream(MEDIA_ID, _aiter(parts))
    assert total == 8
    assert await storage.head_size(MEDIA_ID) == 8
    got = b""
    async for chunk in storage.stream(MEDIA_ID, chunk_size=3):
        got += chunk
    assert got == b"aaabbbbc"


async def test_stream_missing_raises_key_error(storage):
    with pytest.raises(KeyError):
        async for _ in storage.stream(OTHER_ID):
            pass
