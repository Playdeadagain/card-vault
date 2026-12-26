// One-time build: fingerprint every Pokémon card image so the phone can recognise cards by their artwork.
// Output: ../fp/pokemon.bin (56 bytes per card: 8-byte hash + 48-byte colour) and ../fp/pokemon-ids.json
// Re-run after new sets come out. Images are cached so re-runs only download new cards.
import sharp from 'sharp'; import fs from 'node:fs';
import { phash, ART } from '../fingerprint.js';
const cache = process.argv[2] || './imgcache'; fs.mkdirSync(cache, { recursive: true });
fs.mkdirSync('../fp', { recursive: true });
const all = await (await fetch('https://api.tcgdex.net/v2/en/cards')).json();
const cards = all.filter((c) => c.image && !c.image.includes('/tcgp/'));
console.log('cards to fingerprint', cards.length);
async function getImg(c) {
  const f = `${cache}/${c.id.replace(/[^\w.-]/g, '_')}.webp`;
  if (fs.existsSync(f) && fs.statSync(f).size > 1000) return fs.readFileSync(f);
  for (let a = 0; a < 3; a++) {
    try { const r = await fetch(c.image + '/low.webp'); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(f, b); return b; } if (r.status === 404) return null; } catch {}
    await new Promise((r) => setTimeout(r, 1000 * (a + 1)));
  }
  return null;
}
async function feat(buf) {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const ext = { left: Math.round(W * ART.x), top: Math.round(H * ART.y), width: Math.round(W * ART.w), height: Math.round(H * ART.h) };
  const base = sharp(data, { raw: { width: W, height: H, channels: 3 } }).extract(ext);
  const g = await base.clone().resize(32, 32, { fit: 'fill' }).grayscale().raw().toBuffer();
  const c = await base.clone().resize(4, 4, { fit: 'fill' }).raw().toBuffer();
  return { h: phash(Float32Array.from(g)), c };
}
const out = new Array(cards.length); let i = 0, done = 0, fail = 0; const t0 = Date.now();
await Promise.all(Array.from({ length: 12 }, async () => {
  while (i < cards.length) {
    const k = i++, c = cards[k];
    try { const b = await getImg(c); if (b) out[k] = { id: c.id, ...(await feat(b)) }; else fail++; } catch { fail++; }
    if (++done % 500 === 0) console.log(`${done}/${cards.length} (${fail} failed) ${Math.round((Date.now() - t0) / 1000)}s`);
  }
}));
const ok = out.filter(Boolean);
const bin = Buffer.alloc(ok.length * 56);
ok.forEach((r, k) => { bin.writeUInt32BE(r.h[0], k * 56); bin.writeUInt32BE(r.h[1], k * 56 + 4); r.c.copy(bin, k * 56 + 8, 0, 48); });
fs.writeFileSync('../fp/pokemon.bin', bin);
fs.writeFileSync('../fp/pokemon-ids.json', JSON.stringify({ built: new Date().toISOString(), ids: ok.map((r) => r.id) }));
console.log(`DONE ${ok.length} fingerprints, ${fail} failed, ${(bin.length / 1024).toFixed(0)} KB`);
