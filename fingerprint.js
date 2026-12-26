// Card artwork fingerprint (perceptual hash). Same code runs in the browser and in the build script.
// Input: grayscale Float32Array of a 32x32 image of the card's ART area. Output: 64-bit hash as two uint32.
const N = 32;
const COS = (() => {
  const c = new Float32Array(N * N);
  for (let k = 0; k < N; k++) for (let n = 0; n < N; n++) c[k * N + n] = Math.cos(((2 * n + 1) * k * Math.PI) / (2 * N));
  return c;
})();
export function phash(gray) {
  // 2D DCT, only the top-left 8x8 frequencies are needed
  const rows = new Float32Array(8 * N);
  for (let k = 0; k < 8; k++) for (let y = 0; y < N; y++) {
    let s = 0; for (let x = 0; x < N; x++) s += gray[y * N + x] * COS[k * N + x];
    rows[k * N + y] = s;
  }
  const d = new Float32Array(64);
  for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) {
    let s = 0; for (let y = 0; y < N; y++) s += rows[v * N + y] * COS[u * N + y];
    d[u * 8 + v] = s;
  }
  const vals = Array.from(d).slice(1);
  const med = vals.slice().sort((a, b) => a - b)[31];
  let hi = 0, lo = 0;
  for (let i = 0; i < 64; i++) {
    const bit = i === 0 ? 0 : d[i] > med ? 1 : 0;
    if (i < 32) hi = (hi << 1) | bit; else lo = (lo << 1) | bit;
  }
  return [hi >>> 0, lo >>> 0];
}
// art area of a card, as fractions of the card (works across eras; full-arts are all art anyway)
export const ART = { x: 0.08, y: 0.11, w: 0.84, h: 0.40 };
// tiny 4x4 colour signature of the art (48 bytes) to break ties between similar-looking hashes
export function colorSig(rgb4x4) { return Uint8Array.from(rgb4x4); }
const POP = new Uint8Array(256).map((_, i) => { let c = 0, x = i; while (x) { c += x & 1; x >>= 1; } return c; });
export function hamming(ah, al, bh, bl) {
  let x = (ah ^ bh) >>> 0, y = (al ^ bl) >>> 0;
  return POP[x & 255] + POP[(x >>> 8) & 255] + POP[(x >>> 16) & 255] + POP[x >>> 24] + POP[y & 255] + POP[(y >>> 8) & 255] + POP[(y >>> 16) & 255] + POP[y >>> 24];
}
