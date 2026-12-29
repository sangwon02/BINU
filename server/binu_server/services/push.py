"""FCM 원격 푸시 발송기 + 오프라인 수신자 팬아웃 (Issue #34).

왜 firebase-admin 을 안 쓰는가: FCM HTTP v1 은 "서비스계정 JWT → OAuth2 access token
→ Bearer 로 messages:send" 가 전부다. 서명에 필요한 RS256 은 이미 있는 `pyjwt`
(+ python-jose 가 끌고 오는 cryptography)로 되고, HTTP 는 `sms.py` 가 쓰는 stdlib
`urllib` 로 된다. firebase-admin 은 동기 blocking SDK 라 어차피 스레드로 감싸야 하고,
의존성만 무겁게 늘린다.

구조는 `services/sms.py` 의 `SmsSender` 를 그대로 따른다:
  - 생성자 kwargs 가 `os.getenv` 기본값 → 테스트에서 주입 가능
  - `PUSH_MODE=mock|live` 게이트. mock 이면 로깅만 하고 실제 전송 안 함
  - blocking 전송 → 호출측에서 `asyncio.to_thread` 로 감싼다

⚠️ 비밀채팅은 절대 푸시하지 않는다. 서버는 비밀방 평문을 볼 수 없고(암호문만 보관),
   보안 체크리스트 P0/P1 이 notification body/extras 의 plaintext 를 금지한다.
   `push_new_message_to_offline_members` 가 `conversation_type == "secret"` 을
   fail-closed 로 걸러낸다.
"""

import asyncio
import json
import logging
import os
import time
import urllib.error
import urllib.parse
import urllib.request

import jwt
from dotenv import load_dotenv
from sqlalchemy import and_, delete, select, update

from binu_server.db.models import LiveActivityToken, PushToken, Room, RoomMember, User, now_utc
from binu_server.db.session import get_db
from binu_server.schemas.push import PUSH_LANGUAGES, PUSH_NOTIFY_SOUNDS

load_dotenv()

logger = logging.getLogger(__name__)

GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token"
FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
_HTTP_TIMEOUT_SEC = 10
# access token 은 1시간짜리. 만료 60초 전에 미리 갱신한다.
_TOKEN_REFRESH_MARGIN_SEC = 60
# 알림 본문에 싣는 일반채팅 미리보기 길이 상한.
_BODY_PREVIEW_LIMIT = 120

MEDIA_ONLY_BODY = "미디어를 보냈습니다"

# 앱(app-rn)의 `NORMAL_MESSAGE_CHANNEL_ID` 와 동일해야 한다. 앱이
# setNotificationChannelAsync 로 만들어 둔 채널로 원격 푸시를 라우팅한다.
ANDROID_NORMAL_MESSAGE_CHANNEL_ID = "binu_normal_messages"


# 알림음 (2026-10-30) — 앱 설정에서 고른 8비트 '뿅뿅' 1번 ~ 6번(`PUSH_NOTIFY_SOUNDS`). 등록 때 보낸
# 번호(`PushToken.notify_sound`)로 기기마다 고른다:
# - 아이폰: 앱 번들의 `binu_sound_<번호>.wav` 를 울린다(파일이 없으면 기본음).
# - 안드로이드: 그 소리로 만든 채널 `binu_normal_messages_<번호>` 로 보낸다 — 채널 소리는 만든 뒤 바꿀
#   수 없어 번호마다 채널이 따로다.
# 둘 다 앱(app-rn `appSoundFile` · `normalMessageChannelId`)과 같은 문자열이어야 한다. 번호를 보내지
# 않는 옛 앱은 위 예전 채널 · 기본음 그대로다.
def _sound_id(notify_sound: str | None) -> str | None:
    return notify_sound if notify_sound in PUSH_NOTIFY_SOUNDS else None


def _sound_file_stem(notify_sound: str | None) -> str | None:
    sound = _sound_id(notify_sound)
    return f"binu_sound_{sound}" if sound else None


def ios_alert_sound(notify_sound: str | None) -> str:
    """아이폰 알림 소리 — 번호를 등록한 기기면 그 소리 파일, 아니면 기본음."""
    stem = _sound_file_stem(notify_sound)
    return f"{stem}.wav" if stem else "default"


def android_channel_id(notify_sound: str | None) -> str:
    """안드로이드 알림 채널 — 번호를 등록한 기기면 그 소리의 채널, 아니면 예전 채널."""
    sound = _sound_id(notify_sound)
    return (
        f"{ANDROID_NORMAL_MESSAGE_CHANNEL_ID}_{sound}"
        if sound
        else ANDROID_NORMAL_MESSAGE_CHANNEL_ID
    )


