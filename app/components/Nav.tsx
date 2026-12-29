"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV_ITEMS = [
  { href: "/", label: "Dashboard" },
  { href: "/constituents", label: "Constituents" },
  { href: "/rebalancing", label: "Rebalancing" },
  { href: "/sectors", label: "Sectors" },
  { href: "/attribution", label: "Attribution" },
  { href: "/screener", label: "Screener" },
  { href: "/technical", label: "Technicals" },
  { href: "/visualizations", label: "Visualizations" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/earnings", label: "Earnings" },
  { href: "/alerts", label: "Alerts" },
  { href: "/digest", label: "Digest" },
];

export default function Nav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Primary"
      className="md:w-56 md:shrink-0 md:border-r md:border-[var(--border)] md:h-full"
    >
      <ul className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible px-3 py-2 md:p-3 -mx-1">
        {NAV_ITEMS.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <li key={item.href} className="shrink-0">
              <Link
                href={item.href}
                className={`block whitespace-nowrap rounded-md px-3 py-2 text-sm transition-colors ${
                  active
                    ? "bg-[var(--series-1)] text-white"
                    : "text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
