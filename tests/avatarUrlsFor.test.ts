import { describe, expect, it, vi } from "vitest";

// No database: the membership and file lookups are faked, the storage driver signs a fixed link.
const members = [
  { id: "m-photo", avatarFileId: "f1", avatarUpdatedAt: new Date("2026-12-01") },
  { id: "m-none", avatarFileId: null, avatarUpdatedAt: null },
  { id: "m-pending", avatarFileId: "f2", avatarUpdatedAt: new Date("2026-12-02") },
];
const files = [
  { id: "f1", storageKey: "k1", status: "READY", mimeType: "image/webp", name: "a.webp" },
  { id: "f2", storageKey: "k2", status: "PENDING", mimeType: "image/webp", name: "b.webp" },
];
vi.mock("../src/db/orgScopedClient", () => ({
  withOrgContext: async (_org: string, fn: (tx: unknown) => unknown) =>
    fn({
      membership: { findMany: async () => members },
      file: { findMany: async () => files },
    }),
}));
vi.mock("../src/storage", () => ({
  getStorageDriver: () => ({
    signDownload: async (key: string, opts: { expiresInSeconds: number }) => ({ url: `https://signed.test/${key}?ttl=${opts.expiresInSeconds}` }),
  }),
}));

import { avatarUrlsFor } from "../src/services/profileService";

describe("avatarUrlsFor", () => {
  it("gives a signed link to a person with a ready photo and null to everyone else", async () => {
    const urls = await avatarUrlsFor("org-1", ["m-photo", "m-none", "m-pending", null, undefined, "m-photo"]);
    expect(urls.get("m-photo")).toBe("https://signed.test/k1?ttl=300");
    expect(urls.get("m-none")).toBeNull();
    expect(urls.get("m-pending")).toBeNull();
    expect(urls.size).toBe(3);
  });

  it("does nothing for an empty list", async () => {
    expect((await avatarUrlsFor("org-1", [null])).size).toBe(0);
  });
});
