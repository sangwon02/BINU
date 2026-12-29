"""Sealed Sender 메시지 전송/구독 (`/messages/send`, WS `/messages/subscribe`).

- POST /messages/send: OuterEnvelope 를 recipient_id 큐에 삽입. 서버는 봉투를
  **decode 하지 않는다** (opaque base64). delivery_token 이 제공되면 유효성
  검사(revoked=True 이면 403).  큐 commit 이후, recipient 가 현재 WS 로 접속
  중이라면 **즉시** 봉투를 push 한다 (in-process broadcast) → 폰↔폰 지연을
  <1s 로 줄인다. offline 이면 큐에 남아 있다가 다음 subscribe 시 drain.
- WS /messages/subscribe: 인증된 사용자에게 큐잉된 봉투를 순차 push (drain),
  이후에는 push 를 대기하며 클라의 {delivery_receipt_id} ack 만 처리한다.

큐 TTL: 7일 (2026-10-20 · 48h 에서 늘림). lazy cleanup — subscribe 시 queued_at + ttl_ms 지난 항목은
DELETE 후 반환 대상에서 제외. (백그라운드 reaper 를 추가로 두지 않는 이유:
main.py 의 _purge_expired_outbound 루프가 이미 존재하지만, 정상채팅용 큐를
같은 루프에 얹으려면 라이프사이클/DB 세션 관리를 확장해야 한다 — lazy 로
충분히 안전하고 결정론적이라 판단.)
"""

import asyncio
import json
import logging
import uuid
from datetime import timedelta, timezone

from fastapi import (
    APIRouter,
    Header,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from sqlalchemy import delete, select

from binu_server.api.deps import get_current_username, require_current_session, verify_token
from binu_server.db import session as _db_session
from binu_server.db.models import Room, RoomMember
from binu_server.db.normal_e2ee import DeliveryToken, MessageQueue
from binu_server.helpers import extract_token, now_utc
from binu_server.realtime.manager import manager as realtime_manager
from binu_server.schemas.normal_e2ee import MessageSendReq, SessionResetRequestReq
from binu_server.services import live_activity_alerts, relationships

router = APIRouter()
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# In-process WebSocket connection registry
# ---------------------------------------------------------------------------
#
# 단일 워커 로컬 dev 서버 전제. redis / 외부 pubsub 없이 프로세스 내부에서
# recipient_id -> [WebSocket, ...] 를 유지한다. 동일 사용자가 여러 기기/탭에서
# 접속할 수 있으므로 list 로 관리한다.
#
# 락 전략: register/unregister/조회 모두 `_connections_lock` 아래에서 수행한다.
# push 시에는 (1) 락 아래에서 대상 WS 리스트의 **스냅샷** 을 뽑고, (2) 락을
# 놓은 뒤 실제 send_json 을 await 한다 — 이 방식이 mid-iteration unregister
# 와의 경합을 원천 차단한다 (dict 를 잠근 채 await 하지 않는다).
_connections: dict[str, list[WebSocket]] = {}
_connections_lock = asyncio.Lock()
# 위 레지스트리 중 `/messages/subscribe` 소켓만 — `/kauthor/relay` 도 같은 dict 에
# 등록되므로, "이 사람이 메시지를 받을 소켓을 열어 두었나" 는 이 집합으로 가린다.
_subscriber_sockets: set[WebSocket] = set()


async def _register(user_id: str, websocket: WebSocket, *, subscriber: bool = False) -> None:
    async with _connections_lock:
        _connections.setdefault(user_id, []).append(websocket)
        if subscriber:
            _subscriber_sockets.add(websocket)


async def disconnect_user_sockets(user_id: str) -> int:
    """이 사용자의 정상채팅 WS(`/messages/subscribe` · `/kauthor/relay`)를 전부 끊는다.

    단일 세션 정책(2026-09-08)이 쓴다. 이 레지스트리(`_connections`)는 레거시 `/ws` 의
    `manager.user_conns` 와 **별개**라, 그쪽만 끊으면 이전 기기가 메시지 구독과 K_author
    릴레이를 그대로 유지한 채 남는다 — 로그인 화면으로 쫓겨난 기기가 뒤에서 계속
    봉투를 받아 가는 상태가 된다.

    소켓 제거는 하지 않는다 — 각 핸들러의 finally 가 `_unregister` 로 정리한다.

    @return 끊은 소켓 수
    """
    async with _connections_lock:
        sockets = list(_connections.get(user_id) or [])
    if not sockets:
        return 0
    await asyncio.gather(
        *(ws.close(code=status.WS_1008_POLICY_VIOLATION) for ws in sockets),
        return_exceptions=True,
    )
    return len(sockets)


async def _unregister(user_id: str, websocket: WebSocket) -> None:
    async with _connections_lock:
        _subscriber_sockets.discard(websocket)
        conns = _connections.get(user_id)
        if not conns:
            return
        try:
            conns.remove(websocket)
        except ValueError:
            pass
        if not conns:
            _connections.pop(user_id, None)


async def _snapshot_connections(user_id: str) -> list[WebSocket]:
    async with _connections_lock:
        conns = _connections.get(user_id)
        # shallow copy → 락 밖에서 안전하게 순회.
        return list(conns) if conns else []


async def _has_subscriber(user_id: str) -> bool:
    async with _connections_lock:
        return any(ws in _subscriber_sockets for ws in _connections.get(user_id) or ())


async def _has_relay_socket(user_id: str) -> bool:
    """`/kauthor/relay` 소켓이 붙어 있나 — 메시지 소켓이 아닌 등록 소켓이 그것이다 (2026-11-11).

    앱은 키 재요청 같은 제어 프레임을 이 소켓에서만 듣는다. 메시지 소켓만 붙어 있으면 그 프레임은
    앱에서 버려진다(`normal-message-socket` 은 봉투가 아닌 프레임을 무시한다).
    """
    async with _connections_lock:
        return any(ws not in _subscriber_sockets for ws in _connections.get(user_id) or ())


async def receive_frame(websocket: WebSocket) -> dict | None:
    """클라 프레임 하나를 dict 로 받는다. JSON 객체가 아니면 None (무시하면 된다).

    `receive_json` 은 깨진 프레임 하나에 예외를 던지고, 핸들러가 그 예외를 삼키면
    소켓이 열린 채 아무도 읽지 않는 상태로 남았다 (2026-10-20 · uvicorn 0.24 재현) —
    서버는 그 소켓으로 계속 push 하고 앱은 "연결됨" 이라 다시 붙지 않는다. 프레임
    하나가 소켓 전체를 망가뜨리지 않게 여기서 거른다.
    """
    message = await websocket.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message.get("code") or status.WS_1000_NORMAL_CLOSURE)
    raw = message.get("text")
    if raw is None and message.get("bytes") is not None:
        raw = message["bytes"].decode("utf-8", "replace")
    try:
        data = json.loads(raw) if raw else None
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def is_ping(frame: dict) -> bool:
    """앱 하트비트 (`{"type": "ping"}`). 받으면 `{"type": "pong"}` 로 답한다.

    앱은 이 답이 끊기면 소켓이 죽었다고 보고 다시 붙는다 — 망 전환 · 기기 잠자기
    뒤에 OS 가 소켓을 "열림" 으로 둔 채 실제로는 끊긴 상태(half-open)를 앱이
    스스로 알아챌 다른 방법이 없다.
    """
    return frame.get("type") == "ping"


