import levenshtein from 'fast-levenshtein';

// F-441 to F-444: Core Verification Algorithm from spec section 4.5:
//   Match % = (1 - LevenshteinDistance(uploaded, master) / Length(master)) * 100
function matchPct(masterClause, uploadedClause) {
  if (masterClause.length === 0) return uploadedClause.length === 0 ? 100 : 0;
  const distance = levenshtein.get(uploadedClause, masterClause);
  const pct = (1 - distance / masterClause.length) * 100;
  return Math.max(0, Math.round(pct * 100) / 100);
}

// Aligns uploaded clauses against master clauses. Real layout-aware OCR would anchor
// clauses to bounding boxes from the template; here we greedily pair each master
// clause with whichever remaining uploaded clause yields the highest match %, which
// tolerates minor reordering/insertion while still catching silently altered text.
export function compareClauses(masterClauses, uploadedClauses) {
  const remaining = uploadedClauses.map((text, idx) => ({ text, idx, used: false }));
  const results = [];

  for (let i = 0; i < masterClauses.length; i++) {
    const master = masterClauses[i];
    let best = null;
    let bestPct = -1;
    for (const candidate of remaining) {
      if (candidate.used) continue;
      const pct = matchPct(master, candidate.text);
      if (pct > bestPct) {
        bestPct = pct;
        best = candidate;
      }
    }

    if (best) {
      best.used = true;
      results.push({
        index: i,
        master,
        uploaded: best.text,
        matchPct: bestPct,
        status: bestPct >= 100 ? 'MATCH' : 'ALTERED',
      });
    } else {
      results.push({
        index: i,
        master,
        uploaded: null,
        matchPct: 0,
        status: 'MISSING',
      });
    }
  }

  const extras = remaining.filter((c) => !c.used);
  for (const extra of extras) {
    results.push({
      index: masterClauses.length + extra.idx,
      master: null,
      uploaded: extra.text,
      matchPct: 0,
      status: 'UNEXPECTED_ADDITION',
    });
  }

  const overall =
    results.length === 0
      ? 100
      : Math.round(
          (results.reduce((sum, r) => sum + r.matchPct, 0) / results.length) * 100
        ) / 100;

  return { overallMatchPct: overall, clauses: results };
}
