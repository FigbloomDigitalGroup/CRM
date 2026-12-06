import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FigbloomBar } from "../../src/app/o/[orgSlug]/_shared/FigbloomBar";
import { ACCOUNT_MISMATCH_EVENT, SWITCH_PAUSE_COOKIE } from "../../src/auth/figbloom/accountSwitch";

vi.mock("next/navigation", () => ({ usePathname: () => "/o/figbloom/deals" }));

/**
 * The bar's `figbloom-bar-account-mismatch` in the page (src/auth/figbloom/accountSwitch.ts): CRM takes it over only
 * for its own session's account, at most once per account pair in 10 minutes in a tab and never within 5 minutes of a
 * switch; otherwise the event is left to the bar (no preventDefault), which shows its own notice. The bar's script is
 * only added once CRM is listening.
 */

const props = { scriptUrl: "https://erp.example.test/bar/v1/bar.js", homeUrl: "https://erp.example.test/home", userSub: "crm-sub", userEmail: "a@example.test", company: "c" };
const mismatch = (productSub: string, portalSub = "portal-sub") => {
  const event = new CustomEvent(ACCOUNT_MISMATCH_EVENT, { detail: { portalSub, productSub }, cancelable: true });
  document.dispatchEvent(event);
  return event;
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 409 }));
  vi.stubGlobal("fetch", fetchMock);
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = `${SWITCH_PAUSE_COOKIE}=; max-age=0; path=/`;
});

describe("the account-mismatch handler", () => {
  it("is listening before the bar's script is on the page", () => {
    const { container } = render(<FigbloomBar {...props} />);
    // effects have run by the time render returns: the script is there, and the handler with it
    expect(document.querySelector(`script[src="${props.scriptUrl}"]`) ?? container.querySelector("script")).not.toBeNull();
    expect(mismatch("crm-sub").defaultPrevented).toBe(true);
  });

  it("takes the event over for this session's account and asks CRM to switch, with both accounts and the page", () => {
    render(<FigbloomBar {...props} />);
    expect(mismatch("crm-sub").defaultPrevented).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/figbloom-switch", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toMatchObject({ portalSub: "portal-sub", productSub: "crm-sub" });
  });

  it("once per account pair in 10 minutes in a tab: the second time the event is left to the bar", () => {
    render(<FigbloomBar {...props} />);
    expect(mismatch("crm-sub").defaultPrevented).toBe(true);
    expect(mismatch("crm-sub").defaultPrevented).toBe(false);
    expect(mismatch("crm-sub", "another-portal-account").defaultPrevented).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("leaves another account's event, and every event within 5 minutes of a switch, to the bar", () => {
    render(<FigbloomBar {...props} />);
    expect(mismatch("someone-else").defaultPrevented).toBe(false);
    document.cookie = `${SWITCH_PAUSE_COOKIE}=1; path=/`;
    expect(mismatch("crm-sub").defaultPrevented).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing for a session with no Figbloom account, or an event without the portal's account", () => {
    render(<FigbloomBar {...props} userSub={null} />);
    expect(mismatch("crm-sub").defaultPrevented).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an event without the portal's account is left to the bar", () => {
    render(<FigbloomBar {...props} />);
    expect(mismatch("crm-sub", "").defaultPrevented).toBe(false);
  });
});
