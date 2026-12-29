"""큐를 거쳐 재생되는 신호가 **부가 데이터를 잃지 않는지**.

왜 중요한가: 미디어 저장 요청/응답(`secret_media_save_request` / `_response`)은
`media_message_id` · `decision` · `file_name` 을 실어 나른다. 라이브 push 는
`extra_payload` 를 그대로 splat 하는데, 오프라인 큐 재생(WS)과 REST 따라잡기
(`GET /pending`)는 고정 필드 목록으로 이벤트를 다시 조립하고 있었다. 그래서 상대가
오프라인이었다가 받으면 "무엇에 대한 응답인지" 를 몰라 조용히 버려졌다 —
"승인했는데 상대는 계속 대기 중" 의 원인.
"""

from datetime import datetime, timedelta, timezone

from binu_server.services.messaging import (
    _extra_signal_payload,
    _signal_ttl,
    is_stale_ephemeral_signal,
)


def test_extra_payload_keeps_save_request_fields():
    payload = {
        "local_message_id": "req-1",
        "media_message_id": "m-42",
        "decision": "accept",
        "file_name": "계약서.hwp",
    }
    assert _extra_signal_payload(payload) == {
        "media_message_id": "m-42",
        "decision": "accept",
        "file_name": "계약서.hwp",
    }


def test_extra_payload_drops_keys_the_event_builder_sets_itself():
    # 같은 이름이 남아 있으면 `_evt(...)` 가 중복 인자로 TypeError 를 낸다.
    payload = {
        "type": "signal",
        "signal_type": "x",
        "local_id": "l",
        "local_message_id": "req-1",
        "room_id": "r",
        "conversation_id": "r",
        "sender": "alice",
        "ts": "2026-01-01T00:00:00Z",
        "kind": "signal",
        "media_message_id": "m-42",
    }
    assert _extra_signal_payload(payload) == {"media_message_id": "m-42"}


def test_extra_payload_tolerates_a_non_dict_row():
    # 옛 row 의 payload_json 이 dict 가 아닐 수 있다 — 재생이 통째로 죽으면 안 된다.
    assert _extra_signal_payload(None) == {}
    assert _extra_signal_payload([1, 2]) == {}


def test_extra_payload_empty_when_there_is_nothing_extra():
    assert _extra_signal_payload({"local_message_id": "req-1"}) == {}


# ---------------------------------------------------------------------------
# 신호 큐 수명 — "요청한 적 없는데 상대가 저장을 요청했다고 계속 뜬다" 회귀
# ---------------------------------------------------------------------------


def test_save_signals_expire_in_minutes_not_days():
    """저장 승인 신호는 휘발성이다 — 큐에 오래 남으면 유령 배너가 된다.

    WS push 는 일부러 `delivered_at` 을 안 찍고(확정 배달은 `GET /pending`),
    라이브 비밀 스레드는 그 따라잡기를 쓰지 않는다. 그래서 이 행들은 미배달로 남아
    **재접속할 때마다 다시 배달**된다. 기본 수명(30일)이면 방장은 몇 주 전 요청을
    계속 다시 본다. 요청자 최대 대기(120초)보다 조금 길게만 준다.
    """
    assert _signal_ttl("secret_media_save_request") == timedelta(minutes=3)
    assert _signal_ttl("secret_media_save_response") == timedelta(minutes=3)


def test_group_kauthor_request_expires_in_minutes():
    """비밀 단톡 키 다시 요청은 주기적으로 다시 보내는 신호다 (2026-10-21).

    30일씩 남기면 재접속할 때마다 쌓인 요청이 한꺼번에 재생되고, 받은 멤버마다 모듈이
    키를 다시 봉인한다. 잠깐 끊겼던 사람만 받으면 된다.
    """
    assert _signal_ttl("group_kauthor_request") == timedelta(minutes=10)
    assert is_stale_ephemeral_signal(_Row("signal", "group_kauthor_request", _ago(minutes=30)))
    assert not is_stale_ephemeral_signal(
        _Row("signal", "group_kauthor_request", _ago(minutes=2))
    )


def test_other_signals_keep_the_long_default():
    """읽음 커서·키 회전처럼 늦게 받아도 의미 있는 신호는 수명을 줄이면 안 된다."""
    assert _signal_ttl("read_cursor") == timedelta(days=30)
    assert _signal_ttl("anything_else") == timedelta(days=30)


class _Row:
    """`is_stale_ephemeral_signal` 이 보는 최소 필드만 가진 가짜 큐 행."""

    def __init__(self, kind, signal_type, created_at):
        self.kind = kind
        self.signal_type = signal_type
        self.created_at = created_at


def _ago(**kw):
    return datetime.now(timezone.utc) - timedelta(**kw)


def test_stale_save_request_is_not_replayed():
    """수명 규칙은 새 행에만 걸린다 — 이미 30일짜리로 저장된 옛 행은 배달 직전에 거른다.

    프로덕션 DB 를 지우지 않고 유령 배너를 잠재우는 경로라, 이게 없으면 오늘 이전에
    쌓인 요청들이 앞으로 30일 동안 재접속마다 계속 되살아난다.
    """
    assert is_stale_ephemeral_signal(
        _Row("signal", "secret_media_save_request", _ago(hours=5))
    )


def test_fresh_save_request_still_gets_replayed():
    """잠깐 끊겼다 붙은 사람은 여전히 받아야 한다."""
    assert not is_stale_ephemeral_signal(
        _Row("signal", "secret_media_save_request", _ago(seconds=30))
    )


def test_non_ephemeral_signals_are_never_filtered():
    assert not is_stale_ephemeral_signal(_Row("signal", "read_cursor", _ago(days=20)))


def test_messages_are_never_filtered():
    """본문 메시지는 오래돼도 반드시 배달한다 — 여기서 실수하면 대화가 사라진다."""
    assert not is_stale_ephemeral_signal(_Row("message", None, _ago(days=20)))


def test_naive_timestamps_are_treated_as_utc():
    """sqlite 백엔드는 tz 없는 datetime 을 돌려준다 — 비교에서 터지면 안 된다."""
    naive = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=5)
    assert is_stale_ephemeral_signal(_Row("signal", "secret_media_save_request", naive))
