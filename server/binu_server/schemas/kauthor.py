"""K_author 프로토콜 페이로드 스키마 · Phase 2 · P2-CD Step 2 재설계.

`docs/PHASE2_KAUTHOR_PROTOCOL.md` §3.3 의 WS 릴레이 계약을 pydantic 으로 표현.
서버는 zero-knowledge 규율로 payload 내부를 해석하지 않지만, 형태 검증만은
수행해 악의적 클라이언트가 다른 사용자에게 임의 blob 을 주입하는 것을 막는다.

P2-CD Step 2 (2026-08-03) · `room_id` → `peer_user_id` 필드명 변경. K_author 는
방 축이 아니라 peer 축이다 — Reader (R) 가 Author (A) 에게 K_author 배급을 요청할
때 대상 peer_user_id 만 있으면 된다 (같은 peer 와의 관계에는 K_author 가 하나뿐).
실제 라우터 로직 재배선은 Step 3.

키 자산 (bytes 크기 · docs §4):
    ephemeral_pub: X25519 32B  → base64 44 (padding 포함)
    nonce:        16B         → base64 24
    wrapped:      K_author 32B + AES-GCM tag 16B = 48B → base64 64
    signature:    Ed25519 64B → base64 88
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# 사용자 식별자 상한 — 다른 스키마와 동일. peer_user_id 도 username 문자열이므로
# 별도 pattern 은 강제하지 않는다 (username 규칙은 auth 계층이 책임).
_USER_ID_MAX = 100


class KAuthorRequestPayload(BaseModel):
    """Reader (R) → Author (A) · K_author 배급 요청."""

    kind: Literal["kauthor_request"]
    author_user_id: str = Field(min_length=1, max_length=_USER_ID_MAX)
    # P2-CD Step 2 · room_id 에서 peer_user_id 로 이관. R 이 A 에게 K_author 를
    # 요청할 때 · 방 축이 아니라 peer 축으로 관계를 표현한다.
    peer_user_id: str = Field(min_length=1, max_length=_USER_ID_MAX)
    # base64(32B) → 44 자 (표준 padding 포함).
    ephemeral_pub_b64: str = Field(min_length=44, max_length=44)
    # base64(16B) → 24 자.
    nonce_b64: str = Field(min_length=24, max_length=24)
    timestamp_ms: int = Field(ge=0)


class KAuthorResponsePayload(BaseModel):
    """Author (A) → Reader (R) · K_author 배급 응답 (또는 error)."""

    kind: Literal["kauthor_response"]
    requester_user_id: str = Field(min_length=1, max_length=_USER_ID_MAX)
    peer_user_id: str = Field(min_length=1, max_length=_USER_ID_MAX)
    ephemeral_pub_b64: str = Field(min_length=44, max_length=44)
    # base64(48B wrapped) → 64 자.
    wrapped_b64: str = Field(min_length=64, max_length=64)
    # base64(64B Ed25519 signature) → 88 자.
    signature_b64: str = Field(min_length=88, max_length=88)


class KAuthorErrorPayload(BaseModel):
    """서버가 R 에게 반환하는 실패 알림 (author 오프라인 등).

    A 가 실제로 만든 응답이 아니라 서버가 즉시 만들어 되돌려주는 신호이므로
    `kind` 는 여전히 `kauthor_response` 를 그대로 사용하되 error 필드로 구분.
    앱은 `error` 존재 여부로 성공/실패를 분기한다.
    """

    kind: Literal["kauthor_response"]
    peer_user_id: str = Field(min_length=1, max_length=_USER_ID_MAX)
    # author_not_present · author 가 이 peer 와의 관계에서 동시 접속을 요구하는데
    # 지금 대화창에 들어와 있지 않다. author_offline (모듈/앱 자체가 없음) 과
    # 구분해야 앱이 "잠깐 자리를 비운 것" 과 "연결이 끊긴 것" 을 다르게 안내한다.
    error: Literal[
        "author_offline",
        "author_not_present",
        "rate_limited",
        "invalid_payload",
    ]
