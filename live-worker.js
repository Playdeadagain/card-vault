// Background thread: finds and recognises cards so the camera picture never stutters.
let cv = null, T = null, D = null, R = null, db = null, names = null;
async function init(nameList) {
  importScripts('vendor/opencv.js');
  cv = self.cv;
  if (cv instanceof Promise) cv = await cv;
  else if (!cv.Mat) await new Promise((r) => { cv.onRuntimeInitialized = r; });
  D = await import('./detect.js'); R = await import('./recognize.js');
  const { Tracker } = await import('./tracker.js');
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error('Could not download the card database'); return r; };
  const [ids, bin] = await Promise.all([get('fp/pokemon-ids-v2.json').then((r) => r.json()), get('fp/pokemon-v2.bin').then((r) => r.arrayBuffer())]);
  db = R.unpack(ids.ids, bin); names = new Map(nameList);
  T = new Tracker(db, (id) => names.get(id) || id);
}
// a still photo: every outlined card, or the whole picture if one card fills it
function photo(px, W, H) {
  const out = [], nm = (id) => names.get(id) || id;
  const test = (q, lim) => {
    const res = R.matchCard(db, D.rectify(px, W, H, q)), a = res[0], o = res.find((r) => nm(r.id) !== nm(a.id));
    const gap = o ? o.score - a.score : 20;
    if (a.score <= lim && gap >= (a.score <= 13 ? 2.5 : 4)) out.push({ key: 'p' + out.length, q, id: a.id, score: a.score, cands: res.filter((r) => nm(r.id) === nm(a.id) && r.score < a.score + 6).map((r) => r.id) });
  };
  for (const c of D.findCards(cv, px, W, H)) test(c.q, 15.5);
  if (!out.length) for (const f of [1, 0.92, 0.84, 0.76]) {
    let w = W * f, h = (w * 88) / 63; if (h > H * f) { h = H * f; w = (h * 63) / 88; }
    const x = (W - w) / 2, y = (H - h) / 2; test([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], 15);
  }
  if (out.length && !out[0].sure && out.every((o) => o.id === out[0].id)) out.splice(1);
  return out;
}
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'init') { await init(m.names); postMessage({ type: 'ready' }); return; }
    if (m.type === 'reset') { T?.reset(); return; }
    const px = new Uint8ClampedArray(m.buf);
    const tracks = m.type === 'photo' ? photo(px, m.w, m.h) : T.step(cv, px, m.w, m.h);
    postMessage({ type: m.type, seq: m.seq, tracks, w: m.w, h: m.h });
  } catch (e) { postMessage({ type: 'error', seq: m.seq, during: m.type, message: String(e?.message || e).slice(0, 200) }); }
};
