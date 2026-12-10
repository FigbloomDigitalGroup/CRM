/**
 * Production guard for file storage (P2-04, FIG-1587): a production deployment must keep files in a real bucket.
 * The `local` driver writes to the server's own disk; on Vercel that disk is scratch space, so uploads, exports and
 * quote PDFs would vanish without a sign. A deployment that says it is production must therefore not boot on it.
 *
 * "Production" here is `NODE_ENV=production` AND `FIGBLOOM_ENVIRONMENT=production`, the same pair the antivirus guard
 * uses (docs/STAGING.md), so local production-mode runs, the preview build and CI keep working on the local driver.
 */
type Env = Record<string, string | undefined>;

const REQUIRED_S3_VARIABLES = ["S3_REGION", "S3_BUCKET"] as const;
/** A fixed key is optional (the AWS server's own role signs without one), but the two halves go together. */
const KEY_PAIR = ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;

export const STORAGE_NOT_DURABLE_MESSAGE =
  "Refusing to start in production: STORAGE_DRIVER is not `s3`, so uploaded files would be lost when the server restarts. " +
  "Set STORAGE_DRIVER=s3 and S3_REGION and S3_BUCKET (Amazon S3; S3_ENDPOINT is optional; add S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY only if you are not signing with the AWS server's role). See docs/STORAGE.md.";

/** Names of the S3 variables that are missing or blank. Names only, never values. */
export function missingS3Variables(env: Env): string[] {
  const missing: string[] = REQUIRED_S3_VARIABLES.filter((name) => !env[name]?.trim());
  const keys = KEY_PAIR.filter((name) => env[name]?.trim());
  if (keys.length === 1) missing.push(...KEY_PAIR.filter((name) => !env[name]?.trim()));
  return missing;
}

/** Throws when this is a production deployment without a configured bucket; does nothing anywhere else. */
export function assertDurableStorage(env: Env = process.env) {
  if (env.NODE_ENV !== "production" || env.FIGBLOOM_ENVIRONMENT !== "production") return;
  if (env.STORAGE_DRIVER?.trim().toLowerCase() !== "s3") throw new Error(STORAGE_NOT_DURABLE_MESSAGE);
  const missing = missingS3Variables(env);
  if (missing.length > 0) {
    throw new Error(`Refusing to start in production: STORAGE_DRIVER=s3 but ${missing.join(", ")} not set. See docs/STORAGE.md.`);
  }
}

/** The boot-time entry point (`src/instrumentation.ts`): logs the reason and exits so an orchestrator sees a crash. */
export function enforceDurableStorageInProduction(options: { env?: Env; exit?: (code: number) => void } = {}) {
  try {
    assertDurableStorage(options.env ?? process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    (options.exit ?? process.exit)(1);
  }
}
