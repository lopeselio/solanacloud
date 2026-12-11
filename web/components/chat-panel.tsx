"use client";

import { useState, type FormEvent } from "react";
import { Lock, RotateCw, Send, XCircle } from "lucide-react";
import type { ChatResult } from "@/lib/types";

const MAX = 500;

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "done"; result: ChatResult }
  | { kind: "error"; message: string };

export function ChatPanel() {
  const [prompt, setPrompt] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  const tooLong = prompt.length > MAX;
  const busy = state.kind === "loading";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || tooLong) return;
    setState({ kind: "loading" });
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const result: ChatResult = await res.json();
      if (result.error && !result.reply) setState({ kind: "error", message: result.error });
      else setState({ kind: "done", result });
    } catch {
      setState({ kind: "error", message: "Couldn't reach solanacloud.dev. Check your connection and try again." });
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-surface">
      <form onSubmit={submit} className="space-y-3 border-b border-border p-6">
        <label htmlFor="prompt" className="block text-sm font-medium">
          Prompt
        </label>
        <textarea
          id="prompt"
          name="prompt"
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          }}
          placeholder="Ask anything"
          aria-invalid={tooLong}
          aria-describedby="prompt-help"
          className="block w-full resize-y rounded-xl border border-border bg-background px-4 py-3 text-base placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple"
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p id="prompt-help" className={`text-xs ${tooLong ? "text-destructive" : "text-muted"}`}>
            {tooLong
              ? `${prompt.length}/${MAX} characters. Shorten it to send.`
              : "Sent only after the enclave attests, over TLS pinned to its attested key."}
          </p>
          <button
            type="submit"
            disabled={busy || !prompt.trim() || tooLong}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-foreground px-5 text-sm font-semibold text-background transition-colors hover:bg-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send aria-hidden className="size-4" />
            {busy ? "Attesting and sending…" : "Send"}
          </button>
        </div>
      </form>

      <div className="p-6" aria-live="polite" aria-busy={busy}>
        {state.kind === "idle" && (
          <p className="text-muted">
            The reply comes back with a receipt signed inside the enclave. That receipt is what the operator submits
            onchain to get paid.
          </p>
        )}
        {state.kind === "loading" && (
          <div className="space-y-3" aria-label="Waiting for the enclave">
            <span className="block h-4 w-3/4 animate-pulse rounded bg-surface-2" />
            <span className="block h-4 w-1/2 animate-pulse rounded bg-surface-2" />
            <span className="block h-24 w-full animate-pulse rounded-xl bg-surface-2" />
          </div>
        )}
        {state.kind === "error" && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-start gap-3 text-destructive">
              <XCircle aria-hidden className="mt-0.5 size-5 shrink-0" />
              {state.message}
            </p>
            <button
              type="button"
              onClick={() => setState({ kind: "idle" })}
              className="inline-flex h-10 items-center gap-2 self-start rounded-full border border-border px-4 text-sm hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple"
            >
              <RotateCw aria-hidden className="size-4" /> Dismiss
            </button>
          </div>
        )}
        {state.kind === "done" && <Reply result={state.result} />}
      </div>
    </div>
  );
}

function Reply({ result }: { result: ChatResult }) {
  const r = result.receipt;
  return (
    <div className="fade-in space-y-5">
      <div>
        <p className="text-xs uppercase tracking-wider text-muted">{result.model ?? "model"}</p>
        <p className="mt-2 whitespace-pre-wrap leading-relaxed">{result.reply}</p>
      </div>
      {r && (
        <div className="rounded-xl border border-border bg-background p-4">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Lock aria-hidden className="size-4 text-green" /> Enclave-signed receipt
          </p>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 font-mono text-xs sm:grid-cols-2">
            <Field k="tokens" v={`${r.prompt_tokens} in / ${r.completion_tokens} out`} />
            <Field k="cost" v={`${r.cost} lamports`} />
            <Field k="request sha256" v={short(r.request_hash)} />
            <Field k="response sha256" v={short(r.response_hash)} />
            <Field k="signer" v={short(r.signer)} />
            <Field k="ed25519 signature" v={short(r.signature)} />
          </dl>
        </div>
      )}
    </div>
  );
}

const short = (s: string) => (s.length > 20 ? `${s.slice(0, 10)}…${s.slice(-8)}` : s);

function Field({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4 sm:block">
      <dt className="text-muted">{k}</dt>
      <dd className="break-all">{v}</dd>
    </div>
  );
}
