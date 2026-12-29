"""인증·사용자 메서드 (ConnectionManager 에서 추출한 AuthMixin).

왜: 모놀리스 ConnectionManager 에서 회원가입·로그인·사용자 조회 도메인 메서드를
떼어내 표면을 줄인다. 동작은 그대로 — 메서드 본문을 옮기기만 한다. ConnectionManager
가 이 Mixin 을 상속하므로 self.get_user_info 같은 self 호출은 런타임에 그대로 해결된다.

비밀번호(C-1): `users.password` 에는 **bcrypt 해시만** 저장한다. 평문은 이 계층을
넘어가지 않고, 비교도 `PasswordHasher.verify` 로만 한다 — `==` 평문 비교는 없다.

⚠️ 배포 순서: 이 코드는 평문 row 를 검증하지 못한다(verify 가 False). 기존 DB 가
있다면 배포 **전에** `scripts/migrate_plaintext_passwords.py` 를 돌려야 기존 사용자가
로그인할 수 있다. 스크립트는 멱등이다.
"""

import secrets

from sqlalchemy import func, select, update

from binu_server.db.account_secrets import new_account_secret
from binu_server.db.models import User
from binu_server.db.session import get_db
from binu_server.schemas import UserInfo
from binu_server.security.passwords import PasswordHasher, default_password_hasher
from binu_server.services import relationships
from binu_server.services.profile_validation import (
    generate_unique_handle,
    generate_unique_username,
    validate_handle,
    validate_username,
)


