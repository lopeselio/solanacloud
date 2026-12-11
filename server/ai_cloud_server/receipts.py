"""Signed usage receipts (v2).

The signed message is a fixed 147-byte layout that the Solana program parses
in `settle_usage` (see programs/ai-cloud/src/receipt.rs):

    "ai-cloud-receipt:v2" (19) | session pubkey (32) | sha256(request) (32) |
    sha256(response content) (32) | prompt_tokens u64 | completion_tokens u64 |
    cost u64 | cumulative_cost u64          (integers little-endian)

`cumulative_cost` is what the operator can claim onchain, so the latest
receipt for a session caps the payout.
"""
from __future__ import annotations

import hashlib
import struct
import threading
from dataclasses import asdict, dataclass

import base58

from .keys import EnclaveKey

RECEIPT_DOMAIN = b"ai-cloud-receipt:v2"
RECEIPT_LEN = 147
NO_SESSION = "11111111111111111111111111111111"  # all-zero pubkey


class InvalidSession(ValueError):
    pass


def session_bytes(session: str) -> bytes:
    try:
        raw = base58.b58decode(session)
    except ValueError as e:
        raise InvalidSession("session must be a base58 pubkey") from e
    if len(raw) != 32:
        raise InvalidSession("session must be a 32-byte pubkey")
    return raw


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
    version: int = 2

    def message(self) -> bytes:
        msg = (
            RECEIPT_DOMAIN
            + session_bytes(self.session)
            + bytes.fromhex(self.request_hash)
            + bytes.fromhex(self.response_hash)
            + struct.pack(
                "<QQQQ",
                self.prompt_tokens,
                self.completion_tokens,
                self.cost,
                self.cumulative_cost,
            )
        )
        assert len(msg) == RECEIPT_LEN
        return msg

    def to_dict(self) -> dict:
        return asdict(self)


class Ledger:
    """In-memory cumulative spend and latest receipt per session.

    It resets on restart; Phase 3 moves this into a MagicBlock PER.
    """

    def __init__(self, key: EnclaveKey, price_per_1k: int):
        self.key = key
        self.price_per_1k = price_per_1k
        self._latest: dict[str, Receipt] = {}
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
        session_bytes(session)  # validate before charging
        cost = cost_lamports(prompt_tokens + completion_tokens, self.price_per_1k)
        with self._lock:
            prev = self._latest.get(session)
            cumulative = (prev.cumulative_cost if prev else 0) + cost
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
            self._latest[session] = r
        return r

    def spent(self, session: str) -> int:
        with self._lock:
            prev = self._latest.get(session)
            return prev.cumulative_cost if prev else 0

    def latest(self, session: str) -> Receipt | None:
        with self._lock:
            return self._latest.get(session)