# 알림 문구 언어 (2026-10-24) — 토큰 행(`PushToken.language`)마다 고른다. 앱이 설정에서
# 영어를 골랐으면 "en" 이 온다. 그 밖(NULL · "ko" · 모르는 값)은 전부 한국어 — 언어를
# 보내지 않는 옛 앱은 예전 문구 그대로 받는다.
def _is_english(language: str | None) -> bool:
    return language == "en"


def message_body(language: str | None = None) -> str:
    """일반채팅 알림 본문 — 항상 content-free 고정 문구 (서버엔 평문이 없다)."""
    return "New message" if _is_english(language) else "새 메시지"


def friend_request_copy(
    requester_label: str, language: str | None = None, *, follow_state: str = "pending"
) -> tuple[str, str]:
    """친구 요청 알림의 (제목, 본문).

    공개 계정에 바로 추가된 경우(`follow_state="following"`, 2026-10-27)는 "추가했어요" 문구다 —
    승인할 요청이 아니다. 알림 토큰에는 앱 버전이 없어 옛 앱도 같은 문구를 받는데, 옛 앱의 받은
    요청 화면에도 그 사람이 뜨니(수락 = 맞추가) 어느 쪽에서 읽어도 맞는 말이다.
    """
    if follow_state == "following":
        if _is_english(language):
            return "New Contact", f"{requester_label} added you"
        return "새 친구", f"{requester_label}님이 회원님을 추가했어요"
    if _is_english(language):
        return "Contact Request", f"{requester_label} sent you a contact request"
    return "친구 요청", f"{requester_label}님이 친구 요청을 보냈어요"


def public_image_url(path: str | None) -> str | None:
    """프사 주소(`/static/profiles/…`) → 기기가 직접 받을 https 주소 (2026-11-06).

    알림은 앱 코드 밖(iOS 알림 확장 · 안드로이드 시스템)에서 그려져 서버 주소를 모른다. 그래서
    `BINU_PUBLIC_BASE_URL` 로 완성해서 싣는다. 값이 없거나 https 가 아니면 프사 없이 보낸다 —
    예전 알림과 같다.
    """
    if not path:
        return None
    if path.startswith("https://"):
        return path
    base = os.getenv("BINU_PUBLIC_BASE_URL", "").strip().rstrip("/")
    if not base.startswith("https://") or path.startswith("http://"):
        return None
    return f"{base}{path if path.startswith('/') else '/' + path}"


class PushSendError(RuntimeError):
    """FCM 발송 실패. 푸시는 best-effort 라 호출측에서 로깅 후 삼킨다."""


class PushTokenUnregistered(PushSendError):
    """FCM 이 **이 토큰을** 영구 거부 — 해당 행을 지워야 한다."""


def _fcm_error_code(detail: str) -> tuple[str, str]:
    """FCM v1 에러 본문 → (errorCode, message). 못 읽으면 빈 문자열."""
    try:
        error = json.loads(detail).get("error") or {}
    except (ValueError, AttributeError):
        return "", ""
    message = str(error.get("message") or "")
    for item in error.get("details") or ():
        if isinstance(item, dict) and item.get("errorCode"):
            return str(item["errorCode"]), message
    return str(error.get("status") or ""), message


def is_dead_token_error(http_status: int, detail: str) -> bool:
    """이 실패가 "토큰이 죽었다" 인지 — 맞을 때만 토큰 행을 지운다 (2026-10-20).

    예전에는 400 이면 무조건 지웠다. 그런데 400 INVALID_ARGUMENT 는 **우리 요청이
    잘못됐을 때도** 온다 (payload 필드 하나만 틀려도). 그러면 알림을 보낸 사람마다
    토큰이 하나씩 지워져, 앱을 다시 열어 등록하기 전까지 그 사람에게는 알림이 영영
    가지 않는다 — 원인도 로그 한 줄로만 남는다.

    - 404 / UNREGISTERED: 앱 삭제 · 토큰 폐기
    - SENDER_ID_MISMATCH: 다른 Firebase 프로젝트로 빌드된 앱의 토큰
    - 400 INVALID_ARGUMENT 중 **토큰 자체**가 형식이 틀렸다는 것
    인증 실패(THIRD_PARTY_AUTH_ERROR · APNs 키 문제)나 쿼터 초과는 토큰 잘못이 아니다.
    """
    code, message = _fcm_error_code(detail)
    if http_status == 404 or code in ("UNREGISTERED", "SENDER_ID_MISMATCH"):
        return True
    return code == "INVALID_ARGUMENT" and "registration token" in message.lower()


