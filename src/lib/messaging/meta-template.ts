/**
 * Meta WhatsApp template reference + error reasons — 12 FR-32. PURE.
 * Provider knowledge (Meta's naming rules and error codes), so it lives with the
 * adapter in lib/messaging; the feature's mapping of OUR variables lives in
 * features/communications/domain/wa-template.ts.
 */

/** `providerTemplateId` = "name" or "name:lang" (e.g. "booking_confirmation:en_US"). */
export function parseProviderTemplate(providerTemplateId: string, fallbackLanguage: string): { name: string; language: string } {
  const [rawName, rawLang] = providerTemplateId.trim().split(":");
  return { name: (rawName ?? "").trim(), language: (rawLang ?? "").trim() || fallbackLanguage || "en" };
}

/** Meta template names: lowercase letters, digits and underscores only. */
export function isValidMetaTemplateRef(providerTemplateId: string): boolean {
  return /^[a-z0-9_]{1,512}(:[A-Za-z]{2,3}(_[A-Za-z]{2,4})?)?$/.test(providerTemplateId.trim());
}

/** Staff-readable reason for Meta's template error codes (no PII). */
export function metaTemplateError(code: number | null | undefined): string | null {
  switch (code) {
    case 132000: return "WhatsApp template has a different number of variables than the one approved on Meta.";
    case 132001: return "WhatsApp template name or language not found on Meta — check the template name.";
    case 132005: return "WhatsApp template text is too long after filling the variables.";
    case 132007: return "WhatsApp template was rejected by Meta's content policy.";
    case 132012: return "WhatsApp template variables are in the wrong format.";
    case 132015: return "WhatsApp template is paused on Meta (low quality).";
    case 132016: return "WhatsApp template is disabled on Meta.";
    case 131026: return "This number is not on WhatsApp.";
    case 131047: return "WhatsApp 24-hour window closed — only an approved template can be sent now.";
    default: return null;
  }
}
