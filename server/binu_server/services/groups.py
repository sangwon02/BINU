"""봉인 GroupState 서비스 (P2-B · 2026-08-03).

정상 · 비밀 그룹 공통. 서버는 pinned Ed25519 pub 로 encrypted_state_blob 의
signature 를 검증만 하고 blob 자체는 opaque bytes 로 저장/반환한다. owner_id
멤버 목록 이름 description 등은 blob 안에만 존재하며 서버는 알지 못한다.

Wire:
    - pinned_owner_pub_key: 32B raw Ed25519 pub (base64 로 왕복).
    - state_signature: 64B raw Ed25519 sig (base64 로 왕복).
    - signed message = encrypted_state_blob 전체 (앱이 만든 봉인 바이트열).

Fail-closed:
    - signature verify 실패 · pub 길이 오류 · base64 decode 실패 · 전부 400.
    - 최초 create 이후 · pinned pub 은 변경 불가. rotate/이양은 별도 프로토콜.
"""

from __future__ import annotations

import base64

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db.models import Group, Room, RoomMember
from binu_server.helpers import now_utc

_ED25519_PUB_LEN = 32
_ED25519_SIG_LEN = 64


def decode_b64(value: str, *, field: str) -> bytes:
    """base64 → bytes · 실패 시 400. 라우터가 body base64 필드 파싱에 재사용."""
    try:
        return base64.b64decode(value, validate=True)
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=f"invalid base64 in {field}") from exc


def _verify_ed25519(*, pub: bytes, signature: bytes, message: bytes) -> None:
    """Ed25519 검증 · 실패 시 400. 성공 시 None."""
    if len(pub) != _ED25519_PUB_LEN:
        raise HTTPException(status_code=400, detail="pinned_owner_pub_key must be 32B")
    if len(signature) != _ED25519_SIG_LEN:
        raise HTTPException(status_code=400, detail="state_signature must be 64B")
    try:
        key = Ed25519PublicKey.from_public_bytes(pub)
    except Exception as exc:  # noqa: BLE001 · cryptography 는 다양한 exc 를 던짐
        raise HTTPException(status_code=400, detail="pinned_owner_pub_key parse failed") from exc
    try:
        key.verify(signature, message)
    except InvalidSignature as exc:
        raise HTTPException(status_code=400, detail="state_signature verify failed") from exc