PONG = {"type": "pong"}


async def close_after_error(websocket: WebSocket, where: str, username: str) -> None:
    """핸들러가 예상 못 한 예외로 끝날 때 — 소켓을 **반드시** 닫는다 (1011).

    닫지 않고 return 하면 앱 쪽 소켓이 열린 채 남는다 (위 `receive_frame` 참고).
    닫으면 앱이 재연결하고, 재연결 drain 이 못 받은 봉투를 다시 준다.
    """
    logger.warning("%s handler failed user=%s · closing 1011", where, username, exc_info=True)
    try:
        await websocket.close(code=status.WS_1011_INTERNAL_ERROR)
    except Exception:  # noqa: BLE001 — 이미 끊긴 소켓
        pass


async def _push_to_recipient(recipient_id: str, item: dict) -> None:
    """등록된 모든 WS 로 봉투를 push. 실패한 소켓은 등록 해제.

    HTTP 요청 응답을 지연시키지 않기 위해 fire-and-forget 태스크로 호출된다.
    """
    conns = await _snapshot_connections(recipient_id)
    if not conns:
        return

    async def _send(ws: WebSocket) -> WebSocket | None:
        try:
            await ws.send_json(item)
            return None
        except Exception:
            # 끊긴 소켓 · 이미 닫힌 소켓 · 직렬화 이외의 실패 — 모두 unregister.
            return ws

    # 소켓마다 **동시에** 보낸다 (2026-10-21 · 에뮬 실측). 차례로 보내면 앞에 남은 끊긴 소켓
    # (앱을 강제 종료해 서버가 아직 정리하지 못한 것)에 쓰는 동안 새로 붙은 소켓이 기다렸다 —
    # 앱을 켠 직후 비밀 단톡 K_author 응답이 6초씩 늦게 와서 첫 요청이 늘 허탕이 됐다.
    results = await asyncio.gather(*(_send(ws) for ws in conns))
    for ws in results:
        if ws is not None:
            await _unregister(recipient_id, ws)


