// Turns messy text read off a card photo into the right card.
// Works by matching against complete lists of real card names and numbers, so OCR mistakes
// like "Umbreon Wimax 2157203" still resolve to "Umbreon VMAX 215/203".
import { getJSON, pkmnCard } from './api.js';

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

// best edit distance of pattern p against any substring of text t (Sellers' algorithm)
export function substringScore(p, t) {
  if (!p.length) return 0;
  let prev = new Array(t.length + 1).fill(0), cur = new Array(t.length + 1);
  for (let i = 1; i <= p.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const c = p[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j - 1] + c, prev[j] + 1, cur[j - 1] + 1);
    }
    [prev, cur] = [cur, prev];
  }
  let best = Infinity;
  for (let j = 0; j <= t.length; j++) best = Math.min(best, prev[j]);
  return 1 - best / p.length;
}

// rank names by how well they appear in text. Longer names win close ties ("Charizard VMAX" over "Charizard").
// drop "Evolves from Umbreon V" so the previous stage isn't mistaken for the card's name
export const stripEvolves = (s) => s.replace(/[EF]\s*[vy]\s*[o0]\s*[l1iI]\s*[vy]\s*e\s*[sd]?\s+(fr[o0]m\s+)?\S+(\s+(V|GX|EX|ex)\b)?/g, ' ');

export function bestNames(names, text, { limit = 5, min = 0.7 } = {}) {
  text = stripEvolves(text);
  const t = norm(text);
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 2 && x.length <= 6);
  const wordSet = new Set(text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean));
  if (t.length < 3) return [];
  const out = [];
  for (const name of names) {
    const p = norm(name);
    if (p.length < 3 || p.length > t.length + 3) continue;
    // quick reject: needs at least one 3-letter chunk of the name in the text
    let hit = false;
    for (let k = 0; k + 3 <= p.length && !hit; k++) if (t.includes(p.slice(k, k + 3))) hit = true;
    if (!hit) continue;
    const s = substringScore(p, t);
    // short names must appear as a whole word, otherwise random OCR junk spells them ("Eri", "Bea", "Seel")
    if (p.length <= 5 && !wordSet.has(p)) continue;
    if (p.length <= 7 && s < 0.85) continue;
    if (s >= min) out.push({ name, p, s, eff: s, rank: s + Math.min(p.length, 16) * 0.012 });
  }
  out.sort((a, b) => b.rank - a.rank);
  // "Umbreon" vs "Umbreon VMAX": if the letters right after "umbreon" in the text look like "vmax",
  // the longer name is the real one even though OCR garbled the suffix.
  const top = out.slice(0, 40);
  for (const a of top) for (const b of top) {
    if (a === b || !b.p.startsWith(a.p) || b.p.length <= a.p.length) continue;
    const suf = b.p.slice(a.p.length);
    let best = 0;
    for (let i = t.indexOf(a.p); i !== -1; i = t.indexOf(a.p, i + 1)) {
      const w = t.slice(i + a.p.length, i + a.p.length + suf.length + 2);
      best = Math.max(best, substringScore(suf, w));
    }
    // stage label printed elsewhere on the card ("VMAX", "GX", "VSTAR")
    if (suf.length >= 2) for (const tok of tokens) if (Math.abs(tok.length - suf.length) <= 1) best = Math.max(best, substringScore(suf, tok) >= 0.75 ? 0.75 : 0);
    if (best >= 0.5 && b.eff <= a.eff) { b.eff = a.eff + 0.01 * suf.length * best; b.rank = a.rank + 0.02 * suf.length * best; }
  }
  top.sort((a, b) => b.rank - a.rank);
  return top.slice(0, limit);
}

// pull "025/165"-style numbers. OCR often reads the slash as 7, 1, l, I or |.
export function parseNumbers(text) {
  const found = [];
  const add = (n, t) => { n = parseInt(n, 10); t = parseInt(t, 10); if (n > 0 && t >= 10 && t <= 400 && n <= t + 150 && !found.some((f) => f.n === n && f.t === t)) found.push({ n, t }); };
  const clean = text.replace(/[oO]/g, '0');
  for (const m of clean.matchAll(/(\d{1,3})\s*[\/\\|]\s*(\d{2,3})/g)) add(m[1], m[2]);
  for (const m of clean.matchAll(/(?<!\d)(\d{2,3})\s*[7lI1]\s*(\d{3})(?!\d)/g)) add(m[1], m[2]);
  return found;
}
// Magic collector number like "141/249" or "0141"
export function parseMtgNumber(text) {
  const m = text.match(/(\d{1,4})\s*\/\s*(\d{2,4})/);
  if (m) return String(parseInt(m[1], 10));
  return null;
}
export function parseYgoCode(text) {
  const m = text.toUpperCase().replace(/\s+/g, '').match(/([A-Z0-9]{2,5})-?(EN|E)([0-9OIL]{3})/);
  return m ? `${m[1]}-EN${m[3].replace(/O/g, '0').replace(/[IL]/g, '1')}` : null;
}

