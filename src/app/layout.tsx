import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Instrument_Sans } from "next/font/google";
import localFont from "next/font/local";
import { DevChips } from "./_dev/DevChips";
import { AUTH_THEME_ATTRIBUTE, AUTH_THEME_COOKIE, AUTH_THEME_CSS, authThemeAttribute } from "@/ui/theme/authTheme";
import { BRAND, OPEN_GRAPH_SIZE } from "./_shared/brandAssets";
import "./globals.css";

const brandFont = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-brand",
  display: "swap",
});

// The logo's own typeface, the same one Figbloom HR uses: semibold "Figbloom" and a light product name. Outfit's Latin variable font (weights 100 to 900)
// is served from this repository, so building the image never depends on reaching Google Fonts (the Docker build failed on that).
const logoFont = localFont({
  src: "./fonts/outfit-latin.woff2",
  weight: "100 900",
  variable: "--font-logo",
  display: "swap",
});

const SITE_TITLE = "CRM | Figbloom";
const SITE_DESCRIPTION = "FigBloom Digital Group's internal CRM";

// FIG-1590: the favicon, the home-screen icon and the link preview all come from the logo kit (`public/brand/`, docs/BRAND.md), named once in `brandAssets.ts`.
// `metadataBase` makes the preview image an absolute address, which link previews need. A page's own `title` still replaces this one.
export const metadata: Metadata = {
  metadataBase: new URL((process.env.APP_BASE_URL ?? "http://localhost:3000").trim()),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  icons: {
    icon: [
      { url: BRAND.favicon, sizes: "any" },
      { url: BRAND.favicon32, sizes: "32x32", type: "image/png" },
      { url: BRAND.favicon192, sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: BRAND.appleTouchIcon, sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    siteName: "Figbloom CRM",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [{ url: BRAND.openGraph, ...OPEN_GRAPH_SIZE, alt: "Figbloom CRM" }],
  },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION, images: [BRAND.openGraph] },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // FIG-1591: the sign-in pages follow the colour this device remembers (the theme KEY only, in the `fb_theme` cookie; src/ui/theme/authTheme.ts).
  // It is read here, on the server, so the first paint already has the right colour. No cookie, or Sky, sets no attribute: the default sky blue.
  const themeAttr = authThemeAttribute((await cookies()).get(AUTH_THEME_COOKIE)?.value);
  const authTheme = themeAttr ? { [AUTH_THEME_ATTRIBUTE]: themeAttr } : {};
  return (
    <html lang="en" className={`${brandFont.variable} ${logoFont.variable}`} suppressHydrationWarning {...authTheme}>
      <head>
        <style id="fb-auth-themes" dangerouslySetInnerHTML={{ __html: AUTH_THEME_CSS }} />
      </head>
      <body>
        {children}
        {/* Dev sign-in chips (F1.07): nothing in production, and not part of any frozen page. */}
        <DevChips />
      </body>
    </html>
  );
}
