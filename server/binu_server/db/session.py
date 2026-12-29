import os
import time
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlmodel import SQLModel

load_dotenv()

# PostgreSQL 연결 URL (환경변수에서 가져오기)
DATABASE_URL = os.getenv(
    "DATABASE_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/klavdb"
)

# SQLite 는 로컬 개발용 · 배포는 항상 PostgreSQL(asyncpg).
# SQLite 는 pool_size / max_overflow / pool_pre_ping 지원 안 함(단일 파일).
IS_SQLITE = DATABASE_URL.startswith("sqlite")

# 비동기 엔진 생성
if IS_SQLITE:
    engine = create_async_engine(
        DATABASE_URL,
        echo=False,
        hide_parameters=True,
        connect_args={"check_same_thread": False},
    )
else:
    engine = create_async_engine(
        DATABASE_URL,
        echo=False,  # SQL 로그 출력 (개발 시 True로 설정)
        hide_parameters=True,  # DB 예외 메시지에 계정 비밀/자격 증명을 싣지 않는다.
        pool_pre_ping=True,  # 연결 유효성 검사
        pool_size=10,
        max_overflow=20,
    )

# 세션 팩토리
AsyncSessionLocal = async_sessionmaker(
    engine, class_=AsyncSession, expire_on_commit=False, autocommit=False, autoflush=False
)

# Base 클래스 — SQLModel 로 통일. 기존 소비자 호환을 위해 별칭 유지.
Base = SQLModel


# 세션 컨텍스트 매니저
@asynccontextmanager
async def get_db():
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()


# 테이블 생성
def _repair_legacy_schema(sync_conn):
    """device_id 컬럼이 없는 **구버전** devices 테이블만 v2 형태로 재생성한다.

    2026-08-09 · 여기 있던 파괴적 구문 두 개를 걷어냈다:

    1. 조건 없는 `DROP INDEX IF EXISTS idx_device_username`.
       이 인덱스는 **현행 모델**이 선언한 것인데(models.py::Device), 이 함수는 부팅마다
       돌고 `create_all(checkfirst=True)` 는 이미 있는 테이블을 인덱스까지 통째로
       건너뛴다 — 즉 운영 DB 에서는 부팅할 때마다 지워지고 다시는 안 생겼다.
       (레거시 복구와도 무관하다: 아래 `DROP TABLE devices CASCADE` 가 어차피
        그 테이블의 인덱스를 같이 없앤다.) 인덱스 보증은
       `_ensure_binu3_lite_v2_columns` 의 `CREATE INDEX IF NOT EXISTS` 로 옮겼다.

    2. `DROP TABLE read_receipts CASCADE`.
       read_receipts 는 폐기 테이블이 아니라 현행 모델(models.py::ReadReceipt)이고,
       백업도 없이 통째로 사라졌다. read_receipts 가 devices 에 걸어 둔 것은 FK 제약
       하나뿐이라(`device_id ... ondelete="SET NULL"`) 아래 `DROP TABLE devices
       CASCADE` 가 그 **제약만** 떼어낸다 — CASCADE 는 의존 제약/뷰를 지우지 의존
       테이블을 지우지 않는다. 그래서 미리 지울 이유가 없다.
       (대가: 재생성된 devices 를 가리키는 FK 는 되살아나지 않는다. create_all 이
        기존 read_receipts 를 건너뛰기 때문. 제약 하나보다 영수증 데이터가 중요하다.)
    """
    inspector = inspect(sync_conn)

    if not inspector.has_table("devices"):
        return

    device_columns = {column["name"] for column in inspector.get_columns("devices")}
    if "device_id" in device_columns:
        return

    # 백업 이름은 절대 재사용하지 않는다. 예전엔 기존 백업을 DROP 하고 같은 이름으로
    # 다시 떴는데, 이 경로가 두 번 도는 상황에서는 1회차에 떠 둔 **유일한** 원본
    # 사본까지 날아간다. 이미 있으면 epoch 접미사를 붙여 나란히 남긴다.
    backup_table = "devices_legacy_backup"
    if inspector.has_table(backup_table):
        backup_table = f"devices_legacy_backup_{int(time.time())}"

    sync_conn.execute(text(f"CREATE TABLE {backup_table} AS TABLE devices"))
    sync_conn.execute(text("DROP TABLE devices CASCADE"))
    print(
        "Detected legacy devices table without device_id; "
        f"copied it to {backup_table} and recreated the v2 devices table."
    )


