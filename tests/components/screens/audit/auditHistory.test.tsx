import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AuditHistoryScreen } from "../../../../src/ui/screens/audit/AuditHistoryScreen";
import { actionLabel, changeText, changesOf, kindOf, rowMatches } from "../../../../src/ui/screens/audit/model";
import { buildNav } from "../../../../src/ui/shell/navigation";
import { page, renderScreen, stubClient, violations } from "../deals/harness";
import type { Handler } from "../deals/harness";

/** The Audit history page (Management): who changed what and when, with filters, a details drawer, and no way in for anyone without audit.view. */

const search = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/o/figbloom/audit", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(search.value) }));
vi.mock("../../../../src/ui/data/client", async (orig) => ({ ...(await orig<typeof import("../../../../src/ui/data/client")>()), getCsvText: vi.fn(async () => "a,b\n1,2\n") }));

const KEYS = ["audit.view", "configuration.manage"];

function ev(over: Record<string, unknown> = {}) {
  return {
    id: "a-1",
    at: "2026-11-27T09:42:00.000Z",
    action: "lead.updated",
    actor: { membershipId: "m-1", name: "Ruth Wanjiku", email: "ruth@x", roleKey: "SALES" },
    entity: { type: "Lead", id: "l-1", label: "fortcom realtors", exists: true, archived: false, link: { path: "/o/figbloom/leads/l-1" } },
    previousValue: { temperature: "WARM", nextFollowUpAt: "2026-11-27T06:00:00.000Z" },
    newValue: { temperature: "HOT", nextFollowUpAt: "2026-12-03T06:00:00.000Z", notes: "called back" },
    metadata: { source: "web" },
    ...over,
  };
}
const FILTERS = {
  entityTypes: [{ value: "Lead", count: 3 }, { value: "Deal", count: 2 }],
  actions: [{ value: "lead.updated", count: 3 }],
  actors: [{ membershipId: "m-1", name: "Ruth Wanjiku", roleKey: "SALES", events: 5 }],
  systemEvents: 0,
};
const base = (over: Record<string, Handler> = {}): Record<string, Handler> => ({
  getAuditLogFilters: () => FILTERS,
  getReferenceData: () => ({ leadStatuses: [], leadSources: [], services: [], lostReasons: [], members: [] }),
  listAuditLog: () => ({
    ...page([ev(), ev({ id: "a-2", action: "deal.moved", entity: { type: "Deal", id: "d-1", label: "Brookside", exists: true, archived: false, link: { path: "/o/figbloom/deals/d-1" } }, previousValue: { stage: "Lead" }, newValue: { stage: "Won" }, metadata: null })]),
    total: 2,
  }),
  ...over,
});

