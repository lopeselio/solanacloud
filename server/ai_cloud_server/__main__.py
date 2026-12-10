"""Launcher: `python -m ai_cloud_server [--port 8080] [--no-tls]`.

It generates the enclave TLS identity, binds it into attestation, and serves
HTTPS. Use --no-tls only for local development with stub attestation.
"""
from __future__ import annotations

import argparse

import uvicorn

from .app import create_app
from .config import Settings
from .tls import generate_tls_identity


def main() -> None:
    p = argparse.ArgumentParser(prog="ai_cloud_server")
    p.add_argument("--host", default="0.0.0.0")
    p.add_argument("--port", type=int, default=8080)
    p.add_argument("--no-tls", action="store_true", help="plain HTTP (dev only)")
    args = p.parse_args()

    settings = Settings.from_env()
    if args.no_tls:
        if settings.attestation != "stub":
            raise SystemExit("--no-tls is only allowed with ATTESTATION=stub")
        uvicorn.run(create_app(settings), host=args.host, port=args.port)
        return

    tls = generate_tls_identity()
    app = create_app(settings, tls_spki_sha256=tls.spki_sha256)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        ssl_certfile=tls.cert_path,
        ssl_keyfile=tls.key_path,
    )


if __name__ == "__main__":
    main()
