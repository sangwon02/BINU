"""휴대폰 인증 코드 저장/검증 (회원가입·로그인·계정찾기 SMS 게이트).

왜: /auth/sms/request 가 발급한 인증번호를 /auth/sms/verify 가 확인하고, 통과한
번호를 /register 가 게이트로 쓴다. 세 핸들러가 같은 상태를 공유해야 하므로 모듈 전역
스토어(`store`)를 둔다.

현재는 **인메모리** 구현이다(Redis 는 추후). 단일 프로세스 PoC 전제이며, 재시작 시
미검증 코드는 사라진다(설계상 허용). 인터페이스를 좁게 유지해 Redis 백엔드로 쉽게
교체할 수 있게 한다.

정책:
  - 인증코드 6자리, 유효 CODE_TTL_SEC(기본 180초).
  - 검증 성공 후 VERIFIED_TTL_SEC(기본 600초) 안에 회원가입을 마쳐야 한다.
  - 같은 번호 재발송은 RESEND_COOLDOWN_SEC(기본 30초) 쿨다운.
  - 코드 오입력 MAX_ATTEMPTS(기본 5회) 초과 시 해당 코드 폐기.

purpose 스코프: 같은 번호라도 목적(가입/로그인/ID 찾기/비밀번호 찾기/휴대폰 로그인)별로
상태를 격리한다. 그러지 않으면 로그인용으로 받은 인증이 회원가입 게이트를 열어버린다.
내부 dict 키는 `(purpose, phone)` 튜플이고, 기존 호출부(회원가입 경로)가 그대로
동작하도록 모든 메서드의 기본값은 PURPOSE_REGISTER 다.

발송·실패 스로틀(2026-10-27): 휴대폰 번호 + 인증번호만으로 로그인·가입하는 경로
(`/auth/phone/*`)가 생기면서 인증번호가 **유일한** 로그인 수단이 됐다. 그런데 쿨다운은
코드 항목에서 읽고, 그 항목은 인증 성공·TOO_MANY 때 지워진다 — "5번 틀림 → 곧바로
재발송 → 또 5번" 이 무제한 추측이 된다. 그래서 (purpose, phone) 별 발송 시각·실패 시각을
코드 항목과 **따로** 둔다(코드가 지워져도 남는다).
  - 마지막 발송 시각: 쿨다운이 인증 성공·TOO_MANY 뒤에도 이어진다.
  - 최근 1시간 발송 수 상한 SMS_MAX_SENDS_PER_HOUR(기본 10회).
  - 최근 1시간 오입력 수 상한 SMS_MAX_FAILS_PER_HOUR(기본 5회) — 닿으면 검증 잠금.
기록은 issue()/verify() 가 모든 목적에 대해 한다.

구 목적 스로틀(2026-10-29): 가입·로그인·ID 찾기·비밀번호 찾기(구 앱 경로)도 같은 우회가
열려 있었다 — 쿨다운을 코드 항목에서 읽어 TOO_MANY 뒤에 0 이 되니 "5번 틀림 → 곧바로
재발송 → 또 5번" 이 끝없이 된다. 이제 구 엔드포인트도 위 스로틀을 묻는다.
  - 오입력 상한은 목적별 설정이다: 휴대폰 로그인은 SMS_MAX_FAILS_PER_HOUR(기본 5회 — 2026-10-29
    10회에서 구 목적과 같게 내렸다),
    구 목적은 SMS_LEGACY_MAX_FAILS_PER_HOUR(기본 5회) — 코드를 몇 번 새로 받든 1시간에
    5번까지만 맞혀 볼 수 있다(`_max_fails_per_hour`).
  - 구 목적은 잠긴 동안 verify() 가 코드를 보지 않고 VERIFY_TOO_MANY 를 돌려준다. 잠금을
    채운 그 오입력도 TOO_MANY 다. 구 앱이 이미 아는 429 'too many attempts' 그대로라
    라우터 문구가 바뀌지 않는다(휴대폰 로그인은 라우터가 'retry in {n}s' 를 따로 붙인다).
  - 쿨다운은 TOO_MANY 뒤에도 이어진다. 다만 구 목적은 **인증에 성공하면** 쿨다운을 푼다 —
    예전(코드 항목 쿨다운)과 같게 둬서, 로그인 직후 다른 기기에서 다시 로그인하는 사용자를
    30초 세우지 않는다. 휴대폰 로그인은 성공 뒤에도 이어진다(그대로).
  - 시간당 발송 상한 SMS_MAX_SENDS_PER_HOUR 는 모든 목적에 같다.
  - 인증에 성공하면 그 목적의 오입력 기록을 지운다 — 번호를 가진 사람이 확인됐으니 앞선
    오타로 다음 인증(다른 기기 로그인 등)이 잠기지 않게 한다. 발송 기록 · 휴대폰 로그인의
    쿨다운은 그대로다.
목적 격리는 그대로다 — 비밀번호 찾기가 잠겨도 로그인은 잠기지 않는다.
`seconds_until_resend`(코드 항목 쿨다운)는 더 이상 엔드포인트가 쓰지 않는다.
"""

