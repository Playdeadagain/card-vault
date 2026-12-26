// Matches a flattened card picture (252x352 RGBA) against the artwork fingerprints. No canvas, so the
// build script, the tests and the phone all compute exactly the same numbers.
import { phash, ART, hamming } from './fingerprint.js';
export const CW = 252, CH = 352;

// summed-area tables make averaging any rectangle instant
export function tables(rgba, W = CW, H = CH) {
  const S = [0, 1, 2].map(() => new Float64Array((W + 1) * (H + 1)));
  for (let y = 0; y < H; y++) { const r = [0, 0, 0]; for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) { r[c] += rgba[(y * W + x) * 4 + c]; S[c][(y + 1) * (W + 1) + x + 1] = S[c][y * (W + 1) + x + 1] + r[c]; } }
  return { S, W, H };
}
function sampler({ S, W, H }, x, y, w, h, n) { // n x n box averages of a rectangle -> 3 planes
  const cl = (v, m) => (v < 0 ? 0 : v > m ? m : v), out = [0, 1, 2].map(() => new Float32Array(n * n));
  const xs = [], ys = [];
  for (let i = 0; i <= n; i++) { xs.push(cl(Math.round(x + (w * i) / n), W)); ys.push(cl(Math.round(y + (h * i) / n), H)); }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
    if (x1 <= x0) { x0 = Math.min(x0, W - 1); x1 = x0 + 1; } if (y1 <= y0) { y0 = Math.min(y0, H - 1); y1 = y0 + 1; }
    const a = (x1 - x0) * (y1 - y0);
    for (let c = 0; c < 3; c++) { const s = S[c], w1 = W + 1; out[c][j * n + i] = (s[y1 * w1 + x1] - s[y0 * w1 + x1] - s[y1 * w1 + x0] + s[y0 * w1 + x0]) / a; }
  }
  return out;
}
export function feature(t, dx = 0, dy = 0, s = 1) {
  const { W, H } = t, w = W * ART.w * s, h = H * ART.h * s;
  const x = W * (ART.x + ART.w / 2 + dx) - w / 2, y = H * (ART.y + ART.h / 2 + dy) - h / 2;
  const [r, g, b] = sampler(t, x, y, w, h, 32), gray = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) gray[i] = r[i] * 0.299 + g[i] * 0.587 + b[i] * 0.114;
  const q = sampler(t, x, y, w, h, 4), c = new Uint8Array(48);
  for (let i = 0; i < 16; i++) for (let k = 0; k < 3; k++) c[i * 3 + k] = Math.round(q[k][i]);
  return { h: phash(gray), c };
}
const SHIFTS = []; for (const s of [0.95, 1, 1.05]) for (const dx of [-0.04, -0.02, 0, 0.02, 0.04]) for (const dy of [-0.03, -0.015, 0, 0.015, 0.03]) SHIFTS.push([dx, dy, s]);

// colour layout distance after removing overall brightness/tint, which cameras change a lot
function colourDist(q, col, o) {
  const m = [0, 0, 0], n = [0, 0, 0];
  for (let i = 0; i < 48; i++) { m[i % 3] += q[i] / 16; n[i % 3] += col[o + i] / 16; }
  let s = 0, qv = 0, cv = 0;
  for (let i = 0; i < 48; i++) { const a = q[i] - m[i % 3], b = col[o + i] - n[i % 3]; s += a * b; qv += a * a; cv += b * b; }
  return 1 - s / Math.sqrt((qv + 60) * (cv + 60)); // 0 = same layout, 1 = unrelated
}
export function matchCard(db, rgba, k = 8) {
  const t = tables(rgba), feats = SHIFTS.map((s) => feature(t, ...s)), { hi, lo, col, n } = db;
  const best = new Uint8Array(n).fill(64), bf = new Uint8Array(n), hist = new Uint32Array(65);
  for (let f = 0; f < feats.length; f++) { const [a, b] = feats[f].h; for (let i = 0; i < n; i++) { const d = hamming(a, b, hi[i], lo[i]); if (d < best[i]) { best[i] = d; bf[i] = f; } } }
  for (let i = 0; i < n; i++) hist[best[i]]++;
  let cut = 0, sum = 0; while (cut < 64 && sum + hist[cut] < 400) sum += hist[cut++];
  const res = [];
  for (let i = 0; i < n; i++) if (best[i] <= cut) res.push({ id: db.ids[i], h: best[i], score: best[i] + 14 * colourDist(feats[bf[i]].c, col, i * 48) });
  return res.sort((a, b) => a.score - b.score).slice(0, k);
}
export function unpack(ids, buf) {
  const n = ids.length, dv = new DataView(buf), hi = new Uint32Array(n), lo = new Uint32Array(n), col = new Uint8Array(n * 48);
  for (let k = 0; k < n; k++) { hi[k] = dv.getUint32(k * 56); lo[k] = dv.getUint32(k * 56 + 4); col.set(new Uint8Array(buf, k * 56 + 8, 48), k * 48); }
  return { ids, hi, lo, col, n };
}
// how well a picture still fits one known card (cheap re-check)
export function scoreAgainst(db, rgba, id) {
  const i = (db.index ||= new Map(db.ids.map((x, k) => [x, k]))).get(id), t = tables(rgba);
  let best = 99;
  for (const s of SHIFTS) { const f = feature(t, ...s), v = hamming(f.h[0], f.h[1], db.hi[i], db.lo[i]) + 14 * colourDist(f.c, db.col, i * 48); if (v < best) best = v; }
  return best;
}
