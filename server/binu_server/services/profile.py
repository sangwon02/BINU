"""내 프로필 도메인 메서드 (ProfileMixin).

왜: GET /me / PATCH /me/handle / PATCH /me/nickname / GET /handle/suggest 의 핵심
로직을 한 곳에 모은다. 다른 도메인 Mixin 과 동일하게 ConnectionManager 가 이 Mixin
을 상속하므로 self.* 공유 헬퍼는 런타임에 그대로 해결된다.

검증 규칙은 binu_server.services.profile_validation 에 단일화되어 있다.
"""

from pathlib import Path

from fastapi import HTTPException
from sqlalchemy import func, select

from binu_server.db.models import User
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.services import relationships
from binu_server.services.profile_validation import (
    generate_unique_handle,
    validate_bio,
    validate_handle,
    validate_nickname,
    validate_username,
)

# 이 서버가 아는 기능 (2026-10-31) — `GET /me` 의 `features` 로 싣는다. 새 앱은 이 목록으로 화면을
# 켜고 끈다(예: 연락처로 친구 자동 추가 물음 · 설정 행). 따로 시험 요청을 보내 알아보면 하루 한도를
# 쓰거나(연락처 맞추기) 404 를 다뤄야 해서, 앱이 이미 받는 `/me` 에 얹는다. 옛 앱은 모르는 칸을 버리고,
# 옛 서버는 칸이 없다(= 기능 없음).
SERVER_FEATURES: tuple[str, ...] = (
    "contacts_sync",
    # 일반 단톡에 내가 추가한 공개 계정도 초대할 수 있다 (2026-11-05). 옛 서버는 그 초대가 403 이라,
    # 새 앱은 이 표시로 서버가 받아 주는지 안다.
    "group_invite_public",
    # 회원 탈퇴(DELETE /me) · 사용자 신고(POST /reports) (2026-12-10).
    "account_delete",
    "user_report",
)


def _serialize_me(user: User) -> dict:
    return {
        "username": user.username,
        "handle": user.handle,
        "nickname": user.nickname or "",
        "bio": user.bio or "",
        "phone": user.phone,
        "profile_image_url": user.profile_image_url,
        "handle_changed_at": (
            user.handle_changed_at.isoformat() if user.handle_changed_at else None
        ),
        # 비공개 계정 (2026-10-27). 새 앱은 이 칸이 오는지로 차단 · 비공개 기능을 켠다(옛 서버는
        # 칸이 없다). 옛 앱은 모르는 칸을 버린다.
        "is_private": bool(user.is_private),
        "features": list(SERVER_FEATURES),
    }


