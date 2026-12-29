"""순수 직렬화/계산 헬퍼 (모놀리스 serverPostgres.py 에서 추출).

왜: ORM 모델·요청 페이로드를 API 응답 dict 로 바꾸는 순수 함수들을 한곳에 모은다.
DB 세션이나 전역 상태에 의존하지 않으므로 단위 테스트(특성화 테스트)로 동작을
고정하기 쉽고, 모놀리스 표면을 줄인다. 동작은 그대로 — 로직을 바꾸지 않고
옮기기만 한다. serverPostgres.py 는 이 모듈에서 이름을 다시 import 한다.

DB 의존 async 함수(resolve_direct_conversation_title 등)는 모놀리스에 남는다.
"""

import json

from fastapi import HTTPException

from binu_server.db.models import (
    ChatLog,
    ConversationPolicy,
    ReadReceipt,
    Room,
    User,
)
from binu_server.schemas import ConversationPolicyPayload


def normalize_policy_payload(payload: ConversationPolicyPayload) -> dict:
    data = payload.model_dump()
    if not data["disappearing_enabled"]:
        data["default_disappear_after_sec"] = None
    return data


def serialize_policy(policy: ConversationPolicy) -> dict:
    return {
        "conversation_id": policy.room_id,
        "disappearing_enabled": policy.disappearing_enabled,
        "default_disappear_after_sec": policy.default_disappear_after_sec,
        "read_receipt_enabled": policy.read_receipt_enabled,
        "tap_to_reveal_enabled": policy.tap_to_reveal_enabled,
        "screen_lock_required": policy.screen_lock_required,
        "block_capture": policy.block_capture,
        "block_download": policy.block_download,
        "updated_at": policy.updated_at.isoformat() if policy.updated_at else None,
    }


def serialize_receipt(receipt: ReadReceipt, room_id: str | None) -> dict:
    return {
        "message_id": receipt.message_id,
        "conversation_id": room_id,
        "username": receipt.username,
        "device_id": receipt.device_id,
        "status": receipt.status,
        "read_at": receipt.read_at.isoformat() if receipt.read_at else None,
        "updated_at": receipt.updated_at.isoformat() if receipt.updated_at else None,
    }


# Phase 6 (2026-08-03) · serialize_media_request 폐기 · MediaAccessRequest
# 모델 · MediaReceiptsMixin · /media/{id}/request-access|approve|deny 라우터가
# 모두 · 함께 삭제됐다. 정상채팅 미디어는 이제 · 봉인 봉투로 · 서버 zero-knowledge
# · 상태 (waiting/approved/denied) 는 · 앱 · 로컬에서만 · 추적한다.


def _coerce_receipt_rank(status: str | None) -> int:
    if status == "read":
        return 2
    if status in {"delivered", "sent"}:
        return 1
    return 0


def compute_durable_receipt_status(
    *,
    viewer_username: str,
    sender_username: str,
    participant_usernames: list[str],
    receipt_rows: list[ReadReceipt],
) -> str | None:
    # Durable receipt_status is computed from persisted read_receipts.
    # For now we expose it primarily from the sender's point of view in normal rooms:
    # - no receipt rows for any other participant -> None
    # - any persisted sent/delivered receipt -> delivered
    # - any persisted read receipt -> read
    if sender_username != viewer_username:
        return None

    other_participants = {
        username for username in participant_usernames if username and username != sender_username
    }
    best_rank = 0
    for receipt in receipt_rows:
        if receipt.username not in other_participants:
            continue
        best_rank = max(best_rank, _coerce_receipt_rank(receipt.status))

    if best_rank >= 2:
        return "read"
    if best_rank >= 1:
        return "delivered"
    return None


def compute_unread_member_count(
    *,
    sender_username: str,
    participant_usernames: list[str],
    receipt_rows: list[ReadReceipt],
) -> int:
    """카카오식 '안읽은 인원 수' — 발신자를 제외한 방 멤버 중 read 영수증이 없는
    사람 수. 뷰어와 무관하게 모든 멤버가 같은 숫자를 본다(1:1 은 0 또는 1).
    sent/delivered 는 '읽음'이 아니므로 세지 않는다."""
    others = {
        username for username in participant_usernames if username and username != sender_username
    }
    readers = {
        receipt.username
        for receipt in receipt_rows
        if receipt.username in others and _coerce_receipt_rank(receipt.status) >= 2
    }
    return max(0, len(others) - len(readers))