class AuthMixin:
    # 해셔는 인스턴스/클래스 속성으로 덮어쓸 수 있다(테스트 주입). None 이면 첫 사용
    # 시점에 env 기반 기본 해셔를 만든다 — import 시점에 BCRYPT_ROUNDS 를 읽지 않도록
    # 늦춰야 conftest 가 env 를 세팅할 틈이 있다.
    password_hasher: PasswordHasher | None = None

    @property
    def passwords(self) -> PasswordHasher:
        if self.password_hasher is None:
            AuthMixin.password_hasher = default_password_hasher()
        return self.password_hasher

    async def register_user(
        self,
        username: str,
        password: str | None = None,
        nickname: str = "",
        phone: str | None = None,
        handle: str | None = None,
    ) -> tuple[str, str | None]:
        """회원가입. 결과 코드와(정상이면) 최종 handle 을 함께 돌려준다.

        결과 코드:
          - "CREATED": 정상. 두 번째 값은 "handle	username" (둘 다 자동 생성일 수 있다).
          - "USERNAME_INVALID": username 정책 위반(라우터가 400 으로 매핑).
          - "ALREADY": username 중복.
          - "PHONE_TAKEN": phone 중복.
          - "HANDLE_INVALID": 사용자 입력 handle 정규식 위반(라우터가 400 으로 매핑).
          - "HANDLE_TAKEN": 사용자 입력 handle 충돌(라우터가 409 로 매핑).
        실패 시 두 번째 값은 None — 단, HANDLE_INVALID/USERNAME_INVALID 때는 사유
        문자열을 함께 노출한다.

        password 가 None 이면(휴대폰 로그인 가입, 2026-10-27) **아무도 모르는** 랜덤 값의
        bcrypt 해시를 저장한다. users.password 는 NOT NULL 이고, bcrypt 형식이라
        verify_credentials·마이그레이션 스크립트(_is_bcrypt)가 손대지 않는다. 구 앱
        `/login` 은 어떤 비밀번호로도 통과하지 못하고(401), 구 앱 비밀번호 찾기로 실제
        비밀번호를 정하면 그때부터 통한다. 예전 기본값 "default" 는 누구나 아는 값이라 뺐다.
        """
        # 아이디를 안 보내면 **서버가 만든다**(2026-08 전환). 로그인 식별자가 전화번호가
        # 되면서 사용자가 아이디를 고를 이유가 없어졌는데, 축 자체를 없앨 수는 없다 —
        # 비밀 1:1 방 id 와 모듈 NVS 슬롯 키가 이 값 위에 서 있다.
        auto_username = not (username or "").strip()
        if not auto_username:
            try:
                username = validate_username(username)
            except ValueError as exc:
                return ("USERNAME_INVALID", str(exc))

        normalized_handle: str | None = None
        if handle is not None and handle != "":
            try:
                normalized_handle = validate_handle(handle)
            except ValueError as exc:
                return ("HANDLE_INVALID", str(exc))

        async with get_db() as db:
            if auto_username:
                username = await generate_unique_username(db)
            # 시스템 안내 줄의 보낸 사람 이름(`chat_logs.from_user`) — 사람이 쓰면 탈퇴할 때 모든 방의 안내가 지워진다.
            if username.lower() == "system":
                return ("ALREADY", None)
            # username 중복 검사도 대소문자 무시 — "Bob"/"bob"/"BOB" 을 같은 username 으로.
            if (
                await db.execute(select(User).where(func.lower(User.username) == username.lower()))
            ).scalar_one_or_none() or await relationships.is_retired(db, username):
                return ("ALREADY", None)
            # 한 번호 = 한 계정. 앱 로직에서 막고, Postgres 부분 유니크 인덱스가 최종 방어.
            if (
                phone
                and (await db.execute(select(User).where(User.phone == phone))).scalar_one_or_none()
            ):
                return ("PHONE_TAKEN", None)
            if normalized_handle is not None:
                # handle 도 username 처럼 대소문자 무시. 저장된 옛 데이터(케이스 보존)와도
                # 충돌이 잡히도록 LOWER() 비교.
                if (
                    await db.execute(
                        select(User).where(func.lower(User.handle) == normalized_handle.lower())
                    )
                ).scalar_one_or_none():
                    return ("HANDLE_TAKEN", None)
            else:
                normalized_handle = await generate_unique_handle(db)

            db.add(
                User(
                    username=username,
                    # 평문은 여기서 끝난다 — DB 에는 bcrypt 해시만 들어간다(C-1).
                    # token_urlsafe(32) 는 43바이트라 bcrypt 72바이트 상한 안이다.
                    password=self.passwords.hash(
                        password if password is not None else secrets.token_urlsafe(32)
                    ),
                    nickname=nickname or username,
                    phone=phone or None,
                    handle=normalized_handle,
                )
            )
            # The user and fixed secret become durable together. A failure in
            # either write rolls back registration; login never fills gaps.
            await db.flush()
            db.add(new_account_secret(username))
            await db.commit()
            # 아이디를 서버가 만들었을 수 있으므로 함께 돌려준다 — 라우터가
            # 응답·토큰의 sub 로 그 값을 써야 한다.
            return ("CREATED", f"{normalized_handle}	{username}")

    async def verify_credentials(self, username: str, password: str) -> tuple[str, str | None]:
        """로그인 자격 확인. username 은 대소문자 무시.

        반환: ("OK", canonical_username) — 후속 토큰/세션엔 DB 저장값(원래 케이스)을 쓴다.
              ("NOT_REGISTERED", None) / ("INVALID_PASSWORD", None).

        저장된 해시가 낡은 형식/cost 면 **맞는 비밀번호를 받은 이 순간에만** 재해시한다.
        평문을 손에 쥐는 유일한 지점이라 여기 말고는 cost 를 올릴 방법이 없다.
        마이그레이션 안 된 레거시 평문 row 는 verify 가 False → INVALID_PASSWORD 다.
        """
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(func.lower(User.username) == username.lower()))
            ).scalar_one_or_none()
            if not user:
                return ("NOT_REGISTERED", None)
            if not self.passwords.verify(password, user.password):
                return ("INVALID_PASSWORD", None)
            canonical = user.username
            if self.passwords.needs_rehash(user.password):
                user.password = self.passwords.hash(password)
                db.add(user)
                await db.commit()
            return ("OK", canonical)

    async def find_user_by_phone(self, phone: str) -> tuple[str, str | None] | None:
        """정규화된 번호로 사용자 조회 → (username, handle). 없으면 None.

        ID 찾기가 쓴다. ORM 객체를 그대로 넘기면 세션 밖에서 lazy load 가 터지므로
        필요한 값만 튜플로 뽑아 돌려준다.
        """
        async with get_db() as db:
            user = (await db.execute(select(User).where(User.phone == phone))).scalar_one_or_none()
            if not user:
                return None
            return (user.username, user.handle)

    async def find_account_phone(self, username: str) -> tuple[str, str | None] | None:
        """대소문자 무시 조회 → (canonical_username, phone). 없으면 None.

        로그인 2단계와 비밀번호 찾기가 쓴다. canonical 은 DB 저장값(원래 케이스) —
        토큰 sub 와 후속 조회가 case-sensitive 라 반드시 이 값을 써야 한다.
        """
        async with get_db() as db:
            user = (
                await db.execute(
                    select(User).where(func.lower(User.username) == (username or "").lower())
                )
            ).scalar_one_or_none()
            if not user:
                return None
            return (user.username, user.phone)

    async def set_password(self, username: str, new_password: str) -> bool:
        """대소문자 무시로 찾아 비밀번호 교체. 성공 True, 사용자 없음 False.

        비밀번호 재설정은 평문 row 의 정규 탈출구이기도 하다 — 어떤 형식이 저장돼
        있었든 교체 후에는 bcrypt 해시다.
        """
        async with get_db() as db:
            user = (
                await db.execute(
                    select(User).where(func.lower(User.username) == (username or "").lower())
                )
            ).scalar_one_or_none()
            if not user:
                return False
            user.password = self.passwords.hash(new_password)
            db.add(user)
            await db.commit()
            return True

    async def get_session_epoch(self, username: str) -> int | None:
        """계정의 현재 로그인 세대. 계정이 없으면 None (대소문자 정확 일치).

        토큰 검증 경로(api/deps.py::require_current_session)가 요청마다 부른다. 여기서만
        DB 를 보는 이유는 api/deps.py 주석에 적어 두었다 — 프로세스 로컬 캐시를 두면
        워커를 늘리는 순간 정책이 샌다.
        """
        async with get_db() as db:
            epoch = (
                await db.execute(select(User.session_epoch).where(User.username == username))
            ).scalar_one_or_none()
            return None if epoch is None else int(epoch)

    async def is_retired_username(self, username: str) -> bool:
        async with get_db() as db:
            return await relationships.is_retired(db, username)

    async def begin_new_session(self, username: str) -> int:
        """로그인 세대를 +1 하고 새 값을 돌려준다. 계정이 없으면 0.

        단일 세션 정책(2026-09-08)의 심장이다. `/login/verify` 가 토큰을 만들기 **전에**
        불러야 한다 — 새 토큰에는 여기서 나온 값이 실려야 하고, 그 순간 이전 기기의
        토큰은 세대가 어긋나 무효가 된다.

        ⚠️ 파이썬에서 읽고 더하지 않고 SQL 로 `session_epoch + 1` 을 시킨다. 두 기기가
        거의 동시에 로그인을 마치면 read-modify-write 는 둘 다 같은 값을 읽어 같은
        세대를 발급할 수 있고, 그러면 **둘 다 살아남아** 정책이 그대로 뚫린다.
        """
        async with get_db() as db:
            new_epoch = (
                await db.execute(
                    update(User)
                    .where(User.username == username)
                    .values(session_epoch=User.session_epoch + 1)
                    .returning(User.session_epoch)
                )
            ).scalar_one_or_none()
            await db.commit()
            return 0 if new_epoch is None else int(new_epoch)

    async def get_user_info(self, username: str) -> UserInfo | None:
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                return None
            return UserInfo(
                username=user.username,
                password=user.password,
                extra=user.extra,
                nickname=user.nickname,
            )

    async def get_display_identity(self, username: str) -> tuple[str, str | None]:
        """표시명(nickname)과 고유번호(handle). 로그인 응답이 쓴다.

        아이디가 서버 생성값이 된 뒤로 앱은 username 을 표시명으로 재사용할 수 없다.
        한 번의 조회로 둘 다 돌려준다 — 로그인 경로라 왕복을 늘리고 싶지 않다.
        """
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            if not user:
                return username, None
            return (user.nickname or username), user.handle

    async def _get_nickname(self, username: str) -> str:
        info = await self.get_user_info(username)
        return info.nickname if info and info.nickname else username

    async def _get_handle(self, username: str) -> str | None:
        async with get_db() as db:
            user = (
                await db.execute(select(User).where(User.username == username))
            ).scalar_one_or_none()
            return user.handle if user else None