import os
import re
import secrets
import threading
import time
from collections import deque
from dataclasses import dataclass, field

CODE_TTL_SEC = int(os.getenv("SMS_CODE_TTL_SEC", "180"))
VERIFIED_TTL_SEC = int(os.getenv("SMS_VERIFIED_TTL_SEC", "600"))
RESEND_COOLDOWN_SEC = int(os.getenv("SMS_RESEND_COOLDOWN_SEC", "30"))
MAX_ATTEMPTS = int(os.getenv("SMS_MAX_ATTEMPTS", "5"))
# 코드 항목과 별도로 남는 스로틀(상단 docstring). 0 이하로 두면 해당 상한을 끈다.
MAX_SENDS_PER_HOUR = int(os.getenv("SMS_MAX_SENDS_PER_HOUR", "10"))
MAX_FAILS_PER_HOUR = int(os.getenv("SMS_MAX_FAILS_PER_HOUR", "5"))
# 구 목적(가입·로그인·ID 찾기·비밀번호 찾기)의 시간당 오입력 상한. 휴대폰 로그인과 따로 둔다.
LEGACY_MAX_FAILS_PER_HOUR = int(os.getenv("SMS_LEGACY_MAX_FAILS_PER_HOUR", "5"))
THROTTLE_WINDOW_SEC = 3600
# 오래된 스로틀 기록을 훑어 지우는 최소 간격. 번호마다 항목이 영원히 쌓이지 않게 한다.
_THROTTLE_SWEEP_INTERVAL_SEC = 60

# 인증 목적(스코프). 목적이 다르면 같은 번호라도 상태를 공유하지 않는다.
PURPOSE_REGISTER = "register"
PURPOSE_LOGIN = "login"
PURPOSE_FIND_ID = "find_id"
PURPOSE_RESET_PASSWORD = "reset_password"
# 휴대폰 번호 + 인증번호 로그인·가입(2026-10-27, /auth/phone/*). 가입·로그인 목적과
# 따로 둔다 — 이 코드로 구 /register 게이트나 /login/verify 가 열리면 안 되고, 반대도 같다.
PURPOSE_PHONE_AUTH = "phone_auth"

# 검증 결과 코드 (라우터에서 상태코드로 매핑).
VERIFY_OK = "OK"
VERIFY_NO_CODE = "NO_CODE"
VERIFY_EXPIRED = "EXPIRED"
VERIFY_MISMATCH = "MISMATCH"
VERIFY_TOO_MANY = "TOO_MANY"


def _is_legacy(purpose: str) -> bool:
    """구 앱 경로의 목적(가입·로그인·ID 찾기·비밀번호 찾기)이면 True."""
    return purpose != PURPOSE_PHONE_AUTH


def _max_fails_per_hour(purpose: str) -> int:
    """목적별 시간당 오입력 상한(0 이하면 잠금 없음). 모듈 값을 호출 때 읽는다(테스트가 바꾼다)."""
    return LEGACY_MAX_FAILS_PER_HOUR if _is_legacy(purpose) else MAX_FAILS_PER_HOUR


def normalize_phone(raw: str) -> str:
    """숫자만 남기고 +82 국가코드를 0 으로 정규화. `+1` 로 시작하면 '+1…' 꼴로 남긴다.

    '+' 없이 1 로 시작하는 값은 예전처럼 숫자만 남아 형식 검사에서 걸린다(구 앱).
    """
    digits = "".join(ch for ch in (raw or "") if ch.isdigit())
    if (raw or "").strip().startswith("+1"):
        return f"+{digits}"
    if digits.startswith("82"):
        digits = "0" + digits[2:]
    return digits


