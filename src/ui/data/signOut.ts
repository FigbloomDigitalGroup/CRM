/**
 * Where to go after `logout` (ERP PORTAL_CONTRACT.md 5.4; /api/auth/logout). With Figbloom sign-in or the Figbloom bar on, the
 * answer carries `logoutUrl`, so the sign-in page's session (or the portal's) ends too; otherwise it is the plain `{ ok: true }`
 * and the caller goes back to /login as before. Returns true when it sent the browser away.
 */
export function followLogoutUrl(result: unknown): boolean {
  const url = (result as { logoutUrl?: unknown } | null | undefined)?.logoutUrl;
  if (typeof url !== "string") return false;
  window.location.assign(url);
  return true;
}
