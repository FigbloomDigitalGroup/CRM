"use client";

import { useEffect } from "react";
import { rememberAuthTheme, themeKeyForColours } from "./authTheme";
import { useAppearance } from "./ThemeProvider";

/**
 * FIG-1591: keeps this device's sign-in pages in step with the look the signed-in app is showing. It renders nothing. Whenever the look changes
 * (a colour picked in Preferences, an organisation default, the first load after signing in) it stores the theme KEY only (`authTheme.ts`).
 * A look made of the member's own colours has no key, so the cookie is cleared and the sign-in pages go back to the default.
 */
export function RememberAuthTheme() {
  const { look } = useAppearance();
  const key = themeKeyForColours(look.colours);
  useEffect(() => {
    rememberAuthTheme(key);
  }, [key]);
  return null;
}
