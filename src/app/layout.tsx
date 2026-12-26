import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Regrowcode Sales AI",
  description: "Motor interno de inteligencia comercial de Regrowcode.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es" className="scroll-smooth">
      <body className="bg-base font-sans text-content-primary antialiased">
        {children}
      </body>
    </html>
  );
}
