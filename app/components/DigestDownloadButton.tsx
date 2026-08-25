"use client";

import { downloadTextFile } from "@/lib/export";

export default function DigestDownloadButton({ html, filename }: { html: string; filename: string }) {
  return (
    <button
      onClick={() => downloadTextFile(html, filename, "text/html;charset=utf-8;")}
      className="rounded-md bg-[var(--series-1)] text-white px-3 py-1.5 text-sm hover:opacity-90"
    >
      Download HTML digest
    </button>
  );
}
