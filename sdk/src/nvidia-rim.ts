/**
 * Checks an H100's measurements against NVIDIA's signed reference values
 * (RIMs), the way nvtrust's local verifier does.
 *
 * Two RIMs cover one GPU: the driver RIM (NV_GPU_DRIVER_GH100_<driver>) and the
 * VBIOS RIM (NV_GPU_VBIOS_<project>_<project sku>_<chip sku>_<vbios>). Each is
 * a TCG SWID document signed with XML-DSig (ECDSA P-384 over C14N 1.1), with
 * its certificate chain in KeyInfo:
 *
 *   NVIDIA CoRIM signing Root CA (pinned) → Reference Value GH100 CA
 *     → Reference Value L3 → RIM signer
 *
 * Every active <Resource index=i> must list the report's measurement block
 * i+1 among its alternatives (Hash0…HashN). Blocks no RIM marks active are
 * not checked.
 */
import { X509Certificate, createHash, verify as cryptoVerify } from "node:crypto";
import { DOMParser } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { NVIDIA_RIM_ROOT } from "./nvidia-roots.ts";
import type { VerifiedGpu } from "./nvidia-gpu.ts";
import { checkNvidiaRevocation } from "./nvidia-ocsp.ts";
import type { OcspFetch } from "./ocsp.ts";

export class RimError extends Error {}

export const NVIDIA_RIM_SERVICE = "https://rim.attestation.nvidia.com/v1/rim";

const DSIG = "http://www.w3.org/2000/09/xmldsig#";
const SWID = "http://standards.iso.org/iso/19770/-2/2015/schema.xsd";
const C14N10 = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
const C14N11 = "http://www.w3.org/2006/12/xml-c14n11";
const SHA384 = "http://www.w3.org/2001/04/xmldsig-more#sha384";
const ECDSA_SHA384 = "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384";
const CHAIN_LEN = 4;

export interface ParsedRim {
  /** colloquialVersion: driver "550.90.07" or VBIOS "96.00.9F.00.01" */
  version: string;
  product: string;
  /** active measurement index → accepted hex values */
  measurements: Map<number, string[]>;
  signer: X509Certificate;
  /** signer → … → pinned root */
  chain: X509Certificate[];
}

export interface RimIds {
  driver: string;
  vbios: string;
}

/** The RIM IDs NVIDIA's service files this GPU's driver and VBIOS under. */
export function rimIdsFor(gpu: VerifiedGpu): RimIds {
  const vbios = gpu.vbiosVersion.replace(/\./g, "").toUpperCase();
  return {
    driver: `NV_GPU_DRIVER_GH100_${gpu.driverVersion}`,
    vbios: `NV_GPU_VBIOS_${gpu.project}_${gpu.projectSku}_${gpu.chipSku}_${vbios}`,
  };
}

