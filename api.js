// Free data sources, no API keys:
//   Pokémon  -> TCGdex (api.tcgdex.net)   TCGplayer USD + Cardmarket EUR prices, updated daily
//   Magic    -> Scryfall (api.scryfall.com) TCGplayer USD + Cardmarket EUR prices, updated daily
//   Yu-Gi-Oh -> YGOPRODeck (db.ygoprodeck.com)
//   FX rates -> Frankfurter (ECB), fallback open.er-api.com

export const GAMES = {
  pokemon: { label: 'Pokémon', short: 'PKMN' },
  mtg: { label: 'Magic', short: 'MTG' },
  ygo: { label: 'Yu-Gi-Oh!', short: 'YGO' },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch with timeout + retries, so a flaky network or a slow API doesn't break the app
export async function getJSON(url, opts = {}, { retries = 2, timeout = 15000, allow404 = false } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal, headers: { Accept: 'application/json', ...(opts.headers || {}) } });
      clearTimeout(t);
      if (res.ok) return await res.json();
      if ((res.status === 404 || res.status === 400) && allow404) return null;
      if (res.status === 429) { await sleep(1500 * (attempt + 1)); lastErr = new Error('Rate limited'); continue; }
      if (res.status >= 500) { lastErr = new Error('Server error ' + res.status); await sleep(800 * (attempt + 1)); continue; }
      throw new Error('HTTP ' + res.status);
    } catch (e) {
      clearTimeout(t);
      lastErr = e.name === 'AbortError' ? new Error('Request timed out') : e;
      if (attempt < retries) await sleep(800 * (attempt + 1));
    }
  }
  throw lastErr;
}

// run async fn over items with limited concurrency
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); } catch (e) { out[idx] = { error: e }; }
    }
  });
  await Promise.all(workers);
  return out;
}

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : null; };

// ---------------- Exchange rates ----------------
export async function fetchRates() {
  try {
    const d = await getJSON('https://api.frankfurter.dev/v1/latest?base=USD&symbols=CAD,EUR', {}, { retries: 1 });
    if (d?.rates?.CAD && d?.rates?.EUR) return { USD: d.rates.CAD, EUR: d.rates.CAD / d.rates.EUR, CAD: 1, at: Date.now(), src: 'ECB' };
  } catch {}
  const d = await getJSON('https://open.er-api.com/v6/latest/USD', {}, { retries: 1 });
  if (d?.rates?.CAD && d?.rates?.EUR) return { USD: d.rates.CAD, EUR: d.rates.CAD / d.rates.EUR, CAD: 1, at: Date.now(), src: 'ER-API' };
  throw new Error('No exchange rate available');
}

// ---------------- Pokémon (TCGdex) ----------------
const TCGDEX = 'https://api.tcgdex.net/v2/en';
const PKMN_LABELS = {
  normal: 'Normal', holofoil: 'Holofoil', 'reverse-holofoil': 'Reverse Holo',
  '1stEditionHolofoil': '1st Edition Holo', '1stEditionNormal': '1st Edition',
  unlimitedHolofoil: 'Unlimited Holo', unlimited: 'Unlimited',
};

export function pkmnNormalize(d) {
  const variants = [];
  const tp = d.pricing?.tcgplayer;
  if (tp) {
    for (const [k, v] of Object.entries(tp)) {
      if (!v || typeof v !== 'object') continue;
      const amount = num(v.marketPrice) ?? num(v.midPrice) ?? num(v.lowPrice);
      variants.push({ key: k, label: PKMN_LABELS[k] || k, amount, cur: 'USD', productId: v.productId });
    }
  }
  const cm = d.pricing?.cardmarket;
  if (!variants.some((v) => v.amount) && cm) {
    variants.length = 0;
    const n = num(cm.trend) ?? num(cm.avg);
    const h = num(cm['trend-holo']) ?? num(cm['avg-holo']);
    if (n) variants.push({ key: 'cm-normal', label: 'Normal', amount: n, cur: 'EUR' });
    if (h) variants.push({ key: 'cm-holo', label: 'Holo / Reverse', amount: h, cur: 'EUR' });
  }
  if (!variants.length) variants.push({ key: 'normal', label: 'Normal', amount: null, cur: 'USD' });
  variants.sort((a, b) => (b.amount || 0) - (a.amount || 0));
  const pid = variants.find((v) => v.productId)?.productId;
  return {
    game: 'pokemon', cardId: d.id, name: d.name,
    setName: d.set?.name || '', number: d.localId + (d.set?.cardCount?.official ? '/' + d.set.cardCount.official : ''),
    rarity: d.rarity || '',
    image: d.image ? d.image + '/low.webp' : '', imageLarge: d.image ? d.image + '/high.webp' : '',
    link: pid ? `https://www.tcgplayer.com/product/${pid}` : '',
    variants,
  };
}

export async function pkmnCard(id) {
  return pkmnNormalize(await getJSON(`${TCGDEX}/cards/${encodeURIComponent(id)}`));
}

