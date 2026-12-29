"""로그인 2단계·비밀번호 재설정·휴대폰 가입용 불투명 티켓 스토어.

왜: 로그인이 "자격 확인 → 전화번호 인증 → 토큰" 2단계로 나뉘면서, 1단계를 통과했다는
사실을 2단계까지 들고 가야 한다. 이때 username/phone 을 클라이언트가 다시 보내게 하면
1단계를 건너뛰고 남의 번호로 인증을 시도할 수 있다. 그래서 서버가 랜덤 토큰을 발급하고
실제 payload(누구의 어느 번호인지)는 서버 메모리에만 둔다 — 클라이언트에겐 의미 없는
문자열이다.

phone_verification.store 와 같은 이유로 **인메모리**다(단일 프로세스 PoC 전제). 재시작
시 진행 중이던 로그인은 1단계부터 다시 하면 된다. TTL 을 짧게(기본 5분) 잡아 유출된
티켓의 수명을 제한한다.

토큰 비교는 dict 조회라 타이밍 공격 표면이 없고, 만료 항목은 접근 시 lazy 로 지운다
(백그라운드 청소 스레드를 두지 않기 위해).

휴대폰 가입 티켓(2026-10-27): `/auth/phone/verify` 가 계정 없는 번호의 인증을 마치면
"이 번호는 방금 인증됐다" 를 `/auth/phone/signup` 까지 들고 가야 한다. 가입 요청에서
번호를 다시 받으면 인증 없이 남의 번호로 가입할 수 있으므로 같은 방식(서버 메모리
payload)을 쓴다.
가입 화면에서 이름·약관을 채우는 시간이 있어 TTL 은 인증 후 가입 유효시간
(SMS_VERIFIED_TTL_SEC 기본 600초)과 맞춘다.
"""

import os
import secrets
import threading
import time
from dataclasses import dataclass

LOGIN_TICKET_TTL_SEC = int(os.getenv("LOGIN_TICKET_TTL_SEC", "300"))
RESET_TICKET_TTL_SEC = int(os.getenv("RESET_TICKET_TTL_SEC", "300"))
SIGNUP_TICKET_TTL_SEC = int(os.getenv("SIGNUP_TICKET_TTL_SEC", "600"))


@dataclass
class _TicketEntry:
    payload: dict
    expires_at: float


class TicketStore:
    def __init__(self, *, time_fn=time.time) -> None:
        self._tickets: dict[str, _TicketEntry] = {}
        self._lock = threading.Lock()
        self._time = time_fn

    def issue(self, payload: dict, ttl_sec: int) -> str:
        """32바이트 URL-safe 랜덤 토큰 발급(secrets.token_urlsafe(32))."""
        token = secrets.token_urlsafe(32)
        with self._lock:
            self._tickets[token] = _TicketEntry(
                payload=dict(payload), expires_at=self._time() + ttl_sec
            )
        return token

    def peek(self, token: str) -> dict | None:
        """만료됐거나 없으면 None. 소비하지 않는다(인증번호 재발송이 가능해야 한다)."""
        with self._lock:
            return self._take(token, consume=False)

    def consume(self, token: str) -> dict | None:
        """조회 후 삭제(1회용). 만료/없음이면 None."""
        with self._lock:
            return self._take(token, consume=True)

    def _take(self, token: str, *, consume: bool) -> dict | None:
        # 호출자가 이미 _lock 을 잡고 있다(재진입 금지).
        entry = self._tickets.get(token)
        if entry is None:
            return None
        if self._time() > entry.expires_at:
            self._tickets.pop(token, None)  # 만료 항목 lazy 삭제
            return None
        if consume:
            self._tickets.pop(token, None)
        # 호출자가 payload 를 건드려도 스토어가 오염되지 않도록 복사본을 준다.
        return dict(entry.payload)

    def reset(self) -> None:
        """테스트용 — 전체 초기화."""
        with self._lock:
            self._tickets.clear()


# 모듈 전역 스토어 — 용도별로 분리해 로그인 티켓이 비밀번호 재설정에 쓰이지 못하게 한다.
login_tickets = TicketStore()
reset_tickets = TicketStore()
# 휴대폰 가입 티켓 — payload 는 {"phone"}. 로그인·재설정 티켓으로는 가입할 수 없다.
signup_tickets = TicketStore()
