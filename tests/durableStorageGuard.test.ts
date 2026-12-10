import { describe, expect, it, vi } from "vitest";
import { STORAGE_NOT_DURABLE_MESSAGE, assertDurableStorage, enforceDurableStorageInProduction } from "../src/storage/durableStorageGuard";

const PROD = { NODE_ENV: "production", FIGBLOOM_ENVIRONMENT: "production" };
const S3 = {
  STORAGE_DRIVER: "s3",
  S3_REGION: "eu-central-1",
  S3_BUCKET: "figbloom-crm-prod",
  S3_ACCESS_KEY_ID: "test-key-id",
  S3_SECRET_ACCESS_KEY: "test-secret",
};

describe("production durable storage guard (P2-04)", () => {
  it("refuses production on the local driver or with no driver", () => {
    expect(() => assertDurableStorage({ ...PROD, STORAGE_DRIVER: "local" })).toThrow(STORAGE_NOT_DURABLE_MESSAGE);
    expect(() => assertDurableStorage(PROD)).toThrow(STORAGE_NOT_DURABLE_MESSAGE);
  });

  it("refuses production when the bucket settings are missing, naming the variable but never a value", () => {
    expect(() => assertDurableStorage({ ...PROD, ...S3, S3_BUCKET: undefined })).toThrow(/S3_BUCKET not set/);
    expect(() => assertDurableStorage({ ...PROD, ...S3, S3_SECRET_ACCESS_KEY: "  " })).toThrow(/S3_SECRET_ACCESS_KEY not set/);
    try {
      assertDurableStorage({ ...PROD, ...S3, S3_BUCKET: "" });
    } catch (err) {
      expect(String(err)).not.toContain(S3.S3_SECRET_ACCESS_KEY);
    }
  });

  it("passes with a complete s3 configuration (Amazon S3, no endpoint)", () => {
    expect(() => assertDurableStorage({ ...PROD, ...S3 })).not.toThrow();
  });

  it("requires region and bucket, treats the key pair as both-or-neither and S3_ENDPOINT as optional", () => {
    for (const name of ["S3_REGION", "S3_BUCKET"] as const) {
      expect(() => assertDurableStorage({ ...PROD, ...S3, [name]: undefined })).toThrow(new RegExp(`${name} not set`));
    }
    for (const name of ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const) {
      expect(() => assertDurableStorage({ ...PROD, ...S3, [name]: undefined })).toThrow(new RegExp(`${name} not set`));
    }
    // Neither key: the AWS server's own role signs (Figbloom's AWS production forbids IAM users).
    expect(() => assertDurableStorage({ ...PROD, ...S3, S3_ACCESS_KEY_ID: undefined, S3_SECRET_ACCESS_KEY: undefined })).not.toThrow();
    expect(() => assertDurableStorage({ ...PROD, ...S3, S3_ENDPOINT: "https://minio.example.test" })).not.toThrow();
    expect(() => assertDurableStorage({ ...PROD, ...S3, S3_ENDPOINT: "" })).not.toThrow();
    expect(STORAGE_NOT_DURABLE_MESSAGE).not.toMatch(/R2|Cloudflare/);
  });

  it("does nothing outside a production deployment", () => {
    expect(() => assertDurableStorage({ NODE_ENV: "production", FIGBLOOM_ENVIRONMENT: "staging", STORAGE_DRIVER: "local" })).not.toThrow();
    expect(() => assertDurableStorage({ NODE_ENV: "production", STORAGE_DRIVER: "local" })).not.toThrow();
    expect(() => assertDurableStorage({ NODE_ENV: "development", FIGBLOOM_ENVIRONMENT: "production" })).not.toThrow();
    expect(() => assertDurableStorage({})).not.toThrow();
  });

  it("exits the process with a non-zero code so an orchestrator sees a crash", () => {
    const exit = vi.fn();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    enforceDurableStorageInProduction({ env: { ...PROD, STORAGE_DRIVER: "local" }, exit });
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.mock.calls[0]?.[0]).toMatch(/Refusing to start in production/);

    exit.mockClear();
    enforceDurableStorageInProduction({ env: { ...PROD, ...S3 }, exit });
    expect(exit).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
