/** 12 FR-38/39 — WhatsApp header / footer / buttons: Meta rules, Meta version, send values, Cloud API components. */
import { describe, expect, it } from "vitest";
import {
  headerPlan,
  isEmptyLayout,
  layoutProblem,
  metaLayoutVersion,
  readButtonParams,
  waSendValues,
  type WaLayout,
} from "@/features/communications/domain/wa-layout";
import { decideAutoReply, DEFAULT_WHATSAPP_SETTINGS } from "@/features/communications/domain/auto-reply";
import { readWaLayout } from "@/features/communications/schema";
import { metaTemplateComponents, metaTemplatePayload } from "@/lib/messaging/meta-cloud";

const FULL: WaLayout = {
  header: { kind: "TEXT", text: "Welcome {{guestName}}" },
  footer: "Woodpecker Apartments",
  buttons: [
    { kind: "QUICK_REPLY", text: "Stop promotions" },
    { kind: "URL", text: "View booking", url: "https://woodpeckerapartment.io/b/{{bookingRef}}" },
    { kind: "PHONE", text: "Call us", phone: "+91 98765 43210" },
    { kind: "URL", text: "Map", url: "https://maps.app.goo.gl/abc" },
  ],
};

describe("layoutProblem (Meta's limits)", () => {
  it("accepts a valid full layout", () => {
    expect(layoutProblem(FULL)).toBeNull();
  });
  it("rejects a header with two variables or over 60 chars", () => {
    expect(layoutProblem({ header: { kind: "TEXT", text: "{{a}} {{b}}" } })).toMatch(/only one/);
    expect(layoutProblem({ header: { kind: "TEXT", text: "x".repeat(61) } })).toMatch(/60/);
  });
  it("requires https media links", () => {
    expect(layoutProblem({ header: { kind: "IMAGE", url: "http://x.com/a.jpg" } })).toMatch(/https/);
    expect(layoutProblem({ header: { kind: "IMAGE", url: "https://x.com/a.jpg" } })).toBeNull();
  });
  it("rejects a variable in the footer or button text", () => {
    expect(layoutProblem({ footer: "Hi {{guestName}}" })).toMatch(/Footer/);
    expect(layoutProblem({ buttons: [{ kind: "QUICK_REPLY", text: "Hi {{x}}" }] })).toMatch(/Button 1/);
  });
  it("allows a URL variable only at the very end", () => {
    expect(layoutProblem({ buttons: [{ kind: "URL", text: "Go", url: "https://x.com/{{id}}/pay" }] })).toMatch(/very end/);
    expect(layoutProblem({ buttons: [{ kind: "URL", text: "Go", url: "https://x.com/?id={{id}}" }] })).toBeNull();
  });
  it("enforces button counts and text length", () => {
    const url = { kind: "URL" as const, text: "a", url: "https://x.com" };
    expect(layoutProblem({ buttons: [url, url, url] })).toMatch(/2 website/);
    const phone = { kind: "PHONE" as const, text: "a", phone: "+919876543210" };
    expect(layoutProblem({ buttons: [phone, phone] })).toMatch(/1 call/);
    expect(layoutProblem({ buttons: [{ kind: "QUICK_REPLY", text: "x".repeat(26) }] })).toMatch(/25/);
    expect(layoutProblem({ buttons: [{ kind: "PHONE", text: "Call", phone: "abc" }] })).toMatch(/country code/);
  });
  it("treats no header, footer or buttons as empty", () => {
    expect(isEmptyLayout({ header: null, footer: "  ", buttons: [] })).toBe(true);
    expect(isEmptyLayout(FULL)).toBe(false);
  });
});

describe("metaLayoutVersion", () => {
  it("lists every part with Meta's numbering and samples", () => {
    const parts = metaLayoutVersion(FULL);
    expect(parts[0]).toEqual({ part: "Header (Text)", value: "Welcome {{1}}", sample: "{{1}} = guestName" });
    expect(parts).toContainEqual({ part: "Footer", value: "Woodpecker Apartments" });
    expect(parts).toContainEqual({ part: "Button 2 (Visit website, Dynamic)", value: "View booking → https://woodpeckerapartment.io/b/{{1}}", sample: "{{1}} = bookingRef" });
    expect(parts).toContainEqual({ part: "Button 4 (Visit website, Static)", value: "Map → https://maps.app.goo.gl/abc" });
  });
  it("describes the bill PDF header", () => {
    expect(metaLayoutVersion({ header: { kind: "BILL_PDF" } })[0]?.part).toBe("Header (Document)");
  });
});

