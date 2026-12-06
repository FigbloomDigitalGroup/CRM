"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { pageNameFor } from "@/auth/figbloom/bar";
import { signOutOfCrm } from "./signOut";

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

export function FigbloomBar({ scriptUrl, homeUrl, userSub, userEmail, company }: FigbloomBarProps) {
  const pathname = usePathname() ?? "/";

  useEffect(() => {
    const onSignOut = (event: Event) => {
      event.preventDefault();
      void signOut();
    };
    document.addEventListener("figbloom-bar-sign-out", onSignOut);
    return () => document.removeEventListener("figbloom-bar-sign-out", onSignOut);
  }, []);

  return (
    <>
      {/* a module script, loaded once: async makes React treat it as a resource (deduplicated across pages) */}
      <script type="module" async src={scriptUrl} crossOrigin="anonymous" />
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
    </>
  );
}
