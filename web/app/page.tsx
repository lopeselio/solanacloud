import { Suspense } from "react";
import { ArrowRight, Cpu, FileCheck2, KeyRound, Landmark } from "lucide-react";
import { ChatPanel } from "@/components/chat-panel";
import { Marketplace, MarketplaceSkeleton } from "@/components/marketplace";
import { VerifyPanel } from "@/components/verify-panel";

const REPO = "https://github.com/lopeselio/solanacloud";

const STEPS = [
  {
    icon: Cpu,
    title: "Attested hardware",
    body: "The gateway boots from a reproducible, read-only image on an AMD SEV-SNP confidential VM, with NVIDIA H100 confidential computing coming next. The host can't read memory.",
  },
  {
    icon: KeyRound,
    title: "TLS ends inside the enclave",
    body: "The TLS key is generated in encrypted memory and bound into the hardware report. Clients refuse any other key.",
  },
  {
    icon: FileCheck2,
    title: "Signed receipts",
    body: "Every response comes with a receipt covering hashes of the request and response, token counts and cost, signed by a key that never leaves the enclave.",
  },
  {
    icon: Landmark,
    title: "Settled on Solana",
    body: "Users escrow SOL per session. The program pays operators only for receipts it verifies onchain, from enclaves whose measurement an admin has approved.",
  },
];

const ROADMAP = [
  { label: "Onchain registry, escrow and receipt verification", done: true },
  { label: "AMD SEV-SNP attestation verified to AMD's root", done: true },
  { label: "Attested TLS and a measured, reproducible image", done: true },
  { label: "Marketplace: providers, onchain reputation, attested routing (devnet)", done: true },
  { label: "Private sessions on MagicBlock's TEE rollup, net settlement on Solana (devnet)", done: true },
  { label: "Unlinkable funding: session wallets paid through MagicBlock private payments (devnet)", done: true },
  { label: "NVIDIA H100 attestation and vLLM serving", done: false },
];

const link =
  "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export default function Home() {
  return (
    <>
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-6">
        <a href="/" className={`text-lg font-semibold tracking-tight ${link}`}>
          Solana<span className="text-gradient">Cloud</span>
        </a>
        <nav aria-label="Primary" className="flex items-center gap-1 text-sm">
          <a href="#verify" className={`px-3 py-2 text-muted hover:text-foreground ${link}`}>
            Verify
          </a>
          <a href="#marketplace" className={`px-3 py-2 text-muted hover:text-foreground ${link}`}>
            Marketplace
          </a>
          <a href="#how" className={`hidden px-3 py-2 text-muted hover:text-foreground sm:inline ${link}`}>
            How it works
          </a>
          <a href={REPO} className={`px-3 py-2 text-muted hover:text-foreground ${link}`}>
            GitHub
          </a>
        </nav>
      </header>

      <main className="mx-auto w-full min-w-0 max-w-5xl flex-1 px-6">
        <section className="py-16 sm:py-24">
          <p className="font-mono text-sm text-green">Confidential AI inference on Solana</p>
          <h1 className="mt-4 max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            Private AI inference <span className="text-gradient">you can verify.</span>
          </h1>
          <p className="mt-6 max-w-2xl text-lg text-muted text-pretty">
            Prompts run inside hardware enclaves that prove exactly what code and model they run. Payments are
            per token, settled on Solana against receipts signed inside the enclave.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href="#verify"
              className="inline-flex h-12 items-center gap-2 rounded-full bg-purple px-6 font-semibold text-white transition-colors hover:bg-purple/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Verify the live enclave <ArrowRight aria-hidden className="size-4" />
            </a>
            <a
              href={REPO}
              className="inline-flex h-12 items-center rounded-full border border-border px-6 font-semibold transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Read the code
            </a>
          </div>
        </section>

        <div className="rule-gradient h-px w-full opacity-60" aria-hidden />

        <section id="verify" className="scroll-mt-8 py-16">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Don&apos;t trust. Verify.</h2>
          <p className="mt-3 max-w-2xl text-muted">
            This runs the SDK&apos;s verifier against the production enclave. For a check that doesn&apos;t trust this
            website either, run it yourself:
          </p>
          <pre className="mt-4 max-w-full overflow-x-auto rounded-xl border border-border bg-surface px-4 py-3 font-mono text-sm">
            <code>git clone {REPO} && cd solanacloud/sdk && pnpm i && pnpm attest api.solanacloud.dev</code>
          </pre>
          <div className="mt-8">
            <VerifyPanel />
          </div>
        </section>

        <section id="try" className="scroll-mt-8 py-16">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Send a prompt</h2>
          <p className="mt-3 max-w-2xl text-muted">
            The production enclave runs an echo model while the H100 image is prepared. The flow is the real one:
            attest, pin TLS, send, get a signed receipt.
          </p>
          <div className="mt-8">
            <ChatPanel />
          </div>
        </section>

        <section id="marketplace" className="scroll-mt-8 py-16">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Marketplace</h2>
          <p className="mt-3 max-w-2xl text-muted">
            Providers list enclaves onchain. Only the program can raise a provider&apos;s reputation, and only when it
            verifies an enclave-signed receipt. Clients rank listings, then route to the first one that passes
            attestation. A listing that can&apos;t prove its hardware is skipped, however cheap it is.
          </p>
          <div className="mt-8">
            <Suspense fallback={<MarketplaceSkeleton />}>
              <Marketplace />
            </Suspense>
          </div>
          <p className="mt-4 text-sm text-muted">
            Reputation counts verified payments, not quality. A provider can still pay itself to inflate it, at the
            cost of fees.
          </p>
        </section>

        <section id="how" className="scroll-mt-8 py-16">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">How it works</h2>
          <ol className="mt-8 grid gap-4 sm:grid-cols-2">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-2xl border border-border bg-surface p-6">
                <div className="flex items-center gap-3">
                  <s.icon aria-hidden className="size-5 text-purple-soft" />
                  <span className="font-mono text-xs text-muted">0{i + 1}</span>
                </div>
                <h3 className="mt-4 font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="status" className="py-16">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Status</h2>
          <p className="mt-3 max-w-2xl text-muted">
            An open-source experiment, responding to the Solana Foundation&apos;s{" "}
            <a
              href="https://solana.com/request-for-startups#ai-inference-marketplace"
              className={`text-purple-soft underline underline-offset-4 hover:text-foreground ${link}`}
            >
              request for an open AI inference marketplace
            </a>
            . Not production-ready.
          </p>
          <ul className="mt-6 space-y-3">
            {ROADMAP.map((r) => (
              <li key={r.label} className="flex items-center gap-3">
                <span
                  aria-hidden
                  className={`size-2.5 shrink-0 rounded-full ${r.done ? "bg-green" : "border border-muted"}`}
                />
                <span className={r.done ? "" : "text-muted"}>
                  {r.label}
                  <span className="sr-only">{r.done ? " (done)" : " (planned)"}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="mx-auto w-full max-w-5xl border-t border-border px-6 py-8 text-sm text-muted">
        <p>
          SolanaCloud is an independent open-source project and is not affiliated with or endorsed by the Solana
          Foundation.{" "}
          <a href={REPO} className={`underline underline-offset-4 hover:text-foreground ${link}`}>
            Source on GitHub
          </a>
          .
        </p>
      </footer>
    </>
  );
}
