import "@/ui/ui.css";
import { cookies, headers } from "next/headers";
import { BRAND } from "@/app/_shared/brandAssets";
import { redirect } from "next/navigation";
import { OrganizationUnavailableError, NoActiveMembershipError, UnauthorizedError } from "@/auth/errors";
import { resolveRequestContext, resolveUserContext } from "@/auth/requestContext";
import { unauthenticatedLanding } from "@/auth/twoStep/pending";
import { CRM_URL_HEADER, SWITCH_PAUSE_COOKIE, switchPathFor } from "@/auth/figbloom/accountSwitch";
import { barScriptUrl, figbloomBarEnabled, portalHomeUrl } from "@/auth/figbloom/bar";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { linkSwitchWanted } from "@/services/accountSwitchService";
import { figbloomSubOf } from "@/services/figbloomSignInService";
import { platformTenantIdOf } from "@/services/platformLinkService";
import { isFeatureEnabled } from "@/services/featureService";
import { getMemberContext } from "@/services/meContextService";
import { MemberProvider } from "@/ui/data/member";
import { AppShell } from "@/ui/shell/AppShell";
import { buildNav, buildQuickCreate } from "@/ui/shell/navigation";
import { socialScreensEnabled } from "@/ui/screens/social/enabled";
import { NoFlashScript } from "@/ui/theme/NoFlashScript";
import { RememberAuthTheme } from "@/ui/theme/RememberAuthTheme";
import { ThemeProvider } from "@/ui/theme/ThemeProvider";
import { defaultLook, type LookInput } from "@/ui/theme/resolve";
import { NotificationBell } from "@/ui/screens/home/Notifications";
import { GlobalSearch } from "@/ui/screens/home/Search";
import { ApiProvider } from "@/ui/data/hooks";
import { OrgSwitcher } from "@/ui/screens/orgside/OrgSwitcher";
import { SuspendedScreen } from "@/ui/screens/orgside/SuspendedScreen";
import { FigbloomBar, type FigbloomBarProps } from "./_shared/FigbloomBar";

/** `cover` lets the phone layout's bottom bar and sheets sit above the home indicator (env(safe-area-inset-bottom)). The sign-in pages are unaffected. */
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" } as const;

/**
 * The authenticated frame (F1.01 to F1.04): one call for everything the shell draws (`getMemberContext`, the same data as `GET /api/me/context`),
 * the member's look applied before first paint, a role-aware sidebar, and the top bar with the identity block. Hiding a link a role cannot use is
 * a courtesy; every page and every route still enforces its own permission.
 */
