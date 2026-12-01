import { canUseResource, resolveScope } from "@/auth/permissions";
import { canViewTeamPage } from "@/auth/teamAccess";
import type { NavIcon, NavItem, NavSection, QuickCreateItem } from "./navModel";
import { unreadSocialThreads } from "@/ui/screens/social/demo/data";
import { SETTINGS_ROOT } from "@/lib/settingsLinks";

/**
 * The shell's navigation (F1.03), from the design's navigation map. A pure function of the person's permissions, so "each role sees only the
 * navigation the matrix allows" is a unit test over the real permission matrix, not a screenshot. It never looks at a role name: what you
 * see follows what you can do (hard rule on role literals).
 *
 * Hiding a link a person cannot use is a courtesy, never the security boundary: every page and every API route checks the same permission
 * itself and answers with the explained no-access.
 */

export type { NavIcon, NavItem, NavSection, QuickCreateItem } from "./navModel";

export interface NavInput {
  permissionKeys: readonly string[];
  membershipId: string;
  /** Counts the owning screens provide, by item key. */
  badges?: Partial<Record<string, number>>;
  /** True where the demo-data screens (Forecast, Approvals) exist: outside production, or when they are switched on. Without it their links are not drawn. */
  demoScreens?: boolean;
  /** Pages the member chose to hide from their own sidebar (Preferences, B1.08). The dashboard can never be hidden. */
  hidden?: readonly string[];
  /**
   * UC-R2: whether the organisation's `quotes.enabled` toggle is on (the layout resolves it). Left out means on, so the permission keys alone decide;
   * `false` hides the Quotes link and the New quote entry. Invoices do not depend on it (their keys are V1 keys).
   */
  quotesEnabled?: boolean;
}

interface Def {
  section: string;
  key: string;
  label: (ctx: NavInput) => string;
  path: string;
  icon: NavIcon;
  tint: NavItem["tint"];
  allowed: (ctx: NavInput) => boolean;
  /** False until the screen exists (M7 to M9 switch these on as they land), so the nav never links to a page that is not there. */
  built: boolean;
  /** A screen that exists only on demo data for now (docs/RESTRUCTURE_LOG.md): its link is drawn only when `demoScreens` is on, so production never links to a 404. */
  demo?: boolean;
  exact?: boolean;
}

const has = (c: NavInput, key: string) => c.permissionKeys.includes(key);
const quotesOn = (c: NavInput) => c.quotesEnabled !== false;
const any = (c: NavInput, ...keys: string[]) => keys.some((k) => has(c, k));

const SECTIONS: { key: string; label: (c: NavInput) => string; bottom?: boolean; collapsible?: boolean; icon?: NavIcon }[] = [
  { key: "overview", label: () => "Overview" },
  // Delivery and Finance see won deals only (provisional departure), and the design calls their section "Pipeline".
  { key: "workspace", label: (c) => (resolveScope(c, "deals", "view").scope === "read-only" && !has(c, "leads.view.own") && !has(c, "leads.view.all") ? "Pipeline" : "Sales workspace") },
  // Social media (UC-S4 to UC-S6, demo data): its own group between the Sales workspace and Customers, for holders of social.view.
  { key: "social", label: () => "Social media" },
  { key: "customers", label: () => "Customers" },
  // F6.20: one dropdown for every way of talking. Conversations moved here from Customers (same page, same route); Mail, Chat and Video
  // Conference are V1.1 screens on demo data (docs/COMMUNICATION_HUB_SCOPE.md).
  { key: "communication", label: () => "Communication", collapsible: true, icon: "communication" },
  { key: "after-sale", label: () => "After the sale" },
  { key: "insights", label: () => "Insights & settings", bottom: true },
];

