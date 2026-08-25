export interface DigestMover {
  ticker: string;
  name: string;
  changePercent: number;
}

export interface DigestSector {
  sector: string;
  returnPercent: number;
}

export interface DigestMembershipChange {
  ticker: string;
  name: string;
  date: string;
}

export interface DigestData {
  weekOf: string;
  indexChangePercent: number;
  topGainers: DigestMover[];
  topLosers: DigestMover[];
  sectorPerformance: DigestSector[];
  membershipChanges: DigestMembershipChange[];
  earningsThisWeek: { ticker: string; name: string; date: string }[];
  nextRebalanceAnnouncement: string;
  nextRebalanceEffective: string;
}

function moverRow(m: DigestMover): string {
  const color = m.changePercent >= 0 ? "#006300" : "#d03b3b";
  return `<tr><td style="padding:4px 0;font-weight:600;">${m.ticker}</td><td style="padding:4px 8px;color:#52514e;">${m.name}</td><td style="padding:4px 0;text-align:right;color:${color};font-weight:600;">${
    m.changePercent >= 0 ? "+" : ""
  }${m.changePercent.toFixed(2)}%</td></tr>`;
}

/** Renders the weekly "S&P 500 Pulse" digest as a self-contained, inline-styled HTML email. */
export function buildDigestHtml(d: DigestData): string {
  const indexColor = d.indexChangePercent >= 0 ? "#006300" : "#d03b3b";
  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><title>S&amp;P 500 Pulse — Week of ${d.weekOf}</title></head>
<body style="margin:0;padding:0;background:#f2f1ee;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
  <table role="presentation" width="100%" style="background:#f2f1ee;padding:24px 0;">
    <tr><td align="center">
      <table role="presentation" width="600" style="background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e1e0d9;">
        <tr><td style="background:#2a78d6;padding:20px 28px;">
          <div style="color:#ffffff;font-size:20px;font-weight:700;">S&amp;P 500 Pulse</div>
          <div style="color:#dce8fa;font-size:13px;">Week of ${d.weekOf} · demo digest, synthetic data</div>
        </td></tr>
        <tr><td style="padding:20px 28px;">
          <div style="font-size:14px;color:#0b0b0b;">Index change this week: <strong style="color:${indexColor};">${d.indexChangePercent >= 0 ? "+" : ""}${d.indexChangePercent.toFixed(2)}%</strong></div>
        </td></tr>
        <tr><td style="padding:0 28px 8px;">
          <div style="font-size:14px;font-weight:700;color:#0b0b0b;border-top:1px solid #e1e0d9;padding-top:16px;">Top movers</div>
        </td></tr>
        <tr><td style="padding:0 28px 8px;">
          <table role="presentation" width="100%" style="font-size:13px;">
            <tr><td colspan="3" style="padding:6px 0 2px;font-weight:700;color:#006300;">Gainers</td></tr>
            ${d.topGainers.map(moverRow).join("")}
            <tr><td colspan="3" style="padding:12px 0 2px;font-weight:700;color:#d03b3b;">Decliners</td></tr>
            ${d.topLosers.map(moverRow).join("")}
          </table>
        </td></tr>
        <tr><td style="padding:16px 28px 8px;">
          <div style="font-size:14px;font-weight:700;color:#0b0b0b;border-top:1px solid #e1e0d9;padding-top:16px;">Sector performance</div>
        </td></tr>
        <tr><td style="padding:0 28px 8px;">
          <table role="presentation" width="100%" style="font-size:13px;">
            ${d.sectorPerformance
              .map(
                (s) =>
                  `<tr><td style="padding:3px 0;">${s.sector}</td><td style="padding:3px 0;text-align:right;color:${s.returnPercent >= 0 ? "#006300" : "#d03b3b"};font-weight:600;">${
                    s.returnPercent >= 0 ? "+" : ""
                  }${s.returnPercent.toFixed(2)}%</td></tr>`
              )
              .join("")}
          </table>
        </td></tr>
        <tr><td style="padding:16px 28px 8px;">
          <div style="font-size:14px;font-weight:700;color:#0b0b0b;border-top:1px solid #e1e0d9;padding-top:16px;">Index membership changes</div>
        </td></tr>
        <tr><td style="padding:0 28px 8px;font-size:13px;color:#52514e;">
          ${d.membershipChanges.length ? d.membershipChanges.map((m) => `${m.ticker} added ${m.date}`).join("<br/>") : "No changes recorded this week."}
        </td></tr>
        <tr><td style="padding:16px 28px 8px;">
          <div style="font-size:14px;font-weight:700;color:#0b0b0b;border-top:1px solid #e1e0d9;padding-top:16px;">Earnings this week (${d.earningsThisWeek.length})</div>
        </td></tr>
        <tr><td style="padding:0 28px 20px;font-size:13px;color:#52514e;">
          ${d.earningsThisWeek.length ? d.earningsThisWeek.map((e) => `${e.ticker} — ${e.date}`).join("<br/>") : "No constituent earnings scheduled this week."}
        </td></tr>
        <tr><td style="padding:0 28px 20px;font-size:12px;color:#898781;border-top:1px solid #e1e0d9;padding-top:16px;">
          Next rebalance: announcement ${d.nextRebalanceAnnouncement}, effective ${d.nextRebalanceEffective}. This is a demo digest built from synthetic sample data — not investment advice.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