def is_valid_kr_mobile(phone: str) -> bool:
    """한국 휴대폰 번호 형식(010/011/016/017/018/019)."""
    return bool(re.fullmatch(r"01[016789]\d{7,8}", phone))


def is_valid_us_phone(phone: str) -> bool:
    """+1 번호 형식(지역번호 · 국번은 2 부터). 캐나다도 같은 꼴이라 나라는 Twilio 설정이 거른다."""
    return bool(re.fullmatch(r"\+1[2-9][0-9]{2}[2-9][0-9]{6}", phone))


# 국제 표준(E.164) 휴대폰 번호 — `+` 다음 국가번호(0 으로 시작하지 않는다)부터 최대 15자리.
_E164 = re.compile(r"\+[1-9]\d{6,14}")


def normalize_contact_phone(raw: str) -> str | None:
    """연락처 맞추기에서 받는 번호 하나 → 찾을 꼴 (2026-12-22 · 해외 번호).

    - 한국 휴대폰은 지금처럼 ``010…`` (가입 번호가 그 꼴로 저장돼 있다 · `normalize_phone`).
    - 그 밖의 나라는 앱이 국제 표준 꼴(E.164, ``+14155552671``)로 보낸다 — 앱이 휴대폰 지역으로 국가번호를
      붙이고 휴대폰 번호만 골라 보낸다(`contact-sync.ts` · ``normalizeContactPhone``). 여기서는 꼴만 본다.
      ``+82`` 는 위의 한국 규칙으로 간다.
    - 어느 쪽도 아니면 None(버린다).

    미국 번호 가입(`is_valid_us_phone`)은 가입 번호를 같은 ``+1…`` 꼴로 저장하므로 그대로 찾아진다. 다른 나라
    가입이 열려도 E.164 꼴로 저장해야 찾아진다. 로그인 · 가입의 `normalize_phone` 은 건드리지 않는다.
    """
    text = (raw or "").strip()
    kr = normalize_phone(text)
    if is_valid_kr_mobile(kr):
        return kr
    if text.startswith("+") and not text.startswith("+82"):
        e164 = "+" + "".join(ch for ch in text if ch.isdigit())
        if _E164.fullmatch(e164):
            return e164
    return None


def generate_code() -> str:
    """추측 어려운 6자리 인증번호."""
    return f"{secrets.randbelow(1_000_000):06d}"


DEFAULT_REVIEW_PHONE = "01000000000"


def review_code_for(phone: str) -> str | None:
    """Google Play 검토용 번호면 고정 인증번호, 아니면 None (2026-11-23).

    검토자는 실제 문자를 받을 수 없어 로그인 · 가입을 끝내지 못한다(Play "로그인 세부정보
    누락"). 그래서 **한 번호에만** 문자를 보내지 않고 정해 둔 인증번호를 발급한다.

    - 번호: `BINU_REVIEW_PHONE` (기본 010-0000-0000). 실제 개통될 수 없는 번호를 쓴다.
    - 인증번호: `BINU_REVIEW_CODE` (숫자 6자리). **없으면 꺼져 있다** — 저장소에 코드를 두지 않고
      운영 `.env` 에만 넣는다. 형식이 틀리면 켜지지 않는다(fail-closed).

    발급만 바꾼다 — 쿨다운 · 시간당 상한 · 오입력 잠금 · 코드 유효시간은 다른 번호와 같다.
    번호와 인증번호를 아는 누구나 그 계정에 들어오므로 실제 대화가 없는 검토 전용 계정으로 쓴다.
    """
    code = (os.getenv("BINU_REVIEW_CODE") or "").strip()
    if not re.fullmatch(r"\d{6}", code):
        return None
    review_phone = normalize_phone(os.getenv("BINU_REVIEW_PHONE") or DEFAULT_REVIEW_PHONE)
    if not is_valid_kr_mobile(review_phone) or phone != review_phone:
        return None
    return code