def serialize_conversation_summary(
    room: Room,
    participants: list[str],
    receipt_status: str | None = None,
    title_override: str | None = None,
    my_role: str | None = None,
    member_count: int | None = None,
    unread_count: int = 0,
    joined_at: dict[str, str] | None = None,
) -> dict:
    ctype = (room.conversation_type or "normal").lower()
    summary = {
        "conversation_id": room.id,
        "type": ctype,
        "title": title_override or room.title or room.name,
        "participant_user_ids": participants,
        "last_message_preview": room.last_message_text,
        "last_message_at": room.last_message_ts.isoformat() if room.last_message_ts else None,
        # 뷰어(요청자) 기준 안읽은 메시지 수 — list_conversations 가 read_receipts
        # 안티조인으로 계산해 넘긴다. 계산이 없는 경로(그룹 검색 등)는 기본 0.
        "unread_count": unread_count,
        "receipt_status": receipt_status,
        "lock_state": None,
        "secret_visible": True if ctype == "normal" else None,
        # 그룹방 전용 필드 — 1:1/비밀방에서는 title 등이 NULL 이라 자연스럽게
        # null/false 로 노출된다(앱이 null-safe 하게 받게끔 항상 키 노출).
        #
        # P2-CD Step 2 · 비밀 1:1 방은 서버에서 폐기됐다. `secret_owner_username`
        # 파생 필드도 폐기 — 그룹 방만 owner_username 을 갖는다.
        "owner_username": room.owner_username if ctype == "group" else None,
        "notice": room.notice if ctype == "group" else None,
        "notice_set_at": (
            room.notice_set_at.isoformat() if ctype == "group" and room.notice_set_at else None
        ),
        "notice_set_by": room.notice_set_by if ctype == "group" else None,
        "image_url": room.image_url if ctype == "group" else None,
        "description": room.description if ctype == "group" else None,
        "is_owner_only_post": bool(room.is_owner_only_post) if ctype == "group" else False,
        "max_members": room.max_members if ctype == "group" else None,
        "my_role": my_role if ctype == "group" else None,
        "member_count": member_count if member_count is not None else len(participants),
        # 단톡 멤버 → 들어온 시각. PC 가 안 읽은 사람 수를 셀 때 들어오기 전 글에서 뺀다.
        "member_joined_at": joined_at if ctype == "group" else None,
    }
    return summary


def _reply_snippet_for(log: ChatLog, max_len: int = 80) -> str | None:
    if log.deleted_at is not None:
        return "(삭제된 메시지)"
    if log.secret_payload_ref:
        return "[Encrypted message]"
    # Phase 6 (2026-08-03) · media_url 필드 폐기 · 인용 스니펫에서 · [미디어]
    # 특수 라벨은 · 이제 앱 로컬에서 · 봉투 안 · MediaBody 를 · 복호해 · 그린다.
    raw = (log.text or "").strip()
    if not raw:
        return None
    if len(raw) > max_len:
        return raw[:max_len].rstrip() + "..."
    return raw


def serialize_message_response(
    log: ChatLog,
    receipt_status: str | None = None,
    reply_preview: dict | None = None,
    unread_member_count: int | None = None,
) -> dict:
    secret_payload: dict = {}
    if log.secret_payload_ref:
        try:
            secret_payload = json.loads(log.secret_payload_ref)
        except json.JSONDecodeError:
            secret_payload = {}
    is_deleted = log.deleted_at is not None
    body_text = "" if is_deleted else (log.text or "")
    return {
        "message_id": str(log.id),
        "conversation_id": log.room_id,
        "kind": "text" if log.kind in {"msg", "dm", "system"} else (log.message_kind or log.kind),
        "sender_user_id": log.from_user,
        "sender_display_name": log.from_nickname or log.from_user,
        "sender_device_id": None,
        "text": (body_text or None) if not secret_payload else None,
        "plaintext_body": (body_text or None) if not secret_payload else None,
        "ciphertext_body": None if is_deleted else secret_payload.get("ciphertext_body"),
        "body_nonce": None if is_deleted else secret_payload.get("body_nonce"),
        "room_key_version": secret_payload.get("room_key_version"),
        # Phase 6 (2026-08-03) · 미디어 · 승인 상태 필드 폐기 · 응답 표면 축소.
        # 봉인 봉투가 · media_ref 를 · 안에 가지고 있고 · 승인 상태는 · 앱 로컬만 관리.
        "view_once": False,
        "requires_sender_approval": False,
        "block_capture": False,
        "block_download": False,
        "receipt_status": receipt_status,
        # 카카오식 안읽은 인원 수(발신자 제외, read 영수증 없는 멤버 수). 계산하지
        # 않는 경로(edit/delete 응답 등)는 None — 클라이언트는 null 을 '갱신 없음'
        # 으로 취급한다.
        "unread_member_count": unread_member_count,
        "disappear_mode": log.disappear_mode or "none",
        "expire_after_sec": log.expire_after_sec,
        "expires_at": log.expires_at.isoformat() if log.expires_at else None,
        "edited_at": log.edited_at.isoformat() if log.edited_at else None,
        "deleted_at": log.deleted_at.isoformat() if log.deleted_at else None,
        "reply_to_message_id": str(log.reply_to_message_id) if log.reply_to_message_id else None,
        "reply_to_snippet": reply_preview.get("snippet") if reply_preview else None,
        "reply_to_sender": reply_preview.get("sender") if reply_preview else None,
        "created_at": log.ts.isoformat(),
    }


def serialize_friend_summary(user: User, is_online: bool = False) -> dict:
    return {
        "user_id": user.username,
        "username": user.username,
        "handle": user.handle,
        "nickname": user.nickname or user.username,
        "profile_image_url": user.profile_image_url,
        "is_favorite": False,
        "is_online": is_online,
    }


