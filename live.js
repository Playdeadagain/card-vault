// Live card recognition by artwork fingerprint. Runs fully on the phone, free.
import { phash, ART, hamming } from './fingerprint.js';
import { getJSON } from './api.js';

// ---------- fingerprint database (built by tools/build-fingerprints.mjs) ----------
let dbP = null;
export function loadFingerprints() {
  if (!dbP) {
    dbP = (async () => {
      const [meta, bin] = await Promise.all([
        getJSON('fp/pokemon-ids.json', {}, { timeout: 30000 }),
        fetch('fp/pokemon.bin').then((r) => { if (!r.ok) throw new Error('fingerprints missing'); return r.arrayBuffer(); }),
      ]);
      const n = meta.ids.length, dv = new DataView(bin);
      const hi = new Uint32Array(n), lo = new Uint32Array(n), col = new Uint8Array(n * 48);
      for (let k = 0; k < n; k++) {
        hi[k] = dv.getUint32(k * 56); lo[k] = dv.getUint32(k * 56 + 4);
        col.set(new Uint8Array(bin, k * 56 + 8, 48), k * 48);
      }
      return { ids: meta.ids, hi, lo, col, n };
    })().catch((e) => { dbP = null; throw e; });
  }
  return dbP;
}

// ---------- features of a card image (with small shifts/zooms to tolerate misalignment) ----------
const c32 = document.createElement('canvas'); c32.width = c32.height = 32;
const g32 = c32.getContext('2d', { willReadFrequently: true });
const c4 = document.createElement('canvas'); c4.width = c4.height = 4;
const g4 = c4.getContext('2d', { willReadFrequently: true });
const norm = document.createElement('canvas'); norm.width = 252; norm.height = 352; // same size class as the database images
const gn = norm.getContext('2d', { willReadFrequently: true });
gn.imageSmoothingQuality = 'high'; g32.imageSmoothingQuality = 'high'; g4.imageSmoothingQuality = 'high';

const SCALES = [0.92, 1, 1.08], DX = [-0.06, -0.03, 0, 0.03, 0.06], DY = [-0.05, -0.025, 0, 0.025, 0.05];
// src: canvas/video, (sx,sy,sw,sh): where the card is expected
export function cardFeatures(src, sx, sy, sw, sh, { quick = false, rot = 0 } = {}) {
  gn.save();
  if (rot) { gn.fillStyle = '#000'; gn.fillRect(0, 0, 252, 352); gn.translate(126, 176); gn.rotate((rot * Math.PI) / 180); gn.translate(-126, -176); }
  gn.drawImage(src, sx, sy, sw, sh, 0, 0, 252, 352);
  gn.restore();
  const W = 252, H = 352, out = [];
  const scales = quick ? [1] : SCALES, dxs = quick ? [0] : DX, dys = quick ? [0] : DY;
  for (const s of scales) for (const dx of dxs) for (const dy of dys) {
    const aw = W * ART.w * s, ah = H * ART.h * s;
    const ax = W * (ART.x + ART.w / 2) - aw / 2 + dx * W, ay = H * (ART.y + ART.h / 2) - ah / 2 + dy * H;
    g32.drawImage(norm, ax, ay, aw, ah, 0, 0, 32, 32);
    const d = g32.getImageData(0, 0, 32, 32).data, gray = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) gray[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
    g4.drawImage(norm, ax, ay, aw, ah, 0, 0, 4, 4);
    const e = g4.getImageData(0, 0, 4, 4).data, c = new Uint8Array(48);
    for (let i = 0; i < 16; i++) { c[i * 3] = e[i * 4]; c[i * 3 + 1] = e[i * 4 + 1]; c[i * 3 + 2] = e[i * 4 + 2]; }
    out.push({ h: phash(gray), c });
  }
  return out;
}

// ---------- nearest cards ----------
export function match(db, feats, k = 6) {
  const { hi, lo, col, n } = db;
  // pass 1: best hash distance over all shifts, per card
  const best = new Uint8Array(n).fill(255), bestF = new Uint8Array(n);
  for (let f = 0; f < feats.length; f++) {
    const [qh, ql] = feats[f].h;
    for (let i = 0; i < n; i++) { const d = hamming(qh, ql, hi[i], lo[i]); if (d < best[i]) { best[i] = d; bestF[i] = f; } }
  }
  // keep the 40 closest, then add colour distance
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => best[a] - best[b]).slice(0, 40);
  const res = idx.map((i) => {
    const q = feats[bestF[i]].c; let s = 0;
    for (let j = 0; j < 48; j++) { const d = q[j] - col[i * 48 + j]; s += d * d; }
    return { id: db.ids[i], h: best[i], score: best[i] + Math.sqrt(s / 48) / 6 };
  }).sort((a, b) => a.score - b.score);
  return res.slice(0, k);
}

// tiny grayscale signature of an area, to notice when the page/card under the camera changes
const c8 = document.createElement('canvas'); c8.width = c8.height = 8;
const g8 = c8.getContext('2d', { willReadFrequently: true });
export function areaSig(src, sx, sy, sw, sh) {
  g8.drawImage(src, sx, sy, sw, sh, 0, 0, 8, 8);
  const d = g8.getImageData(0, 0, 8, 8).data, s = new Uint8Array(64);
  for (let i = 0; i < 64; i++) s[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
  return s;
}
export function sigDiff(a, b) { if (!a || !b) return 255; let t = 0; for (let i = 0; i < 64; i++) t += Math.abs(a[i] - b[i]); return t / 64; }
