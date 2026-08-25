"use client";

import { exportToCsv, exportToExcel } from "@/lib/export";

export default function ExportButtons<T extends object>({
  filename,
  sheetName,
  rows,
}: {
  filename: string;
  sheetName: string;
  rows: T[];
}) {
  return (
    <div className="flex gap-2">
      <button
        onClick={() => exportToCsv(filename, rows)}
        className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
      >
        Export CSV
      </button>
      <button
        onClick={() => exportToExcel(filename, sheetName, rows)}
        className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
      >
        Export Excel
      </button>
    </div>
  );
}
