"""레거시 평문 `users.password` → bcrypt 해시 일회성 마이그레이션 (SECURITY.md C-1).

왜 스크립트인가: 로그인 코드에 평문 폴백을 두면 "언젠가 지울 평문 비교 경로"가
영구히 남는다(passwords.py 설계 원칙). 대신 평문을 아는 지금 한 번에 해시로
바꾸고, 인증 경로에는 bcrypt 만 남긴다.

⚠️ 배포 순서: **코드 배포 전에** 돌린다. 새 `verify_credentials` 는 평문 row 를
검증하지 못하므로(verify → False), 마이그레이션 전에 배포하면 기존 사용자가
전원 401 이 된다.

멱등: 이미 bcrypt 인 row(`$2a$`/`$2b$`/`$2y$`)는 건너뛴다. 여러 번 돌려도 안전하고,
중단 후 재실행하면 남은 것만 처리한다.

    uv run python scripts/migrate_plaintext_passwords.py --dry-run   # 대상 수만 확인
    uv run python scripts/migrate_plaintext_passwords.py             # 실제 변환

DATABASE_URL 은 binu_server.db.session 이 읽는 값을 그대로 쓴다(.env 포함).
"""

from __future__ import annotations

import argparse
import asyncio

from sqlalchemy import select

from binu_server.db.models import User
from binu_server.db.session import get_db
from binu_server.security.passwords import (
    BCRYPT_MAX_BYTES,
    BcryptPasswordHasher,
    default_password_hasher,
)

# 한 트랜잭션에 몰지 않는다 — bcrypt cost 12 면 row 당 수백 ms 라, 큰 테이블에서
# 단일 트랜잭션은 락을 너무 오래 잡는다. 배치마다 커밋해 중단 후 재개도 가능하게.
_BATCH = 100


def _is_bcrypt(stored: str) -> bool:
    return bool(stored) and stored.startswith(("$2a$", "$2b$", "$2y$"))


async def migrate(dry_run: bool) -> tuple[int, int, int]:
    """(변환, 건너뜀, 변환불가) 개수를 돌려준다."""
    hasher = default_password_hasher()
    if not isinstance(hasher, BcryptPasswordHasher):  # pragma: no cover - 방어
        raise RuntimeError("운영 해셔가 bcrypt 가 아니다 — BCRYPT_ROUNDS/provider 확인")

    converted = skipped = unconvertible = 0
    async with get_db() as db:
        users = (await db.execute(select(User))).scalars().all()
        pending: list[User] = []
        for user in users:
            stored = user.password or ""
            if _is_bcrypt(stored):
                skipped += 1
                continue
            if len(stored.encode("utf-8")) > BCRYPT_MAX_BYTES:
                # bcrypt 가 조용히 절단할 값. 해시하면 "뒷부분 무시" 취약점을 그대로
                # 굳히므로 건드리지 않는다 — 해당 계정은 비밀번호 재설정으로 보낸다.
                print(f"  [SKIP] {user.username}: 평문이 {BCRYPT_MAX_BYTES}B 초과 — 재설정 필요")
                unconvertible += 1
                continue
            if not dry_run:
                user.password = hasher.hash(stored)
                pending.append(user)
            converted += 1

            if len(pending) >= _BATCH:
                db.add_all(pending)
                await db.commit()
                pending.clear()
                print(f"  ... {converted} 건 커밋")

        if pending:
            db.add_all(pending)
            await db.commit()

    return converted, skipped, unconvertible


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="쓰지 않고 대상 수만 센다",
    )
    args = parser.parse_args()

    converted, skipped, unconvertible = asyncio.run(migrate(args.dry_run))
    verb = "변환 예정" if args.dry_run else "변환"
    print(f"{verb}: {converted} · 이미 bcrypt: {skipped} · 변환 불가: {unconvertible}")
    if unconvertible:
        print("변환 불가 계정은 /auth/reset-password 로 재설정해야 로그인된다.")


if __name__ == "__main__":
    main()
