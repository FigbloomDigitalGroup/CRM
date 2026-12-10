/**
 * S3 settings shared by the driver factory and `storage:check`, so both apply the same defaults.
 *
 *   S3_REGION, S3_BUCKET     required.
 *   S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY   both or neither. Neither means the driver signs with the AWS server's own role
 *                            (Figbloom's AWS production forbids IAM users). Only one of the two is an error.
 *   S3_ENDPOINT              optional. Unset means Amazon S3: `https://s3.<S3_REGION>.amazonaws.com`.
 *                            Set it for MinIO or another S3-compatible store.
 *   S3_FORCE_PATH_STYLE      optional. Default `false` (virtual-hosted style) on Amazon S3 and `true` (path style)
 *                            with a custom endpoint. An explicit `true` or `false` always wins.
 *   S3_PUBLIC_ENDPOINT       optional. Origin browsers use for signed links.
 */
type Env = Record<string, string | undefined>;

export interface ResolvedS3Config {
  endpoint: string;
  publicEndpoint?: string;
  region: string;
  bucket: string;
  /** Both set, or both undefined (then the server's AWS role signs). */
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
  /** True when no S3_ENDPOINT was given, so the Amazon S3 address was derived from the region. */
  usesAwsDefaultEndpoint: boolean;
}

const REGION_PATTERN = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;

export function awsEndpointForRegion(region: string): string {
  return `https://s3.${region}.amazonaws.com`;
}

function httpOrigin(value: string, name: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
    return parsed.origin;
  } catch {
    // Never echo the value: it could carry credentials.
    throw new Error(`${name} must be an http(s) URL.`);
  }
}

/** Parses the S3_* variables. Throws a message naming the variable, never its value. */
export function resolveS3Config(env: Env): ResolvedS3Config {
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required when STORAGE_DRIVER=s3.`);
    return value;
  };
  const region = need("S3_REGION");
  const customEndpoint = env.S3_ENDPOINT?.trim();
  if (!customEndpoint && !REGION_PATTERN.test(region)) {
    throw new Error("S3_REGION must be an AWS region such as eu-central-1.");
  }
  const endpoint = customEndpoint ? httpOrigin(customEndpoint, "S3_ENDPOINT") : awsEndpointForRegion(region);
  const flag = env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  const forcePathStyle = flag === "true" ? true : flag === "false" ? false : Boolean(customEndpoint);
  const publicRaw = env.S3_PUBLIC_ENDPOINT?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim() || undefined;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim() || undefined;
  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    throw new Error("Set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither (to use the server's AWS role).");
  }
  return {
    endpoint,
    publicEndpoint: publicRaw ? httpOrigin(publicRaw, "S3_PUBLIC_ENDPOINT") : undefined,
    region,
    bucket: need("S3_BUCKET"),
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
    usesAwsDefaultEndpoint: !customEndpoint,
  };
}
