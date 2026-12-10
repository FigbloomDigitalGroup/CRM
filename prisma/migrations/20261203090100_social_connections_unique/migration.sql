-- The organisation has one shared mailbox and one shared calendar, but one shared account per social network, so the shared-per-kind
-- rule now covers the email and calendar kinds only and social accounts get their own (one live account per network per organisation).
DROP INDEX "oauth_connections_live_shared_key";
CREATE UNIQUE INDEX "oauth_connections_live_shared_key" ON "oauth_connections"("organization_id", "kind")
  WHERE "revoked_at" IS NULL AND "membership_id" IS NULL AND "kind" <> 'SOCIAL';
CREATE UNIQUE INDEX "oauth_connections_live_social_key" ON "oauth_connections"("organization_id", "provider")
  WHERE "revoked_at" IS NULL AND "kind" = 'SOCIAL';
