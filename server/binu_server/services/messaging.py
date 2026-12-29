"""메시지 송수신·히스토리·큐·실시간 팬아웃 메서드 (ConnectionManager 에서 추출한 MessagingMixin).

왜: 모놀리스 ConnectionManager 에서 "메시징(messaging)" 도메인 메서드만 떼어내
표면을 줄인다. 동작은 그대로 — 메서드 본문을 한 줄도 바꾸지 않고 옮기기만 한다.
ConnectionManager 가 이 Mixin 을 상속하므로 self._assert_room_member /
self._get_nickname / self._update_room_last / self.lock / self.user_conns 같은
공유 헬퍼·상태는 런타임에 그대로 해결된다(상속).

대화 정책 메서드(get/save_conversation_policy · _assert_room_member)는 이번
범위가 아니라 별도 PolicyKeysMixin 에 있고 · ConnectionManager 가 상속하므로 여기서
self 로 호출하면 런타임에 해결된다. (SecretConversationKey 관련 메서드는 P2-CD
Step 2 에서 폐기됐다.)

1:1(일반 · 비밀) peer 축 릴레이는 메시지 내용을 저장하지 않는다. 유일한 예외는 읽음 커서의
**마지막 시각** — (보낸 사람, 받는 사람, 방 범위)마다 하나, 메모리에만, 7일 (2026-10-27 ·
`remember_peer_read_cursor` · `replay_peer_read_cursors`).
"""

import hashlib
import json
import logging
import math
import re
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, WebSocket
from sqlalchemy import and_, delete, func, select

from binu_server.db.models import ChatLog, OutboundMessage, ReadReceipt, Room, RoomMember
from binu_server.db.session import get_db
from binu_server.helpers import _evt, _parse_iso, _send_json_many, now_utc
from binu_server.schemas import SendMessagePayload
from binu_server.serialization import (
    _reply_snippet_for,
    compute_durable_receipt_status,
    compute_unread_member_count,
    serialize_message_response,
)
from binu_server.services import relationships

# Phase 6 (2026-08-03) · media_storage 모듈 폐기 · 인라인 문서 미리보기 · MIME 판별
# 은 서버가 · 더는 · 하지 않는다 (봉인 봉투 안에만 존재). is_document_mime ·
# media_id_from_url 은 함께 · 삭제 됐고 · send_rest_message 의 media 분기도
# 폐기됐다.

logger = logging.getLogger(__name__)

# 신호 이벤트를 조립할 때 우리가 직접 채우는 키. 저장된 payload 에 같은 이름이 있어도
# 여기서 걸러야 `_evt(...)` 가 중복 인자로 터지지 않는다.
_SIGNAL_RESERVED_KEYS = frozenset(
    {
        "type",
        "signal_type",
        "local_id",
        "local_message_id",
        "room_id",
        "conversation_id",
        "sender",
        "ts",
        "kind",
    }
)


# 라이브 신호 이벤트에서 **서버가 직접 채우는** 키. 클라이언트 payload 가 이 이름을 쓰면
# 버린다 (2026-11-22 보안).
#
# `_evt("signal", ..., **extra_payload)` 는 payload 를 이벤트 최상위에 그대로 펼친다. 그래서
# `payload={"type": "session_superseded"}` 한 줄이 서버가 보낸 프레임으로 둔갑했다 — 앱은
# `type` 으로 분기하므로 상대를 강제 로그아웃시키거나 `presence_change` ·
# `friend.request.accepted` · 임의 발신자의 `message` 를 지어낼 수 있었다. `sender` 를
# 덮어쓰면 남의 이름으로 삭제 · 폭파 신호를 보내는 것과 같다.
#
# 큐 재생용 `_SIGNAL_RESERVED_KEYS` 보다 좁다: 1:1 축의 폐기 지시는 `room_id` ·
# `conversation_id` 를 payload 로 실어 보내므로(서버가 그 축에서는 채우지 않는다) 축마다
# 서버가 실제로 채우는 키만 막는다.
_LIVE_SIGNAL_SERVER_KEYS = frozenset({"type", "ts", "signal_type", "local_message_id", "sender"})
_LIVE_ROOM_SIGNAL_SERVER_KEYS = _LIVE_SIGNAL_SERVER_KEYS | {"room_id", "conversation_id"}
_LIVE_PEER_SIGNAL_SERVER_KEYS = _LIVE_SIGNAL_SERVER_KEYS | {"peer_user_id"}


def _live_signal_extras(payload: dict | None, server_keys: frozenset) -> dict:
    """라이브 신호에 실을 클라이언트 부가 데이터 — 서버가 채우는 키는 뺀다."""
    if not isinstance(payload, dict):
        return {}
    return {k: v for k, v in payload.items() if k not in server_keys}


def _extra_signal_payload(payload: dict) -> dict:
    """저장된 신호 payload 중 **부가 데이터**만 골라 낸다.

    라이브 push 는 `extra_payload` 를 그대로 splat 하는데, 큐 재생(WS)과 REST 따라잡기
    (`GET /pending`)는 고정 필드 목록으로 이벤트를 다시 조립한다. 그래서 재생된 신호는
    `media_message_id` · `decision` · `file_name` 을 잃고 도착했고, 미디어 저장 요청/응답이
    이 경로를 타면 수신측이 "무엇에 대한 응답인지" 를 몰라 조용히 버렸다.

    payload 가 dict 가 아닌 옛 row 도 있을 수 있어 방어적으로 확인한다.
    """
    if not isinstance(payload, dict):
        return {}
    return {k: v for k, v in payload.items() if k not in _SIGNAL_RESERVED_KEYS}


# 신호 큐의 기본 수명 — 읽음 커서·키 회전 같은 "늦게 받아도 의미 있는" 신호용.
_DEFAULT_SIGNAL_TTL = timedelta(days=30)

# 휘발성 신호 — **늦게 도착하면 오히려 해로운** 것들.
#
# 미디어 저장 승인은 요청자 화면에서 120초, 방장 배너에서 30초짜리 UI 다. 그 시간이
# 지나면 요청자는 이미 '요청 만료' 를 보고 떠났는데, 큐에 30일씩 남아 있으면 방장이
# WS 를 다시 붙일 때마다 그 요청이 되살아난다 — "요청한 적 없는데 상대가 저장을
# 요청했다고 계속 뜬다" 의 정체다. (WS push 는 일부러 `delivered_at` 을 안 찍는다.
# 확정 배달은 `GET /pending` 인데, 라이브 비밀 스레드는 그 따라잡기를 쓰지 않아
# 이 행들이 영원히 미배달로 남는다.)
#
# 수명을 요청자의 최대 대기(120초)보다 조금 길게만 준다. 잠깐 끊겼다 붙은 사람은
# 여전히 받고, 그보다 오래된 것은 조용히 사라진다.
#
# 비밀 단톡 키 다시 요청(`group_kauthor_request`, 2026-10-21)도 같다. 읽는 쪽이 방을 열어
# 두는 동안 주기적으로 다시 보내는 신호라, 30일씩 쌓아 두면 멤버가 재접속할 때마다 수십 ·
# 수백 장이 한꺼번에 재생되고 그때마다 모듈이 키를 다시 봉인한다. 작성자는 모듈을 다시
# 붙일 때 스스로 키를 뿌리므로, 잠깐 끊겼던 사람만 받으면 충분하다.
_EPHEMERAL_SIGNAL_TTL = {
    "secret_media_save_request": timedelta(minutes=3),
    "secret_media_save_response": timedelta(minutes=3),
    "group_kauthor_request": timedelta(minutes=10),
}


def _signal_ttl(signal_type: str) -> timedelta:
    return _EPHEMERAL_SIGNAL_TTL.get(signal_type, _DEFAULT_SIGNAL_TTL)


def is_stale_ephemeral_signal(row) -> bool:
    """이 큐 행이 **이미 의미를 잃은 휘발성 신호**인가.

    수명(`_signal_ttl`)은 새로 쌓이는 행에만 적용된다. 그 전에 30일짜리로 저장된
    행들은 그대로 남아 계속 재생되므로, 배달 직전에 한 번 더 거른다 — 프로덕션
    DB 를 건드리지 않고 옛 행까지 같이 잠재우는 방법이다.

    행을 지우지는 않는다. 만료되면 기존 청소 경로가 알아서 걷어 간다.
    """
    if row.kind != "signal":
        return False
    ttl = _EPHEMERAL_SIGNAL_TTL.get(row.signal_type)
    if ttl is None:
        return False
    created = row.created_at
    if created is None:
        return False
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return now_utc() - created > ttl


# 읽음 커서 — 큐에 쌓여도 **같은 사람의 마지막 값만 의미가 있는** 신호 (2026-10-23).
#
# 단톡 읽음 커서는 방 축 신호라 받는 사람마다 큐 행이 생기고(`_queue_signal_for_room`),
# WS push 는 `delivered_at` 을 찍지 않는다. 확정 배달(`GET /pending`)은 단톡 스레드가 쓰지
# 않아서 이 행들은 30일 동안 그대로 남아 **재접속할 때마다 전부 다시 재생**됐다 — 10/22
# 실측 재접속마다 1~2만 건, 같은 행이 23:04 · 23:15 · 23:21 · 23:25 에 똑같이 다시 왔고
# 앱 JS 가 20~60초씩 묶였다.
#
# 받는 앱은 사람별 커서를 큰 값으로만 올린다(`read-receipt-store.noteRead`). 그래서 같은
# 방 · 같은 보낸 사람의 커서는 뒤에 온 값이 같거나 크면 앞의 것을 대신한다. 단 앞의 것이
# "네 것도 알려 줘"(`req`)를 달았으면 뒤의 것도 달았을 때만 — 그 요청은 받는 앱이 자기
# 커서를 되쏘게 하는 별도 효과라 값만 보고 버리면 안 된다. 같은 사람의 가장 마지막 행은
# 언제나 남고 순서도 그대로라, 마지막 값으로 덮어쓰는 옛 수신측에도 결과가 같다.
READ_CURSOR_SIGNAL = "read_cursor"