describe("Audit history page", () => {
  it("lists each change with when, who and their role, what they did, the record as a link, and what changed", async () => {
    search.value = "";
    const { client } = stubClient(base());
    const { container } = renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    const row = await screen.findByRole("row", { name: /Updated lead/ });
    expect(within(row).getByText("Ruth Wanjiku")).toBeInTheDocument();
    expect(within(row).getByText("Sales")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "fortcom realtors" })).toHaveAttribute("href", "/o/figbloom/leads/l-1");
    expect(within(row).getByText(/Temperature Warm → Hot/)).toBeInTheDocument();
    expect(within(row).getByText(/Next follow-up .* → /)).toBeInTheDocument();
    expect(within(row).getByText("Notes edited")).toBeInTheDocument();
    // The date carries the year.
    expect(within(row).getAllByRole("cell")[0]).toHaveTextContent(/27 Nov 2026/);
    expect(screen.getByRole("row", { name: /Moved deal to Won/ })).toBeInTheDocument();
    for (const h of ["When", "Who", "What they did", "Record", "What changed"]) expect(screen.getByRole("columnheader", { name: h })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete|remove/i })).not.toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });

  it("filters by person, record type, action and dates, goes back to page one, and clears", async () => {
    search.value = "";
    const user = userEvent.setup();
    const { client, calls } = stubClient(base());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await screen.findByRole("row", { name: /Updated lead/ });
    await user.selectOptions(screen.getByLabelText("Person"), "Ruth Wanjiku");
    await user.selectOptions(screen.getByLabelText("Record type"), "Lead");
    await user.selectOptions(screen.getByLabelText("Action"), "lead.updated");
    await user.type(screen.getByLabelText("From"), "2026-11-01");
    await waitFor(() => {
      const last = calls.filter((c) => c.id === "listAuditLog").at(-1)!;
      expect(last.args.query).toMatchObject({ actorMembershipId: "m-1", entityType: "Lead", action: "lead.updated", dateFrom: "2026-11-01", page: "1" });
    });
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Person")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
  });

  it("opened from a lead's 'See full history' it shows that one record and offers to show everything", async () => {
    search.value = "entityType=Lead&entityId=l-1";
    const { client, calls } = stubClient(base());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await screen.findByRole("row", { name: /Updated lead/ });
    expect(screen.getByRole("status")).toHaveTextContent(/history of one lead/i);
    expect(calls.filter((c) => c.id === "listAuditLog").at(-1)!.args.query).toMatchObject({ entityType: "Lead", entityId: "l-1" });
    expect(screen.getByRole("button", { name: "Show everything" })).toBeInTheDocument();
    search.value = "";
  });

  it("the search box narrows the rows on the page", async () => {
    search.value = "";
    const user = userEvent.setup();
    const { client } = stubClient(base());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await screen.findByRole("row", { name: /Updated lead/ });
    await user.type(screen.getByLabelText("Search this page"), "brookside");
    expect(screen.queryByRole("row", { name: /Updated lead/ })).not.toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Moved deal to Won/ })).toBeInTheDocument();
  });

  it("opens the details with the exact time, the role, the event and the raw before and after", async () => {
    search.value = "";
    const user = userEvent.setup();
    const { client } = stubClient(base());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await user.click((await screen.findAllByRole("button", { name: "Open details of Updated lead" }))[0]!);
    const drawer = await screen.findByRole("dialog");
    expect(drawer).toHaveTextContent("2026-11-27T09:42:00.000Z");
    expect(drawer).toHaveTextContent("Sales");
    expect(drawer).toHaveTextContent("lead.updated");
    expect(drawer).toHaveTextContent('"temperature": "WARM"');
    expect(drawer).toHaveTextContent('"temperature": "HOT"');
    expect(drawer).toHaveTextContent("web");
  });

  it("says when nothing matches", async () => {
    search.value = "";
    const { client } = stubClient(base({ listAuditLog: () => ({ ...page([]), total: 0 }) }));
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    expect(await screen.findByText("No changes yet")).toBeInTheDocument();
  });

  it("a role without audit.view gets the explained no-access and the log is never asked for", async () => {
    search.value = "";
    const { client, calls } = stubClient(base());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: ["leads.view.own"] });
    expect(await screen.findByRole("heading", { name: "Audit history" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.id === "listAuditLog")).toEqual([]);
  });
});

