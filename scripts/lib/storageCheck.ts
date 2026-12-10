/**
 * Live check of the object store (P2-04, FIG-1587). Runs the same steps a browser upload and download take, against the
 * real bucket, and reports PASS or FAIL per step with a plain-language fix. Names of variables only, never values.
 * Network access goes through `fetchImpl` so the report logic is unit-tested without a bucket.
 */
import { missingS3Variables } from "../../src/storage/durableStorageGuard";
import { instanceRoleCredentials } from "../../src/storage/instanceCredentials";
import { S3Driver } from "../../src/storage/s3Driver";
import { resolveS3Config } from "../../src/storage/s3Config";
import type { StorageDriver } from "../../src/storage/types";

type Env = Record<string, string | undefined>;

export interface CheckStep {
  name: string;
  ok: boolean;
  detail: string;
  /** Plain-language fix, present on failure. */
  hint?: string;
}

export const DEFAULT_CHECK_ORIGIN = "https://figbloom-crm.vercel.app";

function describeError(err: unknown): string {
  // Never echo URLs or values: a signed link carries a signature.
  return err instanceof Error ? err.name : "error";
}

function listIncludes(header: string | null, wanted: string): boolean {
  if (!header) return false;
  const items = header.split(",").map((s) => s.trim().toLowerCase());
  return items.includes("*") || items.includes(wanted.toLowerCase());
}

export function judgePreflight(
  method: "PUT" | "GET",
  origin: string,
  res: { status: number; headers: { get(name: string): string | null } },
): CheckStep {
  const name = `CORS preflight for ${method} from ${origin}`;
  const hint =
    "Paste the CORS JSON from docs/STORAGE.md into the bucket (AWS console: S3 > the bucket > Permissions > Cross-origin resource sharing (CORS)), with this origin listed exactly, no trailing slash, and ExposeHeaders/AllowedHeaders as in that file.";
  if (res.status < 200 || res.status >= 300) return { name, ok: false, detail: `answered ${res.status}`, hint };
  const allowOrigin = res.headers.get("access-control-allow-origin");
  if (allowOrigin !== "*" && allowOrigin !== origin) return { name, ok: false, detail: "this origin is not allowed", hint };
  if (!listIncludes(res.headers.get("access-control-allow-methods"), method)) return { name, ok: false, detail: `${method} is not allowed`, hint };
  if (method === "PUT" && !listIncludes(res.headers.get("access-control-allow-headers"), "content-type")) {
    return { name, ok: false, detail: "the Content-Type header is not allowed", hint };
  }
  return { name, ok: true, detail: "allowed" };
}