async def create_group(
    session: AsyncSession,
    *,
    group_id: str,
    actor: str | None,
    room_type: str,
    pinned_owner_pub_key: bytes,
    encrypted_state_blob: bytes,
    state_signature: bytes,
) -> Group:
    """새 봉인 GroupState insert. signature verify 후 저장.

    이미 · 같은 id 가 있으면 409. pinned pub 은 최초 등록 후 변경 불가이므로
    · 재사용 시 · 별도 signature 로 · state update endpoint 를 · 써야 한다.

    ## 방장만 등록할 수 있다 (2026-11-22 보안)

    여기서 고정하는 pub 은 이후 **방 폭파(`delete_group`)와 state 갱신의 인가 근거**다.
    예전에는 호출자를 보지 않아서, 봉인 state 가 아직 없는 방 id 를 아는 누구나 자기 키를
    "방장 키" 로 먼저 등록할 수 있었다 — 그 키의 서명으로 방을 전원에게서 지우고, 진짜
    방장은 409 로 영영 등록하지 못했다. 앱은 `POST /conversations/group` 으로 방을 만든
    **다음에** 이 엔드포인트를 부르고 초대받은 멤버는 그 사이에 방 id 를 알게 되므로,
    생성 직후의 틈이나 두 번째 호출이 실패한 방이 그대로 표적이었다.

    그래서 그 id 의 방이 있고 호출자가 그 방의 `role == 'owner'` 일 때만 받는다. 방이
    없는 경우와 방장이 아닌 경우를 같은 403 으로 답한다(방이 있는지 알려 주지 않는다).
    방 없는 id 로 32KB 행을 무한히 쌓던 것도 함께 막힌다.
    """
    if await _member_role(session, group_id=group_id, actor=actor) != "owner":
        raise HTTPException(
            status_code=403, detail="Only the room owner can register group state"
        )

    _verify_ed25519(
        pub=pinned_owner_pub_key,
        signature=state_signature,
        message=encrypted_state_blob,
    )

    existing = (
        await session.execute(select(Group).where(Group.id == group_id))
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(status_code=409, detail="group_id already exists")

    row = Group(
        id=group_id,
        room_type=room_type,
        pinned_owner_pub_key=pinned_owner_pub_key,
        encrypted_state_blob=encrypted_state_blob,
        state_signature=state_signature,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


async def update_group_state(
    session: AsyncSession,
    *,
    group_id: str,
    encrypted_state_blob: bytes,
    state_signature: bytes,
) -> Group:
    """봉인 blob · signature 를 update. pinned pub 로 verify · 성공 시 저장.

    존재하지 않으면 404. verify 실패 시 400 (이 라우터는 · owner priv 를 · 가진
    · 클라만 · state 변경 가능 · 다른 폰은 · signature 를 · 못 만듦).
    """
    row = (
        await session.execute(select(Group).where(Group.id == group_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="group not found")

    _verify_ed25519(
        pub=bytes(row.pinned_owner_pub_key),
        signature=state_signature,
        message=encrypted_state_blob,
    )

    row.encrypted_state_blob = encrypted_state_blob
    row.state_signature = state_signature
    row.updated_at = now_utc()
    await session.commit()
    await session.refresh(row)
    return row


async def get_group_state(session: AsyncSession, *, group_id: str) -> Group:
    """봉인 GroupState row 반환. 존재하지 않으면 404.

    조회 · 인가 없음 · blob 자체가 · 봉인 · 이므로 · 멤버 아니어도 · 열지 못한다.
    라우터에서 · JWT bearer · 만 · 요구 · 하면 · 스팸 방지 · 충분.
    """
    row = (
        await session.execute(select(Group).where(Group.id == group_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="group not found")
    return row


# 그룹 폭파 서명이 덮는 메시지. 액션 이름을 함께 서명해 **state 갱신 서명을 폭파에
# 재사용하지 못하게** 한다 (도메인 분리). group_id 를 넣어 다른 그룹으로 옮겨 쓰는
# 것도 막는다.
GROUP_BLAST_SIG_PREFIX = b"binu/group-blast/v1:"


def group_blast_signed_message(group_id: str) -> bytes:
    """`DELETE /groups/{gid}` 가 요구하는 서명 대상 바이트."""
    return GROUP_BLAST_SIG_PREFIX + group_id.encode("utf-8")


async def delete_group(
    session: AsyncSession, *, group_id: str, signature: bytes | None, actor: str | None = None
) -> None:
    """그룹 폭파 — 방장 서명 검증 후 group row 를 **삭제**한다.

    서버는 방장이 누구인지 모른다 (owner_id 는 봉인 blob 안에만 있다). 아는 것은
    생성 시 고정된 `pinned_owner_pub_key` 뿐이므로, 인가는 **그 키로 만든 서명**
    으로만 한다 — 방장 priv 를 가진 폰만 이 서명을 만들 수 있다. bearer 만으로
    막으면 아무 멤버나 남의 방을 없앨 수 있다.

    서명 대상은 `group_blast_signed_message` — 액션 이름과 group_id 를 함께 덮어
    state 갱신 서명 재사용과 다른 그룹으로의 전용을 막는다.

    존재하지 않으면 404 가 아니라 **조용히 성공**한다. 폭파는 멱등해야 한다 —
    재시도나 중복 호출이 에러를 뱉으면 클라가 "실패" 로 오인해 로컬 폐기를
    되돌리려 들 수 있고, 무엇보다 "이 방이 있었는가" 를 404 로 알려 주는 것 자체가
    폭파의 목적에 어긋난다.

    ⚠️ 봉인 GroupState 뿐 아니라 **`rooms` row 까지** 지운다 (2026-08-16 감사).
    예전에는 `groups` 한 줄만 지웠는데, 대화 목록은 `rooms`/`room_members` 에서
    나온다. 그래서 폭파 직후 앱이 `invalidateQueries(['conversations'])` 를 돌리면
    **방금 없앤 방이 목록에 그대로 되살아났다** — 열어 보면 텅 빈 방이고, 모든
    멤버 화면에서 영구히 남았다. 폭파는 "방을 없던 것으로" 만드는 동작이므로
    서버 흔적도 같은 트랜잭션에서 사라져야 한다.

    `Room` FK CASCADE 로 딸린 `RoomMember` · `ChatLog` · `OutboundMessage` ·
    `RoomInvite` 등이 함께 지워진다 (`rooms.leave_room_by_id` 의 마지막-멤버
    경로와 같은 규율).

    ## 인가는 둘 중 하나 (2026-08-20)

      1. pinned key 서명 — 방을 만든 기기(방장 priv 보유)
      2. 호출자가 이 방의 `RoomMember.role == 'owner'`

    예전에는 1 뿐이었다. 그런데 방장 위임은 **서명키를 넘기지 않는다** — 그 키는
    생성 기기에만 있고 전달 경로가 없다. 그래서 위임받은 방장은 화면상 방장인데
    폭파가 안 됐다(제보: "방장 위임해도 그 사람이 방 폭파가 안 돼").

    2 는 권한을 넓힌다 — 서버가 역할을 바꿀 수 있으므로 pinned key 보다 약하다.
    그 대가로 위임이 실제로 성립한다. 서명 경로는 그대로 두어, 키를 가진 원
    방장은 역할과 무관하게 폭파할 수 있다.

    ## 봉인 state 가 없는 방 (2026-10-14)

    그룹 생성은 `POST /conversations/group`(rooms) 뒤에 `POST /groups/create`(봉인
    state) 를 부르는데, 앱은 두 번째가 실패해도 방으로 들어간다. 그런 방은 pinned
    key 가 없어 서명을 검증할 수 없다. 예전에는 여기서 조용히 성공만 돌려줘서,
    방장이 폭파해도 `rooms` 가 남아 **방이 모두의 목록에 되살아났다.** 이제는
    2 번(역할) 인가로 `rooms` 를 지운다. 방장이 아닌 멤버는 403, 멤버가 아니거나
    방이 없으면 지금처럼 조용히 성공한다(존재 여부를 알려 주지 않는다).
    """
    row = (
        await session.execute(select(Group).where(Group.id == group_id))
    ).scalar_one_or_none()
    if row is None:
        # 봉인 state 가 없으면 pinned key 도 없다 — 서명은 검증할 수 없으니 역할로만
        # 인가한다. 멤버가 아니면(방이 없는 경우 포함) 멱등 성공.
        role = await _member_role(session, group_id=group_id, actor=actor)
        if role is None:
            return
        if role != "owner":
            raise HTTPException(status_code=403, detail="Only the owner can blast this room")
        await session.execute(delete(Room).where(Room.id == group_id))
        await session.commit()
        return

    if signature is not None:
        _verify_ed25519(
            pub=bytes(row.pinned_owner_pub_key),
            signature=signature,
            message=group_blast_signed_message(group_id),
        )
    else:
        # 서명이 없으면 역할로 인가한다. 위임받은 방장은 서명을 만들 수 없다.
        if not actor:
            raise HTTPException(status_code=403, detail="blast requires signature or owner role")
        role = await _member_role(session, group_id=group_id, actor=actor)
        if role != "owner":
            raise HTTPException(status_code=403, detail="Only the owner can blast this room")

    await session.delete(row)
    await session.execute(delete(Room).where(Room.id == group_id))
    await session.commit()


async def _member_role(session: AsyncSession, *, group_id: str, actor: str | None) -> str | None:
    """`actor` 의 이 방 역할. 멤버가 아니거나 actor 가 없으면 None."""
    if not actor:
        return None
    return (
        await session.execute(
            select(RoomMember.role).where(
                RoomMember.room_id == group_id, RoomMember.username == actor
            )
        )
    ).scalar_one_or_none()


# ==========================================================================
# P2-E · 비밀 그룹 K_author · Relay-Only (2026-08-04 · Step R1)
#
# 이전 · Step 2 (커밋 26c769e) · 서버가 · GroupAuthorKey 테이블에 · wrap 저장 후
# recipient 에게 · push. 이 방식 · 폐기:
#   - 서버에 · wrap 지속 저장 · module 물리 유출 시 · 회고 노출 위험 (GKEK 뽑히면
#     · 옛 wrap 전부 복호)
#   - Zero-Knowledge 원칙 · 봉인 상태라도 · 서버 저장 자체 · 최소화가 · 정합
#   - 1:1 K_author 릴레이 (kauthor.py) · 순수 · in-memory relay · 동일 규율 적용
#
# 신규 · Relay-Only:
#   - Alice 앱 · SEAL_KAUTHOR_UNDER_GKEK 결과 wrap 을 · 자기 로컬 캐시 (SecureStore
#     또는 벌트 SQLCipher)
#   - Alice 앱 → 서버 · relay push · 참여자에게 group_kauthor_offered WSS 전송
#   - 서버 · 저장 없음 · in-memory relay only
#   - 나중에 · 오프라인이었던 참여자 접속 → 참여자가 · WSS group_kauthor_request
#     · Alice 에게 요청 · Alice 앱 · 캐시된 wrap 재-push (Step R2 · 앱)
#
# 서버 signature 검증도 · 제거 · 봉투 opaque 로 relay 만. 수신자 앱이 · 자기
# 로컬에서 · Ed25519 검증. 서버가 · author identity_pub · 조회 · 계산 · 불필요
# · 순수 · 릴레이 층. (1:1 kauthor.py 도 동일 규율.)
# ==========================================================================
