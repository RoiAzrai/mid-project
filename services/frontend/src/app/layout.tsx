import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "TheraBrief" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
