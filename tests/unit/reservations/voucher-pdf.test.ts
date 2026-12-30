/** Uploaded voucher file guards (03 FR-OV-4): only a real, small PDF is read. */
import { describe, expect, it } from "vitest";
import { VOUCHER_MAX_BYTES, voucherBytes } from "@/features/reservations/voucher-pdf";

const blob = (s: string | Uint8Array<ArrayBuffer>) => new Blob([s]);

describe("voucherBytes", () => {
  it("accepts a file that starts with %PDF-", async () => {
    const b = await voucherBytes(blob("%PDF-1.7\n..."));
    expect(b.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
  it("refuses a non-PDF even if it is named .pdf", async () => {
    await expect(voucherBytes(blob("<html>not a pdf</html>"))).rejects.toThrow(/isn't a PDF/);
  });
  it("refuses an empty or missing file", async () => {
    await expect(voucherBytes(blob(""))).rejects.toThrow(/Choose the voucher PDF/);
    await expect(voucherBytes(null)).rejects.toThrow(/Choose the voucher PDF/);
  });
  it("refuses a file over 5 MB", async () => {
    await expect(voucherBytes(blob(new Uint8Array(VOUCHER_MAX_BYTES + 1)))).rejects.toThrow(/too big/);
  });
});