def mask_phone(phone: str) -> str:
    """앞 3자리·뒤 4자리만 남기고 가운데를 '*' 로 가린다. 예: 01012345678 -> 010****5678.

    왜: 로그인 2단계 화면이 "어느 번호로 보내는지" 를 사용자에게 확인시켜야 하는데,
    전체 번호를 응답에 실으면 비밀번호만 아는 공격자에게 번호를 알려주는 꼴이 된다.
    """
    digits = phone or ""
    if len(digits) <= 7:
        # 가릴 자리가 남지 않는 짧은 값은 통째로 가린다(형식이 깨진 레거시 행 방어).
        return "*" * len(digits)
    return f"{digits[:3]}{'*' * (len(digits) - 7)}{digits[-4:]}"


@dataclass
class _CodeEntry:
    code: str
    expires_at: float
    last_sent_at: float
    attempts: int = 0


@dataclass
class _Throttle:
    """코드 항목이 지워져도 남는 (purpose, phone) 별 발송·오입력 기록."""

    last_sent_at: float = 0.0
    # 구 목적에서 마지막으로 보낸 코드가 인증에 성공했으면 True — 재발송 쿨다운을 푼다
    # (상단 docstring). 발송할 때 False 로 돌아간다. 휴대폰 로그인은 세우지 않는다.
    cooldown_released: bool = False
    # 최근 THROTTLE_WINDOW_SEC 안의 시각들(오래된 것부터). 접근할 때 창 밖을 걷어낸다.
    sends: deque[float] = field(default_factory=deque)
    fails: deque[float] = field(default_factory=deque)


