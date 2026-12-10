"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { pageNameFor } from "@/auth/figbloom/bar";
import { signOutOfCrm } from "./signOut";
import { ACCOUNT_MISMATCH_EVENT, pairGuardKey, SWITCH_API_PATH, switchPaused, takePairGuard } from "@/auth/figbloom/accountSwitch";

/**
 * The Figbloom bar across the top of CRM (ERP PORTAL_CONTRACT.md 5.4; src/auth/figbloom/bar.ts), shown only while
 * FIGBLOOM_BAR=on (the organisation layout decides). The portal's script draws it inside <figbloom-bar>; until it has
 * (and forever, if it can't load) the children show: a plain link to Figbloom home and CRM's own Sign out. The bar's
 * Sign out fires `figbloom-bar-sign-out`: CRM signs out itself (its POST), which then ends with the portal's sign-out.
 */

export interface FigbloomBarProps {
  scriptUrl: string;
  homeUrl: string;
  /** The person's Figbloom sub (empty when their account isn't linked to Figbloom). */
  userSub: string | null;
  userEmail: string;
  /** The platform's id for the current organisation (empty until it is linked). */
  company: string | null;
}

declare module "react" {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "figbloom-bar": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        product?: string;
        "user-sub"?: string;
        "user-email"?: string;
        company?: string;
        "page-name"?: string;
      };
    }
  }
}

const signOut = () => signOutOfCrm(() => window.location.assign("/login"));

export type SwitchOutcome = "switched" | "refused" | "failed";

/**
 * Asks CRM to switch to the portal's account and goes where it says (Figbloom sign-in by itself, back to this page).
 * CRM's session is replaced only if the portal's account can get in, and kept otherwise. "refused": CRM said no (409);
 * "failed": no answer, or an unexpected one.
 */
export async function switchToPortalAccount(portalSub: string, productSub: string): Promise<SwitchOutcome> {
  const next = `${window.location.pathname}${window.location.search}`;
  const res = await fetch(SWITCH_API_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ portalSub, productSub, next }),
  }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { location?: unknown } | null;
  if (res?.ok && typeof body?.location === "string") {
    window.location.assign(body.location);
    return "switched";
  }
  return res?.status === 409 ? "refused" : "failed";
}

type GuardStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The bar's `figbloom-bar-account-mismatch` (src/auth/figbloom/accountSwitch.ts), for this session's Figbloom sub. It
 * takes the event over (preventDefault) only when the event names this session's account, no switch happened in this
 * browser in the last 5 minutes, and this tab hasn't tried the same portal and CRM account pair in the last 10
 * minutes; otherwise the event is left to the bar, which shows its own notice.
 *
 * Once taken over, the page can't hand the event back, so when CRM refuses (or can't be reached) it shows its own
 * notice instead (`notify`). A failure to reach CRM frees the pair's guard for the next page; a refusal keeps it.
 */
export function accountMismatchHandler(
  userSub: string | null,
  storage: () => GuardStorage | null,
  notify: (outcome: Exclude<SwitchOutcome, "switched">) => void = () => undefined,
  attempt: typeof switchToPortalAccount = switchToPortalAccount,
) {
  return (event: Event) => {
    const detail = (event as CustomEvent<{ portalSub?: unknown; productSub?: unknown }>).detail;
    const portalSub = typeof detail?.portalSub === "string" ? detail.portalSub : "";
    if (!userSub || !portalSub || detail?.productSub !== userSub || portalSub === userSub) return;
    const store = storage();
    if (switchPaused(document.cookie) || !takePairGuard(store, portalSub, userSub)) return;
    event.preventDefault();
    void attempt(portalSub, userSub).then((outcome) => {
      if (outcome === "switched") return;
      if (outcome === "failed") {
        try {
          store?.removeItem(pairGuardKey(portalSub, userSub));
        } catch {
          // nothing to free
        }
      }
      notify(outcome);
    });
  };
}

const sessionStore = () => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

export function FigbloomBar({ scriptUrl, homeUrl, userSub, userEmail, company }: FigbloomBarProps) {
  const pathname = usePathname() ?? "/";
  // the bar's script is added only once the handlers below are listening: it is an async module and may fire its
  // events as soon as it runs (it sends the account mismatch once per page load)
  const [listening, setListening] = useState(false);
  // CRM's own notice, when it took the bar's account-mismatch event over and couldn't switch
  const [notice, setNotice] = useState(false);

  useEffect(() => {
    const onSignOut = (event: Event) => {
      event.preventDefault();
      void signOut();
    };
    const onMismatch = accountMismatchHandler(userSub, sessionStore, () => setNotice(true));
    document.addEventListener("figbloom-bar-sign-out", onSignOut);
    document.addEventListener(ACCOUNT_MISMATCH_EVENT, onMismatch);
    setListening(true);
    return () => {
      document.removeEventListener("figbloom-bar-sign-out", onSignOut);
      document.removeEventListener(ACCOUNT_MISMATCH_EVENT, onMismatch);
    };
  }, [userSub]);

  return (
    <>
      {/* a module script, loaded once (async: React treats it as a resource, deduplicated across pages), only after the
          handlers above are listening */}
      {listening && <script type="module" async src={scriptUrl} crossOrigin="anonymous" />}
      <figbloom-bar
        product="crm"
        user-sub={userSub ?? undefined}
        user-email={userEmail}
        company={company ?? undefined}
        page-name={pageNameFor(pathname)}
        className="figbloom-bar"
      >
        <a href={homeUrl}>Figbloom home</a>{" "}
        <button type="button" data-figbloom-sign-out onClick={() => void signOut()}>
          Sign out
        </button>
      </figbloom-bar>
      {notice && (
        <div className="figbloom-account-notice" role="status">
          <span>
            Figbloom is signed in as another account here. CRM stays signed in as {userEmail}.
          </span>
          <button type="button" onClick={() => void signOut()}>
            Sign out
          </button>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(false)}>
            ×
          </button>
        </div>
      )}
    </>
  );
}