const DEFS: Def[] = [
  { section: "overview", key: "dashboard", label: (c) => (has(c, "mywork.view") ? "My work" : "Dashboard"), path: "", icon: "dashboard", tint: "w", allowed: () => true, built: true, exact: true },
  { section: "workspace", key: "leads", label: () => "Leads", path: "/leads", icon: "leads", tint: "g", allowed: (c) => any(c, "leads.view.own", "leads.view.all", "leads.view.shared"), built: true },
  {
    section: "workspace",
    key: "deals",
    label: (c) => (resolveScope(c, "deals", "view").scope === "read-only" ? "Won deals" : "Deals"),
    path: "/deals",
    icon: "deals",
    tint: "g",
    allowed: (c) => canUseResource(c, "deals"),
    built: true,
  },
  // UC-R2: Quotes sits under Deals (the design's order) for holders of quotes.view. The page checks the same permission and the API repeats it.
  { section: "workspace", key: "quotes", label: () => "Quotes", path: "/quotes", icon: "quotes", tint: "g", allowed: (c) => has(c, "quotes.view") && quotesOn(c), built: true },
  { section: "workspace", key: "tasks", label: () => "Tasks", path: "/tasks", icon: "tasks", tint: "g", allowed: (c) => any(c, "tasks.view.own", "tasks.view.all"), built: true },
  { section: "workspace", key: "calendar", label: () => "Calendar", path: "/calendar", icon: "calendar", tint: "g", allowed: (c) => any(c, "tasks.view.own", "tasks.view.all"), built: true },
  // Social media (demo data, drawn only where demo screens are on): five pages, gated by social.view (Publishing also needs social.publish).
  { section: "social", key: "social", label: () => "Social overview", path: "/social", icon: "social", tint: "g", allowed: (c) => has(c, "social.view"), built: true, demo: true, exact: true },
  { section: "social", key: "social-inbox", label: () => "Unified inbox", path: "/social/inbox", icon: "conversations", tint: "g", allowed: (c) => has(c, "social.view"), built: true, demo: true },
  { section: "social", key: "social-publishing", label: () => "Publishing", path: "/social/publishing", icon: "calendar", tint: "g", allowed: (c) => has(c, "social.view") && has(c, "social.publish"), built: true, demo: true },
  { section: "social", key: "social-campaigns", label: () => "Campaigns", path: "/social/campaigns", icon: "forecast", tint: "g", allowed: (c) => has(c, "social.view"), built: true, demo: true },
  { section: "social", key: "social-analytics", label: () => "Social analytics", path: "/social/analytics", icon: "reports", tint: "g", allowed: (c) => has(c, "social.view"), built: true, demo: true },
  // Team (P2-15): Management only today; `canViewTeamPage` is the one place the rule lives (a Head of Sales joins it later).
  { section: "workspace", key: "team", label: () => "Team", path: "/team", icon: "contacts", tint: "g", allowed: (c) => canViewTeamPage(c.permissionKeys), built: true },
  // Audit history: every change made in the organisation, for the holders of audit.view (Management). Right after Team, so the director finds it without opening Settings.
  { section: "workspace", key: "audit", label: () => "Audit history", path: "/audit", icon: "audit", tint: "g", allowed: (c) => has(c, "audit.view"), built: true },
  // V1.1 commercial screens (M10, demo data): the permissions below are stripped until the organisation's release reaches V1.1.
  { section: "customers", key: "companies", label: () => "Companies", path: "/companies", icon: "companies", tint: "o", allowed: (c) => has(c, "companies.view"), built: true },
  { section: "customers", key: "contacts", label: () => "Contacts", path: "/contacts", icon: "contacts", tint: "o", allowed: (c) => has(c, "contacts.view"), built: true },
  { section: "communication", key: "conversations", label: () => "Conversations", path: "/conversations", icon: "conversations", tint: "o", allowed: (c) => has(c, "communications.view"), built: true },
  // Mail needs the right to send (communications.create), so read-only roles are not offered a screen they cannot use; Chat is for every member of the organisation (a platform identity has no keys);
  // meetings follow the calendar's task permission. B6.26 (FIG-1384) replaces these with their own permission keys when the API lands.
  { section: "communication", key: "mail", label: () => "Mail", path: "/mail", icon: "mail", tint: "o", allowed: (c) => has(c, "mail.use"), built: true },
  { section: "communication", key: "chat", label: () => "Chat", path: "/chat", icon: "chat", tint: "o", allowed: (c) => has(c, "chat.view"), built: true },
  { section: "communication", key: "video", label: () => "Video Conference", path: "/video", icon: "video", tint: "o", allowed: (c) => has(c, "meetings.schedule"), built: true },
  { section: "after-sale", key: "handoffs", label: () => "Handoffs", path: "/handoffs", icon: "handoffs", tint: "o", allowed: (c) => any(c, "handoff.manage", "deals.handoff"), built: true },
  { section: "after-sale", key: "renewals", label: () => "Renewals", path: "/renewals", icon: "renewals", tint: "o", allowed: (c) => has(c, "company_services.manage"), built: true },
  // UC-R2: Invoices above Payments, for holders of invoices.view. The page (UC-R7) lives at /o/{org}/invoices.
  { section: "after-sale", key: "invoices", label: () => "Invoices", path: "/invoices", icon: "invoices", tint: "o", allowed: (c) => has(c, "invoices.view"), built: true },
  { section: "after-sale", key: "payments", label: () => "Payments", path: "/payments", icon: "payments", tint: "o", allowed: (c) => has(c, "finance.view.payments"), built: true },
  { section: "insights", key: "forecast", label: () => "Forecast & targets", path: "/forecast", icon: "forecast", tint: "o", allowed: (c) => any(c, "forecast.view.all", "quotes.create", "reporting.view.own", "reporting.view.all"), built: true },
  // The design lists Approvals for people who approve quotes only; quotes themselves are reached from a deal, so they have no sidebar link.
  { section: "insights", key: "approvals", label: () => "Approvals", path: "/approvals", icon: "handoffs", tint: "o", allowed: (c) => has(c, "quotes.approve"), built: true },
  {
    section: "insights",
    key: "reports",
    label: (c) => (has(c, "reporting.view.all") ? "Reports" : "My metrics"),
    path: "/reports",
    icon: "reports",
    tint: "o",
    allowed: (c) => any(c, "reporting.view.own", "reporting.view.all"),
    built: true,
  },
  { section: "insights", key: "preferences", label: () => "Preferences", path: "/preferences", icon: "preferences", tint: "o", allowed: () => true, built: true },
  // Preferences (M9) holds every member's own settings, so Settings is only for the people who manage the organisation.
  { section: "insights", key: "settings", label: () => "Settings", path: SETTINGS_ROOT, icon: "settings", tint: "o", allowed: (c) => has(c, "configuration.manage"), built: true },
];