class PhoneVerificationStore:
    def __init__(self, *, time_fn=time.time) -> None:
        # 키는 (purpose, phone) — 목적별로 코드·verified 상태를 격리한다.
        self._codes: dict[tuple[str, str], _CodeEntry] = {}
        self._verified: dict[tuple[str, str], float] = {}  # (purpose, phone) -> verified_until
        self._throttles: dict[tuple[str, str], _Throttle] = {}
        self._last_sweep = 0.0
        self._lock = threading.Lock()
        self._time = time_fn

    def seconds_until_resend(self, phone: str, *, purpose: str = PURPOSE_REGISTER) -> int:
        """코드 항목 기준 쿨다운 초(0 이면 즉시). 코드가 지워지면 0 이 된다.

        엔드포인트는 더 이상 쓰지 않는다 — TOO_MANY 로 코드가 지워지면 쿨다운도 사라져서
        `seconds_until_send` 로 바꿨다(상단 docstring).
        """
        with self._lock:
            entry = self._codes.get((purpose, phone))
            if not entry:
                return 0
            remaining = RESEND_COOLDOWN_SEC - (self._time() - entry.last_sent_at)
            return max(0, int(remaining + 0.999))

    def seconds_until_send(self, phone: str, *, purpose: str = PURPOSE_REGISTER) -> int:
        """다음 발송까지 기다려야 할 초(0 이면 즉시). 쿨다운과 시간당 발송 상한 중 긴 쪽.

        `seconds_until_resend` 와 달리 코드 항목이 아니라 스로틀 기록을 본다 — TOO_MANY 로
        코드가 지워져도 쿨다운이 이어진다. 인증 성공 뒤에는 휴대폰 로그인만 이어지고, 구
        목적은 풀린다(상단 docstring). 오입력 잠금은 따로 `seconds_until_unlocked` 로 묻는다.
        """
        now = self._time()
        with self._lock:
            throttle = self._throttles.get((purpose, phone))
            if throttle is None:
                return 0
            self._prune(throttle, now)
            wait = 0.0
            if not throttle.cooldown_released:
                wait = RESEND_COOLDOWN_SEC - (now - throttle.last_sent_at)
            if MAX_SENDS_PER_HOUR > 0 and len(throttle.sends) >= MAX_SENDS_PER_HOUR:
                # 창 안의 발송이 상한만큼 찼다 — 한 칸이 비려면 그만큼 오래된 발송이 창을
                # 벗어나야 한다.
                oldest = throttle.sends[len(throttle.sends) - MAX_SENDS_PER_HOUR]
                wait = max(wait, oldest + THROTTLE_WINDOW_SEC - now)
            return max(0, int(wait + 0.999))

    def is_verification_locked(self, phone: str, *, purpose: str = PURPOSE_REGISTER) -> bool:
        """최근 1시간 오입력이 목적별 상한에 닿았으면 True(검증 잠금).

        상한은 휴대폰 로그인 SMS_MAX_FAILS_PER_HOUR, 구 목적 SMS_LEGACY_MAX_FAILS_PER_HOUR.

        코드를 새로 받아도 풀리지 않는다 — 코드마다 MAX_ATTEMPTS 번씩 다시 주면 잠금이
        의미가 없다. 가장 오래된 오입력이 창을 벗어나면 저절로 풀린다.
        """
        return self.seconds_until_unlocked(phone, purpose=purpose) > 0

    def seconds_until_unlocked(self, phone: str, *, purpose: str = PURPOSE_REGISTER) -> int:
        """검증 잠금이 풀릴 때까지 남은 초(0 이면 잠기지 않음, 잠겼으면 1 이상).

        모든 발송 엔드포인트가 쓴다 — 잠긴 동안은 발송도 막는다(보내 봐야 맞는 코드도
        거절된다). 휴대폰 로그인은 앱에 "언제 다시 시도하라" 도 알려 준다.
        """
        now = self._time()
        with self._lock:
            throttle = self._throttles.get((purpose, phone))
            if throttle is None:
                return 0
            return self._unlock_wait(throttle, now, purpose)

    def issue(self, phone: str, code: str, *, purpose: str = PURPOSE_REGISTER) -> None:
        now = self._time()
        key = (purpose, phone)
        with self._lock:
            self._codes[key] = _CodeEntry(
                code=code, expires_at=now + CODE_TTL_SEC, last_sent_at=now
            )
            # 발송 기록은 코드 항목과 따로 남긴다(상단 docstring — 스로틀).
            self._sweep_throttles(now)
            throttle = self._throttles.setdefault(key, _Throttle())
            self._prune(throttle, now)
            throttle.last_sent_at = now
            throttle.cooldown_released = False
            throttle.sends.append(now)

    def verify(self, phone: str, code: str, *, purpose: str = PURPOSE_REGISTER) -> str:
        now = self._time()
        key = (purpose, phone)
        with self._lock:
            throttle = self._throttles.get(key)
            # 구 목적은 잠긴 동안 코드를 보지 않는다 — 맞는 코드도 받지 않아야 추측 횟수에 상한이
            # 생긴다. 구 앱이 아는 TOO_MANY('too many attempts')로 답한다. 휴대폰 로그인은
            # 라우터가 먼저 잠금을 보고 'retry in {n}s' 를 붙인다(여기는 그대로).
            if _is_legacy(purpose) and throttle and self._unlock_wait(throttle, now, purpose):
                return VERIFY_TOO_MANY
            entry = self._codes.get(key)
            if not entry:
                return VERIFY_NO_CODE
            if now > entry.expires_at:
                self._codes.pop(key, None)
                return VERIFY_EXPIRED
            if entry.attempts >= MAX_ATTEMPTS:
                self._codes.pop(key, None)
                return VERIFY_TOO_MANY
            # 바이트로 비교한다 — str 끼리면 비ASCII(전각 숫자 붙여넣기 등)에서 compare_digest
            # 가 TypeError 를 던져 500 이 난다. 이제는 그냥 오입력이다. surrogatepass 는 JSON
            # 의 짝 없는 서로게이트("\ud800")가 encode 에서 터지지 않게 한다.
            if not secrets.compare_digest(
                entry.code.encode(), code.encode("utf-8", "surrogatepass")
            ):
                entry.attempts += 1
                # 오입력은 코드가 폐기돼도 남는다 — 코드를 새로 받아 시도 횟수를 되살리는
                # 우회를 막는다(is_verification_locked).
                throttle = self._throttles.setdefault(key, _Throttle())
                self._prune(throttle, now)
                throttle.fails.append(now)
                if entry.attempts >= MAX_ATTEMPTS:
                    self._codes.pop(key, None)
                    return VERIFY_TOO_MANY
                if _is_legacy(purpose) and self._unlock_wait(throttle, now, purpose):
                    # 이번 오입력이 구 목적 상한을 채웠다 — 'code mismatch' 로 한 번 더 시도하게
                    # 두지 않고 그 자리에서 시도 초과를 알린다. 코드는 남긴다(잠금이 곧 풀리면
                    # 같은 코드로 이어 갈 수 있다).
                    return VERIFY_TOO_MANY
                return VERIFY_MISMATCH
            # 성공: 코드 폐기 + 해당 목적의 verified 마킹.
            self._codes.pop(key, None)
            self._verified[key] = now + VERIFIED_TTL_SEC
            if throttle is not None:
                # 번호를 가진 사람임이 증명됐다 — 그 전의 오입력은 지운다. 남겨 두면 성공 뒤
                # 다른 기기에서 다시 로그인하다 한 번만 틀려도 1시간 잠긴다(상한 5회).
                throttle.fails.clear()
                if _is_legacy(purpose):
                    # 구 목적은 성공하면 재발송 쿨다운도 푼다(상단 docstring — 예전 동작).
                    throttle.cooldown_released = True
            return VERIFY_OK

    def live_code(self, phone: str, *, purpose: str) -> str | None:
        """지금 확인을 받아 줄 수 있는 코드. 없거나 만료됐거나 잠겼으면 None(시도로 세지 않는다)."""
        now = self._time()
        key = (purpose, phone)
        with self._lock:
            entry = self._codes.get(key)
            throttle = self._throttles.get(key)
            if entry is None or now > entry.expires_at:
                return None
            if throttle is not None and self._unlock_wait(throttle, now, purpose):
                return None
            return entry.code

    def is_verified(self, phone: str, *, purpose: str = PURPOSE_REGISTER) -> bool:
        now = self._time()
        key = (purpose, phone)
        with self._lock:
            until = self._verified.get(key)
            if until is None:
                return False
            if now > until:
                self._verified.pop(key, None)
                return False
            return True

    def consume_verified(self, phone: str, *, purpose: str = PURPOSE_REGISTER) -> None:
        """해당 목적을 완료한 뒤 verified 상태 소비(1회용)."""
        with self._lock:
            self._verified.pop((purpose, phone), None)

    def reset(self) -> None:
        """테스트용 — 전체 초기화."""
        with self._lock:
            self._codes.clear()
            self._verified.clear()
            self._throttles.clear()
            self._last_sweep = 0.0

    def _unlock_wait(self, throttle: _Throttle, now: float, purpose: str) -> int:
        """검증 잠금이 풀릴 때까지 남은 초(0 이면 잠기지 않음). 호출자가 _lock 보유."""
        cap = _max_fails_per_hour(purpose)
        if cap <= 0:
            return 0
        self._prune(throttle, now)
        if len(throttle.fails) < cap:
            return 0
        # 창 안 오입력이 상한 아래로 내려가려면 그만큼 오래된 오입력이 창을 벗어나야
        # 한다(seconds_until_send 의 발송 상한과 같은 계산).
        oldest = throttle.fails[len(throttle.fails) - cap]
        return max(1, int(oldest + THROTTLE_WINDOW_SEC - now + 0.999))

    @staticmethod
    def _prune(throttle: _Throttle, now: float) -> None:
        # 호출자가 이미 _lock 을 잡고 있다. 창(THROTTLE_WINDOW_SEC)을 벗어난 기록을 걷어낸다.
        cutoff = now - THROTTLE_WINDOW_SEC
        while throttle.sends and throttle.sends[0] <= cutoff:
            throttle.sends.popleft()
        while throttle.fails and throttle.fails[0] <= cutoff:
            throttle.fails.popleft()

    def _sweep_throttles(self, now: float) -> None:
        """창 안 기록도 쿨다운도 남지 않은 항목을 지운다(호출자가 _lock 보유).

        한 번 문자를 받은 번호마다 항목이 영원히 쌓이지 않게 한다. 매번 전부 훑지 않도록
        _THROTTLE_SWEEP_INTERVAL_SEC 에 한 번만 돈다.
        """
        if now - self._last_sweep < _THROTTLE_SWEEP_INTERVAL_SEC:
            return
        self._last_sweep = now
        for key, throttle in list(self._throttles.items()):
            self._prune(throttle, now)
            if (
                not throttle.sends
                and not throttle.fails
                and now - throttle.last_sent_at >= RESEND_COOLDOWN_SEC
            ):
                del self._throttles[key]


# 모듈 전역 스토어(세 핸들러가 공유).
store = PhoneVerificationStore()
