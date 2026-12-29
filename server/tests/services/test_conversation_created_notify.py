"""방 생성 알림 — 목록이 새로고침 없이 갱신되게 하는 신호.

이게 없으면 상대 목록은 **첫 메시지가 도착할 때까지** 그 방을 모른다. 만든 쪽은 방에
들어가 보내고 있는데 받는 쪽엔 방 자체가 없어서, 당겨서 새로고침하기 전엔 대화가
성립하지 않는다.

payload 규율도 같이 고정한다 — 목록을 다시 읽으라는 신호일 뿐이라 대화 내용을 실으면
안 된다(비밀방 무저장).
"""

import pytest

from binu_server.realtime.manager import ConnectionManager


@pytest.fixture
def cm() -> tuple[ConnectionManager, list[tuple[str, dict]]]:
    manager = ConnectionManager()
    sent: list[tuple[str, dict]] = []

    async def _capture(username: str, payload) -> None:
        sent.append((username, payload))

    manager.send_user = _capture  # type: ignore[method-assign]
    return manager, sent


@pytest.mark.asyncio
async def test_notifies_every_member_except_creator(cm) -> None:
    manager, sent = cm

    await manager.notify_conversation_created("r_1", "secret", "alice", ["alice", "bob", "carol"])

    # 만든 사람은 이미 방을 보고 있다 — 자기 자신에게 보내면 목록이 헛돈다.
    assert sorted(user for user, _ in sent) == ["bob", "carol"]


@pytest.mark.asyncio
async def test_payload_carries_no_conversation_content(cm) -> None:
    manager, sent = cm

    await manager.notify_conversation_created("r_1", "secret", "alice", ["alice", "bob"])

    _, payload = sent[0]
    assert payload["type"] == "conversation.created"
    assert payload["payload"] == {
        "conversation_id": "r_1",
        "conversation_type": "secret",
        "created_by": "alice",
    }


@pytest.mark.asyncio
async def test_solo_room_sends_nothing(cm) -> None:
    manager, sent = cm

    await manager.notify_conversation_created("r_1", "normal", "alice", ["alice"])

    assert sent == []
