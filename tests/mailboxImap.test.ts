import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  asMailHost,
  asSearch,
  asSendInput,
  asUids,
  attachmentsOf,
  describeImapError,
  describeSendError,
  findSentFolder,
  findTrashFolder,
  isNonPublicAddress,
  replyThreading,
  resolvePublicAddress,
  safeFilename,
  threadHeaders,
} from "../src/integrations/mailbox/imap";
import { openSecret, sealSecret } from "../src/lib/secretBox";

/** The safety rules of "My mailbox" (ported from Figbloom HR). No mail server is contacted. */
describe("My mailbox: where we may connect", () => {
  it("refuses this machine, private networks and IPv6 literals; allows public addresses", async () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "224.0.0.1"]) {
      expect(isNonPublicAddress(a), a).toBe(true);
    }
    for (const a of ["8.8.8.8", "41.90.1.1", "172.32.0.1", "::ffff:8.8.8.8"]) expect(isNonPublicAddress(a), a).toBe(false);
    await expect(resolvePublicAddress("127.0.0.1")).rejects.toThrow(/not a public mail server/);
    await expect(resolvePublicAddress("10.0.0.5")).rejects.toThrow(/not a public mail server/);
    await expect(resolvePublicAddress("localhost")).rejects.toThrow();
  });

  it("takes only host names, not addresses or odd strings", () => {
    expect(asMailHost(" Mail.Example.com. ", "bad")).toBe("mail.example.com");
    for (const h of ["127.0.0.1", "localhost", "a b.com", "mail.example.com/path", "mail..example.com", "-x.example.com", ""]) expect(() => asMailHost(h, "bad"), h).toThrow("bad");
  });
});

describe("My mailbox: what a person may ask for", () => {
  it("checks the email ids to act on: 1 to 200, numbers only, no repeats", () => {
    expect(asUids(["5", 5, "6"])).toEqual(["5", "6"]);
    expect(() => asUids([])).toThrow();
    expect(() => asUids(["0"])).toThrow();
    expect(() => asUids(["1; DELETE"])).toThrow();
    expect(() => asUids(Array.from({ length: 201 }, (_, i) => i + 1))).toThrow(/at most 200/);
  });

  it("needs a recipient, a valid address, and refuses reply and forward together", () => {
    expect(() => asSendInput({ subject: "x" })).toThrow(/at least one recipient/);
    expect(() => asSendInput({ to: ["not-an-address"] })).toThrow(/not a valid email address/);
    expect(() => asSendInput({ to: ["a@b.co"], reply: { folder: "INBOX", uid: "1" }, forward: { folder: "INBOX", uid: "1", parts: [] } })).toThrow(/not both/);
    const ok = asSendInput({ to: [{ name: "A\nB", address: "a@b.co" }], cc: "c@d.co", subject: "Hi\r\nBcc: x@y.co", text: "hello" });
    expect(ok.to[0]!.name).toBe("A B");
    expect(ok.subject).toBe("Hi Bcc: x@y.co"); // a header cannot be injected through the subject
  });

  it("limits what can be attached", () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 1).toString("base64");
    expect(() => asSendInput({ to: ["a@b.co"], attachments: [{ filename: "a.bin", data: big }] })).toThrow();
    expect(() => asSendInput({ to: ["a@b.co"], attachments: [{ filename: "a.txt", data: "not base64!!" }] })).toThrow(/could not be read/);
    const file = asSendInput({ to: ["a@b.co"], attachments: [{ filename: "../../etc/passwd", contentType: "text/plain", data: Buffer.from("hi").toString("base64") }] }).attachments[0]!;
    expect(file.filename).not.toContain("/");
    expect(file.content.toString()).toBe("hi");
  });

  it("builds a search, and asks for something to search for", () => {
    expect(() => asSearch({})).toThrow(/Type something/);
    expect(() => asSearch({ q: "x".repeat(201) })).toThrow();
    expect(() => asSearch({ since: "2026-02-30" })).toThrow(/Invalid/);
    expect(() => asSearch({ since: "2026-03-02", before: "2026-03-01" })).toThrow(/after/);
    const { search, echo } = asSearch({ q: "invoice", unread: "1", attachments: "1", before: "2026-03-01" });
    expect(search.or).toHaveLength(4);
    expect(search.seen).toBe(false);
    expect((search.before as Date).toISOString().slice(0, 10)).toBe("2026-03-02"); // "to" is inclusive
    expect(echo.q).toBe("invoice");
  });
});