async def push_or_hold(recipient_id: str, item: dict, dedup_key: str) -> None:
    """단톡 키 재요청 전용 — 받는 사람의 `/kauthor/relay` 가 붙어 있으면 바로 보내고, 아니면
    보관했다가 다음 relay 접속 때 보낸다 (2026-11-11 · `services/relay_signals.py`).

    세션 재설정 요청은 보관하지 않는다 — 늦게 도착하면 그 사이 새로 맺은 세션을 다시 부순다.
    """
    from binu_server.services import relay_signals

    if await _has_relay_socket(recipient_id):
        await _push_to_recipient(recipient_id, item)
        return
    await relay_signals.hold(recipient_id, item, dedup_key)
    # 보관하는 사이 상대가 relay 에 붙었을 수 있다 — 그 접속은 빈 보관함을 읽고 지나갔으니 지금 보낸다.
    # 두 번 가도 앱이 중복을 접는다.
    if await _has_relay_socket(recipient_id):
        await deliver_held(recipient_id)


async def _send_to_relay(recipient_id: str, item: dict) -> bool:
    """`/kauthor/relay` 소켓에만 보낸다. 하나라도 보냈으면 True — 실패한 소켓은 등록 해제한다."""
    async with _connections_lock:
        relays = [
            ws for ws in _connections.get(recipient_id) or () if ws not in _subscriber_sockets
        ]
    sent = False
    for ws in relays:
        try:
            await ws.send_json(item)
            sent = True
        except Exception:  # noqa: BLE001 — 끊긴 소켓
            await _unregister(recipient_id, ws)
    return sent


async def deliver_held(recipient_id: str) -> None:
    """보관한 요청을 지금 붙어 있는 relay 소켓으로 보내고, **실제로 보낸 것만** 지운다.

    보내다 relay 가 끊기면 남은 것은 다음 접속 때 다시 간다.
    """
    from binu_server.services import relay_signals

    held = await relay_signals.peek(recipient_id)
    sent: list[int] = []
    try:
        for row_id, payload in held:
            if not await _send_to_relay(recipient_id, payload):
                break
            sent.append(row_id)
    finally:
        await relay_signals.drop(sent)


async def _validate_delivery_token(session, token: str, recipient_id: str) -> bool:
    """revoked=False 이고 for_user_id 가 일치할 때만 유효."""
    row = (
        await session.execute(
            select(DeliveryToken).where(DeliveryToken.token_hex == token)
        )
    ).scalar_one_or_none()
    if row is None or row.revoked or row.for_user_id != recipient_id:
        return False
    return True


# 소켓이 열려 있는 수신자에게는 이만큼 ack 를 기다렸다가, 그때까지 ack 가 없으면
# 알림을 보낸다. 정상 왕복은 1초 안쪽이다.
PUSH_ACK_GRACE_SEC = 5.0


async def _still_queued(delivery_receipt_id: str) -> bool:
    async with _db_session.AsyncSessionLocal() as session:
        row = (
            await session.execute(
                select(MessageQueue.id).where(
                    MessageQueue.delivery_receipt_id == delivery_receipt_id
                )
            )
        ).first()
        return row is not None


async def _app_seems_alive(user_id: str) -> bool:
    """앱이 떠 있을 법한가 — 메시지 소켓이나 레거시 `/ws` 가 하나라도 열려 있다.

    `/ws` 만 있고 메시지 소켓이 없는 건 보통 재연결 중인 1~2초다. 그 틈에 온 메시지에
    바로 알림을 쏘면 곧이어 앱이 직접 띄우는 알림과 겹친다 — 그래서 이때도 ack 를
    기다린다.
    """
    if await _has_subscriber(user_id):
        return True
    async with realtime_manager.lock:
        return bool(realtime_manager.user_conns.get(user_id))