describe("waSendValues", () => {
  it("captures the header value and URL-encoded dynamic button values by button index", () => {
    expect(waSendValues(FULL, { guestName: "Asha\nRao", bookingRef: "WP 12/3" })).toEqual({
      headerText: "Asha Rao",
      buttonParams: [{ index: 1, text: "WP%2012%2F3" }],
    });
  });
  it("returns nothing for no layout", () => {
    expect(waSendValues(null, {})).toEqual({});
  });
});

describe("headerPlan", () => {
  it("static text needs no parameter; a variable header uses the captured value", () => {
    expect(headerPlan({ header: { kind: "TEXT", text: "Hello" } }, undefined)).toEqual({ type: "none" });
    expect(headerPlan(FULL, "Asha")).toEqual({ type: "text", text: "Asha" });
  });
  it("media headers send the link; the bill header asks for the bill", () => {
    expect(headerPlan({ header: { kind: "IMAGE", url: " https://x.com/a.jpg " } }, undefined)).toEqual({ type: "image", link: "https://x.com/a.jpg" });
    expect(headerPlan({ header: { kind: "BILL_PDF" } }, undefined)).toEqual({ type: "bill" });
  });
});

describe("stored layout + payload readers", () => {
  it("reads a valid stored layout and drops a malformed one", () => {
    expect(readWaLayout(FULL)).toEqual(FULL);
    expect(readWaLayout({ header: { kind: "GIF" } })).toBeNull();
    expect(readWaLayout(null)).toBeNull();
  });
  it("keeps only well-formed button params", () => {
    expect(readButtonParams([{ index: 1, text: "a" }, { index: "x", text: "b" }, null])).toEqual([{ index: 1, text: "a" }]);
    expect(readButtonParams("nope")).toBeUndefined();
  });
});

describe("Cloud API components", () => {
  it("builds header, body and dynamic URL button components in Meta's shape", () => {
    expect(metaTemplateComponents(["Asha"], { type: "text", text: "Asha" }, [{ index: 1, text: "WP12" }])).toEqual([
      { type: "header", parameters: [{ type: "text", text: "Asha" }] },
      { type: "body", parameters: [{ type: "text", text: "Asha" }] },
      { type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: "WP12" }] },
    ]);
  });
  it("sends an image by link and an uploaded bill by media id + filename", () => {
    expect(metaTemplateComponents([], { type: "image", link: "https://x.com/a.jpg" })).toEqual([
      { type: "header", parameters: [{ type: "image", image: { link: "https://x.com/a.jpg" } }] },
    ]);
    expect(metaTemplateComponents([], { type: "document", id: "MEDIA1", filename: "WASPL-853.pdf" })).toEqual([
      { type: "header", parameters: [{ type: "document", document: { id: "MEDIA1", filename: "WASPL-853.pdf" } }] },
    ]);
  });
  it("leaves out components when a template has nothing to fill", () => {
    const p = metaTemplatePayload("9876543210", "hello", "en", []) as { template: Record<string, unknown> };
    expect(p.template.components).toBeUndefined();
  });
});

describe("Stop promotions button", () => {
  it("a tapped 'Stop promotions' opts out like STOP", () => {
    const s = { ...DEFAULT_WHATSAPP_SETTINGS, enabled: false };
    const base = { settings: s, lastAutoReplyAt: null, lastStaffReplyAt: null, now: new Date("2026-12-30T04:30:00Z") };
    expect(decideAutoReply({ ...base, text: "Stop promotions" })).toEqual({ kind: "stop" });
    expect(decideAutoReply({ ...base, text: "  stop   PROMOTIONS " })).toEqual({ kind: "stop" });
  });
});
