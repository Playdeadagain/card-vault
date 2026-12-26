// Finds card outlines at any position/tilt in a camera frame. Pure logic; `cv` is OpenCV.js.
// Returns quads [[x,y] * 4] ordered top-left, top-right, bottom-right, bottom-left, in frame pixels.
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const center = (q) => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
export function quadArea(q) { let s = 0; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s) / 2; }
export const quadW = (q) => (dist(q[0], q[1]) + dist(q[3], q[2])) / 2;
export const quadH = (q) => (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;

function order(pts) {
  const c = center(pts);
  const p = pts.slice().sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  let k = 0, m = Infinity; // clockwise from the corner nearest top-left
  p.forEach((q, i) => { const s = q[0] + q[1]; if (s < m) { m = s; k = i; } });
  return [p[k], p[(k + 1) % 4], p[(k + 2) % 4], p[(k + 3) % 4]];
}
function plausible(q, W, H) {
  const w = quadW(q), h = quadH(q), A = quadArea(q);
  if (A < W * H * 0.008 || A > W * H * 0.92) return false;
  const r = w / h; if (r < 0.52 || r > 0.92) return false; // real card is 0.716; tilt changes it
  if (A < w * h * 0.8) return false;
  const top = dist(q[0], q[1]) / dist(q[3], q[2]), side = dist(q[0], q[3]) / dist(q[1], q[2]);
  return top > 0.7 && top < 1.43 && side > 0.7 && side < 1.43;
}
function near(a, b) { return dist(center(a), center(b)) < 0.35 * Math.min(quadW(a), quadW(b)); }

// four best-fitting lines -> corners, so rounded card corners don't shrink the outline
function cornersFromContour(cv, cnt) {
  const hull = new cv.Mat(); cv.convexHull(cnt, hull);
  const per = cv.arcLength(hull, true), ap = new cv.Mat();
  let out = null;
  for (const e of [0.02, 0.035, 0.05, 0.07, 0.09]) {
    cv.approxPolyDP(hull, ap, e * per, true);
    if (ap.rows === 4) { out = []; for (let i = 0; i < 4; i++) out.push([ap.data32S[i * 2], ap.data32S[i * 2 + 1]]); break; }
    if (ap.rows < 4) break;
  }
  const hullA = cv.contourArea(hull), rect = cv.minAreaRect(hull);
  const ra = rect.size.width * rect.size.height;
  if (!out && ra > 0 && hullA / ra > 0.86) out = cv.RotatedRect.points(rect).map((p) => [p.x, p.y]);
  hull.delete(); ap.delete();
  return out && hullA > 0 ? { q: order(out), fill: hullA / Math.max(1, quadArea(out)) } : null;
}

export function findCards(cv, rgba, W, H, { complete = true } = {}) {
  const src = new cv.Mat(H, W, cv.CV_8UC4); src.data.set(rgba);
  const gray = new cv.Mat(), bin = new cv.Mat(), hsv = new cv.Mat(), rgb = new cv.Mat();
  cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB); cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY); cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0);
  const k3 = cv.Mat.ones(3, 3, cv.CV_8U), found = [];
  const scan = () => {
    const cs = new cv.MatVector(), hi = new cv.Mat();
    cv.findContours(bin, cs, hi, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < cs.size(); i++) {
      const c = cs.get(i), r = cv.boundingRect(c);
      if (r.width * r.height > W * H * 0.008 && r.width < W * 0.98) {
        const o = cornersFromContour(cv, c);
        if (o && plausible(o.q, W, H)) found.push({ q: o.q, a: quadArea(o.q), ar: Math.abs(quadW(o.q) / quadH(o.q) - 0.716) });
      }
      c.delete();
    }
    cs.delete(); hi.delete();
  };
  // edges at two sensitivities, then brightness splits (light card border on dark binder and the reverse)
  for (const [lo, hiT] of [[30, 90], [60, 160]]) { cv.Canny(gray, bin, lo, hiT); cv.dilate(bin, bin, k3); scan(); }
  for (const t of [50, 75, 100, 130, 160]) { cv.threshold(gray, bin, t, 255, cv.THRESH_BINARY); scan(); }
  cv.adaptiveThreshold(gray, bin, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY, (Math.round(W / 14) | 1), 4); scan();
  [src, gray, bin, hsv, rgb, k3].forEach((m) => m.delete());

  // several outlines per card: keep the group's best (seen most often, card-shaped, larger)
  const groups = [];
  for (const f of found.sort((a, b) => b.a - a.a)) {
    const g = groups.find((x) => near(x[0].q, f.q) && f.a > x[0].a * 0.55);
    if (g) g.push(f); else groups.push([f]);
  }
  let cards = groups.map((g) => { const b = g.slice().sort((x, y) => (x.ar - y.ar) + (y.a - x.a) / g[0].a * 0.35)[0]; return { q: b.q, n: g.length, a: b.a }; });
  if (!cards.length) return [];
  // cards on a page are about the same size: use the most supported size, drop art boxes and the whole page
  let bestSize = 0, ref = null;
  for (const c of cards) { const s = cards.reduce((t, d) => t + (d.a / c.a > 0.6 && d.a / c.a < 1.65 ? d.n * Math.sqrt(d.a) : 0), 0); if (s > bestSize) { bestSize = s; ref = c; } }
  cards = cards.filter((c) => c.a / ref.a > 0.5 && c.a / ref.a < 2);
  // cards on a page lie the same way round: drop outlines whose edges point elsewhere
  if (cards.length >= 4) {
    const ang = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]), mid = (v) => v.sort((x, y) => x - y)[v.length >> 1];
    const T = (c) => (ang(c.q[0], c.q[1]) + ang(c.q[3], c.q[2])) / 2, S = (c) => (ang(c.q[0], c.q[3]) + ang(c.q[1], c.q[2])) / 2;
    const mt = mid(cards.map(T)), ms = mid(cards.map(S));
    cards = cards.filter((c) => Math.abs(T(c) - mt) < 0.2 && Math.abs(S(c) - ms) < 0.2);
  }
  // drop overlapping ones, better supported first
  const keep = [];
  for (const c of cards.sort((a, b) => b.n - a.n)) if (!keep.some((d) => dist(center(c.q), center(d.q)) < 0.6 * quadW(d.q))) keep.push(c);
  const out = keep.map((c) => ({ q: c.q, sure: true }));
  if (complete && out.length >= 2) fillGrid(out, W, H);
  return out;
}