# 걷어 낸 행을 지울 때 한 문장에 싣는 id 수 — Postgres(asyncpg) 의 바인드 한도(32767)와
# SQLite 의 변수 한도 안쪽. 처음 한 번은 쌓인 수만 건을 지워야 한다.
_DELETE_CHUNK = 500


def _read_cursor_value(row) -> tuple[float, bool] | None:
    """읽음 커서 행이면 (up_to_ts, req 를 달았나), 아니면 None.

    값을 못 읽는 행(옛 형태 · 깨진 payload)도 None — 그런 행은 지우지도, 남을 대신하지도
    않는다. req 는 0/없음만 "안 달았다" 로 본다. 그 밖의 값은 달았다고 쳐서 남긴다.
    """
    if row.kind != "signal" or row.signal_type != READ_CURSOR_SIGNAL:
        return None
    try:
        payload = json.loads(row.payload_json) if row.payload_json else None
    except ValueError:
        return None
    return _read_cursor_payload_value(payload)


def _read_cursor_payload_value(payload) -> tuple[float, bool] | None:
    """커서 payload(dict)의 (up_to_ts, req 를 달았나) — 못 읽으면 None.

    큐 행(`_read_cursor_value`)과 1:1 커서 기억(`remember_peer_read_cursor`)이 같은 검사를
    쓴다 — 한쪽만 고치면 다른 쪽이 받는 사람의 /ws 접속을 죽이는 값을 들여보낸다.
    """
    if not isinstance(payload, dict):
        return None
    up_to = payload.get("up_to_ts")
    if isinstance(up_to, bool) or not isinstance(up_to, (int, float)):
        return None
    # 아주 큰 정수(309자리 이상)는 float 로 바꿀 때 OverflowError 다 — 방 멤버 누구나
    # POST /signals 로 넣을 수 있는 값이라, 여기서 새면 받는 사람의 /ws 접속이 매번 죽는다.
    # 못 읽는 값으로 친다(지우지도 대신하지도 않는다).
    try:
        value = float(up_to)
    except (OverflowError, ValueError):
        return None
    if not math.isfinite(value):
        return None
    return value, payload.get("req") not in (None, 0)


def superseded_read_cursor_ids(rows) -> set[int]:
    """뒤의 커서가 대신하므로 다시 보낼 필요가 없는 읽음 커서 행 id.

    `rows` 는 재생 순서(오래된 것 먼저)대로 받는다. 뒤에서부터 (받는 사람, 방, 보낸 사람)
    마다 뒤쪽 행들의 가장 큰 커서 값을 — 전체 · req 를 단 것 따로 — 들고 내려오며, 그 값이
    이 행의 값 이상이면 이 행은 대신된다. 커서가 아닌 행은 결과에 들어가지 않는다.
    """
    superseded: set[int] = set()
    best_any: dict[tuple, float] = {}
    best_req: dict[tuple, float] = {}
    for row in reversed(rows):
        cursor = _read_cursor_value(row)
        if cursor is None:
            continue
        up_to, req = cursor
        key = (row.recipient, row.room_id, row.sender)
        cover = (best_req if req else best_any).get(key)
        if cover is not None and cover >= up_to:
            superseded.add(row.id)
        best_any[key] = max(best_any.get(key, up_to), up_to)
        if req:
            best_req[key] = max(best_req.get(key, up_to), up_to)
    return superseded


# 1:1 읽음 커서 기억 (2026-10-27) — peer 축 무저장 릴레이의 **유일한 예외**.
#
# 1:1(일반 · 비밀) 신호는 서버에 방이 없어 큐 없이 라이브로만 흘린다(`_queue_signal_for_peer`).
# 그래서 받는 사람이 꺼져 있을 때 온 읽음 커서는 사라졌고, 두 사람이 서로 다른 때에만 켜져
# 있으면 보낸 쪽의 재전송(상대 접속 알림 · `req` 답)도 늘 상대가 꺼져 있을 때 나가 끝내 만나지
# 못했다 — 상대가 읽었는데 내 화면의 "1" 이 그 방을 둘이 함께 열 때까지 남았다.
#
# 그래서 (받는 사람 → (보낸 사람, 방 범위)) 마다 **가장 큰 읽음 시각 하나만** 기억했다가 받는
# 사람이 /ws 에 붙으면 라이브와 같은 모양으로 한 번 다시 준다(`replay_peer_read_cursors`) — 재생
# 표시(`PEER_READ_CURSOR_REPLAY_FIELD`)만 더 붙는다.
#
# - 본문 · 메시지 id 는 없다. 시각과, 프레임을 다시 조립할 방 필드(local_message_id · room_id)뿐.
# - 메모리에만 둔다 — DB 에 쓰지 않는다. 서버를 다시 켜면 비고, 그때는 예전(무저장)과 같다.
# - 7일 지나면 버리고, 받는 사람마다 500개까지만(가장 오래 안 바뀐 것부터 버린다). 다시 오지
#   않는 받는 사람의 몫도 남지 않게 한 시간에 한 번 전체를 쓸어 낸다(`sweep_peer_read_cursors`).
# - 방 범위는 받는 앱이 실제로 쓰는 세 개뿐이다 — 일반 1:1(`""`)과, 두 사람 이름에서 나오는 비밀
#   1:1 방 두 개. 그 밖의 방 필드는 기억하지 않는다(라이브는 그대로 간다). 그래서 보낸 사람 한
#   명이 받는 사람 몫에 남길 수 있는 것은 셋까지다 — 아무 방 필드나 받으면 같은 그룹 멤버 한 명이
#   500개를 채워 진짜 친구의 커서를 밀어낼 수 있었다.
# - `req` 는 기억하지 않는다. "네 커서도 알려 줘" 는 그 순간의 요청이라, 늦게 다시 주면 받는
#   앱이 이미 지난 요청에 답한다. 값만 다시 준다 — 받는 앱은 큰 값으로만 올리므로 몇 번을
#   다시 받아도 결과가 같다(`read-receipt-store.noteRead`).
PEER_READ_CURSOR_TTL = timedelta(days=7)
PEER_READ_CURSOR_CAP = 500
# 전체를 쓸어 내는 간격 — 그 받는 사람에게 새 커서가 오거나 그 사람이 접속할 때만 수명을 보면,
# 앱을 지웠거나 더는 안 들어오는 사람의 몫이 서버를 다시 켤 때까지 남는다.
PEER_READ_CURSOR_SWEEP_EVERY = timedelta(hours=1)
# local_message_id 길이 상한 — 메모리에 남는 값이라 아무 문자열이나 받지 않는다. 실제 값은
# username · `sd_…`(67자)다. 넘으면 기억하지 않는다(라이브는 그대로 간다).
_PEER_READ_CURSOR_MAX_ID_LEN = 256
# 비밀 1:1 방 id — 앱 `secret-direct-room-id.ts` 의 `SECRET_DIRECT_ROOM_ID_PATTERN` 과 같다.
_SECRET_DIRECT_ROOM_ID = re.compile(r"sd_[0-9a-f]{64}")
_SECRET_PEER_ROOM_ID = re.compile(r"sd_[0-9a-f]{64}|se_[0-9a-f]{32}")
# 비밀 1:1 방 id 파생의 도메인 문자열 — 앱 `SECRET_DIRECT_ROOM_ID_DOMAIN` 과 같다.
_SECRET_DIRECT_ROOM_ID_DOMAIN = "binu/secret-direct/v1"
# 다시 준 프레임이라는 표시 — 재생 프레임에만 `True` 로 싣는다(라이브 프레임에는 없다). 앱
# `read-cursor-signal.ts` 의 `CURSOR_REPLAY_FIELD` 와 같은 이름.
#
# 열린 비밀 1:1 방 화면은 방을 지목하지 않은 커서도 받는다(방 필드를 안 싣는 옛 발신 빌드 호환).
# 그런데 일반 1:1 커서의 재생도 방을 지목하지 않아서, 비밀 방을 연 채 재접속할 때마다 상대가
# 일반 방에서 읽은 시각이 비밀 메시지의 "1" 을 지웠다. 받는 앱은 이 표시가 있으면 방 화면에서
# 받지 않고, 앱 전역 처리가 엄격한 판정(방을 지목하지 않았으면 일반 1:1 방에만)으로 기록한다.
# 재생은 받겠다고 표시한 새 앱에만 가므로(`ws.wants_peer_read_cursor_replay`) 옛 앱은 이 칸을
# 보지 않는다.
PEER_READ_CURSOR_REPLAY_FIELD = "replay"


# 이름만으로 비밀 1:1 축인 peer 신호 (2026-10-27) — 일반 1:1 은 이 타입들을 쓰지 않는다.
# 앱: 소유권 통지 · 방 폭파 · 비밀 방 presence · 비밀 미디어 저장 요청/응답.
SECRET_PEER_SIGNAL_TYPES = frozenset(
    {
        "secret_conversation_started",
        "room_blast",
        "room_active",
        "secret_media_save_request",
        "secret_media_save_response",
    }
)


