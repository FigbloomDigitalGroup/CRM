-- The company Admin level (ERP PORTAL_CONTRACT.md 11.1, platform.member.changed with is_admin): a company's Owners and
-- Admins are Management in CRM. CRM remembers when Management came from the company level, and the role it replaced,
-- so is_admin:false takes away only what the company level gave; Management given inside CRM stays.
--
-- Add-only and safe to run twice: a column with a default (every existing row means "given inside CRM") and a nullable
-- column.
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "admin_from_company" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "role_before_company_admin_id" TEXT;
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "company_admin_at" TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_before_company_admin_id_fkey"
    FOREIGN KEY ("role_before_company_admin_id") REFERENCES "roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
