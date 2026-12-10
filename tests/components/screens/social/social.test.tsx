import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { SocialAnalytics, SocialCampaigns, SocialInbox, SocialOverview, SocialPublishing } from "../../../../src/ui/screens/social";
import type { SocialLiveAccount, SocialOverviewData } from "../../../../src/services/socialConnectionService";
import { buildNav } from "../../../../src/ui/shell/navigation";
import { renderScreen, stubClient, violations } from "../deals/harness";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/o/figbloom/social",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh }),
  useSearchParams: () => new URLSearchParams(),
}));

const MGMT = { permissionKeys: ["social.view", "social.publish"], roleName: "Management" };
const VIEWER = { permissionKeys: ["social.view"], roleName: "Marketing" };

function account(provider: SocialLiveAccount["provider"], connected: boolean, extra: Partial<SocialLiveAccount> = {}): SocialLiveAccount {
  const name = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", TIKTOK: "TikTok" }[provider];
  return {
    provider,
    name,
    configured: true,
    canPublish: provider !== "TIKTOK",
    connection: connected ? { id: `c-${provider}`, state: "CONNECTED", label: "@acme", connectedAt: "2026-12-01T10:00:00Z", lastSyncedAt: null, lastError: null } : null,
    snapshot: connected
      ? {
          accountId: "1",
          name: "Acme",
          handle: "@acme",
          avatarUrl: null,
          followers: 1200,
          following: 10,
          postCount: 2,
          totalLikes: 30,
          posts: [{ id: "p1", text: "Hello from Acme", url: "https://example.test/p1", imageUrl: null, postedAt: "2026-12-02T10:00:00Z", likes: 30, comments: 4, views: null }],
          comments: [{ id: "k1", postId: "p1", postUrl: "https://example.test/p1", who: "Wanjiru", text: "Lovely!", at: "2026-12-02T11:00:00Z" }],
        }
      : null,
    error: null,
    ...extra,
  };
}
const NONE: SocialOverviewData = { canManage: true, connectedCount: 0, accounts: [account("INSTAGRAM", false), account("FACEBOOK", false), account("TIKTOK", false)] };
const ONE: SocialOverviewData = { canManage: true, connectedCount: 1, accounts: [account("INSTAGRAM", true), account("FACEBOOK", false), account("TIKTOK", false)] };
const open = (ui: ReactNode, member: Partial<typeof MGMT> = MGMT) => renderScreen(ui, stubClient({}).client, member);

