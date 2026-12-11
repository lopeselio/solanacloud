/** Revocation checks against NVIDIA's OCSP responder, for GPU and RIM certificate chains. */
import type { X509Certificate } from "node:crypto";
import { gpuCertChain } from "./nvidia-gpu.ts";
import { checkOcsp, OcspError, type OcspFetch } from "./ocsp.ts";

/** NVIDIA's responder; not every certificate it covers names it in an AIA extension. */
export const NVIDIA_OCSP_URL = "http://ocsp.ndis.nvidia.com";

export interface NvidiaOcspOptions {
  fetch?: OcspFetch;
  now?: Date;
}

/** Checks chain[i] against its issuer chain[i+1] for each index. */
export async function checkNvidiaRevocation(
  chain: X509Certificate[],
  indices: number[],
  opts: NvidiaOcspOptions = {},
): Promise<void> {
  await Promise.all(
    indices.map(async (i) => {
      try {
        await checkOcsp(chain[i], chain[i + 1], { url: NVIDIA_OCSP_URL, fetch: opts.fetch, now: opts.now });
      } catch (e) {
        const name = chain[i].subject.split("\n").find((l) => l.startsWith("CN=")) ?? `certificate ${i}`;
        throw new OcspError(`${name}: ${(e as Error).message}`);
      }
    }),
  );
}

/**
 * The GPU's own chain: GSP BROM (per chip), Provisioner ICA and GH100
 * Identity. NVIDIA's responder doesn't cover the FMC leaf, which the GPU
 * derives at boot; the root is pinned.
 */
export async function checkGpuRevocation(chainPem: string, opts: NvidiaOcspOptions = {}): Promise<void> {
  await checkNvidiaRevocation(gpuCertChain(chainPem), [1, 2, 3], opts);
}
