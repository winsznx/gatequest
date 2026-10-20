import type { Metadata } from "next";
import { Geist, JetBrains_Mono } from "next/font/google";
import { type ReactElement, Suspense } from "react";
import { RouteFocus } from "@/components/site/route-focus";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { SkipLink } from "@/components/site/skip-link";
import { THEME_INIT_SCRIPT } from "@/components/site/theme";
import "./globals.css";
import "@/components/machine/machine-scene.css";

const geistSans = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
});

export const metadata: Metadata = {
  title: {
    default: "GateQuest",
    template: "%s · GateQuest",
  },
  description:
    "Wire a logic circuit, watch it move a machine, and reuse circuits other people published on X Layer.",
};

export default function RootLayout({
  children,
}: LayoutProps<"/">): ReactElement {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed, self-authored script that sets data-theme before first paint
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
        />
      </head>
      <body className="flex min-h-dvh flex-col">
        <SkipLink />
        <SiteHeader />
        <main
          id="main"
          tabIndex={-1}
          className="flex flex-1 flex-col outline-none"
        >
          {children}
        </main>
        <SiteFooter />
        {/* usePathname suspends on routes with unknown params under Cache Components. */}
        <Suspense fallback={null}>
          <RouteFocus />
        </Suspense>
      </body>
    </html>
  );
}
