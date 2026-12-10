# Handover: CRM on AWS, Figbloom sign-in, and moving the Neon data (10 Dec 2026)

**Who this is for:** Given, and any agent working on CRM. Read this before the next push to `main` and before
moving any data. It explains what changed on `main` while you worked on `dev-given`, and what the data move needs.

**Short version**
- The live CRM is **https://crm.figbloom.org** on AWS (Ireland). Vercel and Neon are the old setup; the Vercel
  account has hit its limit and is blocked. Don't deploy to Vercel any more.
- People sign in with their **Figbloom account** (Amazon Cognito), not CRM's own password table. That is why your
  old logins and the accounts you created don't work on the AWS CRM: those users live in the Neon database, and
  their passwords were never in Cognito.
- Your #95 (`release/dev-given-to-main`) is live on AWS as image `6cbd2fa`. All 81 migrations applied cleanly.
- Builds and deploys now run in **GitHub Actions**, not on a laptop (see "Deploying").

## 1. How sign-in works on the live CRM

The contract is `ERP/CRM_COGNITO_CONTRACT.md` (in the ERP docs repo). On AWS, `COGNITO_SIGN_IN=on`.

- **Log in:** `/login` sends the person to Figbloom's sign-in page (Cognito managed login), then back to
  `/auth/figbloom/callback`. CRM then finds the user:
  1. by `users.identity_sub` (the Cognito `sub`);
  2. otherwise by **email**, but only if the email is verified in Cognito **and** that CRM user has no
     `identity_sub` yet. The `sub` is then stored on the user;
  3. otherwise it creates a `User` with **no membership** ("awaiting access").
- **Forgot / reset password:** handled by Figbloom's page, not CRM's.
- **Sign up** (`/signup`): the form stays, but the password goes to Cognito (`POST /users` on the platform API).
  CRM stores **no** `password_hash`. The person gets a "Confirm your email" link. Until they confirm it,
  Figbloom's forgot-password can't reach them.
- **Invitations:** an organisation's Management member invites an email. The person accepts at `/accept-invite`.
  - New to Figbloom: their account is created in Cognito with the password they type, and the email counts as proven.
  - Already has a Figbloom account: the typed password is ignored, and they use their Figbloom password.
- **Password rule** (Cognito pool): at least 8 characters, with upper and lower case, a digit and a symbol.
- Locally, keep `COGNITO_SIGN_IN` off (the default). CRM's own password login, tests and e2e work as before.

## 2. Moving the real data from Neon (accounts, emails, verification)

**Goal:** the Figbloom organisation's real data from Neon replaces the data in the AWS CRM's Figbloom organisation,
and everyone can sign in with Figbloom afterwards.

**Must not change** (otherwise the link to the Figbloom platform breaks and a duplicate company appears):
- organisation id `6d62ea94-577b-42ac-8f69-9d8540cf48ab`
- organisation slug `figbloom`
- `organizations.platform_tenant_id` (the Figbloom Digital Group platform company)
- the `identity_sub` of users already linked on AWS (Michael's, for example)

**Users and passwords**
- **Passwords cannot be moved.** Neon's `password_hash` values are CRM's own and Cognito can't import them. Bring
  users across **without** `password_hash`. Everyone signs in with Figbloom.
- **Keep each user's email exactly** (lowercase, trimmed). At first sign-in, step 2 above links the CRM user to the
  Figbloom account by email. That only happens when Cognito says the email is **verified**.
- **For each person, one of these applies:**
  1. **Already has a Figbloom account** (HR, Accounting or the ERP) with that email, verified: nothing to do. They
     sign in and are linked automatically.
  2. **No Figbloom account yet:** don't create Cognito users with passwords yourself. Either re-invite them from
     CRM (Settings, users), or ask Michael to create them from the console. A new account must have its email
     verified before the email link works.
  3. **Same person, different email** in CRM and Figbloom: fix one of the two emails before the move, or they will
     land as a new user with no access.
- **Memberships and roles** come across with the data. A user who links by email gets their old memberships.
- Don't copy `identity_sub` values from Neon. Neon has none; they are set at first sign-in.

**How to send the data:** a `pg_dump` of the Neon database (custom format, `-Fc`), shared privately with Michael.
Not in git, not in Linear. The move is done on AWS:
1. back up the AWS database;
2. load into a scratch database and run the checks in `docs/MIGRATION_VERIFICATION.md`;
3. map the organisation to the ids above;
4. load into production with CRM stopped;
5. check sign-in for 2–3 real people.

Plan about half a day, and agree a time when nobody edits CRM. Tell Michael which Neon tables you added after
Nov 11 that `docs/DATA_MIGRATION.md` doesn't cover.

**Before the move, list for Michael:**
- the users (email, name, role) in Neon's Figbloom organisation
- which of them already have a Figbloom account
- any emails that differ between CRM and Figbloom

## 3. Pushing to `main` and deploying

- Work on `dev-given` or feature branches. Open a PR into `main`. Michael approves. CI must be green.
- **The Vercel check fails** ("Account is blocked"). Ignore it; it isn't needed any more and can be removed.
- **New migrations:** additive only, and never edit an applied one. Production now has everything up to `6cbd2fa`.
  Each migration runs on deploy as the migrator role; the app role (`figbloom_app`) gets grants from
  `db:grant-role`. Don't grant the app role access to platform tables or `identity_sub` changes (closed in #95).
- **When a PR merges to `main`**, `.github/workflows/image.yml` builds the image in GitHub and pushes
  `figbloom/crm:<7-char sha>` to AWS. No laptop Docker is needed.
- **To deploy:** GitHub > CRM > Actions > **Image** > **Run workflow** on `main`. Leave the tag empty for the
  latest commit, or type an older sha to roll back. It runs in the `production` environment (main only) and
  restarts CRM on its server. A failed migration stops the deploy, and the old version keeps running.
- Production settings live in AWS Secrets Manager (`figbloom/crm/settings`). Ask Michael to add or change one.
  Never put secrets in the repo, workflows or `.env` files you commit.
- **Read before changing sign-in, emails or storage:** `ERP/CRM_COGNITO_CONTRACT.md`,
  `ERP/CRM_PLATFORM_CONTRACT.md`, `docs/DEPLOYMENT.md`.

## 4. For agents (checklist before a PR to `main`)

1. `git fetch` and rebase or merge `origin/main`. `main` has commits not on `dev-given`: the CI image workflow and
   the Dockerfile `BUILD_NODE_OPTIONS` argument.
2. Don't remove or weaken: the `/auth/figbloom/*` routes, the `COGNITO_SIGN_IN` switch, the `identity_sub` rules,
   the platform link (`PLATFORM_LINK_ENABLED`, `/api/platform/*`), or the S3 storage driver.
3. Run `npm run lint`, `npm run typecheck` and the tests, plus the migrations guard if you added a migration.
4. Explain any migration in the PR, saying whether it is safe on a live database with data.
5. Never write data-move scripts that touch production directly. The move in section 2 is done with Michael.
