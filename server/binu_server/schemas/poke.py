"""콕 찌르기 (2026-11-11) — `/pokes*` 요청 body.

콕 채팅 대화는 서버가 읽을 수 없다. 방이 열릴 때 두 사람이 일회용 X25519 공개키를 주고받고
(`public_key`), 그 키로 만든 AES-GCM 열쇠로 봉인한 글(`ciphertext` · `nonce`)만 오간다.
"""

from typing import Literal

from pydantic import model_validator
from sqlmodel import Field, SQLModel

# X25519 공개키 32B 의 base64 (= 44자). 길이만 본다 — 서버는 키를 쓰지 않는다.
POKE_PUBLIC_KEY_LEN = 44
# 봉인한 한 통의 상한. 앱은 글 500자까지 받는다(UTF-8 최대 2000B → base64 약 2.7k).
POKE_CIPHERTEXT_MAX = 4096
POKE_NONCE_MAX = 32


class _Sealed(SQLModel):
    kind: Literal["text", "poke"] = "text"
    ciphertext: str | None = Field(default=None, max_length=POKE_CIPHERTEXT_MAX)
    nonce: str | None = Field(default=None, max_length=POKE_NONCE_MAX)

    @model_validator(mode="after")
    def _text_needs_ciphertext(self):
        if self.kind == "text" and not (self.ciphertext and self.nonce):
            raise ValueError("text needs ciphertext and nonce")
        if self.kind == "poke":
            self.ciphertext = None
            self.nonce = None
        return self


class PokeSendPayload(SQLModel):
    """`POST /pokes` — 친구를 콕 찌른다."""

    to_user_id: str = Field(min_length=1, max_length=64)
    public_key: str = Field(min_length=POKE_PUBLIC_KEY_LEN, max_length=POKE_PUBLIC_KEY_LEN)


class PokeReactPayload(_Sealed):
    """`POST /pokes/{poke_id}/react` — 받은 콕에 반응한다(= 콕 채팅이 열린다).

    `kind="poke"` 는 되찌르기, `kind="text"` 는 고른 문구를 봉인한 첫 메시지다.
    """

    public_key: str = Field(min_length=POKE_PUBLIC_KEY_LEN, max_length=POKE_PUBLIC_KEY_LEN)


class PokeMessagePayload(_Sealed):
    """`POST /pokes/rooms/{room_id}/messages` — 콕 채팅에 한 통."""