# ---------------------------------------------------------------------------
# Postgres 스키마 헬퍼
#
# `init_db` 는 컨테이너가 뜰 때마다 실행된다 — 여기 있는 모든 DDL 은 **몇 번을
# 돌려도 같은 결과**여야 한다. Postgres 는 `ADD COLUMN IF NOT EXISTS` 는 주지만
# `ALTER COLUMN ... TYPE ... IF ...` 는 없어서, 타입/제약을 바꾸는 건 카탈로그
# (information_schema) 를 먼저 보고 필요할 때만 실행한다. 불필요한 DDL 을 안
# 돌리면 부팅 때 잡는 ACCESS EXCLUSIVE 락 시간도 같이 줄어든다.
# ---------------------------------------------------------------------------

# 그룹 ID 는 클라이언트가 발급한다 — `g_<hex64>`(66자) · `sg_<hex64>`(67자).
# (docs/GROUP_ID_SIGNAL_PARITY.md · schemas/conversations.py 의 pattern 과 동일)
# 기존 VARCHAR(20)/VARCHAR(64) 로는 Postgres 에서 StringDataRightTruncation 이 난다
# (SQLite 는 길이를 무시해서 테스트가 조용히 통과한다 — 그래서 못 잡혔다).
# 여유를 둬 80 으로 통일한다.
ROOM_ID_MAX_LENGTH = 80


def _pg_column_info(sync_conn, table: str, column: str) -> dict | None:
    """컬럼이 실제 DB 에 있는지 · varchar 길이 · nullable · default 를 본다.

    없으면 None. `character_maximum_length` 는 varchar 가 아닐 때(TEXT/BOOLEAN 등)
    NULL 이라 그대로 None 으로 돌려준다.
    """
    row = sync_conn.execute(
        text("""
            SELECT character_maximum_length, is_nullable, column_default
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = :table_name
              AND column_name = :column_name
            """),
        {"table_name": table, "column_name": column},
    ).first()
    if row is None:
        return None
    return {"varchar_len": row[0], "nullable": row[1] == "YES", "default": row[2]}


def _pg_widen_varchar(sync_conn, table: str, column: str, length: int) -> bool:
    """varchar 컬럼을 넓힌다. 컬럼이 없거나 이미 충분히 넓으면 아무것도 안 한다.

    varchar 를 **늘리기만** 하므로 Postgres 는 테이블 재작성을 하지 않는다(축소는
    금지 — 데이터가 잘린다). 그래서 이 함수는 절대 길이를 줄이지 않는다.
    """
    info = _pg_column_info(sync_conn, table, column)
    if info is None or info["varchar_len"] is None or info["varchar_len"] >= length:
        return False
    sync_conn.execute(
        text(f'ALTER TABLE "{table}" ALTER COLUMN "{column}" TYPE VARCHAR({length})')
    )
    return True


def _pg_drop_not_null(sync_conn, table: str, column: str) -> bool:
    """NOT NULL 을 푼다(컬럼은 남긴다). 이미 nullable 이거나 없으면 no-op."""
    info = _pg_column_info(sync_conn, table, column)
    if info is None or info["nullable"]:
        return False
    sync_conn.execute(text(f'ALTER TABLE "{table}" ALTER COLUMN "{column}" DROP NOT NULL'))
    return True


def _pg_set_default(sync_conn, table: str, column: str, expr: str) -> bool:
    """서버 DEFAULT 를 건다. 이미 default 가 있거나 컬럼이 없으면 no-op."""
    info = _pg_column_info(sync_conn, table, column)
    if info is None or info["default"] is not None:
        return False
    sync_conn.execute(text(f'ALTER TABLE "{table}" ALTER COLUMN "{column}" SET DEFAULT {expr}'))
    return True


# rooms.id 를 FK 로 참조하는 컬럼 — 2026-08-09 전수 조사 결과.
#
#   현행 모델(db/models.py):
#     room_members.room_id · room_invites.room_id · chat_logs.room_id ·
#     conversation_policies.room_id · outbound_messages.room_id · media_uploads.room_id
#
#   모델에서는 폐기됐지만 **운영 DB 에는 그대로 남아 있는** 레거시 테이블
#   (우리는 테이블을 DROP 하지 않는다 — 데이터 보존):
#     secret_conversation_keys · per_sender_keys · secret_group_rooms ·
#     secret_group_gkek_wraps · secret_group_sender_keys · secret_group_member_join_epochs
#
# 부모(rooms.id) 만 넓히고 자식을 안 넓히면 그룹방 생성은 되는데 첫 메시지
# INSERT 가 truncation 으로 죽는다 — 반드시 같이 넓혀야 한다.
_KNOWN_ROOM_ID_FK_COLUMNS = (
    ("room_members", "room_id"),
    ("room_invites", "room_id"),
    ("chat_logs", "room_id"),
    ("conversation_policies", "room_id"),
    ("outbound_messages", "room_id"),
    ("media_uploads", "room_id"),
    ("secret_conversation_keys", "room_id"),
    ("per_sender_keys", "room_id"),
    ("secret_group_rooms", "room_id"),
    ("secret_group_gkek_wraps", "room_id"),
    ("secret_group_sender_keys", "room_id"),
    ("secret_group_member_join_epochs", "room_id"),
)


