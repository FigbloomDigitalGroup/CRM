-- Connected social accounts (Instagram, Facebook, TikTok) are stored as OAuth connections of kind SOCIAL.
-- This only widens the two allowed-value checks; no row changes, so it is safe on a live database.
ALTER TABLE "oauth_connections" DROP CONSTRAINT "oauth_connections_kind_chk";
ALTER TABLE "oauth_connections" ADD CONSTRAINT "oauth_connections_kind_chk" CHECK ("kind" IN ('EMAIL', 'CALENDAR', 'SOCIAL'));
ALTER TABLE "oauth_connections" DROP CONSTRAINT "oauth_connections_provider_chk";
ALTER TABLE "oauth_connections" ADD CONSTRAINT "oauth_connections_provider_chk" CHECK ("provider" IN ('GOOGLE', 'MICROSOFT', 'INSTAGRAM', 'FACEBOOK', 'TIKTOK'));
