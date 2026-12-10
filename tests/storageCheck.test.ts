import { describe, expect, it } from "vitest";
import { formatReport, judgePreflight, runStorageCheck } from "../scripts/lib/storageCheck";

const ENV = {
  S3_REGION: "eu-central-1",
  S3_BUCKET: "test-bucket",
  S3_ACCESS_KEY_ID: "AKIDEXAMPLE-SECRETNAME",
  S3_SECRET_ACCESS_KEY: "super-secret-value-123",
};
const ORIGIN = "https://figbloom-crm.vercel.app";

/** An in-memory store that behaves like a correctly configured bucket; `opts` break one thing at a time. */
function fakeStore(opts: { corsOrigin?: string; putStatus?: number; corrupt?: boolean; allowHeaders?: string } = {}) {
  const objects = new Map<string, Buffer>();
  const calls: string[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(method);
    const objKey = url.pathname;
    if (method === "OPTIONS") {
      const h = new Headers({ "access-control-allow-origin": opts.corsOrigin ?? ORIGIN, "access-control-allow-methods": "GET, PUT, HEAD", "access-control-allow-headers": opts.allowHeaders ?? "content-type" });
      return new Response(null, { status: 200, headers: h });
    }
    if (method === "PUT") {
      if (opts.putStatus && opts.putStatus !== 200) return new Response("no", { status: opts.putStatus });
      objects.set(objKey, Buffer.from(init!.body as Uint8Array));
      return new Response(null, { status: 200 });
    }
    if (method === "GET") {
      const b = objects.get(objKey);
      if (!b) return new Response("x", { status: 404 });
      return new Response(new Uint8Array(opts.corrupt ? Buffer.from("other") : b), { status: 200 });
    }
    if (method === "DELETE") {
      objects.delete(objKey);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  }) as unknown as typeof fetch;
  return { impl, objects, calls };
}

describe("storage check report", () => {
  it("passes every step against a well configured bucket and cleans up", async () => {
    const s = fakeStore();
    const steps = await runStorageCheck({ env: ENV, fetchImpl: s.impl });
    expect(steps.every((x) => x.ok)).toBe(true);
    expect(steps.map((x) => x.name)).toEqual(
      expect.arrayContaining(["Upload through a signed link", "Download through a signed link", "Delete the test object"]),
    );
    expect(s.objects.size).toBe(0);
    expect(formatReport(steps)).toContain("ALL CHECKS PASSED");
  });

  it("names missing variables, never values, and stops", async () => {
    const steps = await runStorageCheck({ env: { ...ENV, S3_BUCKET: "", S3_REGION: undefined }, fetchImpl: fakeStore().impl });
    expect(steps).toHaveLength(1);
    expect(steps[0].ok).toBe(false);
    expect(steps[0].detail).toContain("S3_REGION");
    expect(steps[0].detail).toContain("S3_BUCKET");
    expect(JSON.stringify(steps)).not.toContain(ENV.S3_SECRET_ACCESS_KEY);
  });

  it("fails with a fix hint when the store refuses the upload, and still tries to delete", async () => {
    const s = fakeStore({ putStatus: 403 });
    const steps = await runStorageCheck({ env: ENV, fetchImpl: s.impl });
    const up = steps.find((x) => x.name.startsWith("Upload"))!;
    expect(up.ok).toBe(false);
    expect(up.hint).toMatch(/s3:PutObject/);
    expect(steps.find((x) => x.name.startsWith("Download"))!.ok).toBe(false);
    expect(s.calls).toContain("DELETE");
    expect(formatReport(steps)).toMatch(/FAILED/);
  });

  it("uses the virtual-hosted AWS host by default and the custom endpoint when given", async () => {
    const hosts: string[] = [];
    const spy = (async (input: string | URL, init?: RequestInit) => {
      hosts.push(new URL(String(input)).host);
      return fakeStore().impl(input, init);
    }) as unknown as typeof fetch;
    await runStorageCheck({ env: ENV, fetchImpl: spy });
    expect(new Set(hosts)).toEqual(new Set(["test-bucket.s3.eu-central-1.amazonaws.com"]));
    hosts.length = 0;
    await runStorageCheck({ env: { ...ENV, S3_ENDPOINT: "http://localhost:9000" }, fetchImpl: spy });
    expect(new Set(hosts)).toEqual(new Set(["localhost:9000"]));
  });

  it("rejects a non-AWS region such as auto when no endpoint is set", async () => {
    const steps = await runStorageCheck({ env: { ...ENV, S3_REGION: "auto" }, fetchImpl: fakeStore().impl });
    expect(steps.at(-1)!.ok).toBe(false);
    expect(steps.at(-1)!.detail).toMatch(/AWS region/);
  });

  it("fails when the downloaded bytes differ", async () => {
    const steps = await runStorageCheck({ env: ENV, fetchImpl: fakeStore({ corrupt: true }).impl });
    expect(steps.find((x) => x.name.startsWith("Download"))!.detail).toMatch(/differ/);
  });

  it("fails the CORS step when the origin is not allowed", async () => {
    const steps = await runStorageCheck({ env: ENV, fetchImpl: fakeStore({ corsOrigin: "https://other.example" }).impl });
    const cors = steps.filter((x) => x.name.startsWith("CORS"));
    expect(cors).toHaveLength(2);
    expect(cors.every((x) => !x.ok && /STORAGE\.md/.test(x.hint ?? ""))).toBe(true);
  });

  it("judges preflight headers", () => {
    const h = (o: Record<string, string>) => ({ status: 200, headers: new Headers(o) });
    expect(judgePreflight("PUT", ORIGIN, h({ "access-control-allow-origin": ORIGIN, "access-control-allow-methods": "PUT", "access-control-allow-headers": "Content-Type" })).ok).toBe(true);
    expect(judgePreflight("PUT", ORIGIN, h({ "access-control-allow-origin": ORIGIN, "access-control-allow-methods": "PUT" })).ok).toBe(false);
    expect(judgePreflight("GET", ORIGIN, h({ "access-control-allow-origin": "*", "access-control-allow-methods": "GET" })).ok).toBe(true);
    expect(judgePreflight("GET", ORIGIN, { status: 403, headers: new Headers() }).ok).toBe(false);
  });
});
