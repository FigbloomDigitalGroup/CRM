import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../../src/api-client";
import { ApiProvider, MemberProvider, buildMemberPhotos, testMember, useMemberPhotos } from "../../../src/ui";
import { Avatar } from "../../../src/ui/components/basics";

/** P2-05: screens that hold only a membership id and a name (deals, tasks, handoffs, mobile) show the member's photo when one exists. */

const members = [
  { membershipId: "m1", userName: "Amina Otieno", avatarUrl: "https://files.test/amina.png" },
  { membershipId: "m2", userName: "Brian Kamau", avatarUrl: null },
  { membershipId: "m3", userName: "Twin Name", avatarUrl: "https://files.test/a.png" },
  { membershipId: "m4", userName: "twin name", avatarUrl: "https://files.test/b.png" },
];

function Probe({ id, name }: { id: string | null; name: string }) {
  const photos = useMemberPhotos();
  return <Avatar name={name} src={photos.photoFor(id, name)} size={24} />;
}

function setup(id: string | null, name: string) {
  const call = vi.fn(async () => ({ members }));
  const client = { call, operations: {} } as unknown as ApiClient;
  render(
    <ApiProvider client={client}>
      <MemberProvider value={testMember()}>
        <Probe id={id} name={name} />
      </MemberProvider>
    </ApiProvider>,
  );
  return call;
}

describe("useMemberPhotos", () => {
  it("shows the photo when the member has one", async () => {
    setup("m1", "Amina Otieno");
    await waitFor(() => expect(screen.getByRole("img", { name: "Amina Otieno" }).querySelector("img")).toHaveAttribute("src", "https://files.test/amina.png"));
  });

  it("keeps the initials when the member has no photo", async () => {
    const call = setup("m2", "Brian Kamau");
    await waitFor(() => expect(call).toHaveBeenCalled());
    const avatar = screen.getByRole("img", { name: "Brian Kamau" });
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar).toHaveTextContent("BK");
  });

  it("falls back to the name when there is no id", async () => {
    setup(null, "Amina Otieno");
    await waitFor(() => expect(screen.getByRole("img", { name: "Amina Otieno" }).querySelector("img")).not.toBeNull());
  });

  it("does not guess between two members with the same name", () => {
    const photos = buildMemberPhotos(members);
    expect(photos.forName("Twin Name")).toBeNull();
    expect(photos.forId("m3")).toBe("https://files.test/a.png");
    expect(photos.forId("nobody")).toBeNull();
  });
});
