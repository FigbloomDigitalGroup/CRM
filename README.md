# FigBloom CRM

FigBloom Digital Group's internal CRM: leads, contacts, companies, deals
and pipeline, activities/tasks, audit history, role-specific dashboards and
reporting, and a public website lead-capture API.

See `documents/` for the planning trail (research, stakeholder
requirements, MVP scope, data model, architecture) and
`IMPLEMENTATION_NOTES.md` for the specific decisions made while turning
those documents into a running application.

## Stack

- **Next.js (App Router) + React + TypeScript** for the API routes and UI
- **PostgreSQL** with **Prisma** (schema + migrations + client)
- **Row-level security (RLS)** as a database-enforced, defense-in-depth
  tenant boundary, on top of application-level `organizationId` scoping
- **Vitest** for service/API integration tests (real Postgres) and
  component tests (jsdom), with coverage reporting; **Playwright** for
  end-to-end browser tests against a real running instance — see
  "Testing" below
- **recharts** for report charts (bar charts and donuts on the Reports page)
- **bcryptjs** for password hashing, **nodemailer** for outbound SMTP
  (password resets, invites), **csv-parse**/**csv-stringify** for
  import/export, **pino** for structured logging, **zod** for request
  validation (FIG-605, see "Request validation" below)

## Local setup

Prerequisites: Node.js, Docker.

```bash
npm install

# Start local Postgres (dev DB on 55432; a second `figbloom_crm_test`
# database is created automatically for the test suite).
docker compose up -d

cp .env.example .env   # adjust APP_DB_PASSWORD if you want a non-default one

# Fresh database to demo-ready in one command (needs ALLOW_DEV_ACCOUNTS="true",
# which .env.example sets): applies migrations, creates the least-privilege app
# role and grants it table privileges, then runs the dev seed -- the roles and
# permissions, two organizations ("figbloom" and "figbloom-sandbox"), six dev
# accounts and the design prototype's sample data. See "Seeds" below.
npm run db:setup
```

Run the test suite with one command (starts Postgres and waits until it is
healthy, then runs the suite; migrations, the `figbloom_app` role and its
grants are applied to the separate `figbloom_crm_test` database by
`tests/globalSetup.ts`):

```bash
npm run test:local
```

If Postgres is already running, `npm test` does the same without the
`docker compose` step. The suite refuses to start, with a message saying
how to fix it, when the database is unreachable; it never skips database
tests. See `docs/TEST_BASELINE.md` for the current counts, duration and
coverage.

Run the app itself:

```bash
npm run dev   # http://localhost:3000, then visit /login
```

Sign in with any seeded dev user's email and the shared local-dev password
`figbloom-dev-local` (set in `src/auth/devAccounts.ts`). `/dev-login` also still
works in local development for quickly switching between roles without
typing a password each time — see "Authentication" below.

### Seeds

| Command | What it does | Where |
|---|---|---|
| `npm run seed` | Reference data only: the role and permission catalogue. Creates no organization, user or sample data. | Every environment, production included |
| `npm run seed:dev` | Everything `seed` does, plus the dev organizations, the dev accounts and the sample data. Safe to run again. | Development only: refuses when `NODE_ENV=production` or without `ALLOW_DEV_ACCOUNTS="true"` |

The dev seed creates **Figbloom Digital Group** (`figbloom`, every account's
first organization, the full prototype data set) and **Figbloom Sandbox**
(`figbloom-sandbox`, Management and one Sales user, a small slice of data, for
the organization switcher). Accounts, all with the password
`figbloom-dev-local`: `dev.management@`, `dev.sales@`, `dev.sales2@`,
`dev.delivery@`, `dev.finance@` and `dev.tech@figbloom.local`. Dates in the
sample data are shifted to the day the seed runs, so "overdue" and "renewal due
in 27 days" always look right. The seed also creates the **Dev Super Admin**
(`dev.superadmin@platform.figbloom.local`), a platform identity kept apart from
tenant users (see "Dev accounts and production" below). Not seeded yet because
the models do not exist: the Customer Support account and payments, tags and
templates; they join the seed with their issues. If the
organization already has records (an older dev database) the sample data is
skipped rather than duplicated; run `npm run migrate:reset` for a clean demo
database. The sample data lives in `prisma/sampleData.ts` (from
`design-spec/crm-store.js`) and the seed in `prisma/devSeed.ts`.

### Dev accounts and production

Dev accounts (the `@figbloom.local` users and the Dev Super Admin) must never
exist or be usable outside development. Three guards, all required
(`CLAUDE.md` rule 10, FIG-1196):

1. **The dev seed refuses to run** when `NODE_ENV=production` or without
   `ALLOW_DEV_ACCOUNTS="true"`. The production seed (`npm run seed`) and the
   migrations never create a dev account.
2. **The dev sign-in is closed** unless `NODE_ENV=development` and
   `ALLOW_DEV_ACCOUNTS=true` (`devAccountsAllowed()` in `src/auth/devAccounts.ts`):
   `/dev-login`, `POST/DELETE /api/dev-session` and the platform holding page
   `/platform` answer 404 otherwise, and no dev account chip is offered. A
   production build is checked by `e2e/dev-accounts-closed.spec.ts`.
3. **Production refuses to boot** while any dev account exists
   (`src/auth/devAccountGuard.ts`, run from `src/instrumentation.ts`): it
   counts users whose email ends `@figbloom.local` and platform identities
   flagged `is_dev`, and stops the server with a message naming what it found.
   It also refuses when it cannot check. The only override is
   `E2E_ALLOW_DEV_ACCOUNTS=true` together with `ALLOW_DEV_ACCOUNTS=true`, which
   `playwright.config.ts` sets for its own server, because the e2e suite drives
   the production build against a seeded development database.

The Dev Super Admin signs in through the dev sign-in (`/dev-login`, or the dev
chip once F1.07 builds it), gets its own cookie, is audited
(`platform.dev_signin`) and lands on a "Platform console arrives in V1.1"
holding page. It has no organization, membership or tenant permission, the
tenant request path never reads its cookie, and the tenant-facing database role
has no privileges on its table (`platform_identities`, row-level security on
with no policy).

Other scripts: `npm run typecheck`, `npm run lint`, `npm run format`,
`npm run migrate:dev` (interactive, for authoring new migrations),
`npm run migrate:deploy` (non-interactive, for CI/deploys), `npm run build`
/ `npm run start` (production build/serve).

## Why there are two Postgres roles

Postgres row-level security has **no effect on the table owner or a
superuser**. The migration user (`DATABASE_URL`, the `figbloom` role in
local dev) owns every table and must stay privileged to run migrations —
so RLS would be a no-op if the application connected as that same role.

Instead, the application (and any RLS-dependent test) connects as a
separate, least-privilege `figbloom_app` role (`APP_DATABASE_URL`), created
by `npm run db:bootstrap-role` from the `APP_DB_PASSWORD` environment
variable — **never** from a value committed to source control. See
`scripts/db-admin.ts` and
`prisma/migrations/20260924081100_tenant_integrity_and_rls/migration.sql`.

## Tenant isolation, in three layers

1. **Composite tenant-integrity foreign keys.** Every organization-scoped
   parent table has a `UNIQUE (organization_id, id)` constraint, and every
   child reference to it gets an *additional* foreign key on
   `(organization_id, parent_id) -> parent(organization_id, id)`, so the
   database itself rejects any attempt to link a record to a parent in a
   different organization.
2. **Row-level security.** Every organization-scoped table has RLS enabled
   and forced, with a policy restricting rows to
   `organization_id = current_setting('app.current_organization_id')`.
   `src/db/orgScopedClient.ts` (`withOrgContext`) sets that session variable
   inside a transaction before running any query, and fails closed if it's
   ever missing.
3. **Application-level scoping.** Every repository function in
   `src/repositories/*` still takes and filters by `organizationId`
   explicitly. Layers 1–2 are the backstop for when this is missing, not a
   replacement for it.

Layer 2 does not apply to `adminDb` (the schema-owner client, `src/db/adminClient.ts`), so new code never touches tenant data through
it: see [docs/ADMINDB_RULE.md](docs/ADMINDB_RULE.md) and the allow-list test that enforces it.

## Application layers

`src/repositories/*` -> `src/services/*` -> `src/app/api/**/route.ts` /
`src/app/**/page.tsx`:

- **Repositories** (`src/repositories/*`) are thin, org-scoped data access
  — always take `organizationId` explicitly, always run through
  `withOrgContext`. No permission checks here.
- **Services** (`src/services/*`) are where RBAC is actually enforced:
  every function takes an `AuthContext` (a resolved active membership +
  its permission keys) and calls `requirePermission` /
  `requireOwnedRecordPermission` before touching data. Route handlers and
  pages call services, never repositories directly.
- **Routes/pages** (`src/app/**`) resolve the `AuthContext` via
  `resolveRequestContext(orgSlug)`, validate the request body/query against
  a zod schema (`src/app/api/_lib/validation.ts`, FIG-605 — see "Request
  validation" below), and delegate. `NotFoundError` means the record
  doesn't exist in the caller's organization at all; `ForbiddenError` means
  it exists but the caller's role/ownership doesn't permit the action.

One route intentionally doesn't follow this layering:
`/api/public/orgs/[orgSlug]/leads` has no `AuthContext` at all (there's no
session to resolve) and is authenticated by an API key instead — see
"Website lead capture" below.

Coverage: Companies, Contacts, and Leads have full CRUD + search +
duplicate detection + a UI, including lead ownership/assignment. Leads,
Contacts, Companies, and Deals also all have soft-delete archive/restore,
and Contacts/Companies can be merged when they turn out to be duplicates
(FIG-601) — see "Archive, restore, and merge" below. Deals have
full CRUD, a pipeline board grouped by stage, lead-to-deal conversion
(which can create its company/contact inline rather than requiring one to
already exist — FIG-601), and won/lost-outcome recording — see "Deal
outcomes" below. Proposal
References are a minimal create/list/status-update slice scoped to a
single deal, not a full proposal-generation subsystem. Activities and
Tasks have full CRUD + a timeline/list UI, linked to any of
Company/Contact/Lead/Deal, including Company's and Contact's own detail
pages (FIG-600) — see "Activities and Tasks" below. Audit history is
recorded for ownership changes, deal outcome changes, and (FIG-600) other
important field changes (status/stage/lifecycle/re-parenting), surfaced
read-only on Company, Contact, Lead, and Deal detail pages for
`audit.view` holders. Communications (FIG-598) have full CRUD + a timeline UI on Company,
Contact, Lead, and Deal detail pages, plus a "send and log email" action
that sends real mail through the same SMTP infrastructure as every other
outbound email in this project — see "Communications" below.
CompanyService has full CRUD + UI on the Company detail page ("Services"),
gated by its own `company_services.view`/`.manage` permissions. The 5
controlled reference-data catalogs (Pipeline Stages, Lead Sources, Lead
Statuses, Lost Reasons, Services) have a management UI on the Settings page
(FIG-599) — see "Reference data and website lead assignment" below.
`/reports` gives every
role with a reporting permission a personal "actionable work" view, and
gives `reporting.view.all` holders organization-wide metrics with
owner/source/stage/service/date-range filters — see "Reports" below.

## Request validation (FIG-605)

Every API route that accepts a body or query filters validates it against
a zod schema before calling its service — `parseJsonBody(request, schema)`
/ `parseQueryParams(searchParams, schema)`
(`src/app/api/_lib/validation.ts`), used in place of each route's own
`request.json()` + `as {...}` cast + hand-written required-field checks.
A rejection is always a 400 with a consistent
`{ error: string, issues?: [{ path, message }] }` shape
(`handleRoute.ts`'s `mapErrorToResponse`) — `issues` is only present for a
zod-shaped rejection, and `error` alone stays exactly the shape every
existing client already reads, so this didn't require touching 42 call
sites that do `body.error ?? "..."`.

This only covers the request's **shape** — required-ness, types, enum
membership, basic formats. Business-rule validation (does this id exist in
this organization, is this role transition allowed, is this record already
archived) stays in the service layer, which `scripts/*.ts` call directly
too, not just routes — duplicating those checks into zod would mean two
sources of truth that could drift. The one route-level exception is the
public website lead-capture and inbound-email endpoints
(`/api/public/orgs/[orgSlug]/**`), which deliberately keep their existing
hand-rolled, lenient parsing: they're third-party webhook targets where a
stray extra field or wrong type should degrade gracefully, not 400 a
retry-on-failure provider.

## Deal outcomes are driven by pipeline stage, not set directly

`Deal.outcome`/`wonAt`/`lostAt`/`lostReasonId` only change as a side effect
of moving a deal onto a different `PipelineStage`
(`src/services/dealService.ts#resolveOutcomeFields`): a stage flagged
`isWon` records WON, a stage flagged `isLost` requires a `lostReasonId` and
records LOST, and any other stage reopens the deal. The service layer never
accepts `outcome` as a raw client-supplied field — a deal can't be marked
won or lost without actually moving it through a won/lost-flagged stage.

## Deal value visibility

The owner of a deal can always see the value they themselves quoted
(`deals.view.own`/`deals.edit.own`); seeing another member's deal value
requires the dedicated `deals.view.value` permission. A caller with
`deals.view.all` but not `deals.view.value` still sees every deal, just
with `value` masked to `null` (`valueMasked: true` on the response) rather
than the record being withheld outright.

## Activities and Tasks share one ownership check

Both link to an arbitrary subset of Company/Contact/Lead/Deal, and both
have their own flat permission that says nothing about *which* records the
caller may touch. `src/services/recordAccess.ts#assertCanAccessLinkedRecords`
re-runs each linked parent's own service-layer view check
(`companyService.getCompany`, `leadService.getLead`, etc.) rather than
inventing a parallel ownership model, so holding the flat permission alone
isn't enough to read or write against a record you can't otherwise see.
Tasks have no dedicated `tasks.edit` permission — a task can be updated by
its assignee, its creator, or anyone holding `tasks.assign.any` (see
`src/services/taskService.ts#canManageTask`).

## Company/Contact timelines aggregate across their leads and deals (FIG-600)

A Company's or Contact's own Activity timeline isn't limited to Activities
directly linked to that Company/Contact row — it also pulls in every
Activity logged against any Lead or Deal that belongs to it
(`src/services/activityService.ts#listActivitiesForCompany`/
`listActivitiesForContact`), since in practice almost every activity gets
logged against whichever Lead/Deal a rep is actively working, not the
Company/Contact record itself. The lead/deal ids that feed this
aggregation are first filtered down to what the caller is actually allowed
to see (`leads.view.own`/`.all`, `deals.view.own`/`.all`) before the
timeline query ever runs, so viewing a shared Company's page never leaks a
colleague's lead's activity log that the Lead's own detail page would
403 you for directly. Tasks on Company/Contact pages are not aggregated
this way — only tasks directly linked to that Company/Contact, matching
the AC's narrower "created and viewed from contact and company pages."

## Archive, restore, and merge (FIG-601)

Lead, Contact, Company, and Deal all support soft-delete:
`archivedAt`/`archive`/`restore` on each, gated by its own permission
(`leads.archive.own`/`.all`, `deals.archive.own`/`.all` -- same own/all
split as edit, since an owner can retire their own dead lead/deal without
Management; `contacts.archive`/`companies.archive` -- flat, matching
those two entities' existing single-tier permissions). Archiving only
sets a timestamp and hides the record from default lists/duplicate
detection -- nothing is deleted, unlinked, or otherwise touched, and
restoring is the exact reverse. There is no hard-delete route anywhere in
the product; the one place a record is ever truly removed is the
GDPR/Kenya DPA erasure script, which is a different thing entirely -- see
"Data deletion requests," below.

Contacts and Companies can additionally be **merged** when they turn out
to be the same company/person entered twice (`contacts.merge`/
`companies.merge`): every Activity/Task/Communication/Lead/Deal (and, for
companies, Contact and CompanyService) pointing at the "loser" gets
re-pointed at the "winner" in one transaction, then the loser is archived
with `mergedIntoId` set so its old page can show where its history went.
The loser's own fields (name, email, phone, ...) are left untouched --
only its *relationships* move. Lead and Deal have no merge action of
their own; a duplicate Lead/Deal is just archived.

Lead-to-deal conversion (`leadService.convertLead`) no longer requires an
existing Company -- `newCompany`/`newContact` create one (and optionally
a Contact) inline, in the same transaction as the Deal, backfilling the
Lead itself so both records agree on the new company/contact. Gated by
`companies.create`/`contacts.create` in addition to the existing
`leads.convert` + edit check, so conversion can't become a side door
around those permissions.

## Data deletion requests (GDPR / Kenya DPA)

See `docs/DATA_DELETION_REQUESTS.md` for the full request-handling
process and `scripts/erase-data-subject.ts` (FIG-601) for the actual
erasure step -- a standalone admin script (dry-run by default), not a web
route, scoped to Contact only (a Company is a business entity, not a
GDPR/DPA data subject). This is a different thing from archiving above:
archiving hides a record and is fully reversible; erasure actually deletes
the Contact row and its directly-linked Activities/Tasks/Communications,
and is not.

## Reports

`/o/[orgSlug]/reports` (`src/services/reportingService.ts`) has two parts,
gated independently:

- **Your actionable work** — due-today follow-ups, overdue tasks, new
  leads, and stalled deals. Shown to anyone holding `reporting.view.own`
  or `.all`; each sub-section reuses the existing
  `leadService`/`dealService`/`taskService` own/all scoping and value
  masking rather than re-deriving it, so it degrades per-role
  automatically (a role with no `tasks.*`/`leads.*` permission simply sees
  those sections empty).
- **Organization metrics** — lead volume by source, conversion rate,
  won/lost deals, pipeline value by stage, sales by service, and
  follow-up performance, filterable by owner/source/stage/service/date
  range. Gated by `reporting.view.all` (Management only); value-bearing
  aggregates are nulled out (not the whole metric withheld) for a caller
  without `deals.view.value`, and charts fall back to plotting counts
  instead of value in that case. Each of the five metrics above is also a
  chart (recharts), not just a table (FIG-603). Metric definitions are
  documented in-page, with the full reference (queries, scoping, masking)
  in [`docs/REPORTING_METRICS.md`](docs/REPORTING_METRICS.md).
- **Page usage** (FIG-752) — weekly active users and visits per page, for
  measuring internal adoption (e.g. "does every Management user open
  /reports at least weekly"). Also `reporting.view.all`-gated, fixed to a
  trailing 7 days. Every top-level page records a view (page label +
  membership + timestamp only — never a record id or anything else) right
  after it resolves its request context.

Org-wide reports can also be exported as CSV (`export.bulk` permission) —
the same multi-section export used for the Export CSV link on the Reports
page, resolving lead source/pipeline stage/service IDs to their names
rather than exporting raw UUIDs.

## Website lead capture

`POST /api/public/orgs/[orgSlug]/leads` lets FigBloom's public website send
form submissions straight into the CRM as leads, with no CRM session
involved — a separate, differently-authenticated namespace from every
other route under `/api/orgs/[orgSlug]/**`. Authenticated by a static
per-organization API key (`x-figbloom-api-key` header), generated and
rotated from `/o/[orgSlug]/settings` (Management only) — see that page for
the exact request shape. Only `name` and one of `email`/`phone` are
required; everything else (company, source, service interest, message,
UTM params) is best-effort and never blocks the submission. Accepted
submissions are assigned an owner and get an auto-created follow-up task.
See `IMPLEMENTATION_NOTES.md` for why a static key was chosen over a
signed webhook.

Assignment checks the org's configurable rules first (FIG-751, same
settings page, "Website lead assignment rules"): ordered rules that match
on lead source and/or service, each assigning to either a specific rep or
its own round-robin group. The first matching rule with a currently-
eligible assignee wins; no match (or a matched rule with nobody eligible)
falls back to the org-wide switch below it (FIG-599, "Lead assignment"):
round-robin (the default) or leave every new lead unassigned for manual
triage.

Abuse protection (FIG-594) always applies: per-key and per-IP rate
limiting (429, tunable via `WEBSITE_LEAD_RATE_LIMIT_*` in `.env.example`),
a request-body size cap, and field length limits. Allowed origins, a
honeypot field, and Cloudflare Turnstile captcha are each optional,
configured per key from the same settings page, and off unless you turn
them on. Every attempt -- accepted or rejected -- shows up in that page's
"Recent activity" table. A key can be rotated (replaced immediately) or
revoked outright (disabled, no replacement) from there too.

## Reference data (FIG-599, FIG-750)

The 6 organization-configurable catalogs behind Lead/Deal/Company
dropdowns -- Pipeline Stages, Lead Sources, Lead Statuses, Lost Reasons,
Services, and Customer Lifecycle States -- have a management UI on
`/o/[orgSlug]/settings` (`configuration.manage`, Management only): add,
rename, reorder (move up/down), and deactivate/reactivate each entry;
Pipeline Stages also edit `probability`/`isWon`/`isLost`, Services also
edit `category`.

Deactivating never deletes anything and can never orphan a record: every
one of these catalogs is referenced from Lead/Deal/Company by a foreign
key that's either `onDelete: Restrict` (the ones that are required, e.g.
`Lead.leadStatusId`) or `onDelete: SetNull` (the optional ones) -- a true
hard delete was never on the table. `isActive` only gates which values a
*new* record can pick; an existing record keeps showing its value
regardless, and the settings UI shows how many records currently use each
entry before you deactivate it.

## Notifications and outbound delivery

Email (real SMTP once configured, otherwise logged -- same pattern as
password-reset/invite mail) covers three things (FIG-597):

- **New lead assignment** -- the assignee gets an in-app notification (bell
  icon, top bar) and an email, whether they were assigned manually
  (`/o/[orgSlug]/leads`' assign control) or picked up automatically by the
  website lead-capture round-robin.
- **Task due/overdue** -- generated by `npm run notifications:sweep`
  (`scripts/notifications-sweep.ts`), since nothing in a request/response
  cycle "notices" a task crossing into due or overdue on its own. There's
  no scheduler in this project's deployment, so this script needs to be
  invoked on an interval by whatever recurring-task mechanism your host
  provides -- see `docs/DEPLOYMENT.md`, "Scheduled jobs."
- **Website enquiry acknowledgement** -- a one-off email to the enquirer
  themselves (no CRM account, so no in-app notification), off by default,
  toggled per organization from `/o/[orgSlug]/settings`.

Every user controls their own email/in-app preference per notification
type from Settings — "Notification preferences" (self-service, every
active member, no permission required beyond being one). A delivery that
fails is retried with backoff by the same sweep script, up to 5 attempts,
and the failure reason is kept on the delivery row
(`NotificationDelivery.lastError`) rather than silently dropped.

SMS/WhatsApp is architecturally supported (a `NotificationDelivery` row
with `channel: SMS` goes through the exact same create/attempt/retry path
as email) but not wired to a real provider -- no account exists for this
project, so it logs instead of actually sending, the same documented gap
as captcha before a secret is configured (FIG-594). See
`src/notifications/sms.ts`.

## Error tracking (Sentry, FIG-753)

`@sentry/nextjs` is wired into both ends: every `logger.error`/
`logger.fatal` call (`src/lib/logger.ts`) also reports to Sentry, plus
Next.js's own `onRequestError` hook for framework-caught rendering/
data-fetching errors (`src/instrumentation.ts`) on the backend; client-side
render/hydration errors via `src/app/error.tsx` and `src/app/global-error.tsx`
(`src/instrumentation-client.ts` is the client init). No email address,
phone number, or deal/money value is ever sent -- `src/lib/sentryScrub.ts`
redacts known-sensitive fields outright and pattern-scrubs anything that
looks like an email/phone embedded in free text, applied to every event
(client, server, and the logger bridge alike). Complete no-op without
`NEXT_PUBLIC_SENTRY_DSN` set, same documented-gap pattern as SMTP/SMS
before a real provider is configured -- see `docs/DEPLOYMENT.md`'s
"Error tracking" section for setup.

## Data import/export (CSV)

Companies, Contacts, and Leads each have a CSV import on their list page
(Management only, `companies.import`/`contacts.import`/`leads.import`):
pick a file, map its columns to CRM fields (pre-filled with a best-effort
guess from the file's own header names), choose what to do with a likely
duplicate (skip it, or create anyway), and import. References by name
(company, lead status/source, service interest, lifecycle state) and by
email (owner) are resolved against this organization's own data — an
unresolvable reference fails just that row, with a reason, rather than the
whole file; the row-level error report is downloadable as its own CSV.
Every import run is audited as one event with its outcome counts, not one
event per row.

Companies, Contacts, Leads, and Deals each have a CSV export on their list
page; Reports has one on `/o/[orgSlug]/reports` (`export.bulk`, in addition
to `reporting.view.all`). Export reuses each entity's existing service-layer
`list*` function, so permission scoping (own vs. all) and deal value
masking apply to an export exactly as they do to the UI — exporting never
reveals a value the exporter couldn't already see on screen. The response
streams as it's generated rather than building the whole file in memory
first.

There's no job queue in this project, so very large imports/exports are
handled directly rather than handed off to a background worker: import
streams the uploaded file row-by-row (memory never scales with file size)
up to a configurable row ceiling (`IMPORT_MAX_ROWS`, default 20,000); export
streams its response as it serializes. See `IMPLEMENTATION_NOTES.md` --
"Data import/export (FIG-596)" -- for the full reasoning.

## Communications

Every Company, Contact, Lead, and Deal detail page has a Communications
section (`communications.view`/`.create`), alongside Activities: logging a
communication never sends anything (a record of a call, a meeting, or an
email that happened outside the CRM), while "Send email" actually sends
real mail -- through the same SMTP-or-log infrastructure as password-reset
and notification emails -- and logs the result as a side effect. A send
that genuinely fails (SMTP configured but the attempt errors) is never
logged, so there's no false record of mail that didn't go out.

Inbound email -- someone replying to a contact outside the CRM -- is
BCC-to-CRM style: a per-organization token
(`/o/[orgSlug]/settings`, "Inbound email") authenticates a webhook
(`POST /api/public/orgs/[orgSlug]/communications/inbound`) that a real
inbound-email provider (Postmark/Mailgun/SendGrid inbound parse) would be
configured to call. It matches the sender's email against an existing
Contact and logs it there (and on that contact's company, if any); a
sender matching no contact is simply not logged, not an error. No real
inbound-email provider account exists for this project -- see
`docs/DEPLOYMENT.md` -- so nothing calls this webhook yet, but it's a real,
tested endpoint ready to be wired to one.

CompanyService (`company_services.view`/`.manage`) tracks which of
FigBloom's services a company holds, independent of any single deal, on
the Company detail page's "Services" section.

## Authentication

`/login` is real: email + password, checked against a bcrypt hash
(`src/auth/password.ts`), backed by a revocable, DB-stored session
(`src/auth/session.ts`) — not a stateless token, so a password reset or a
manual revoke actually invalidates it immediately. `/forgot-password` and
`/reset-password` cover account recovery (and doubles as how a user with no
password yet sets their first one). `/signup` creates the account and signs
the caller in, but grants no organization access on its own — actual
Membership creation is still the admin/approved-process step FIG-437
describes (see "Member administration," below), so a fresh signup lands on
a clear "no access yet" message rather than the `figbloom` dashboard.
Password-reset emails send over real SMTP once `SMTP_HOST` is set
(`.env.example`); with nothing configured, the reset link is logged
server-side instead, which is what local dev and the test suite run
against today. See `IMPLEMENTATION_NOTES.md` — "Real authentication
(FIG-592)" — for the provider decision and everything else.

> **`/dev-login` is a no-password auth stub, not part of the system
> above.** `/dev-login` and its `/api/dev-session` endpoint
> (`src/auth/devSession.ts`) let anyone sign in as any seeded user by
> email alone — no password, no invite, no session revocation. It exists
> purely so permission/ownership logic can be exercised locally without
> setting a password on every seeded user.
>
> It only works when `NODE_ENV` is **exactly** `"development"` — checked
> at request time in both the page and the API route, and additionally
> baked into a static 404 at build time (FIG-605; this used to only check
> `NODE_ENV !== "production"`, which left it silently reachable on
> staging, test, or any deploy that simply left `NODE_ENV` unset — see
> `IMPLEMENTATION_NOTES.md`, "Real authentication (FIG-592)"). `npm run
> dev` sets `NODE_ENV=development` automatically, so normal local
> development is unaffected; anywhere else, set `NODE_ENV` to something
> else explicitly (`production`, or anything other than `development`) to
> keep this disabled.

### Figbloom sign-in (production on AWS)

On Figbloom's AWS production (`crm.figbloom.org`), `COGNITO_SIGN_IN=on` moves sign-in to Figbloom's own sign-in
page, shared by every Figbloom product (`ERP/CRM_COGNITO_CONTRACT.md`). Everywhere else the switch is off and
everything above works exactly as described. With it on:

- `src/middleware.ts` sends `/login` to `/auth/figbloom/start`, and `/forgot-password` and `/reset-password` to
  the sign-in page's "Forgot password". The frozen pages' files are unchanged.
- `/auth/figbloom/callback` exchanges the code (CRM's client secret, PKCE), verifies the ID token, finds the
  `User` by `identitySub` (or links one by verified email, or creates one with no organisation), and sets the
  usual `figbloom_session` cookie: sessions, lifetimes and revocation are CRM's own, as before.
- `/signup` and `/accept-invite` keep their forms: the password creates the person's Figbloom account through
  the Platform API (`src/auth/figbloom/platformClient.ts`). CRM stores no password. A sign-up gets a "Confirm
  your email" link, so Figbloom's "Forgot password" can reach them.
- `POST /api/auth/login` answers `410 use_figbloom_sign_in`; sign-out also ends the sign-in page's session.
- Lockout and failed-attempt events are Figbloom's (Cognito's); CRM records the successful sign-ins.

Settings: see `.env.example` ("Figbloom sign-in"). Code: `src/auth/figbloom/`,
`src/services/figbloomSignInService.ts`, `src/app/auth/figbloom/`. Tests: `tests/figbloomSignIn.test.ts`.

### Figbloom platform and console (production on AWS)

With `PLATFORM_LINK_ENABLED=true` (Figbloom's AWS production; `ERP/CRM_PLATFORM_CONTRACT.md`), Figbloom staff run
CRM's organisations from the Figbloom console:

- Every organisation is registered with the platform when it's created or renamed
  (`src/services/platformLinkService.ts`). If the platform is away the change waits in `platform_sync_queue`;
  `npm run platform:sync` retries it (every 15 minutes, with the notifications sweep). Existing organisations:
  `npx tsx scripts/platform-backfill.ts` (dry run first, then `--apply`).
- The console reads summaries and creates organisations through `GET/POST /api/platform/organizations`
  (server to server, header `x-platform-secret`). A summary carries counts and the first admin, never deal values or
  customer data. Creating runs the normal provisioning (defaults, the admin invited as Management).
- The console suspends and reactivates through the platform, which posts a signed decision to
  `/api/platform/decisions` (`scripts/register-platform-webhook.ts` registers that address once). A `SUSPENDED`
  organisation keeps everything, but its members get an explained "access is paused" and their sessions in it end;
  website leads and inbound email keep arriving.

### The ERP portal, stage 1 (erp.figbloom.org)

`ERP/PORTAL_CONTRACT.md` 4.2, 5 and 11.3. Members, set-up from the platform and the bar are off by default and need
`PLATFORM_LINK_ENABLED=true`. **Sign-in without a click is the exception: it is on by default whenever
`COGNITO_SIGN_IN=on`** (as in Figbloom Accounting); `FIGBLOOM_AUTO_SIGN_IN=off` stops it.

- **Members** (`PLATFORM_MEMBERS=on`, `src/services/platformMembersService.ts`). When someone is invited, joins,
  changes role, is deactivated, reactivated or removed, or links their Figbloom account, CRM reports them with
  `PUT /products/crm/tenants/{orgId}/members { sub, status, is_admin }` (admin = Management). It goes through
  `platform_sync_queue` (entity kind `member`) and `npm run platform:sync` retries it with backoff; a failure never
  breaks the CRM action. Only linked organisations and people with a Figbloom account are reported. Existing people:
  `npm run platform:members-backfill` (dry run), then `npm run platform:members-backfill -- --apply`.
- **The platform's company id.** Registering an organisation now keeps the platform's company (tenant) id
  (`platform_links`, kind `tenant`). For organisations registered before, run `npx tsx scripts/platform-backfill.ts
  --apply` once (it only renames, and records the id).
- **Set-up from the platform** (`PLATFORM_EVENTS=on`, `src/services/platformEventsService.ts`).
  `platform.module.enabled` for `crm`, signed like the decisions, at `POST /api/platform/events`
  (`npx tsx scripts/register-platform-webhook.ts --events` registers it). It finds or creates the organisation, adds
  the event's admins as Management (linked by their Figbloom account, emailed "You've been added"), fills only empty
  details (display name, phone, address), links back and reports the people. The slug `figbloom` is never given out.
- **The Figbloom bar** (`FIGBLOOM_BAR=on`, `src/auth/figbloom/bar.ts`). Organisation pages load
  `https://erp.figbloom.org/bar/v1/bar.js` above CRM's own sidebar, send `Supports-Loading-Mode:
  credentialed-prerender`, and every sign-out (Figbloom or password) ends with the portal's sign-out. CRM sends no
  Content Security Policy; `barCspSources()` lists what one must allow.
- **Sign-in without a click** (`src/auth/figbloom/autoSignIn.ts`; **on by default with `COGNITO_SIGN_IN=on`**, unless
  `FIGBLOOM_AUTO_SIGN_IN=off`). A link with `?figbloom_company=` (or `?figbloom=1`) and no CRM session starts Figbloom
  sign-in with `prompt=none` and comes back to the page. A 5-minute cookie stops loops; `login_required`,
  `interaction_required` and `consent_required` go quietly to `/login`. Look-ahead requests (`Sec-Purpose` prefetch or
  prerender) get `425`, never a 2xx. `/?figbloom_company=<id>` opens that organisation for its members.
- **Switching to the portal's account** (`src/auth/figbloom/accountSwitch.ts`; needs automatic sign-in, so
  `COGNITO_SIGN_IN=on`). When CRM's session is a different Figbloom account from the portal's, CRM signs in again by
  itself (`prompt=none`) as the account Figbloom is signed in as, back to the same page. Two triggers: the bar's
  `figbloom-bar-account-mismatch` (with `FIGBLOOM_BAR=on`, when its `productSub` is CRM's session and its `portalSub` is a
  CRM user with an active membership; `POST /api/auth/figbloom-switch`), and a `?figbloom_company=` link to an
  organisation the person has no active membership in (`GET /auth/figbloom/switch`). The callback replaces CRM's
  session only if the new account can get in (that organisation, or any for the bar), and keeps it otherwise or on any
  error; only CRM's session ever ends. At most once per 5 minutes per browser (`figbloom_switch_tried`), and once per
  account pair in 10 minutes in a tab for the bar, so it can never loop.

## Member administration

`/o/[orgSlug]/settings` (Members section, `membership.view`/`.manage` +
`role.assign`) is the real add/invite/deactivate/role-change path — the
one-off `scripts/manual-add-second-sales-user.ts` is now only a shortcut
for local dev, not the only way in. Inviting someone creates a `PENDING`
membership and emails (or, with no SMTP configured, logs) an
`/accept-invite` link; nothing in `resolveActiveMembership` matches
`PENDING`, so the invite grants zero access until accepted. The
organization's last active Management member can't be deactivated or
reassigned away from Management — see `IMPLEMENTATION_NOTES.md` —
"Member/role administration (FIG-593)" — for the rest.

`/dev-login`'s behavior and its real disable condition are covered under
"Authentication" above, not repeated here. Nothing outside `src/auth/`
depends on which login path was used, only on the
`userId: string | null` that `getCurrentUserId()` /
`resolveRequestContext()` (`src/auth/requestContext.ts`) produce.

## Organization settings and tenant provisioning (FIG-604)

- **Settings → Organization profile** (`organization.manage_settings`,
  Management only): name, phone, website, address, timezone (validated
  against Node's IANA timezone database), default currency, working days/
  hours. Real typed columns on `Organization`, not another
  `OrganizationSetting` JSON row — see `IMPLEMENTATION_NOTES.md`.
- **Provisioning a new organization** is a staff-run CLI command, not a
  self-service or in-app flow (consistent with
  `documents/FIG-444 Subscriber Readiness Plan...md` §13's scope):
  ```bash
  npx tsx scripts/provision-organization.ts \
    --name "Acme Ltd" --slug acme-ltd \
    --admin-email jane@acme.co.ke --admin-name "Jane Doe" \
    [--role MANAGEMENT]
  ```
  Creates the organization, seeds FigBloom's default reference-data
  catalogs (review/edit under Settings before go-live), and invites the
  first admin through the same real accept-invite email flow as any other
  member invite — no preset password. The core logic
  (`src/services/organizationProvisioningService.ts#provisionOrganization`)
  is unit-tested; the script is a thin argv-parsing wrapper around it.
- **Offboarding and data export**: see `docs/TENANT_OFFBOARDING.md`.
  `scripts/export-organization.ts` writes one CSV per entity type;
  `scripts/offboard-organization.ts` deactivates every membership and
  marks the organization `INACTIVE` (dry-run by default, `--confirm` to
  act) — no business data is ever deleted by either script.

## CI, Docker, and deployment

`.github/workflows/ci.yml` runs lint, typecheck, migrations, and the full
test suite against a real Postgres service container on every PR and push
to `main`, plus a separate job that builds the Docker image itself.
`Dockerfile` builds a single image that serves both the running app and
the one-off deploy admin commands (`migrate:deploy`,
`db:bootstrap-role`/`db:grant-role`) — see `docker/entrypoint.sh`.
`GET /api/health` checks real database connectivity, not just that the
process is up; structured logs go to stdout via `pino`
(`src/lib/logger.ts`). None of this is written-and-hoped: the image was
actually built and run against this project's own dev Postgres, and the
backup/restore procedure below was actually executed, not just described.

See `docs/DEPLOYMENT.md` for the full deploy sequence, the staging/
production environment split, every required env var, secrets handling,
and the verified backup/restore procedure.

## Testing (FIG-602)

Three layers, each proving something the others can't:

- **Integration tests** (`tests/*.test.ts`, Vitest, `node` environment) --
  14 files when this layer was introduced (FIG-602), 32+ as of FIG-605:
  every service/repository call against a real Postgres, because RLS and
  the least-privilege `figbloom_app` role are the actual thing being
  tested, not something a mock could stand in for.
- **Component tests** (`tests/components/*.test.tsx`, Vitest, `jsdom`
  environment via `environmentMatchGlobs`) -- render real client
  components (`@testing-library/react`) and drive them like a user would
  (`@testing-library/user-event`): `ArchiveControl`, `MergeControl`,
  `TaskSection`, `CatalogEditor`, plus the FIG-603 report charts. `fetch`
  is stubbed per test
  (`vi.stubGlobal`) so these stay fast and don't need a server at all --
  this layer is for "does this form call the right endpoint with the
  right body and handle the response correctly," not "is the endpoint
  itself correct" (the integration suite's job).
- **End-to-end tests** (`e2e/*.spec.ts`, Playwright, real Chromium) -- a
  real browser against a real `next build`/`next start` instance and a
  real Postgres, logged in as a real seeded user through the real
  `/login` form (not the `/dev-login` bypass, which only works when
  `NODE_ENV` is exactly `"development"` -- see "Authentication" above).
  Covers: login
  (including a wrong-password rejection), and one continuous journey
  through create lead → assign → convert to deal (creating its company
  inline, FIG-601) → move pipeline stage → log an activity → create and
  complete a task. Website lead capture gets its own spec: it has no
  literal page to click through (the public endpoint exists to be called
  by an *external* site), so that spec generates a real website API key
  through Settings, POSTs to the real public endpoint with it, then
  confirms the resulting lead is visible through the real Leads UI.

Run them:

```bash
npm test              # integration + component tests (fast, no coverage)
npm run test:coverage # same, plus a coverage report + enforced thresholds
npm run e2e:install   # once -- downloads Playwright's Chromium
npm run build && npm run e2e   # e2e needs a built app; see playwright.config.ts
```

**Coverage** (`@vitest/coverage-v8`, configured in `vitest.config.ts`) is
enabled with real, currently-passing thresholds (`lines`/`statements`
35%, `functions` 55%, `branches` 65%) -- a floor to catch a real
regression, not an aspirational number nobody hits. The split is
intentional, not an oversight: `src/repositories`/`src/services` sit at
~85-100% each (hammered by 300+ integration tests), while most of
`src/app/**`'s route/page files sit at 0% in this report specifically
*because* they're exercised through real HTTP by the e2e suite instead --
V8 coverage is process-local to whatever ran the code, and Playwright
runs the app in its own separate process, so this Vitest-level report
can't see any of that. Raising the floor by excluding `src/app/**`
outright was considered and rejected: that's most of the application, and
hiding it from the report would make "coverage reporting" cosmetic rather
than honest.

All three layers run in CI (`.github/workflows/ci.yml`) on every PR/push
to `main`: lint, typecheck, migrate, `test:coverage` (thresholds enforced
-- a regression fails the build the same as a failing test), seed, build,
then the Playwright suite against that same build.