describe("Audit history: Filter what I can see", () => {
  const login = ev({ id: "a-3", action: "auth.login", actor: { membershipId: "m-2", name: "Luke Kipruto", email: "l@x", roleKey: "MANAGEMENT" }, entity: { type: "User", id: "u-1", label: null, exists: false, archived: false, link: null }, previousValue: null, newValue: null, metadata: null });
  const withLogin = (): Record<string, Handler> => base({ listAuditLog: () => ({ ...page([ev(), login]), total: 2 }) });
  const KEY = "fb:audit:hidden:figbloom:m-1";

  it("hides a kind when it is unticked, counts it on the button, says what is hidden, and shows all again", async () => {
    search.value = "";
    window.localStorage.clear();
    const user = userEvent.setup();
    const { client } = stubClient(withLogin());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await screen.findByRole("row", { name: /Auth login/ });
    await user.click(screen.getByRole("button", { name: "Filter what I can see" }));
    await user.click(screen.getByRole("checkbox", { name: /Sign-ins and sign-outs/ }));
    expect(screen.queryByRole("row", { name: /Auth login/ })).not.toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Updated lead/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter what I can see · 1 hidden" })).toBeInTheDocument();
    expect(screen.getByText(/Hiding: Sign-ins and sign-outs/)).toBeInTheDocument();
    // "Show all" is offered both in the panel and in the note above the table; either one works.
    await user.click(screen.getAllByRole("button", { name: "Show all" })[0]!);
    expect(await screen.findByRole("row", { name: /Auth login/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter what I can see" })).toBeInTheDocument();
  });

  it("remembers the choice per person and organisation, and asks the server for a bigger page while something is hidden", async () => {
    search.value = "";
    window.localStorage.setItem(KEY, JSON.stringify(["signins"]));
    const { client, calls } = stubClient(withLogin());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await screen.findByRole("row", { name: /Updated lead/ });
    expect(screen.queryByRole("row", { name: /Auth login/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter what I can see · 1 hidden" })).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.id === "listAuditLog").at(-1)!.args.query).toMatchObject({ pageSize: "100" }));
    window.localStorage.clear();
  });

  it("the 'Hide sign-ins' shortcut saves the choice, and an unreadable saved value is ignored", async () => {
    search.value = "";
    window.localStorage.setItem(KEY, "not json");
    const user = userEvent.setup();
    const { client } = stubClient(withLogin());
    renderScreen(<AuditHistoryScreen />, client, { permissionKeys: KEYS });
    await screen.findByRole("row", { name: /Auth login/ });
    await user.click(screen.getByRole("button", { name: "Filter what I can see" }));
    await user.click(screen.getByRole("button", { name: "Hide sign-ins" }));
    expect(screen.queryByRole("row", { name: /Auth login/ })).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(["signins"]);
    window.localStorage.clear();
  });

  it("every event belongs to exactly one kind", () => {
    const k = (action: string, type: string) => kindOf({ action, entity: { type } as never });
    expect(k("auth.login", "User")).toBe("signins");
    expect(k("auth.logout", "User")).toBe("signins");
    expect(k("lead.updated", "Lead")).toBe("leads");
    expect(k("deal.moved", "Deal")).toBe("deals");
    expect(k("company.created", "Company")).toBe("companies");
    expect(k("contact.created", "Contact")).toBe("contacts");
    expect(k("task.archived", "Task")).toBe("tasks");
    expect(k("quote.sent", "Quote")).toBe("billing");
    expect(k("invoice.voided", "Invoice")).toBe("billing");
    expect(k("membership.role_changed", "Membership")).toBe("team");
    expect(k("settings.updated", "Whatever")).toBe("team");
    expect(k("something.odd", "Strange")).toBe("other");
  });
});

describe("Audit history wording and navigation", () => {
  it("says what happened in plain words", () => {
    const e = (action: string, type: string, newValue: unknown = null) => ({ action, entity: { type } as never, newValue });
    expect(actionLabel(e("lead.updated", "Lead"))).toBe("Updated lead");
    expect(actionLabel(e("task.archived", "Task"))).toBe("Archived task");
    expect(actionLabel(e("deal.moved", "Deal", { stage: "Won" }))).toBe("Moved deal to Won");
    expect(actionLabel(e("lead.owner_reassigned", "Lead"))).toBe("Changed the owner of lead");
  });

  it("lists fields with before and after, says notes were edited, and never prints an id", () => {
    const r = { dateTime: (iso: string) => `D(${iso.slice(0, 10)})`, status: (id: string) => (id === "s2" ? "Contacted" : undefined) };
    const changes = changesOf({ previousValue: { temperature: "WARM", leadStatusId: "s1", notes: "a", updatedAt: "x", companyId: "c1" }, newValue: { temperature: "HOT", leadStatusId: "s2", notes: "b", updatedAt: "y", companyId: "c2", nextFollowUpAt: "2026-12-03T06:00:00.000Z" } }, r);
    expect(changes.map(changeText)).toEqual([
      "Temperature Warm → Hot",
      "Status changed → Contacted",
      "Notes edited",
      "Company changed",
      "Next follow-up: D(2026-12-03)",
    ]);
  });

  it("the search matches the person, the record and the change", () => {
    const item = ev() as never;
    const changes = changesOf(item, { dateTime: (s) => s });
    expect(rowMatches(item, "ruth", changes)).toBe(true);
    expect(rowMatches(item, "FORTCOM", changes)).toBe(true);
    expect(rowMatches(item, "temperature", changes)).toBe(true);
    expect(rowMatches(item, "invoice", changes)).toBe(false);
  });

  it("the sidebar offers Audit history right after Team, only to holders of audit.view", () => {
    const keys = ["configuration.manage", "audit.view", "leads.view.all"];
    const flat = (k: string[]) => buildNav({ permissionKeys: k, membershipId: "m1" }).flatMap((s) => s.items.map((i) => i.key));
    const withIt = flat(keys);
    expect(withIt).toContain("audit");
    expect(withIt.indexOf("audit")).toBe(withIt.indexOf("team") + 1);
    const item = buildNav({ permissionKeys: keys, membershipId: "m1" }).flatMap((s) => s.items).find((i) => i.key === "audit")!;
    expect(item.path).toBe("/audit");
    expect(flat(["leads.view.own", "tasks.view.own"])).not.toContain("audit");
    expect(flat(["configuration.manage", "leads.view.all"])).not.toContain("audit");
  });
});
