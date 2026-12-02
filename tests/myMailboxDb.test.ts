import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAssistantProviderFactory } from "../src/assistant/provider";
import { ForbiddenError, NotFoundError, ValidationError } from "../src/auth/errors";
import { adminDb } from "../src/db/adminClient";
import { getUnscopedAppClientForTests, withOrgContext } from "../src/db/orgScopedClient";
import { deleteTranscript, getTranscript, listTranscripts, saveTranscript, summariseTranscript } from "../src/services/meetingTranscriptService";
import { disconnectMailbox, getAccount, listFolders, logMessageOnRecord, sendFromMailbox } from "../src/services/mailboxService";
import { createContact } from "../src/services/contactService";
import { createTestContext, createTestOrganization, getLeadStatusId } from "./helpers/fixtures";

const previousKey = process.env.INTEGRATION_ENCRYPTION_KEY;
// These are V1.1 features: the test organisations run on release V1.1 (the V1 refusal is tested in releaseGateV11.test.ts).
const ORIGINAL_RELEASE = process.env.ACTIVE_RELEASE;
beforeAll(() => {
  process.env.ACTIVE_RELEASE = "v1.1";
  process.env.INTEGRATION_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
});
afterAll(() => {
  setAssistantProviderFactory(null);
  if (ORIGINAL_RELEASE === undefined) delete process.env.ACTIVE_RELEASE;
  else process.env.ACTIVE_RELEASE = ORIGINAL_RELEASE;
  if (previousKey === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY;
  else process.env.INTEGRATION_ENCRYPTION_KEY = previousKey;
});

async function world() {
  const org = await createTestOrganization("Mbx");
  const management = await createTestContext(org.id, "MANAGEMENT", "mbx.mgmt");
  const sales = await createTestContext(org.id, "SALES", "mbx.sales");
  const colleague = await createTestContext(org.id, "SALES", "mbx.colleague");
  const finance = await createTestContext(org.id, "FINANCE", "mbx.fin");
  const other = await createTestOrganization("MbxCross");
  const stranger = await createTestContext(other.id, "SALES", "mbx.stranger");
  return { org, management, sales, colleague, finance, stranger };
}

describe("My mailbox (own IMAP/SMTP mailbox)", () => {
  it("is private to the member: nobody else, in this organisation or another, sees or uses it; the password is never returned", async () => {
    const { org, sales, colleague, stranger } = await world();
    await adminDb.userMailbox.create({
      data: { organizationId: org.id, membershipId: sales.membershipId, email: "sam@client.test", imapHost: "mail.client.test", username: "sam@client.test", smtpHost: "mail.client.test", passwordEnc: "v1.fake.fake.fake" },
    });
    const mine = await getAccount(sales);
    expect(mine.account).toMatchObject({ email: "sam@client.test", imapHost: "mail.client.test", imapPort: 993, passwordSet: true });
    expect(JSON.stringify(mine)).not.toMatch(/passwordEnc|v1\.fake/);
    expect((await getAccount(colleague)).account).toBeNull();
    expect((await getAccount(stranger)).account).toBeNull();
    // the colleague has no mailbox, so nothing is read for them
    await expect(listFolders(colleague)).rejects.toMatchObject({ status: 404, message: "Connect your mailbox first" });
    // row-level security: another organisation's context cannot see the row at all
    const seen = await withOrgContext(stranger.organizationId, (tx) => tx.userMailbox.count());
    expect(seen).toBe(0);
    const raw = getUnscopedAppClientForTests();
    expect(await raw.userMailbox.count().catch(() => 0)).toBe(0); // no organisation set: fails closed
  });

  it("needs the mail.use permission", async () => {
    const { finance } = await world();
    for (const call of [() => getAccount(finance), () => listFolders(finance), () => sendFromMailbox(finance, { to: ["a@b.co"] }), () => disconnectMailbox(finance)]) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("disconnecting deletes the saved password and is safe to repeat", async () => {
    const { org, sales } = await world();
    await adminDb.userMailbox.create({ data: { organizationId: org.id, membershipId: sales.membershipId, email: "sam@client.test", imapHost: "mail.client.test", username: "sam@client.test", smtpHost: "mail.client.test", passwordEnc: "v1.fake.fake.fake" } });
    await disconnectMailbox(sales);
    expect(await adminDb.userMailbox.count({ where: { organizationId: org.id } })).toBe(0);
    await expect(disconnectMailbox(sales)).resolves.toEqual({ ok: true });
    expect(await adminDb.auditEvent.count({ where: { organizationId: org.id, action: "mailbox.disconnected" } })).toBe(1);
  });

  it("logging an email on a record needs a record the person may write to, and a connected mailbox", async () => {
    const { org, sales, colleague, finance } = await world();
    const { contact } = await createContact(sales, { firstName: "Jane", lastName: "Known", email: "jane@client.test" });
    const lead = await adminDb.lead.create({ data: { organizationId: org.id, leadStatusId: await getLeadStatusId(org.id), ownerMembershipId: sales.membershipId, contactId: contact.id } });
    await expect(logMessageOnRecord(sales, { folder: "INBOX", uid: "1" })).rejects.toMatchObject({ status: 400 });
    await expect(logMessageOnRecord(finance, { folder: "INBOX", uid: "1", leadId: lead.id })).rejects.toBeInstanceOf(ForbiddenError);
    // a colleague's lead is not theirs to write to
    await expect(logMessageOnRecord(colleague, { folder: "INBOX", uid: "1", leadId: lead.id })).rejects.toThrow();
    // the owner, with no mailbox connected
    await expect(logMessageOnRecord(sales, { folder: "INBOX", uid: "1", leadId: lead.id })).rejects.toMatchObject({ status: 404, message: "Connect your mailbox first" });
    expect(await adminDb.communication.count({ where: { organizationId: org.id } })).toBe(0);
  });
});

describe("Meet now transcripts and summaries", () => {
  const long = "Sales: we agreed to send the revised quote on Friday and to call the client back on Monday about the delivery date. ".repeat(2);

  it("saves, updates and lists a person's own transcripts; colleagues and other organisations see nothing", async () => {
    const { management, sales, colleague, stranger } = await world();
    const first = await saveTranscript(sales, { code: "Weekly Sync", participantName: "Sam", transcript: "Sales: hello" });
    expect(first.code).toBe("weeklysync");
    const again = await saveTranscript(sales, { id: first.id, code: "weekly sync", transcript: long });
    expect(again.id).toBe(first.id);
    expect((await listTranscripts(sales)).items).toHaveLength(1);
    expect((await listTranscripts(colleague)).items).toHaveLength(0);
    expect((await listTranscripts(stranger)).items).toHaveLength(0);
    await expect(getTranscript(colleague, first.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getTranscript(stranger, first.id)).rejects.toBeInstanceOf(NotFoundError);
    // a colleague cannot overwrite it by id: they only ever create their own
    await expect(saveTranscript(colleague, { id: first.id, code: "x", transcript: "tampered" })).rejects.toBeInstanceOf(NotFoundError);
    expect((await getTranscript(sales, first.id)).transcript).toBe(long);
    // Management can read and delete everyone's
    expect((await listTranscripts(management)).items).toHaveLength(1);
    expect((await getTranscript(management, first.id)).transcript).toBe(long);
    await deleteTranscript(management, first.id);
    expect((await listTranscripts(sales)).items).toHaveLength(0);
  });

  it("needs the meetings permission and a code, and refuses a huge transcript", async () => {
    const { finance, sales } = await world();
    await expect(saveTranscript(finance, { code: "a", transcript: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveTranscript(sales, { code: "  ", transcript: "x" })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveTranscript(sales, { code: "a", transcript: "x".repeat(200_001) })).rejects.toBeInstanceOf(ValidationError);
  });

  it("writes a summary with the assistant model, only for the owner, and says plainly when it is not set up", async () => {
    const { management, sales } = await world();
    const saved = await saveTranscript(sales, { code: "sync", transcript: long });
    let seen = "";
    setAssistantProviderFactory(async () => ({
      id: "fake",
      async complete(request) {
        seen = request.messages[0]!.content;
        return { text: "Overview: quote on Friday.", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, model: "fake-model" };
      },
    }));
    const done = await summariseTranscript(sales, saved.id);
    expect(done.summary).toBe("Overview: quote on Friday.");
    expect(seen).toContain("revised quote");
    expect((await listTranscripts(sales)).items[0]!.hasSummary).toBe(true);
    // Management may read it, but a summary is written for the owner's own transcript only
    await expect(summariseTranscript(management, saved.id)).rejects.toBeInstanceOf(NotFoundError);

    setAssistantProviderFactory(async () => null);
    await expect(summariseTranscript(sales, saved.id)).rejects.toMatchObject({ status: 503 });
    const short = await saveTranscript(sales, { code: "short", transcript: "hi" });
    await expect(summariseTranscript(sales, short.id)).rejects.toBeInstanceOf(ValidationError);
  });
});