def _pg_discover_room_id_fk_columns(sync_conn) -> set[tuple[str, str]]:
    """pg_constraint 에서 rooms.id 를 참조하는 (테이블, 컬럼) 을 실제로 훑는다.

    위 하드코딩 목록만 믿지 않는 이유: 운영 DB 에는 우리가 모르는 오래된 테이블이
    남아 있을 수 있고, 부모만 넓히고 그런 자식을 빠뜨리면 그 경로에서만 조용히
    truncation 이 난다. 카탈로그 기준으로 한 번 더 합집합을 뜬다.
    """
    rows = sync_conn.execute(text("""
            SELECT child.relname, child_attr.attname
            FROM pg_constraint con
            JOIN pg_class child ON child.oid = con.conrelid
            JOIN pg_attribute child_attr
              ON child_attr.attrelid = con.conrelid AND child_attr.attnum = ANY(con.conkey)
            JOIN pg_attribute parent_attr
              ON parent_attr.attrelid = con.confrelid AND parent_attr.attnum = ANY(con.confkey)
            WHERE con.contype = 'f'
              AND con.confrelid = 'rooms'::regclass
              AND parent_attr.attname = 'id'
              AND array_length(con.conkey, 1) = 1
            """)).fetchall()
    return {(row[0], row[1]) for row in rows}


def _pg_drop_constraint(sync_conn, table: str, constraint: str) -> None:
    """제약이 있으면 떼고, 없으면 아무것도 안 한다.

    `init_db` 는 컨테이너가 뜰 때마다 도므로 여기 DDL 은 몇 번을 돌려도 같은 결과여야
    한다. Postgres 에는 `DROP CONSTRAINT IF EXISTS` 가 있지만, 카탈로그를 먼저 보면
    불필요한 ACCESS EXCLUSIVE 락을 아예 잡지 않는다 (이 파일 상단 주석의 규율).
    """
    exists = sync_conn.execute(
        text(
            """
            SELECT 1 FROM pg_constraint con
            JOIN pg_class rel ON rel.oid = con.conrelid
            WHERE rel.relname = :table AND con.conname = :constraint
            """
        ),
        {"table": table, "constraint": constraint},
    ).first()
    if exists is None:
        return
    sync_conn.execute(text(f'ALTER TABLE "{table}" DROP CONSTRAINT "{constraint}"'))


def _widen_room_id_columns(sync_conn):
    """rooms.id + 이를 참조하는 모든 FK 컬럼을 VARCHAR(80) 으로 넓힌다 (P0-4).

    순서: **자식 먼저 · 부모 나중**. 어느 순서든 varchar 확장은 서로 호환되지만,
    자식이 먼저 넓어져 있어야 부모 확장 직후 곧바로 66~67자 방이 들어와도
    자식 INSERT 가 안전하다. 이 함수는 `init_db` 의 `engine.begin()` 트랜잭션
    안에서 돌기 때문에 중간에 실패하면 전부 롤백된다 — 반쪽 스키마가 남지 않는다.
    """
    targets = set(_KNOWN_ROOM_ID_FK_COLUMNS) | _pg_discover_room_id_fk_columns(sync_conn)
    for table, column in sorted(targets):
        _pg_widen_varchar(sync_conn, table, column, ROOM_ID_MAX_LENGTH)
    _pg_widen_varchar(sync_conn, "rooms", "id", ROOM_ID_MAX_LENGTH)


