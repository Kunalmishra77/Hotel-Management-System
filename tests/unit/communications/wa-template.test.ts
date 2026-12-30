/** 12 FR-32 — WhatsApp template mapping (named vars ↔ Meta's numbered params). */
import { describe, expect, it } from "vitest";
import { metaParam, templateParams, toMetaTemplateText } from "@/features/communications/domain/wa-template";
import { isValidMetaTemplateRef, metaTemplateError, parseProviderTemplate } from "@/lib/messaging/meta-template";
import { metaTemplatePayload } from "@/lib/messaging/meta-cloud";

const BODY = "Hi {{guestName}}, your stay at {{propertyName}} starts {{ checkInDate }}. See you, {{guestName}}!";

describe("toMetaTemplateText", () => {
  it("numbers variables in first-seen order and reuses the number on repeats", () => {
    expect(toMetaTemplateText(BODY)).toEqual({
      text: "Hi {{1}}, your stay at {{2}} starts {{3}}. See you, {{1}}!",
      variables: ["guestName", "propertyName", "checkInDate"],
    });
  });
  it("leaves a body without variables unchanged", () => {
    expect(toMetaTemplateText("Thank you!")).toEqual({ text: "Thank you!", variables: [] });
  });
});

describe("templateParams", () => {
  it("fills Meta's {{1}}..{{n}} in the same order as the Meta text", () => {
    expect(templateParams(BODY, { guestName: "Asha", propertyName: "Woodpecker HK", checkInDate: "2 Jan" })).toEqual(["Asha", "Woodpecker HK", "2 Jan"]);
  });
  it("cleans values Meta would refuse", () => {
    expect(metaParam("Line 1\nLine 2\tend")).toBe("Line 1 Line 2 end");
    expect(metaParam("a      b")).toBe("a   b");
    expect(metaParam("")).toBe("-");
    expect(metaParam(null)).toBe("-");
    expect(metaParam(1250)).toBe("1250");
    expect(metaParam("x".repeat(2000))).toHaveLength(1024);
  });
});

describe("parseProviderTemplate / isValidMetaTemplateRef", () => {
  it("uses the template's language unless one is given", () => {
    expect(parseProviderTemplate("booking_confirmation", "en")).toEqual({ name: "booking_confirmation", language: "en" });
    expect(parseProviderTemplate(" booking_confirmation:en_US ", "en")).toEqual({ name: "booking_confirmation", language: "en_US" });
    expect(parseProviderTemplate("welcome", "")).toEqual({ name: "welcome", language: "en" });
  });
  it("accepts only Meta-style names", () => {
    expect(isValidMetaTemplateRef("booking_confirmation")).toBe(true);
    expect(isValidMetaTemplateRef("booking_confirmation:en_US")).toBe(true);
    expect(isValidMetaTemplateRef("hi_2:hi")).toBe(true);
    expect(isValidMetaTemplateRef("Booking Confirmation")).toBe(false);
    expect(isValidMetaTemplateRef("x:english_language")).toBe(false);
  });
});

describe("metaTemplateError", () => {
  it("maps known codes to a staff-readable reason and unknown to null", () => {
    expect(metaTemplateError(132000)).toMatch(/number of variables/);
    expect(metaTemplateError(132001)).toMatch(/not found/);
    expect(metaTemplateError(999)).toBeNull();
    expect(metaTemplateError(undefined)).toBeNull();
  });
});

describe("metaTemplatePayload", () => {
  it("builds a Cloud API template message with body parameters", () => {
    expect(metaTemplatePayload("+91 98100-00000", "booking_confirmation", "en", ["Asha", "2 Jan"])).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919810000000",
      type: "template",
      template: {
        name: "booking_confirmation",
        language: { code: "en" },
        components: [{ type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "2 Jan" }] }],
      },
    });
  });
  it("omits components for a template with no variables", () => {
    expect(metaTemplatePayload("9810000000", "thanks", "hi", [])).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "919810000000", type: "template", template: { name: "thanks", language: { code: "hi" } },
    });
  });
});