export async function runStorageCheck(options: {
  env: Env;
  fetchImpl?: typeof fetch;
  origin?: string;
  driver?: StorageDriver;
  now?: () => number;
}): Promise<CheckStep[]> {
  const { env } = options;
  const doFetch = options.fetchImpl ?? fetch;
  const origin = (options.origin ?? env.CHECK_ORIGIN ?? DEFAULT_CHECK_ORIGIN).replace(/\/+$/, "");
  const steps: CheckStep[] = [];

  const missing = missingS3Variables(env);
  if (missing.length > 0) {
    steps.push({
      name: "Settings present",
      ok: false,
      detail: `missing or blank: ${missing.join(", ")}`,
      hint: "Set these in your shell (or .env) before running. They are the region and bucket name from the AWS console; the access key pair is only for a fixed key (set both or neither); see docs/STORAGE.md. S3_ENDPOINT is optional (leave it unset for Amazon S3).",
    });
    return steps;
  }
  steps.push({ name: "Settings present", ok: true, detail: (env.S3_ACCESS_KEY_ID?.trim() ? "S3_REGION, S3_BUCKET and the access key pair are set" : "S3_REGION and S3_BUCKET are set; no key, so the AWS server's role signs (run this on the AWS server)") + " (S3_ENDPOINT optional)" });

  let driver: StorageDriver;
  try {
    if (options.driver) {
      driver = options.driver;
    } else {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- dropped on purpose: the driver does not take this flag
      const { usesAwsDefaultEndpoint: _aws, accessKeyId, secretAccessKey, ...config } = resolveS3Config(env);
      driver = new S3Driver({
        ...config,
        ...(accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : { credentialsProvider: instanceRoleCredentials(doFetch) }),
        fetchImpl: doFetch,
      });
    }
  } catch (err) {
    steps.push({ name: "Storage driver", ok: false, detail: err instanceof Error ? err.message : "invalid settings", hint: "Fix the named setting (see docs/STORAGE.md)." });
    return steps;
  }

  const stamp = (options.now ?? Date.now)();
  const key = `_storage-check/${stamp}-${Math.random().toString(36).slice(2, 10)}.txt`;
  const body = Buffer.from(`figbloom storage check ${stamp}`);
  const contentType = "text/plain";
  let uploaded = false;

  try {
    const up = await driver.signUpload(key, { contentType, expiresInSeconds: 120, maxBytes: 1024 });
    const down = await driver.signDownload(key, { expiresInSeconds: 120, fileName: "check.txt", contentType, disposition: "attachment" });

    // (b) upload through the presigned link, exactly as the browser does.
    try {
      const res = await doFetch(up.url, { method: "PUT", headers: up.headers, body: new Uint8Array(body) });
      if (res.ok) {
        uploaded = true;
        steps.push({ name: "Upload through a signed link", ok: true, detail: `answered ${res.status}` });
      } else {
        steps.push({
          name: "Upload through a signed link",
          ok: false,
          detail: `answered ${res.status}`,
          hint:
            res.status === 403 || res.status === 401
              ? "AccessDenied or SignatureDoesNotMatch. Check S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (no stray spaces), that the IAM user policy allows s3:PutObject, s3:GetObject and s3:DeleteObject on this bucket's objects (arn:aws:s3:::<bucket>/*), and that Block Public Access or a bucket policy is not denying it."
              : res.status === 404
                ? "NoSuchBucket. Check S3_BUCKET is the exact bucket name and that S3_REGION is the region the bucket was created in."
                : res.status === 301 || res.status === 307 || res.status === 400
                  ? "PermanentRedirect or region mismatch. S3_REGION must be the bucket's own region (for example eu-central-1); leave S3_ENDPOINT unset on Amazon S3."
                  : "Check S3_REGION (the bucket's region), S3_ENDPOINT (leave unset on Amazon S3) and S3_FORCE_PATH_STYLE.",
        });
      }
    } catch (err) {
      steps.push({ name: "Upload through a signed link", ok: false, detail: `could not connect (${describeError(err)})`, hint: "Check S3_REGION is spelled right (and S3_ENDPOINT if set) and that this computer can reach AWS." });
    }

    // (c) download through the presigned link and compare the bytes.
    if (uploaded) {
      try {
        const res = await doFetch(down.url, { method: "GET" });
        if (!res.ok) {
          steps.push({ name: "Download through a signed link", ok: false, detail: `answered ${res.status}`, hint: "The upload worked but reading it back did not: the IAM user policy needs s3:GetObject as well as s3:PutObject." });
        } else {
          const got = Buffer.from(await res.arrayBuffer());
          const same = got.equals(body);
          steps.push({
            name: "Download through a signed link",
            ok: same,
            detail: same ? "bytes match" : "bytes differ from what was uploaded",
            hint: same ? undefined : "The store returned different bytes. Retry once; if it repeats, check nothing sits in front of the bucket (a proxy or CDN rewriting content).",
          });
        }
      } catch (err) {
        steps.push({ name: "Download through a signed link", ok: false, detail: `could not connect (${describeError(err)})`, hint: "Check S3_REGION (and S3_ENDPOINT if set) is reachable." });
      }
    } else {
      steps.push({ name: "Download through a signed link", ok: false, detail: "skipped, the upload failed", hint: "Fix the upload step first." });
    }

    // (d) CORS preflight, as the browser sends before a cross-origin PUT or GET.
    for (const [method, link] of [["PUT", up.url], ["GET", down.url]] as const) {
      try {
        const res = await doFetch(link, {
          method: "OPTIONS",
          headers: {
            Origin: origin,
            "Access-Control-Request-Method": method,
            ...(method === "PUT" ? { "Access-Control-Request-Headers": "content-type" } : {}),
          },
        });
        steps.push(judgePreflight(method, origin, res));
      } catch (err) {
        steps.push({ name: `CORS preflight for ${method} from ${origin}`, ok: false, detail: `could not connect (${describeError(err)})`, hint: "Check S3_REGION (and S3_ENDPOINT if set) is reachable." });
      }
    }
  } catch (err) {
    steps.push({ name: "Signing links", ok: false, detail: describeError(err), hint: "Check the S3_* values (see docs/STORAGE.md)." });
  } finally {
    // (e) always try to remove the test object.
    try {
      await driver.deleteObject(key);
      steps.push({ name: "Delete the test object", ok: true, detail: "removed" });
    } catch (err) {
      steps.push({
        name: "Delete the test object",
        ok: false,
        detail: err instanceof Error ? err.message : "failed",
        hint: `Remove ${key} from the bucket by hand if it is there. Deleting needs s3:DeleteObject in the IAM user policy.`,
      });
    }
  }
  return steps;
}

export function formatReport(steps: CheckStep[]): string {
  const lines: string[] = [];
  for (const s of steps) {
    lines.push(`${s.ok ? "PASS" : "FAIL"}  ${s.name}: ${s.detail}`);
    if (!s.ok && s.hint) lines.push(`      Fix: ${s.hint}`);
  }
  const failed = steps.filter((s) => !s.ok).length;
  lines.push(failed === 0 ? "\nALL CHECKS PASSED. Storage is ready." : `\n${failed} check(s) FAILED. Fix them and run again.`);
  return lines.join("\n");
}
