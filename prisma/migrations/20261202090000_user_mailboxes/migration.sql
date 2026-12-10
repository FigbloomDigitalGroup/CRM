-- "My mailbox" (as in Figbloom HR): a person connects their own IMAP/SMTP mailbox and reads and sends from inside the CRM. Additive: one new
-- tenant table and three rate-limit actions. The password is sealed by the application (AES-256-GCM, bound to the organisation and member).
ALTER TYPE "AuthRateLimitAction" ADD VALUE IF NOT EXISTS 'MAILBOX_LOGIN';
ALTER TYPE "AuthRateLimitAction" ADD VALUE IF NOT EXISTS 'MAILBOX_SEND';
ALTER TYPE "AuthRateLimitAction" ADD VALUE IF NOT EXISTS 'MAILBOX_MANAGE';

CREATE TABLE "user_mailboxes" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "membership_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "imap_host" TEXT NOT NULL,
    "imap_port" INTEGER NOT NULL DEFAULT 993,
    "username" TEXT NOT NULL,
    "smtp_host" TEXT NOT NULL,
    "smtp_port" INTEGER NOT NULL DEFAULT 465,
    "password_enc" TEXT NOT NULL,
    "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_ok_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_mailboxes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_mailboxes_imap_port_chk" CHECK ("imap_port" IN (993, 143)),
    CONSTRAINT "user_mailboxes_smtp_port_chk" CHECK ("smtp_port" IN (25, 465, 587, 2525))
);
CREATE UNIQUE INDEX "user_mailboxes_organization_id_membership_id_key" ON "user_mailboxes"("organization_id", "membership_id");
ALTER TABLE "user_mailboxes" ADD CONSTRAINT "user_mailboxes_org_member_fk"
  FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships" ("organization_id", "id") ON DELETE CASCADE;
ALTER TABLE "user_mailboxes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_mailboxes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "user_mailboxes"
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));