async def _push_fcm_best_effort(
    recipient_id: str,
    sender: str,
    delivery_receipt_id: str,
    conversation_id: str | None = None,
) -> None:
    """원격 알림(FCM) — 수신자 앱이 이 봉투를 **실제로 받지 못했을 때만** 보낸다.

    판정은 "열린 소켓이 있나" 가 아니라 "ack 가 왔나" 다 (2026-10-20). 예전에는
    레거시 `/ws` 소켓이 하나라도 등록돼 있으면 알림을 건너뛰었는데, 그 소켓은
    아이폰이 앱을 백그라운드에서 얼린 뒤에도 · 망이 바뀐 뒤에도 서버 쪽에서는 한동안
    열려 있다. 그동안 온 메시지는 알림 없이 큐에만 쌓여 "보냈는데 안 왔다" 가 됐다.

    - 열린 소켓이 하나도 없다 → 앱이 꺼져 있다 · 바로 보낸다.
    - 있다 → `PUSH_ACK_GRACE_SEC` 기다린 뒤 아직 큐에 남아 있으면 보낸다. 앱이 살아서
      받았다면 ack 로 이미 지워졌고, 앱이 직접 로컬 알림을 띄운다
      (`chat-notifications.ts`) — 중복 알림이 나가지 않는다.

    best-effort — 어떤 실패도 메시지 전송을 깨뜨리지 않는다. `asyncio.create_task` 로
    띄우므로 예외를 여기서 삼키지 않으면 "Task exception was never retrieved" 로
    흘러가 로그만 더럽힌다.
    """
    try:
        if await _app_seems_alive(recipient_id):
            await asyncio.sleep(PUSH_ACK_GRACE_SEC)
            if not await _still_queued(delivery_receipt_id):
                return
            logger.info(
                "push(content-free) no ack in %.0fs to=%s · sending",
                PUSH_ACK_GRACE_SEC,
                recipient_id,
            )
        if conversation_id:
            await realtime_manager.push_content_free_to_recipient(
                recipient_id,
                sender=sender,
                conversation_id=conversation_id,
                delivery_receipt_id=delivery_receipt_id,
            )
        else:
            await realtime_manager.push_content_free_to_recipient(
                recipient_id, sender=sender, delivery_receipt_id=delivery_receipt_id
            )
    except Exception as exc:  # noqa: BLE001 — best-effort 경계
        logger.warning("content-free push failed to=%s: %s", recipient_id, exc)


@router.post("/messages/session_reset/request")
async def request_session_reset(
    body: SessionResetRequestReq, authorization: str | None = Header(default=None)
):
    """1:1 X3DH 세션 재수립 요청 relay — 그룹의 SKDM 재요청과 같은 모양.

    수신자가 자기 Signal 세션을 잃었는데(재설치 · 로그아웃 · vault 삭제) 발신자는
    세션이 살아 있다고 믿으면, 발신자는 ek_pub 없는 continuation 봉투를 계속 보내고
    수신자는 X3DH respond 를 못 해 전부 버린다. 화면에 아무것도 안 뜨고 발신자는 그
    사실을 모른다 — 이 요청이 그 사실을 알리는 유일한 경로다.

    Fire-and-forget · sender 가 오프라인이면 signal 은 폐기되고 응답은 200 이다.
    수신자는 다음 프레임에서 같은 실패를 다시 감지해 재요청하므로 큐가 필요 없다
    (그룹 SKDM 재요청과 동일한 규율).

    Zero-knowledge · 서버는 두 사용자 id 만 관찰한다. 봉투도 키도 오가지 않으므로
    이 경로로 새는 정보는 "이 둘이 대화 중" 이며, 그건 메시지 릴레이로 이미 안다.

    친구 게이트는 걸지 않는다 — 단톡의 비친구 멤버끼리도 쓴다. 차단한 쌍만 200 으로 조용히
    끝낸다 (2026-10-27).
    """
    requester = await get_current_username(authorization)
    # 자기 자신에게는 보내지 않는다 — 자기 세션은 자기가 지우면 되고, 허용하면
    # 남의 계정 id 를 넣어 signal 을 흘리는 통로가 하나 늘어난다.
    if body.sender_id == requester:
        raise HTTPException(status_code=400, detail="cannot request from self")
    async with _db_session.AsyncSessionLocal() as session:
        blocked = await relationships.is_blocked_either(session, requester, body.sender_id)
    if blocked:
        return {"status": "ok"}
    await _push_to_recipient(
        body.sender_id,
        {
            "kind": "session_reset_request",
            "requester_id": requester,
        },
    )
    return {"status": "ok"}


# `_group_membership_verdict` 의 표시 — `g_` · `sg_` id 인데 서버에 방 행이 없다 (2026-10-29).
GROUP_ROOM_MISSING = "group_room_missing"


