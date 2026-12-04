import { describe, expect, it } from "vitest";
import { sanitizeEmailToMailto, sanitizeLinkTarget, sanitizeTel, sanitizeUrl } from "../src/utils/url";

describe("sanitizeUrl", () => {
  it("accepts http, https, and mailto", () => {
    expect(sanitizeUrl("https://example.com/path")).toBe("https://example.com/path");
    expect(sanitizeUrl("http://example.com")).toBe("http://example.com/");
    expect(sanitizeUrl("mailto:hi@example.com")).toBe("mailto:hi@example.com");
  });

  it("upgrades a bare host to https", () => {
    expect(sanitizeUrl("example.com")).toBe("https://example.com/");
  });

  it("rejects dangerous schemes", () => {
    expect(sanitizeUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeUrl("  JavaScript:alert(1)")).toBeNull();
    expect(sanitizeUrl("file:///etc/passwd")).toBeNull();
  });

  it("rejects empty and control-character inputs", () => {
    expect(sanitizeUrl("")).toBeNull();
    expect(sanitizeUrl("   ")).toBeNull();
    expect(sanitizeUrl(undefined)).toBeNull();
    expect(sanitizeUrl("java\u0000script:alert(1)")).toBeNull();
  });

  it("returns null when the candidate cannot be parsed as a URL", () => {
    // Matches the scheme regex (so it is not prefixed with https://) but is not a valid URL.
    expect(sanitizeUrl("http://")).toBeNull();
  });

  it("routes mailto through the strict email validator (no cc/bcc/body smuggling)", () => {
    expect(sanitizeUrl("mailto:victim@example.com?cc=attacker@evil.com&body=hi")).toBeNull();
    // These have no second literal "@" and no whitespace, so the bare
    // address-shape regex alone would accept them — only the explicit "?"
    // rejection in sanitizeEmailToMailto closes this off.
    expect(sanitizeUrl("mailto:victim@example.com?subject=Invoice&body=wire+funds")).toBeNull();
    expect(sanitizeUrl("mailto:victim@example.com?bcc=attacker%40evil.com")).toBeNull();
    expect(sanitizeUrl("mailto:not-an-address")).toBeNull();
    // A plain address keeps working through the generic field.
    expect(sanitizeUrl("mailto:hi@example.com")).toBe("mailto:hi@example.com");
  });

  it("rejects URLs with embedded credentials (host-spoofing phishing shape)", () => {
    expect(sanitizeUrl("https://accounts.google.com@evil.com/login")).toBeNull();
    expect(sanitizeUrl("https://user:pass@example.com")).toBeNull();
    expect(sanitizeUrl("https://example.com/safe@path")).toBe("https://example.com/safe@path");
  });
});

describe("sanitizeEmailToMailto", () => {
  it("normalizes bare and mailto-prefixed addresses", () => {
    expect(sanitizeEmailToMailto("you@example.com")).toBe("mailto:you@example.com");
    expect(sanitizeEmailToMailto("MAILTO:you@example.com")).toBe("mailto:you@example.com");
    expect(sanitizeEmailToMailto("  you@example.com  ")).toBe("mailto:you@example.com");
  });

  it("rejects empty and implausible addresses", () => {
    expect(sanitizeEmailToMailto("")).toBeNull();
    expect(sanitizeEmailToMailto(undefined)).toBeNull();
    expect(sanitizeEmailToMailto("not-an-email")).toBeNull();
    expect(sanitizeEmailToMailto("two@ats@example.com")).toBeNull();
    expect(sanitizeEmailToMailto("no-tld@example")).toBeNull();
    expect(sanitizeEmailToMailto("spaces in@example.com")).toBeNull();
  });

  it("rejects a query string on the address (mailto header/param injection)", () => {
    // No second "@" and no whitespace, so only the explicit "?" check catches these.
    expect(sanitizeEmailToMailto("victim@example.com?subject=Invoice&body=wire+funds")).toBeNull();
    expect(sanitizeEmailToMailto("victim@example.com?bcc=attacker%40evil.com")).toBeNull();
    expect(sanitizeEmailToMailto("mailto:victim@example.com?cc=attacker@evil.com")).toBeNull();
  });

  it("judges the percent-decoded address too, as a mail client reads it", () => {
    expect(sanitizeEmailToMailto("victim@example.com%3Fbcc=attacker%40evil.com")).toBeNull();
    expect(sanitizeEmailToMailto("victim@example.com%00")).toBeNull();
    expect(sanitizeEmailToMailto("victim%40evil.com@example.com")).toBeNull();
    expect(sanitizeEmailToMailto("broken%E0%A4%A@example.com")).toBeNull();
    expect(sanitizeEmailToMailto("first.last%2Btag@example.com")).toBe("mailto:first.last%2Btag@example.com");
  });

  it("rejects raw control characters", () => {
    expect(sanitizeEmailToMailto("vic\u0000tim@example.com")).toBeNull();
    expect(sanitizeEmailToMailto("victim@exa\u0007mple.com")).toBeNull();
  });
});

describe("sanitizeTel", () => {
  it("normalizes bare and tel-prefixed numbers, stripping separators", () => {
    expect(sanitizeTel("+1234567890")).toBe("tel:+1234567890");
    expect(sanitizeTel("tel:+1234567890")).toBe("tel:+1234567890");
    expect(sanitizeTel("+1 (555) 000-12.34")).toBe("tel:+15550001234");
    expect(sanitizeTel("5550001234")).toBe("tel:5550001234");
  });

  it("rejects empty, alphabetic, too-short, and too-long inputs", () => {
    expect(sanitizeTel("")).toBeNull();
    expect(sanitizeTel(undefined)).toBeNull();
    expect(sanitizeTel("call-me")).toBeNull();
    expect(sanitizeTel("12")).toBeNull();
    expect(sanitizeTel("1234567890123456")).toBeNull();
    expect(sanitizeTel("tel:javascript:alert(1)")).toBeNull();
  });
});

describe("sanitizeLinkTarget", () => {
  it("sanitizes each href kind through its own validator", () => {
    expect(sanitizeLinkTarget({ kind: "url", href: "example.com" })).toEqual({ kind: "url", href: "https://example.com/" });
    expect(sanitizeLinkTarget({ kind: "url", href: "javascript:alert(1)" })).toBeNull();
    expect(sanitizeLinkTarget({ kind: "email", href: "you@example.com" })).toEqual({ kind: "email", href: "mailto:you@example.com" });
    expect(sanitizeLinkTarget({ kind: "email", href: "nope" })).toBeNull();
    expect(sanitizeLinkTarget({ kind: "phone", href: "+123456789" })).toEqual({ kind: "phone", href: "tel:+123456789" });
    expect(sanitizeLinkTarget({ kind: "phone", href: "abc" })).toBeNull();
  });

  it("accepts non-negative integer page indexes only", () => {
    expect(sanitizeLinkTarget({ kind: "page", pageIndex: 0 })).toEqual({ kind: "page", pageIndex: 0 });
    expect(sanitizeLinkTarget({ kind: "page", pageIndex: 3 })).toEqual({ kind: "page", pageIndex: 3 });
    expect(sanitizeLinkTarget({ kind: "page", pageIndex: -1 })).toBeNull();
    expect(sanitizeLinkTarget({ kind: "page", pageIndex: 1.5 })).toBeNull();
  });
});
