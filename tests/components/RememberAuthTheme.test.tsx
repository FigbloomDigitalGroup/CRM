import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lookColours } from "../../src/preferences/catalogue";
import { AUTH_THEME_COOKIE, rememberAuthTheme } from "../../src/ui/theme/authTheme";
import { RememberAuthTheme } from "../../src/ui/theme/RememberAuthTheme";
import { ThemeProvider } from "../../src/ui/theme/ThemeProvider";
import { defaultLook, type LookInput } from "../../src/ui/theme/resolve";

/** FIG-1591: the signed-in app writes the theme key on this device, and the sign-in pages' attribute follows it at once. */

const cookie = () => document.cookie.split("; ").find((c) => c.startsWith(`${AUTH_THEME_COOKIE}=`))?.slice(AUTH_THEME_COOKIE.length + 1);
const clear = () => {
  document.cookie = `${AUTH_THEME_COOKIE}=; Path=/; Max-Age=0`;
  document.documentElement.removeAttribute("data-auth-theme");
};
const lookOf = (theme: string): LookInput => ({ ...defaultLook(), colours: { ...defaultLook().colours, ...lookColours(theme, "WHITE") } });
const mount = (look: LookInput) =>
  render(
    <ThemeProvider initialLook={look} initialDensity={null}>
      <RememberAuthTheme />
    </ThemeProvider>,
  );

beforeEach(clear);
afterEach(clear);

describe("RememberAuthTheme", () => {
  it("stores the theme key only, and sets the attribute so a client-side sign-out is already coloured", () => {
    mount(lookOf("OCEAN"));
    expect(cookie()).toBe("OCEAN");
    expect(document.cookie).not.toMatch(/@|name|email|org/i);
    expect(document.documentElement.getAttribute("data-auth-theme")).toBe("OCEAN");
  });

  it("stores nothing but the key for Sky, and leaves no attribute (the default)", () => {
    mount(lookOf("SKY"));
    expect(cookie()).toBe("SKY");
    expect(document.documentElement.hasAttribute("data-auth-theme")).toBe(false);
  });

  it("forgets the key for the member's own colours, so the sign-in pages are the default", () => {
    rememberAuthTheme("OCEAN");
    expect(cookie()).toBe("OCEAN");
    const own = lookOf("OCEAN");
    own.colours = { ...own.colours, accent: "#123456" };
    mount(own);
    expect(cookie()).toBeUndefined();
    expect(document.documentElement.hasAttribute("data-auth-theme")).toBe(false);
  });

  it("renders nothing", () => {
    expect(mount(lookOf("FOREST")).container.querySelector("[data-auth-theme]")).toBeNull();
  });
});

describe("rememberAuthTheme", () => {
  it("writes, replaces and clears", () => {
    rememberAuthTheme("MIDNIGHT");
    expect(cookie()).toBe("MIDNIGHT");
    rememberAuthTheme("TEAL");
    expect(cookie()).toBe("TEAL");
    rememberAuthTheme(null);
    expect(cookie()).toBeUndefined();
  });
});
