"use client";

import { useEffectiveTheme, setThemeOverride } from "@/lib/hooks/useEffectiveTheme";

export function ThemeInitScript() {
  const script = `
    try {
      var stored = localStorage.getItem('sp500-theme');
      if (stored === 'light' || stored === 'dark') {
        document.documentElement.setAttribute('data-theme', stored);
      }
    } catch (e) {}
  `;
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}

export default function ThemeToggle() {
  const theme = useEffectiveTheme();

  return (
    <button
      onClick={() => setThemeOverride(theme === "dark" ? "light" : "dark")}
      className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
      aria-label="Toggle color theme"
      title="Toggle color theme"
    >
      {theme === "dark" ? "Light mode" : "Dark mode"}
    </button>
  );
}
