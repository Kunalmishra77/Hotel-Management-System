/**
 * Read the text out of an uploaded OTA voucher PDF (03 FR-OV-4, ADR 0010).
 * NOT a "use server" module — called from the voucher actions only.
 *
 * The PDF is untrusted input: size- and type-checked, page-capped, and read with
 * pdf.js (via unpdf) which only extracts text — no scripts run, nothing is
 * rendered. The text then goes to the pure `parseOtaVoucher`.
 */
import { DomainError, ErrorCode } from "@/lib/errors";
import { parseOtaVoucher, type OtaVoucher } from "./domain/ota-voucher";

export const VOUCHER_MAX_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 10;

function refuse(msg: string): never {
  throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg });
}

/** Validate an uploaded file and return its bytes. */
export async function voucherBytes(file: unknown): Promise<Buffer> {
  if (!(file instanceof Blob) || file.size === 0) refuse("Choose the voucher PDF first.");
  if (file.size > VOUCHER_MAX_BYTES) refuse("That file is too big for a voucher (5 MB max).");
  const bytes = Buffer.from(await file.arrayBuffer());
  // "%PDF-" magic bytes — the file name / type the browser sends can't be trusted.
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") refuse("That isn't a PDF. Upload the voucher PDF from the OTA email.");
  return bytes;
}

/** The voucher's text, pages joined in reading order. */
export async function voucherText(bytes: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > MAX_PAGES) refuse("That PDF has too many pages to be a voucher.");
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  } catch (e) {
    if (e instanceof DomainError) throw e;
    refuse("This PDF couldn't be read. If it's a scanned image, paste the voucher text instead.");
  }
}

/** Validate + read an uploaded voucher PDF into booking fields (refuses unreadable). */
export async function readVoucherPdf(file: unknown): Promise<{ bytes: Buffer; voucher: OtaVoucher }> {
  const bytes = await voucherBytes(file);
  const parsed = parseOtaVoucher(await voucherText(bytes));
  if (!parsed.ok) refuse(parsed.reason);
  return { bytes, voucher: parsed.voucher };
}
