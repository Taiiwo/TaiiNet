import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TaiiNet Microblog — Decentralized Local-First Social",
  description:
    "Zero-backend decentralized microblog powered by TaiiNet P2P mesh, IndexedDB materialized views, and Negentropy sync.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