def is_secret_peer_signal(
    signal_type: str | None, local_message_id: str | None, payload: dict | None
) -> bool:
    """peer 축 신호가 비밀 1:1 축인가 — 관계 게이트가 어느 규칙을 볼지 고른다 (2026-10-27).

    1. 이름이 비밀 전용 타입(`SECRET_PEER_SIGNAL_TYPES`)이면.
    2. payload 의 `room_id` 가 비밀 1:1 방 id(`sd_…`)면 — 새 앱이 비밀 1:1 신호에 싣는다.
    3. `local_message_id` 가 비밀 1:1 방 id 형식이면 — 방 필드를 안 싣는 옛 빌드.

    판정이 빗나가 비밀 신호가 일반 규칙으로 가도 기밀이 새지는 않는다(봉투 · K_author 는 따로
    막힌다). 이 판정은 **게이트에만** 쓰고 라우팅은 바꾸지 않는다.
    """
    if signal_type in SECRET_PEER_SIGNAL_TYPES:
        return True
    room = (payload or {}).get("room_id")
    if isinstance(room, str) and _SECRET_PEER_ROOM_ID.fullmatch(room):
        return True
    return isinstance(local_message_id, str) and bool(
        _SECRET_PEER_ROOM_ID.fullmatch(local_message_id)
    )


# peer 축 관계 게이트의 판정 — 통과 · 차단(조용히 버림) · 거부(403).
PEER_SIGNAL_OK = "ok"
PEER_SIGNAL_BLOCKED = "blocked"
PEER_SIGNAL_DENIED = "denied"

# 강퇴 폐기 지시 — 앱 `kick-member.ts`. peer 축으로 대상 한 명에게 가고, 지울 그룹은
# payload.room_id 다. 관계 게이트가 차단 대신 그 방 멤버십으로 본다(`_peer_signal_verdict`).
ROOM_KICK_BLAST_SIGNAL = "room_kick_blast"
_GROUP_ROOM_ID_PREFIXES = ("g_", "sg_")


@dataclass(slots=True)
class PeerReadCursor:
    """기억해 둔 1:1 읽음 커서 하나 — 다시 줄 프레임을 조립할 만큼만."""

    # 비교용(큰 값만 남긴다) · 보낸 그대로의 값(프레임에 그대로 싣는다 — 정수는 정수로).
    value: float
    up_to_ts: int | float
    local_message_id: str
    # 보낸 쪽 payload 의 방 필드 — 없었으면 None(프레임에도 싣지 않는다).
    room_id: str | None
    stored_at: datetime


def secret_direct_room_ids_for(a: str, b: str) -> tuple[str, ...]:
    """두 사람 사이에 있을 수 있는 비밀 1:1 방 id 두 개 — 앱 `secretDirectRoomIdsFor` 와 같은 값.

    `"sd_" + sha256("binu/secret-direct/v1|" + 방장 + "|" + 상대)` 이고, 이름은 앞뒤 공백을 빼고
    소문자로 바꿔 넣는다(앱 `normalizeUserId`). 어느 쪽이 방장이든 되도록 두 순서를 다 만든다.
    한쪽 이름이 비면 빈 튜플이다. 앱과 정규화가 어긋나는 이름이라면 그 비밀 방 커서를 기억하지
    못할 뿐이다 — 예전(무저장)과 같다.
    """
    x = a.strip().lower()
    y = b.strip().lower()
    if not x or not y:
        return ()

    def room(owner: str, peer: str) -> str:
        seed = f"{_SECRET_DIRECT_ROOM_ID_DOMAIN}|{owner}|{peer}".encode()
        return "sd_" + hashlib.sha256(seed).hexdigest()

    return (room(x, y), room(y, x))


def peer_read_cursor_scope(
    local_message_id: str, payload: dict, sender: str, recipient: str
) -> str | None:
    """1:1 커서의 방 범위 — 기억하지 않을 값이면 None.

    받는 앱의 방 판정(`app-read-cursor-handler.resolveAppReadCursor`)과 같은 순서다.

    1. payload 의 `room_id`(문자열) — 새 앱은 비밀 1:1 커서에 방 id 를 싣는다.
    2. `local_message_id` 가 비밀 1:1 방 id 형식이면 그 값 — 방 필드를 안 싣는 옛 빌드.
    3. 그 밖은 `""` — 일반 1:1.

    그래서 같은 상대의 일반 1:1 과 두 비밀 1:1 방 커서가 서로를 덮지 않는다.

    1 · 2 는 보낸 사람과 받는 사람 사이의 두 비밀 방(`secret_direct_room_ids_for`) 중 하나일 때만
    받는다. 받는 앱도 그 두 방이 아니면 버리므로(`resolveAppReadCursor`) 서버가 들고 있을 까닭이
    없고, 아무 방 필드나 받으면 보낸 사람 한 명이 받는 사람 몫을 마음대로 채울 수 있다.
    """
    room = payload.get("room_id")
    if isinstance(room, str) and room:
        named = room
    elif _SECRET_DIRECT_ROOM_ID.fullmatch(local_message_id):
        named = local_message_id
    elif _SECRET_PEER_ROOM_ID.fullmatch(local_message_id):
        return None  # `se_` — 임의 id 라 두 사람의 방인지 확인할 수 없다. 라이브로만 보낸다.
    else:
        return ""
    return named if named in secret_direct_room_ids_for(sender, recipient) else None


def _prune_peer_read_cursors(bucket: "OrderedDict[tuple[str, str], PeerReadCursor]", now) -> None:
    """수명이 지난 것 · 상한을 넘은 것을 앞(가장 오래 안 바뀐 것)부터 버린다."""
    while bucket:
        oldest = next(iter(bucket.values()))
        if now - oldest.stored_at <= PEER_READ_CURSOR_TTL:
            break
        bucket.popitem(last=False)
    while len(bucket) > PEER_READ_CURSOR_CAP:
        bucket.popitem(last=False)


def _drop_expired_peer_read_cursors(bucket: "OrderedDict[tuple[str, str], PeerReadCursor]", now):
    """수명이 지난 것을 모두 버린다 — 앞에서 멈추지 않고 끝까지 본다(시계가 뒤로 갔을 때도)."""
    for key in [k for k, c in bucket.items() if now - c.stored_at > PEER_READ_CURSOR_TTL]:
        del bucket[key]


def peer_read_cursor_sweep_due(last_swept: datetime | None, now: datetime) -> bool:
    """전체를 쓸어 낼 때인가 — 처음이거나, 한 시간이 지났거나, 시계가 뒤로 갔으면."""
    if last_swept is None:
        return True
    elapsed = now - last_swept
    return elapsed < timedelta(0) or elapsed >= PEER_READ_CURSOR_SWEEP_EVERY


def sweep_peer_read_cursors(cache: dict, now: datetime) -> None:
    """모든 받는 사람 몫에서 수명이 지난 것을 버리고, 빈 몫은 지운다.

    비용은 기억한 전체 개수에 비례한다 — 한 시간에 한 번(`PEER_READ_CURSOR_SWEEP_EVERY`)만 돈다.
    """
    for recipient in list(cache):
        bucket = cache[recipient]
        _drop_expired_peer_read_cursors(bucket, now)
        if not bucket:
            del cache[recipient]


def remember_peer_read_cursor(
    cache: dict,
    recipient: str,
    sender: str,
    local_message_id,
    payload,
    now,
) -> bool:
    """1:1 읽음 커서를 기억한다 — 기억했으면(값을 올렸거나 같은 값을 새로 받았으면) True.

    값은 `_read_cursor_payload_value` 로 읽는다(큐 행과 같은 검사 — 309자리 정수 · NaN ·
    문자열은 못 읽는 값). 0 이하는 받는 앱이 버리는 값이라 기억하지 않는다. 더 작은 값이 늦게
    와도 큰 값을 그대로 둔다 — 받는 앱도 큰 값으로만 올린다.
    """
    cursor = _read_cursor_payload_value(payload)
    if cursor is None:
        return False
    value, _req = cursor
    if value <= 0:
        return False
    if (
        not isinstance(local_message_id, str)
        or len(local_message_id) > _PEER_READ_CURSOR_MAX_ID_LEN
    ):
        return False
    scope = peer_read_cursor_scope(local_message_id, payload, sender, recipient)
    if scope is None:
        return False
    bucket = cache.get(recipient)
    if bucket is None:
        bucket = cache[recipient] = OrderedDict()
    key = (sender, scope)
    known = bucket.get(key)
    if known is not None and known.value > value:
        return False
    room = payload.get("room_id")
    bucket[key] = PeerReadCursor(
        value=value,
        up_to_ts=payload["up_to_ts"],
        local_message_id=local_message_id,
        room_id=room if isinstance(room, str) and room else None,
        stored_at=now,
    )
    # 앞에서부터 버리므로, 방금 바뀐 것은 맨 뒤로.
    bucket.move_to_end(key)
    _prune_peer_read_cursors(bucket, now)
    return True


def peer_read_cursor_frame(sender: str, cursor: PeerReadCursor) -> dict:
    """기억해 둔 커서를 **라이브 peer 축 프레임과 같은 모양**으로 — `req` 가 없고, 맨 뒤에 재생
    표시(`PEER_READ_CURSOR_REPLAY_FIELD`)가 붙는다.

    라이브(`_queue_signal_for_peer`)는 payload 를 top-level 로 펴므로 `up_to_ts` · `room_id` 가
    프레임 바로 아래에 붙는다. `ts` 는 큐 재생(`_flush_outbound_queue`)처럼 서버가 받은 시각 —
    받는 앱은 이 값을 기기 시계와 비교하지 않는다.
    """
    extra: dict = {"up_to_ts": cursor.up_to_ts}
    if cursor.room_id is not None:
        extra["room_id"] = cursor.room_id
    extra[PEER_READ_CURSOR_REPLAY_FIELD] = True
    return _evt(
        "signal",
        ts=cursor.stored_at.isoformat(),
        signal_type=READ_CURSOR_SIGNAL,
        local_message_id=cursor.local_message_id,
        peer_user_id=sender,
        sender=sender,
        **extra,
    )


