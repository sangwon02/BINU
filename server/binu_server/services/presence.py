"""연결 수명·프레즌스·모듈 on/off·오프라인 큐·프레즌스 브로드캐스트 메서드
(ConnectionManager 에서 추출한 PresenceMixin).

왜: 모놀리스 ConnectionManager 에서 "연결 수명(accept/remove/is_online/send_user)",
"프레즌스(online_friends_snapshot/subscribe·unsubscribe_presence_friends/
_presence_targets_for_followers/broadcast_presence_change_to_followers/
_online_status_map)", "모듈 on/off 신호(handle_module_off/handle_module_heartbeat)",
"오프라인 DM 큐 flush(flush_offline)", "방 시그널 post(post_signal)" 도메인 메서드만
떼어내 표면을 줄인다. 동작은 그대로 — 메서드 본문을 한 줄도 바꾸지 않고 옮기기만 한다.

ConnectionManager 가 이 Mixin 을 상속하므로 self.lock / self.user_conns /
self.offline_dm / self.module_off_users / self.presence_friend_subs 같은 공유 상태
(__init__ 에 그대로 남는다)와, 다른 도메인의 헬퍼(self._push_signal_to_user_secret_peers,
self._flush_outbound_queue, self._queue_signal_for_room, self._assert_room_member,
self._get_nickname)는 런타임에 상속으로 해결된다. 프레즌스 대상(친구 = 서로 추가)은
`services/relationships.py` 가 판정한다.

참고: flush_offline 의 데드락(소켓 없을 때 비재진입 asyncio.Lock 재획득)은 #S4 에서
수정됨 — 바깥 lock 하에서 deque 를 바로 extend 한다.
"""

import asyncio
import time

from fastapi import WebSocket, status
from sqlalchemy import and_, delete

from binu_server.db.models import OutboundMessage
from binu_server.db.normal_devices import PHONE_DEVICE_ID
from binu_server.db.session import get_db
from binu_server.helpers import _evt, _send_json_many, now_utc
from binu_server.schemas import PostSignalPayload, TypingPayload
from binu_server.services import relationships

# '작성 중' (2026-10-30 · `PresenceMixin.relay_typing`).
# 같은 방 · 같은 받는 사람들에게 start 를 이보다 자주 보내면 거른다 — 앱은 입력하는 동안 약 3초마다
# 보낸다.
TYPING_MIN_INTERVAL_SEC = 1.0
# 관계 게이트 결과를 기억하는 시간. 차단 · 차단 해제 · 추가 · 수락 · 삭제는 그 자리에서 바로 지운다
# (`invalidate_typing_gate` · 2026-10-31). 비공개 전환 · 방 멤버 변화는 길어야 이만큼 늦는다.
TYPING_GATE_TTL_SEC = 60.0
# 기억이 이만큼 쌓이면 통째로 비운다(단일 프로세스 메모리 상한 · 비워도 다시 묻기만 한다).
TYPING_MEMORY_MAX = 50_000
# "모듈이 붙어 있다" 는 확인 한 번이 유효한 시간. 휴대폰 · PC 는 붙어 있는 동안 약 30초마다 다시 보낸다.
MODULE_SEEN_TTL_SEC = 90.0
# `/ws` 없이 온 author_online 의 자리(`module_seen` 안의 기기 칸).
AUTHOR_ONLINE = "author_online"


