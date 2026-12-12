import type { Metadata } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";

import { VersionWatch } from "../components/VersionWatch";
import "./globals.css";

// Self-hosted (SIL OFL, src/app/fonts/OFL-Assistant.txt). next/font bundles the file into
// .next/static, which the production image copies, and sends no request to an outside host.
const assistant = localFont({
  src: "./fonts/Assistant-Variable.ttf",
  variable: "--font-assistant",
  weight: "200 800",
  display: "swap",
});

export const metadata: Metadata = { title: "TheraBrief" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl" className={assistant.variable}>
      <body>
        {children}
        <VersionWatch />
      </body>
    </html>
  );
}