def _ensure_binu3_lite_v2_columns(sync_conn):
    # Existing legacy PostgreSQL tables are missing several columns that the v2 ORM
    # now selects. Add them in-place so create_all() can keep using the same tables.
    sync_conn.execute(text("""
            ALTER TABLE rooms
            ADD COLUMN IF NOT EXISTS conversation_type VARCHAR(20),
            ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS last_message_kind VARCHAR(20)
            """))
    # backfill 은 **NULL 인 행만** 건드린다. WHERE 없는 전면 UPDATE 는 값이 안 바뀌어도
    # Postgres 가 모든 행의 새 튜플 버전을 써서, 부팅 한 번마다 테이블 전체 크기만큼
    # dead tuple 이 쌓이고(autovacuum 부담) 그 시간 내내 첫 ALTER 가 잡은
    # ACCESS EXCLUSIVE 락이 rooms/room_members 를 막는다 — 부팅 시간이 O(행 수) 가 된다.
    # 첫 부팅 이후에는 0행이라 사실상 no-op 이다. (이 파일 상단 idempotency 원칙)
    sync_conn.execute(text("""
            UPDATE rooms SET conversation_type = 'normal' WHERE conversation_type IS NULL
            """))
    sync_conn.execute(text("""
            UPDATE rooms SET updated_at = created_at WHERE updated_at IS NULL
            """))
    sync_conn.execute(text("ALTER TABLE rooms ALTER COLUMN conversation_type SET DEFAULT 'normal'"))
    sync_conn.execute(text("ALTER TABLE rooms ALTER COLUMN conversation_type SET NOT NULL"))

    # 그룹방 확장 컬럼 (additive). 기존 normal/secret 행은 NULL/default 로 유지.
    sync_conn.execute(text("""
            ALTER TABLE rooms
            ADD COLUMN IF NOT EXISTS owner_username VARCHAR(100),
            ADD COLUMN IF NOT EXISTS title VARCHAR(255),
            ADD COLUMN IF NOT EXISTS notice TEXT,
            ADD COLUMN IF NOT EXISTS notice_set_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS notice_set_by VARCHAR(100),
            ADD COLUMN IF NOT EXISTS image_url VARCHAR(500),
            ADD COLUMN IF NOT EXISTS description TEXT,
            ADD COLUMN IF NOT EXISTS is_owner_only_post BOOLEAN,
            ADD COLUMN IF NOT EXISTS max_members INTEGER
            """))
    sync_conn.execute(text("""
            UPDATE rooms SET is_owner_only_post = FALSE WHERE is_owner_only_post IS NULL
            """))
    sync_conn.execute(text("""
            UPDATE rooms SET max_members = 1000 WHERE max_members IS NULL
            """))
    sync_conn.execute(
        text("ALTER TABLE rooms ALTER COLUMN is_owner_only_post SET DEFAULT FALSE")
    )
    sync_conn.execute(text("ALTER TABLE rooms ALTER COLUMN is_owner_only_post SET NOT NULL"))
    sync_conn.execute(text("ALTER TABLE rooms ALTER COLUMN max_members SET DEFAULT 1000"))
    sync_conn.execute(text("ALTER TABLE rooms ALTER COLUMN max_members SET NOT NULL"))

    # RoomMember.role (그룹방 권한). 기존 행은 default "member".
    sync_conn.execute(text("""
            ALTER TABLE room_members
            ADD COLUMN IF NOT EXISTS role VARCHAR(20)
            """))
    sync_conn.execute(text("UPDATE room_members SET role = 'member' WHERE role IS NULL"))
    sync_conn.execute(text("ALTER TABLE room_members ALTER COLUMN role SET DEFAULT 'member'"))
    sync_conn.execute(text("ALTER TABLE room_members ALTER COLUMN role SET NOT NULL"))

    # RoomMember.copresence_required — 그룹 방의 동시 접속 요구.
    # (1:1 은 P2-CD Step 2 에서 peer_kauthor_meta 로 이관됐다.)
    sync_conn.execute(text("""
            ALTER TABLE room_members
            ADD COLUMN IF NOT EXISTS copresence_required BOOLEAN
            """))
    sync_conn.execute(text("""
            UPDATE room_members
            SET copresence_required = FALSE
            WHERE copresence_required IS NULL
            """))
    sync_conn.execute(
        text("ALTER TABLE room_members ALTER COLUMN copresence_required SET DEFAULT FALSE")
    )
    sync_conn.execute(
        text("ALTER TABLE room_members ALTER COLUMN copresence_required SET NOT NULL")
    )

    sync_conn.execute(text("""
            ALTER TABLE chat_logs
            ADD COLUMN IF NOT EXISTS message_kind VARCHAR(20),
            ADD COLUMN IF NOT EXISTS disappear_mode VARCHAR(20),
            ADD COLUMN IF NOT EXISTS expire_after_sec INTEGER,
            ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS secret_payload_ref TEXT,
            ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS reply_to_message_id INTEGER
            """))
    # Phase 6 (2026-08-03) · 미디어 관련 컬럼 · 승인 상태 컬럼은 **모델에서만** 폐기했다.
    #
    # 2026-08-09 · 여기 있던 `ALTER TABLE chat_logs DROP COLUMN ...` 6건과
    # `DROP TABLE media_access_requests` 를 **삭제했다**. 이 함수는 컨테이너가 뜰
    # 때마다 도는데, 그 상태로 운영 DB 에 배포하면 기존 그룹방 미디어 메시지의
    # media_url · thumbnail_url 이 부팅 즉시 **복구 불가로** 사라진다. 원래 주석이
    # 전제한 "개발 DB fresh 재기동" 이 더 이상 성립하지 않는다.
    #
    # 모델에 없는 컬럼은 ORM 의 SELECT/INSERT 대상이 아니라 DB 에 남아 있어도 무해하다.
    # 되돌릴 수 없는 파괴 대신 **보존**을 택한다. 정말 지워야 할 때가 오면 백업을 뜬
    # 뒤 일회성 마이그레이션으로 지운다 — 부팅 경로에서 할 일이 아니다.
    #
    # 다만 남겨 둔 컬럼이 NOT NULL 이면 모델이 값을 안 넣으므로 INSERT 가
    # NotNullViolation 으로 죽는다. models.py · normal_e2ee.py 의 전 커밋 이력을
    # 훑어 "현재도 살아 있는 테이블에서 제거된 NOT NULL 컬럼" 을 전수 확인한 결과
    # 아래 3개뿐이다:
    #   chat_logs.protected_media · normal_media_attachments.size ·
    #   normal_media_attachments.content_type
    # (나머지 media_url · thumbnail_url · mime_type · file_size ·
    #  media_access_status · users.friend_code 등은 모두 nullable 이라 무해)
    #
    # protected_media 는 bool 이라 의미를 보존한 채 DEFAULT FALSE 로 방어한다.
    # normal_media_attachments 쪽 둘은 아래 Phase 6 블록에서 DROP NOT NULL 로 푼다.
    _pg_set_default(sync_conn, "chat_logs", "protected_media", "FALSE")
    # media_access_requests 테이블도 같은 이유로 남겨 둔다 — 라우터/모델이 이미
    # 없어서 아무도 읽고 쓰지 않는다.

    sync_conn.execute(text("""
            ALTER TABLE users
            ADD COLUMN IF NOT EXISTS phone VARCHAR(20),
            ADD COLUMN IF NOT EXISTS handle VARCHAR(30),
            ADD COLUMN IF NOT EXISTS handle_changed_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS bio VARCHAR(150),
            ADD COLUMN IF NOT EXISTS profile_image_url VARCHAR(500),
            ADD COLUMN IF NOT EXISTS session_epoch INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT FALSE
            """))
    # is_private: 비공개 계정(2026-10-27). session_epoch 와 같은 이유로 NOT NULL DEFAULT —
    # 기존 계정은 전부 공개(FALSE)로 채워지고, 상수 default 라 테이블 재작성이 없다.
    # 옛 서버로 되돌려도 이 컬럼을 읽지 않고, 옛 서버의 INSERT 는 default 를 받는다.
    # session_epoch: 단일 세션 정책(2026-09-08)의 로그인 세대. NOT NULL DEFAULT 0 을
    # 붙여 기존 행이 전부 0 으로 채워지게 한다 — Postgres 11+ 는 default 가 있는
    # ADD COLUMN 에 테이블 재작성을 하지 않으므로 부팅 시 락 시간이 늘지 않는다.
    # 0 = "이 정책 이전 토큰" 이라, 배포만으로는 아무도 로그아웃되지 않는다.
    # ⚠️ 위 ADD COLUMN 은 **컬럼이 없을 때만** 돈다. bio 는 150 으로 이미 만들어져
    # 있으므로, 상한을 200 으로 올린 뒤에도 운영 DB 컬럼은 150 그대로 남는다 —
    # 모델·검증은 200 을 통과시키는데 INSERT 만 StringDataRightTruncation 으로 죽는다
    # (로컬 SQLite 는 길이를 안 잡아 줘서 **운영에서만** 터지는 계열의 함정이다).
    _pg_widen_varchar(sync_conn, "users", "bio", 200)
    # 친구코드 제거(2026-06-30): friend_code 는 더 이상 사용하지 않는다 — 친구추가는
    # username 기반으로 통일.
    #
    # 2026-08-09 · 여기 있던 `DROP INDEX ix_users_friend_code` 와
    # `ALTER TABLE users DROP COLUMN IF EXISTS friend_code` 를 **삭제했다**.
    # 위 chat_logs 블록과 같은 이유다: 이 함수는 컨테이너가 뜰 때마다 도는데,
    # 오래된 운영 PostgreSQL 스냅샷/pg_dump 를 복구해 띄우는 순간 friend_code 가 백업 없이
    # 영구 소멸한다. friend_code 는 모델(models.py::User)에 없어 ORM 의
    # SELECT/INSERT 대상이 아니고 nullable 이라 남아 있어도 무해하다 — 위 322행
    # 주석이 이미 friend_code 를 "남겨 두는 nullable 컬럼" 으로 분류해 놓았는데
    # 코드만 반대로 동작하고 있었다. 정말 지워야 하면 백업 후 일회성 마이그레이션.
    #
    # 휴대폰 번호 유니크: NULL(미인증 레거시 행) 다중 허용을 위해 부분 유니크 인덱스.
    sync_conn.execute(text("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_user_phone_unique
            ON users (phone)
            WHERE phone IS NOT NULL
            """))
    # 공개 핸들 @username: phone 과 동일 패턴 — NULL 다중 허용 부분 유니크 인덱스.
    sync_conn.execute(text("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_user_handle_unique
            ON users (handle)
            WHERE handle IS NOT NULL
            """))

    # 파일 다운로드 신호 타입("file_download_request/response", 21~22자)이 기존
    # signal_type VARCHAR(20) 한도를 넘어 INSERT 시 500 이 났다 — 기존 DB 컬럼을 넓힌다.
    # (이미 40 이면 건너뛴다 — 부팅마다 불필요한 DDL/락을 잡지 않기 위해)
    _pg_widen_varchar(sync_conn, "outbound_messages", "signal_type", 40)

    # Phase 1 module-binding skeleton columns on devices.
    # These are nullable so legacy rows remain valid; uniqueness is guarded by
    # a partial index (only when module_public_key_fingerprint IS NOT NULL).
    sync_conn.execute(text("""
            ALTER TABLE devices
            ADD COLUMN IF NOT EXISTS module_id VARCHAR(128),
            ADD COLUMN IF NOT EXISTS module_public_key_fingerprint VARCHAR(128),
            ADD COLUMN IF NOT EXISTS bound_at TIMESTAMP WITH TIME ZONE,
            ADD COLUMN IF NOT EXISTS chat_enc_public_key TEXT
            """))
    sync_conn.execute(text("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_module_fingerprint_unique
            ON devices (module_public_key_fingerprint)
            WHERE module_public_key_fingerprint IS NOT NULL
            """))

    # Slice 9 · Option B · normal_message_queue.conversation_id · roomId opaque relay.
    # Slice 10 · code-review · CRIT #2 · fix: 프로덕션 · Postgres · 기존 · 테이블에 ·
    # 컬럼 · 자동 · 추가 · 없이 · INSERT · 시 · UndefinedColumn · 500. `create_all` 은
    # 기존 · 테이블에 · 컬럼 · 안 · 추가. 여기서 · IF NOT EXISTS · 로 · 안전 · 추가.
    #
    # 2026-08-09 추가 (P0-2) · Envelope 스키마 재설계(2026-08-02)로 신설된
    # sender_hint · message_kind 에 마이그레이션이 없어서, 기존 테이블이 있는 운영 DB
    # 에서는 /messages/send · 드레인이 전부 UndefinedColumn 500 이 된다 (정상채팅
    # 전면 불통). 타입은 모델(db/normal_e2ee.py::MessageQueue) 과 1:1 로 맞춘다.
    sync_conn.execute(text("""
            ALTER TABLE normal_message_queue
            ADD COLUMN IF NOT EXISTS conversation_id VARCHAR(80),
            ADD COLUMN IF NOT EXISTS sender_hint VARCHAR(100),
            ADD COLUMN IF NOT EXISTS message_kind VARCHAR(20)
            """))
    # P0-6 · SKDM fan-out 은 conversation_id 에 그룹 ID(66~67자)를 싣는다.
    # 이미 VARCHAR(64) 로 만들어진 기존 DB 는 넓혀 준다.
    _pg_widen_varchar(sync_conn, "normal_message_queue", "conversation_id", ROOM_ID_MAX_LENGTH)

    # 앱 아이콘 숫자 (2026-10-20) · `PushToken.badge_base` · `badge_pushed`.
    sync_conn.execute(text("""
            ALTER TABLE push_tokens
            ADD COLUMN IF NOT EXISTS badge_base INTEGER,
            ADD COLUMN IF NOT EXISTS badge_pushed INTEGER NOT NULL DEFAULT 0
            """))
    # 알림 문구 언어 (2026-10-24) · `PushToken.language`. NULL 허용 컬럼 추가뿐이다 —
    # 기존 행은 NULL(= 한국어, 예전과 같은 문구)로 남는다.
    sync_conn.execute(text("""
            ALTER TABLE push_tokens
            ADD COLUMN IF NOT EXISTS language VARCHAR(8)
            """))
    # 알림 소리 (2026-10-30) · `PushToken.notify_sound`. NULL 허용 컬럼 추가뿐이다 — 기존 행은
    # NULL(= 예전 채널 · 기본음)로 남고, 새 앱이 다시 등록하면 채워진다.
    sync_conn.execute(text("""
            ALTER TABLE push_tokens
            ADD COLUMN IF NOT EXISTS notify_sound VARCHAR(16)
            """))

    # ------------------------------------------------------------------
    # Phase 6 (2026-08-03) · normal_media_attachments 3방향 불일치 해소 (P0-3).
    #
    # 모델에서 size(BIGINT NOT NULL) · content_type(VARCHAR(255) NOT NULL) 을 빼고
    # bytes_stored 를 신설했는데 마이그레이션이 없었다. 기존 운영 테이블 기준으로는
    #   - bytes_stored 가 없어 INSERT/SELECT 가 UndefinedColumn
    #   - size · content_type 이 default 없는 NOT NULL 이라 INSERT 가 NotNullViolation
    # 두 방향 모두 500. 컬럼을 지우면 기존 첨부 메타가 사라지므로 **DROP COLUMN 은
    # 하지 않고** NOT NULL 만 푼다 (데이터 보존).
    # ------------------------------------------------------------------
    sync_conn.execute(text("""
            ALTER TABLE normal_media_attachments
            ADD COLUMN IF NOT EXISTS bytes_stored BIGINT
            """))
    _pg_drop_not_null(sync_conn, "normal_media_attachments", "size")
    _pg_drop_not_null(sync_conn, "normal_media_attachments", "content_type")

    # ------------------------------------------------------------------
    # P0-4/5/6 · 그룹 ID 길이(66~67자) 수용 — VARCHAR 확장.
    # ------------------------------------------------------------------
    _widen_room_id_columns(sync_conn)

    # ------------------------------------------------------------------
    # media_uploads.room_id 는 **두 축**을 담는다 — 서버 방이 있으면 room id,
    # 비밀 1:1 이면 상대 username (비밀 1:1 은 P2-CD 이후 서버 방이 없다).
    # 인가·다운로드 로직이 이미 그 전제로 쓰여 있다
    # (`services/media_uploads.py` · `username == row.room_id` 면 통과).
    #
    # 그런데 `rooms.id` FK 가 남아 있어 후자가 INSERT 에서 죽었다 — 방 id 를 넘기면
    # 인가에서 403, peer 를 넘기면 FK 위반으로 500. 즉 비밀 1:1 대용량 동영상은
    # **한 번도 성공한 적이 없다** (2026-09-02 운영 DB `media_uploads` 0행 확인).
    # 모델에서도 뗐고(`db/models.py`), 이미 만들어진 DB 는 여기서 떼어 준다.
    # ------------------------------------------------------------------
    _pg_drop_constraint(sync_conn, "media_uploads", "media_uploads_room_id_fkey")

    # P2-B 봉인 GroupState. `groups.id` 도 같은 `g_/sg_ + hex64` 형식이다.
    # (신규 테이블이라 운영 DB 에는 create_all 이 이미 80 으로 만들지만,
    #  64 로 만들어진 dev/staging DB 를 위해 확장을 함께 둔다.)
    _pg_widen_varchar(sync_conn, "groups", "id", ROOM_ID_MAX_LENGTH)

    # ------------------------------------------------------------------
    # 모델이 선언한 비유니크 인덱스 보증.
    #
    # `create_all(checkfirst=True)` 는 **이미 있는 테이블을 인덱스까지 통째로**
    # 건너뛴다. 즉 이 테이블들이 이미 있는 운영 DB 에서는 models.py 의
    # `Index(...)` 선언이 영영 반영되지 않는다 — 부분 유니크 인덱스
    # (idx_user_phone_unique 등) 에 대해서만 인지하고 있던 함정을 나머지에도 적용한다.
    #
    #   idx_device_username : SELECT ... FROM devices WHERE username = :username
    #                         (메시지 전송 시 수신자 디바이스 해석 경로)
    #   idx_message_kind    : chat_logs 조회 필터
    #   idx_room_type       : rooms 목록 필터
    #
    # 주의: chat_logs 가 아주 커진 뒤에는 이 CREATE INDEX 가 부팅 트랜잭션 안에서
    # 테이블 쓰기를 막는다. 그 규모가 되면 배포 전에 `CREATE INDEX CONCURRENTLY`
    # (트랜잭션 밖)로 한 번 만들어 두면 여기는 IF NOT EXISTS 로 조용히 넘어간다.
    # ------------------------------------------------------------------
    sync_conn.execute(
        text("CREATE INDEX IF NOT EXISTS idx_device_username ON devices (username)")
    )
    sync_conn.execute(
        text("CREATE INDEX IF NOT EXISTS idx_message_kind ON chat_logs (message_kind)")
    )
    sync_conn.execute(
        text("CREATE INDEX IF NOT EXISTS idx_room_type ON rooms (conversation_type)")
    )


# SQLite dev DB 파일에 additive 로 붙여야 하는 컬럼 (테이블, 컬럼, 타입).
# `create_all` 은 CREATE TABLE IF NOT EXISTS 라서 **이미 있는 테이블에는 컬럼을
# 추가하지 않는다** — 새 파일은 알아서 맞지만, 예전에 만들어진 파일은 여기서 채운다.
# VARCHAR(n) 의 n 은 SQLite 가 무시하므로 Postgres 쪽 폭 확장(P0-4/5/6) 에 대응하는
# 작업은 SQLite 에 필요 없다.
_SQLITE_ADDITIVE_COLUMNS = (
    # Phase 1 M9 · Slice 9 · Option B · 서버는 roomId 를 opaque relay.
    ("normal_message_queue", "conversation_id", "VARCHAR(80)"),
    # Envelope 스키마 재설계 (2026-08-02).
    ("normal_message_queue", "sender_hint", "VARCHAR(100)"),
    ("normal_message_queue", "message_kind", "VARCHAR(20)"),
    # Phase 6 (2026-08-03) · 실제 저장된 암호문 byte 수.
    ("normal_media_attachments", "bytes_stored", "BIGINT"),
    # 앱 아이콘 숫자 (2026-10-20).
    ("push_tokens", "badge_base", "INTEGER"),
    ("push_tokens", "badge_pushed", "INTEGER NOT NULL DEFAULT 0"),
    # 알림 문구 언어 (2026-10-24).
    ("push_tokens", "language", "VARCHAR(8)"),
    # 알림 소리 (2026-10-30).
    ("push_tokens", "notify_sound", "VARCHAR(16)"),
    # 비공개 계정 (2026-10-27).
    ("users", "is_private", "BOOLEAN NOT NULL DEFAULT 0"),
    # 새 테이블은 여기 적지 않는다 — `create_all` 이 없는 테이블만 만든다(Postgres 도 같다).
    # 예: user_blocks(2026-10-27) · contact_auto_add_seen(2026-10-31 · 연락처 자동 추가 기록).
)


def _ensure_sqlite_additive_columns(sync_conn):
    """SQLite 기존 DB 파일에 새 컬럼을 붙인다 (있으면 skip).

    SQLite 는 `ADD COLUMN IF NOT EXISTS` 가 없어서 PRAGMA 로 컬럼 목록을 먼저 본다.
    테이블 자체가 없으면(= 방금 create_all 이 만들었거나 아직 안 쓰는 테이블)
    그대로 넘어간다 — "no such table" 로 부팅이 죽으면 안 된다.

    한계: SQLite 는 NOT NULL 을 나중에 풀 수 없다(테이블 재작성 필요). 아주 오래된
    dev .db 파일에 normal_media_attachments.size/content_type 이 NOT NULL 로 남아
    있으면 그 파일은 지우고 다시 만드는 게 맞다 — 운영은 Postgres 라 해당 없음.
    """
    for table, column, sql_type in _SQLITE_ADDITIVE_COLUMNS:
        rows = sync_conn.execute(text(f"PRAGMA table_info({table})")).fetchall()
        if not rows:
            continue
        if any(row[1] == column for row in rows):
            continue
        sync_conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}"))


async def init_db():
    from binu_server.db.account_secrets import (
        is_account_secret_first_install,
        provision_existing_account_secrets,
    )

    async with engine.begin() as conn:
        if not IS_SQLITE:
            # Lock before create_all too: new workers must not race to create
            # the secret/marker tables on their first deployment.
            await conn.execute(text("SELECT pg_advisory_xact_lock(1112100437, 1)"))
        else:
            # sqlite3 otherwise defers BEGIN until DML: explicitly include
            # first table creation in the same rollback as key provisioning.
            await conn.execute(text("BEGIN IMMEDIATE"))
        first_install = await conn.run_sync(is_account_secret_first_install)
        if IS_SQLITE:
            # SQLite (로컬 dev/실기기 E2EE 테스트) 는 스키마가 항상 새로 생성되지만
            # 이미 · 만들어진 · 파일에는 · 새 컬럼이 · 자동 추가되지 않는다 ·
            # create_all 이 · CREATE TABLE IF NOT EXISTS 기반이라 · 기존 · 테이블을
            # 건드리지 않기 때문. 새 컬럼만 · 명시적으로 · ALTER.
            # Postgres 전용 마이그레이션(_ensure_binu3_lite_v2_columns) 은 여기서
            # 절대 돌리지 않는다 — information_schema · pg_constraint · ADD COLUMN
            # IF NOT EXISTS 가 SQLite 에 없어 부팅이 죽는다.
            await conn.run_sync(SQLModel.metadata.create_all)
            await conn.run_sync(_ensure_sqlite_additive_columns)
            await conn.run_sync(provision_existing_account_secrets, first_install=first_install)
            return
        # _repair_legacy_schema may drop the legacy devices table before
        # create_all re-creates it in v2 shape, so it must run first.
        await conn.run_sync(_repair_legacy_schema)
        # create_all must run before the ALTER-in-place migrations; otherwise
        # on a freshly wiped database tables like `rooms` do not exist yet and
        # the ALTER statements fail with UndefinedTableError.
        await conn.run_sync(SQLModel.metadata.create_all)
        await conn.run_sync(_ensure_binu3_lite_v2_columns)
        await conn.run_sync(provision_existing_account_secrets, first_install=first_install)


# 연결 종료
async def close_db():
    await engine.dispose()
