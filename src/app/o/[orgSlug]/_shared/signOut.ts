/**
 * CRM's sign-out, for the sidebar and account-menu buttons and the Figbloom bar: ends CRM's session (a POST), then goes
 * where /api/auth/logout says. With Figbloom sign-in that ends the sign-in page's session too; with the Figbloom bar on
 * (FIGBLOOM_BAR=on) it is the portal's sign-out, for every kind of session (ERP PORTAL_CONTRACT.md 5.4). Otherwise
 * `fallback` runs (the old password sign-out: back to /login).
 */
export async function signOutOfCrm(fallback: () => void): Promise<void> {
  const res = await fetch("/api/auth/logout", { method: "POST" });
  const body = (await res.json().catch(() => null)) as { logoutUrl?: unknown } | null;
  if (typeof body?.logoutUrl === "string") {
    window.location.assign(body.logoutUrl);
    return;
  }
  fallback();
}