// ---------------- Magic (Scryfall) ----------------
export function mtgNormalize(c) {
  const p = c.prices || {};
  const variants = [];
  if (num(p.usd)) variants.push({ key: 'usd', label: 'Normal', amount: num(p.usd), cur: 'USD' });
  if (num(p.usd_foil)) variants.push({ key: 'usd_foil', label: 'Foil', amount: num(p.usd_foil), cur: 'USD' });
  if (num(p.usd_etched)) variants.push({ key: 'usd_etched', label: 'Etched Foil', amount: num(p.usd_etched), cur: 'USD' });
  if (!variants.length) {
    if (num(p.eur)) variants.push({ key: 'eur', label: 'Normal', amount: num(p.eur), cur: 'EUR' });
    if (num(p.eur_foil)) variants.push({ key: 'eur_foil', label: 'Foil', amount: num(p.eur_foil), cur: 'EUR' });
  }
  if (!variants.length) variants.push({ key: 'usd', label: 'Normal', amount: null, cur: 'USD' });
  const iu = c.image_uris || c.card_faces?.[0]?.image_uris || {};
  return {
    game: 'mtg', cardId: c.id, name: c.name,
    setName: c.set_name || '', number: `${(c.set || '').toUpperCase()} #${c.collector_number}`,
    rarity: c.rarity ? c.rarity[0].toUpperCase() + c.rarity.slice(1) : '',
    image: iu.small || iu.normal || '', imageLarge: iu.normal || iu.large || iu.small || '',
    link: c.scryfall_uri || '',
    variants,
  };
}

// ---------------- Yu-Gi-Oh! (YGOPRODeck) ----------------
export function ygoNormalize(c) {
  const variants = [];
  const base = num(c.card_prices?.[0]?.tcgplayer_price);
  for (const s of c.card_sets || []) {
    variants.push({
      key: `${s.set_code}|${s.set_rarity}`,
      label: `${s.set_code} · ${s.set_rarity}`,
      setName: s.set_name,
      amount: num(s.set_price) ?? base, cur: 'USD',
    });
  }
  variants.unshift({ key: 'any', label: 'Cheapest printing', setName: 'Any set', amount: base, cur: 'USD' });
  const img = c.card_images?.[0] || {};
  return {
    game: 'ygo', cardId: String(c.id), name: c.name,
    setName: c.card_sets?.length ? `${c.card_sets.length} printings` : '', number: '',
    rarity: c.type || '',
    image: img.image_url_small || '', imageLarge: img.image_url || img.image_url_small || '',
    link: c.ygoprodeck_url || '',
    variants,
  };
}

// ---------------- Search (paged) ----------------
// Returns a searcher with .next() -> { cards, done }
export function createSearch(game, query) {
  const q = query.trim();
  const PAGE = 24;
  if (game === 'pokemon') {
    let list = null, pos = 0;
    return {
      async next() {
        if (!list) {
          const all = (await getJSON(`${TCGDEX}/cards?name=${encodeURIComponent(q)}`, {}, { allow404: true })) || [];
          // drop the digital TCG Pocket cards and image-less entries (usually promos/unreleased)
          list = all.filter((c) => c.image && !c.image.includes('/tcgp/'));
          const ql = q.toLowerCase();
          list.sort((a, b) => (b.name.toLowerCase() === ql) - (a.name.toLowerCase() === ql));
        }
        const slice = list.slice(pos, pos + PAGE);
        pos += PAGE;
        const cards = (await pool(slice, 6, (c) => pkmnCard(c.id))).filter((c) => c && !c.error);
        return { cards, done: pos >= list.length, total: list.length };
      },
    };
  }
  if (game === 'mtg') {
    let buf = [], url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released&dir=desc`, total = 0;
    return {
      async next() {
        while (buf.length < PAGE && url) {
          const d = await getJSON(url, {}, { allow404: true });
          if (!d) { url = null; break; }
          total = d.total_cards || total;
          buf.push(...(d.data || []).map(mtgNormalize));
          url = d.has_more ? d.next_page : null;
          if (url) await sleep(100); // Scryfall courtesy delay
        }
        const cards = buf.splice(0, PAGE);
        return { cards, done: !url && !buf.length, total };
      },
    };
  }
  // ygo
  let list = null, pos = 0;
  return {
    async next() {
      if (!list) {
        const d = await getJSON(`https://db.ygoprodeck.com/api/v7/cardinfo.php?fname=${encodeURIComponent(q)}`, {}, { allow404: true });
        list = (d?.data || []).map(ygoNormalize);
      }
      const cards = list.slice(pos, pos + PAGE);
      pos += PAGE;
      return { cards, done: pos >= list.length, total: list.length };
    },
  };
}

// ---------------- Price refresh for a collection ----------------
// holdings: [{game, cardId, variant}] -> Map(`${game}:${cardId}`) of normalized card
export async function refreshCards(holdings, onProgress = () => {}) {
  const result = new Map();
  const byGame = { pokemon: new Set(), mtg: new Set(), ygo: new Set() };
  holdings.forEach((h) => byGame[h.game]?.add(h.cardId));
  const total = byGame.pokemon.size + byGame.mtg.size + byGame.ygo.size;
  let done = 0;
  const tick = (n = 1) => { done += n; onProgress(done, total); };

  // Magic: batch 75 per request
  const mtgIds = [...byGame.mtg];
  for (let i = 0; i < mtgIds.length; i += 75) {
    const chunk = mtgIds.slice(i, i + 75);
    try {
      const d = await getJSON('https://api.scryfall.com/cards/collection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk.map((id) => ({ id })) }),
      });
      (d.data || []).forEach((c) => result.set('mtg:' + c.id, mtgNormalize(c)));
    } catch {}
    tick(chunk.length);
    await sleep(100);
  }

  // Yu-Gi-Oh: batch by id list
  const ygoIds = [...byGame.ygo];
  for (let i = 0; i < ygoIds.length; i += 40) {
    const chunk = ygoIds.slice(i, i + 40);
    try {
      const d = await getJSON(`https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${chunk.join(',')}`);
      (d.data || []).forEach((c) => result.set('ygo:' + c.id, ygoNormalize(c)));
    } catch {}
    tick(chunk.length);
  }

  // Pokémon: one request per card, 6 at a time
  await pool([...byGame.pokemon], 6, async (id) => {
    try { result.set('pokemon:' + id, await pkmnCard(id)); } finally { tick(); }
  });

  return { result, total };
}
