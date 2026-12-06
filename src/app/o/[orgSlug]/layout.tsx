import { canUseResource } from "@/auth/permissions";
import { redirect } from "next/navigation";
import { hasPermission } from "@/auth/context";
import { NoActiveMembershipError, UnauthorizedError } from "@/auth/errors";
import { cookies, headers } from "next/headers";
import { CRM_URL_HEADER, SWITCH_PAUSE_COOKIE, switchPathFor } from "@/auth/figbloom/accountSwitch";
import { SESSION_COOKIE_NAME } from "@/auth/session";
import { linkSwitchWanted } from "@/services/accountSwitchService";
import { resolveRequestContext } from "@/auth/requestContext";
import { adminDb } from "@/db/adminClient";
import { LogoutButton } from "./LogoutButton";
import { Sidebar } from "./_shared/Sidebar";
import { ThemeToggle } from "./_shared/ThemeToggle";
import { NotificationBell } from "./_shared/NotificationBell";
import { GlobalSearch } from "./_shared/GlobalSearch";
import { IconChevronDown } from "./_shared/icons";
import { FigbloomBar, type FigbloomBarProps } from "./_shared/FigbloomBar";
import { barScriptUrl, figbloomBarEnabled, portalHomeUrl } from "@/auth/figbloom/bar";
import { platformTenantIdOf } from "@/services/platformLinkService";

export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;

  let ctx;
  try {
    ctx = await resolveRequestContext(orgSlug);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      redirect("/login");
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
          <p className="error">
            {err instanceof Error ? err.message : "Access denied."}
          </p>
        </div>
      </div>
    );
  }

  const user = await adminDb.user.findUniqueOrThrow({
    where: { id: ctx.userId },
  });

  // Hiding a link the role can't use is a usability nicety, not a security
  // boundary -- every page still enforces its own permission check
  // server-side regardless of what the nav shows.
  const canViewLeads =
    hasPermission(ctx, "leads.view.own") ||
    hasPermission(ctx, "leads.view.all");
  const canViewDeals = canUseResource(ctx, "deals");
  const canViewTasks =
    hasPermission(ctx, "tasks.view.own") ||
    hasPermission(ctx, "tasks.view.all");
  const canViewReports =
    hasPermission(ctx, "reporting.view.own") ||
    hasPermission(ctx, "reporting.view.all");
  const canViewCompanies = hasPermission(ctx, "companies.view");
  const canViewContacts = hasPermission(ctx, "contacts.view");

  const roleName = ctx.roleKey
    .split("_")
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(" ");

  const now = new Date();
  // Intl doesn't reliably insert the weekday/date comma across runtimes --
  // built explicitly so it always reads "Thursday, 8 October · 10:04".
  const weekday = now.toLocaleDateString("en-GB", { weekday: "long" });
  const dayMonth = now.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  const time = now.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const datetime = `${weekday}, ${dayMonth} · ${time}`;

  // the Figbloom bar (ERP PORTAL_CONTRACT.md 5), only while FIGBLOOM_BAR=on; with it off the page is exactly as before
  let bar: FigbloomBarProps | null = null;
  if (figbloomBarEnabled()) {
    const company = await platformTenantIdOf(ctx.organizationId).catch(() => null);
    bar = { scriptUrl: barScriptUrl(), homeUrl: portalHomeUrl(), userSub: user.identitySub, userEmail: user.email, company };
  }

  const shell = (
    <div className={bar ? "app-shell below-figbloom-bar" : "app-shell"}>
      <Sidebar
        orgSlug={orgSlug}
        userName={user.name}
        roleName={roleName}
        canViewLeads={canViewLeads}
        canViewDeals={canViewDeals}
        canViewTasks={canViewTasks}
        canViewReports={canViewReports}
        canViewCompanies={canViewCompanies}
        canViewContacts={canViewContacts}
        logoutButton={<LogoutButton />}
      />
      <div className="main">
        <header className="topbar">
          <div>
            <p className="topbar-datetime">{datetime}</p>
          </div>
          <div className="topbar-search">
            <GlobalSearch orgSlug={orgSlug} />
          </div>
          <div className="topbar-right">
            <NotificationBell orgSlug={orgSlug} />
            <ThemeToggle />
            <details className="account-menu">
              <summary>
                <span className="pill">
                  <span className="avatar">
                    {user.name.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  {user.name}
                  <IconChevronDown />
                </span>
              </summary>
              <div className="account-menu-panel">
                <div className="account-menu-name">{user.name}</div>
                <div className="account-menu-role">{roleName}</div>
                <LogoutButton withLabel />
              </div>
            </details>
          </div>
        </header>
        <div className="page">{children}</div>
      </div>
    </div>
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