export function buildNav(input: NavInput): NavSection[] {
  return SECTIONS.map((s) => ({
    key: s.key,
    label: s.label(input),
    bottom: s.bottom,
    collapsible: s.collapsible,
    icon: s.icon,
    items: DEFS.filter((d) => d.section === s.key && d.built && (!d.demo || input.demoScreens) && d.allowed(input) && !(d.key !== "dashboard" && input.hidden?.includes(d.key))).map<NavItem>((d) => ({
      key: d.key,
      label: d.label(input),
      path: d.path,
      icon: d.icon,
      tint: d.tint,
      exact: d.exact,
      badge: input.badges?.[d.key] || (d.key === "social-inbox" ? unreadSocialThreads() : undefined) || undefined,
    })),
  })).filter((s) => s.items.length > 0);
}

/** The Quick create menu: only what the person may create. Archived or read-only contexts disable the whole menu with a reason (see `QuickCreate`). */
export function buildQuickCreate(input: NavInput): QuickCreateItem[] {
  const out: QuickCreateItem[] = [];
  if (has(input, "leads.create")) out.push({ key: "lead", label: "New lead", path: "/leads" });
  if (has(input, "contacts.create")) out.push({ key: "contact", label: "New contact", path: "/contacts" });
  if (has(input, "companies.create")) out.push({ key: "company", label: "New company", path: "/companies" });
  if (has(input, "tasks.create")) out.push({ key: "task", label: "New task", path: "/tasks" });
  // UC-R2: New quote opens the Quotes page, where the deal-first entry lives today (UC-R4's New quote flow replaces that landing); New invoice opens Invoices (UC-R7).
  if (has(input, "quotes.create") && quotesOn(input)) out.push({ key: "quote", label: "New quote", path: "/quotes" });
  if (has(input, "invoices.create")) out.push({ key: "invoice", label: "New invoice", path: "/invoices?new=1" });
  if (has(input, "activities.create")) out.push({ key: "note", label: "Log a call or note", path: "/leads" });
  return out;
}
