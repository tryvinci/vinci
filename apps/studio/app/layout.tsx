import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";
import "./theme.css";
import "./brand.css";
import "./tailwind.css";

// Self-hosted latin subset (SIL OFL 1.1, see fonts/OFL-Inter.txt): the build does not fetch
// Google Fonts, so it works offline and cannot fail on a Google reply (COREPRODUC-522).
// Inter variable (weight 100-900, optical size 14-32) is the only face: display = UI at a heavier weight.
const inter = localFont({
  src: [{ path: "./fonts/Inter-latin.woff2", weight: "100 900", style: "normal" }],
  variable: "--font-inter",
  display: "swap",
});

export const metadata = { title: "Vinci Studio" };

export const viewport = { themeColor: "#f4f3f0" };

// Restores the Settings > Appearance theme (ui/theme-toggle.tsx) before first paint: Paper unless "graphite" was saved.
// With no choice saved, the director view of Shows (local Studio only) opens dark: the same rule as `showsTheme` there.
const SHOWS_DARK = process.env.NEXT_PUBLIC_VINCI_STUDIO_HOST ? "" : `||!t&&s.getItem("vinci-shows-direct-v1")!=="0"&&/^#shows(\\/|$)/.test(location.hash)`;
const THEME_BOOT = `try{var s=localStorage,t=s.getItem("vinci-theme");if(t==="graphite"${SHOWS_DARK})document.documentElement.dataset.theme="graphite"}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className={inter.className}>{children}</body>
    </html>
  );
}
