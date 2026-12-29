"""MediaUploadsMixin — 대용량 미디어 blob presigned 업로드/다운로드.

비밀채팅 대용량 동영상 경로: 클라이언트가 파일을 청크 단위로 E2E 암호화한 blob 을
presigned URL 로 스토리지에 **직접** 올리고, 메시지에는 media_id + 파일키를 암호문
(`ciphertext_body`)으로만 싣는다. 서버는:
  - blob 내용을 절대 못 본다(항상 암호문, 키는 E2E 메시지 안에만 존재),
  - 업로드/다운로드 트래픽을 중계하지 않는다(presign 발급만 — 단일 워커 uvicorn 보호),
  - 인가는 업로드 시 선언한 room 멤버십으로 한다(비밀 메시지는 ChatLog 에 남지 않아
    메시지 행에 인가를 걸 수 없다 — ``MediaUpload`` docstring 참고).

로컬 백엔드(개발/테스트)는 presign 이 없으므로 서버 중계 엔드포인트
(PUT/GET ``/media/uploads/{id}/content``)로 대체한다 — 스트리밍이라 RAM 은 상수.

기존 인라인 미디어 경로(``media_storage.py``, ≤20MB)는 건드리지 않는다.
"""

import uuid
from collections.abc import AsyncIterator

from fastapi import HTTPException
from sqlalchemy import and_, select

from binu_server.db.models import MediaUpload, RoomMember, User
from binu_server.db.session import get_db
from binu_server.schemas import CreateMediaUploadPayload
from binu_server.services import relationships
from binu_server.storage import get_large_media_storage

# 클라가 선언하는 file_size 는 **암호문** 크기다(= 평문 + 16B × 청크수).
#
# 이 값은 우리가 고른 숫자가 아니라 S3 가 정한 천장이다: presign 은 **단일 PUT**
# 하나만 발급하는데(storage/s3.py: presign_put), 단일 PUT 객체 상한이 정확히 5GiB 다.
# 그 이상을 허용하려면 멀티파트 업로드(presign 여러 개 + CompleteMultipartUpload)로
# 바꿔야 한다 — 지금 스코프 밖.
#
# 클라 평문 상한은 5GiB − 1MiB(app-rn: large-media-policy.ts LARGE_VIDEO_MAX_PLAIN_BYTES)라
# 태그 오버헤드를 더해도 여기 안에 들어온다. 서버는 암호문 기준으로만 검사한다.
LARGE_MEDIA_MAX_BYTES = 5 * 1024**3
# presigned PUT 수명 — 느린 회선에서 5GiB 업로드가 끝나기에 충분해야 한다.
# (10 Mbps 기준 5GiB ≈ 72분. 12시간이면 회선이 아주 나빠도 한 번에 끝난다.)
UPLOAD_URL_TTL_SEC = 12 * 3600
DOWNLOAD_URL_TTL_SEC = 10 * 60


class _BodyTooLarge(Exception):
    """중계 업로드 바디가 선언 크기를 초과 — 스트림 소비 중단용 내부 신호."""


