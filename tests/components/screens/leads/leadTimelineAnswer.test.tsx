import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LeadDetailScreen } from "../../../../src/ui/screens/leads/LeadDetailScreen";
import { SALES_KEYS, leadRow, renderScreen } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/o/figbloom/leads/lead-1" }));

/** Director Luke: "When do they want it?" also offers Custom, a chosen date, saved as custom:YYYY-MM-DD. */

const detail = () => ({
  ...leadRow(),
  company: { id: "co-1", name: "Wafula Ltd", phone: null },
  contact: { id: "ct-1", firstName: "Amina", lastName: "Wafula", email: "amina@wafula.example", phone: "+254700000001", jobTitle: "Owner" },
  scoreValue: 42,
  scoreBand: "WARM",
  scoreFactors: [],
  leadStatus: { id: "st-NEW", name: "New", key: "NEW" },
  leadSource: { id: "src-PHONE", name: "Phone", key: "PHONE" },
  lostReason: null,
  tagLinks: [],
});

const OPTIONS = ["This month", "This quarter", "This year", "No fixed date"].map((label) => ({ value: label.toLowerCase().replace(/ /g, "_"), label }));
const qualification = (answer: unknown) => ({
  leadId: "lead-1",
  serviceInterestId: "svc-crm",
  questions: [{ key: "timeline", label: "When do they want it?", fieldType: "SELECT", options: OPTIONS, helpText: null, required: false, requiredOnQualify: false, serviceId: null, answer, answered: Boolean(answer) }],
  keptAnswers: [],
  progress: { stages: [], offStrip: null, missing: [], canQualify: true, qualified: false },
});
const handlers = (answer: unknown = null) => ({
  getLeadsByLeadId: detail(),
  getLeadsByLeadIdQualification: qualification(answer),
  patchLeadsByLeadIdQualification: qualification(answer),
  getLeadsByLeadIdScore: { score: 42, band: "WARM", factors: [], computedAt: null },
});

const yyyymmdd = (offsetDays: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

describe("When do they want it? > Custom date", () => {
  it("offers Custom date as the last choice, shows a date input when chosen and saves custom:YYYY-MM-DD", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<LeadDetailScreen leadId="lead-1" />, { keys: SALES_KEYS, handlers: handlers() });
    const select = (await screen.findByLabelText(/When do they want it/)) as HTMLSelectElement;
    const labels = Array.from(select.options).map((o) => o.textContent);
    expect(labels[labels.length - 1]).toBe("Custom date…");
    expect(screen.queryByLabelText("Custom date")).toBeNull();

    await user.selectOptions(select, "Custom date…");
    const date = screen.getByLabelText("Custom date") as HTMLInputElement;
    expect(date.type).toBe("date");
    const day = yyyymmdd(3);
    await user.type(date, day);
    await waitFor(() => expect(calls.find((c) => c.id === "patchLeadsByLeadIdQualification")?.args).toMatchObject({ body: { answers: { timeline: `custom:${day}` } } }), { timeout: 3000 });
  });

  it("shows a saved custom date in the select and the input, with the date written out", async () => {
    renderScreen(<LeadDetailScreen leadId="lead-1" />, { keys: SALES_KEYS, handlers: handlers("custom:2099-12-15") });
    const select = (await screen.findByLabelText(/When do they want it/)) as HTMLSelectElement;
    expect(select.selectedOptions[0]?.textContent).toBe("Custom date…");
    expect((screen.getByLabelText("Custom date") as HTMLInputElement).value).toBe("2099-12-15");
    expect(screen.getByText("By 15 Dec 2099")).toBeInTheDocument();
  });

  it("refuses a date in the past and does not save it", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<LeadDetailScreen leadId="lead-1" />, { keys: SALES_KEYS, handlers: handlers() });
    await user.selectOptions(await screen.findByLabelText(/When do they want it/), "Custom date…");
    await user.type(screen.getByLabelText("Custom date"), "2020-01-05");
    expect(await screen.findByText("Pick today or a later date.")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 800));
    expect(calls.some((c) => c.id === "patchLeadsByLeadIdQualification")).toBe(false);
  });

  it("choosing a normal option still saves that option's value", async () => {
    const user = userEvent.setup();
    const { calls } = renderScreen(<LeadDetailScreen leadId="lead-1" />, { keys: SALES_KEYS, handlers: handlers() });
    await user.selectOptions(await screen.findByLabelText(/When do they want it/), "This quarter");
    await waitFor(() => expect(calls.find((c) => c.id === "patchLeadsByLeadIdQualification")?.args).toMatchObject({ body: { answers: { timeline: "this_quarter" } } }), { timeout: 3000 });
  });
});
