import { describe, expect, it } from "vitest";
import { resolveS3Config } from "../src/storage/s3Config";
import { resolveStorageDriver } from "../src/storage";
import { S3Driver } from "../src/storage/s3Driver";

const BASE = { S3_REGION: "eu-central-1", S3_BUCKET: "figbloom-crm-prod", S3_ACCESS_KEY_ID: "AKIDEXAMPLE", S3_SECRET_ACCESS_KEY: "secret-value" };
const NOW = new Date("2026-12-09T10:00:00Z");

describe("S3 settings (Amazon S3 defaults)", () => {
  it("derives the regional endpoint and virtual-hosted style when S3_ENDPOINT is unset", () => {
    const c = resolveS3Config(BASE);
    expect(c.endpoint).toBe("https://s3.eu-central-1.amazonaws.com");
    expect(c.forcePathStyle).toBe(false);
    expect(c.usesAwsDefaultEndpoint).toBe(true);
  });

  it("keeps path style for a custom endpoint, and an explicit flag always wins", () => {
    expect(resolveS3Config({ ...BASE, S3_ENDPOINT: "http://localhost:9000/" }).forcePathStyle).toBe(true);
    expect(resolveS3Config({ ...BASE, S3_ENDPOINT: "http://localhost:9000" }).endpoint).toBe("http://localhost:9000");
    expect(resolveS3Config({ ...BASE, S3_ENDPOINT: "http://localhost:9000", S3_FORCE_PATH_STYLE: "false" }).forcePathStyle).toBe(false);
    expect(resolveS3Config({ ...BASE, S3_FORCE_PATH_STYLE: "true" }).forcePathStyle).toBe(true);
  });

  it("requires a real AWS region without a custom endpoint and names missing variables", () => {
    expect(() => resolveS3Config({ ...BASE, S3_REGION: "auto" })).toThrow(/AWS region/);
    expect(() => resolveS3Config({ ...BASE, S3_REGION: undefined })).toThrow(/S3_REGION is required/);
    expect(() => resolveS3Config({ ...BASE, S3_BUCKET: " " })).toThrow(/S3_BUCKET is required/);
    expect(() => resolveS3Config({ ...BASE, S3_ENDPOINT: "not a url" })).toThrow(/S3_ENDPOINT must be/);
    expect(resolveS3Config({ ...BASE, S3_REGION: "us-east-1", S3_ENDPOINT: "http://minio:9000" }).region).toBe("us-east-1");
  });

  it("builds an S3Driver from the factory without S3_ENDPOINT", () => {
    expect(resolveStorageDriver({ NODE_ENV: "test", STORAGE_DRIVER: "s3", ...BASE })).toBeInstanceOf(S3Driver);
  });

  it("presigns PUT and GET for the virtual-hosted AWS host with a SigV4 shape", async () => {
    const c = resolveS3Config(BASE);
    const driver = new S3Driver({ ...c, now: () => NOW });
    const put = await driver.signUpload("orgs/a/file.txt", { contentType: "text/plain", expiresInSeconds: 300, maxBytes: 1024 });
    const get = await driver.signDownload("orgs/a/file.txt", { expiresInSeconds: 300, fileName: "file.txt", contentType: "text/plain", disposition: "attachment" });
    for (const signed of [put, get]) {
      const url = new URL(signed.url);
      expect(url.host).toBe("figbloom-crm-prod.s3.eu-central-1.amazonaws.com");
      expect(url.pathname).toBe("/orgs/a/file.txt");
      expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
      expect(url.searchParams.get("X-Amz-Credential")).toBe("AKIDEXAMPLE/20261209/eu-central-1/s3/aws4_request");
      expect(url.searchParams.get("X-Amz-Date")).toBe("20261209T100000Z");
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
      expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new URL(put.url).searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
    expect(new URL(get.url).searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(put.url).not.toContain("secret-value");
  });

  it("uses path style against a custom endpoint", async () => {
    const driver = new S3Driver({ ...resolveS3Config({ ...BASE, S3_ENDPOINT: "http://localhost:9000" }), now: () => NOW });
    const get = await driver.signDownload("k.txt", { expiresInSeconds: 60, fileName: "k.txt", contentType: "text/plain", disposition: "inline" });
    const url = new URL(get.url);
    expect(url.host).toBe("localhost:9000");
    expect(url.pathname).toBe("/figbloom-crm-prod/k.txt");
  });
});
