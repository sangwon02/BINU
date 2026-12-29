"""ws 라우터: 레거시 일반 채팅 WebSocket 경로 (/ws).

serverPostgres.py 의 `@app.websocket("/ws")` 핸들러를 그대로 옮긴다. 동작 보존 —
핸들러 본문은 한 줄도 바꾸지 않고 `@app` → `@router` 만 바꿨다. manager/verify_token
은 api.deps, _evt/_send_json_many/extract_token 은 binu_server.helpers 에서 가져온다.
"""

import time

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect, status

from binu_server.api.deps import manager, require_current_session, verify_token
from binu_server.api.routers.normal_e2ee.messages import PONG, is_ping
from binu_server.helpers import _evt, _send_json_many, extract_token

router = APIRouter()

# 앱(app-rn `ChatSocket`)은 열려 있는 동안 5초마다 `{"type": "hb"}` 를 보낸다 (2026-10-21).
# 마지막 신호가 이보다 오래된 채로 소켓이 끊기면, 끊기기 전에 이미 조용했던 것이다 —
# iOS 백그라운드 정지(서버 ping 타임아웃으로 20~40초 뒤에 끊긴다)나 네트워크 끊김이다.
# 앱을 종료하면 OS 가 소켓을 바로 닫으므로 마지막 신호가 몇 초 안쪽이다.
WS_HB_ALIVE_WINDOW_S = 15.0


def offline_reason(last_hb: float | None, now: float) -> str | None:
    """마지막 소켓이 끊긴 이유를 앱에 알려 줄 값.

    - ``"closed"``: 신호가 살아 있다가 끊겼다 — 앱 종료 · 로그아웃.
    - ``"stale"``: 이미 조용하던 소켓이 끊겼다 — 백그라운드 정지 · 네트워크 끊김.
    - ``None``: 신호를 한 번도 안 보낸 옛 앱 — 예전처럼 이유 없이 보낸다.

    받는 앱은 ``"stale"`` 이면 비밀 메시지를 잠그지 않는다(앱을 완전히 종료했을 때만
    모듈을 뗀 것처럼 본다). 옛 앱은 이 칸을 모르므로 예전처럼 잠근다.
    """
    if last_hb is None:
        return None
    return "closed" if now - last_hb <= WS_HB_ALIVE_WINDOW_S else "stale"


# 1:1 읽음 커서 재생을 받겠다는 표시 — 새 앱이 `/ws?read_cursor_replay=1` 로 붙는다 (2026-10-27).
READ_CURSOR_REPLAY_QUERY = "read_cursor_replay"


def wants_peer_read_cursor_replay(websocket) -> bool:
    """이 소켓에 기억해 둔 1:1 읽음 커서를 다시 줘도 되나 — 앱이 표시했을 때만.

    옛 앱(운영 main)의 일반 1:1 방 화면은 같은 상대가 보낸 커서면 **비밀 1:1 방 것도** 받는다
    (`use-read-receipts.ts` 수신 판정). 지금까지는 상대가 비밀 방을 읽는 그 순간에 일반 방을
    열어 두었을 때만 생기던 일인데, 재생은 그 비밀 방 커서를 7일 동안 접속마다 다시 준다 — 일반
    방을 연 채 앱으로 돌아올 때마다 안 읽은 일반 메시지의 "1" 이 사라진다. 옛 앱에는 방 밖에서 온
    커서를 받는 곳도 없어 재생으로 얻는 것은 바로 그 "방을 연 채 재접속" 뿐이다.

    그래서 새 앱(방 화면이 다른 방 커서를 거르고 앱 전역 처리가 있는 빌드)만 표시를 달고 붙고,
    표시가 없는 옛 앱은 예전과 똑같다. 옛 서버는 이 표시를 모르고 지나친다. 새 앱의 방 화면은
    재생 프레임(`messaging.PEER_READ_CURSOR_REPLAY_FIELD`)을 받지 않고 앱 전역 처리만 기록한다.
    """
    params = getattr(websocket, "query_params", None)
    return params is not None and params.get(READ_CURSOR_REPLAY_QUERY) == "1"


