"""Unit tests for the password-hashing abstraction (SECURITY.md C-1)."""

import pytest

from binu_server.security.passwords import (
    BcryptPasswordHasher,
    FakePasswordHasher,
    PasswordHasher,
)

HASHERS = [BcryptPasswordHasher(rounds=4), FakePasswordHasher()]  # rounds=4: 테스트 속도


@pytest.fixture(params=HASHERS, ids=["bcrypt", "fake"])
def hasher(request) -> PasswordHasher:
    return request.param


class TestContract:
    def test_satisfies_protocol(self, hasher):
        assert isinstance(hasher, PasswordHasher)

    def test_hash_is_not_plaintext(self, hasher):
        assert hasher.hash("hunter2") != "hunter2"

    def test_verify_accepts_correct_password(self, hasher):
        stored = hasher.hash("correct horse battery staple")
        assert hasher.verify("correct horse battery staple", stored) is True

    def test_verify_rejects_wrong_password(self, hasher):
        stored = hasher.hash("right")
        assert hasher.verify("wrong", stored) is False

    def test_verify_returns_false_not_raises_on_garbage_hash(self, hasher):
        assert hasher.verify("anything", "not-a-valid-hash") is False


class TestBcryptSpecifics:
    def test_distinct_salts_produce_distinct_hashes(self):
        h = BcryptPasswordHasher(rounds=4)
        assert h.hash("same") != h.hash("same")

    def test_rejects_overlong_password(self):
        h = BcryptPasswordHasher(rounds=4)
        with pytest.raises(ValueError):
            h.hash("a" * 73)

    def test_rejects_invalid_rounds(self):
        with pytest.raises(ValueError):
            BcryptPasswordHasher(rounds=3)
        with pytest.raises(ValueError):
            BcryptPasswordHasher(rounds=32)

    def test_empty_stored_hash_is_false(self):
        assert BcryptPasswordHasher(rounds=4).verify("pw", "") is False

    def test_empty_password_round_trips(self):
        h = BcryptPasswordHasher(rounds=4)
        assert h.verify("", h.hash("")) is True
        assert h.verify("nonempty", h.hash("")) is False

    def test_needs_rehash_for_plaintext_legacy(self):
        # 평문 레거시 값은 재해시 대상
        assert BcryptPasswordHasher(rounds=4).needs_rehash("plaintextpw") is True

    def test_no_rehash_for_matching_cost(self):
        h = BcryptPasswordHasher(rounds=4)
        assert h.needs_rehash(h.hash("pw")) is False

    def test_needs_rehash_for_different_cost(self):
        low = BcryptPasswordHasher(rounds=4)
        high = BcryptPasswordHasher(rounds=6)
        assert high.needs_rehash(low.hash("pw")) is True


class TestFakeSpecifics:
    def test_fake_does_not_verify_bcrypt_format(self):
        # Fake 와 bcrypt 해시는 상호 호환되지 않아야 한다(혼선 방지)
        bcrypt_hash = BcryptPasswordHasher(rounds=4).hash("pw")
        assert FakePasswordHasher().verify("pw", bcrypt_hash) is False