async def _group_membership_verdict(
    session, conversation_id: str | None, sender: str, recipient: str
) -> str | None:
    """단톡(`g_` · `sg_`) 봉투의 멤버십 판정 (2026-10-21). 문제 없으면 None.

    단톡 fan-out 은 보내는 앱이 받는 사람마다 이 엔드포인트를 부른다. 보내는 앱의 멤버
    목록은 세 출처(로컬 meta · 서버 목록 · Sender Chain)의 합집합이라(`use-normal-group.ts`),
    방을 나간 사람도 Sender Chain 에 남아 계속 봉투가 갔다 — 그 앱 주석은 "서버가
    멤버십을 검사하니 실제로 배달되지 않는다" 고 적었지만 여기엔 그 검사가 없었다.
    에뮬 5대 실측: 나간 사람이 나간 뒤 메시지를 그대로 받아 저장했다.

    - 받는 사람이 방에 없다 → `"recipient_not_member"` — 큐에 넣지 않고 200 으로 끝낸다.
      보내는 앱(옛 빌드 포함)이 그 사람 몫을 실패로 보지 않게 한다.
    - 보내는 사람이 방에 없다 → `"sender_not_member"` — 403.
    - 서버에 방 행이 없다 → `GROUP_ROOM_MISSING` — 멤버십은 예전처럼 보지 않고, 호출자가 1:1 과
      같은 차단 · 비공개 판정(`_roomless_group_relation_verdict`)을 건다 (2026-10-29). 지어낸
      `g_` id 하나로 차단 · 비공개 계정 게이트를 건너뛰고 알림까지 띄울 수 있었다.

    비밀 단톡(`sg_`)도 같다 (2026-10-21 · 에뮬 5대 실측). 처음엔 "비밀 단톡은 서버에 방 행이
    없다" 고 보고 뺐는데, 실제로는 방 행과 멤버 행이 있다(나감·초대 신호가 이 멤버십으로 검사된다).
    빠져 있던 동안 비밀 단톡을 나간 사람에게도 봉투가 쌓였고, 다시 초대되자 **나가 있던 동안의
    대화가 그대로 열렸다.**
    """
    if conversation_id is None or not conversation_id.startswith(("g_", "sg_")):
        return None
    room = (await session.execute(select(Room.id).where(Room.id == conversation_id))).first()
    if room is None:
        return GROUP_ROOM_MISSING
    rows = (
        await session.execute(
            select(RoomMember.username).where(
                RoomMember.room_id == conversation_id,
                RoomMember.username.in_([sender, recipient]),
            )
        )
    ).all()
    members = {r[0] for r in rows}
    if sender not in members:
        return "sender_not_member"
    if recipient not in members:
        return "recipient_not_member"
    return None


async def _direct_relation_verdict(session, body: MessageSendReq, sender: str) -> str | None:
    """1:1 봉투(`conversation_id` 없음)의 관계 판정 (2026-10-27). 문제 없으면 None.

    서버는 JWT 로 보내는 사람을 안다(봉투 안의 sealed sender · `sender_hint` 는 보지 않는다).

    - 어느 쪽이든 차단 → `"blocked"` — 큐 · 라이브 · 알림 없이 200 으로 끝낸다. 위
      `recipient_not_member` 와 같은 모양이라 보내는 앱(옛 빌드 포함)이 실패로 보지 않고 다시
      보내지도 않는다 — 막힌 쪽은 차단을 알 수 없다.
    - 비밀 1:1(`message_kind='secret'`) → 더 보지 않는다. 이미 있는 비밀 대화를 건드리지 않는다
      (비밀 축은 K_author 로 따로 막힌다).
    - 일반 1:1 → `can_send_normal` 이 아니면(비공개 계정이 아직 승인하지 않음) `"recipient_private"`
      — 403. 없는 받는 사람 · 나에게 보내기는 예전처럼 통과한다.

    단톡 봉투는 여기 오지 않는다 — 멤버십 판정(`_group_membership_verdict`)만 본다. 서버에 방 행이
    없는 단톡 id 는 `_roomless_group_relation_verdict` 가 따로 본다.
    """
    if body.conversation_id is not None:
        return None
    if await relationships.is_blocked_either(session, sender, body.recipient_id):
        return "blocked"
    if body.message_kind == "secret":
        # 탈퇴한 사람 앞으로는 비밀 봉투도 쌓지 않는다 (2026-12-10) — 일반은 아래 판정이 막는다.
        if await relationships.is_retired(session, body.recipient_id):
            return "recipient_private"
        return None
    if not await relationships.can_send_normal(session, sender, body.recipient_id):
        return "recipient_private"
    return None


