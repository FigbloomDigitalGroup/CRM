import { describe, expect, it } from "vitest";
import { BRAND } from "../src/app/_shared/brandAssets";
import { appBaseUrl, brandedEmailHtml, emailLogoHtml } from "../src/lib/brandMarkup";
import { renderDocumentShell } from "../src/lib/documentShell";

/** FIG-1590: the logo as strings, for system emails and printed documents. */

describe("the logo in system emails", () => {
  it("links the PNG on this deployment's own address, with the name as alt text and a fixed width", () => {
    const html = emailLogoHtml("https://crm.example.test");
    expect(html).toContain(`src="https://crm.example.test${BRAND.logoPng}"`);
    expect(html).toContain('alt="Figbloom CRM"');
    expect(html).toContain('width="150"');
    expect(html).not.toContain("<svg");
  });

  it("builds the address from APP_BASE_URL without a double slash, and falls back to localhost", () => {
    expect(appBaseUrl({ APP_BASE_URL: "https://crm.example.test///" })).toBe("https://crm.example.test");
    expect(appBaseUrl({})).toBe("http://localhost:3000");
  });

  it("keeps the message body intact under the logo", () => {
    const html = brandedEmailHtml('<p>Use this link.</p><p><a href="https://x.test/a?b=1">Go</a></p>', "https://crm.example.test");
    expect(html).toContain('<p>Use this link.</p><p><a href="https://x.test/a?b=1">Go</a></p>');
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("Use this link."));
  });
});

describe("quotes and invoices carry no Figbloom logo (multi-tenant: each organisation's documents are its own)", () => {
  const BASE = { locale: "en", title: "Quote Q-1", organisationName: "Acme Ltd", accent: "#1f6f4a", headingHtml: "<h1>Quote</h1>", brandHtml: "<strong>Acme Ltd</strong>", bodyHtml: "<p>Body</p>", contactHtml: "info@acme.test" } as const;

  it("the document is the organisation's header and footer only, with no Figbloom mark, name or image", () => {
    const html = renderDocumentShell(BASE);
    expect(html).toContain("<header><div><h1>Quote</h1></div><div><strong>Acme Ltd</strong></div></header>");
    expect(html).toContain("<footer><strong>Acme Ltd</strong><br>info@acme.test</footer>");
    expect(html).not.toMatch(/figbloom|<svg|madewith/i);
    expect(html).not.toContain("<script");
  });
});
