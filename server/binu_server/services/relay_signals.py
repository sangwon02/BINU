"""복구 요청 보관 · 전달 (2026-11-11).

단톡 키 재요청 · 1:1 세션 재설정 요청은 받는 사람 소켓으로 바로 보낸다. 받는 사람이 접속해 있지
않으면 예전엔 버렸는데, 이제는 단톡 키 재요청만 `normal_pending_relay_signals` 에 보관했다가 그
사람이 `/kauthor/relay` 에 붙는 순간 전한다(앱이 이 요청을 그 소켓에서 듣는다). 세션 재설정
요청은 보관하지 않는다 — 늦게 도착하면 그 사이 새로 맺은 세션을 다시 부순다.

- 같은 (받는 사람, 요청) 은 한 줄 — 밀린 요청이 쌓여도 한 번만 간다.
- 받는 사람마다 최근 `MAX_PER_RECIPIENT` 줄만 남긴다(오래된 것부터 버린다).
- `TTL` 이 지난 요청은 전하지 않고 지운다.
"""

from __future__ import annotations

import json
import logging
from datetime import timedelta

from sqlalchemy import delete, select

from binu_server.db import session as _db_session
from binu_server.db.normal_e2ee import PendingRelaySignal, _now_utc

logger = logging.getLogger(__name__)

TTL = timedelta(days=7)
MAX_PER_RECIPIENT = 200


async def hold(recipient_id: str, payload: dict, dedup_key: str) -> None:
    """바로 전하지 못한 요청을 보관한다. 실패해도 요청한 쪽 응답은 막지 않는다."""
    try:
        async with _db_session.AsyncSessionLocal() as session:
            await session.execute(
                delete(PendingRelaySignal).where(
                    PendingRelaySignal.recipient_id == recipient_id,
                    PendingRelaySignal.dedup_key == dedup_key,
                )
            )
            session.add(
                PendingRelaySignal(
                    recipient_id=recipient_id,
                    dedup_key=dedup_key[:255],
                    payload_json=json.dumps(payload, ensure_ascii=False),
                )
            )
            await session.flush()
            ids = (
                (
                    await session.execute(
                        select(PendingRelaySignal.id)
                        .where(PendingRelaySignal.recipient_id == recipient_id)
                        .order_by(
                            PendingRelaySignal.created_at.desc(), PendingRelaySignal.id.desc()
                        )
                        .offset(MAX_PER_RECIPIENT)
                    )
                )
                .scalars()
                .all()
            )
            if ids:
                await session.execute(
                    delete(PendingRelaySignal).where(PendingRelaySignal.id.in_(ids))
                )
            await session.commit()
    except Exception:  # noqa: BLE001 — 보관 실패는 예전(버림)과 같은 결과다
        logger.warning("relay signal hold failed to=%s", recipient_id, exc_info=True)


async def peek(recipient_id: str) -> list[tuple[int, dict]]:
    """보관한 요청을 오래된 순으로 읽는다 — 지우지 않는다. 기한이 지난 것은 여기서 지운다.

    보낸 뒤 `drop` 으로 지운다. 보내다 끊기면 남은 것은 다음 접속 때 다시 간다.
    """
    try:
        async with _db_session.AsyncSessionLocal() as session:
            await session.execute(
                delete(PendingRelaySignal).where(
                    PendingRelaySignal.recipient_id == recipient_id,
                    PendingRelaySignal.created_at < _now_utc() - TTL,
                )
            )
            await session.commit()
            rows = (
                (
                    await session.execute(
                        select(PendingRelaySignal)
                        .where(PendingRelaySignal.recipient_id == recipient_id)
                        .order_by(PendingRelaySignal.created_at, PendingRelaySignal.id)
                    )
                )
                .scalars()
                .all()
            )
            out: list[tuple[int, dict]] = []
            for row in rows:
                try:
                    out.append((row.id, json.loads(row.payload_json)))
                except ValueError:
                    continue
            return out
    except Exception:  # noqa: BLE001 — 읽기 실패면 다음 접속에 다시 시도한다
        logger.warning("relay signal peek failed for=%s", recipient_id, exc_info=True)
        return []


async def drop(ids: list[int]) -> None:
    """보낸 요청을 지운다."""
    if not ids:
        return
    try:
        async with _db_session.AsyncSessionLocal() as session:
            await session.execute(delete(PendingRelaySignal).where(PendingRelaySignal.id.in_(ids)))
            await session.commit()
    except Exception:  # noqa: BLE001 — 못 지우면 다음 접속에 한 번 더 간다(앱이 중복을 접는다)
        logger.warning("relay signal drop failed", exc_info=True)