const pemOf = (b64: string) =>
  `-----BEGIN CERTIFICATE-----\n${b64.replace(/\s+/g, "").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;

const cn = (c: X509Certificate) => c.subject.split("\n").find((l) => l.startsWith("CN=")) ?? c.subject;

/** Signer → … → pinned root, every certificate valid at `now`. */
function verifyRimChain(certsB64: string[], now: Date): X509Certificate[] {
  if (certsB64.length !== CHAIN_LEN) throw new RimError(`expected ${CHAIN_LEN} RIM certificates, got ${certsB64.length}`);
  const chain = certsB64.map((c) => new X509Certificate(pemOf(c)));
  // Whatever root the RIM carries, check against the pinned one.
  const root = new X509Certificate(NVIDIA_RIM_ROOT.pem);
  if (root.fingerprint256.replace(/:/g, "").toLowerCase() !== NVIDIA_RIM_ROOT.sha256) {
    throw new RimError("pinned NVIDIA RIM root is corrupt");
  }
  chain[CHAIN_LEN - 1] = root;
  for (let i = 0; i < CHAIN_LEN - 1; i++) {
    if (!chain[i].verify(chain[i + 1].publicKey)) {
      throw new RimError(`RIM certificate ${i} (${cn(chain[i])}) not signed by its issuer`);
    }
  }
  for (const c of chain) {
    if (now < new Date(c.validFrom) || now > new Date(c.validTo)) {
      throw new RimError(`RIM certificate ${cn(c)} is not valid at ${now.toISOString()}`);
    }
  }
  return chain;
}

function signedXmlFor(signer: X509Certificate): SignedXml {
  const sx = new SignedXml({ publicCert: signer.toString() });
  // C14N 1.1 only differs from 1.0 for xml:id / xml:base / xml:lang
  // inheritance, which parseRim rejects before verifying.
  const algs = sx as unknown as {
    CanonicalizationAlgorithms: Record<string, unknown>;
    HashAlgorithms: Record<string, unknown>;
    SignatureAlgorithms: Record<string, unknown>;
  };
  algs.CanonicalizationAlgorithms[C14N11] = algs.CanonicalizationAlgorithms[C14N10];
  algs.HashAlgorithms[SHA384] = class {
    getHash(xml: string) {
      return createHash("sha384").update(xml, "utf8").digest("base64");
    }
    getAlgorithmName() {
      return SHA384;
    }
  };
  algs.SignatureAlgorithms[ECDSA_SHA384] = class {
    verifySignature(signedInfo: string, _key: unknown, sig: string) {
      return cryptoVerify(
        "sha384",
        Buffer.from(signedInfo, "utf8"),
        { key: signer.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(sig, "base64"),
      );
    }
    getAlgorithmName() {
      return ECDSA_SHA384;
    }
  };
  return sx;
}

/**
 * Verifies a RIM's signature and chain, then reads its active measurements.
 * The values come from the parsed DOM, never from the raw text, so content
 * the signature doesn't cover (comments) can't add golden values.
 */
export function parseRim(xml: string, now = new Date()): ParsedRim {
  if (/\bxml:(id|base|lang)\s*=/.test(xml)) throw new RimError("RIM uses xml:id/base/lang (unsupported)");
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (_l, m) => errors.push(String(m)) }).parseFromString(xml, "text/xml");
  if (errors.length || !doc.documentElement) throw new RimError(`malformed RIM XML: ${errors[0] ?? "empty"}`);
  const root = doc.documentElement;
  if (root.localName !== "SoftwareIdentity" || root.namespaceURI !== SWID) throw new RimError("not a SWID RIM");

  const sigs = doc.getElementsByTagNameNS(DSIG, "Signature");
  if (sigs.length !== 1 || sigs[0].parentNode !== root) throw new RimError("RIM must carry exactly one enveloped signature");
  const refs = sigs[0].getElementsByTagNameNS(DSIG, "Reference");
  if (refs.length !== 1 || refs[0].getAttribute("URI") !== "") {
    throw new RimError("RIM signature must cover the whole document");
  }
  const certs = Array.from(sigs[0].getElementsByTagNameNS(DSIG, "X509Certificate")).map((n) => n.textContent ?? "");
  const chain = verifyRimChain(certs, now);
  const signer = chain[0];

  const sx = signedXmlFor(signer);
  sx.loadSignature(sigs[0] as unknown as Node);
  let ok = false;
  try {
    ok = sx.checkSignature(xml);
  } catch (e) {
    throw new RimError(`RIM signature invalid: ${(e as Error).message}`);
  }
  if (!ok) throw new RimError("RIM signature invalid");

  const metas = root.getElementsByTagNameNS(SWID, "Meta");
  if (metas.length !== 1) throw new RimError("RIM has no Meta");
  const version = metas[0].getAttribute("colloquialVersion") ?? "";
  const product = metas[0].getAttribute("product") ?? "";

  const measurements = new Map<number, string[]>();
  for (const r of Array.from(root.getElementsByTagNameNS(SWID, "Resource"))) {
    if (r.getAttribute("type") !== "Measurement" || r.getAttribute("active") !== "True") continue;
    const index = Number(r.getAttribute("index"));
    const n = Number(r.getAttribute("alternatives"));
    if (!Number.isInteger(index) || index < 0 || !Number.isInteger(n) || n < 1) throw new RimError("bad RIM resource");
    if (measurements.has(index)) throw new RimError(`RIM lists index ${index} twice`);
    const values: string[] = [];
    for (let k = 0; k < n; k++) {
      const attr = Array.from(r.attributes).find((a) => a.localName === `Hash${k}`);
      if (!attr || !/^[0-9a-f]{96}$/i.test(attr.value)) throw new RimError(`RIM index ${index} lacks Hash${k}`);
      values.push(attr.value.toLowerCase());
    }
    measurements.set(index, values);
  }
  if (measurements.size === 0) throw new RimError("RIM has no active measurements");
  return { version, product, measurements, signer, chain };
}

/** Compares a verified GPU report with its driver and VBIOS RIMs. */
export function checkGpuAgainstRims(gpu: VerifiedGpu, driver: ParsedRim, vbios: ParsedRim): number {
  if (driver.product !== "GH100" || vbios.product !== "GH100") throw new RimError("RIM is not for GH100");
  if (driver.version !== gpu.driverVersion) {
    throw new RimError(`driver RIM is for ${driver.version}, GPU runs ${gpu.driverVersion}`);
  }
  if (vbios.version.toUpperCase() !== gpu.vbiosVersion.toUpperCase()) {
    throw new RimError(`VBIOS RIM is for ${vbios.version}, GPU runs ${gpu.vbiosVersion}`);
  }
  let checked = 0;
  for (const [name, rim] of [["driver", driver], ["vbios", vbios]] as const) {
    for (const [index, golden] of rim.measurements) {
      if (name === "vbios" && driver.measurements.has(index)) {
        throw new RimError(`driver and VBIOS RIMs both claim index ${index}`);
      }
      const actual = gpu.measurements[index]; // RIM index i is report block i+1
      if (actual === undefined) throw new RimError(`GPU report has no measurement for ${name} index ${index}`);
      if (!golden.includes(actual)) {
        throw new RimError(`GPU ${name} measurement ${index} does not match NVIDIA's reference value`);
      }
      checked++;
    }
  }
  return checked;
}

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Fetches a RIM from NVIDIA's service. Integrity comes from parseRim's signature check. */
export async function fetchRim(id: string, fetchFn: FetchLike = globalThis.fetch): Promise<string> {
  const res = await fetchFn(`${NVIDIA_RIM_SERVICE}/${encodeURIComponent(id)}`);
  if (!res.ok) throw new RimError(`NVIDIA RIM service has no ${id} (HTTP ${res.status})`);
  const body = (await res.json()) as { id?: string; rim?: string };
  if (body.id !== id || typeof body.rim !== "string") throw new RimError(`unexpected RIM service response for ${id}`);
  return Buffer.from(body.rim, "base64").toString("utf8");
}

