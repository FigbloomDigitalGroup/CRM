import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MyMailbox } from "../../../src/ui/screens/communication/mailbox/MyMailbox";
import { renderScreen, stubClient } from "../screens/deals/harness";

vi.mock("next/navigation", () => ({ usePathname: () => "/o/figbloom/mail", useRouter: () => ({ push: vi.fn() }) }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const defaults = { email: "given@figbloom.org", imapHost: "mail.figbloom.org", imapPort: 993, smtpHost: "mail.figbloom.org", smtpPort: 465 };
const found = { email: "given@figbloom.org", imapHost: "mail.figbloom.org", imapPort: 993, smtpHost: "mail.figbloom.org", smtpPort: 465, provider: null, supported: true, note: null, found: "name" };

let calls: { method: string; path: string; body: unknown }[];

function mockApi(overrides: Record<string, (body: unknown) => Response> = {}) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0]!.replace("/api/orgs/figbloom/mailbox", "") || "/";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      const key = `${method} ${path}`;
      if (overrides[key]) return overrides[key](body);
      if (key === "GET /account") return json({ account: null, defaults });
      if (key === "GET /servers") return json(found);
      return json({ error: "unexpected", code: "NOT_FOUND", message: "unexpected" }, 404);
    }),
  );
}

function open() {
  const stub = stubClient({});
  return renderScreen(<MyMailbox enabled />, stub.client, { permissionKeys: ["mail.use"], userName: "Given Jim" });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("My mailbox: connecting (as in Figbloom HR)", () => {
  it("opens on Connect your mailbox with the sign-in email filled in and the mail server found", async () => {
    mockApi();
    open();
    expect(await screen.findByRole("heading", { name: "Connect your mailbox" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Email address/)).toHaveValue("given@figbloom.org");
    expect(screen.getByText(/your password is stored encrypted and only you can use this mailbox/i)).toBeInTheDocument();
    expect(screen.getByText("The password you use for webmail or your mail app.")).toBeInTheDocument();
    // one line says where mail is read and sent, and the settings are one click away
    expect(await screen.findByText("mail.figbloom.org")).toBeInTheDocument();
    expect(screen.getByText(/port 993; sending through mail\.figbloom\.org, port 465/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change server settings" })).toBeInTheDocument();
    await waitFor(() => expect(calls.some((c) => c.path === "/servers")).toBe(true));
  });

  it("will not connect without a password, and says why", async () => {
    mockApi();
    open();
    await screen.findByRole("heading", { name: "Connect your mailbox" });
    expect(screen.getByRole("button", { name: "Connect" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Test connection" })).toHaveAttribute("aria-disabled", "true");
  });

  it("shows and hides the password with the eye", async () => {
    const user = userEvent.setup();
    mockApi();
    open();
    const field = await screen.findByLabelText(/^Password/);
    expect(field).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("type", "password");
  });

  it("tests the connection with what was typed and shows the answer in plain words, without saving", async () => {
    const user = userEvent.setup();
    mockApi({ "POST /test": () => json({ ok: false, message: "Wrong email or password. Check them (the username is usually your full email address)." }) });
    open();
    await user.type(await screen.findByLabelText(/^Password/), "not-the-real-one");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(/Wrong email or password/)).toBeInTheDocument();
    const test = calls.find((c) => c.path === "/test")!;
    expect(test.body).toMatchObject({ email: "given@figbloom.org", imapHost: "mail.figbloom.org", imapPort: 993, smtpPort: 465, password: "not-the-real-one" });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("connects, and a server that was typed by hand is not overwritten by the lookup", async () => {
    const user = userEvent.setup();
    mockApi({ "PUT /account": () => json({ account: { email: "given@figbloom.org", imapHost: "mail.custom.test", imapPort: 993, username: "given@figbloom.org", smtpHost: "mail.custom.test", smtpPort: 465, connectedAt: new Date().toISOString(), lastOkAt: null, lastError: null, passwordSet: true }, smtp: { ok: true, message: "ok" } }) });
    open();
    await screen.findByText("mail.figbloom.org");
    await user.click(screen.getByRole("button", { name: "Change server settings" }));
    const host = screen.getByLabelText(/Incoming mail server/);
    await user.clear(host);
    await user.type(host, "mail.custom.test");
    await user.type(screen.getByLabelText(/^Password/), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    expect(calls.find((c) => c.method === "PUT")!.body).toMatchObject({ imapHost: "mail.custom.test", password: "secret-pass" });
  });

  it("says plainly when the system is not set up yet, instead of a crash", async () => {
    mockApi({ "GET /account": () => json({ error: "x", code: "SERVICE_UNAVAILABLE", message: "Mailboxes are not set up on this system yet (a database update is waiting to be applied). Ask your administrator to run the latest database migrations.", fieldErrors: [], requestId: "r" }, 503) });
    open();
    expect(await screen.findByText(/Mailboxes are not set up on this system yet/)).toBeInTheDocument();
  });
});
