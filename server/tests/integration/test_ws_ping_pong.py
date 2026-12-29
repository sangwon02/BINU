"""`/ws` 생존 확인 — `{"type": "ping"}` 에 메시지 소켓과 같은 `{"type": "pong"}` 으로 답한다.

반쯤 끊긴(half-open) /ws 는 읽음 커서 같은 상대 신호를 몇 분씩 조용히 버렸다. 앱은 이 소켓에서
pong 을 한 번이라도 받은 뒤에만 무응답을 죽음으로 보므로, 답의 모양이 메시지 소켓 · K_author
소켓과 같아야 같은 규칙(`socket-heartbeat.ts`)으로 읽힌다. 옛 앱은 ping 을 안 보내고 `hb` 는
예전처럼 답이 없다 — 그 두 가지가 그대로인지도 함께 고정한다.

`/ws` 핸들러에 최소 소켓을 직접 넣는다(`test_ws_friend_mutations.py` 와 같은 방식) — 인증 ·
세션 세대 확인 · 수신 루프는 실제 코드 그대로 돈다.
"""

from binu_server.api.routers.normal_e2ee.messages import PONG
from binu_server.api.routers.ws import ws_endpoint
from tests.integration.test_group_conversations import _register_and_login
from tests.integration.test_ws_friend_mutations import ScriptedWS


def _of_type(ws: ScriptedWS, type_: str) -> list[dict]:
    return [frame for frame in ws.sent if frame.get("type") == type_]


async def test_ping_is_answered_with_the_message_socket_pong(client):
    token = await _register_and_login(client, "u_ping", "01090005501")

    ws = ScriptedWS(token, [{"type": "ping"}])
    await ws_endpoint(ws)

    assert ws.closed_with is None
    assert _of_type(ws, "pong") == [PONG]
    # 메시지 소켓과 **같은 모양** — 앱은 type 만 본다.
    assert PONG == {"type": "pong"}
    assert _of_type(ws, "error") == []


async def test_each_ping_gets_its_own_pong_in_order(client):
    token = await _register_and_login(client, "u_ping2", "01090005502")

    ws = ScriptedWS(
        token,
        [{"type": "ping"}, {"type": "get_online_friends"}, {"type": "ping"}],
    )
    await ws_endpoint(ws)

    types = [frame.get("type") for frame in ws.sent]
    assert types == ["pong", "online_friends", "pong"]


async def test_hb_still_gets_no_reply(client):
    token = await _register_and_login(client, "u_hb", "01090005503")

    ws = ScriptedWS(token, [{"type": "hb"}, {"type": "hb"}])
    await ws_endpoint(ws)

    assert ws.sent == []
