/**
 * The sign-in attempt between /auth/figbloom/start and /auth/figbloom/callback: the state, the PKCE verifier and
 * where to go afterwards, in a short-lived httpOnly cookie that only those routes see. Not signed: the state in it must
 * match the one Cognito sends back, and the verifier is useless without the code, so tampering only breaks the
 * tamperer's own sign-in.
 */
import { safeNext } from "./settings";

export const ATTEMPT_COOKIE = "figbloom_signin";
export const ATTEMPT_MINUTES = 10;

export interface SignInAttempt {
  state: string;
  codeVerifier: string;
  next: string | null;
  /** Started by itself for someone arriving from Figbloom (autoSignIn.ts): a quiet error goes to /login. */
  auto?: boolean;
  /**
   * An account switch (accountSwitch.ts): the new account replaces CRM's session only if it can get in ("any"
   * organisation, or the "link" page's organisation); otherwise, and on any error, CRM's session is kept.
   */
  switchTo?: SwitchMode;
}

export type SwitchMode = "any" | "link";

export function encodeAttempt(attempt: SignInAttempt): string {
  return Buffer.from(JSON.stringify(attempt)).toString("base64url");
}

export function decodeAttempt(value: string | undefined): SignInAttempt | null {
  if (!value) return null;
  try {
    const data = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof data.state !== "string" || typeof data.codeVerifier !== "string") return null;
    return {
      state: data.state,
      codeVerifier: data.codeVerifier,
      next: safeNext(typeof data.next === "string" ? data.next : null),
      ...(data.auto === true ? { auto: true } : {}),
      ...(data.switchTo === "any" || data.switchTo === "link" ? { switchTo: data.switchTo } : {}),
    };
  } catch {
    return null;
  }
}

export const attemptCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/auth/figbloom",
  maxAge: ATTEMPT_MINUTES * 60,
};
