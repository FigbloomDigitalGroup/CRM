/**
 * Tells the Figbloom platform where to send CRM what it needs (ERP/CRM_PLATFORM_CONTRACT.md, PORTAL_CONTRACT.md 11.3).
 * Run once per environment, and again if the address changes.
 *
 *   npx tsx scripts/register-platform-webhook.ts            # the console's decisions -> <APP_BASE_URL>/api/platform/decisions
 *   npx tsx scripts/register-platform-webhook.ts --events   # platform events -> <APP_BASE_URL>/api/platform/events
 *
 * `--off` stops them (they wait on the platform), with or without `--events`.
 */
import "dotenv/config";
import { platformClient } from "../src/auth/figbloom/platformClient";

async function main() {
  const base = (process.env.APP_BASE_URL ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[^\s/]+$/.test(base)) throw new Error("APP_BASE_URL must be CRM's https address.");
  const off = process.argv.includes("--off");
  if (process.argv.includes("--events")) {
    const url = off ? null : `${base}/api/platform/events`;
    await platformClient().putEventWebhook(url);
    console.log(url ? `Platform events for CRM go to ${url}` : "Platform events for CRM are stopped (they wait on the platform).");
    return;
  }
  const url = off ? null : `${base}/api/platform/decisions`;
  await platformClient().putDecisionWebhook(url);
  console.log(url ? `Decisions for CRM go to ${url}` : "Decisions for CRM are stopped (they wait on the platform).");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