async def _roomless_group_relation_verdict(session, sender: str, recipient: str) -> str | None:
    """서버에 방 행이 없는 `g_` · `sg_` 봉투의 관계 판정 (2026-10-29). 문제 없으면 None.

    방 행이 없으면 멤버십을 볼 수 없어 예전에는 아무 검사 없이 큐 · 라이브 · 알림까지 나갔다 —
    막힌 사람이 지어낸 `g_` id 를 실으면 1:1 차단 · 비공개 게이트를 그대로 건너뛰고, 막은 사람
    잠금화면에 막힌 사람 닉네임으로 알림(Live Activity 포함)이 떴다. 앱의 차단 거름도
    `conversation_id` 가 있는 프레임은 보지 않는다.

    - 어느 쪽이든 차단 → `"blocked"`.
    - `can_send_normal` 이 아니다(비공개 계정이 아직 승인하지 않음) → `"recipient_private"`.

    둘 다 1:1 처럼 403 이 아니라 200 + `skipped` 로 끝낸다 — 옛 앱이 단톡 fan-out 한 사람 몫을
    실패로 띄우지 않고, 막힌 쪽은 차단을 알 수 없다. 방 행이 있는 진짜 단톡은 여기 오지 않는다
    (멤버끼리의 차단은 단톡에서 보지 않는다). 키 배포(SKDM · 마스터 키)도 같은 판정을 받는다
    (`group_key_envelope_verdict`).
    """
    if await relationships.is_blocked_either(session, sender, recipient):
        return "blocked"
    if not await relationships.can_send_normal(session, sender, recipient):
        return "recipient_private"
    return None


async def group_key_envelope_verdict(
    session, group_id: str, sender: str, recipient: str
) -> str | None:
    """단톡 키 배포 봉투(SKDM · 그룹 마스터 키) 한 통의 판정 (2026-10-29). 문제 없으면 None.

    `POST /groups/sender_key_dist` · `POST /groups/{gid}/master_key_dist` 는 아무 검사 없이 아무
    `group_id` 로 아무에게나 큐 · 라이브 push 를 했다. 받는 앱은 모르는 그룹 id 라도 Sender Chain ·
    마스터 키를 설치하고, 그 뒤 오는 단톡 메시지를 알림과 함께 띄운다 — `/messages/send` 에 건
    차단 · 비공개 · 멤버십 게이트를 키 배포 쪽으로 돌아 건너뛸 수 있었다.

    판정은 `/messages/send` 의 단톡 봉투와 같다 (두 헬퍼를 그대로 쓴다):

    - 서버에 방 행이 있다 → `_group_membership_verdict` — `"sender_not_member"` ·
      `"recipient_not_member"`. 멤버끼리의 차단은 보지 않는다(진짜 단톡은 예전처럼 배달).
    - 방 행이 없다 → `_roomless_group_relation_verdict` — `"blocked"` · `"recipient_private"`.
    - `g_` · `sg_` 형식이 아닌 id 도 방 행이 없는 것으로 본다. 마스터 키 경로의 path id 는 형식
      검사가 없고, 받는 앱은 그런 프레임을 1:1 파이프라인으로 연다 — 거르지 않으면 1:1 차단 ·
      비공개 게이트를 그대로 건너뛴다.
    """
    verdict = await _group_membership_verdict(session, group_id, sender, recipient)
    if verdict == GROUP_ROOM_MISSING or not group_id.startswith(("g_", "sg_")):
        return await _roomless_group_relation_verdict(session, sender, recipient)
    return verdict


