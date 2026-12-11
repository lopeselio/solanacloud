"use client";

import { useState } from "react";
import { CheckCircle2, RotateCw, ShieldCheck, XCircle } from "lucide-react";
import type { Attested } from "@/lib/types";

type State = { kind: "idle" } | { kind: "loading" } | { kind: "done"; result: Attested } | { kind: "error"; message: string };

const SKELETON_ROWS = 7;

export function VerifyPanel() {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function run() {
    setState({ kind: "loading" });
    try {
      const res = await fetch("/api/verify", { method: "POST" });
      const result: Attested = await res.json();
      setState({ kind: "done", result });
    } catch {
      setState({ kind: "error", message: "Couldn't reach solanacloud.dev. Check your connection and try again." });
    }
  }

  const busy = state.kind === "loading";

  return (
    <div className="rounded-2xl border border-border bg-surface">
      <div className="flex flex-col gap-4 border-b border-border p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">Live enclave</h3>
          <p className="mt-1 font-mono text-sm text-muted">api.solanacloud.dev:8080</p>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={busy}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-purple px-5 text-sm font-semibold text-white transition-colors hover:bg-purple/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60"
        >
          {state.kind === "done" || state.kind === "error" ? (
            <RotateCw aria-hidden className="size-4" />
          ) : (
            <ShieldCheck aria-hidden className="size-4" />
          )}
          {busy ? "Verifying…" : state.kind === "idle" ? "Verify now" : "Verify again"}
        </button>
      </div>

      <div className="p-6" aria-live="polite" aria-busy={busy}>
        {state.kind === "idle" && (
          <p className="text-muted">
            Sends a fresh random nonce to the enclave and checks its hardware evidence all the way to AMD&apos;s root
            key, then checks that Solana lists its key under an approved measurement. Takes a second or two.
          </p>
        )}

        {state.kind === "loading" && (
          <ul className="space-y-4" aria-label="Verifying">
            {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="mt-0.5 size-5 shrink-0 animate-pulse rounded-full bg-surface-2" />
                <span className="flex-1 space-y-2">
                  <span className="block h-4 w-48 animate-pulse rounded bg-surface-2" />
                  <span className="block h-3 w-72 max-w-full animate-pulse rounded bg-surface-2" />
                </span>
              </li>
            ))}
          </ul>
        )}

        {state.kind === "error" && (
          <div className="flex items-start gap-3 text-destructive">
            <XCircle aria-hidden className="mt-0.5 size-5 shrink-0" />
            <p>{state.message}</p>
          </div>
        )}

        {state.kind === "done" && <Result result={state.result} />}
      </div>
    </div>
  );
}

function Result({ result }: { result: Attested }) {
  return (
    <div className="fade-in space-y-6">
      {result.steps.length > 0 && (
        <ol className="space-y-4">
          {result.steps.map((s) => (
            <li key={s.id} className="flex items-start gap-3">
              {s.ok ? (
                <CheckCircle2 aria-label="Passed" className="mt-0.5 size-5 shrink-0 text-green" />
              ) : (
                <XCircle aria-label="Failed" className="mt-0.5 size-5 shrink-0 text-destructive" />
              )}
              <div className="min-w-0">
                <p className="font-medium">{s.label}</p>
                <p className="break-all font-mono text-xs text-muted">{s.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      )}

      {result.ok ? (
        <p className="rounded-xl border border-green/30 bg-green/5 p-4 text-sm">
          <span className="font-semibold text-green">Verified in {result.elapsedMs} ms.</span>{" "}
          <span className="text-muted">
            The measurement pins the exact boot chain and gateway code. Clients compare it with the value approved
            onchain before sending a prompt.
          </span>
        </p>
      ) : (
        <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <span className="font-semibold text-destructive">Not verified.</span>{" "}
          <span className="text-muted">{result.error} A client would refuse to send a prompt. Try again.</span>
        </p>
      )}
    </div>
  );
}