describe("My mailbox: folders, threading and files", () => {
  const folder = (path: string, specialUse?: string, flags: string[] = []) => ({ path, name: path, specialUse, flags: new Set(flags) }) as never;

  it("finds Sent and Trash by the server's mark, else by the common names (INBOX.Sent on cPanel)", () => {
    expect(findSentFolder([folder("INBOX"), folder("Weird", "\\Sent")])).toBe("Weird");
    expect(findSentFolder([folder("INBOX"), folder("INBOX.Sent")])).toBe("INBOX.Sent");
    expect(findSentFolder([folder("INBOX"), folder("Sent", undefined, ["\\Noselect"])])).toBeNull();
    expect(findTrashFolder([folder("INBOX"), folder("Deleted Items")])).toBe("Deleted Items");
    expect(findTrashFolder([folder("INBOX")])).toBeNull();
  });

  it("threads a reply from the original's ids, keeping the last 20", () => {
    const raw = "Message-ID: <b@x>\r\nReferences: <a@x>\r\n <c@x>\r\nSubject: s\r\n";
    const original = threadHeaders(raw);
    expect(original).toEqual({ messageId: "<b@x>", references: ["<a@x>", "<c@x>"] });
    expect(replyThreading(original)).toEqual({ inReplyTo: "<b@x>", references: ["<a@x>", "<c@x>", "<b@x>"] });
    expect(replyThreading({ messageId: null, references: [] })).toEqual({});
    const long = replyThreading({ messageId: "<z@x>", references: Array.from({ length: 30 }, (_, i) => `<${i}@x>`) }).references!;
    expect(long).toHaveLength(20);
    expect(long.at(-1)).toBe("<z@x>");
  });

  it("serves a file name that cannot break out of the header", () => {
    const h = safeFilename('..\\evil";\r\nX-Injected: 1/../résumé.pdf');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h.startsWith('attachment; filename="')).toBe(true);
    expect(h).toContain("filename*=UTF-8''");
    expect(safeFilename("")).toContain("attachment");
  });

  it("lists real attachments, not the message's own text or inline pictures", () => {
    const structure = {
      type: "multipart/mixed",
      childNodes: [
        { type: "text/plain", part: "1" },
        { type: "image/png", part: "2", disposition: "inline", id: "<cid>" },
        { type: "application/pdf", part: "3", disposition: "attachment", dispositionParameters: { filename: "a.pdf" }, size: 90, encoding: "base64" },
      ],
    };
    expect(attachmentsOf(structure as never)).toEqual([{ part: "3", filename: "a.pdf", size: 67, contentType: "application/pdf" }]);
  });
});

describe("My mailbox: what a person is told", () => {
  it("never repeats the mail server's own words, a password or a login", () => {
    const box = { imapHost: "mail.example.com", imapPort: 993, smtpHost: "mail.example.com", smtpPort: 465, username: "sam" };
    const login = describeImapError({ authenticationFailed: true, response: "NO [AUTHENTICATIONFAILED] sam hunter2" }, box);
    expect(login).toMatch(/Wrong email or password/);
    expect(login).not.toMatch(/hunter2|AUTHENTICATIONFAILED/);
    expect(describeImapError({ authenticationFailed: true }, { ...box, imapHost: "imap.gmail.com" })).toMatch(/app password/);
    expect(describeImapError({ code: "ENOTFOUND" }, box)).toMatch(/Can't find a mail server/);
    expect(describeSendError({ code: "EAUTH", response: "535 secret" }, box)).not.toMatch(/secret/);
    expect(describeSendError({ code: "EENVELOPE", rejected: ["x@y.co"] }, box)).toMatch(/x@y\.co/);
  });
});

describe("My mailbox: the saved password", () => {
  const key = process.env.INTEGRATION_ENCRYPTION_KEY;
  beforeEach(() => {
    process.env.INTEGRATION_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  });
  afterEach(() => {
    if (key === undefined) delete process.env.INTEGRATION_ENCRYPTION_KEY;
    else process.env.INTEGRATION_ENCRYPTION_KEY = key;
  });

  it("opens only for the same person in the same organisation", () => {
    const sealed = sealSecret("hunter2", "user-mailbox:org-a:member-1");
    expect(sealed).not.toContain("hunter2");
    expect(openSecret(sealed, "user-mailbox:org-a:member-1")).toBe("hunter2");
    expect(() => openSecret(sealed, "user-mailbox:org-b:member-1")).toThrow();
    expect(() => openSecret(sealed, "user-mailbox:org-a:member-2")).toThrow();
    expect(() => openSecret(sealed)).toThrow();
  });

  it("still opens values sealed without a binding (the OAuth tokens)", () => {
    expect(openSecret(sealSecret("token"))).toBe("token");
  });
});