def _load_service_account() -> dict | None:
    """서비스계정 JSON 을 환경변수(raw) 또는 파일경로에서 읽는다. 없으면 None."""
    raw = os.getenv("FIREBASE_SERVICE_ACCOUNT_JSON", "").strip()
    if raw:
        return json.loads(raw)
    path = os.getenv("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as fp:
            return json.load(fp)
    return None


def preview_body(text: str | None, *, has_media: bool, language: str | None = None) -> str:
    """Signal 급 · content-free 강제 (Phase 0 · 2026-08-02).

    서버가 · 평문 · 봉투 · 열지 못하는 아키텍처로 · 이행하는 · 과정에서 · 알림 본문에
    · 평문 · 미리보기 · 노출을 · 원천 봉쇄. 모든 push · 본문 · "새 메시지" 고정.
    text · has_media · 인자는 · 호환성 · 유지 위해 · 남겨두나 · 무시.
    `language` 가 "en" 이면 "New message" (2026-10-24).
    """
    return message_body(language)


class FcmSender:
    """PUSH_MODE 에 따라 실제 발송하거나(mock 이면) 로깅만 한다."""

    def __init__(
        self,
        *,
        mode: str | None = None,
        service_account: dict | None = None,
    ) -> None:
        self.mode = (mode if mode is not None else os.getenv("PUSH_MODE", "mock")).lower()
        self._sa = service_account if service_account is not None else _load_service_account()
        self._access_token: str | None = None
        self._access_token_exp: float = 0.0

    @property
    def is_live(self) -> bool:
        return self.mode == "live"

    @property
    def project_id(self) -> str:
        return (self._sa or {}).get("project_id", "")

    def _mint_access_token(self) -> str:
        """서비스계정 JWT(RS256) → Google OAuth2 access token. 만료 전까지 캐시."""
        now = time.time()
        if self._access_token and now < self._access_token_exp - _TOKEN_REFRESH_MARGIN_SEC:
            return self._access_token
        if not self._sa:
            raise PushSendError("Firebase service account not configured")

        issued = int(now)
        assertion = jwt.encode(
            {
                "iss": self._sa["client_email"],
                "scope": FCM_SCOPE,
                "aud": GOOGLE_TOKEN_URI,
                "iat": issued,
                "exp": issued + 3600,
            },
            self._sa["private_key"],
            algorithm="RS256",
        )
        body = urllib.parse.urlencode(
            {
                "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                "assertion": assertion,
            }
        ).encode()
        request = urllib.request.Request(
            GOOGLE_TOKEN_URI,
            data=body,
            method="POST",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        try:
            with urllib.request.urlopen(request, timeout=_HTTP_TIMEOUT_SEC) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise PushSendError(f"Google OAuth HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise PushSendError(f"Google OAuth request failed: {exc.reason}") from exc

        self._access_token = payload["access_token"]
        self._access_token_exp = now + float(payload.get("expires_in", 3600))
        return self._access_token

    def send(
        self,
        token: str,
        *,
        title: str,
        body: str,
        data: dict[str, str],
        badge: int | None = None,
        notify_sound: str | None = None,
        image: str | None = None,
    ) -> None:
        """단건 발송(blocking). async 호출측은 `asyncio.to_thread` 로 감싼다.

        `image` — 보낸 사람 프사의 https 주소(`public_image_url`). 안드로이드는 알림 이미지로
        시스템이 그리고, 아이폰은 data 의 `senderImage` 를 알림 확장이 받아 그린다.

        `badge` — 아이폰 앱 아이콘 숫자. None 이면 싣지 않는다(아이콘이 그대로).
        안드로이드는 싣지 않는다: 런처가 **알림 개수**로 숫자 · 점을 그리고,
        `notification_count` 는 "이 알림 하나가 몇 건인가" 라 합계를 넣으면 런처가
        알림마다 더해 부풀린다.

        `notify_sound` — 그 토큰 행의 `PushToken.notify_sound`(알림음 번호). 번호면 그 소리
        (아이폰 `aps.sound` · 안드로이드 그 소리의 채널). 그 밖은 예전 그대로.
        """
        if not self.is_live:
            logger.info(
                "PUSH(mock) → token=%s title=%s data=%s badge=%s",
                _mask_token(token),
                title,
                data,
                badge,
            )
            return
        if not self._sa:
            raise PushSendError("Firebase service account not configured")

        # mutable-content — 아이폰 알림 서비스 확장(app-rn/targets/notification-service)이 이 알림을
        # 받아 홈 위젯 편지 수를 올린다(앱이 꺼져 있어도). 알림 내용은 바꾸지 않는다. 확장이 없는 이전
        # 앱 · 안드로이드는 이 값을 무시한다.
        aps: dict[str, object] = {"sound": ios_alert_sound(notify_sound), "mutable-content": 1}
        android_notification: dict[str, str] = {"channel_id": android_channel_id(notify_sound)}
        stem = _sound_file_stem(notify_sound)
        if stem:
            # 채널이 없는 안드로이드 7 이하만 이 값을 본다(그 위는 채널 소리). res/raw 이름이라
            # 확장자를 뺀다.
            android_notification["sound"] = stem
        if image:
            android_notification["image"] = image
            data = {**data, "senderImage": image}
        if badge is not None:
            aps["badge"] = badge
        message = {
            "message": {
                "token": token,
                "notification": {"title": title, "body": body},
                # data 값은 FCM 규격상 전부 문자열이어야 한다.
                "data": {k: str(v) for k, v in data.items()},
                "android": {
                    "priority": "high",
                    # channel_id 를 빼면 앱이 죽어 있을 때 뜨는 알림이 안드로이드 기본
                    # 채널("Miscellaneous")로 떨어진다 — 앱이 로컬 알림용으로 만든
                    # 채널과 달라져서, 사용자가 "채팅 알림" 만 따로 끌 수 없게 된다.
                    # 앱의 NORMAL_MESSAGE_CHANNEL_ID 와 반드시 같은 문자열이어야 한다.
                    "notification": android_notification,
                },
                # 아이폰은 sound 를 지정하지 않으면 소리 · 진동 없이 조용히 쌓인다
                # (2026-10-20 제보). 안드로이드는 채널 설정이 소리를 정한다.
                "apns": {"payload": {"aps": aps}},
            }
        }
        self._post(message)

    def send_badge_only(self, token: str, *, badge: int) -> None:
        """아이폰 아이콘 숫자만 바꾸는 조용한 푸시 — 편지를 Live Activity 로 알렸을 때 쓴다.

        배너 · 소리 없이 숫자만 바뀐다. Live Activity 페이로드에는 badge 를 실을 수 없다.
        """
        if not self.is_live:
            logger.info("PUSH(mock) badge-only → token=%s badge=%s", _mask_token(token), badge)
            return
        self._post(
            {
                "message": {
                    "token": token,
                    "apns": {
                        "headers": {"apns-push-type": "alert", "apns-priority": "5"},
                        "payload": {"aps": {"badge": badge}},
                    },
                }
            }
        )

    def _post(self, message: dict) -> None:
        """messages:send 한 건 — 실패 분류는 ``send`` 와 같다."""
        if not self._sa:
            raise PushSendError("Firebase service account not configured")
        request = urllib.request.Request(
            f"https://fcm.googleapis.com/v1/projects/{self.project_id}/messages:send",
            data=json.dumps(message).encode(),
            method="POST",
            headers={
                "Authorization": f"Bearer {self._mint_access_token()}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=_HTTP_TIMEOUT_SEC) as resp:
                resp.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")
            if is_dead_token_error(exc.code, detail):
                raise PushTokenUnregistered(f"FCM HTTP {exc.code}: {detail[:300]}") from exc
            raise PushSendError(f"FCM HTTP {exc.code}: {detail[:300]}") from exc
        except urllib.error.URLError as exc:
            raise PushSendError(f"FCM request failed: {exc.reason}") from exc
        except OSError as exc:
            raise PushSendError(f"FCM request failed: {exc}") from exc


def _mask_token(token: str) -> str:
    return f"{token[:6]}…{token[-4:]}" if len(token) > 12 else "…"


# 모듈 전역 — sms.py 와 달리 라우터가 아니라 Mixin 이 쓰므로 여기 둔다.
# 테스트는 `monkeypatch.setattr(push, "fcm_sender", FcmSender(mode="mock"))` 로 갈아끼운다.
fcm_sender = FcmSender()


class PushMixin:
    """ConnectionManager 에 붙는 푸시 팬아웃. self.user_conns / self.lock 은 상속으로 해결."""

    async def register_push_token(
        self,
        username: str,
        *,
        token: str,
        platform: str,
        device_id: str,
        language: str | None = None,
        notify_sound: str | None = None,
    ) -> dict:
        """(username × device_id) upsert. 같은 기기의 토큰 로테이션을 제자리에서 갱신.

        `language` — 알림 문구 언어 (2026-10-24). 등록할 때마다 보낸 값으로 덮는다 — 보내지
        않으면(옛 앱) NULL = 한국어.
        `notify_sound` — 알림 소리 (2026-10-30). 언어처럼 매번 덮는다 — 같은 기기에 옛 앱을 다시
        깔면 NULL 로 돌아가 예전 채널로 받는다.
        """
        if language not in PUSH_LANGUAGES:
            language = None
        if notify_sound not in PUSH_NOTIFY_SOUNDS:
            notify_sound = None
        async with get_db() as db:
            existing = (
                await db.execute(
                    select(PushToken).where(
                        and_(PushToken.username == username, PushToken.device_id == device_id)
                    )
                )
            ).scalar_one_or_none()
            changed = existing is None or existing.token != token
            if existing:
                existing.token = token
                existing.platform = platform
                existing.language = language
                existing.notify_sound = notify_sound
            else:
                db.add(
                    PushToken(
                        username=username,
                        device_id=device_id,
                        token=token,
                        platform=platform,
                        language=language,
                        notify_sound=notify_sound,
                    )
                )
            await db.commit()
        # 앱이 토큰을 올렸는지가 알림 진단의 첫 질문이다 — 토큰 자체는 가린다.
        logger.info(
            "push token registered user=%s platform=%s device=%s token=%s changed=%s lang=%s sound=%s",
            username,
            platform,
            device_id[:8],
            _mask_token(token),
            changed,
            language,
            notify_sound,
        )
        return {"status": "registered"}

    async def unregister_push_token(self, username: str, *, device_id: str) -> dict:
        """로그아웃/유저 변경 시 호출. 없는 행을 지워도 200 (멱등)."""
        async with get_db() as db:
            await db.execute(
                delete(PushToken).where(
                    and_(PushToken.username == username, PushToken.device_id == device_id)
                )
            )
            await db.commit()
        return {"status": "unregistered"}

    async def report_badge(self, username: str, *, device_id: str, count: int) -> dict:
        """앱이 지금 아이콘에 띄운 숫자를 기준으로 삼는다 (2026-10-20).

        그 뒤로 이 기기에 보낸 알림 수는 0 부터 다시 센다. 토큰 행이 아직 없으면(알림
        권한을 안 줬거나 등록 전) 할 일이 없다 — 200 으로 끝낸다.
        """
        async with get_db() as db:
            result = await db.execute(
                update(PushToken)
                .where(and_(PushToken.username == username, PushToken.device_id == device_id))
                .values(badge_base=count, badge_pushed=0)
            )
            await db.commit()
        return {"status": "ok", "updated": result.rowcount > 0}

    async def register_live_activity_token(
        self, username: str, *, device_id: str, token: str, activity_id: str | None
    ) -> dict:
        """아이폰 Live Activity 토큰 upsert (2026-10-23). ``activity_id`` 없음 = push-to-start."""
        aid = activity_id or ""
        async with get_db() as db:
            row = (
                await db.execute(
                    select(LiveActivityToken).where(
                        and_(
                            LiveActivityToken.username == username,
                            LiveActivityToken.device_id == device_id,
                            LiveActivityToken.activity_id == aid,
                        )
                    )
                )
            ).scalar_one_or_none()
            if row:
                row.token = token
            else:
                # 서버가 띄운 기록이 없는 편지 Live Activity(앱 재설치 등)도 받아 둔다 — 1통부터.
                db.add(
                    LiveActivityToken(
                        username=username,
                        device_id=device_id,
                        activity_id=aid,
                        token=token,
                        count=1 if aid else 0,
                    )
                )
            await db.commit()
        logger.info(
            "live-activity token registered user=%s device=%s kind=%s token=%s",
            username,
            device_id[:8],
            "update" if aid else "start",
            _mask_token(token),
        )
        return {"status": "registered"}

    async def sync_live_activities(
        self, username: str, *, device_id: str, active_ids: list[str]
    ) -> dict:
        """이 기기에 떠 있지 않은 편지 Live Activity 를 잊는다 — 다음 편지는 새로 띄운다."""
        async with get_db() as db:
            stmt = delete(LiveActivityToken).where(
                and_(
                    LiveActivityToken.username == username,
                    LiveActivityToken.device_id == device_id,
                    LiveActivityToken.activity_id != "",
                )
            )
            if active_ids:
                stmt = stmt.where(LiveActivityToken.activity_id.not_in(active_ids))
            result = await db.execute(stmt)
            await db.commit()
        return {"status": "ok", "removed": result.rowcount}

    async def _next_badge(self, row_id: int) -> int | None:
        """이 기기에 알림 하나를 더 보낸다 — 실을 아이콘 숫자. 기준이 없으면 None."""
        async with get_db() as db:
            row = (
                await db.execute(
                    update(PushToken)
                    .where(and_(PushToken.id == row_id, PushToken.badge_base.is_not(None)))
                    .values(badge_pushed=PushToken.badge_pushed + 1)
                    .returning(PushToken.badge_base, PushToken.badge_pushed)
                )
            ).first()
            await db.commit()
        return None if row is None else int(row[0]) + int(row[1])

    async def _undo_badge(self, row_id: int) -> None:
        """보내지 못한 알림은 세지 않는다."""
        async with get_db() as db:
            await db.execute(
                update(PushToken)
                .where(and_(PushToken.id == row_id, PushToken.badge_pushed > 0))
                .values(badge_pushed=PushToken.badge_pushed - 1)
            )
            await db.commit()

    async def _offline_room_members(self, room_id: str, sender: str) -> list[str]:
        """방 멤버 중 WS 소켓이 하나도 없는 사람. 일반방은 팬아웃이 blind 라 직접 계산한다."""
        async with get_db() as db:
            members = (
                (
                    await db.execute(
                        select(RoomMember.username).where(
                            and_(RoomMember.room_id == room_id, RoomMember.username != sender)
                        )
                    )
                )
                .scalars()
                .all()
            )
        async with self.lock:
            return [m for m in members if not self.user_conns.get(m)]

    async def _sender_image(self, sender: str) -> str | None:
        """보낸 사람의 현재 프사 주소 — 사진을 바꾸면 다음 알림부터 새 사진이다. 못 읽어도 알림은 나간다."""
        try:
            async with get_db() as db:
                path = (
                    await db.execute(select(User.profile_image_url).where(User.username == sender))
                ).scalar_one_or_none()
        except Exception as exc:  # noqa: BLE001 — 프사 때문에 알림이 빠지면 안 된다
            logger.info("push sender image lookup failed sender=%s: %s", sender, exc)
            return None
        return public_image_url(path)

    async def push_content_free_to_recipient(
        self,
        recipient_id: str,
        *,
        sender: str,
        conversation_id: str | None = None,
        delivery_receipt_id: str | None = None,
    ) -> int:
        """Signal 스택(`POST /messages/send`) 전용 · 수신자 1인에게 content-free FCM.

        WHY 별도 함수인가: `push_new_message_to_offline_members` 는 `Room` 을 받아
        멤버를 펼치는데, 신규 일반채팅 경로는 **recipient 중심**(room row 가 없다)이라
        기존 함수를 그대로 쓸 수 없다.

        ⚠️ 2026-07-26: 일반채팅이 Signal 스택으로 컷오버되면서 FCM 이 통째로 끊겨
        있었다 — 발송 호출부가 레거시 `services/messaging.py` 한 곳뿐이라 새
        `/messages/send` 는 WS 전달만 하고 원격 알림을 보내지 않았다.

        본문은 **항상 content-free** — E2EE 라 서버엔 평문이 없다.

        `conversation_id` 는 단톡(`g_…`)일 때만 온다 — 일반 1:1 방 id 는 상대 username 이다
        (앱 `home-widget.ts` 의 `HomeWidgetLetter.key`). 아이폰 편지 Live Activity 가 이 방을 연다.

        보낼지 말지는 호출측이 정한다 (`messages.py::_push_fcm_best_effort` · 2026-10-20).
        예전에는 여기서 레거시 `/ws` 소켓이 하나라도 있으면 건너뛰었는데, 그 소켓은
        앱이 얼어 있거나 망이 바뀐 뒤에도 서버 쪽에서 한동안 열려 있어서 그동안 온
        메시지가 알림 없이 묻혔다. 이제 호출측이 "수신자가 ack 했나" 로 판정한다.
        """
        # ⚠️ 아래 모든 갈림길에 로그를 남긴다 (2026-10-17). 예전엔 "토큰 없음" ·
        # "FCM 이 토큰을 거부해 지움" 이 전부 **조용히** 끝나서, 아이폰 TestFlight 만
        # 알림이 안 오는데 서버 로그에는 아무것도 없었다.
        async with get_db() as db:
            rows = (
                (await db.execute(select(PushToken).where(PushToken.username == recipient_id)))
                .scalars()
                .all()
            )
            targets = [
                (row.id, row.token, row.platform, row.language, row.notify_sound) for row in rows
            ]
        if not targets:
            logger.info("push(content-free) skip to=%s · no push tokens", recipient_id)
            return 0
        # 알림을 누르면 그 방이 열리게 방 id 를 싣는다 (2026-11-10). 편지 Live Activity 를 뺀 뒤로는
        # 배너가 유일한 길이라, 없으면 아이폰에서 눌러도 앱만 열렸다. 1:1 방 id 는 상대(보낸 사람)
        # username 이다. 옛 앱도 `conversationId` 를 읽어 방을 연다(레거시 경로와 같은 키).
        data = {"conversationId": conversation_id or sender, "sender": sender}

        # 제목은 사람이 읽는 이름(nickname)이다. `sender` 는 내부 username(난수)이라 그대로
        # 쓰면 잠금화면에 알아볼 수 없는 문자열이 뜬다 (2026-10-17 아이폰 제보). 레거시
        # 경로의 `sender_label=nickname or sender` 와 같은 규칙 — 앱 라우팅용 data 는
        # 여전히 username 이다.
        title = await self._get_nickname(sender)
        image = await self._sender_image(sender)

        stale: list[int] = []
        sent = 0
        for row_id, token, platform, language, notify_sound in targets:
            masked = _mask_token(token)
            # 메시지 알림은 배너(OS 알림)뿐이다 (2026-11-09 사용자 결정) — 예전엔 아이폰에 편지 Live
            # Activity(다이내믹 아일랜드)를 먼저 띄우고 배너를 생략했다. 그 분기를 지웠다. 앱이 올리는
            # Live Activity 토큰 엔드포인트는 옛 앱 호환으로 남겨 두지만 메시지로는 띄우지 않는다.
            # 아이폰만 숫자를 싣는다 — 안드로이드 런처는 알림 개수로 센다 (`FcmSender.send`).
            badge = await self._next_badge(row_id) if platform == "ios" else None
            try:
                await asyncio.to_thread(
                    fcm_sender.send,
                    token,
                    title=title,
                    body=message_body(language),
                    data=data,
                    badge=badge,
                    notify_sound=notify_sound,
                    image=image,
                )
                sent += 1
                logger.info(
                    "push(content-free) sent to=%s platform=%s token=%s",
                    recipient_id,
                    platform,
                    masked,
                )
            except PushTokenUnregistered as exc:
                # FCM 이 이 토큰을 영구 거부했다 — 지우기 전에 **왜** 인지 남긴다. 아이폰에서는
                # APNs 환경(sandbox/production) 불일치도 여기로 온다.
                logger.warning(
                    "push(content-free) token rejected · deleting to=%s platform=%s token=%s: %s",
                    recipient_id,
                    platform,
                    masked,
                    exc,
                )
                stale.append(row_id)
            except Exception as exc:  # noqa: BLE001 — 토큰 하나의 실패가 나머지를 막지 않게
                logger.warning(
                    "push(content-free) send failed to=%s platform=%s token=%s: %s",
                    recipient_id,
                    platform,
                    masked,
                    exc,
                )
                if badge is not None:
                    await self._undo_badge(row_id)

        if stale:
            async with get_db() as db:
                await db.execute(delete(PushToken).where(PushToken.id.in_(stale)))
                await db.commit()
        return sent

    async def push_friend_request(
        self,
        recipient_id: str,
        *,
        requester_label: str,
        request_id: str,
        follow_state: str = "pending",
    ) -> int:
        """친구 요청을 받은 사람에게 FCM 알림 (2026-10-23). 보낸 건수 반환.

        QR 로 보낸 요청도 아이디로 보낸 요청과 같은 `POST /friends/requests` 라 여기 한 곳에서
        알린다. 예전에는 WS 이벤트(`friend.request.created`)만 나가서, 앱이 꺼져 있으면 요청이
        온 줄 몰랐다.

        - 본문에는 보낸 사람 닉네임만 싣는다 — 메시지 알림 제목과 같은 정보다.
        - `type=friend_request` 를 누르면 앱이 받은 요청 화면을 연다. 이 타입을 모르는 이전
          앱은 앱만 열린다.
        - 소켓이 열려 있어도 보낸다. 앱이 앞에 있으면 앱의 요청 창도 함께 뜬다 — 소켓은
          앱이 얼어 있을 때도 한동안 열려 있어서, 그걸로 거르면 알림이 묻힌다.
        - `followState` (2026-10-27) — "pending"(비공개 계정의 승인 대기) · "following"(공개
          계정에 바로 추가됨). 문구도 이것으로 고른다(`friend_request_copy`). 타입은 그대로다.

        best-effort: 요청은 이미 커밋됐다. 호출측이 `asyncio.create_task` 로 띄우므로
        예외를 여기서 삼킨다.
        """
        try:
            async with get_db() as db:
                rows = (
                    (await db.execute(select(PushToken).where(PushToken.username == recipient_id)))
                    .scalars()
                    .all()
                )
                targets = [
                    (row.id, row.token, row.platform, row.language, row.notify_sound)
                    for row in rows
                ]
            if not targets:
                logger.info("push(friend-request) skip to=%s · no push tokens", recipient_id)
                return 0

            data = {"type": "friend_request", "requestId": request_id, "followState": follow_state}
            stale: list[int] = []
            sent = 0
            for row_id, token, platform, language, notify_sound in targets:
                masked = _mask_token(token)
                title, body = friend_request_copy(
                    requester_label, language, follow_state=follow_state
                )
                try:
                    await asyncio.to_thread(
                        fcm_sender.send,
                        token,
                        title=title,
                        body=body,
                        data=data,
                        notify_sound=notify_sound,
                    )
                    sent += 1
                    logger.info(
                        "push(friend-request) sent to=%s platform=%s token=%s",
                        recipient_id,
                        platform,
                        masked,
                    )
                except PushTokenUnregistered as exc:
                    logger.warning(
                        "push(friend-request) token rejected · deleting to=%s token=%s: %s",
                        recipient_id,
                        masked,
                        exc,
                    )
                    stale.append(row_id)
                except Exception as exc:  # noqa: BLE001 — 토큰 하나의 실패가 나머지를 막지 않게
                    logger.warning(
                        "push(friend-request) send failed to=%s token=%s: %s",
                        recipient_id,
                        masked,
                        exc,
                    )

            if stale:
                async with get_db() as db:
                    await db.execute(delete(PushToken).where(PushToken.id.in_(stale)))
                    await db.commit()
            return sent
        except Exception as exc:  # noqa: BLE001 — best-effort 경계
            logger.warning("push(friend-request) failed to=%s: %s", recipient_id, exc)
            return 0

    async def push_new_message_to_offline_members(
        self,
        room: Room,
        *,
        sender: str,
        sender_label: str,
        text: str | None,
        has_media: bool = False,
        content_free: bool = False,
    ) -> int:
        """일반방 새 메시지를 오프라인 멤버에게 FCM 으로 보낸다. 보낸 건수 반환.

        best-effort: 어떤 실패도 메시지 전송(POST /messages)을 깨뜨리지 않는다.

        `content_free`: 일반채팅 E2E(무저장) 릴레이 방 — 서버에 평문이 없으므로 본문
        없이 발신자(제목)만 알린다. 일반 텍스트/미디어 미리보기 대신 고정 문구를 쓴다.
        """
        # fail-closed: 비밀방이면 아무것도 하지 않는다. 서버는 평문이 없고, 알림 자체가 금지다.
        if (room.conversation_type or "normal").lower() == "secret":
            return 0

        def body_for(language: str | None) -> str:
            # 토큰 행마다 그 기기의 언어로 (2026-10-24). NULL 이면 예전 그대로 한국어.
            if content_free:
                return message_body(language)
            return preview_body(text, has_media=has_media, language=language)

        if not body_for(None):
            return 0

        offline = await self._offline_room_members(room.id, sender)
        if not offline:
            return 0

        async with get_db() as db:
            rows = (
                (await db.execute(select(PushToken).where(PushToken.username.in_(offline))))
                .scalars()
                .all()
            )
            targets = [(row.id, row.token, row.language, row.notify_sound) for row in rows]
        if not targets:
            return 0

        data = {"conversationId": room.id, "sender": sender}
        image = await self._sender_image(sender)
        stale: list[int] = []
        sent = 0
        for row_id, token, language, notify_sound in targets:
            try:
                await asyncio.to_thread(
                    fcm_sender.send,
                    token,
                    title=sender_label,
                    body=body_for(language),
                    data=data,
                    notify_sound=notify_sound,
                    image=image,
                )
                sent += 1
            except PushTokenUnregistered:
                stale.append(row_id)
            except Exception as exc:  # noqa: BLE001 — 토큰 하나의 실패가 나머지를 막지 않게
                logger.warning("push send failed room=%s: %s", room.id, exc)

        if stale:
            async with get_db() as db:
                await db.execute(delete(PushToken).where(PushToken.id.in_(stale)))
                await db.commit()
            logger.info("pruned %d unregistered push token(s)", len(stale))
        return sent


def _age_sec(at) -> float:
    if at is None:
        return float("inf")
    if at.tzinfo is None:
        at = at.replace(tzinfo=now_utc().tzinfo)
    return (now_utc() - at).total_seconds()