def serialize_friend_profile(
    user: User,
    is_online: bool = False,
    module_state: str | None = None,
    *,
    follow_relation: str = "none",
    i_follow: bool = False,
    follows_me: bool = False,
    blocked_by_me: bool = False,
    can_message: bool = False,
) -> dict:
    return {
        "user_id": user.username,
        "username": user.username,
        "handle": user.handle,
        "nickname": user.nickname or user.username,
        "profile_image_url": user.profile_image_url,
        "bio": user.bio or None,
        "is_online": is_online,
        # "attached" · "detached" · 모르면 None (친구에게만 · `get_friend_profile`).
        "module_state": module_state,
        # 아래는 한 방향 추가 · 비공개 · 차단 (2026-10-27) 의 새 칸 — 옛 앱은 모르는 칸을 버린다.
        # follow_relation 값은 `services/relationships.py` 의 RELATION_* 표.
        "is_private": bool(user.is_private),
        "follow_relation": follow_relation,
        "i_follow": i_follow,
        "follows_me": follows_me,
        "blocked_by_me": blocked_by_me,
        # 내가 지금 이 사람에게 일반 1:1 을 보낼 수 있나 (`can_send_normal`).
        "can_message": can_message,
    }


def serialize_user_search_result(
    user: User, relation: str, is_online: bool = False, *, follow_relation: str = "none"
) -> dict:
    """아이디 검색(`GET /users/search`) 결과 한 줄.

    친구가 아닌 사람도 담기는 목록이라 **보여 줄 것만** 싣는다 — 전화번호 · 상태메시지 ·
    모듈 상태는 절대 넣지 않는다. 접속 상태도 친구일 때만 진짜 값이고(호출부가 거른다),
    아니면 늘 False 다. nickname 은 다른 직렬화와 같은 규칙(없으면 username).
    """
    return {
        "user_id": user.username,
        "username": user.username,
        "handle": user.handle,
        "nickname": user.nickname or user.username,
        "profile_image_url": user.profile_image_url,
        # "friend" · "incoming"(상대가 나에게 요청) · "requested"(내가 요청) · "none".
        # 옛 앱은 이 네 값만 안다(모르는 값은 "none" 으로 읽어 "추가" 버튼을 띄운다) — 뜻을
        # 바꾸지 않는다. 한 방향 추가 · 비공개를 구분하는 값은 아래 새 칸에 싣는다 (2026-10-27).
        "relation": relation,
        "is_online": is_online,
        "follow_relation": follow_relation,
        "is_private": bool(user.is_private),
    }


def serialize_friend_request(
    user: User,
    request_id: str,
    status: str,
    created_at: str | None,
    *,
    follow_state: str | None = None,
) -> dict:
    return {
        "request_id": request_id,
        "from_user_id": user.username,
        "username": user.username,
        "handle": user.handle,
        "nickname": user.nickname or user.username,
        "profile_image_url": user.profile_image_url,
        "status": status,
        "created_at": created_at,
        # 한 방향 행의 뜻 (2026-10-27) — 목록 항목은 "pending"(비공개 계정의 승인 대기) ·
        # "following"(바로 추가됨). 요청 생성 응답은 서로 추가가 됐으면 "friend". 해당 없는
        # 응답(거절)은 None. `status` 는 옛 앱 그대로 둔다.
        "follow_state": follow_state,
    }


def serialize_blocked_user(
    user: User, blocked_at: str | None = None, *, blocked_me: bool = False
) -> dict:
    """차단 목록 한 줄 (GET /blocks · 2026-10-27). POST /blocks 응답의 `user` 는 blocked_at 을 뺀다.

    `blocked_me` — 그 사람도 나를 차단했다 (2026-10-29). 닉네임은 빈 문자열, 프로필 사진은 None
    으로 비운다 — 막힌 사람이 거꾸로 막는 것으로 막은 사람의 지금 프로필을 볼 수 없게 한다. 아이디 ·
    핸들은 남겨 줄을 알아보고 차단을 풀 수 있게 한다(앱은 빈 닉네임이면 아이디를 보여준다). 칸
    모양은 그대로다.
    """
    return {
        "user_id": user.username,
        "username": user.username,
        "handle": user.handle,
        "nickname": "" if blocked_me else (user.nickname or user.username),
        "profile_image_url": None if blocked_me else user.profile_image_url,
        "blocked_at": blocked_at,
    }


def build_follow_request_id(from_username: str, to_username: str) -> str:
    return f"follow-{from_username}-{to_username}"


def parse_follow_request_id(request_id: str) -> tuple[str, str]:
    prefix = "follow-"
    if not request_id.startswith(prefix):
        raise HTTPException(status_code=400, detail="Unsupported request_id format")
    payload = request_id[len(prefix) :]
    from_username, sep, to_username = payload.partition("-")
    if not sep or not from_username or not to_username:
        raise HTTPException(status_code=400, detail="Invalid request_id")
    return from_username, to_username
