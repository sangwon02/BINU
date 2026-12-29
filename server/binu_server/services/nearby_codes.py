"""주변 친구 찾기 임시 코드 (2026-10-30) — `POST /nearby/code` · `POST /nearby/resolve`.

아이폰은 블루투스 광고에 Local Name 을 약 8바이트밖에 못 싣는다(128비트 서비스 UUID 가 자리를 먹는다).
실제 username 은 13자(`'u' + 12자`)라 잘린 이름이 나가고, 받는 쪽은 그 이름으로 사람을 못 찾았다 —
아이폰 사용자가 주변 찾기에서 아무에게도 보이지 않았다. 그래서 아이폰은 username 대신 서버가 주는
**짧은 임시 코드**(`~` + 7자 = 8바이트)를 알리고, 받는 쪽은 서버에 물어 누구인지 안다
(app-rn `modules/binu-nearby/README.md` 에 원래 계획돼 있던 방식). username 이 근처에 그대로 흐르지
않아 같은 사람을 계속 따라가기(추적)도 어려워진다.

- 코드는 `~` + 헷갈리는 글자(0 · 1 · i · l · o)를 뺀 소문자 · 숫자 7자 — username 에는 `~` 가 없어
  둘이 섞이지 않는다.
- 수명 {@link CODE_TTL_SEC}. 남은 시간이 넉넉하면 같은 코드를 다시 준다(앱은 Find 화면을 여는 동안
  1분 남짓마다 다시 묻는다 — 2026-10-31).
- 새 코드를 줘도 옛 코드는 제 수명까지 풀린다 (2026-10-31). 예전에는 바로 지워서, 같은 사람의 두 번째
  기기가 Find 를 열면 첫 기기가 알리던 코드가 그 기기의 다음 갱신(최대 1분 남짓)까지 안 풀렸다.
- 저장하지 않는다 — 메모리뿐이고 서버를 다시 켜면 비운다(앱은 다음에 새 코드를 받는다). 전제는
  `user_conns` 와 같은 uvicorn 단일 프로세스다.
- 풀어 줄 때 나를 차단한 사람 · 자기 자신 · 지난 코드는 빼고 준다(라우터). 내가 차단한 사람은
  준다 — 안드로이드가 알리는 username 처럼 레이더에 "차단됨" 으로 선다(2026-10-31).
"""

from __future__ import annotations

import secrets
import time
from collections.abc import Callable, Iterable

# 코드 수명 — Find 화면을 몇 분 열어 두는 정도. 앱은 이보다 짧게(8분) 새로 받는다.
CODE_TTL_SEC = 10 * 60
# 남은 시간이 이만큼 넘으면 새로 만들지 않고 같은 코드를 준다(광고를 자주 갈지 않게).
CODE_REUSE_MIN_LEFT_SEC = 3 * 60
CODE_PREFIX = "~"
CODE_BODY_LEN = 7
# 헷갈리는 글자(0 · 1 · i · l · o)를 뺀 소문자 · 숫자 31자 → 31^7 ≈ 275억.
CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"
# 한 번에 풀 수 있는 코드 수 — 레이더 자리(8)보다 넉넉히.
MAX_RESOLVE = 30
# 기억이 이만큼 쌓이면 지난 것을 한 번 쓸어 낸다.
SWEEP_AT = 10_000


def is_code(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) == len(CODE_PREFIX) + CODE_BODY_LEN
        and value.startswith(CODE_PREFIX)
        and all(c in CODE_ALPHABET for c in value[len(CODE_PREFIX) :])
    )


class NearbyCodeStore:
    """username ↔ 임시 코드 — 메모리 전용. `clock` · `token` 은 테스트가 갈아 끼운다."""

    def __init__(
        self,
        clock: Callable[[], float] = time.monotonic,
        token: Callable[[], str] | None = None,
    ) -> None:
        self._clock = clock
        self._token = token or (
            lambda: "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_BODY_LEN))
        )
        self._by_code: dict[str, tuple[str, float]] = {}
        self._by_user: dict[str, str] = {}

    def issue(self, username: str) -> tuple[str, int]:
        """그 사람의 코드와 남은 초. 남은 시간이 넉넉하면 같은 코드를 준다.

        새 코드를 줄 때 옛 코드는 `_by_code` 에 남겨 제 수명까지 풀리게 한다 — 같은 계정의 다른
        기기가 아직 그 코드를 알리고 있을 수 있다(남은 시간은 길어야 `CODE_REUSE_MIN_LEFT_SEC`).
        지난 뒤에는 `_sweep` 이 지운다.
        """
        now = self._clock()
        current = self._by_user.get(username)
        if current is not None:
            entry = self._by_code.get(current)
            if entry is not None and entry[1] - now > CODE_REUSE_MIN_LEFT_SEC:
                return current, int(entry[1] - now)
        if len(self._by_code) >= SWEEP_AT:
            self._sweep(now)
        code = CODE_PREFIX + self._token()
        while code in self._by_code:  # 거의 없지만 겹치면 다시 뽑는다.
            code = CODE_PREFIX + self._token()
        expires = now + CODE_TTL_SEC
        self._by_code[code] = (username, expires)
        self._by_user[username] = code
        return code, CODE_TTL_SEC

    def lookup(self, codes: Iterable[str]) -> dict[str, str]:
        """살아 있는 코드 → username. 모르는 · 지난 코드는 뺀다."""
        now = self._clock()
        out: dict[str, str] = {}
        for code in codes:
            entry = self._by_code.get(code)
            if entry is not None and entry[1] > now:
                out[code] = entry[0]
        return out

    def _sweep(self, now: float) -> None:
        gone = [code for code, (_, expires) in self._by_code.items() if expires <= now]
        for code in gone:
            username, _ = self._by_code.pop(code)
            if self._by_user.get(username) == code:
                del self._by_user[username]


# 서버 전역 하나 — 라우터가 쓴다.
nearby_codes = NearbyCodeStore()
