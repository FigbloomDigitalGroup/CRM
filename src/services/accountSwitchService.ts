import { adminDb } from "../db/adminClient";
import { lookupSession, revokeSession } from "../auth/session";
import { safeNext } from "../auth/figbloom/settings";
import { autoSignInEnabled } from "../auth/figbloom/autoSignIn";
import type { SwitchMode } from "../auth/figbloom/attemptCookie";
import type { FigbloomIdentity } from "../auth/figbloom/oidc";
import { organizationForTenant } from "./platformLinkService";
import { recordAuthAuditEvent } from "./authAudit";

/**
 * The server side of switching CRM to the portal's account (src/auth/figbloom/accountSwitch.ts). CRM's session is only
 * ever replaced by an account that can get into CRM (the page's organisation for a link, any organisation for the
 * bar); otherwise it is kept. Only CRM's own session ends.
 */

/** The active session behind a cookie, with its user's Figbloom sub; null when there is none. */
export async function activeSessionOf(token: string | undefined | null): Promise<{ userId: string; identitySub: string | null } | null> {
  const found = await lookupSession(token);
  if (found.state !== "active") return null;
  const user = await adminDb.user.findUnique({ where: { id: found.userId }, select: { identitySub: true } });
  return user ? { userId: found.userId, identitySub: user.identitySub } : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The platform company a page from Figbloom names (?figbloom_company=), when it is a real company id (a UUID). */
export function figbloomCompanyOf(next: string | null): string | null {
  const path = safeNext(next);
  if (!path) return null;
  const company = new URL(path, "http://crm.invalid").searchParams.get("figbloom_company")?.trim() ?? "";
  return UUID.test(company) ? company : null;
}

/** The organisation a page from Figbloom asks for: /o/<slug>, else the platform company in ?figbloom_company=. */
export async function organizationOfLink(next: string | null): Promise<string | null> {
  const path = safeNext(next);
  if (!path) return null;
  const url = new URL(path, "http://crm.invalid");
  const slug = /^\/o\/([^/?#]+)/.exec(url.pathname)?.[1];
  if (slug) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(slug);
    } catch {
      return null;
    }
    return (await adminDb.organization.findUnique({ where: { slug: decoded }, select: { id: true } }))?.id ?? null;
  }
  const company = figbloomCompanyOf(path);
  return company ? await organizationForTenant(company).catch(() => null) : null;
}

/** Whether a CRM user has an ACTIVE membership in that organisation, or in any when `organizationId` is undefined. */
async function activeMember(userId: string, organizationId?: string): Promise<boolean> {
  return (await adminDb.membership.count({ where: { userId, status: "ACTIVE", ...(organizationId ? { organizationId } : {}) } })) > 0;
}

/**
 * Whether a link from Figbloom (`next`, with ?figbloom_company=) should try a switch: the session is active and its
 * person has no active membership in the organisation asked for. False whenever any of that can't be shown, so the
 * page simply shows what it would have.
 */
export async function switchNeededForLink(token: string | undefined | null, next: string | null): Promise<boolean> {
  const path = safeNext(next);
  if (!path || !figbloomCompanyOf(path)) return false;
  const session = await activeSessionOf(token);
  if (!session) return false;
  const organizationId = await organizationOfLink(path);
  return !!organizationId && !(await activeMember(session.userId, organizationId));
}

/**
 * The one decision for a ?figbloom_company= page, shared by the organisation layout, "/" and the switch route: try a
 * switch only with automatic sign-in on, outside the pause, and when switchNeededForLink says so.
 */
export async function linkSwitchWanted(input: { token: string | undefined | null; paused: boolean; next: string | null }): Promise<boolean> {
  if (!autoSignInEnabled() || input.paused) return false;
  return switchNeededForLink(input.token, input.next);
}

/** Whether this user can open the page a link asks for (an active member of its organisation; true when it names none). */
export async function userCanOpenLink(userId: string, next: string | null): Promise<boolean> {
  const organizationId = await organizationOfLink(next);
  return !organizationId || (await activeMember(userId, organizationId));
}

/** For the bar: whether the portal's account (its Figbloom sub) is a CRM user with an active membership anywhere. */
export async function portalAccountCanEnter(portalSub: string): Promise<boolean> {
  if (!portalSub) return false;
  const user = await adminDb.user.findUnique({ where: { identitySub: portalSub }, select: { id: true, status: true } });
  return !!user && user.status === "ACTIVE" && (await activeMember(user.id));
}

/**
 * At the callback of a switch: the CRM user the new Figbloom account signs in as (by its sub, or by its verified email
 * when that user isn't linked yet, as sign-in links them), if it can get in: an active account with an active
 * membership in the link's organisation ("link") or in any ("any"). Null when it can't: CRM's session is then kept.
 */
export async function switchTargetUser(identity: FigbloomIdentity, mode: SwitchMode, next: string | null): Promise<string | null> {
  const user =
    (await adminDb.user.findUnique({ where: { identitySub: identity.sub }, select: { id: true, status: true } })) ??
    (identity.email && identity.emailVerified
      ? await adminDb.user.findFirst({
          where: { email: { equals: identity.email, mode: "insensitive" }, identitySub: null },
          select: { id: true, status: true },
        })
      : null);
  if (!user || user.status !== "ACTIVE") return null;
  if (mode === "any") return (await activeMember(user.id)) ? user.id : null;
  const organizationId = await organizationOfLink(next);
  return organizationId && (await activeMember(user.id, organizationId)) ? user.id : null;
}

/** Ends CRM's previous session (only this one) once the new account is in, audited like a sign-out. */
export async function endSessionForSwitch(token: string, why: SwitchMode): Promise<void> {
  const session = await activeSessionOf(token);
  await revokeSession(token, "SIGNED_OUT");
  if (session) await recordAuthAuditEvent(session.userId, "auth.logout", { via: "figbloom-account-switch", why });
}
