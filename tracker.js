// Follows cards from frame to frame and decides when a match is solid enough to show a price.
import { findCards, rectify, center, quadW, quadArea } from './detect.js';
import { matchCard, scoreAgainst } from './recognize.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const median = (v) => v.slice().sort((a, b) => a - b)[v.length >> 1];

export class Tracker {
  constructor(db, nameOf) { this.db = db; this.nameOf = nameOf; this.tracks = []; this.next = 1; this.frame = 0; }
  reset() { this.tracks = []; }

  step(cv, rgba, W, H, budgetMs = 110) {
    const now = () => performance.now(), t0 = now();
    this.frame++;
    const quads = findCards(cv, rgba, W, H);
    // --- match outlines to the cards we already follow
    const free = new Set(this.tracks), pairs = [];
    for (const d of quads) for (const t of this.tracks) { const r = dist(center(d.q), center(t.q)) / quadW(t.q); if (r < 0.55) pairs.push({ d, t, r }); }
    pairs.sort((a, b) => a.r - b.r);
    const used = new Set(), moves = [];
    for (const { d, t } of pairs) {
      if (used.has(d) || !free.has(t)) continue;
      used.add(d); free.delete(t);
      const a = center(t.q), b = center(d.q); moves.push([b[0] - a[0], b[1] - a[1]]);
      // a sudden size jump is a bad outline: keep the old shape, just move it
      const k = quadArea(d.q) / quadArea(t.q);
      t.q = t.id && (k < 0.75 || k > 1.33) ? t.q.map((p) => [p[0] + b[0] - a[0], p[1] + b[1] - a[1]]) : d.q;
      t.missed = 0; t.seen++; t.sure = d.sure;
    }
    // cards not outlined in this frame move along with the rest of the page for a moment
    const mv = moves.length ? [median(moves.map((m) => m[0])), median(moves.map((m) => m[1]))] : [0, 0];
    for (const t of free) { t.missed++; t.q = t.q.map((p) => [p[0] + mv[0], p[1] + mv[1]]); }
    for (const d of quads) if (!used.has(d) && !this.tracks.some((t) => dist(center(t.q), center(d.q)) < 0.45 * quadW(t.q))) this.tracks.push({ key: this.next++, q: d.q, sure: d.sure, id: null, cands: [], votes: {}, missed: 0, seen: 1, bad: 0, last: 0 });
    this.tracks = this.tracks.filter((t) => { const c = center(t.q); return t.missed <= (t.id ? 6 : 1) && c[0] > 0 && c[1] > 0 && c[0] < W && c[1] < H; });

    // --- recognise: unknown cards first, then re-check known ones (catches page turns)
    const todo = this.tracks.filter((t) => t.id || !t.missed).sort((a, b) => (a.id ? 1 : 0) - (b.id ? 1 : 0) || a.last - b.last);
    let checks = 0;
    for (const t of todo) {
      if (now() - t0 > budgetMs && checks > 0) break;
      checks++; t.last = this.frame;
      const px = rectify(rgba, W, H, t.q);
      if (t.id) {
        // a card we can no longer outline must still look right, otherwise its tag goes at once
        if (scoreAgainst(this.db, px, t.id) <= 17.5) { t.bad = 0; this.refine(t, px); }
        else if (t.missed) t.missed = 99;
        else { // look it up again: same card -> keep, clearly another card -> switch, unsure a few times -> drop
          const res = matchCard(this.db, px), same = this.nameOf(res[0].id) === this.nameOf(t.id);
          if (same) t.bad = 0;
          else if (res[0].score <= 13) { this.forget(t); this.vote(t, res); }
          else if (++t.bad >= 4) this.forget(t);
        }
      } else this.vote(t, matchCard(this.db, px));
    }
    this.tracks = this.tracks.filter((t) => t.missed < 99);
    return this.tracks.map((t) => ({ key: t.key, q: t.q, id: t.id, cands: t.cands }));
  }
  // Reprints share the same artwork: average several looks, and lean towards the set the neighbours are from.
  refine(t, px) {
    if (t.cands.length < 2 || t.missed) return;
    t.avg ||= t.cands.map(() => 0); t.looks = (t.looks || 0) + 1;
    if (t.looks <= 12) t.cands.forEach((id, i) => { t.avg[i] += (scoreAgainst(this.db, px, id) - t.avg[i]) / t.looks; });
    const set = (id) => id.slice(0, id.lastIndexOf('-')), clear = (o) => { if (o.cands.length < 2) return true; if (!o.avg || o.looks < 2) return false; const s = o.avg.slice().sort((a, b) => a - b); return s[1] - s[0] >= 2; };
    const near = new Set(this.tracks.filter((o) => o !== t && o.id && clear(o)).map((o) => set(o.id)));
    const val = (i) => t.avg[i] - (near.has(set(t.cands[i])) ? 3.5 : 0), cur = t.cands.indexOf(t.id);
    let b = cur; t.cands.forEach((_, i) => { if (val(i) < val(b) - (b === cur ? 0.7 : 0)) b = i; });
    t.id = t.cands[b];
  }
  forget(t) { t.id = null; t.cands = []; t.votes = {}; t.bad = 0; t.avg = null; t.looks = 0; }
  vote(t, res) {
    const a = res[0], n = this.nameOf(a.id), o = res.find((r) => this.nameOf(r.id) !== n), gap = o ? o.score - a.score : 20;
    const strong = (a.score <= 13 && gap >= 4) || (a.score <= 15 && gap >= 5.5);
    if (!strong) { if (a.score > 14 || gap < 3) return; }
    const v = (t.votes[n] ||= { n: 0, best: a, res }); v.n += strong ? 2 : 1;
    if (a.score < v.best.score) { v.best = a; v.res = res; }
    if (v.n >= 2) {
      t.id = v.best.id; t.bad = 0;
      t.cands = v.res.filter((r) => this.nameOf(r.id) === n && r.score < v.best.score + 6).map((r) => r.id);
    }
  }
}
