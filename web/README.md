# solanacloud.dev

Landing page and live verifier for SolanaCloud (Next.js, deployed on Vercel).

- `app/api/verify`: attests the production enclave with the SDK's verifier (`../sdk/src`).
- `app/api/chat`: attests, then sends a prompt over TLS pinned to the attested key and returns the enclave-signed receipt.

```bash
pnpm i && pnpm dev
```

`ENCLAVE_HOST` / `ENCLAVE_PORT` override the default `api.solanacloud.dev:8080`. The Vercel project's root directory is `web/`; the verifier is imported from `../sdk/src`.
