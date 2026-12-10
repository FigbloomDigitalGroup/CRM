"use client";

import { useEffect } from "react";
import { useToast } from "../components/toast";
import { useMemberOrNull } from "../data/member";

/**
 * The greeting after signing in: "Welcome back, Ruth Kibet!" in the top right, once per sign-in (not on every page, and not again on a reload). It names the
 * person, never the email. A new sign-in is a new session with its own start time, so that is what the device remembers: the last sign-in it already
 * greeted. It lives in the signed-in app, so the sign-in pages themselves are untouched. If this device keeps no browser storage there is nothing to
 * remember a greeting with, so it stays quiet rather than greet on every page.
 */

export const WELCOME_STORAGE_KEY = "figbloom-welcomed";
/** How long the greeting stays, counted from when it appears (the typing is part of it). */
export const WELCOME_MS = 5000;

/** "Welcome back, Ruth Kibet!" Without a usable name (empty, or an email address) it is just "Welcome back!". */
export function welcomeMessage(name: string | null | undefined): string {
  const who = (name ?? "").trim();
  return !who || who.includes("@") ? "Welcome back!" : `Welcome back, ${who}!`;
}

/** True when this sign-in has not been greeted on this device yet, and records it. False when it has, or when storage is unavailable. */
export function claimWelcome(signInKey: string, storage: Pick<Storage, "getItem" | "setItem"> | null): boolean {
  if (!storage) return false;
  try {
    if (storage.getItem(WELCOME_STORAGE_KEY) === signInKey) return false;
    storage.setItem(WELCOME_STORAGE_KEY, signInKey);
    return true;
  } catch {
    return false;
  }
}

function deviceStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** `signedInAt` is when this session began (the server's sign-in time). Without one there is nothing to tell one sign-in from the next, so nothing shows. */
export function WelcomeBack({ signedInAt }: { signedInAt: string | null }) {
  const toast = useToast();
  const member = useMemberOrNull();
  const signInKey = member && signedInAt ? `${member.membershipId}:${signedInAt}` : null;
  const name = member?.userName;
  useEffect(() => {
    if (!signInKey) return;
    if (claimWelcome(signInKey, deviceStorage())) toast.show({ message: welcomeMessage(name), tone: "welcome", position: "top", durationMs: WELCOME_MS });
    // Only a new sign-in greets again: the name and the toast function may change without one.
  }, [signInKey]);
  return null;
}