class MediaUploadsMixin:
    async def _assert_media_upload_access(self, db, conversation_id: str, username: str) -> None:
        """업로드 예약 인가 — 방 축(RoomMember) + 1:1 peer 축(`can_send_normal`).

        P2-CD 이후 1:1(정상/비밀)은 서버 방이 없고 conversation_id 가 상대
        username 이다. peer 축은 **그 사람에게 일반 1:1 을 보낼 수 있을 때만** 통과시킨다
        (2026-10-27 · `services/relationships.py`) — 글은 가는데 동영상만 403 이면 안 되니
        메시지와 같은 규칙이다. 예전에는 친구(양방향 follow)만이었다. 차단한 쌍 · 비공개
        계정에게 승인받지 않은 사람 · 없는 이름 · 나 자신은 그대로 403 이다. 그룹(g_/sg_)과
        레거시 방은 기존 RoomMember 검사 그대로.

        서버는 이 업로드가 일반 1:1 인지 비밀 1:1 인지 모른다(둘 다 상대 username 을 보낸다).
        비밀 1:1 동영상도 같은 규칙으로 열리지만, blob 은 암호문이고 키는 K_author 로 따로
        막혀 있어 새는 것은 없다.

        ⚠️ `_queue_signal_for_peer` 의 게이트(`_peer_signal_verdict`)와 일부러 다르다: 저쪽은
        "같은 방 멤버" 폴백이 있지만, 그 근거는 "같은 방 멤버는 방 축으로 이미 같은 신호를 보낼 수
        있다" 는 것이다. 업로드 예약에는 그런 선례가 없다 — 방 축 업로드는 그 방
        conversation_id 로만 되고, peer 축 이름으로 blob 을 쓰는 건 별개 권한이다.
        """
        member = (
            await db.execute(
                select(RoomMember).where(
                    and_(
                        RoomMember.room_id == conversation_id,
                        RoomMember.username == username,
                    )
                )
            )
        ).scalar_one_or_none()
        if member is not None:
            return
        peer = (
            await db.execute(select(User).where(User.username == conversation_id))
        ).scalar_one_or_none()
        if peer is None:
            raise HTTPException(status_code=403, detail="Room access denied")
        # 나 자신 앞으로는 예전처럼 막는다 — `can_send_normal` 은 나에게 보내기를 허용한다.
        if conversation_id == username or not await relationships.can_send_normal(
            db, username, conversation_id
        ):
            raise HTTPException(status_code=403, detail="Peer relation not established")

    async def _assert_media_download_access(self, db, row: MediaUpload, username: str) -> None:
        """다운로드 인가 — 방 축(RoomMember) + 1:1 peer 축.

        peer 축에서는 row.room_id 가 업로더가 선언한 **상대 username** 이므로,
        업로더 자신(owner)과 그 상대만 접근할 수 있다. 친구 관계는 업로드 시점에
        이미 검증했고, blob 은 opaque 암호문 + 파일키는 E2E 봉투 안이라 다운로드
        시점 재검증은 UX 만 해친다 (전송 후 친구 해제 시 수신 실패).
        """
        member = (
            await db.execute(
                select(RoomMember).where(
                    and_(RoomMember.room_id == row.room_id, RoomMember.username == username)
                )
            )
        ).scalar_one_or_none()
        if member is not None:
            return
        if username == row.owner or username == row.room_id:
            return
        raise HTTPException(status_code=403, detail="Room access denied")

    async def _get_media_upload(self, media_id: str) -> MediaUpload:
        async with get_db() as db:
            row = (
                await db.execute(select(MediaUpload).where(MediaUpload.media_id == media_id))
            ).scalar_one_or_none()
        if not row:
            raise HTTPException(status_code=404, detail="Upload not found")
        return row

    async def create_media_upload(self, username: str, payload: CreateMediaUploadPayload) -> dict:
        """업로드 예약: 인가·크기 검증 → pending 행 생성 → 업로드 목적지 반환."""
        if payload.file_size <= 0:
            raise HTTPException(status_code=400, detail="file_size must be positive")
        if payload.file_size > LARGE_MEDIA_MAX_BYTES:
            raise HTTPException(status_code=413, detail="File too large")

        async with get_db() as db:
            await self._assert_media_upload_access(db, payload.conversation_id, username)
            media_id = uuid.uuid4().hex
            db.add(
                MediaUpload(
                    media_id=media_id,
                    room_id=payload.conversation_id,
                    owner=username,
                    declared_size=payload.file_size,
                    status="pending",
                )
            )
            await db.commit()

        storage = get_large_media_storage()
        presign_put = getattr(storage, "presign_put", None)
        if presign_put is not None:
            url, headers = await presign_put(media_id, expires_in=UPLOAD_URL_TTL_SEC)
            upload = {"url": url, "headers": headers, "requires_auth": False}
        else:
            # 로컬 백엔드: 서버 중계 PUT (Bearer 필요).
            upload = {
                "url": f"/media/uploads/{media_id}/content",
                "headers": {"Content-Type": "application/octet-stream"},
                "requires_auth": True,
            }
        return {"media_id": media_id, "upload": upload, "expires_in": UPLOAD_URL_TTL_SEC}

    async def relay_media_upload(
        self, username: str, media_id: str, stream: AsyncIterator[bytes]
    ) -> dict:
        """로컬 백엔드 전용: 요청 바디 스트림을 blob 으로 저장 (presign 대체)."""
        row = await self._get_media_upload(media_id)
        if row.owner != username:
            raise HTTPException(status_code=403, detail="Not the upload owner")
        if row.status != "pending":
            raise HTTPException(status_code=409, detail="Upload already completed")
        storage = get_large_media_storage()
        if getattr(storage, "presign_put", None) is not None:
            raise HTTPException(
                status_code=400,
                detail="Direct content upload is only available on the local backend",
            )

        limit = row.declared_size
        total = 0

        async def _limited() -> AsyncIterator[bytes]:
            nonlocal total
            async for chunk in stream:
                total += len(chunk)
                if total > limit:
                    raise _BodyTooLarge()
                yield chunk

        try:
            await storage.save_stream(media_id, _limited())
        except _BodyTooLarge:
            await storage.delete(media_id)
            raise HTTPException(status_code=413, detail="Body exceeds declared file_size") from None
        return {"media_id": media_id, "received": total}

    async def complete_media_upload(self, username: str, media_id: str) -> dict:
        """업로드 확정: 실제 저장 크기가 선언과 일치해야 ready 로 전환."""
        row = await self._get_media_upload(media_id)
        if row.owner != username:
            raise HTTPException(status_code=403, detail="Not the upload owner")
        if row.status == "ready":  # 재시도 안전(멱등)
            return {"media_id": media_id, "status": "ready", "file_size": row.declared_size}

        storage = get_large_media_storage()
        actual = await storage.head_size(media_id)
        if actual is None:
            raise HTTPException(status_code=409, detail="Blob has not been uploaded yet")
        if actual != row.declared_size:
            # 선언과 다른 blob 은 신뢰하지 않는다 — 지우고 재업로드 요구.
            await storage.delete(media_id)
            raise HTTPException(
                status_code=409,
                detail=f"Uploaded size {actual} does not match declared {row.declared_size}",
            )

        async with get_db() as db:
            db_row = (
                await db.execute(select(MediaUpload).where(MediaUpload.media_id == media_id))
            ).scalar_one()
            db_row.status = "ready"
            await db.commit()
        return {"media_id": media_id, "status": "ready", "file_size": actual}

    async def get_media_download_url(self, username: str, media_id: str) -> dict:
        """다운로드 URL 발급 — room 멤버만. ready 전에는 404."""
        row = await self._get_media_upload(media_id)
        if row.status != "ready":
            raise HTTPException(status_code=404, detail="Media not found")
        async with get_db() as db:
            await self._assert_media_download_access(db, row, username)

        storage = get_large_media_storage()
        presign_get = getattr(storage, "presign_get", None)
        if presign_get is not None:
            url = await presign_get(media_id, expires_in=DOWNLOAD_URL_TTL_SEC)
            requires_auth = False
        else:
            url = f"/media/uploads/{media_id}/content"
            requires_auth = True
        return {
            "download_url": url,
            "requires_auth": requires_auth,
            "expires_in": DOWNLOAD_URL_TTL_SEC,
            "file_size": row.declared_size,
        }

    async def open_media_content(
        self, username: str, media_id: str
    ) -> tuple[AsyncIterator[bytes], int]:
        """로컬 백엔드 전용 다운로드: 인가 후 (스트림, 크기) 반환."""
        row = await self._get_media_upload(media_id)
        if row.status != "ready":
            raise HTTPException(status_code=404, detail="Media not found")
        async with get_db() as db:
            await self._assert_media_download_access(db, row, username)
        storage = get_large_media_storage()
        if not hasattr(storage, "stream"):
            raise HTTPException(
                status_code=400,
                detail="Direct content download is only available on the local backend",
            )
        size = await storage.head_size(media_id)
        if size is None:
            raise HTTPException(status_code=404, detail="Media not found")
        return storage.stream(media_id), size
