import { join } from "node:path";
import { instanceRoleCredentials } from "./instanceCredentials";
import { LocalDriver } from "./localDriver";
import { S3Driver } from "./s3Driver";
import { resolveS3Config } from "./s3Config";
import type { StorageDriver } from "./types";

/**
 * Chooses the storage driver from the environment, once per process.
 *
 *   STORAGE_DRIVER            `local` or `s3`. Unset means `local` outside
 *                             production; in production it must be set.
 *   STORAGE_LOCAL_DIR         Local driver directory (default `.data/files`).
 *   STORAGE_SIGNING_SECRET    Signs local links. Required in production;
 *                             outside production it falls back to
 *                             DEV_SESSION_SECRET so development needs no setup.
 *   S3_REGION, S3_BUCKET     Required for `s3` (Amazon S3).
 *   S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
 *                             A fixed key, from a secret manager, never from a
 *                             committed file. With neither set, the driver signs
 *                             with the AWS server's own role (instanceCredentials.ts;
 *                             Figbloom's AWS production, where IAM users are
 *                             forbidden). Setting only one of the two is a
 *                             mistake and refuses to start.
 *   S3_ENDPOINT               Optional. Unset means https://s3.<S3_REGION>.amazonaws.com;
 *                             set it for MinIO or another S3-compatible store.
 *   S3_FORCE_PATH_STYLE       Optional. Default false on Amazon S3 (virtual-hosted),
 *                             true with a custom endpoint. Explicit value wins.
 *   S3_PUBLIC_ENDPOINT        Optional. Origin browsers use to reach the store;
 *                             only the signed upload/download links are built
 *                             against it. Server-side calls use S3_ENDPOINT.
 */
let cached: StorageDriver | null = null;

export function resolveStorageDriver(env: NodeJS.ProcessEnv = process.env): StorageDriver {
  const production = env.NODE_ENV === "production";
  const chosen = env.STORAGE_DRIVER ?? (production ? undefined : "local");

  if (chosen === "s3") {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- dropped on purpose: the driver does not take this flag
    const { usesAwsDefaultEndpoint: _aws, accessKeyId, secretAccessKey, ...config } = resolveS3Config(env);
    return new S3Driver({
      ...config,
      ...(accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : { credentialsProvider: instanceRoleCredentials() }),
    });
  }
  if (chosen === "local") {
    const secret = env.STORAGE_SIGNING_SECRET ?? (production ? undefined : env.DEV_SESSION_SECRET);
    if (!secret) throw new Error("STORAGE_SIGNING_SECRET is required for the local storage driver.");
    return new LocalDriver({
      rootDir: env.STORAGE_LOCAL_DIR ?? join(process.cwd(), ".data", "files"),
      signingSecret: secret,
      baseUrl: env.APP_BASE_URL ?? "http://localhost:3000",
    });
  }
  throw new Error(
    production
      ? "STORAGE_DRIVER must be set to `s3` (or `local`) in production."
      : `Unknown STORAGE_DRIVER "${chosen}".`,
  );
}

export function getStorageDriver(): StorageDriver {
  cached ??= resolveStorageDriver();
  return cached;
}

/** Test hook: replaces (or with `null` clears) the process-wide driver. */
export function setStorageDriverForTests(driver: StorageDriver | null) {
  cached = driver;
}

/** The secret the blob route verifies local links with. */
export function localSigningSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.STORAGE_SIGNING_SECRET ?? (env.NODE_ENV === "production" ? undefined : env.DEV_SESSION_SECRET);
  if (!secret) throw new Error("STORAGE_SIGNING_SECRET is required for the local storage driver.");
  return secret;
}
