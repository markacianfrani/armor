// Fuzzy matching for the launcher: a subsequence score with the bonuses that make a
// quick switcher feel right — start of the string, word starts, consecutive runs —
// and the matched positions, so the row can highlight what you typed.
//
// Pure functions, no host calls: test/fuzzy.test.mjs runs them under `node --test`.

const SEP = " -_/.:,·|()[]";

const boundary = (t, i) =>
  i === 0 || SEP.includes(t[i - 1]) || (/[a-z]/.test(t[i - 1]) && /[A-Z]/.test(t[i]));

/** Match `query` against `text`. Returns { score, hits } or null when it doesn't match. */
export function score(query, text) {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  const raw = text;
  if (!q) return { score: 0, hits: [] };

  // A straight substring is always the better answer: rank it by where it starts
  // and how tight it is, and never let a scattered subsequence outrank it.
  const at = t.indexOf(q);
  if (at >= 0) {
    const hits = Array.from({ length: q.length }, (_, i) => at + i);
    let s = 1000 - at * 3 - (t.length - q.length) * 0.6;
    if (at === 0) s += 160;
    else if (boundary(raw, at)) s += 90;
    return { score: s, hits };
  }

  // Best subsequence path, scored as we go. dp[j] = best score for the query
  // matched so far ending at text index j; `from` rebuilds the winning positions.
  const n = t.length;
  const m = q.length;
  if (m > n) return null;
  let prev = new Array(n).fill(null);
  const back = [];
  for (let i = 0; i < m; i++) {
    const cur = new Array(n).fill(null);
    const step = new Array(n).fill(-1);
    for (let j = 0; j < n; j++) {
      if (t[j] !== q[i]) continue;
      let bonus = 1;
      if (j === 0) bonus += 26;
      else if (boundary(raw, j)) bonus += 18;
      if (i === 0) {
        cur[j] = { s: bonus - j * 0.4, from: -1 };
        continue;
      }
      let best = null;
      for (let k = 0; k < j; k++) {
        const p = prev[k];
        if (!p) continue;
        const gap = j - k - 1;
        let s = p.s + bonus - Math.min(6, gap * 0.9);
        if (gap === 0) s += 22;
        if (best === null || s > best.s) best = { s, from: k };
      }
      if (best) {
        cur[j] = best;
        step[j] = best.from;
      }
    }
    back.push(step);
    prev = cur;
    if (!prev.some(Boolean)) return null;
  }
  let end = -1;
  for (let j = 0; j < n; j++) if (prev[j] && (end < 0 || prev[j].s > prev[end].s)) end = j;
  const hits = new Array(m);
  let j = end;
  for (let i = m - 1; i >= 0; i--) {
    hits[i] = j;
    j = back[i][j];
  }
  return { score: prev[end].s - (t.length - q.length) * 0.05, hits };
}

/**
 * Rank `items` ({ name, hint }) against `query`. Each result carries `score`,
 * `hits` (positions in `name`, empty when the match was in `hint`) and a stable
 * `order` to break ties by the caller's original order.
 */
export function rank(query, items) {
  const out = [];
  items.forEach((item, order) => {
    const inName = score(query, item.name);
    const inHint = item.hint ? score(query, item.hint) : null;
    let best = null;
    if (inName) best = { score: inName.score, hits: inName.hits };
    if (inHint && (!best || inHint.score * 0.8 > best.score))
      best = { score: inHint.score * 0.8, hits: [] };
    if (best) out.push({ item, score: best.score, hits: best.hits, order });
  });
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  return out;
}
