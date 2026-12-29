"""ConnectionManager — 10개 도메인 Mixin 을 상속하는 실시간 연결 관리자.

왜: serverPostgres.py 모놀리스에서 ConnectionManager 클래스 정의와 모듈 레벨
`manager` 인스턴스를 떼어낸다. serverPostgres 는 이제 라우트/app 만 보유하고,
`from binu_server.realtime.manager import ConnectionManager, manager` 로 가져온다.

ConnectionManager 자체에는 더 이상 비즈니스 메서드가 없다 — 모든 도메인 메서드는
binu_server.services 의 10개 Mixin 으로 추출되었고, 여기에는 공유 상태(__init__)만
남는다. 각 Mixin 의 self.* 참조는 상속을 통해 런타임에 해결된다.
"""

import asyncio
from collections import OrderedDict, defaultdict, deque
from datetime import datetime

from binu_server.services.auth import AuthMixin
from binu_server.services.conversations import ConversationsMixin
from binu_server.services.devices import DevicesKeysMixin
from binu_server.services.friends import FriendsMixin
from binu_server.services.group_conversations import GroupConversationsMixin
from binu_server.services.media_uploads import MediaUploadsMixin
from binu_server.services.messaging import MessagingMixin
from binu_server.services.poke import PokeMixin
from binu_server.services.policy_keys import PolicyKeysMixin
from binu_server.services.presence import PresenceMixin
from binu_server.services.profile import ProfileMixin
from binu_server.services.push import PushMixin
from binu_server.services.read_receipts import ReadReceiptsMixin
from binu_server.services.rooms import RoomsMixin


class ConnectionManager(
    FriendsMixin,
    DevicesKeysMixin,
    AuthMixin,
    RoomsMixin,
    MessagingMixin,
    PolicyKeysMixin,
    PresenceMixin,
    ProfileMixin,
    ConversationsMixin,
    GroupConversationsMixin,
    ReadReceiptsMixin,
    MediaUploadsMixin,
    PushMixin,
    PokeMixin,
):
    def __init__(self):
        self.user_conns = defaultdict(set)
        self.offline_dm = defaultdict(lambda: deque(maxlen=100))
        self.presence_friend_subs = defaultdict(set)
        # P2 보안 보강: 자석 분리(module_off) 한 사용자의 username 을 추적.
        # 그 사용자의 K_wrap 을 GET 요청해도 차단해서 상대가 자기 모듈로
        # 다시 unwrap → 과거 메시지 평문 복원 하는 흐름을 끊는다.
        # module_heartbeat 또는 비밀방 PUT 시 자동 해제.  default 는 "아직 한 번도
        # heartbeat 안 보낸 사용자도 OFF 로 간주하지 않음" — 보수적이려면
        # 'OFF 인 게 확인된 user' 만 set 에 넣는다.
        self.module_off_users: set[str] = set()
        # 지금 어느 방을 "보고 있는지" (username -> room_id 집합). room_active/
        # room_inactive 로 갱신되며, 동시 접속 게이트(copresence_required)의 근거다.
        #
        # 인메모리인 이유: presence 는 본질적으로 휘발성이고, 서버 재시작 시 비어 있는
        # 것이 fail-closed 다 — "아무도 방에 없다" 로 시작하니 wrap 이 차단된다.
        # 클라이언트는 방 진입/포그라운드 복귀마다 room_active 를 다시 보내므로
        # 곧바로 복구된다.
        self.active_rooms: defaultdict[str, set[str]] = defaultdict(set)
        # 사용자 모듈이 지금 붙어 있는지 (username -> True 붙음 / False 뗌). 친구 프로필의
        # "모듈 연결됨/해제됨" 배지의 **처음 값**이다 (2026-10-21). 앱은 붙이고 떼는 순간을
        # `/kauthor/relay` 의 author_online/author_offline 로 알리는데, 그 신호는 키를
        # 주고받은 상대에게만 가서 나머지 친구는 늘 "모름" 이었다. 없으면 모르는 것이다 —
        # 서버 재시작 · 옛 앱은 예전처럼 "모름" 으로 떨어진다.
        self.module_attached: dict[str, bool] = {}
        # 앱이 뒤에 있거나 꺼져 있어도 휴대폰 · PC 가 모듈을 확인하면 여기 남는다 (2026-12-11).
        # username -> {device_id: 이 시각(monotonic)까지 붙어 있다고 본다}. `POST /me/module-seen`.
        self.module_seen: dict[str, dict[str, float]] = {}
        # 1:1 읽음 커서의 마지막 시각 (받는 사람 -> (보낸 사람, 방 범위) -> 커서) (2026-10-27).
        # peer 축 무저장 릴레이의 유일한 예외다 — 받는 사람이 꺼져 있을 때 온 커서를 /ws 접속 때
        # 다시 준다(services/messaging.py `remember_peer_read_cursor` · `replay_peer_read_cursors`).
        # 다시 주는 것은 받겠다고 표시하고 붙은 새 앱에만이다(api/routers/ws.py).
        #
        # user_conns 와 같은 전제다: **uvicorn 단일 프로세스**. 워커가 여럿이면 기억한 워커와 받는
        # 사람이 붙은 워커가 달라 다시 주지 못한다(그때는 예전 무저장과 같다 — 더 나빠지지는 않는다).
        # DB 에 쓰지 않으므로 서버를 다시 켜면 빈다. 그것도 예전과 같다 — 앱은 상대 접속 알림 ·
        # req 재동기화로 따로 복구한다.
        self.peer_read_cursors: dict[str, OrderedDict] = {}
        # 위 기억을 마지막으로 전체 쓸어 낸 시각 — 한 시간에 한 번 수명 지난 것을 비운다
        # (services/messaging.py `sweep_peer_read_cursors`). None 이면 아직 안 쓸었다.
        self.peer_read_cursors_swept_at: datetime | None = None
        # '작성 중' (2026-10-30 · services/presence.py `relay_typing`). 저장하지 않는 신호라 기억도
        # 메모리뿐이다 — (보낸 사람, 비밀?, 방, 받는 사람 묶음 해시) 마지막 start 시각(너무 잦은 요청
        # 거르기 · 2026-10-31 키 확장)과 (보낸 사람, 받는 사람, 비밀?) 관계 게이트 결과(잠깐 캐시 —
        # 입력할 때마다 DB 를 묻지 않게). 게이트 세대는 관계가 바뀔 때마다 오른다
        # (`invalidate_typing_gate` · 2026-10-31) — 묻는 중이던 낡은 답을 기억하지 않게.
        self.typing_last_start: dict[tuple[str, bool, str, int], float] = {}
        self.typing_gate_cache: dict[tuple[str, str, bool], tuple[bool, float]] = {}
        self.typing_gate_epoch = 0
        self.lock = asyncio.Lock()


manager = ConnectionManager()
