-- Meet now transcripts and summaries (as in Figbloom HR). Additive: one new tenant table.
CREATE TABLE "meeting_transcripts" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "membership_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "participant_name" TEXT NOT NULL DEFAULT '',
    "transcript" TEXT NOT NULL DEFAULT '',
    "summary" TEXT,
    "summary_model" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meeting_transcripts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "meeting_transcripts_organization_id_membership_id_created_at_idx" ON "meeting_transcripts"("organization_id", "membership_id", "created_at");
ALTER TABLE "meeting_transcripts" ADD CONSTRAINT "meeting_transcripts_org_member_fk"
  FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships" ("organization_id", "id") ON DELETE CASCADE;
ALTER TABLE "meeting_transcripts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "meeting_transcripts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "meeting_transcripts"
  USING (organization_id = current_setting('app.current_organization_id', true))
  WITH CHECK (organization_id = current_setting('app.current_organization_id', true));