class ProfileMixin:
    async def get_me(self, username: str) -> dict:
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")
            return _serialize_me(user)

    async def change_privacy(self, username: str, is_private: bool) -> dict:
        """비공개 계정 켜기 · 끄기 (PATCH /me/privacy · 2026-10-27).

        Follow 행은 건드리지 않는다 — 요청은 "비공개 계정으로 들어온, 내가 되걸지 않은 행" 으로
        판정하므로(`services/relationships.py`) 뜻만 바뀐다. 켜면 친구 아닌 팔로워가 다시 승인
        대기가 되고, 끄면 대기 중이던 요청이 모두 승인된 것과 같다. WS 이벤트는 보내지 않는다.
        """
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")
            user.is_private = bool(is_private)
            await db.commit()
            return {"is_private": bool(user.is_private)}

    async def change_handle(self, username: str, new_handle: str) -> dict:
        try:
            normalized = validate_handle(new_handle)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")

            # 본인이 이미 같은 handle 을 점유 중이면 no-op (handle_changed_at 갱신 안 함).
            if user.handle == normalized:
                return {
                    "handle": user.handle,
                    "handle_changed_at": (
                        user.handle_changed_at.isoformat() if user.handle_changed_at else None
                    ),
                }

            # 다른 사용자가 점유 중인지 확인 (대소문자 무시).
            conflict = (
                await db.execute(
                    select(User).where(
                        func.lower(User.handle) == normalized.lower(),
                        User.username != username,
                    )
                )
            ).scalar_one_or_none()
            if conflict:
                raise HTTPException(status_code=409, detail="handle already taken")

            user.handle = normalized
            user.handle_changed_at = now_utc()
            db.add(user)
            await db.commit()
            await db.refresh(user)
            return {
                "handle": user.handle,
                "handle_changed_at": (
                    user.handle_changed_at.isoformat() if user.handle_changed_at else None
                ),
            }

    async def change_nickname(self, username: str, new_nickname: str) -> dict:
        try:
            normalized = validate_nickname(new_nickname)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")
            user.nickname = normalized
            db.add(user)
            await db.commit()
            await db.refresh(user)
            return {"nickname": user.nickname or ""}

    async def change_bio(self, username: str, new_bio: str | None) -> dict:
        try:
            normalized = validate_bio(new_bio)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")
            # 빈 문자열은 DB 에 NULL 로 저장(인터페이스는 빈 문자열로 노출).
            user.bio = normalized or None
            db.add(user)
            await db.commit()
            await db.refresh(user)
            return {"bio": user.bio or ""}

    async def save_profile_image(self, username: str, image_bytes: bytes, content_type: str) -> dict:
        """프로필 사진 업로드 — 256×256 정사각 crop 후 JPEG 로 저장.

        검증: image/jpeg / image/png / image/webp 만 허용. 최대 500KB.
        저장 위치: server/uploads/profiles/{username}.jpg
        DB: users.profile_image_url = '/static/profiles/{username}.jpg?v={unix_ts}'
        """
        import time
        from io import BytesIO

        ALLOWED = {"image/jpeg", "image/png", "image/webp"}
        if content_type not in ALLOWED:
            raise HTTPException(
                status_code=400,
                detail="허용되는 형식: image/jpeg, image/png, image/webp",
            )
        if len(image_bytes) > 500 * 1024:
            raise HTTPException(status_code=400, detail="이미지는 500KB 이하만 허용됩니다.")

        # Pillow — 동기 라이브러리. crop + 재인코딩.
        try:
            from PIL import Image
        except ImportError as exc:
            raise HTTPException(status_code=500, detail="server missing Pillow") from exc

        try:
            img = Image.open(BytesIO(image_bytes))
            img.verify()  # 손상된 이미지 차단
            img = Image.open(BytesIO(image_bytes))  # verify() 후 재open 필요
            img = img.convert("RGB")
            # 중앙 정사각 crop → 256x256 resize.
            w, h = img.size
            side = min(w, h)
            left = (w - side) // 2
            top = (h - side) // 2
            img = img.crop((left, top, left + side, top + side)).resize(
                (256, 256), Image.LANCZOS
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail="이미지를 처리할 수 없습니다.") from exc

        uploads = Path(__file__).resolve().parent.parent.parent / "uploads" / "profiles"
        uploads.mkdir(parents=True, exist_ok=True)
        path = uploads / f"{username}.jpg"
        img.save(path, format="JPEG", quality=85, optimize=True)

        ts = int(time.time())
        url = f"/static/profiles/{username}.jpg?v={ts}"

        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")
            user.profile_image_url = url
            db.add(user)
            await db.commit()
        return {"profile_image_url": url}

    async def delete_profile_image(self, username: str) -> dict:
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                raise HTTPException(status_code=404, detail="User not found")
            user.profile_image_url = None
            db.add(user)
            await db.commit()

        self.unlink_profile_image(username)
        return {"profile_image_url": None}

    def unlink_profile_image(self, username: str) -> None:
        """프로필 사진 파일 지우기 — 없어도 무시."""
        uploads = Path(__file__).resolve().parent.parent.parent / "uploads" / "profiles"
        (uploads / f"{username}.jpg").unlink(missing_ok=True)

    async def suggest_handle(self) -> dict:
        async with get_db() as db:
            return {"handle": await generate_unique_handle(db)}

    async def check_handle_available(self, requester: str, handle: str) -> dict:
        """@핸들 사전 중복확인 — 프로필/친구추가 화면이 입력 중에 부른다. **Bearer 필수.**

        응답: {"available": bool, "reason": "EMPTY"|"INVALID"|"SELF"|"TAKEN"|None,
               "message": str|None}
        판정 순서: EMPTY -> INVALID -> SELF -> TAKEN.

        ⚠️ 응답에 **소유자 정보를 절대 싣지 않는다**(username / nickname / 프로필 이미지).
        핸들 하나로 "그게 누구인지" 를 되꺼낼 수 있으면 이 엔드포인트가 곧 사용자 열거
        수단이 된다. 여기서 나가는 것은 '쓸 수 있다 / 없다' 뿐이다.
        Bearer 를 요구하는 것도 같은 이유다 — 계정 없는 사람이 핸들 공간을 훑지 못하게 한다.
        """
        normalized = (handle or "").strip()
        if not normalized:
            return {"available": False, "reason": "EMPTY", "message": None}
        try:
            normalized = validate_handle(normalized)
        except ValueError as exc:
            return {"available": False, "reason": "INVALID", "message": str(exc)}
        async with get_db() as db:
            owner = (
                await db.execute(select(User).where(func.lower(User.handle) == normalized.lower()))
            ).scalar_one_or_none()
            if owner is None:
                return {"available": True, "reason": None, "message": None}
            # 내가 이미 쓰는 핸들이면 '사용 중' 이 아니라 '그대로 두면 된다' 다.
            if owner.username == requester:
                return {"available": True, "reason": "SELF", "message": None}
            return {
                "available": False,
                "reason": "TAKEN",
                "message": "이미 사용 중인 고유번호예요.",
            }

    async def check_username_available(self, username: str) -> dict:
        """가입 화면의 "중복확인" 버튼이 호출. 인증 불필요.

        응답: {"available": bool, "reason": "EMPTY"|"TOO_SHORT"|"INVALID"|"TAKEN"}
        형식 위반(빈값/길이부족/문자집합)도 available=False 로 알려 클라가 안내 메시지를
        분기한다. INVALID 는 사유가 여러 가지(대문자/허용 외 문자/30자 초과)라 서버가
        고른 한국어 문구를 "message" 로 함께 실어 준다 — 클라가 다시 판정하지 않도록.

        순서: EMPTY → TOO_SHORT → INVALID → TAKEN. 길이 부족을 먼저 보는 이유는
        입력 중(타이핑 중)인 상태를 "잘못된 아이디" 로 몰아붙이지 않기 위해서다.
        """
        normalized = (username or "").strip()
        if not normalized:
            return {"available": False, "reason": "EMPTY"}
        if len(normalized) < 4:
            return {"available": False, "reason": "TOO_SHORT"}
        try:
            normalized = validate_username(normalized)
        except ValueError as exc:
            return {"available": False, "reason": "INVALID", "message": str(exc)}
        async with get_db() as db:
            # username 은 대소문자 무시 — "Bob" 과 "bob" 을 같은 것으로 본다.
            # 저장된 값(대소문자 보존)을 lower() 로 정규화 후 비교.
            existing = (
                await db.execute(
                    select(User).where(func.lower(User.username) == normalized.lower())
                )
            ).scalar_one_or_none()
            if existing or await relationships.is_retired(db, normalized):
                return {"available": False, "reason": "TAKEN"}
            return {"available": True}
