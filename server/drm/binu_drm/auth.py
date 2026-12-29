import hashlib
import re
from dataclasses import dataclass

import httpx
from fastapi import HTTPException

USERNAME = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass(frozen=True, repr=False)
class Identity:
    username: str
    token: str

    @property
    def session(self) -> str:
        return token_hash(self.token)


class BinuAuth:
    """Online /me validation preserves BINU's session_epoch invalidation.

    Never share BINU's JWT signing secret and never accept unverified JWT subjects.
    No token cache: a superseded BINU session must fail the next viewer request.
    """

    def __init__(self, base_url: str, client: httpx.AsyncClient):
        self.base_url = base_url
        self.client = client

    async def authenticate(self, authorization: str | None) -> Identity:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not token or len(token) > 8192:
            raise HTTPException(401, "BINU Bearer token required")
        if any(c.isspace() or ord(c) < 32 for c in token):
            raise HTTPException(401, "Invalid BINU token")
        try:
            response = await self.client.get(
                self.base_url + "/me",
                headers={"Authorization": "Bearer " + token},
                follow_redirects=False,
            )
        except httpx.HTTPError:
            raise HTTPException(503, "BINU authentication unavailable") from None
        if response.status_code in (401, 403, 404):
            raise HTTPException(401, "BINU session expired or superseded")
        if response.status_code != 200:
            raise HTTPException(503, "BINU authentication unavailable")
        try:
            username = response.json()["username"]
            if not isinstance(username, str) or not USERNAME.fullmatch(username):
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            raise HTTPException(503, "Invalid BINU identity response") from None
        return Identity(username=username, token=token)