export interface RimCheckOptions {
  fetch?: FetchLike;
  now?: Date;
  /** RIM XML by ID; filled as RIMs are fetched. */
  cache?: Map<string, string>;
  /** Ask NVIDIA's OCSP responder whether a RIM signing certificate is revoked. Defaults to true. */
  revocation?: boolean;
  ocspFetch?: OcspFetch;
}

export interface RimCheck {
  ids: RimIds;
  checked: number;
}

/** Fetches (or reuses) both RIMs for `gpu` and checks every active measurement. */
export async function verifyGpuRims(gpu: VerifiedGpu, opts: RimCheckOptions = {}): Promise<RimCheck> {
  const ids = rimIdsFor(gpu);
  const load = async (id: string) => {
    let xml = opts.cache?.get(id);
    if (xml === undefined) {
      xml = await fetchRim(id, opts.fetch);
      opts.cache?.set(id, xml);
    }
    return parseRim(xml, opts.now);
  };
  const [driver, vbios] = await Promise.all([load(ids.driver), load(ids.vbios)]);
  const checked = checkGpuAgainstRims(gpu, driver, vbios);
  if (opts.revocation !== false) {
    // Signer, L3 and GH100 CA; the root is pinned. OCSP answers are live, so
    // they're judged by the real clock, not opts.now.
    const o = { fetch: opts.ocspFetch };
    await Promise.all([driver, vbios].map((r) => checkNvidiaRevocation(r.chain, [0, 1, 2], o)));
  }
  return { ids, checked };
}
