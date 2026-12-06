/**
 * Registers every existing CRM organisation with the Figbloom platform once (ERP/CRM_PLATFORM_CONTRACT.md), copying
 * its status (ACTIVE -> active, SUSPENDED or INACTIVE -> suspended). Dry run by default: it lists what it would send.
 * Running it again is harmless (registered organisations are only renamed if their name changed).
 *
 *   npx tsx scripts/platform-backfill.ts            # dry run
 *   npx tsx scripts/platform-backfill.ts --apply
 */
import "dotenv/config";
import { adminDb } from "../src/db/adminClient";
import { planOrganizationBackfill, platformLinkEnabled, queueOrganization, runPlatformSync } from "../src/services/platformLinkService";

async function main() {
  const apply = process.argv.includes("--apply");
  if (!platformLinkEnabled()) throw new Error("PLATFORM_LINK_ENABLED is not true: nothing to do.");
  const plan = await planOrganizationBackfill();
  const label = { linked: "linked                 ", platform: "set up by the platform ", new: "new                    " } as const;
  for (const o of plan) console.log(`${label[o.state]} ${o.slug} (${o.status}) ${o.name}`);
  const already = plan.filter((o) => o.state !== "new").length;
  if (!apply) {
    console.log(`
${plan.length} organisation(s), ${already} already linked. Dry run: nothing sent. Run again with --apply.`);
    return;
  }
  // organisations the platform made are its own companies already: never registered again (syncOrganization skips them)
  for (const o of plan) if (o.state !== "platform") await queueOrganization(o.id);
  const r = await runPlatformSync();
  console.log(`\nSent ${r.sent}; ${r.failed} still waiting (retried by npm run platform:sync).`);
  if (r.failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => adminDb.$disconnect());
