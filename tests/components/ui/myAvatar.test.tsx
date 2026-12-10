import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../../src/api-client";
import { ApiProvider, MemberProvider, ToastProvider, makeQueryClient, queryKeyFor, refreshPhotoReads, testMember } from "../../../src/ui";
import { UserMenu } from "../../../src/ui/shell/TopBar";

vi.mock("next/navigation", () => ({
  usePathname: () => "/o/figbloom/settings",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

/** P2-05: the top bar and the account menu read one live photo source, so a new or removed photo shows at once. */

const identity = {
  name: "Dev Sales",
  email: "dev.sales@figbloom.local",
  roleName: "Sales",
  organisation: "Figbloom",
  avatarUrl: null,
  signedInLocal: null,
  device: null,
  place: null,
  timeZone: null,
  organisationTimeZone: null,
  supportNotice: null,
  preferencesHref: "/o/figbloom/settings",
};

function profile(url: string | null) {
  return { name: "Dev Sales", avatar: { url, initials: "DS", updatedAt: url ? "2026-12-08T10:00:00Z" : null, crop: null } };
}

function setup(answer: () => unknown) {
  const call = vi.fn(async () => answer());
  const queryClient = makeQueryClient();
  const client = { call, operations: {} } as unknown as ApiClient;
  render(
    <ApiProvider client={client} queryClient={queryClient}>
      <ToastProvider>
        <MemberProvider value={testMember({ orgSlug: "figbloom" })}>
          <UserMenu identity={identity} />
        </MemberProvider>
      </ToastProvider>
    </ApiProvider>,
  );
  return { call, queryClient };
}

describe("the signed-in person's photo (P2-05)", () => {
  it("shows the photo on the top bar chip once the profile answers, and initials when there is none", async () => {
    setup(() => profile("https://files.example/a.webp"));
    await waitFor(() => expect(document.querySelector(".fb-userchip__dot img")).toHaveAttribute("src", "https://files.example/a.webp"));
  });

  it("keeps the plain initial on the chip when the person has no photo", async () => {
    const { call } = setup(() => profile(null));
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(document.querySelector(".fb-userchip__dot img")).toBeNull();
    expect(document.querySelector(".fb-userchip__dot")).toHaveTextContent("D");
  });

  it("changes at once when the profile query is updated after an upload or a removal, with no reload", async () => {
    const { queryClient } = setup(() => profile(null));
    await waitFor(() => expect(document.querySelector(".fb-userchip__dot")).toHaveTextContent("D"));

    act(() => queryClient.setQueryData(queryKeyFor("getMyProfile", { params: { orgSlug: "figbloom" } }), profile("https://files.example/new.webp")));
    await waitFor(() => expect(document.querySelector(".fb-userchip__dot img")).toHaveAttribute("src", "https://files.example/new.webp"));

    // The account menu shows the same photo.
    await userEvent.setup().click(screen.getByRole("button", { name: /account menu/i }));
    expect(document.querySelector(".fb-usermenu__head img")).toHaveAttribute("src", "https://files.example/new.webp");

    act(() => queryClient.setQueryData(queryKeyFor("getMyProfile", { params: { orgSlug: "figbloom" } }), profile(null)));
    await waitFor(() => expect(document.querySelector(".fb-userchip__dot img")).toBeNull());
    expect(document.querySelector(".fb-usermenu__head img")).toBeNull();
  });

  it("falls back to initials, not a broken image, when the link fails to load", async () => {
    setup(() => profile("https://files.example/expired.webp"));
    await waitFor(() => expect(document.querySelector(".fb-userchip__dot img")).not.toBeNull());
    act(() => {
      document.querySelector(".fb-userchip__dot img")!.dispatchEvent(new Event("error"));
    });
    await waitFor(() => expect(document.querySelector(".fb-userchip__dot img")).toBeNull());
    expect(document.querySelector(".fb-userchip__dot .fb-avatar")).toHaveTextContent("DS");
  });

  it("refreshPhotoReads refetches the members list, reference data and team reads, and nothing else", async () => {
    const queryClient = makeQueryClient();
    const keys = ["getMemberships", "getReferenceData", "getTeamMembers", "listLeads"];
    for (const id of keys) queryClient.setQueryData([id, null, null], { id });
    await refreshPhotoReads(queryClient);
    const stale = (id: string) => queryClient.getQueryState([id, null, null])?.isInvalidated;
    expect(stale("getMemberships")).toBe(true);
    expect(stale("getReferenceData")).toBe(true);
    expect(stale("getTeamMembers")).toBe(true);
    expect(stale("listLeads")).toBe(false);
  });
});
