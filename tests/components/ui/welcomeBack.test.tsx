import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TYPING_MS, ToastProvider, WELCOME_EXIT_MS, useToast } from "../../../src/ui/components/toast";
import { MemberProvider, testMember, type Member } from "../../../src/ui/data/member";
import { WELCOME_STORAGE_KEY, WelcomeBack, claimWelcome, welcomeMessage } from "../../../src/ui/shell/WelcomeBack";

/** The greeting after signing in: the person's name, top right, once per sign-in. */

const SIGNED_IN = "2026-12-09T08:00:00.000Z";
const mount = (signedInAt: string | null, member: Member | null = testMember({ userName: "Ruth Kibet" })) => {
  const tree = (
    <ToastProvider>
      <WelcomeBack signedInAt={signedInAt} />
    </ToastProvider>
  );
  return render(member ? <MemberProvider value={member}>{tree}</MemberProvider> : tree);
};
// The sentence screen readers get (the visible copy types itself out letter by letter).
const greeting = () => document.querySelector<HTMLElement>(".fb-toast--welcome .fb-sr-only");

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("welcomeMessage", () => {
  it("names the person", () => expect(welcomeMessage("Ruth Kibet")).toBe("Welcome back, Ruth Kibet!"));
  it("never shows an email: without a usable name it is just Welcome back!", () => {
    for (const none of [null, undefined, "", "   ", "given@figbloom.org"]) expect(welcomeMessage(none)).toBe("Welcome back!");
  });
});

describe("claimWelcome", () => {
  it("is true once for a sign-in, false again for the same one, true for the next", () => {
    expect(claimWelcome("m:1", localStorage)).toBe(true);
    expect(claimWelcome("m:1", localStorage)).toBe(false);
    expect(claimWelcome("m:2", localStorage)).toBe(true);
    expect(localStorage.getItem(WELCOME_STORAGE_KEY)).toBe("m:2");
  });
  it("is false when there is no storage or it throws, so it never greets on every page", () => {
    expect(claimWelcome("m:1", null)).toBe(false);
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(claimWelcome("m:1", broken)).toBe(false);
  });
});

describe("WelcomeBack", () => {
  it("greets by name in the top right, as a status, with the name and not the email", () => {
    mount(SIGNED_IN);
    const toast = greeting()!;
    expect(toast.textContent).toBe("Welcome back, Ruth Kibet!");
    expect(toast.closest("[role=status]")).toBeTruthy();
    expect(toast.closest(".fb-toasts--top")).toBeTruthy();
    expect(toast.closest(".fb-toast--welcome")).toBeTruthy();
    expect(document.body.textContent).not.toContain("@");
  });

  it("greets once per sign-in: not again when the app opens again in the same session, but again after the next sign-in", () => {
    const first = mount(SIGNED_IN);
    expect(greeting()).toBeTruthy();
    first.unmount();
    mount(SIGNED_IN); // a reload or a second tab of the same session
    expect(greeting()).toBeNull();
    cleanup();
    mount("2026-12-09T09:30:00.000Z"); // signed out and back in: a new session
    expect(greeting()!.textContent).toBe("Welcome back, Ruth Kibet!");
  });

  it("is a different person's sign-in on the same device: greeted too", () => {
    mount(SIGNED_IN).unmount();
    mount(SIGNED_IN, testMember({ membershipId: "m-2", userName: "Amina Otieno" }));
    expect(greeting()!.textContent).toBe("Welcome back, Amina Otieno!");
  });

  it("says Welcome back! when the name is really an email", () => {
    mount(SIGNED_IN, testMember({ userName: "given@figbloom.org" }));
    expect(greeting()!.textContent).toBe("Welcome back!");
  });

  it("shows nothing without a sign-in time or without a member (tests, the gallery, pages outside the organisation)", () => {
    mount(null);
    expect(greeting()).toBeNull();
    mount(SIGNED_IN, null);
    expect(greeting()).toBeNull();
  });

  it("stays quiet, without an error, when browser storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => mount(SIGNED_IN)).not.toThrow();
    expect(greeting()).toBeNull();
  });

  it("goes away by itself after five seconds, even if the pointer is resting on it", () => {
    vi.useFakeTimers();
    mount(SIGNED_IN);
    expect(greeting()).toBeTruthy();
    act(() => void fireEvent.mouseEnter(document.querySelector(".fb-toast--welcome")!));
    act(() => void vi.advanceTimersByTime(4900));
    expect(greeting()).toBeTruthy();
    act(() => void vi.advanceTimersByTime(200));
    // Time is up: it slides back up first, and is removed once that has played.
    expect(document.querySelector(".fb-toast--welcome.fb-toast--leaving")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(WELCOME_EXIT_MS));
    expect(greeting()).toBeNull();
  });

  it("types the words out letter by letter, with the full sentence kept in layout and for screen readers", () => {
    vi.useFakeTimers();
    mount(SIGNED_IN);
    const visible = () => document.querySelector(".fb-toast--welcome [aria-hidden=true]:not(.fb-toast__icon)")!;
    expect(visible().textContent).toBe("Welcome back, Ruth Kibet!"); // typed + not yet typed: the pill never resizes
    expect(visible().querySelector(".fb-toast__untyped")!.textContent).toBe("Welcome back, Ruth Kibet!");
    // One letter per tick: React arms the next timer only after each update settles.
    for (let i = 0; i < 7; i++) act(() => void vi.advanceTimersByTime(TYPING_MS));
    expect(visible().firstChild!.textContent).toBe("Welcome");
    for (let i = 0; i < 30; i++) act(() => void vi.advanceTimersByTime(TYPING_MS));
    expect(visible().querySelector(".fb-toast__untyped")!.textContent).toBe("");
    expect(greeting()!.textContent).toBe("Welcome back, Ruth Kibet!");
  });

  it("a re-render of the app does not restart the countdown", () => {
    vi.useFakeTimers();
    const view = mount(SIGNED_IN);
    act(() => void vi.advanceTimersByTime(3000));
    view.rerender(
      <MemberProvider value={testMember({ userName: "Ruth Kibet" })}>
        <ToastProvider>
          <WelcomeBack signedInAt={SIGNED_IN} />
        </ToastProvider>
      </MemberProvider>,
    );
    act(() => void vi.advanceTimersByTime(2100)); // 5.1 s in: time is up, so it starts leaving
    act(() => void vi.advanceTimersByTime(WELCOME_EXIT_MS));
    expect(greeting()).toBeNull();
  });
});

describe("other toasts stay where they were", () => {
  it("a normal toast is at the bottom right, not in the top region", () => {
    function Normal() {
      const toast = useToast();
      return <button onClick={() => toast.show({ message: "Saved." })}>go</button>;
    }
    render(
      <ToastProvider>
        <Normal />
      </ToastProvider>,
    );
    act(() => screen.getByText("go").click());
    expect(screen.getByText("Saved.").closest(".fb-toasts")!.classList.contains("fb-toasts--top")).toBe(false);
    expect(document.querySelector(".fb-toasts--top")).toBeNull();
  });
});
