import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import Nav from "@/components/Nav";
import ThemeToggle, { ThemeInitScript } from "@/components/ThemeToggle";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "S&P 500 Analyst",
  description: "Index-aware S&P 500 analysis: constituents, attribution, screening, and portfolio benchmarking.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <ThemeInitScript />
      </head>
      <body className="min-h-full flex flex-col">
        <header className="border-b border-[var(--border)] bg-[var(--surface-1)]">
          <div className="flex items-center justify-between px-4 py-3">
            <Link href="/" className="flex items-baseline gap-2">
              <span className="text-base font-semibold tracking-tight">S&amp;P 500 Analyst</span>
              <span className="hidden sm:inline text-xs text-[var(--text-muted)]">index-aware equity research</span>
            </Link>
            <ThemeToggle />
          </div>
        </header>

        <div className="bg-[var(--status-warning)]/10 border-b border-[var(--status-warning)]/30 px-4 py-1.5 text-center text-xs text-[var(--text-secondary)]">
          Demo build — all prices, fundamentals, technicals and index membership are synthetic sample data, not live
          market data. Not investment advice.
        </div>

        <div className="flex-1 flex flex-col md:flex-row">
          <Nav />
          <main className="flex-1 min-w-0 p-4 md:p-6">{children}</main>
        </div>

        <footer className="border-t border-[var(--border)] px-4 py-3 text-center text-xs text-[var(--text-muted)]">
          Built for demonstration purposes. Data resets on each deploy and is not sourced from S&amp;P Dow Jones Indices.
        </footer>
      </body>
    </html>
  );
}
