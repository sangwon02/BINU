"""콕 찌르기 (2026-11-11) — 친구를 콕 찌르고, 반응하면 둘만의 1회성 콕 채팅이 열린다.

흐름
  1. A 가 친구 B 를 콕 찌른다(`send_poke`). A 는 일회용 X25519 공개키를 함께 싣는다.
     B 에게 WS `poke.received` + 알림(`type=poke`).
  2. B 가 반응한다(`react_poke`) — 되찌르기 또는 고른 문구(봉인). B 도 일회용 공개키를 싣는다.
     이때 방이 생기고 두 사람에게 WS `poke.room.opened`, A 에게 알림(`type=poke_room`).
     "나중에 할게"(`dismiss_poke`)는 B 의 목록에서만 내린다 — A 에게 알리지 않는다.
  3. 방 안의 글은 두 공개키로 만든 열쇠로 봉인돼 오간다(`post_poke_message`). 서버는 읽지 못한다.
  4. 한 명이라도 나가면(`leave_poke_room`) 방과 글이 함께 사라진다 — 두 사람에게 `poke.room.closed`.

저장
  **메모리뿐이다.** DB 에 쓰지 않는다 — 1회성 방이라 남길 이유가 없고, 서버를 다시 켜면 모두
  사라지는 것이 "나가면 사라진다" 와 같은 방향이다. user_conns 와 같은 전제(uvicorn 단일 프로세스).
  방의 글은 늦게 들어온 사람이 따라잡도록 최근 `POKE_ROOM_KEEP` 통만 봉인된 채로 기억한다.

게이트
  친구(서로 추가)이고 어느 쪽도 차단하지 않은 사이만 찌를 수 있다. 반응할 때 다시 본다.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from fastapi import HTTPException
from sqlalchemy import delete, select

from binu_server.db.models import PushToken
from binu_server.db.session import get_db
from binu_server.helpers import now_utc
from binu_server.services.push import PushTokenUnregistered, _is_english, _mask_token, fcm_sender
from binu_server.services.relationships import is_blocked_either, is_mutual

if TYPE_CHECKING:
    from binu_server.schemas.poke import PokeMessagePayload, PokeReactPayload, PokeSendPayload

logger = logging.getLogger(__name__)

# 받은 콕은 하루 동안 반응할 수 있다. 콕 채팅도 하루 동안 아무 말이 없으면 닫힌다.
POKE_TTL_SEC = 24 * 60 * 60
POKE_ROOM_IDLE_SEC = 24 * 60 * 60
# 같은 사람을 다시 찌르면 이 시간 안에는 알림을 또 보내지 않는다(같은 콕을 돌려준다).
POKE_RESEND_SEC = 60
# 방이 기억하는 최근 글 수 — 늦게 들어온 쪽이 따라잡는 몫. 화면은 쪽마다 3개만 보인다.
POKE_ROOM_KEEP = 60
# 메모리 상한 — 넘으면 오래된 것부터 버린다.
POKE_MEMORY_MAX = 10_000


@dataclass
class _Poke:
    id: str
    from_user: str
    to_user: str
    public_key: str
    at: str
    mono: float
    dismissed: bool = False


@dataclass
class _PokeRoom:
    id: str
    poker: str
    reactor: str
    keys: dict[str, str]
    created_at: str
    opened_by: str
    mono: float
    msgs: deque = field(default_factory=lambda: deque(maxlen=POKE_ROOM_KEEP))

    def peer_of(self, username: str) -> str:
        return self.reactor if username == self.poker else self.poker

    def has(self, username: str) -> bool:
        return username in (self.poker, self.reactor)


def poke_copy(kind: str, label: str, language: str | None) -> tuple[str, str]:
    """콕 알림의 (제목, 본문). 글 내용은 싣지 않는다 — 서버엔 평문이 없다."""
    en = _is_english(language)
    if kind == "poke":
        return (label, f"{label} poked you") if en else (label, f"{label}님이 콕 찔렀어요")
    if kind == "opened":
        return (
            (label, f"{label} reacted to your poke · Poke chat is open")
            if en
            else (label, f"{label}님이 콕에 반응했어요 · 콕 채팅이 열렸어요")
        )
    return (label, "New message in poke chat") if en else (label, "콕 채팅에 새 메시지")


class PokeMixin:
    # ConnectionManager 가 만들지 않아도 되게 처음 쓸 때 만든다.
    @property
    def _pokes(self) -> dict[str, _Poke]:
        store = self.__dict__.get("_poke_store")
        if store is None:
            store = self.__dict__["_poke_store"] = {}
        return store

    @property
    def _poke_rooms(self) -> dict[str, _PokeRoom]:
        store = self.__dict__.get("_poke_room_store")
        if store is None:
            store = self.__dict__["_poke_room_store"] = {}
        return store

    # ── 내부 ──────────────────────────────────────────────────────────────

    def _sweep_pokes(self, now: float) -> None:
        for pid in [p.id for p in self._pokes.values() if now - p.mono > POKE_TTL_SEC]:
            self._pokes.pop(pid, None)
        for rid in [r.id for r in self._poke_rooms.values() if now - r.mono > POKE_ROOM_IDLE_SEC]:
            self._poke_rooms.pop(rid, None)
        while len(self._pokes) > POKE_MEMORY_MAX:
            self._pokes.pop(next(iter(self._pokes)))
        while len(self._poke_rooms) > POKE_MEMORY_MAX:
            self._poke_rooms.pop(next(iter(self._poke_rooms)))

    async def _poke_allowed(self, a: str, b: str) -> bool:
        async with get_db() as db:
            return await is_mutual(db, a, b) and not await is_blocked_either(db, a, b)

    def _room_between(self, a: str, b: str) -> _PokeRoom | None:
        for room in self._poke_rooms.values():
            if room.has(a) and room.has(b):
                return room
        return None

    def _room_view(self, room: _PokeRoom, username: str, *, with_messages: bool) -> dict:
        peer = room.peer_of(username)
        view = {
            "room_id": room.id,
            "peer_user_id": peer,
            "peer_public_key": room.keys[peer],
            "my_public_key": room.keys[username],
            "opened_by": room.opened_by,
            "created_at": room.created_at,
            "last_message": room.msgs[-1] if room.msgs else None,
        }
        if with_messages:
            view["messages"] = list(room.msgs)
        return view

    def _member_room(self, room_id: str, username: str) -> _PokeRoom:
        self._sweep_pokes(time.monotonic())
        room = self._poke_rooms.get(room_id)
        if room is None or not room.has(username):
            # 남의 방인지 없는 방인지 가르지 않는다.
            raise HTTPException(status_code=404, detail="poke room not found")
        return room

    @staticmethod
    def _sealed_message(sender: str, body: PokeMessagePayload | PokeReactPayload) -> dict:
        return {
            "id": uuid.uuid4().hex,
            "from_user_id": sender,
            "kind": body.kind,
            "ciphertext": body.ciphertext,
            "nonce": body.nonce,
            "at": now_utc().isoformat(),
        }

    async def _push_poke(self, recipient: str, *, kind: str, sender: str, data: dict) -> int:
        """콕 알림 — best-effort. 호출측이 `asyncio.create_task` 로 띄운다."""
        try:
            label = await self._get_nickname(sender)
            image = await self._sender_image(sender)
            async with get_db() as db:
                rows = (
                    (await db.execute(select(PushToken).where(PushToken.username == recipient)))
                    .scalars()
                    .all()
                )
                targets = [(r.id, r.token, r.language, r.notify_sound) for r in rows]
            stale: list[int] = []
            sent = 0
            for row_id, token, language, notify_sound in targets:
                title, body = poke_copy(kind, label, language)
                try:
                    await asyncio.to_thread(
                        fcm_sender.send,
                        token,
                        title=title,
                        body=body,
                        data=data,
                        notify_sound=notify_sound,
                        image=image,
                    )
                    sent += 1
                except PushTokenUnregistered:
                    stale.append(row_id)
                except Exception as exc:  # noqa: BLE001 — 토큰 하나의 실패가 나머지를 막지 않게
                    logger.warning(
                        "push(poke) send failed to=%s token=%s: %s",
                        recipient,
                        _mask_token(token),
                        exc,
                    )
            if stale:
                async with get_db() as db:
                    await db.execute(delete(PushToken).where(PushToken.id.in_(stale)))
                    await db.commit()
            return sent
        except Exception as exc:  # noqa: BLE001 — best-effort 경계
            logger.warning("push(poke) failed to=%s kind=%s: %s", recipient, kind, exc)
            return 0

    async def _tell_poke(self, username: str, event: dict) -> None:
        """휴대폰(`/ws`)과 켜져 있는 PC 에 같은 실시간 알림."""
        await self.send_user(username, event)
        await self.push_to_pcs({username}, event)

    def _spawn_poke_push(self, recipient: str, *, kind: str, sender: str, data: dict) -> None:
        asyncio.create_task(self._push_poke(recipient, kind=kind, sender=sender, data=data))

    # ── 공개 ──────────────────────────────────────────────────────────────

    async def list_pokes(self, username: str) -> dict:
        self._sweep_pokes(time.monotonic())
        incoming = [
            {
                "poke_id": p.id,
                "from_user_id": p.from_user,
                "public_key": p.public_key,
                "at": p.at,
            }
            for p in self._pokes.values()
            if p.to_user == username and not p.dismissed
        ]
        # 넘긴 콕도 찌른 쪽에는 그대로 "찔렀어요" 다 — 넘겼다는 사실을 알리지 않는다.
        outgoing = [
            {"poke_id": p.id, "to_user_id": p.to_user, "at": p.at}
            for p in self._pokes.values()
            if p.from_user == username
        ]
        rooms = [
            self._room_view(r, username, with_messages=False)
            for r in self._poke_rooms.values()
            if r.has(username)
        ]
        return {"incoming": incoming, "outgoing": outgoing, "rooms": rooms}

    async def send_poke(self, username: str, body: PokeSendPayload) -> dict:
        target = body.to_user_id
        if target == username or not await self._poke_allowed(username, target):
            # 친구가 아닌 사람 · 차단은 가르지 않는다.
            raise HTTPException(status_code=403, detail="cannot poke this user")
        now = time.monotonic()
        self._sweep_pokes(now)
        room = self._room_between(username, target)
        if room is not None:
            return {"status": "room_open", "room_id": room.id}

        existing = next(
            (p for p in self._pokes.values() if p.from_user == username and p.to_user == target),
            None,
        )
        if existing is not None and now - existing.mono < POKE_RESEND_SEC:
            return {"status": "sent", "poke_id": existing.id, "at": existing.at}
        if existing is not None:
            self._pokes.pop(existing.id, None)

        poke = _Poke(
            id=uuid.uuid4().hex,
            from_user=username,
            to_user=target,
            public_key=body.public_key,
            at=now_utc().isoformat(),
            mono=now,
        )
        self._pokes[poke.id] = poke
        await self._tell_poke(
            target,
            {
                "type": "poke.received",
                "ts": poke.at,
                "payload": {
                    "poke_id": poke.id,
                    "from_user_id": username,
                    "public_key": poke.public_key,
                    "at": poke.at,
                },
            },
        )
        self._spawn_poke_push(
            target, kind="poke", sender=username, data={"type": "poke", "pokeId": poke.id}
        )
        return {"status": "sent", "poke_id": poke.id, "at": poke.at}

    async def react_poke(self, username: str, poke_id: str, body: PokeReactPayload) -> dict:
        self._sweep_pokes(time.monotonic())
        poke = self._pokes.get(poke_id)
        if poke is None or poke.to_user != username:
            raise HTTPException(status_code=404, detail="poke not found")
        if not await self._poke_allowed(username, poke.from_user):
            self._pokes.pop(poke_id, None)
            raise HTTPException(status_code=403, detail="cannot poke this user")
        if self._room_between(username, poke.from_user) is not None:
            raise HTTPException(status_code=409, detail="poke room already open")
        self._pokes.pop(poke_id, None)
        # 서로 찌른 콕이 남아 있으면 함께 치운다 — 방이 열렸으니.
        for other in [
            p.id
            for p in self._pokes.values()
            if p.from_user == username and p.to_user == poke.from_user
        ]:
            self._pokes.pop(other, None)

        created = now_utc().isoformat()
        room = _PokeRoom(
            id="pk_" + uuid.uuid4().hex,
            poker=poke.from_user,
            reactor=username,
            keys={poke.from_user: poke.public_key, username: body.public_key},
            created_at=created,
            opened_by=username,
            mono=time.monotonic(),
        )
        room.msgs.append(self._sealed_message(username, body))
        self._poke_rooms[room.id] = room
        for member in (room.poker, room.reactor):
            await self._tell_poke(
                member,
                {
                    "type": "poke.room.opened",
                    "ts": created,
                    "payload": self._room_view(room, member, with_messages=True),
                },
            )
        self._spawn_poke_push(
            room.poker,
            kind="opened",
            sender=username,
            data={"type": "poke_room", "roomId": room.id},
        )
        return self._room_view(room, username, with_messages=True)

    async def dismiss_poke(self, username: str, poke_id: str) -> dict:
        poke = self._pokes.get(poke_id)
        if poke is not None and poke.to_user == username:
            poke.dismissed = True
        return {"status": "ok"}

    async def get_poke_room(self, username: str, room_id: str) -> dict:
        return self._room_view(self._member_room(room_id, username), username, with_messages=True)

    async def post_poke_message(
        self, username: str, room_id: str, body: PokeMessagePayload
    ) -> dict:
        room = self._member_room(room_id, username)
        message = self._sealed_message(username, body)
        room.msgs.append(message)
        room.mono = time.monotonic()
        peer = room.peer_of(username)
        event = {
            "type": "poke.room.message",
            "ts": message["at"],
            "payload": {"room_id": room.id, "message": message},
        }
        await self._tell_poke(peer, event)
        # 내 다른 기기도 같은 방을 보고 있을 수 있다.
        await self._tell_poke(username, event)
        async with self.lock:
            peer_online = bool(self.user_conns.get(peer))
        if not peer_online and body.kind == "text":
            self._spawn_poke_push(
                peer,
                kind="message",
                sender=username,
                data={"type": "poke_room", "roomId": room.id},
            )
        return message

    async def leave_poke_room(self, username: str, room_id: str) -> dict:
        room = self._member_room(room_id, username)
        self._poke_rooms.pop(room.id, None)
        event = {
            "type": "poke.room.closed",
            "ts": now_utc().isoformat(),
            "payload": {"room_id": room.id, "by_user_id": username},
        }
        for member in (room.poker, room.reactor):
            await self._tell_poke(member, event)
        return {"status": "ok"}
