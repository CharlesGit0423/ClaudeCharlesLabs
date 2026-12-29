"use client";

import { useMemo, useState } from "react";

export interface ColumnDef<T> {
  key: string;
  header: string;
  accessor: (row: T) => number | string;
  render?: (row: T) => React.ReactNode;
  align?: "left" | "right";
  defaultSortDir?: "asc" | "desc";
}

export default function DataTable<T>({
  columns,
  rows,
  rowKey,
  defaultSortKey,
  maxHeight,
}: {
  columns: ColumnDef<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  defaultSortKey?: string;
  maxHeight?: string;
}) {
  const [sortKey, setSortKey] = useState<string | undefined>(defaultSortKey ?? columns[0]?.key);
  const [sortDir, setSortDir] = useState<"asc" | "desc">(
    columns.find((c) => c.key === (defaultSortKey ?? columns[0]?.key))?.defaultSortDir ?? "desc"
  );

  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sortKey);
    if (!col) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = col.accessor(a);
      const bv = col.accessor(b);
      let cmp: number;
      if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
      else cmp = String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [rows, sortKey, sortDir, columns]);

  function handleSort(col: ColumnDef<T>) {
    if (sortKey === col.key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(col.key);
      setSortDir(col.defaultSortDir ?? "desc");
    }
  }

  return (
    <div className="scroll-x card" style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-[var(--surface-1)] z-10">
          <tr className="border-b border-[var(--border)]">
            {columns.map((col) => (
              <th
                key={col.key}
                onClick={() => handleSort(col)}
                className={`select-none cursor-pointer whitespace-nowrap px-3 py-2 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)] hover:text-[var(--text-primary)] ${
                  col.align === "right" ? "text-right" : "text-left"
                }`}
              >
                {col.header}
                {sortKey === col.key && <span className="ml-1">{sortDir === "asc" ? "↑" : "↓"}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={rowKey(row)} className="border-b border-[var(--border)] last:border-0 hover:bg-[var(--surface-2)]">
              {columns.map((col) => (
                <td key={col.key} className={`whitespace-nowrap px-3 py-2 tabular ${col.align === "right" ? "text-right" : "text-left"}`}>
                  {col.render ? col.render(row) : col.accessor(row)}
                </td>
              ))}
            </tr>
          ))}
          {sorted.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-3 py-8 text-center text-[var(--text-muted)]">
                No rows match the current filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