@router.post("/messages/send")
async def send_message(
    body: MessageSendReq, authorization: str | None = Header(default=None)
):
    sender = await get_current_username(authorization)
    delivery_receipt_id = uuid.uuid4().hex
    async with _db_session.AsyncSessionLocal() as session:
        if body.delivery_token is not None:
            if not await _validate_delivery_token(session, body.delivery_token, body.recipient_id):
                raise HTTPException(status_code=403, detail="invalid delivery token")
        direct = await _direct_relation_verdict(session, body, sender)
        if direct == "blocked":
            logger.info("direct envelope skipped · blocked pair to=%s", body.recipient_id)
            return {"status": "ok", "delivery_receipt_id": delivery_receipt_id, "skipped": direct}
        if direct == "recipient_private":
            raise HTTPException(status_code=403, detail="recipient_private")
        verdict = await _group_membership_verdict(
            session, body.conversation_id, sender, body.recipient_id
        )
        if verdict == "sender_not_member":
            raise HTTPException(status_code=403, detail="not a member of this group")
        if verdict == "recipient_not_member":
            logger.info(
                "group envelope skipped · recipient left group=%s to=%s",
                body.conversation_id,
                body.recipient_id,
            )
            return {"status": "ok", "delivery_receipt_id": delivery_receipt_id, "skipped": verdict}
        if verdict == GROUP_ROOM_MISSING:
            roomless = await _roomless_group_relation_verdict(session, sender, body.recipient_id)
            if roomless is not None:
                logger.info(
                    "group envelope skipped · no room row (%s) group=%s to=%s",
                    roomless,
                    body.conversation_id,
                    body.recipient_id,
                )
                return {
                    "status": "ok",
                    "delivery_receipt_id": delivery_receipt_id,
                    "skipped": roomless,
                }
        session.add(
            MessageQueue(
                recipient_id=body.recipient_id,
                envelope_base64=body.envelope_base64,
                delivery_receipt_id=delivery_receipt_id,
                queued_at=now_utc(),
                conversation_id=body.conversation_id,
                # Phase 1 · Envelope 스키마 재설계 (2026-08-02) · pass-through.
                # ⚠️ sender_hint · 서버 로직 · 인증 판단 · 절대 · 사용 안 함 (UI 힌트
                # / 디버그 전용). Phase 8 Sealed Sender 도입 후 · 항상 null 로 통일.
                sender_hint=body.sender_hint,
                message_kind=body.message_kind,
            )
        )
        await session.commit()

    # 큐 commit 이후 live subscriber 에게 즉시 push.  send_json 실패가 HTTP
    # 응답을 지연시키지 않도록 백그라운드 태스크로 fire-and-forget.
    item = {
        "delivery_receipt_id": delivery_receipt_id,
        "envelope_base64": body.envelope_base64,
        "conversation_id": body.conversation_id,
        # Phase 1 · Envelope 스키마 재설계 · WS frame · pass-through.
        # 수신측 앱이 · UI 힌트 · 라우팅 hint 로만 소비. 서버는 여전히 봉투 · opaque.
        "sender_hint": body.sender_hint,
        "kind": body.message_kind,
    }
    asyncio.create_task(_push_to_recipient(body.recipient_id, item))

    # 원격 알림(FCM). 수신자 앱이 이 봉투를 ack 하지 못했을 때만 나간다 —
    # 판정은 _push_fcm_best_effort 안에서 한다.
    #
    # ⚠️ 비밀 프레임은 절대 알리지 않는다 — 제품 규율상 비밀채팅은 무알림이다.
    #
    # 2026-08-06 fix. 옛 판정은 `conversation_id is None` 이었고 근거 주석은
    # "비밀 프레임만 conversation_id 를 싣는다" 였다. 그 전제는 P2-CD Step 9
    # (2026-08-03) 에 뒤집혔다 — 비밀 1:1 은 conversation_id 대신
    # `message_kind='secret'` 로 이관됐고, conversation_id 는 **그룹 전용** 슬롯이
    # 됐다 (app-rn/src/features/chats/normal-message-api.ts). 그래서 옛 판정은
    # 두 가지를 동시에 틀렸다:
    #   • 비밀 1:1 (kind='secret' · cid=None) → 알림이 **나갔다** (규율 위반 ·
    #     잠금화면에 발신자 이름이 뜬다)
    #   • 정상 그룹 (cid='g_…') → 알림이 **안 나갔다** (기능 손실)
    #
    # 새 판정은 두 축을 모두 본다. 비밀 그룹은 kind 를 싣지 않으므로 sg_ 접두로
    # 가린다 (접두는 이미 relay 라우팅 축이라 서버가 보는 정보가 늘지 않는다).
    is_secret_frame = body.message_kind == "secret" or (
        body.conversation_id is not None and body.conversation_id.startswith("sg_")
    )
    # 메시지 수정본은 알리지 않는다 (2026-10-31 · `MessageSendReq.silent`). 큐 · WS 전달은 위에서
    # 이미 끝났다 — 앱이 켜져 있으면 그대로 받아 말풍선을 고친다.
    if not is_secret_frame and not body.silent:
        asyncio.create_task(
            _push_fcm_best_effort(
                body.recipient_id, sender, delivery_receipt_id, body.conversation_id
            )
        )

    return {"status": "ok", "delivery_receipt_id": delivery_receipt_id}


# 큐 보관 하한 (2026-10-20 · 48h → 7일). 앱을 이틀 넘게 안 연 사람은 그동안 온
# 메시지를 통째로 잃었다 — 접속하는 순간 drain 보다 이 삭제가 먼저 돈다. 옛 행은
# ttl_ms 에 48h 가 박혀 있어서, 기본값만 바꾸면 이미 쌓인 메시지는 여전히 48h 에
# 지워진다. 그래서 판정 쪽에서 하한을 건다.
QUEUE_TTL_FLOOR_MS = 7 * 24 * 60 * 60 * 1000


