/**
 * Amazon SNS signature verification — 12 FR-37 (ADR 0011).
 *
 * SNS signs each message with a certificate it hosts. We fetch that certificate
 * ONLY from an https://sns.<region>.amazonaws.com/…pem URL (the caller vets it),
 * cache it, and verify the RSA signature over AWS's canonical string. SignatureVersion
 * 1 = SHA1, 2 = SHA256. Node crypto only — no SDK.
 */
import { createVerify } from "node:crypto";

const certCache = new Map<string, string>();

async function fetchCert(url: string): Promise<string | null> {
  const cached = certCache.get(url);
  if (cached) return cached;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const pem = await res.text();
  if (!pem.includes("BEGIN CERTIFICATE")) return null;
  if (certCache.size > 20) certCache.clear();
  certCache.set(url, pem);
  return pem;
}

/** Verify `signatureB64` over `stringToSign` with the SNS certificate at `certUrl`. */
export async function verifySnsSignature(args: {
  stringToSign: string;
  signatureB64: string;
  signatureVersion: string;
  certUrl: string;
}): Promise<boolean> {
  const algorithm = args.signatureVersion === "2" ? "RSA-SHA256" : args.signatureVersion === "1" ? "RSA-SHA1" : null;
  if (!algorithm) return false;
  try {
    const pem = await fetchCert(args.certUrl);
    if (!pem) return false;
    const verifier = createVerify(algorithm);
    verifier.update(args.stringToSign, "utf8");
    return verifier.verify(pem, args.signatureB64, "base64");
  } catch {
    return false;
  }
}
