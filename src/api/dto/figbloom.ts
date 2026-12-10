import { z } from "zod";

/**
 * Figbloom sign-in routes that take a JSON body. The account switch (src/auth/figbloom/accountSwitch.ts): the Figbloom
 * bar's `figbloom-bar-account-mismatch`, passed on by CRM's page.
 */
export const AccountSwitchBodySchema = z.strictObject({
  /** The portal's Figbloom account (Cognito sub). */
  portalSub: z.string().min(1).max(128),
  /** The account the bar saw on CRM's page: must be this session's. */
  productSub: z.string().min(1).max(128),
  /** The page to come back to (a path in CRM; anything else becomes "/"). */
  next: z.string().max(2048).optional(),
});

export const AccountSwitchResponseSchema = z.strictObject({
  ok: z.literal(true),
  /** Where the browser goes: Figbloom sign-in by itself, marked as a switch, back to `next`. */
  location: z.string(),
});
