/**
 * Tells the Figbloom platform who is already in each CRM organisation, once (ERP PORTAL_CONTRACT.md 4.2), so the ERP
 * portal lists the organisation for them. Dry run by default: it lists what it would send. Running it again is
 * harmless (the platform's route is an upsert). Needs PLATFORM_LINK_ENABLED=true; PLATFORM_MEMBERS need not be on.
 *
 *   npm run platform:members-backfill                 # dry run
 *   npm run platform:members-backfill -- --apply      # send
 *   npm run platform:members-backfill -- --org <organisation id or slug>   # only one organisation
 *
 * Organisations not linked to the platform yet are listed, not sent: register them first with
 * `npx tsx scripts/platform-backfill.ts --apply` (which also records the platform's company id the Figbloom bar
 * needs). People not on Figbloom yet (no Figbloom account linked) are listed too: they are reported at their first
 * Figbloom sign-in.
 */
import "dotenv/config";
import { platformClient } from "../src/auth/figbloom/platformClient";
import { adminDb } from "../src/db/adminClient";
import { platformLinkEnabled } from "../src/services/platformLinkService";
import { applyMembersBackfill, planMembersBackfill } from "../src/services/platformMembersService";

function argAfter(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (!platformLinkEnabled()) throw new Error("PLATFORM_LINK_ENABLED is not true: nothing to do.");

  const only = argAfter("--org");
  let ids: string[] | undefined;
  if (only) {
    const org = await adminDb.organization.findFirst({ where: { OR: [{ id: only }, { slug: only }] }, select: { id: true } });
    if (!org) throw new Error(`No organisation with id or slug "${only}".`);
    ids = [org.id];
  }

  const plan = await planMembersBackfill(ids);
  let waiting = 0;
  for (const o of plan) {
    const state = !o.linked ? "not linked to the platform yet" : o.tenantKnown ? "linked" : "linked (company id not recorded yet: run platform-backfill --apply)";
    console.log(`\n${o.slug}  ${o.name}  [${state}]`);
    for (const m of o.members) {
      if (!m.report) console.log(`  -       ${m.email}  not on Figbloom yet`);
      else {
        console.log(`  ${o.linked ? "send   " : "later  "} ${m.email}  ${m.report.status}${m.report.is_admin ? " admin" : ""}`);
        if (o.linked) waiting += 1;
      }
    }
  }

  if (!apply) {
    console.log(`\n${plan.length} organisation(s), ${waiting} report(s) to send. Dry run: nothing sent. Run again with -- --apply.`);
    return;
  }

  const result = await applyMembersBackfill(plan, platformClient(), (line) => console.log(line));
  console.log(
    `\nSent ${result.sent}, failed ${result.failed}. Not on Figbloom yet: ${result.notOnFigbloom}. ` +
      `Organisations not linked yet: ${result.unlinkedOrganizations}.`,
  );
  if (result.failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => adminDb.$disconnect());
