-- platform.member.changed ordering: with company_admin_at, the delivery id of the latest applied event breaks ties
-- between two different events with the same occurred_at (the higher delivery id wins), so neither is silently dropped.
-- Add-only and safe to run twice.
ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "company_admin_delivery_id" TEXT;
