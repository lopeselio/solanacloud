"""Signed usage receipts.

Message format (UTF-8, pipe-delimited so it is trivial to rebuild in any language):

    ai-cloud-receipt:v1|<session>|<request_sha256>|<response_sha256>|
        <prompt_tokens>|<completion_tokens>|<cost>|<cumulative_cost>

`cumulative_cost` is what the operator later passes to `settle_usage`, so the
latest receipt a user holds caps what the operator can honestly claim.
"""
from __future__ import annotations

import hashlib
import threading
from dataclasses import asdict, dataclass

import base58

from .keys import EnclaveKey

RECEIPT_DOMAIN = "ai-cloud-receipt:v1"
NO_SESSION = "none"


def cost_lamports(total_tokens: int, price_per_1k: int) -> int:
    return -(-total_tokens * price_per_1k // 1000)  # ceil


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@dataclass
class Receipt:
    session: str
    request_hash: str
    response_hash: str
    prompt_tokens: int
    completion_tokens: int
    cost: int
    cumulative_cost: int
    signer: str
    signature: str = ""

    def message(self) -> bytes:
        return "|".join(
            [
                RECEIPT_DOMAIN,
                self.session,
                self.request_hash,
                self.response_hash,
                str(self.prompt_tokens),
                str(self.completion_tokens),
                str(self.cost),
                str(self.cumulative_cost),
            ]
        ).encode()

    def to_dict(self) -> dict:
        return asdict(self)


class Ledger:
    """In-memory cumulative spend per session.

    Phase 1 only: it resets on restart. Phase 3 moves it into a MagicBlock PER.
    """

    def __init__(self, key: EnclaveKey, price_per_1k: int):
        self.key = key
        self.price_per_1k = price_per_1k
        self._totals: dict[str, int] = {}
        self._lock = threading.Lock()

    def issue(
        self,
        session: str | None,
        request_body: bytes,
        response_content: str,
        prompt_tokens: int,
        completion_tokens: int,
    ) -> Receipt:
        session = session or NO_SESSION
        cost = cost_lamports(prompt_tokens + completion_tokens, self.price_per_1k)
        with self._lock:
            cumulative = self._totals.get(session, 0) + cost
            self._totals[session] = cumulative
        r = Receipt(
            session=session,
            request_hash=sha256_hex(request_body),
            response_hash=sha256_hex(response_content.encode()),
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            cost=cost,
            cumulative_cost=cumulative,
            signer=self.key.pubkey_b58,
        )
        r.signature = base58.b58encode(self.key.sign(r.message())).decode()
        return r

    def cumulative(self, session: str) -> int:
        with self._lock:
            return self._totals.get(session, 0)