// binder pages are regular: if a pocket's neighbours were found but it wasn't, guess where it must be
function fillGrid(out, W, H) {
  const real = out.slice(), vecR = [], vecD = [];
  for (const a of real) for (const b of real) {
    if (a === b) continue;
    const ca = center(a.q), cb = center(b.q), w = quadW(a.q), h = quadH(a.q);
    const ux = [(a.q[1][0] - a.q[0][0]) / w, (a.q[1][1] - a.q[0][1]) / w], uy = [(a.q[3][0] - a.q[0][0]) / h, (a.q[3][1] - a.q[0][1]) / h];
    const d = [cb[0] - ca[0], cb[1] - ca[1]], x = (d[0] * ux[0] + d[1] * ux[1]) / w, y = (d[0] * uy[0] + d[1] * uy[1]) / h;
    if (x > 0.9 && x < 1.35 && Math.abs(y) < 0.3) vecR.push({ at: ca, v: d });
    if (y > 0.9 && y < 1.35 && Math.abs(x) < 0.3) vecD.push({ at: ca, v: d });
  }
  const med = (v) => v.sort((a, b) => a - b)[v.length >> 1];
  const pick = (vs, p) => { if (!vs.length) return null; const n = vs.slice().sort((a, b) => dist(a.at, p) - dist(b.at, p)).slice(0, 3); return [med(n.map((x) => x.v[0])), med(n.map((x) => x.v[1]))]; };
  for (let pass = 0; pass < 2; pass++) for (const a of out.slice()) {
    const c = center(a.q), R = pick(vecR, c), D = pick(vecD, c);
    for (const v of [R, R && [-R[0], -R[1]], D, D && [-D[0], -D[1]]]) {
      if (!v || out.length >= 16) continue;
      const q = a.q.map((p) => [p[0] + v[0], p[1] + v[1]]), m = center(q);
      if (q.filter((p) => p[0] > -4 && p[1] > -4 && p[0] < W + 4 && p[1] < H + 4).length < 4) continue;
      if (out.some((o) => dist(center(o.q), m) < 0.6 * quadW(o.q))) continue;
      out.push({ q, sure: false });
    }
  }
}

// flatten a quad into an upright w*h RGBA image (bilinear)
export function rectify(rgba, W, H, q, w = 252, h = 352) {
  const [p0, p1, p2, p3] = q;
  const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0], dx3 = p0[0] - p1[0] + p2[0] - p3[0];
  const dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1], dy3 = p0[1] - p1[1] + p2[1] - p3[1];
  const den = dx1 * dy2 - dx2 * dy1 || 1e-9, g = (dx3 * dy2 - dx2 * dy3) / den, k = (dx1 * dy3 - dx3 * dy1) / den;
  const a = p1[0] - p0[0] + g * p1[0], b = p3[0] - p0[0] + k * p3[0], d = p1[1] - p0[1] + g * p1[1], e = p3[1] - p0[1] + k * p3[1];
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = (x + 0.5) / w, v = (y + 0.5) / h, z = g * u + k * v + 1;
    let sx = (a * u + b * v + p0[0]) / z, sy = (d * u + e * v + p0[1]) / z;
    sx = sx < 0 ? 0 : sx > W - 1.001 ? W - 1.001 : sx; sy = sy < 0 ? 0 : sy > H - 1.001 ? H - 1.001 : sy;
    const ix = sx | 0, iy = sy | 0, fx = sx - ix, fy = sy - iy, i = (iy * W + ix) * 4, j = i + W * 4, o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) out[o + c] = (rgba[i + c] * (1 - fx) + rgba[i + 4 + c] * fx) * (1 - fy) + (rgba[j + c] * (1 - fx) + rgba[j + 4 + c] * fx) * fy;
    out[o + 3] = 255;
  }
  return out;
}