// ---------- Pokémon index (all ~24k cards: id, number, name) cached on the phone ----------
const IDX_KEY = 'pkmnIndex.v1';
let pkmnIndex = null;
export async function loadPokemonIndex(store) {
  if (pkmnIndex) return pkmnIndex;
  const cached = await store.get(IDX_KEY);
  if (cached && Date.now() - cached.at < 7 * 864e5) return (pkmnIndex = cached);
  try {
    const [cards, sets] = await Promise.all([
      getJSON('https://api.tcgdex.net/v2/en/cards', {}, { timeout: 45000 }),
      getJSON('https://api.tcgdex.net/v2/en/sets', {}, { timeout: 30000 }),
    ]);
    const names = [], nameIdx = new Map(), rows = [];
    for (const c of cards) {
      if (!c.image || c.image.includes('/tcgp/')) continue; // skip digital-only cards
      if (!nameIdx.has(c.name)) { nameIdx.set(c.name, names.length); names.push(c.name); }
      rows.push([c.id, c.localId, nameIdx.get(c.name)]);
    }
    const setCounts = {};
    for (const s of sets) setCounts[s.id] = [s.cardCount?.official || 0, s.cardCount?.total || 0];
    pkmnIndex = { at: Date.now(), names, rows, setCounts };
    await store.set(IDX_KEY, pkmnIndex);
  } catch (e) {
    if (cached) return (pkmnIndex = cached); // offline: use the old copy
    throw e;
  }
  return pkmnIndex;
}

const setOf = (id, localId) => id.slice(0, id.length - String(localId).length - 1);
const numVal = (x) => { const n = parseInt(String(x).replace(/^\D+/, ''), 10); return Number.isFinite(n) ? n : -1; };

// returns ordered list of TCGdex card ids
export function rankPokemon(idx, topText, bottomText, allText = '') {
  const nums = parseNumbers(bottomText + ' ' + allText);
  const nameText = stripEvolves([topText, allText].filter(Boolean).join(' '));
  const scoreName = (name) => substringScore(norm(name), norm(nameText));
  const scored = new Map(); // id -> score
  const bump = (id, s) => scored.set(id, Math.max(scored.get(id) || 0, s));

  // 1) number match: card number N in a set whose printed total is T
  for (const { n, t } of nums) {
    for (const [id, localId, ni] of idx.rows) {
      if (numVal(localId) !== n) continue;
      const [off, tot] = idx.setCounts[setOf(id, localId)] || [0, 0];
      if (off !== t && tot !== t) continue;
      const ns = nameText ? scoreName(idx.names[ni]) : 0.5;
      // number match is strong when the name agrees; a misread number with a different name counts for little
      bump(id, ns >= 0.5 ? 2 + ns * 2 : 0.8 + ns);
    }
  }
  // 2) name match: every printing of the best-matching names, nudged up if the set total matches
  const names = bestNames(idx.names, nameText, { limit: 4, min: 0.72 });
  const wanted = new Map(names.map((x) => [idx.names.indexOf(x.name), Math.min(1.05, x.eff)]));
  const totals = new Set(nums.map((x) => x.t));
  const numbers = new Set(nums.map((x) => x.n));
  for (const [id, localId, ni] of idx.rows) {
    if (!wanted.has(ni)) continue;
    const [off, tot] = idx.setCounts[setOf(id, localId)] || [0, 0];
    let s = wanted.get(ni) * 1.5;
    if (totals.has(off) || totals.has(tot)) s += 0.6;
    if (numbers.has(numVal(localId))) s += 0.4;
    bump(id, s);
  }
  const nameOf = new Map(idx.rows.map((r) => [r[0], r[2]]));
  // below 1.2 it's a guess from junk text: better to ask for another scan than show a wrong card
  return [...scored.entries()].filter(([, s]) => s >= 1.2).sort((a, b) => b[1] - a[1]).map(([id, s]) => ({ id, s, ni: nameOf.get(id) }));
}