class PresenceMixin:
    async def accept(self, username: str, ws: WebSocket):
        await ws.accept()
        async with self.lock:
            self.user_conns[username].add(ws)
            # 옛 앱은 '붙음' 을 한 번만 보낸다 — `/ws` 보다 먼저 왔으면 여기서 이어받는다 (2026-12-11).
            if self.module_seen.get(username, {}).pop(AUTHOR_ONLINE, 0) > time.monotonic():
                self.module_attached[username] = True

    async def remove(self, username: str, ws: WebSocket):
        async with self.lock:
            conns = self.user_conns.get(username)
            if conns and ws in conns:
                conns.remove(ws)
                if not conns:
                    self.user_conns.pop(username, None)
                    # 마지막 소켓이 끊겼다 = 이 유저는 더 이상 어떤 방도 보고 있지
                    # 않다. 여기서 안 지우면 stale presence 가 남아 동시 접속 게이트가
                    # 샌다: 앱 강제종료 → 재접속 → heartbeat 가 module_off 만 풀어주고
                    # active_rooms 는 이전 세션 값 그대로 → 방에 들어가지도 않았는데
                    # 상대가 wrap 을 받아간다. 클라이언트는 방 진입/포그라운드 복귀마다
                    # room_active 를 다시 보내므로(use-room-presence) 복구는 자동이다.
                    self.active_rooms.pop(username, None)

    async def is_online(self, username: str) -> bool:
        async with self.lock:
            return bool(self.user_conns.get(username))

    async def disconnect_all_sessions(self, username: str, *, superseded: bool = True) -> int:
        """이 사용자의 열린 WebSocket 을 전부 끊는다. 끊은 소켓 수를 돌려준다.

        단일 세션 정책(2026-09-08): 다른 기기에서 로그인이 성사되면 `/login/verify` 가
        이걸 부른다. 토큰 세대만 올려 두면 이전 기기는 **다음 REST 요청을 보낼 때까지**
        아무것도 모른 채 소켓으로 메시지를 계속 받는다 — 화면에는 멀쩡히 로그인된
        것처럼 보이고, 새 기기로 갔어야 할 이벤트가 옛 기기에도 뿌려진다. 그래서
        세대 검증(수동적)과 소켓 절단(능동적)을 둘 다 한다.

        닫기 전에 `session_superseded` 를 한 번 보내 앱이 "다른 기기에서 로그인되어
        로그아웃되었습니다" 를 띄울 근거를 준다. close code 만으로는 네트워크 단절과
        구분되지 않아 앱이 재접속을 시도해 버린다.

        탈퇴(`superseded=False`)는 이 이벤트 없이 닫기만 한다 — 다른 기기 로그인이 아니다.

        소켓 제거는 여기서 하지 않는다 — 각 WS 핸들러의 finally 가 `remove` 로
        user_conns/active_rooms 를 정리하는 경로를 그대로 태운다(이중 정리 방지).
        """
        async with self.lock:
            sockets = list(self.user_conns.get(username, []))
        if not sockets:
            return 0
        if superseded:
            await _send_json_many(sockets, _evt("session_superseded", reason="new_device_login"))
        # 이미 죽은 소켓의 close 는 예외를 던진다 — 하나가 실패해도 나머지는 닫는다.
        await asyncio.gather(
            *(ws.close(code=status.WS_1008_POLICY_VIOLATION) for ws in sockets),
            return_exceptions=True,
        )
        return len(sockets)

    async def set_module_attached(self, username: str, attached: bool | None) -> None:
        """모듈 상태 기록. ``None`` 은 "모른다" — 기록을 지운다."""
        async with self.lock:
            if attached is None:
                self.module_attached.pop(username, None)
            else:
                self.module_attached[username] = attached

    async def mark_module_seen(self, username: str, device_id: str, attached: bool) -> None:
        """기기(휴대폰 · PC)가 모듈을 직접 확인한 결과. 앱 접속과 상관없이 잠깐 유효하다.

        휴대폰은 모듈과 이어져 있어 뗀 순간을 안다 — 다른 기기의 확인까지 지운다. PC 는 안 보이는
        이유가 여럿이라(휴대폰과 이어짐 · 멀리 있음) 자기 확인만 지운다.
        """
        async with self.lock:
            if attached:
                self.module_seen.setdefault(username, {})[device_id] = (
                    time.monotonic() + MODULE_SEEN_TTL_SEC
                )
            elif device_id != PHONE_DEVICE_ID:
                self.module_seen.get(username, {}).pop(device_id, None)
            else:
                self.module_seen.pop(username, None)
                self.module_attached[username] = False

    async def mark_author_online(self, username: str) -> None:
        """앱의 '붙음' 신호 — `/ws` 가 있으면 끊길 때까지, 없으면(앱이 뒤에서 쉬는 중) 확인 한 번만큼만 믿는다."""
        async with self.lock:
            if self.user_conns.get(username):
                self.module_attached[username] = True
            else:
                self.module_seen.setdefault(username, {})[AUTHOR_ONLINE] = (
                    time.monotonic() + MODULE_SEEN_TTL_SEC
                )

    async def module_state_of(self, username: str) -> str | None:
        """``"attached"`` · ``"detached"`` · 모르면 ``None``."""
        async with self.lock:
            attached = self.module_attached.get(username)
            if max(self.module_seen.get(username, {}).values(), default=0) > time.monotonic():
                attached = True
        if attached is None:
            return None
        return "attached" if attached else "detached"

    async def handle_module_off(self, sender: str) -> None:
        # P2: sender 를 OFF 로 마킹 → GET /per-sender-keys/{sender} 차단됨.
        async with self.lock:
            self.module_off_users.add(sender)
            # 모듈이 없으면 어떤 방도 열어둘 수 없다 — 동시 접속 게이트의 근거도 함께
            # 비운다. 남겨두면 heartbeat 로 module_off 만 풀렸을 때 stale 상태로
            # 게이트가 통과된다.
            self.active_rooms.pop(sender, None)
        await self._push_signal_to_user_secret_peers(
            sender,
            _evt(
                "signal",
                signal_type="module_off",
                sender=sender,
                ts=now_utc().isoformat(),
            ),
        )

    async def handle_module_heartbeat(self, sender: str) -> None:
        # P2: 자석이 다시 붙어 heartbeat 가 오면 OFF 표시 해제 → wrap GET 다시 허용.
        async with self.lock:
            self.module_off_users.discard(sender)
        await self._push_signal_to_user_secret_peers(
            sender,
            _evt(
                "signal",
                signal_type="module_heartbeat",
                sender=sender,
                ts=now_utc().isoformat(),
            ),
        )

    async def flush_offline(self, username: str):
        async with self.lock:
            queue = self.offline_dm.get(username)
            if not queue:
                pass
            else:
                items, sockets = list(queue), list(self.user_conns.get(username, []))
                queue.clear()
                if not sockets:
                    # 소켓이 없으면 items 를 큐에 되돌린다. 이미 바깥 `self.lock` 을
                    # 잡고 있으므로 비재진입 asyncio.Lock 재획득은 데드락이었다(고정 버그).
                    # queue 는 self.offline_dm[username] 와 동일 참조 — 바로 extend 한다.
                    self.offline_dm[username].extend(items)
                else:
                    await asyncio.gather(
                        *[
                            _send_json_many(
                                sockets,
                                _evt(
                                    "offline_dm",
                                    room=item["room"],
                                    **{"from": item["from"]},
                                    from_nickname=item.get("from_nickname", item["from"]),
                                    text=item["text"],
                                    at=item["ts"],
                                ),
                            )
                            for item in items
                        ],
                        return_exceptions=True,
                    )
        await self._flush_outbound_queue(username)

    async def relay_typing(self, username: str, body: "TypingPayload") -> dict:
        """`POST /typing` — '작성 중' 표시 릴레이 (2026-10-30).

        **지금 접속해 있는 사람에게만, 저장 없이** 보낸다. 꺼져 있는 사람에게 나중에 "작성 중" 을
        보여 줄 이유가 없다 — `/signals` 의 방 축처럼 큐(OutboundMessage)에 쌓으면 재접속 때 지난
        "작성 중" 이 되살아난다. 받는 앱은 start 를 받으면 몇 초 동안 보여 주고, stop · 새 메시지 ·
        시간이 지나면 내린다.

        - 관계 게이트는 사람마다 `/signals` peer 축과 같은 규칙이다: 어느 쪽이든 차단이면 조용히
          빼고, 비밀방이면 친구(서로 추가) 또는 같은 방, 일반이면 보낼 수 있는 사이
          (`can_send_normal`) 또는 같은 방. 결과는 잠깐(`TYPING_GATE_TTL_SEC`) 기억한다 — 입력하는
          동안 몇 초마다 오는 요청마다 DB 를 묻지 않게. 꺼져 있는 사람은 묻지도 않는다. 관계가
          바뀌는 곳(차단 · 추가 · 수락 · 삭제)은 그 기억을 바로 지운다(`invalidate_typing_gate`).
        - 너무 잦은 start 는 거른다(`TYPING_MIN_INTERVAL_SEC` · 보낸 사람 × 방 × 받는 사람 묶음).
          stop 은 늘 보낸다.
        - 받는 앱이 모르는 이벤트(`typing`)는 옛 앱이 무시한다(WS 경계는 타입을 거르지 않는다).

        응답은 늘 `{"status": "ok"}` 다 (2026-10-31). 예전에는 실제로 실린 사람 수(`delivered`)를
        돌려줬는데, 앱은 읽지 않고 친구가 아닌 사람에게는 공개 계정 100명씩의 접속 여부를 알려 주는
        통로였다(접속 상태는 친구에게만 보여 준다 · `get_friend_profile`).
        """
        ok_response = {"status": "ok"}
        now = time.monotonic()
        # 거르기 키 = (보낸 사람, 비밀?, 방, 받는 사람 묶음) (2026-10-31). 예전에는 (보낸 사람, 방) 이었다
        # — 일반 1:1 은 방이 없어('') 모든 1:1 이 한 칸을 같이 썼다: B 와의 방을 띄워 둔 채(stop 없이)
        # C 와의 방에서 1초 안에 쓰기 시작하면 그 start 가 걸러졌다. 100명이 넘는 단톡은 앱이 받는 사람을
        # 나눠 보내는데(같은 방 · 다른 묶음) 둘째 요청부터 걸러졌다. 묶음은 해시로만 기억한다 — 메모리
        # 기억이라 이 프로세스 안에서만 같으면 된다.
        throttle_key = (
            username,
            body.secret,
            body.conversation_id or "",
            hash(frozenset(body.peer_user_ids)),
        )
        if body.state == "start":
            last = self.typing_last_start.get(throttle_key)
            if last is not None and now - last < TYPING_MIN_INTERVAL_SEC:
                return ok_response
            if len(self.typing_last_start) > TYPING_MEMORY_MAX:
                self.typing_last_start.clear()
            self.typing_last_start[throttle_key] = now
        else:
            self.typing_last_start.pop(throttle_key, None)

        async with self.lock:
            online = {
                peer: list(self.user_conns.get(peer, []))
                for peer in dict.fromkeys(body.peer_user_ids)
                if peer != username and self.user_conns.get(peer)
            }
        # PC 는 `/ws` 에 붙지 않는다 — PC 만 켜 둔 사람도 받는다(비밀방 신호는 PC 로 보내지 않는다).
        if not body.secret:
            from binu_server.api.routers.normal_device_mailbox import users_with_pcs_online

            for peer in await users_with_pcs_online(set(body.peer_user_ids) - {username}):
                online.setdefault(peer, [])
        if not online:
            return ok_response

        allowed: list[str] = []
        unknown: list[str] = []
        for peer in online:
            cached = self.typing_gate_cache.get((username, peer, body.secret))
            if cached is not None and now - cached[1] < TYPING_GATE_TTL_SEC:
                if cached[0]:
                    allowed.append(peer)
            else:
                unknown.append(peer)
        if unknown:
            if len(self.typing_gate_cache) > TYPING_MEMORY_MAX:
                self.typing_gate_cache.clear()
            # 묻는 사이(await) 관계가 바뀌었으면(`invalidate_typing_gate` 가 세대를 올렸다) 이번 답은
            # 바뀌기 전 것일 수 있다 — 이번 한 번만 쓰고 기억하지 않는다 (2026-10-31).
            epoch = self.typing_gate_epoch
            async with get_db() as db:
                for peer in unknown:
                    ok = await self._typing_gate(db, username, peer, secret=body.secret)
                    if self.typing_gate_epoch == epoch:
                        self.typing_gate_cache[(username, peer, body.secret)] = (ok, now)
                    if ok:
                        allowed.append(peer)

        event = _evt(
            "typing",
            sender=username,
            conversation_id=body.conversation_id,
            secret=body.secret,
            state=body.state,
            masticon=body.masticon,
        )
        sockets = [ws for peer in allowed for ws in online[peer]]
        if sockets:
            await _send_json_many(sockets, event)
        if not body.secret and allowed:
            await self.push_to_pcs(set(allowed), event)
        return ok_response

    async def push_to_pcs(self, users: set[str], frame: dict) -> None:
        """그 사람들의 켜져 있는 PC 에 저장하지 않는 알림 하나. 모르는 `type` 이면 PC 가 건너뛴다."""
        # 함수 안에서 — 라우터가 이 서비스를 되부르는 순환 import 를 피한다.
        from binu_server.api.routers.normal_device_mailbox import push_to_user_devices

        await push_to_user_devices(users, frame, pcs_only=True)

    def invalidate_typing_gate(self, a: str, b: str) -> None:
        """두 사람 사이 '작성 중' 관계 게이트 기억을 지운다 (2026-10-31).

        차단 · 차단 해제 · 추가 · 수락 · 삭제처럼 게이트 답이 바뀌는 곳(`services/friends.py`)이
        커밋 뒤에 부른다. 예전에는 `TYPING_GATE_TTL_SEC`(60초) 동안 지난 답을 그대로 써서, 차단한
        사람의 '작성 중' 이 길게는 1분 동안 계속 넘어왔다. 양쪽 방향 · 일반/비밀 둘 다 지운다.
        지금 DB 를 묻는 중인 요청이 낡은 답을 다시 기억하지 않게 세대(`typing_gate_epoch`)도 올린다.
        """
        for sender, peer in ((a, b), (b, a)):
            for secret in (False, True):
                self.typing_gate_cache.pop((sender, peer, secret), None)
        self.typing_gate_epoch += 1

    async def _typing_gate(self, db, sender: str, peer: str, *, secret: bool) -> bool:
        """'작성 중' 을 보내도 되는 사이인가 — `/signals` peer 축 게이트(`_peer_signal_verdict`)와 같은 규칙."""
        if await relationships.is_blocked_either(db, sender, peer):
            return False
        if secret:
            return await relationships.can_use_secret(db, sender, peer)
        return (
            await relationships.user_exists(db, peer)
            and await relationships.can_send_normal(db, sender, peer)
        ) or await relationships.shares_room(db, sender, peer)

    async def post_signal(self, username: str, body: "PostSignalPayload") -> dict:
        """`POST /signals` handler.

        P2-CD 이후 · 1:1 (정상 · 비밀) · 서버 방 없음. 방 축 · 라우팅만 지원하면 ·
        1:1 · signal (delete · edit · read_cursor · reaction · save-request/response)
        은 · `_assert_room_member` 에서 · 403 (방 없음). 두 축을 모두 지원한다:

        - `body.room_id` 있으면 · 그룹 축 · 기존 · _assert_room_member + queue_for_room.
        - `body.peer_user_id` 있으면 · 1:1 축 · 관계 게이트(`_peer_signal_verdict` · 일반 /
          비밀 신호를 나눠 본다 · 2026-10-27) 검증 · 후 · peer 한 명에게만 · queue.
          `_queue_signal_for_peer` 는 · `room_id` 대신 · `peer_user_id` 를 · WS 이벤트 ·
          필드로 · 실어 · 앱이 · 축을 · 구분한다. 차단한 쌍은 403 없이 조용히 버린다
          (`delivered: false`) — 막은 쪽이 보낸 비밀 신호만 예전처럼 403.

        둘 다 없으면 · 400 (요청 형식 오류) · 프론트 · 계약 위반이라 · fail-fast.
        """
        if body.room_id is None and body.peer_user_id is None:
            from fastapi import HTTPException

            raise HTTPException(
                status_code=400,
                detail="Either room_id or peer_user_id is required",
            )
        if body.type == "delete" and body.local_message_id:
            # Hard-delete the original OutboundMessage so offline recipients
            # never receive it via GET /pending.  The delete signal queued below
            # is the authoritative tombstone; a message row that outlives it
            # would be delivered without the paired signal (ordering race in
            # the app's mapNotNull path).
            async with get_db() as db:
                await db.execute(
                    delete(OutboundMessage).where(
                        and_(
                            OutboundMessage.local_id == body.local_message_id,
                            OutboundMessage.sender == username,
                        )
                    )
                )
                await db.commit()
        if body.room_id is not None:
            # 그룹 축 (정상/비밀 그룹 방) · 멤버 검증 후 방 전체에 fan-out.
            async with get_db() as db:
                await self._assert_room_member(db, body.room_id, username)
            await self._queue_signal_for_room(
                body.room_id, username, body.type, body.local_message_id, body.payload
            )
            # 방 축은 오프라인이어도 OutboundMessage 큐에 남아 재접속 때 재생된다.
            delivered = True
        else:
            # peer 축 (1:1) · 친구 검증 후 peer 한 명에게만 전달. body.peer_user_id
            # 는 위 가드에서 None 이 아님을 보장했다.
            assert body.peer_user_id is not None  # for type checker
            delivered = await self._queue_signal_for_peer(
                body.peer_user_id, username, body.type, body.local_message_id, body.payload
            )
        # `delivered` — peer 축 신호가 **실제로 전달됐는지** (2026-08-16 감사 추가).
        #
        # peer 축은 오프라인 큐가 없다(`_queue_signal_for_peer` docstring). 상대가
        # 꺼져 있으면 신호는 그냥 사라지는데, 예전에는 응답이 언제나 `status: ok`
        # 라 보낸 쪽이 그 사실을 알 방법이 전혀 없었다. 강퇴 폐기 지시
        # (`room_kick_blast`)가 이 축을 타므로, 방장은 "그 사람 기기에서 대화가
        # 삭제됩니다" 라는 안내를 보고도 실제로는 아무 일도 안 일어난 경우를
        # 구분할 수 없었다.
        #
        # 큐를 만들려면 `OutboundMessage.room_id` 의 FK(rooms.id)를 풀어야 하는데
        # 이 서버에는 Alembic 이 없어 운영 스키마 변경 절차부터 정해야 한다.
        # 그때까지는 **최소한 사실을 알려 준다** — 클라이언트가 방장에게 재시도를
        # 안내할 수 있다.
        #
        # 읽음 커서(`read_cursor`)만은 상대가 꺼져 있어도 마지막 값을 메모리에 기억했다가
        # 접속 때 다시 준다(2026-10-27). 그래도 `delivered` 는 "지금 라이브로 갔나" 그대로다.
        return {
            "status": "ok",
            "type": body.type,
            "local_message_id": body.local_message_id,
            "delivered": delivered,
        }

    async def subscribe_presence_friends(self, observer: str, ws: WebSocket):
        async with self.lock:
            self.presence_friend_subs[observer].add(ws)

    async def unsubscribe_presence_friends(self, observer: str, ws: WebSocket):
        async with self.lock:
            subs = self.presence_friend_subs.get(observer)
            if subs and ws in subs:
                subs.remove(ws)
                if not subs:
                    self.presence_friend_subs.pop(observer, None)

    async def online_friends_snapshot(self, observer: str) -> list[dict]:
        """접속 중인 **친구(서로 추가)** 목록.

        2026-10-27 부터 친구만이다. 예전에는 내가 추가만 한 사람(승인 전 요청 포함)까지 담았는데,
        공개 계정은 승인 없이 추가되니 그대로 두면 아무나 남의 접속 여부를 본다.
        """
        async with get_db() as db:
            followees = sorted(await relationships.mutual_friends(db, observer))
        async with self.lock:
            online_users = set(self.user_conns.keys())
            conn_counts = {user: len(self.user_conns[user]) for user in online_users}
        result = []
        for username in followees:
            if username in online_users:
                nickname = await self._get_nickname(username)
                result.append(
                    {
                        "id": username,
                        "username": username,
                        "name": nickname or username,
                        "nickname": nickname or username,
                        "connections": conn_counts[username],
                    }
                )
        result.sort(key=lambda item: item["name"].lower())
        return result

    async def _presence_targets_for_followers(self, subject: str) -> list[WebSocket]:
        """subject 의 접속 변화를 받을 소켓 — **친구(서로 추가)** 의 프레즌스 구독 소켓만.

        이름은 예전 그대로지만 2026-10-27 부터 한 방향 팔로워는 받지 않는다(위 스냅샷과 같은 이유).
        차단하면 Follow 가 지워지므로 따로 거를 것이 없다.
        """
        async with get_db() as db:
            followers = await relationships.mutual_friends(db, subject)
        async with self.lock:
            targets = []
            for observer in followers:
                targets.extend(list(self.presence_friend_subs.get(observer, set())))
        return targets

    async def broadcast_presence_change_to_followers(
        self, subject: str, state: str, reason: str | None = None
    ):
        nickname = await self._get_nickname(subject)
        # `reason` 은 오프라인일 때만 붙는 선택 칸이다(`ws.offline_reason`). 없으면 예전 모양
        # 그대로 — 옛 앱은 모르는 칸을 무시한다.
        extra = {"reason": reason} if reason is not None else {}
        await _send_json_many(
            await self._presence_targets_for_followers(subject),
            _evt(
                "presence_change",
                scope="friends",
                user=subject,
                name=nickname or subject,
                status=state,
                **extra,
            ),
        )

    async def send_user(self, username: str, payload: dict | str):
        async with self.lock:
            sockets = list(self.user_conns.get(username, []))
        if isinstance(payload, str):
            payload = _evt("system", text=payload)
        await _send_json_many(sockets, payload)

    async def notify_conversation_created(
        self,
        room_id: str,
        conversation_type: str,
        created_by: str,
        members: list[str],
    ) -> None:
        """방이 생겼다는 것을 참여자(생성자 제외)에게 즉시 알린다.

        이게 없으면 상대 목록은 **첫 메시지가 도착할 때까지** 그 방을 모른다. 새로고침을
        당겨야만 나타나서, 만든 쪽은 보내고 있는데 받는 쪽엔 방이 없는 상태가 된다.

        목록을 다시 읽으라는 신호일 뿐이라 대화 내용은 싣지 않는다(비밀방 무저장 규율).
        방 id · 타입 · 만든 사람만 준다.
        """
        payload = {
            "type": "conversation.created",
            "ts": now_utc().isoformat(),
            "payload": {
                "conversation_id": room_id,
                "conversation_type": conversation_type,
                "created_by": created_by,
            },
        }
        for member in members:
            if member == created_by:
                continue
            await self.send_user(member, payload)
        await self.notify_pcs_group_changed(room_id, {created_by, *members}, created_by)

    async def notify_conversation_list_changed(
        self,
        room_id: str,
        conversation_type: str,
        actor: str,
        members: list[str],
    ) -> None:
        """방 인원이 바뀌었다 — 남은 참여자들이 목록을 다시 읽게 한다 (2026-10-20).

        초대 · 나가기 · 강퇴 · 초대 링크 입장은 서버 멤버(RoomMember)를 바꾸는데, 그걸
        아는 사람은 당사자뿐이었다. 다른 참여자의 목록은 다음 메시지나 당겨서 새로고침
        전까지 옛 인원수("· 3")에 머물렀다 — 방 안 헤더와 숫자가 달라 보이는 원인이다.
        나감 신호(room_leave)를 받은 기기가 목록을 다시 읽어도, 그 신호가 서버의 멤버
        삭제보다 먼저 도착하면 옛 값을 다시 받는다. 커밋 **뒤에** 서버가 알리면 그 경합이
        없다.

        이벤트 타입은 일부러 `conversation.created` 를 그대로 쓴다. 앱은 이 타입을 "목록을
        다시 읽어라" 로만 쓰므로(`use-realtime-list-sync.ts`), 이미 깔린 앱도 바로 효과를
        본다. 대화 내용은 싣지 않는다(위 함수와 같은 규율). 행위자 자신에게도 보낸다 —
        강퇴한 방장의 목록도 바뀌어야 한다.
        """
        payload = {
            "type": "conversation.created",
            "ts": now_utc().isoformat(),
            "payload": {
                "conversation_id": room_id,
                "conversation_type": conversation_type,
                "created_by": actor,
            },
        }
        for member in members:
            await self.send_user(member, payload)
        await self.notify_pcs_group_changed(room_id, {actor, *members}, actor)

    async def notify_pcs_group_changed(self, room_id: str, users: set[str], actor: str) -> None:
        """일반 단톡 멤버가 바뀌었다 — 그 사람들의 PC 가 단톡 목록을 다시 읽게 한다 (2026-12-11).

        PC 는 `/ws` 에 붙지 않아 위 알림을 못 받는다. 예전 PC 는 모르는 `type` 이라 건너뛴다.
        ``actor`` 로 PC 가 초대 · 내보냄(남이 한 일)과 내가 만들거나 나간 것을 가른다.
        """
        if not room_id.startswith("g_"):
            return
        await self.push_to_pcs(
            users, {"type": "group_changed", "group_id": room_id, "actor": actor}
        )

    async def _online_status_map(self) -> dict[str, bool]:
        async with self.lock:
            return {username: True for username in self.user_conns.keys()}
