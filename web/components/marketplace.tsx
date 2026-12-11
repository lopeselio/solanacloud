import { AlertTriangle, BadgeCheck, ExternalLink, Store } from "lucide-react";
import { CLUSTER, PROGRAM, explorer, getMarketplace } from "@/lib/chain";
import type { Listing } from "@/lib/types";

const link =
  "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple focus-visible:ring-offset-2 focus-visible:ring-offset-surface";

const fmt = (n: number) => n.toLocaleString("en-US");
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 font-mono text-sm tabular-nums">{value}</dd>
    </div>
  );
}

function ListingCard({ l }: { l: Listing }) {
  return (
    <li className="rounded-2xl border border-border bg-surface p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <a
            href={explorer(l.provider)}
            className={`inline-flex items-center gap-1.5 font-semibold hover:text-purple-soft ${link}`}
          >
            {l.providerName}
            <ExternalLink aria-hidden className="size-3.5 text-muted" />
            <span className="sr-only"> (provider account on Solana Explorer)</span>
          </a>
          <p className="mt-1 truncate font-mono text-sm text-muted">{l.model}</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-green/40 px-3 py-1 text-xs text-green">
          <BadgeCheck aria-hidden className="size-3.5" />
          Approved image
        </span>
      </div>

      <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Price per 1k tokens" value={`${fmt(l.pricePerThousandTokens)} lamports`} />
        <Stat label="Sessions opened" value={fmt(l.sessionsOpened)} />
        <Stat label="Verified settlements" value={fmt(l.settlements)} />
        <Stat label="Earned via receipts" value={`${fmt(l.lamportsEarned)} lamports`} />
      </dl>

      <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-4 font-mono text-xs text-muted">
        <span className="max-w-full truncate">measurement {l.measurement.slice(0, 16)}…</span>
        <a href={explorer(l.enclave)} className={`hover:text-foreground ${link}`}>
          enclave {short(l.enclave)}
        </a>
        <span className="max-w-full truncate">{l.endpoint}</span>
      </div>
    </li>
  );
}

/** Live listings from the program on devnet. Cached for a few minutes. */
export async function Marketplace() {
  const m = await getMarketplace();

  return (
    <div>
      <p className="font-mono text-xs text-muted">
        Program{" "}
        <a href={explorer(PROGRAM)} className={`text-purple-soft hover:text-foreground ${link}`}>
          {short(PROGRAM)}
        </a>{" "}
        on {CLUSTER} · read {new Date(m.fetchedAt).toUTCString().replace(" GMT", " UTC")}
      </p>

      {!m.ok ? (
        <div className="mt-6 flex items-start gap-3 rounded-2xl border border-border bg-surface p-6 text-destructive">
          <AlertTriangle aria-hidden className="mt-0.5 size-5 shrink-0" />
          <div>
            <p>Couldn&apos;t read the marketplace from Solana {CLUSTER}. Reload the page in a minute to try again.</p>
            {m.error && <p className="mt-1 font-mono text-xs text-muted">{m.error}</p>}
          </div>
        </div>
      ) : m.listings.length === 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-2xl border border-border bg-surface p-6">
          <Store aria-hidden className="mt-0.5 size-5 shrink-0 text-muted" />
          <p className="text-muted">
            No enclaves are listed right now. Operators list one by registering a provider and an enclave whose
            measurement is approved.
          </p>
        </div>
      ) : (
        <ul className="mt-6 space-y-4">
          {m.listings.map((l) => (
            <ListingCard key={l.enclave} l={l} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function MarketplaceSkeleton() {
  return (
    <div aria-busy aria-label="Loading marketplace">
      <span className="block h-3 w-64 max-w-full animate-pulse rounded bg-surface-2" />
      <div className="mt-6 h-52 animate-pulse rounded-2xl border border-border bg-surface" />
    </div>
  );
}