export async function identifyPokemon(store, ocr) {
  const idx = await loadPokemonIndex(store);
  const ranked = rankPokemon(idx, ocr.top, ocr.bottom, ocr.all);
  // best printing of each likely name first (so the right card is always one tap away), then the rest
  const firstPer = [], seen = new Set();
  for (const r of ranked) { if (!seen.has(r.ni)) { seen.add(r.ni); firstPer.push(r); } if (firstPer.length >= 4) break; }
  const sameName = ranked.filter((r) => r.ni === ranked[0]?.ni).slice(0, 8);
  const ids = [...sameName, ...firstPer, ...ranked].filter((r, i, a) => r && a.findIndex((x) => x.id === r.id) === i).slice(0, 12);
  const cards = [];
  for (const r of ids) { try { cards.push(await pkmnCard(r.id)); } catch {} if (cards.length >= 8) break; }
  const confident = ranked.length > 0 && ranked[0].s >= 3.3 && (ranked.length === 1 || ranked[0].s - ranked[1].s > 0.4);
  return { cards, confident, score: ranked[0]?.s || 0, debug: { nums: parseNumbers(ocr.bottom + ' ' + (ocr.all || '')), top: ranked.slice(0, 3) } };
}

// ---------- Magic: match against Scryfall's full name catalog ----------
let mtgNames = null;
export async function loadMtgNames(store) {
  if (mtgNames) return mtgNames;
  const cached = await store.get('mtgNames.v1');
  if (cached && Date.now() - cached.at < 14 * 864e5) return (mtgNames = cached.names);
  try {
    const d = await getJSON('https://api.scryfall.com/catalog/card-names', {}, { timeout: 30000 });
    mtgNames = d.data;
    await store.set('mtgNames.v1', { at: Date.now(), names: mtgNames });
  } catch (e) { if (cached) return (mtgNames = cached.names); throw e; }
  return mtgNames;
}
export async function identifyMtg(store, ocr, mtgNormalize) {
  const names = await loadMtgNames(store);
  const best = bestNames(names, ocr.top || ocr.all, { limit: 3, min: 0.75 });
  if (!best.length) return { cards: [], confident: false, score: 0 };
  const num = parseMtgNumber(ocr.bottom + ' ' + (ocr.all || ''));
  const q = `!"${best[0].name}"`;
  const d = await getJSON(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released&dir=desc`, {}, { allow404: true });
  let cards = (d?.data || []).map((c) => ({ ...mtgNormalize(c), _num: c.collector_number, _set: (c.set || '').toUpperCase() }));
  // printed set code (e.g. "A25") helps pick the exact printing; OCR may read 5 as S, 0 as O
  const codes = ((ocr.bottom || '') + ' ' + (ocr.all || '')).toUpperCase().match(/\b[A-Z0-9]{3,4}\b/g) || [];
  const fix = (x) => x.replace(/S/g, '5').replace(/O/g, '0').replace(/I/g, '1');
  const codeHit = (c) => codes.some((k) => fix(k) === fix(c._set));
  const score = (c) => (num && c._num === num ? 2 : 0) + (codeHit(c) ? 1 : 0);
  cards.sort((a, b) => score(b) - score(a));
  return { cards: cards.slice(0, 12), score: best[0].s * 3, confident: best[0].s > 0.85 && cards.length > 0 && (cards.length === 1 || score(cards[0]) > score(cards[1])) };
}

// ---------- Yu-Gi-Oh!: set code lookup, then name search ----------
export async function identifyYgo(ocr, ygoNormalize) {
  const code = parseYgoCode((ocr.mid || '') + ' ' + (ocr.all || ''));
  if (code) {
    const info = await getJSON(`https://db.ygoprodeck.com/api/v7/cardsetsinfo.php?setcode=${code}`, {}, { allow404: true, retries: 1 });
    if (info?.id) {
      const d = await getJSON(`https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${info.id}`, {}, { allow404: true });
      if (d?.data?.length) return { cards: d.data.map(ygoNormalize), confident: true, score: 4, variantKey: `${code}|${info.set_rarity}` };
    }
  }
  const words = (ocr.top || ocr.all || '').replace(/[^A-Za-z0-9\- ]/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
  const tries = [words.join(' '), ...words.slice().sort((a, b) => b.length - a.length).slice(0, 3)];
  for (const q of tries) {
    if (!q || q.length < 3) continue;
    const d = await getJSON(`https://db.ygoprodeck.com/api/v7/cardinfo.php?fname=${encodeURIComponent(q)}`, {}, { allow404: true });
    if (d?.data?.length) {
      const scored = d.data.map((c) => ({ c, s: substringScore(norm(c.name), norm(ocr.top || ocr.all)) })).sort((a, b) => b.s - a.s);
      return { cards: scored.slice(0, 12).map((x) => ygoNormalize(x.c)), confident: scored[0].s > 0.85, score: scored[0].s * 3 };
    }
  }
  return { cards: [], confident: false, score: 0 };
}