# Legacy normal chat WebSocket path stays active.
# Future secret/BLE flow should extend alongside this path, not replace it.
@router.websocket("/ws")
async def ws_endpoint(websocket: WebSocket):
    token = extract_token(websocket)
    if not token:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    try:
        payload = verify_token(token)
        username = payload.get("sub", "anonymous")
        # 단일 세션 정책 — 다른 기기에서 로그인한 뒤 남아 있던 토큰으로는 소켓을
        # 새로 열 수 없다. 이게 없으면 끊긴 기기가 재접속만으로 되살아난다.
        await require_current_session(username, payload)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    was_online = await manager.is_online(username)
    await manager.accept(username, websocket)
    await manager.flush_offline(username)
    # 꺼져 있을 때 온 1:1 읽음 커서 — 서버가 기억한 마지막 값을 이 소켓에 다시 준다 (2026-10-27).
    # 받겠다고 표시한 앱에만(`wants_peer_read_cursor_replay`). 예외를 안에서 삼킨다(이 줄은 아래
    # try/finally 소켓 정리 밖이다).
    if wants_peer_read_cursor_replay(websocket):
        await manager.replay_peer_read_cursors(username, websocket)
    if not was_online:
        await manager.broadcast_presence_change_to_followers(username, "online")
    last_hb: float | None = None
    try:
        while True:
            data = await websocket.receive_json()
            typ = data.get("type")
            if typ == "hb":
                last_hb = time.monotonic()
                continue
            if is_ping(data):
                # 생존 확인 (2026-10-27) — 메시지 소켓 · K_author 소켓과 같은 `{"type": "pong"}`.
                # 반쯤 끊긴(half-open) /ws 는 읽음 커서 같은 상대 신호를 몇 분씩 조용히 버렸다.
                # 앱은 이 소켓에서 pong 을 한 번이라도 받은 뒤에만 무응답을 죽음으로 본다 —
                # ping 을 모르는 옛 서버에서는 예전처럼 아무 일도 없다. 옛 앱은 ping 을 안 보낸다.
                await websocket.send_json(PONG)
                continue
            if typ == "create_room":
                name = (data.get("name") or "").strip()
                if not name:
                    await websocket.send_json(_evt("create_room_ack", status="INVALID"))
                    continue
                info = await manager.create_room(name, username)
                # 만든 사람은 자기가 만든 새 방에만 들어간다. 아래 `join` 이 더 이상 방에
                # 사람을 넣지 않으므로, 여기서 넣지 않으면 만든 방에 아무도 못 들어간다.
                await manager.join_room_by_id(info["id"], username)
                await websocket.send_json(
                    _evt("create_room_ack", status="CREATED", room_id=info["id"], name=info["name"])
                )
            elif typ == "join":
                # 권한 검사 (2026-11-22 보안). 예전 `join` 은 초대 · 역할 · 차단 · 정원 · 방 종류를
                # 하나도 보지 않고 RoomMember 를 만들었다(없는 방 id 면 방까지 만들었다) — 방 id 나
                # 그룹 제목만 알면 아무 그룹에나 들어가고, 강퇴된 사람도 곧바로 돌아왔다. 이제
                # 이미 멤버인 방만 통과시키고(아무것도 바꾸지 않는다), 새 입장은 REST(초대 토큰 ·
                # 멤버 추가)로만 한다. 현재 앱은 이 프레임을 보내지 않는다.
                room_id = data.get("room_id")
                name = data.get("room")
                if not room_id and not name:
                    await websocket.send_json(_evt("error", code="ROOM_ID_OR_NAME_REQUIRED"))
                    continue
                if await manager.member_room_id(username, room_id=room_id, name=name) is None:
                    await websocket.send_json(_evt("error", code="JOIN_FORBIDDEN"))
                    continue
            elif typ == "leave":
                room_id = data.get("room_id") or data.get("room")
                if not room_id:
                    await websocket.send_json(_evt("error", code="ROOM_ID_REQUIRED"))
                    continue
                await manager.leave_room_by_id(room_id, username)
                await _send_json_many(
                    await manager._targets_in_room(room_id),
                    _evt(
                        "system",
                        room=room_id,
                        event="left",
                        user=username,
                        user_nickname=await manager._get_nickname(username),
                    ),
                )
            elif typ == "room_active":
                # v3: 송신자가 비밀방 화면에 진입했음을 알림. 같은 방 다른 멤버들에게 라우팅.
                room_id = data.get("room_id") or data.get("room")
                if not room_id:
                    await websocket.send_json(_evt("error", code="ROOM_ID_REQUIRED"))
                    continue
                await manager.handle_room_active(room_id, username)
            elif typ == "room_inactive":
                # v3: 송신자가 비밀방 화면을 떠났음을 알림. 같은 방 다른 멤버들에게 라우팅.
                room_id = data.get("room_id") or data.get("room")
                if not room_id:
                    await websocket.send_json(_evt("error", code="ROOM_ID_REQUIRED"))
                    continue
                await manager.handle_room_inactive(room_id, username)
            elif typ == "module_off":
                # v3: 송신자 자석 분리 글로벌 신호. 송신자의 모든 비밀방 멤버에게 라우팅.
                await manager.handle_module_off(username)
            elif typ == "module_heartbeat":
                # v3: 송신자 모듈 살아있음 글로벌 신호. 송신자의 모든 비밀방 멤버에게 라우팅.
                await manager.handle_module_heartbeat(username)
            elif typ == "msg":
                room_id = data.get("room_id") or data.get("room")
                if not room_id:
                    await websocket.send_json(_evt("error", code="ROOM_ID_REQUIRED"))
                    continue
                # fail-closed: 무저장 E2E 릴레이 방(비밀 + 일반 1:1)은 평문 WS 전송 금지 —
                # ciphertext 는 REST(POST /messages)로만. 평문 우회를 여기서 막는다.
                if await manager.is_relay_room(room_id):
                    await websocket.send_json(_evt("error", code="E2E_ROOM_REST_ONLY"))
                    continue
                await manager.broadcast_room_message(
                    room_id, username, data.get("text", ""), await manager._get_nickname(username)
                )
            elif typ == "room_dm":
                room_id = data.get("room_id") or data.get("room")
                to_user = data.get("to")
                if not room_id or not to_user:
                    await websocket.send_json(_evt("error", code="ROOM_ID_AND_TO_REQUIRED"))
                    continue
                if await manager.is_relay_room(room_id):
                    await websocket.send_json(_evt("error", code="E2E_ROOM_REST_ONLY"))
                    continue
                status_ = await manager.dm_in_room(
                    room_id,
                    username,
                    to_user,
                    data.get("text", ""),
                    await manager._get_nickname(username),
                )
                await websocket.send_json(_evt("dm_ack", room=room_id, to=to_user, status=status_))
            elif typ == "my_rooms":
                summaries = await manager.rooms_summary(username)
                await websocket.send_json(
                    _evt("my_rooms", rooms=[item["id"] for item in summaries], rooms_info=summaries)
                )
            elif typ == "history":
                room_id = data.get("room_id") or data.get("room")
                await websocket.send_json(
                    {
                        "type": "history",
                        "room": room_id,
                        "items": await manager.get_history(
                            room_id,
                            int(data.get("limit", 20)),
                            data.get("before"),
                            data.get("after"),
                        ),
                    }
                )
            elif typ == "friend_follow":
                target = data.get("to")
                if not target:
                    await websocket.send_json(_evt("error", code="FOLLOW_TO_REQUIRED"))
                    continue
                status_ = await manager.follow(username, target)
                await websocket.send_json(_evt("friend_follow_ack", to=target, status=status_))
                if status_ == "FOLLOWED":
                    await manager.send_user(target, _evt("notify_followed", **{"from": username}))
            elif typ == "friend_unfollow":
                target = data.get("to")
                if not target:
                    await websocket.send_json(_evt("error", code="UNFOLLOW_TO_REQUIRED"))
                    continue
                await websocket.send_json(
                    _evt(
                        "friend_unfollow_ack",
                        to=target,
                        status=await manager.unfollow(username, target),
                    )
                )
            elif typ == "following_list":
                following = [
                    {"username": uname, "nickname": await manager._get_nickname(uname)}
                    for uname in await manager.list_following(username)
                ]
                await websocket.send_json(_evt("following_list", following=following))
            elif typ == "followers_list":
                followers = [
                    {"username": uname, "nickname": await manager._get_nickname(uname)}
                    for uname in await manager.list_followers(username)
                ]
                await websocket.send_json(_evt("followers_list", followers=followers))
            elif typ == "get_online_friends":
                await websocket.send_json(
                    _evt("online_friends", users=await manager.online_friends_snapshot(username))
                )
            elif typ == "presence_friends_subscribe":
                await manager.subscribe_presence_friends(username, websocket)
                await websocket.send_json(
                    _evt("online_friends", users=await manager.online_friends_snapshot(username))
                )
            elif typ == "presence_friends_unsubscribe":
                await manager.unsubscribe_presence_friends(username, websocket)
            elif typ == "friend_add_by_username":
                target = data.get("username") or data.get("target")
                if not target:
                    await websocket.send_json(_evt("error", code="USERNAME_REQUIRED"))
                    continue
                # 2026-10-27 부터 한 방향(나 → 상대)만 넣는다 — `ADDED` 는 옛 클라 호환으로 그대로다.
                # 어느 쪽이든 차단이면 USER_NOT_FOUND (`FriendsMixin.add_friend_by_username`).
                status_ = await manager.add_friend_by_username(username, target)
                if status_ in {"USER_NOT_FOUND", "CANNOT_ADD_SELF", "ALREADY_FRIENDS"}:
                    await websocket.send_json(
                        _evt("friend_add_by_username_ack", target=target, status=status_)
                    )
                else:
                    await websocket.send_json(
                        _evt(
                            "friend_add_by_username_ack",
                            target=target,
                            status="ADDED",
                            username=status_,
                        )
                    )
                    await manager.send_user(status_, _evt("friend_added_by", **{"from": username}))
    except WebSocketDisconnect:
        pass
    finally:
        await manager.remove(username, websocket)
        await manager.unsubscribe_presence_friends(username, websocket)
        if not await manager.is_online(username):
            reason = offline_reason(last_hb, time.monotonic())
            await manager.broadcast_presence_change_to_followers(username, "offline", reason=reason)
            # 친구 프로필 배지: 앱을 종료했으면 모듈을 뗀 것처럼(사용자 결정 2026-10-21),
            # 그 밖의 끊김(백그라운드 · 네트워크 · 옛 앱)은 모른다. 다시 붙으면 앱이
            # author_online 을 보내 "붙음" 으로 돌아온다.
            await manager.set_module_attached(username, False if reason == "closed" else None)
            # 마지막 소켓이 끊겼다 = 이 유저의 앱이 더 이상 살아있지 않다.
            #
            # module_off 는 앱이 명시적으로 보낼 때만 등록되는데, 앱이 강제 종료되거나
            # 네트워크가 끊기면 그 프레임을 보낼 틈이 없다. 그러면 상대는 이 유저의
            # wrap 을 무기한 조회할 수 있었다 — 모듈이 붙어 있든 말든, 앱이 죽었는데도
            # 비밀 대화가 계속 열려 있는 구멍이다.
            #
            # 앱이 없으면 모듈을 쓸 수도 없으므로 OFF 로 보는 것이 맞다. 오탐(잠깐의
            # 네트워크 끊김)은 재연결 시 클라이언트가 즉시 1틱 heartbeat 를 쏘므로
            # (startModuleHeartbeat) 곧바로 해제된다 — fail-closed 쪽으로 기운다.
            await manager.handle_module_off(username)