class MessagingMixin:
    async def _targets_in_room(self, room_id: str) -> list[WebSocket]:
        async with get_db() as db:
            members = [
                row[0]
                for row in (
                    await db.execute(
                        select(RoomMember.username).where(RoomMember.room_id == room_id)
                    )
                ).all()
            ]
        async with self.lock:
            targets = []
            for username in members:
                targets.extend(self.user_conns.get(username, []))
            return targets

    async def _push_signal_to_room_peers(self, room_id: str, sender: str, event: dict) -> None:
        """비밀방의 sender 외 멤버들에게 WS push (fire-and-forget)."""
        async with get_db() as db:
            members = (
                (
                    await db.execute(
                        select(RoomMember.username).where(
                            and_(RoomMember.room_id == room_id, RoomMember.username != sender)
                        )
                    )
                )
                .scalars()
                .all()
            )
        async with self.lock:
            sockets: list[WebSocket] = []
            for m in members:
                sockets.extend(self.user_conns.get(m, []))
        if sockets:
            await _send_json_many(sockets, event)

    async def _push_signal_to_user_secret_peers(self, sender: str, event: dict) -> None:
        """sender가 멤버인 모든 비밀방의 다른 멤버에게 WS push (글로벌)."""
        async with get_db() as db:
            rows = (
                (
                    await db.execute(
                        select(RoomMember.username).where(
                            and_(
                                RoomMember.room_id.in_(
                                    select(RoomMember.room_id).where(RoomMember.username == sender)
                                ),
                                RoomMember.username != sender,
                                RoomMember.room_id.in_(
                                    select(Room.id).where(Room.conversation_type == "secret")
                                ),
                            )
                        )
                    )
                )
                .scalars()
                .all()
            )
        peers = set(rows)
        async with self.lock:
            sockets: list[WebSocket] = []
            for p in peers:
                sockets.extend(self.user_conns.get(p, []))
        if sockets:
            await _send_json_many(sockets, event)

    async def _append_log(
        self,
        room_id: str,
        kind: str,
        text: str,
        from_user: str,
        from_nickname: str = "",
        to_user: str | None = None,
        *,
        message_kind: str | None = None,
        disappear_mode: str | None = None,
        expire_after_sec: int | None = None,
        secret_payload_ref: str | None = None,
        preview_text_override: str | None = None,
        reply_to_message_id: int | None = None,
    ) -> ChatLog:
        # Phase 6 (2026-08-03) 로 ChatLog 에서 media_url · thumbnail_url ·
        # mime_type · file_size 컬럼이 사라졌는데, 같은 이름의 키워드 인자가
        # 여기에만 남아 ChatLog(...) 로 그대로 넘어가고 있었다 (SQLModel 이
        # 미지의 키를 인스턴스 속성으로 흘려버려 조용히 통과). 호출자는 하나도
        # 이 인자를 쓰지 않아 (grep: `_append_log(` 20곳 전부) 시그니처에서 제거한다.
        # 정상채팅 미디어 참조는 봉인 봉투(`/messages/send` · message_kind=
        # "media-ref") 안에만 존재하고 서버는 그것을 알지 못한다.
        #
        # Recipient-driven disappearing timer: leave expires_at unset at creation.
        # It is committed when a non-sender participant marks the message read so
        # the countdown begins from read time on the recipient side.
        async with get_db() as db:
            log = ChatLog(
                room_id=room_id,
                ts=now_utc(),
                kind=kind,
                from_user=from_user,
                from_nickname=from_nickname or from_user,
                to_user=to_user,
                text=text,
                message_kind=message_kind,
                disappear_mode=disappear_mode,
                expire_after_sec=expire_after_sec,
                expires_at=None,
                secret_payload_ref=secret_payload_ref,
                reply_to_message_id=reply_to_message_id,
            )
            db.add(log)
            await db.flush()
            log_id, log_ts = log.id, log.ts
            await db.commit()
        await self._update_room_last(
            room_id,
            {
                "ts": log_ts.isoformat(),
                "kind": message_kind or kind,
                "from": from_user,
                "text": preview_text_override if preview_text_override is not None else text,
            },
        )
        async with get_db() as db:
            return (await db.execute(select(ChatLog).where(ChatLog.id == log_id))).scalar_one()

    async def is_relay_room(self, room_id: str) -> bool:
        """무저장 릴레이 방인지 판정한다.

        P2-CD 로 1:1 (normal · secret) 은 서버에서 폐기됐다 — 이 판정은 이제
        그룹 (`group`) 만 대상이다. `group` 은 P2-A 로 Sender Keys(SKDM) +
        Sealed Sender 릴레이로 전환됐으므로 평문 REST `/messages` 는 400 으로
        거부되고 실제 전송은 `/messages/send` (Signal envelope) 로 이루어진다.

        Legacy `secret_group` (MLS-lite · GKEK+K_S) 는 P2-E 착수 시 폐기됐다.
        비밀 그룹은 정상 그룹 위에 K_author 재봉인 층만 얹는 방식으로 재구현
        되므로 여기서도 `group` 판정 하나로 커버된다.
        """
        async with get_db() as db:
            rt = (
                await db.execute(select(Room.conversation_type).where(Room.id == room_id))
            ).scalar_one_or_none()
        return (rt or "").lower() == "group"

    async def broadcast_room_message(
        self, room_id: str, from_user: str, text: str, from_nickname: str = ""
    ):
        # fail-closed: 릴레이(무저장 E2E) 방은 평문 WS 전송을 거부 — 평문이 ChatLog 로
        # 새는 우회를 막는다. 정상 클라는 REST 의 ciphertext 경로로만 보낸다.
        if await self.is_relay_room(room_id):
            return
        log = await self._append_log(room_id, "msg", text, from_user, from_nickname)
        await _send_json_many(
            await self._targets_in_room(room_id),
            _evt(
                "message",
                room=room_id,
                room_id=room_id,
                conversation_id=room_id,
                message_id=log.id,
                **{"from": from_user},
                from_nickname=from_nickname,
                text=text,
            ),
        )

    async def dm_in_room(
        self, room_id: str, from_user: str, to_user: str, text: str, from_nickname: str = ""
    ) -> str:
        # fail-closed: 릴레이(무저장 E2E) 방은 평문 WS DM 을 거부(ChatLog 우회 차단).
        if await self.is_relay_room(room_id):
            return "E2E_ROOM_REST_ONLY"
        async with get_db() as db:
            sender = (
                await db.execute(
                    select(RoomMember).where(
                        and_(RoomMember.room_id == room_id, RoomMember.username == from_user)
                    )
                )
            ).scalar_one_or_none()
            recipient = (
                await db.execute(
                    select(RoomMember).where(
                        and_(RoomMember.room_id == room_id, RoomMember.username == to_user)
                    )
                )
            ).scalar_one_or_none()
            if not sender:
                return "SENDER_NOT_IN_ROOM"
            if not recipient:
                return "RECIPIENT_NOT_IN_ROOM"
        await self._append_log(room_id, "dm", text, from_user, from_nickname, to_user)
        async with self.lock:
            sockets = list(self.user_conns.get(to_user, []))
        payload = _evt(
            "dm",
            room=room_id,
            **{"from": from_user},
            from_nickname=from_nickname,
            to=to_user,
            text=text,
        )
        if sockets:
            await _send_json_many(sockets, payload)
            return "DELIVERED"
        async with self.lock:
            self.offline_dm[to_user].append(
                {
                    "room": room_id,
                    "from": from_user,
                    "from_nickname": from_nickname,
                    "text": text,
                    "ts": now_utc().isoformat(),
                }
            )
        return "QUEUED"

    async def _flush_outbound_queue(self, username: str):
        """Deliver pending OutboundMessage rows to username if currently online."""
        async with self.lock:
            sockets = list(self.user_conns.get(username, []))
        if not sockets:
            return
        async with get_db() as db:
            rows = (
                (
                    await db.execute(
                        select(OutboundMessage)
                        .where(
                            and_(
                                OutboundMessage.recipient == username,
                                OutboundMessage.delivered_at.is_(None),
                                OutboundMessage.expires_at > now_utc(),
                            )
                        )
                        # id 까지 — 걸러 내기가 순서를 보므로, 같은 시각의 행도 재접속마다 같은
                        # 순서여야 겹친 두 재접속이 서로 남긴 행을 지우지 않는다.
                        .order_by(OutboundMessage.created_at, OutboundMessage.id)
                    )
                )
                .scalars()
                .all()
            )
            # 뒤의 커서가 대신하는 읽음 커서는 다시 보내지 않는다 — 큐에서도 걷어 낸다(아래).
            # 걸러 내기는 덤이다: 뜻밖의 오류가 나면 예전처럼 전부 재생한다(/ws 접속을 죽이지 않는다).
            try:
                superseded = superseded_read_cursor_ids(rows)
            except Exception:
                logger.warning("read_cursor coalesce failed user=%s", username, exc_info=True)
                superseded = set()
            for row in rows:
                # 유령 배너 방어 — 수명이 지난 저장 승인 신호는 재생하지 않는다.
                if is_stale_ephemeral_signal(row):
                    continue
                if row.id in superseded:
                    continue
                try:
                    payload = json.loads(row.payload_json) if row.payload_json else {}
                    if row.kind == "message":
                        event = _evt(
                            "message",
                            local_id=row.local_id,
                            room_id=row.room_id,
                            conversation_id=row.room_id,
                            **{"from": row.sender},
                            from_nickname=payload.get("from_nickname", row.sender),
                            kind="text",
                            ciphertext_body=payload.get("ciphertext_body"),
                            body_nonce=payload.get("body_nonce"),
                            room_key_version=payload.get("room_key_version", 1),
                            ts=row.created_at.isoformat(),
                        )
                    else:
                        # ⚠️ 저장해 둔 payload 의 **나머지 키까지** 실어 보낸다.
                        #
                        # 라이브 push(`_queue_signal_for_room`)는 extra_payload 를 그대로
                        # splat 하는데 여기만 고정 필드 목록으로 재구성하고 있었다. 그래서
                        # 큐를 거쳐 재생된 신호는 media_message_id · decision · file_name 을
                        # 잃고 도착했다 — 저장 요청/응답이 이 경로로 오면 "무엇에 대한
                        # 응답인지" 를 알 수 없어 수신측이 조용히 버렸다.
                        event = _evt(
                            "signal",
                            signal_type=row.signal_type,
                            local_message_id=payload.get("local_message_id"),
                            room_id=row.room_id,
                            conversation_id=row.room_id,
                            sender=row.sender,
                            ts=row.created_at.isoformat(),
                            **_extra_signal_payload(payload),
                        )
                    await _send_json_many(sockets, event)
                    # Do NOT mark delivered_at here.  WS push is best-effort;
                    # GET /pending is the authoritative delivery confirmation.
                    # This ensures a message is still returned by /pending if the
                    # WS event is dropped (race on reconnect, app crash, etc.).
                except Exception:
                    pass
            await db.commit()
        if superseded:
            await self._delete_superseded_read_cursors(username, superseded)

    async def _delete_superseded_read_cursors(self, username: str, ids: set[int]) -> None:
        """대신된 읽음 커서 행을 큐에서 지운다 — 다음 재접속에 다시 계산하지 않게.

        지워도 잃는 것이 없다: 같은 사람의 더 뒤 커서가 같은 큐에 남아 있다
        (`superseded_read_cursor_ids`). 실패해도 재생은 이미 끝났다 — 다음 재접속에서 또
        걸러지고 다시 지워진다. 여기서 예외가 새면 `/ws` 접속이 receive 루프에 들어가기
        전에 죽으므로 삼킨다.
        """
        id_list = sorted(ids)
        try:
            async with get_db() as db:
                for start in range(0, len(id_list), _DELETE_CHUNK):
                    await db.execute(
                        delete(OutboundMessage).where(
                            and_(
                                OutboundMessage.id.in_(id_list[start : start + _DELETE_CHUNK]),
                                OutboundMessage.recipient == username,
                            )
                        )
                    )
            logger.info("read_cursor coalesced user=%s · dropped %d rows", username, len(id_list))
        except Exception:
            logger.warning("read_cursor coalesce delete failed user=%s", username, exc_info=True)

    async def _queue_signal_for_room(
        self,
        room_id: str,
        sender: str,
        signal_type: str,
        local_message_id: str,
        extra_payload: dict | None = None,
    ):
        """Queue a signal for every room member except the sender.
        Delivers immediately via WebSocket if recipient is online.
        """
        async with get_db() as db:
            members = (
                (
                    await db.execute(
                        select(RoomMember.username).where(
                            and_(RoomMember.room_id == room_id, RoomMember.username != sender)
                        )
                    )
                )
                .scalars()
                .all()
            )

        signal_local_id = str(uuid.uuid4())
        expires_at = now_utc() + _signal_ttl(signal_type)
        payload_dict = {"local_message_id": local_message_id, **(extra_payload or {})}
        payload_json = json.dumps(payload_dict)
        # 제네릭 신호의 extra_payload 를 라이브 WS 이벤트에도 실어 보낸다(파일 다운로드
        # 요청/응답 같은 휘발성 신호가 온라인 수신자에게 media_message_id/decision 등 부가
        # 데이터를 즉시 전달하도록). 오프라인 큐(payload_json)와 동일 데이터를 top-level 로 노출.
        ws_event = _evt(
            "signal",
            signal_type=signal_type,
            local_message_id=local_message_id,
            room_id=room_id,
            conversation_id=room_id,
            sender=sender,
            **_live_signal_extras(extra_payload, _LIVE_ROOM_SIGNAL_SERVER_KEYS),
        )

        for recipient in members:
            async with self.lock:
                sockets = list(self.user_conns.get(recipient, []))
            if sockets:
                await _send_json_many(sockets, ws_event)
            # Same as send_rest_message: never set delivered_at from WS push.
            async with get_db() as db:
                db.add(
                    OutboundMessage(
                        room_id=room_id,
                        local_id=signal_local_id,
                        sender=sender,
                        recipient=recipient,
                        kind="signal",
                        signal_type=signal_type,
                        payload_json=payload_json,
                        expires_at=expires_at,
                        delivered_at=None,
                    )
                )
                await db.commit()

    async def _peer_signal_verdict(
        self,
        db,
        sender: str,
        peer_user_id: str,
        signal_type: str | None = None,
        local_message_id: str | None = None,
        payload: dict | None = None,
    ) -> str:
        """peer 축 신호를 sender → peer_user_id 로 릴레이해도 되나 — `PEER_SIGNAL_*` 하나.

        2026-10-27 부터 신호 종류를 나눠 본다(`is_secret_peer_signal`). 규칙은
        `services/relationships.py` 에 있다.

        - 자기 자신 → 거부. 예전 그대로다.
        - 그룹 방(`g_` · `sg_`)을 지목한 강퇴 폐기 지시(`room_kick_blast`) → 차단보다 **먼저**,
          그 방 멤버십으로만 본다: 보내는 사람이 그 방 방장이고 받는 사람이 그 방 멤버면 통과,
          아니면 거부. 단톡은 차단의 영향을 받지 않는다 — 차단으로 버리면 차단한(또는 차단당한)
          멤버를 강퇴해도 그 기기에 그룹 대화가 그대로 남는다. 방장만인 것은 강퇴가 방장 전용이고
          (`remove_group_member`) 받는 앱도 방장이 보낸 지시만 받기 때문이다(`isAuthorizedBlast`).
        - 어느 쪽이든 차단 → **차단**. 호출자는 403 없이 조용히 버린다 — 403 이면 막힌 쪽이
          차단을 알아챈다. 릴레이도 기억(읽음 커서)도 하지 않는다. 단 막은 쪽이 보낸 비밀
          신호는 호출자가 예전처럼 403 으로 돌려준다(`_queue_signal_for_peer`).
        - 비밀 신호 → `can_use_secret`: 친구(서로 추가) **또는** 같은 방 멤버. 예전 규칙 그대로다.
        - 일반 신호(read_cursor · edit · delete · reaction · disappear · room_leave …) →
          `can_send_normal`(받는 사람이 나를 추가했거나 공개 계정) **또는** 같은 방 멤버.
          한 방향 추가 사이에도 글은 가는데 읽음 · 수정 · 삭제 · 반응만 403 이던 것을 맞춘다.
          받는 사람이 없는 이름이면 예전처럼 거부한다 — 읽음 커서를 아무 이름 앞으로나 쌓게
          두지 않는다.

        같은 방 멤버 폴백 (2026-08-09) 이 있는 이유: 그룹에는 초대 링크·QR 로 들어온 **비친구**
        멤버가 섞인다. 그런 멤버가 그룹에 뿌려진 "비밀채팅 바로가기" 카드를 탭하면 앱이 카드
        발신자에게 peer 축 `secret_conversation_started` 소유권 통지를 보내는데, 친구 게이트가
        403 으로 버리면 카드 발신자 기기는 방장을 영영 모른 채 남는다. 그러다 탭한 쪽의 첫 비밀
        메시지가 도착하면 수신 폴백이 "먼저 보낸 쪽이 방장" 이라고 **추정**을 박아, 같은 방의
        방장이 두 기기에서 정반대로 굳는다 (앱 쪽 근거: `app-rn/src/features/chats/
        secret-conversation-started-handler.ts`). 그 통지 말고는 대칭을 세울 축이 없다.

        **권한은 넓어지지 않는다.** `post_signal` 의 방 축 분기(`_queue_signal_for_room`) 는
        signal_type 을 제한하지 않고 방 멤버십만 검증한다. 즉 같은 방 멤버는 **이미** 임의의
        signal_type 을 그 방 전원에게 — 따라서 이 peer 에게도 — 보낼 수 있다. 이 완화는 그
        릴레이의 대상을 한 명으로 좁힐 뿐이다.

        ⚠️ 앱이 방 축 프레임을 그대로 쓰게 하지는 않는다 — 방 축으로 온
        `secret_conversation_started` 는 앱이 명시적으로 거부한다(유령 1:1 방 위조 회귀).
        """
        if peer_user_id == sender:
            return PEER_SIGNAL_DENIED
        kick_room = (payload or {}).get("room_id")
        if (
            signal_type == ROOM_KICK_BLAST_SIGNAL
            and isinstance(kick_room, str)
            and kick_room.startswith(_GROUP_ROOM_ID_PREFIXES)
        ):
            roles = {
                username: role
                for username, role in (
                    await db.execute(
                        select(RoomMember.username, RoomMember.role).where(
                            RoomMember.room_id == kick_room,
                            RoomMember.username.in_((sender, peer_user_id)),
                        )
                    )
                ).all()
            }
            if roles.get(sender) == "owner" and peer_user_id in roles:
                return PEER_SIGNAL_OK
            return PEER_SIGNAL_DENIED
        if await relationships.is_blocked_either(db, sender, peer_user_id):
            return PEER_SIGNAL_BLOCKED
        if is_secret_peer_signal(signal_type, local_message_id, payload):
            allowed = await relationships.can_use_secret(db, sender, peer_user_id)
        else:
            allowed = (
                await relationships.user_exists(db, peer_user_id)
                and await relationships.can_send_normal(db, sender, peer_user_id)
            ) or await relationships.shares_room(db, sender, peer_user_id)
        return PEER_SIGNAL_OK if allowed else PEER_SIGNAL_DENIED

    async def _peer_signal_relation_ok(
        self,
        db,
        sender: str,
        peer_user_id: str,
        signal_type: str | None = None,
        local_message_id: str | None = None,
        payload: dict | None = None,
    ) -> bool:
        """`_peer_signal_verdict` 가 통과인가 — 차단은 False. 신호 정보가 없으면 일반 신호로 본다."""
        verdict = await self._peer_signal_verdict(
            db, sender, peer_user_id, signal_type, local_message_id, payload
        )
        return verdict == PEER_SIGNAL_OK

    async def _peer_signal_related_senders(
        self, db, senders, peer_user_id: str, *, secret: bool = False
    ) -> set[str]:
        """`senders` 중 `_peer_signal_relation_ok(db, s, peer_user_id)` 가 True 인 사람들.

        `secret=True` 면 비밀 신호 규칙으로 묻는다 — 비밀 1:1 방 범위(`sd_…`)의 읽음 커서용.

        1:1 읽음 커서 재생(`_replay_peer_read_cursors`)이 /ws 접속 때 보낸 사람마다 게이트를
        따로 물으면 사람 수 × 쿼리 여러 개가 수신 루프 · 접속 알림 앞에 쌓인다. 같은 규칙을 몇 번의
        쿼리로 묻는다 (2026-10-27).

        ⚠️ 규칙은 `_peer_signal_verdict` 와 **같아야 한다** — 자기 자신 · 차단은 빼고, 일반이면
        (받는 사람이 있고 `can_send_normal`) 또는 같은 방, 비밀이면 `can_use_secret`. 한쪽만
        고치면 재생이 라이브가 막는 사람의 커서를 주거나 라이브가 통과시킨 사람의 커서를 버린다.
        둘을 맞대는 테스트가 있다 (`test_peer_read_cursor_memory.py`).
        """
        candidates = set(senders) - {peer_user_id}
        if not candidates:
            return set()
        candidates -= await relationships.blocked_among(db, peer_user_id, candidates)
        if not candidates:
            return set()
        if secret:
            return await relationships.can_use_secret_many(db, candidates, peer_user_id)
        related: set[str] = set()
        if await relationships.user_exists(db, peer_user_id):
            related = await relationships.can_send_normal_many(db, candidates, peer_user_id)
        rest = candidates - related
        if rest:
            related |= await relationships.room_sharers(db, rest, peer_user_id)
        return related

    async def _queue_signal_for_peer(
        self,
        peer_user_id: str,
        sender: str,
        signal_type: str,
        local_message_id: str,
        extra_payload: dict | None = None,
    ) -> bool:
        """1:1 peer 축 신호 릴레이 (P2-CD 이후 · 정상/비밀 1:1 · 서버 방 없음 대응).

        _queue_signal_for_room 의 peer 축 · 카운터파트. 방 개념이 없으므로 대상은
        단 한 명 (peer_user_id). 관계 게이트는 `_peer_signal_verdict` — 비밀 신호는 친구
        (서로 추가) **또는** 같은 방 멤버, 일반 신호는 보낼 수 있는 사이(`can_send_normal`)
        **또는** 같은 방 멤버 (2026-10-27). 차단한 쌍은 403 없이 조용히 버린다(False) — 막은
        쪽이 보낸 비밀 신호만 예전처럼 403 이다(아래 본문).

        WS 이벤트에는 `room_id` 대신 `peer_user_id` 필드를 실어 · 앱이 축을 구분한다.
        **오프라인 큐 안 함** · peer 축 signal 은 · read_cursor · delete · edit ·
        reaction · save-request/response · 모두 · 라이브 · 무저장 릴레이 · 로 · 충분
        (OutboundMessage.room_id · FK · rooms.id · 라 · 방 없는 · row · 저장 · 불가 ·
        무저장 규율에도 · 부합). peer · 오프라인이면 · 이 신호는 · drop.

        **예외 하나 — 읽음 커서의 마지막 시각** (2026-10-27). `read_cursor` 는 상대가 켜져
        있든 없든 (받는 사람, 보낸 사람, 방 범위)마다 가장 큰 `up_to_ts` 하나를 메모리에
        기억하고(`remember_peer_read_cursor` · 7일), 받는 사람이 /ws 에 붙으면 한 번 다시
        준다(`replay_peer_read_cursors` · 받겠다고 표시한 새 앱만). 본문은 여전히 저장하지
        않는다 — 기억하는 것은 읽은 시각과 방 필드뿐이고 DB 에는 쓰지 않는다. 응답의 `delivered` 는 예전 그대로 "지금
        라이브로 갔나" 다 — 기억했다고 True 로 바꾸면 보낸 앱의 재전송(상대 접속 시)이 꺼져,
        이 기억이 없는 서버 재시작 직후에는 그대로 잃는다.

        ⚠️ 그 drop 을 **호출자에게 알린다** (2026-08-16 감사). 강퇴 폐기 지시
        (`room_kick_blast`)가 이 축을 타는데, 예전에는 응답이 언제나 성공이라
        방장이 "그 사람 기기에서 대화가 삭제됩니다" 안내를 보고도 실제로는 아무
        일도 안 일어난 경우를 구분할 수 없었다.

        Returns:
            전달됐으면 True · 상대가 오프라인이거나 차단으로 버려졌으면 False.
        """
        async with get_db() as db:
            verdict = await self._peer_signal_verdict(
                db, sender, peer_user_id, signal_type, local_message_id, extra_payload
            )
            # 막은 쪽이 보낸 비밀 신호는 예전(관계 없음)처럼 403 이다. 조용히 False 를 주면 앱이
            # "상대가 꺼져 있다" 로 읽고 대기 중인 비밀 방 폭파를 30초마다 30일 동안 다시 보낸다
            # (`pending-secret-blasts.ts` 는 403 = 관계 없음만 재시도에서 뺀다). 막은 쪽은 이미
            # 알고 있으니 드러나는 것이 없다. 막힌 쪽이 보낸 것은 그대로 조용히 버린다.
            if (
                verdict == PEER_SIGNAL_BLOCKED
                and is_secret_peer_signal(signal_type, local_message_id, extra_payload)
                and await relationships.blocked_by(db, sender, peer_user_id)
            ):
                verdict = PEER_SIGNAL_DENIED
        if verdict == PEER_SIGNAL_BLOCKED:
            # 조용히 버린다 — 막힌 쪽 응답은 "상대가 꺼져 있다" 와 같다. 기억도 하지 않는다.
            return False
        if verdict != PEER_SIGNAL_OK:
            raise HTTPException(status_code=403, detail="Peer relation not established")

        # 라이브 WS 이벤트에 peer_user_id 를 · 실어 · 앱이 · 축을 · 구분한다.
        # 수신측 관점: 이 신호를 · 보낸 · peer · 는 · sender · 이며 · peer_user_id · 는
        # 수신측 자신 (= 나) · 지만 · 페이로드에는 · 발신자 · 축 · 이름으로 · 남긴다.
        ws_event = _evt(
            "signal",
            signal_type=signal_type,
            local_message_id=local_message_id,
            peer_user_id=sender,
            sender=sender,
            **_live_signal_extras(extra_payload, _LIVE_PEER_SIGNAL_SERVER_KEYS),
        )

        async with self.lock:
            if signal_type == READ_CURSOR_SIGNAL:
                # 상대가 꺼져 있어도 기억한다 — 접속하면 다시 준다(docstring "예외 하나").
                # 기억은 덤이다: 뜻밖의 오류가 나도 라이브 릴레이는 예전처럼 간다.
                try:
                    now = now_utc()
                    remember_peer_read_cursor(
                        self.peer_read_cursors,
                        peer_user_id,
                        sender,
                        local_message_id,
                        extra_payload,
                        now,
                    )
                    # 다시 안 오는 받는 사람의 몫도 7일 뒤에는 비운다 — 한 시간에 한 번 전체를.
                    if peer_read_cursor_sweep_due(self.peer_read_cursors_swept_at, now):
                        sweep_peer_read_cursors(self.peer_read_cursors, now)
                        self.peer_read_cursors_swept_at = now
                except Exception:
                    logger.warning(
                        "peer read_cursor remember failed sender=%s", sender, exc_info=True
                    )
            sockets = list(self.user_conns.get(peer_user_id, []))
        if not sockets:
            return False
        await _send_json_many(sockets, ws_event)
        return True

    async def replay_peer_read_cursors(self, username: str, ws: WebSocket) -> None:
        """기억해 둔 1:1 읽음 커서를 방금 붙은 /ws 에 다시 준다 (2026-10-27).

        `/ws` 접속 때 큐 재생(`flush_offline`) 뒤에 한 번 부른다 — 받겠다고 표시하고 붙은 새 앱만
        (`ws.wants_peer_read_cursor_replay` · 옛 앱의 방 화면은 다른 방 커서를 걸러 내지 못한다).
        보낸 사람 · 방 범위마다 가장 큰 값 하나씩, 라이브와 같은 모양(`req` 없음 · 재생 표시
        `PEER_READ_CURSOR_REPLAY_FIELD`)이다. 받는 앱은 큰 값으로만 올리므로 재접속마다 다시 줘도
        결과가 같다 — 그래서 주고 나서도 지우지 않는다.
        반쯤 끊긴 소켓이 이 재생이나 라이브 프레임을 삼켰어도 다음 접속에서 다시 받는다.

        라이브와 같은 관계 게이트(`_peer_signal_verdict` 와 같은 규칙을 한 번에 묻는
        `_peer_signal_related_senders`)를 (보낸 사람, 방 범위)마다 다시 본다 — 일반 1:1 범위(`""`)는
        일반 규칙, 비밀 1:1 범위(`sd_…`)는 비밀 규칙이다 (2026-10-27). 그 사이 차단했거나 비공개로
        바꿔 더는 보낼 수 없게 된 사람, 친구를 끊고 방도 안 겹치게 된 사람의 비밀 방 커서는 주지
        않고 버린다.

        ⚠️ 여기서 새는 예외는 `/ws` 핸들러가 수신 루프(와 소켓 정리 `finally`)에 들어가기
        전에 터진다 — 접속이 죽고 소켓이 `user_conns` 에 남는다. 그래서 전부 삼킨다.
        """
        try:
            await self._replay_peer_read_cursors(username, ws)
        except Exception:
            logger.warning("peer read_cursor replay failed user=%s", username, exc_info=True)

    async def _replay_peer_read_cursors(self, username: str, ws: WebSocket) -> None:
        now = now_utc()
        async with self.lock:
            bucket = self.peer_read_cursors.get(username)
            if not bucket:
                return
            _drop_expired_peer_read_cursors(bucket, now)
            if not bucket:
                del self.peer_read_cursors[username]
                return
            snapshot = list(bucket.items())

        normal_senders = {sender for (sender, scope), _cursor in snapshot if not scope}
        secret_senders = {sender for (sender, scope), _cursor in snapshot if scope}
        async with get_db() as db:
            normal_ok = (
                await self._peer_signal_related_senders(db, normal_senders, username)
                if normal_senders
                else set()
            )
            secret_ok = (
                await self._peer_signal_related_senders(db, secret_senders, username, secret=True)
                if secret_senders
                else set()
            )

        def allowed(key: tuple[str, str]) -> bool:
            sender, scope = key
            return sender in (secret_ok if scope else normal_ok)

        if not all(allowed(key) for key, _cursor in snapshot):
            async with self.lock:
                bucket = self.peer_read_cursors.get(username)
                if bucket is not None:
                    for key, cursor in snapshot:
                        # 그 사이 새로 온 커서(게이트를 막 통과했다)는 건드리지 않는다.
                        if not allowed(key) and bucket.get(key) is cursor:
                            del bucket[key]
                    if not bucket:
                        del self.peer_read_cursors[username]

        for key, cursor in snapshot:
            if allowed(key):
                await _send_json_many([ws], peer_read_cursor_frame(key[0], cursor))

    async def get_pending_messages(self, room_id: str, username: str) -> list[dict]:
        """Return undelivered OutboundMessages/signals for username in room_id,
        marking them as delivered atomically.
        """
        async with get_db() as db:
            rows = (
                (
                    await db.execute(
                        select(OutboundMessage)
                        .where(
                            and_(
                                OutboundMessage.room_id == room_id,
                                OutboundMessage.recipient == username,
                                OutboundMessage.delivered_at.is_(None),
                                OutboundMessage.expires_at > now_utc(),
                            )
                        )
                        .order_by(OutboundMessage.created_at)
                    )
                )
                .scalars()
                .all()
            )
            result = []
            ids_to_delete = []
            for row in rows:
                # 유령 배너 방어 — 수명이 지난 저장 승인 신호는 따라잡기에도 안 싣는다.
                # 여기서는 **소비 대상으로 표시**한다(아래 삭제/배달 처리). 안 그러면
                # 다음 따라잡기에서 또 걸러 내는 일을 반복한다.
                if is_stale_ephemeral_signal(row):
                    ids_to_delete.append(row.id)
                    continue
                payload = json.loads(row.payload_json) if row.payload_json else {}
                if row.kind == "message":
                    result.append(
                        {
                            "kind": "message",
                            "local_id": row.local_id,
                            "room_id": row.room_id,
                            "conversation_id": row.room_id,
                            "from": row.sender,
                            "from_nickname": payload.get("from_nickname", row.sender),
                            "ts": row.created_at.isoformat(),
                            "ciphertext_body": payload.get("ciphertext_body"),
                            "body_nonce": payload.get("body_nonce"),
                            "room_key_version": payload.get("room_key_version", 1),
                        }
                    )
                else:
                    result.append(
                        {
                            "kind": "signal",
                            "signal_type": row.signal_type,
                            "local_id": row.local_id,
                            "local_message_id": payload.get("local_message_id"),
                            "room_id": row.room_id,
                            "conversation_id": row.room_id,
                            "sender": row.sender,
                            "ts": row.created_at.isoformat(),
                            # WS 재생 경로와 같은 이유로 나머지 payload 키도 실어 준다 —
                            # 이 REST 따라잡기 경로만 빠뜨리면 오프라인이었던 사용자에게는
                            # 여전히 알맹이 없는 신호가 도착한다.
                            **_extra_signal_payload(payload),
                        }
                    )
                ids_to_delete.append(row.id)
            # 배달 확인 즉시 서버에서 삭제 — 앱이 로컬 DB에 저장하므로 서버 보관 불필요
            if ids_to_delete:
                await db.execute(
                    delete(OutboundMessage).where(OutboundMessage.id.in_(ids_to_delete))
                )
                print(
                    f"[DELIVERY] room={room_id} user={username} delivered+deleted {len(ids_to_delete)} rows: {ids_to_delete}"
                )
            await db.commit()
        return result

    async def get_history(
        self, room_id: str, limit: int = 50, before: str | None = None, after: str | None = None
    ) -> list[dict]:
        async with get_db() as db:
            # (P2-A) normal group 텍스트는 SKDM 릴레이로 전환돼 ChatLog 에 저장하지
            # 않는다. (P2-CD Step 1) 1:1 (normal · secret) 텍스트/큐도 폐기됐다.
            # 옛 텍스트 잔재가 UI 에 새는 것을 막기 위해 이 세 conversation_type
            # 에서는 텍스트/시스템 · 삭제된 · 비밀 봉투 를 걷어 낸다. 미디어 row 는
            # 그룹 방에서 여전히 살아 있는 저장 경로라 노출한다.
            #
            # 이 `message_kind == "media"` 필터를 "생성 경로가 없으니 죽었다" 며
            # 지우면 안 된다 (2026-08-09 확인). 새로 만드는 경로는 없지만
            # **운영 DB의 chat_logs 에는 Phase 6 이전에 쌓인 media row 가 남아
            # 있고**, 필터를 빼면 화이트리스트가 사라져 그 방의 옛 평문 텍스트/
            # 시스템 row 까지 통째로 UI 로 새 나간다 — 위 두 줄이 막으려는 바로 그것.
            # 회귀 테스트: tests/services/test_messaging.py
            # `test_get_history_group_room_media_kind_legacy_row`.
            rt = (
                await db.execute(select(Room.conversation_type).where(Room.id == room_id))
            ).scalar_one_or_none()
            room_type = (rt or "").lower()
            stmt = select(ChatLog).where(ChatLog.room_id == room_id)
            if room_type in {"group", "normal", "secret"}:
                stmt = stmt.where(ChatLog.message_kind == "media")
            if after:
                stmt = stmt.where(ChatLog.ts > _parse_iso(after))
            if before:
                stmt = stmt.where(ChatLog.ts < _parse_iso(before))
            logs = (await db.execute(stmt.order_by(ChatLog.ts.desc()).limit(limit))).scalars().all()
        logs = list(reversed(logs))
        return [
            {
                "id": log.id,
                "ts": log.ts.isoformat(),
                "kind": log.kind,
                "message_kind": log.message_kind,
                "room": log.room_id,
                "from": log.from_user,
                "from_nickname": log.from_nickname,
                "text": log.text,
                **({"to": log.to_user} if log.to_user else {}),
            }
            for log in logs
        ]

    async def _emit_room_event(self, room_id: str, event_type: str, payload: dict):
        # Keep room events flat so Android can consume receipt/message fields directly
        # while still remaining compatible with the older WebSocket event style.
        await _send_json_many(await self._targets_in_room(room_id), _evt(event_type, **payload))

    async def _count_other_members(self, room_id: str, username: str) -> int:
        """발신 직후 unread_member_count 초기값 — 아직 아무도 안 읽었으므로
        '나를 뺀 방 멤버 수' 그대로다 (1:1 = 1, 그룹 = N-1)."""
        async with get_db() as db:
            return (
                await db.execute(
                    select(func.count())
                    .select_from(RoomMember)
                    .where(RoomMember.room_id == room_id, RoomMember.username != username)
                )
            ).scalar_one()

    async def get_conversation_messages(
        self, room_id: str, username: str, limit: int = 100, before: str | None = None
    ) -> list[dict]:
        async with get_db() as db:
            await self._assert_room_member(db, room_id, username)
            # (P2-A) normal group 텍스트는 SKDM 릴레이 · (P2-CD Step 1) 1:1
            # (normal · secret) 텍스트/큐도 폐기 · 서버는 텍스트를 저장하지 않는다.
            # 옛 텍스트 잔재가 UI 에 새는 것을 막고 · 유일하게 살아 있는 저장 경로
            # 인 미디어 (그룹 방에서 kind='media') 는 그대로 노출한다.
            rt = (
                await db.execute(select(Room.conversation_type).where(Room.id == room_id))
            ).scalar_one_or_none()
            room_type = (rt or "").lower()
            legacy_room = room_type in {"group", "normal", "secret"}
            participant_usernames = [
                row[0]
                for row in (
                    await db.execute(
                        select(RoomMember.username).where(RoomMember.room_id == room_id)
                    )
                ).all()
            ]
            stmt = select(ChatLog).where(ChatLog.room_id == room_id)
            if legacy_room:
                stmt = stmt.where(ChatLog.message_kind == "media")
            if before:
                stmt = stmt.where(ChatLog.ts < _parse_iso(before))
            logs = (await db.execute(stmt.order_by(ChatLog.ts.asc()).limit(limit))).scalars().all()
            if not logs:
                return []
            message_ids = [log.id for log in logs]
            receipt_rows = (
                (
                    await db.execute(
                        select(ReadReceipt).where(ReadReceipt.message_id.in_(message_ids))
                    )
                )
                .scalars()
                .all()
            )
            receipts_by_message: dict[int, list[ReadReceipt]] = {}
            for receipt in receipt_rows:
                receipts_by_message.setdefault(receipt.message_id, []).append(receipt)

            reply_target_ids = [log.reply_to_message_id for log in logs if log.reply_to_message_id]
            reply_previews: dict[int, dict] = {}
            if reply_target_ids:
                parent_logs = (
                    (await db.execute(select(ChatLog).where(ChatLog.id.in_(reply_target_ids))))
                    .scalars()
                    .all()
                )
                for parent in parent_logs:
                    snippet = _reply_snippet_for(parent)
                    reply_previews[parent.id] = {
                        "snippet": snippet,
                        "sender": parent.from_nickname or parent.from_user,
                    }

            return [
                serialize_message_response(
                    log,
                    compute_durable_receipt_status(
                        viewer_username=username,
                        sender_username=log.from_user,
                        participant_usernames=participant_usernames,
                        receipt_rows=receipts_by_message.get(log.id, []),
                    ),
                    reply_preview=(
                        reply_previews.get(log.reply_to_message_id)
                        if log.reply_to_message_id
                        else None
                    ),
                    unread_member_count=compute_unread_member_count(
                        sender_username=log.from_user,
                        participant_usernames=participant_usernames,
                        receipt_rows=receipts_by_message.get(log.id, []),
                    ),
                )
                for log in logs
            ]

    async def edit_rest_message(self, message_id: int, username: str, new_text: str) -> dict:
        stripped = (new_text or "").strip()
        if not stripped:
            raise HTTPException(status_code=400, detail="text is required")
        async with get_db() as db:
            log = (
                await db.execute(select(ChatLog).where(ChatLog.id == message_id))
            ).scalar_one_or_none()
            if not log:
                raise HTTPException(status_code=404, detail="Message not found")
            if log.from_user != username:
                raise HTTPException(status_code=403, detail="You can only edit your own messages")
            if log.deleted_at is not None:
                raise HTTPException(status_code=400, detail="Cannot edit a deleted message")
            if log.secret_payload_ref:
                raise HTTPException(
                    status_code=400, detail="Editing secret messages is not supported yet"
                )
            log.text = stripped
            log.edited_at = now_utc()
            await db.flush()
            await db.commit()
        async with get_db() as db:
            log = (await db.execute(select(ChatLog).where(ChatLog.id == message_id))).scalar_one()
        await self._emit_room_event(
            log.room_id,
            "message.edited",
            {
                "message_id": str(log.id),
                "conversation_id": log.room_id,
                "text": stripped,
                "edited_at": log.edited_at.isoformat() if log.edited_at else None,
            },
        )
        return serialize_message_response(log)

    async def delete_rest_message(self, message_id: str, username: str) -> dict:
        # UUID path: OutboundMessage (secret room, no time limit)
        try:
            int_id = int(message_id)
        except (ValueError, TypeError):
            int_id = None

        if int_id is None:
            # local_id UUID — look up in outbound_messages
            async with get_db() as db:
                rows = (
                    (
                        await db.execute(
                            select(OutboundMessage).where(OutboundMessage.local_id == message_id)
                        )
                    )
                    .scalars()
                    .all()
                )
            if not rows:
                raise HTTPException(status_code=404, detail="Message not found")
            if rows[0].sender != username:
                raise HTTPException(status_code=403, detail="You can only delete your own messages")
            room_id = rows[0].room_id
            async with get_db() as db:
                await db.execute(
                    delete(OutboundMessage).where(OutboundMessage.local_id == message_id)
                )
                await db.commit()
            await self._queue_signal_for_room(room_id, username, "delete", message_id)
            return {"local_id": message_id, "status": "deleted"}

        # Integer path: ChatLog (normal room or legacy secret) — hard delete, no time limit
        async with get_db() as db:
            log = (
                await db.execute(select(ChatLog).where(ChatLog.id == int_id))
            ).scalar_one_or_none()
            if not log:
                raise HTTPException(status_code=404, detail="Message not found")
            if log.from_user != username:
                raise HTTPException(status_code=403, detail="You can only delete your own messages")
            if log.deleted_at is not None:
                return serialize_message_response(log)
            room_id = log.room_id
            local_id_str = str(int_id)
            log.deleted_at = now_utc()
            log.text = ""
            log.secret_payload_ref = None
            await db.commit()
        # Phase 6 (2026-08-03) · media blob 정리 · 정상채팅 큰 미디어는 · 이제
        # /media/uploads TTL · 루프 (main.py `_purge_expired_outbound`) 가 · 처리한다.
        # ChatLog 는 · 더는 · media 참조를 · 들지 않는다.
        await self._queue_signal_for_room(room_id, username, "delete", local_id_str)
        async with get_db() as db:
            log = (await db.execute(select(ChatLog).where(ChatLog.id == int_id))).scalar_one()
        return serialize_message_response(log)

    async def send_rest_message(self, username: str, payload: SendMessagePayload) -> dict:
        kind = (payload.kind or "").lower()
        # Phase 6 (2026-08-03) · 인라인 미디어 (`kind="media"`) 는 · 폐기됐다.
        # 정상 그룹 미디어도 이제 · Signal 봉투 (`/messages/send` · message_kind=
        # "media-ref") + presigned CDN (`/media/upload_ticket` · `/media/uploads`)
        # 로만 · 오간다. REST 는 · text 만 처리 (아래서 · 그룹 · text 도 · 400 이
        # 므로 · 실질 · 1:1 · legacy · 시나리오 · 방어만 · 남는다).
        if kind != "text":
            raise HTTPException(
                status_code=501,
                detail="Only text messages are implemented in REST · media 는 /messages/send + /media/upload_ticket 로 전송",
            )
        async with get_db() as db:
            await self._assert_room_member(db, payload.conversation_id, username)
            room = (
                await db.execute(select(Room).where(Room.id == payload.conversation_id))
            ).scalar_one_or_none()
            if not room:
                raise HTTPException(status_code=404, detail="Conversation not found")
            # 그룹방의 방장 전용 메시지 모드: member 가 전송 시도하면 거부.
            # 비-group 방에서는 no-op.
            await self.assert_can_post_in_group(db, room, username)
        nickname = await self._get_nickname(username)
        room_type = (room.conversation_type or "").lower()
        # (P2-CD Step 1) 1:1 (normal · secret) 은 서버에서 폐기됐다 — 두 폰 사이
        # 메시지는 peer-based 흐름(`/messages/send` Signal envelope)으로만 오간다.
        # 옛 클라이언트가 이 경로를 잡아도 명확히 거부한다.
        if room_type in {"normal", "secret"}:
            raise HTTPException(
                status_code=410,
                detail="1:1 REST messaging is deprecated · use /messages/send (Signal envelope)",
            )
        # (P2-A) normal group text 는 Sender Keys(SKDM) + Sealed Sender 로 전환됐다 —
        # 평문 REST `/messages` 경로는 폐기하고 400 으로 거부한다. 실제 전송은
        # `/messages/send` (Signal envelope) 로 이루어지며 서버는 봉투를 열지 않는다.
        # (Phase 6 이후 · 정상 그룹 미디어도 · 동일 · Signal 봉투 · message_kind=
        # "media-ref" 로 · 전송 · CDN blob 은 · /media/upload_ticket · presigned.)
        if room_type == "group":
            raise HTTPException(
                status_code=400,
                detail="normal-group messages must be sent via /messages/send (Signal envelope)",
            )
        # 여기까지 오면 room_type 은 알 수 없는 legacy type 뿐이다. 1:1 릴레이
        # (ciphertext_body / OutboundMessage 큐) 는 P2-CD 로 · 인라인 미디어는
        # Phase 6 으로 · 각각 · 폐기됐다.

        if not payload.text or not payload.text.strip():
            raise HTTPException(status_code=400, detail="text is required for normal messages")
        log = await self._append_log(
            payload.conversation_id,
            "msg",
            payload.text.strip(),
            username,
            nickname,
            message_kind="text",
            disappear_mode=payload.disappear_mode or "none",
            expire_after_sec=payload.expire_after_sec,
            reply_to_message_id=payload.reply_to_message_id,
        )
        await _send_json_many(
            await self._targets_in_room(payload.conversation_id),
            _evt(
                "message",
                room=payload.conversation_id,
                room_id=payload.conversation_id,
                conversation_id=payload.conversation_id,
                message_id=log.id,
                **{"from": username},
                from_nickname=nickname,
                text=payload.text.strip(),
            ),
        )
        await self._push_offline_best_effort(room, username, nickname, payload.text.strip())
        return serialize_message_response(
            log,
            unread_member_count=await self._count_other_members(payload.conversation_id, username),
        )

    async def _push_offline_best_effort(
        self,
        room: Room,
        sender: str,
        nickname: str | None,
        text: str | None,
        *,
        has_media: bool = False,
        content_free: bool = False,
    ) -> None:
        """오프라인 멤버 FCM 푸시(Issue #34). 어떤 실패도 메시지 전송을 깨뜨리지 않는다.

        일반방 분기에서만 호출한다. `push_new_message_to_offline_members` 가 비밀방을
        한 번 더 fail-closed 로 거르지만, 애초에 비밀방 분기에서는 부르지 않는다.
        일반방은 `_targets_in_room()` 으로 blind 브로드캐스트라 누가 오프라인인지
        따로 계산해야 한다(비밀방과 달리 수신자별 루프가 없다).
        """
        try:
            await self.push_new_message_to_offline_members(
                room,
                sender=sender,
                sender_label=nickname or sender,
                text=text,
                has_media=has_media,
                content_free=content_free,
            )
        except Exception:  # noqa: BLE001 — 푸시는 부가기능, 전송 성공을 되돌릴 수 없다.
            logger.exception("offline push failed room=%s", room.id)
