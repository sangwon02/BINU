"""주변 찾기 임시 코드 (2026-10-30) — `services/nearby_codes.py` 의 순수 규칙.

아이폰은 광고에 username(13자)을 다 못 실어 짧은 코드(`~` + 7자 = 8바이트)를 알린다. 여기서는

1. 코드 모양 — `~` + 헷갈리는 글자를 뺀 소문자 · 숫자 7자(username 과 섞이지 않는다).
2. 수명 · 다시 주기 — 남은 시간이 넉넉하면 같은 코드, 아니면 새 코드. 옛 코드는 제 수명까지
   풀린다(2026-10-31 · 같은 계정의 다른 기기가 아직 알리고 있을 수 있다).
3. 풀기 — 살아 있는 코드만, 지난 · 모르는 코드는 뺀다 · 쌓이면 지난 것을 쓸어 낸다.

를 고정한다.
"""

from binu_server.services import nearby_codes as module
from binu_server.services.nearby_codes import (
    CODE_REUSE_MIN_LEFT_SEC,
    CODE_TTL_SEC,
    NearbyCodeStore,
    is_code,
)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_code_shape_never_collides_with_usernames():
    store = NearbyCodeStore()
    code, expires_in = store.issue("uuf1asjez3n2z")
    assert is_code(code)
    assert len(code.encode()) == 8  # 아이폰 Local Name 자리
    assert code.startswith("~")
    assert expires_in == CODE_TTL_SEC
    for bad in ("uuf1asjez3n2z", "~short", "~abcdefgh", "~ABCDEFG", "~abcd0fg", 7, None):
        assert not is_code(bad)


def test_same_code_while_plenty_of_life_then_a_fresh_one():
    clock = Clock()
    store = NearbyCodeStore(clock=clock)
    first, _ = store.issue("alice")
    clock.now += CODE_TTL_SEC - CODE_REUSE_MIN_LEFT_SEC - 1
    again, left = store.issue("alice")
    assert again == first
    assert left == CODE_REUSE_MIN_LEFT_SEC + 1
    clock.now += 2
    fresh, left = store.issue("alice")
    assert fresh != first
    assert left == CODE_TTL_SEC
    # 새 코드를 받아도 옛 코드는 제 수명까지 풀린다 (2026-10-31) — 같은 계정의 첫 기기가 아직 옛
    # 코드를 알리고 있다. 다시 물으면 새 코드다.
    assert store.lookup([first, fresh]) == {first: "alice", fresh: "alice"}
    assert store.issue("alice")[0] == fresh
    clock.now += CODE_REUSE_MIN_LEFT_SEC
    assert store.lookup([first, fresh]) == {fresh: "alice"}


def test_reissued_old_code_is_swept_without_dropping_the_current_one(monkeypatch):
    """옛 코드는 지난 뒤 쓸려 나가고, 지금 코드 · 사람 → 코드 짝은 남는다 (2026-10-31)."""
    monkeypatch.setattr(module, "SWEEP_AT", 2)
    clock = Clock()
    seq = iter(["aaaaaaa", "bbbbbbb", "ccccccc"])
    store = NearbyCodeStore(clock=clock, token=lambda: next(seq))
    store.issue("alice")  # ~aaaaaaa
    clock.now += CODE_TTL_SEC - CODE_REUSE_MIN_LEFT_SEC + 1
    assert store.issue("alice")[0] == "~bbbbbbb"
    clock.now += CODE_REUSE_MIN_LEFT_SEC  # ~aaaaaaa 지남
    store.issue("bob")  # 쓸기
    assert set(store._by_code) == {"~bbbbbbb", "~ccccccc"}
    assert store._by_user == {"alice": "~bbbbbbb", "bob": "~ccccccc"}


def test_lookup_returns_only_live_known_codes():
    clock = Clock()
    store = NearbyCodeStore(clock=clock)
    a, _ = store.issue("alice")
    b, _ = store.issue("bob")
    assert store.lookup([a, b, "~zzzzzzz"]) == {a: "alice", b: "bob"}
    clock.now += CODE_TTL_SEC
    assert store.lookup([a, b]) == {}


def test_sweeps_expired_codes_when_memory_fills(monkeypatch):
    monkeypatch.setattr(module, "SWEEP_AT", 3)
    clock = Clock()
    seq = iter(["aaaaaaa", "bbbbbbb", "ccccccc", "ddddddd"])
    store = NearbyCodeStore(clock=clock, token=lambda: next(seq))
    store.issue("u1")
    store.issue("u2")
    store.issue("u3")
    clock.now += CODE_TTL_SEC + 1
    store.issue("u4")
    assert store._by_code == {"~ddddddd": ("u4", clock.now + CODE_TTL_SEC)}
    assert store._by_user == {"u4": "~ddddddd"}


def test_retries_on_collision():
    seq = iter(["aaaaaaa", "aaaaaaa", "bbbbbbb"])
    store = NearbyCodeStore(token=lambda: next(seq))
    assert store.issue("u1")[0] == "~aaaaaaa"
    assert store.issue("u2")[0] == "~bbbbbbb"