export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;

  let ctx;
  let me;
  try {
    ctx = await resolveRequestContext(orgSlug);
    const identity = await resolveUserContext();
    me = await getMemberContext({ userId: identity.userId, session: identity.session, orgSlug });
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      // A password-verified sign-in waiting for its second step goes to /two-step (FIG-1134); everyone else to sign-in.
      redirect(unauthenticatedLanding(await cookies()));
    }
    // B6.05: the platform has suspended or is offboarding this organisation. Nothing of the app is served, whatever page was asked for.
    if (err instanceof OrganizationUnavailableError) {
      return (
        <ThemeProvider initialLook={defaultLook()} initialDensity={null}>
          <NoFlashScript />
          <ApiProvider>
            <SuspendedScreen organisation={err.organizationName} />
          </ApiProvider>
        </ThemeProvider>
      );
    }
    // a link from Figbloom to an organisation this person isn't in: switch to the account Figbloom is signed in as
    // (src/auth/figbloom/accountSwitch.ts), once per 5 minutes; otherwise the "no access" below, as before
    if (err instanceof NoActiveMembershipError) {
      const next = (await headers()).get(CRM_URL_HEADER);
      const jar = await cookies();
      const to = switchPathFor(next);
      const wanted =
        !!to &&
        (await linkSwitchWanted({ token: jar.get(SESSION_COOKIE_NAME)?.value, paused: !!jar.get(SWITCH_PAUSE_COOKIE)?.value, next }));
      if (to && wanted) redirect(to);
    }
    return (
      <div className="auth-shell">
        <div className="auth-card">
          <p className="error">{err instanceof Error ? err.message : "Access denied."}</p>
        </div>
      </div>
    );
  }

  // The switcher is real (FIG-1133): shown to anyone who belongs to more than one organisation.
  const multiOrg = me.organisations.length > 1;

  const quotesEnabled = await isFeatureEnabled(ctx.organizationId, "quotes.enabled");
  const navInput = { permissionKeys: ctx.permissionKeys, membershipId: ctx.membershipId, quotesEnabled, demoScreens: socialScreensEnabled(), hidden: me.preferences?.sidebar.hidden ?? [] };
  const look: LookInput = me.look
    ? { locked: me.look.locked, toggle: me.look.toggle, colours: me.look.colours }
    : defaultLook();

  // Written in the person's own time zone and hour format (the top bar shows only the sign-in time, never a clock that would go stale).
  const zone = me.timeZone.effective ?? undefined;
  const hour12 = me.preferences?.hourFormat === "H12";
  const clock = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12, timeZone: zone });
  const signedInTime = me.signedIn?.at ? clock(new Date(me.signedIn.at)) : null;
  const secondsLeft = me.session?.secondsLeft ?? null;
  const sessionLeft =
    secondsLeft === null
      ? null
      : secondsLeft >= 3600
        ? `${Math.floor(secondsLeft / 3600)} h ${Math.floor((secondsLeft % 3600) / 60)} min left`
        : `${Math.max(1, Math.floor(secondsLeft / 60))} min left`;

  // Reserved for V2 (support view): the service returns null until a support session is active.
  const support = me.supportView as { by: string; expiresAt: string } | null;

  const session = me.session
    ? {
        expiresAt: me.session.expiresAt,
        warnAt: new Date(Date.parse(me.generatedAt) + me.session.warnInSeconds * 1000).toISOString(),
        canExtend: me.session.canExtend,
      }
    : null;

  // the Figbloom bar (ERP PORTAL_CONTRACT.md 5), only while FIGBLOOM_BAR=on; with it off the page is exactly as before
  let bar: FigbloomBarProps | null = null;
  if (figbloomBarEnabled()) {
    const company = await platformTenantIdOf(ctx.organizationId).catch(() => null);
    const userSub = await figbloomSubOf(me.user.id).catch(() => null);
    bar = { scriptUrl: barScriptUrl(), homeUrl: portalHomeUrl(), userSub, userEmail: me.user.email, company };
  }

  const shell = (
    <ThemeProvider initialLook={look} initialDensity={me.preferences?.density}>
      <NoFlashScript />
      {/* FIG-1591: remembers the theme key on this device so the sign-in pages follow the colour (nothing else is stored). */}
      <RememberAuthTheme />
      {/* The installable app (FIG-791, F4.12): this organisation's own manifest (its name and colours), read with the session cookie. */}
      <link rel="manifest" href={`/api/orgs/${orgSlug}/pwa/manifest`} crossOrigin="use-credentials" />
      <link rel="apple-touch-icon" href={BRAND.appleTouchIcon} />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <MemberProvider
        value={{
          orgSlug,
          membershipId: ctx.membershipId,
          userName: me.user.name,
          roleName: me.role?.name ?? "No role",
          permissionKeys: ctx.permissionKeys,
          timeZone: me.timeZone.effective,
          hour12: me.preferences?.hourFormat === "H12",
        }}
      >
      <AppShell
        orgSlug={orgSlug}
        sections={buildNav(navInput)}
        quickCreate={buildQuickCreate(navInput)}
        initialSidebarCollapsed={me.preferences?.sidebar.collapsed ?? false}
        session={session}
        signedInAt={me.signedIn?.at ?? null}
        search={<GlobalSearch />}
        bell={<NotificationBell />}
        organisationSwitcher={multiOrg ? <OrgSwitcher /> : undefined}
        identity={{
          name: me.user.name,
          email: me.user.email,
          roleName: me.role?.name ?? "No role",
          workspaceLabel: me.role?.workspaceLabel ?? null,
          logoUrl: me.organisation?.logoUrl ?? null,
          organisation: me.organisation?.shownName ?? me.organisation?.name ?? "",
          avatarUrl: me.membership?.avatar.url ?? null,
          signedInLocal: me.signedIn?.local ?? null,
          signedInTime,
          sessionLeft,
          device: me.signedIn?.device ?? null,
          place: me.signedIn?.place ?? null,
          timeZone: me.timeZone.effective,
          organisationTimeZone: me.timeZone.differsFromOrganisation ? me.timeZone.organisation : null,
          supportNotice: support ? `${support.by} is viewing this organisation (read-only) until ${new Date(support.expiresAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone })}.` : null,
          preferencesHref: `/o/${orgSlug}/preferences`,
        }}
      >
        {children}
      </AppShell>
      </MemberProvider>
    </ThemeProvider>
  );
  if (!bar) return shell;
  // the bar on top (48 pixels kept for it from the first paint), CRM's own sidebar and pages under it
  return (
    <>
      <FigbloomBar {...bar} />
      {shell}
    </>
  );
}
