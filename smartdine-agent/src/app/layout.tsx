import type { ReactNode } from "react";

import { THEME_STORAGE_KEY } from "@/lib/theme";
import "./globals.css";

export const metadata = {
  title: "SmartDine Agent",
  description: "AI customer service for home-based restaurants",
};

// Runs during HTML parsing, before first paint, so a saved dark theme never
// flashes light. Falls back to the OS preference when nothing is saved.
const applyThemeBeforePaint = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY
)});if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: applyThemeBeforePaint }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