async def _reap_expired(session, recipient_id: str) -> None:
    """queued_at + max(ttl_ms, 7일) 지난 항목 삭제 (lazy)."""
    rows = (
        (
            await session.execute(
                select(MessageQueue).where(MessageQueue.recipient_id == recipient_id)
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        # queued_at 가 naive 로 저장된 sqlite/aiosqlite 경우에도 안전하게 비교.
        queued_at = row.queued_at
        if queued_at.tzinfo is None:
            queued_at = queued_at.replace(tzinfo=timezone.utc)
        deadline = queued_at + timedelta(milliseconds=max(row.ttl_ms, QUEUE_TTL_FLOOR_MS))
        if now_utc() > deadline:
            await session.execute(
                delete(MessageQueue).where(MessageQueue.id == row.id)
            )
    await session.commit()


async def _drain_pending(recipient_id: str) -> list[dict]:
    async with _db_session.AsyncSessionLocal() as session:
        await _reap_expired(session, recipient_id)
        rows = (
            (
                await session.execute(
                    select(MessageQueue)
                    .where(MessageQueue.recipient_id == recipient_id)
                    .order_by(MessageQueue.queued_at.asc(), MessageQueue.id.asc())
                )
            )
            .scalars()
            .all()
        )
        return [
            {
                "delivery_receipt_id": row.delivery_receipt_id,
                "envelope_base64": row.envelope_base64,
                "conversation_id": row.conversation_id,
                # Phase 1 · Envelope 스키마 재설계 · drain · 시에도 · 동일 · pass-through.
                "sender_hint": row.sender_hint,
                "kind": row.message_kind,
                # 아이폰 다이내믹 아일랜드(편지 Live Activity)로 실제로 알린 봉투 표시 (2026-10-27).
                # 앱은 이 표시가 있는 봉투에서만 자기 배너를 거른다(`live_activity_alerts`). 숫자만
                # 센 봉투 · 배너로 알린 봉투 · 실시간 push 에는 없다. 모르는 앱은 무시한다.
                **(
                    {"live_activity_alerted": True}
                    if live_activity_alerts.was_alerted(row.delivery_receipt_id)
                    else {}
                ),
            }
            for row in rows
        ]


async def _ack_receipt(recipient_id: str, receipt_id: str) -> bool:
    async with _db_session.AsyncSessionLocal() as session:
        result = await session.execute(
            delete(MessageQueue).where(
                MessageQueue.delivery_receipt_id == receipt_id,
                MessageQueue.recipient_id == recipient_id,
            )
        )
        await session.commit()
        return getattr(result, "rowcount", 0) >= 1


@router.websocket("/messages/subscribe")
async def subscribe_messages(websocket: WebSocket):
    token = extract_token(websocket)
    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    try:
        payload = verify_token(token)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    username = payload.get("sub")
    if not username:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    # 단일 세션 정책 — 세대가 지난 토큰으로는 구독을 열 수 없다.
    try:
        await require_current_session(username, payload)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await websocket.accept()
    # push 대상으로 등록 — drain 도중 도착한 신규 메시지는 push 경로로 오지만,
    # drain 이 이미 그 항목을 큐에서 읽어 delivered 하는 경우 클라가 중복
    # 프레임을 받을 수 있다.  wire 상 delivery_receipt_id 가 동일하므로 클라의
    # ack 는 idempotent (같은 id 를 두 번 ack 해도 두번째는 rowcount=0 → 무해).
    # 클라측에서 이미 처리한 id 는 자연스레 dedupe 된다.
    await _register(username, websocket, subscriber=True)
    try:
        # 접속 즉시 큐잉된 봉투 flush (offline 동안 쌓인 것들).
        pending = await _drain_pending(username)
        for item in pending:
            await websocket.send_json(item)

        # push 는 send_message → _push_to_recipient 경로로 이루어지므로 이 루프는
        # 클라의 ack 와 하트비트만 받는다. timeout 없이 무한 대기.
        while True:
            data = await receive_frame(websocket)
            if data is None:
                continue
            if is_ping(data):
                await websocket.send_json(PONG)
                continue
            receipt = data.get("delivery_receipt_id")
            if receipt:
                ok = await _ack_receipt(username, receipt)
                if ok:
                    live_activity_alerts.forget(receipt)
                await websocket.send_json(
                    {"type": "ack_result", "delivery_receipt_id": receipt, "ok": ok}
                )
    except WebSocketDisconnect:
        return
    except Exception:
        await close_after_error(websocket, "messages/subscribe", username)
    finally:
        await _unregister(username, websocket)
