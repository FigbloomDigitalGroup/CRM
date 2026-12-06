-- The ERP portal, stage 1 (ERP PORTAL_CONTRACT.md 4.2, 5 and 11.3): CRM reports who is in each organisation to the
-- Figbloom platform, sets an organisation up from platform.module.enabled, and knows the platform's company (tenant)
-- id of each organisation for the Figbloom bar and for ?figbloom_company= links.
--
-- Add-only and safe to run twice: two columns with defaults (no existing row changes meaning) and one partial
-- unique index.

-- Member reports wait in the same outbox as organisations (entity_kind 'member'). payload keeps the person's
-- Figbloom sub from when the change was queued; version goes up when a newer change arrives while a send is on its way.
ALTER TABLE "platform_sync_queue" ADD COLUMN IF NOT EXISTS "payload" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "platform_sync_queue" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;

-- platform_links also keeps the platform's company (tenant) id for each organisation, as rows with entity_kind
-- 'tenant'. One platform company has at most one CRM organisation, so platform.module.enabled delivered twice (or
-- twice at once) can never make a second one.
CREATE UNIQUE INDEX IF NOT EXISTS "platform_links_tenant_platform_id_key" ON "platform_links" ("platform_id") WHERE "entity_kind" = 'tenant';