describe("Social media pages (real accounts only)", () => {
  it("explains no access without social.view", () => {
    open(<SocialOverview data={null} />, { permissionKeys: [], roleName: "Sales" });
    expect(screen.queryByRole("heading", { name: "Social overview" })).not.toBeInTheDocument();
  });

  it.each([
    ["overview", <SocialOverview key="o" data={NONE} />],
    ["inbox", <SocialInbox key="i" data={NONE} />],
    ["publishing", <SocialPublishing key="p" data={NONE} />],
    ["campaigns", <SocialCampaigns key="c" data={NONE} />],
    ["analytics", <SocialAnalytics key="a" data={NONE} />],
  ])("%s shows only the Connect prompt when nothing is connected", (_name, ui) => {
    open(ui);
    expect(screen.getByText("Connect your social accounts")).toBeInTheDocument();
    for (const n of ["Instagram", "Facebook", "TikTok"]) expect(screen.getByRole("button", { name: `Connect ${n}` })).not.toHaveAttribute("aria-disabled", "true");
    // No made-up figures, no LinkedIn or X.
    expect(screen.queryByText(/followers/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/LinkedIn/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^X$/)).not.toBeInTheDocument();
  });

  it("lists Instagram, Facebook and TikTok, in that order", () => {
    open(<SocialOverview data={NONE} />);
    const names = screen.getAllByRole("button", { name: /^Connect (Instagram|Facebook|TikTok)$/ }).map((b) => b.textContent);
    expect(names).toEqual(["Connect Instagram", "Connect Facebook", "Connect TikTok"]);
  });

  it("a person who cannot publish is told to ask, and sees no Connect button", () => {
    open(<SocialOverview data={{ ...NONE, canManage: false }} />, VIEWER);
    expect(screen.getByText(/Ask someone in Marketing or Management/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Connect/ })).not.toBeInTheDocument();
  });

  it("a network whose app keys are missing says so and cannot be started", () => {
    open(<SocialOverview data={{ ...NONE, accounts: [account("INSTAGRAM", false, { configured: false }), account("FACEBOOK", false), account("TIKTOK", false)] }} />);
    expect(screen.getByText(/Not set up yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Instagram" })).toHaveAttribute("aria-disabled", "true");
  });

  it("starts the sign-in through the real API and goes to the network", async () => {
    const assign = vi.fn();
    Object.defineProperty(window, "location", { value: { ...window.location, assign, search: "", pathname: "/o/figbloom/social" }, writable: true });
    const stub = stubClient({ postSocialConnectionsStart: async () => ({ authorizationUrl: "https://www.facebook.com/dialog/oauth?x=1" }) });
    renderScreen(<SocialOverview data={NONE} />, stub.client, MGMT);
    await userEvent.click(screen.getByRole("button", { name: "Connect Instagram" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("https://www.facebook.com/dialog/oauth?x=1"));
    expect(stub.calls.find((c) => c.id === "postSocialConnectionsStart")?.args).toMatchObject({ body: { provider: "INSTAGRAM" } });
  });

  it("shows what the connected account reports, and a way to disconnect it", () => {
    open(<SocialOverview data={ONE} />);
    expect(screen.getByText("@acme")).toBeInTheDocument();
    expect(screen.getByText(/1,200 followers/)).toBeInTheDocument();
    expect(screen.getByText(/Hello from Acme/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    // The two not connected yet still offer Connect.
    expect(screen.getByRole("button", { name: "Connect Facebook" })).toBeInTheDocument();
  });

  it("the inbox shows the comments the network reported", () => {
    open(<SocialInbox data={ONE} />);
    expect(screen.getByText("Wanjiru")).toBeInTheDocument();
    expect(screen.getByText(/Lovely!/)).toBeInTheDocument();
  });

  it("publishing offers the composer only with social.publish, and posts through the API", async () => {
    const { unmount } = open(<SocialPublishing data={ONE} />, VIEWER);
    expect(screen.queryByRole("button", { name: "Post now" })).not.toBeInTheDocument();
    unmount();
    const stub = stubClient({ postSocialPublish: async () => ({ id: "x", url: null, provider: "INSTAGRAM" }) });
    renderScreen(<SocialPublishing data={ONE} />, stub.client, MGMT);
    const post = screen.getByRole("button", { name: "Post now" });
    expect(post).toHaveAttribute("aria-disabled", "true");
    await userEvent.type(screen.getByLabelText(/What do you want to say/), "A brand new post");
    await userEvent.type(screen.getByLabelText(/Picture link/), "https://example.test/a.jpg");
    await userEvent.click(post);
    await vi.waitFor(() =>
      expect(stub.calls.find((c) => c.id === "postSocialPublish")?.args).toMatchObject({ body: { connectionId: "c-INSTAGRAM", text: "A brand new post", imageUrl: "https://example.test/a.jpg" } }),
    );
  });

  it("analytics uses only the reported figures", () => {
    open(<SocialAnalytics data={ONE} />);
    expect(screen.getByText("Best posts")).toBeInTheDocument();
    expect(screen.getAllByText("1,200").length).toBeGreaterThan(0);
  });

  it("a connection that needs reconnecting offers Reconnect", () => {
    const needs = account("INSTAGRAM", true, { error: "The network no longer accepts this connection. Connect it again." });
    needs.connection!.state = "NEEDS_RECONNECT";
    needs.snapshot = null;
    open(<SocialOverview data={{ ...ONE, accounts: [needs, ONE.accounts[1]!, ONE.accounts[2]!] }} />);
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
  });

  it("has no accessibility violations on the overview", async () => {
    const { container } = open(<SocialOverview data={ONE} />);
    expect(await violations(container)).toEqual([]);
  });
});

describe("Social navigation", () => {
  it("draws the group only for people holding social.view", () => {
    const flat = (n: ReturnType<typeof buildNav>) => n.flatMap((s) => s.items.map((i) => i.key));
    const base = { permissionKeys: ["social.view"], membershipId: "m1" };
    expect(flat(buildNav({ ...base, demoScreens: true }))).toContain("social");
    expect(flat(buildNav({ ...base, permissionKeys: ["leads.view.own"], demoScreens: true }))).not.toContain("social");
  });
});
