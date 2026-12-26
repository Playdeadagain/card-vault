// Camera + on-device text reading (Tesseract, free, runs in the browser) + small IndexedDB store.

// ---------- tiny IndexedDB key/value store (for the big card-name lists) ----------
const DB = new Promise((res, rej) => {
  const r = indexedDB.open('cardvault', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
export const store = {
  async get(k) { const db = await DB; return new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); },
  async set(k, v) { const db = await DB; return new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); }); },
};

// ---------- OCR engine ----------
let workerP = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load scanner')); document.head.appendChild(s); });
}
export function getOCR() {
  if (!workerP) {
    workerP = (async () => {
      if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
      return window.Tesseract.createWorker('eng');
    })().catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

// grayscale + contrast stretch + upscale a region so small print reads better
function prep(src, sx, sy, sw, sh, targetW = 1400) {
  const scale = targetW / sw;
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0; d[i] = y; hist[y]++; }
  const n = d.length / 4; let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < n * 0.02) lo++;
  acc = 0; while (hi > 0 && (acc += hist[hi]) < n * 0.02) hi--;
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span)); d[i] = d[i + 1] = d[i + 2] = v; }
  g.putImageData(im, 0, 0);
  return c;
}

const clean = (t) => t.replace(/\s+/g, ' ').trim();

// read the name strip, number strip (and the YGO set-code strip) of a card image
export async function readCard(card, game, { full = false } = {}) {
  const w = await getOCR();
  const W = card.width, H = card.height;
  const rec = async (c) => clean((await w.recognize(c)).data.text);
  const top = await rec(prep(card, 0, 0, W, H * 0.2));
  const bottom = await rec(prep(card, 0, H * 0.84, W, H * 0.16, 2000));
  const mid = game === 'ygo' ? await rec(prep(card, W * 0.45, H * 0.69, W * 0.55, H * 0.09)) : '';
  const all = full ? await rec(prep(card, 0, 0, W, H, 1400)) : '';
  return { top, bottom, mid, all };
}

// read all text in a whole image (fallback when the card isn't lined up with the frame)
export async function readAll(canvas) {
  const w = await getOCR();
  return clean((await w.recognize(prep(canvas, 0, 0, canvas.width, canvas.height, Math.min(1800, Math.max(1200, canvas.width))))).data.text);
}

// ---------- camera ----------
let stream = null;
export async function startCamera(video) {
  if (stream) return;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera not available here');
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
  });
  video.srcObject = stream;
  video.setAttribute('playsinline', ''); video.muted = true;
  await video.play().catch(() => {});
}
export function stopCamera(video) {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (video) video.srcObject = null;
}
export const cameraOn = () => !!stream;

// grab the part of the video frame that sits under the on-screen card guide (video uses object-fit: cover)
export function grabGuide(video, box, guide) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) throw new Error('Camera not ready');
  const B = box.getBoundingClientRect(), G = guide.getBoundingClientRect();
  const scale = Math.max(B.width / vw, B.height / vh);
  const ox = (B.width - vw * scale) / 2, oy = (B.height - vh * scale) / 2;
  // a little margin, people rarely line the card up exactly
  const m = 0.04;
  let sx = (G.left - B.left - ox) / scale, sy = (G.top - B.top - oy) / scale;
  let sw = G.width / scale, sh = G.height / scale;
  sx -= sw * m; sy -= sh * m; sw *= 1 + 2 * m; sh *= 1 + 2 * m;
  sx = Math.max(0, sx); sy = Math.max(0, sy); sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
  const frame = document.createElement('canvas'); frame.width = vw; frame.height = vh;
  frame.getContext('2d').drawImage(video, 0, 0);
  const card = document.createElement('canvas'); card.width = Math.round(sw); card.height = Math.round(sh);
  card.getContext('2d').drawImage(frame, sx, sy, sw, sh, 0, 0, card.width, card.height);
  return { frame, card };
}

// photo picked from the library/camera roll: assume the card fills most of it
export async function cardFromFile(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(async () => {
    const img = new Image(); img.src = URL.createObjectURL(file); await img.decode(); return img;
  });
  const iw = bmp.width, ih = bmp.height, A = 63 / 88;
  let w = iw, h = iw / A; if (h > ih) { h = ih; w = ih * A; }
  const lim = 1600 / Math.max(w, h), s = Math.min(1, lim);
  const card = document.createElement('canvas'); card.width = Math.round(w * s); card.height = Math.round(h * s);
  card.getContext('2d').drawImage(bmp, (iw - w) / 2, (ih - h) / 2, w, h, 0, 0, card.width, card.height);
  return card;
}

// small JPEG for listing photos (keeps phone storage small)
export function thumbJPEG(canvas, maxW = 480) {
  const s = Math.min(1, maxW / canvas.width);
  const c = document.createElement('canvas'); c.width = Math.round(canvas.width * s); c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.72);
}
