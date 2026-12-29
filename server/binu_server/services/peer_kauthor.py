"""Peer 축 K_author 관계 메타 CRUD 헬퍼 (P2-CD Step 3 신설).

K_author 는 방 축이 아니라 peer 축이다. 서버는 K_author 자체는 저장하지 않고
(모듈 NVS 만 보관), 상대와의 관계에서 "copresence 를 요구하는가" 같은 정책 메타만
peer_kauthor_meta 테이블에 담는다.

이 모듈은 라우터 (kauthor.py) 와 향후 소셜/친구 계층이 함께 쓰는 얇은 도메인 헬퍼.
트랜잭션 경계 (get_db) 는 호출자가 결정하도록 AsyncSession 을 받는다 — 라우터
브로드캐스트 안에서 한 트랜잭션으로 여러 조회를 묶을 수 있게 한다.

관계는 방향성을 갖는다. (user_id, peer_user_id) 한 row 는 "user_id 가 peer_user_id
와 K_author 관계를 맺고 있고, 이 방향의 정책 (copresence_required) 이 이렇다" 를
표현한다. 대칭 관계는 두 row 로 표현한다.
"""

from __future__ import annotations

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from binu_server.db.models import PeerKAuthorMeta


async def ensure_peer_relation(
    session: AsyncSession, user_id: str, peer_user_id: str
) -> PeerKAuthorMeta:
    """(user_id, peer_user_id) row 를 없으면 생성 · 있으면 반환.

    Lazy auto-provision 경로 — 앱이 명시적으로 첫 K_author 왕복을 시작할 때
    라우터가 이 헬퍼로 관계 row 를 만들 수 있다. 친구 수락 시 자동 생성은
    Phase 8 (delivery_token) 에서 배선한다.

    commit 은 호출자 몫이다 (라우터의 get_db 컨텍스트 종료 시 커밋).
    """
    existing = (
        await session.execute(
            select(PeerKAuthorMeta).where(
                and_(
                    PeerKAuthorMeta.user_id == user_id,
                    PeerKAuthorMeta.peer_user_id == peer_user_id,
                )
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing

    row = PeerKAuthorMeta(
        user_id=user_id,
        peer_user_id=peer_user_id,
        copresence_required=False,
    )
    session.add(row)
    await session.flush()
    return row


async def list_peers_for(session: AsyncSession, user_id: str) -> list[str]:
    """user_id 가 K_author 관계를 맺고 있는 peer user_id 목록.

    revoke/restore broadcast 대상 계산에 쓴다. 순서는 보장하지 않는다 (set 성격).
    """
    rows = await session.execute(
        select(PeerKAuthorMeta.peer_user_id).where(PeerKAuthorMeta.user_id == user_id)
    )
    return [row[0] for row in rows.all()]


async def set_copresence(
    session: AsyncSession, user_id: str, peer_user_id: str, required: bool
) -> PeerKAuthorMeta:
    """user_id 의 peer_user_id 관계에서 copresence_required 를 갱신.

    row 가 없으면 자동 생성 (ensure_peer_relation 과 동일 정책 적용). 커밋은 호출자 몫.
    """
    row = await ensure_peer_relation(session, user_id, peer_user_id)
    row.copresence_required = required
    session.add(row)
    await session.flush()
    return row


async def is_copresence_required(
    session: AsyncSession, user_id: str, peer_user_id: str
) -> bool:
    """user_id 가 peer_user_id 관계에 대해 동시 접속을 요구하는지.

    row 가 없으면 False (기본 정책 · 게이트 없음). 라우터의 _author_present 판정용.
    """
    row = (
        await session.execute(
            select(PeerKAuthorMeta.copresence_required).where(
                and_(
                    PeerKAuthorMeta.user_id == user_id,
                    PeerKAuthorMeta.peer_user_id == peer_user_id,
                )
            )
        )
    ).scalar_one_or_none()
    return bool(row) if row is not None else False
