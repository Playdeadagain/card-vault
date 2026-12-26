import { GAMES, createSearch, refreshCards, fetchRates, mtgNormalize, ygoNormalize } from './api.js';
import { store, getOCR, readCard, readAll, startCamera, stopCamera, cameraOn, grabGuide, cardFromFile, thumbJPEG } from './scan.js';
import { identifyPokemon, identifyMtg, identifyYgo, loadPokemonIndex, loadMtgNames } from './match.js';
import { pkmnCard } from './api.js';

const VERSION = '1.3.0';
const KEY = 'cardvault:v1';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD local

// ---------------- State ----------------
const DEFAULT = {
  holdings: [], history: [], flips: [],
  rates: { USD: 1.40, EUR: 1.55, CAD: 1, at: 0, src: 'default' },
  lastRefresh: 0, autoRefresh: true, prevTotal: null,
};
let S = load();
function load() {
  try { return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULT }; }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch { toast('Storage full — export a backup'); }
}
// ask iOS not to evict our data
navigator.storage?.persist?.().catch(() => {});

// ---------------- Money ----------------
const fmt = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
const fmtShort = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
const money = (n) => (n == null || !Number.isFinite(n) ? '—' : fmt.format(n));
const toCAD = (amount, cur) => (amount == null ? null : amount * (S.rates[cur] || 1));
const signed = (n) => (n >= 0 ? '+' : '−') + fmt.format(Math.abs(n));

// value per unit in CAD for a holding (manual value wins)
const unitValue = (h) => (h.manualCAD != null ? h.manualCAD : toCAD(h.amount, h.cur));
const holdingValue = (h) => (unitValue(h) || 0) * h.qty;
function totals() {
  let value = 0, cost = 0, costedValue = 0, cards = 0;
  for (const h of S.holdings) {
    const v = holdingValue(h);
    value += v; cards += h.qty;
    if (h.costCAD != null) { cost += h.costCAD * h.qty; costedValue += v; }
  }
  return { value, cost, costedValue, cards, unique: S.holdings.length };
}

// ---------------- Toast ----------------
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------- Tabs ----------------
const TITLES = { portfolio: 'Portfolio', search: 'Add cards', settings: 'Settings', scan: 'Scan', flips: 'Flips' };
function goto(tab) {
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + tab));
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('#title').textContent = TITLES[tab];
  window.scrollTo(0, 0);
  if (tab === 'search' && !$('#results').children.length) setTimeout(() => $('#searchInput').focus(), 50);
  if (tab === 'settings') renderSettings();
  if (tab === 'flips') renderFlips();
  if (tab === 'scan') enterScan(); else leaveScan();
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => goto(b.dataset.tab)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]'); if (g) goto(g.dataset.goto);
  const d = e.target.closest('[data-dismiss]');
  if (d) { $('#' + d.dataset.dismiss).classList.add('hidden'); localStorage.setItem('cardvault:tipDismissed', '1'); }
});

// ---------------- Portfolio ----------------
let gameFilter = 'all', sortBy = 'value', range = 30;
$('#gameFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  gameFilter = b.dataset.g; $$('#gameFilter button').forEach((x) => x.classList.toggle('on', x === b)); renderHoldings();
});
$('#sortSel').addEventListener('change', (e) => { sortBy = e.target.value; renderHoldings(); });
$('#ranges').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  range = +b.dataset.r; $$('#ranges button').forEach((x) => x.classList.toggle('on', x === b)); renderChart();
});

function recordHistory() {
  const v = +totals().value.toFixed(2);
  const d = today();
  const last = S.history[S.history.length - 1];
  if (last && last.d === d) last.v = v; else S.history.push({ d, v });
  if (S.history.length > 2000) S.history = S.history.slice(-2000);
}

function renderPortfolio() {
  const t = totals();
  $('#totalValue').textContent = money(t.value);
  const ch = $('#totalChange');
  if (t.cost > 0) {
    const g = t.costedValue - t.cost, pct = (g / t.cost) * 100;
    ch.className = 'hero-change ' + (g >= 0 ? 'up' : 'down');
    ch.textContent = `${signed(g)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%) all-time`;
  } else if (S.history.length > 1) {
    const prev = S.history[S.history.length - 2].v, g = t.value - prev;
    ch.className = 'hero-change ' + (g >= 0 ? 'up' : 'down');
    ch.textContent = `${signed(g)} since ${S.history[S.history.length - 2].d}`;
  } else { ch.textContent = ''; }
  $('#updatedAt').textContent = S.lastRefresh ? `Prices updated ${ago(S.lastRefresh)} · 1 USD = ${S.rates.USD.toFixed(4)} CAD` : '';
  $('#statCards').textContent = t.cards;
  $('#statUnique').textContent = t.unique;
  $('#statCost').textContent = t.cost ? fmtShort.format(t.cost) : '—';
  renderChart(); renderHoldings();
}

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function renderChart() {
  const svg = $('#chart');
  let pts = S.history;
  if (range) { const cutoff = new Date(Date.now() - range * 864e5).toLocaleDateString('en-CA'); pts = pts.filter((p) => p.d >= cutoff); }
  $('#chartEmpty').classList.toggle('hidden', pts.length >= 2);
  if (pts.length < 2) { svg.innerHTML = ''; return; }
  const W = 340, H = 120, P = 6;
  const vs = pts.map((p) => p.v), min = Math.min(...vs), max = Math.max(...vs), span = max - min || 1;
  const xy = pts.map((p, i) => [P + (i / (pts.length - 1)) * (W - 2 * P), H - P - ((p.v - min) / span) * (H - 2 * P)]);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const up = vs[vs.length - 1] >= vs[0];
  const col = up ? '#22c55e' : '#f05252';
  svg.innerHTML = `<defs><linearGradient id="gf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <path d="${line}L${W - P},${H}L${P},${H}Z" fill="url(#gf)"/>
    <path d="${line}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
}

function renderHoldings() {
  let list = S.holdings.filter((h) => gameFilter === 'all' || h.game === gameFilter);
  const gain = (h) => (h.costCAD != null ? holdingValue(h) - h.costCAD * h.qty : -Infinity);
  const sorters = {
    value: (a, b) => holdingValue(b) - holdingValue(a),
    gain: (a, b) => gain(b) - gain(a),
    name: (a, b) => a.name.localeCompare(b.name),
    recent: (a, b) => b.addedAt - a.addedAt,
  };
  list.sort(sorters[sortBy]);
  $('#emptyPortfolio').classList.toggle('hidden', S.holdings.length > 0);
  $('#holdings').innerHTML = list.map((h) => {
    const v = holdingValue(h);
    let g = '';
    if (h.costCAD != null) { const d = v - h.costCAD * h.qty; g = `<div class="g ${d >= 0 ? 'up' : 'down'}">${signed(d)}</div>`; }
    const extras = [h.variantLabel, h.condition, h.grade].filter(Boolean).join(' · ');
    return `<button class="hold" data-uid="${h.uid}">
      ${h.image ? `<img loading="lazy" src="${esc(h.image)}" alt="">` : '<div class="thumb-ph"></div>'}
      <div class="mid">
        <div class="name">${esc(h.name)}</div>
        <div class="meta"><span class="badge">${GAMES[h.game].short}</span>${esc(h.setName)}${h.number ? ' · ' + esc(h.number) : ''}</div>
        <div class="meta">${esc(extras)}</div>
      </div>
      <div class="right">
        <div class="val">${money(v)}</div>
        <div class="meta">${h.qty} × ${money(unitValue(h))}</div>
        ${g}
      </div>
    </button>`;
  }).join('');
}
$('#holdings').addEventListener('click', (e) => {
  const b = e.target.closest('.hold'); if (!b) return;
  const h = S.holdings.find((x) => x.uid === b.dataset.uid); if (h) openHolding(h);
});

// ---------------- Refresh ----------------
let refreshing = false;
async function refreshAll({ silent = false } = {}) {
  if (refreshing) return;
  refreshing = true;
  $('#refreshBtn').classList.add('spin');
  const bar = $('#progress');
  try {
    try { S.rates = await fetchRates(); } catch { if (!silent) toast('Could not get exchange rate — using last known'); }
    if (S.holdings.length) {
      bar.classList.remove('hidden');
      const { result } = await refreshCards(S.holdings, (d, t) => { bar.firstElementChild.style.width = (100 * d / t) + '%'; });
      let ok = 0, fail = 0;
      for (const h of S.holdings) {
        const c = result.get(`${h.game}:${h.cardId}`);
        const v = c?.variants.find((x) => x.key === h.variant);
        if (v && v.amount != null) { h.amount = v.amount; h.cur = v.cur; h.updatedAt = Date.now(); ok++; }
        else fail++;
        if (c?.image && !h.image) h.image = c.image;
      }
      if (!silent || fail) toast(fail ? `Updated ${ok} · ${fail} kept last price` : `Updated ${ok} card${ok === 1 ? '' : 's'}`);
    }
    S.lastRefresh = Date.now();
    recordHistory(); save();
  } catch (e) {
    toast('Refresh failed: ' + e.message);
  } finally {
    refreshing = false;
    $('#refreshBtn').classList.remove('spin');
    bar.classList.add('hidden'); bar.firstElementChild.style.width = '0';
    renderPortfolio();
  }
}
$('#refreshBtn').addEventListener('click', () => refreshAll());
$('#refreshNow').addEventListener('click', () => { goto('portfolio'); refreshAll(); });

// ---------------- Search ----------------
let searchGame = 'pokemon', searcher = null, searchToken = 0, resultCards = [];
const HINTS = {
  pokemon: 'Search by Pokémon or trainer name, e.g. <code>Charizard ex</code>',
  mtg: 'Scryfall syntax works too, e.g. <code>bolt set:2xm</code> or <code>sol ring</code>',
  ygo: 'Search by card name, e.g. <code>Blue-Eyes</code>',
};
$('#searchGame').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  searchGame = b.dataset.g; $$('#searchGame button').forEach((x) => x.classList.toggle('on', x === b));
  $('#searchHint').innerHTML = HINTS[searchGame];
  if ($('#searchInput').value.trim()) runSearch();
});
$('#searchHint').innerHTML = HINTS[searchGame];
$('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); $('#searchInput').blur(); runSearch(); });
$('#moreBtn').addEventListener('click', () => loadMore());

async function runSearch() {
  const q = $('#searchInput').value.trim();
  if (q.length < 2) { toast('Type at least 2 letters'); return; }
  searcher = createSearch(searchGame, q);
  resultCards = [];
  $('#results').innerHTML = '';
  await loadMore(++searchToken);
}
async function loadMore(token = searchToken) {
  const st = $('#searchStatus'), more = $('#moreBtn');
  more.classList.add('hidden');
  st.textContent = 'Searching…';
  try {
    const { cards, done, total } = await searcher.next();
    if (token !== searchToken) return; // a newer search started
    const start = resultCards.length;
    resultCards.push(...cards);
    $('#results').insertAdjacentHTML('beforeend', cards.map((c, i) => tile(c, start + i)).join(''));
    st.textContent = resultCards.length ? (done ? `${resultCards.length} result${resultCards.length === 1 ? '' : 's'}` : `Showing ${resultCards.length} of ${total || 'many'}`) : 'No cards found. Check the spelling or try a shorter name.';
    more.classList.toggle('hidden', done);
  } catch (e) {
    if (token !== searchToken) return;
    st.innerHTML = `Couldn't reach the price source (${esc(e.message)}). <button class="btn ghost" id="retryBtn">Retry</button>`;
    $('#retryBtn').onclick = () => loadMore(token);
  }
}
// the standard printing (normal, else holo) is shown by default; special versions are one tap away
const STD = ['normal', 'holofoil', 'usd', 'any', 'cm-normal', 'unlimitedHolofoil', '1stEditionHolofoil'];
function bestVariant(c) {
  for (const k of STD) { const v = c.variants.find((x) => x.key === k && x.amount != null); if (v) return v; }
  return c.variants.find((v) => v.amount != null) || c.variants[0];
}
function tile(c, i) {
  const v = bestVariant(c);
  const owned = S.holdings.filter((h) => h.game === c.game && h.cardId === c.cardId).reduce((a, h) => a + h.qty, 0);
  return `<button class="tile" data-i="${i}">
    <div class="img">${c.image ? `<img loading="lazy" src="${esc(c.image)}" alt="">` : ''}</div>
    <div class="tn">${esc(c.name)}</div>
    <div class="ts">${esc(c.setName)}${c.number ? ' · ' + esc(c.number) : ''}</div>
    <div class="tp">${money(toCAD(v.amount, v.cur))}</div>
    ${owned ? `<div class="owned">${owned} owned</div>` : ''}
  </button>`;
}
$('#results').addEventListener('click', (e) => {
  const b = e.target.closest('.tile'); if (!b) return;
  openCard(resultCards[+b.dataset.i]);
});

// ---------------- Card sheet ----------------
const CONDITIONS = ['Near Mint', 'Lightly Played', 'Moderately Played', 'Heavily Played', 'Damaged'];
function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').classList.remove('hidden'); $('#sheetBackdrop').classList.remove('hidden');
  $('#sheet').scrollTop = 0;
  document.body.style.overflow = 'hidden';
}
function closeSheet() {
  $('#sheet').classList.add('hidden'); $('#sheetBackdrop').classList.add('hidden');
  $('#sheetBody').innerHTML = '';
  const cb = sheetOnClose; sheetOnClose = null; cb?.();
  document.body.style.overflow = '';
}
$('#sheetBackdrop').addEventListener('click', closeSheet);
// swipe down on grabber/top area to close
(() => {
  let y0 = null;
  $('#sheet').addEventListener('touchstart', (e) => { if ($('#sheet').scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  $('#sheet').addEventListener('touchmove', (e) => { if (y0 != null && e.touches[0].clientY - y0 > 110) { y0 = null; closeSheet(); } }, { passive: true });
  $('#sheet').addEventListener('touchend', () => { y0 = null; }, { passive: true });
})();

// card: normalized card from search; h: existing holding (edit mode)
function cardForm(card, h) {
  const editing = !!h;
  const variants = card.variants;
  const sel = h ? h.variant : bestVariant(card).key;
  const vOpts = variants.map((v) => `<option value="${esc(v.key)}" ${v.key === sel ? 'selected' : ''}>${esc(v.label)}${card.game === 'ygo' && v.setName ? ' — ' + esc(v.setName) : ''} · ${money(toCAD(v.amount, v.cur))}</option>`).join('');
  const graded = h?.grade ? true : false;
  return `
    <div class="sheet-top">
      ${card.imageLarge || card.image ? `<img src="${esc(card.imageLarge || card.image)}" alt="">` : ''}
      <div class="info">
        <div class="sub"><span class="badge">${GAMES[card.game].short}</span>${esc(card.rarity)}</div>
        <h2>${esc(card.name)}</h2>
        <div class="sub">${esc(card.setName)}${card.number ? ' · ' + esc(card.number) : ''}</div>
        <div class="big-price" id="fPrice"></div>
        <div class="src" id="fSrc"></div>
        ${card.link ? `<a class="ext-link" href="${esc(card.link)}" target="_blank" rel="noopener">View listing ↗</a>` : ''}
      </div>
    </div>
    <div class="field"><label>Version / printing</label><select id="fVariant">${vOpts}</select></div>
    <div class="two">
      <div class="field"><label>Quantity</label>
        <div class="stepper"><button type="button" data-step="-1">−</button><input id="fQty" type="number" inputmode="numeric" min="1" value="${h?.qty || 1}"><button type="button" data-step="1">+</button></div>
      </div>
      <div class="field"><label>Condition</label><select id="fCond">${CONDITIONS.map((c) => `<option ${c === (h?.condition || 'Near Mint') ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    </div>
    <div class="field"><label>Price paid per card (CAD, optional)</label><input id="fCost" type="number" inputmode="decimal" step="0.01" min="0" placeholder="e.g. 12.50" value="${h?.costCAD ?? ''}"></div>
    <label class="row-toggle field"><span>Graded card / set my own value</span><input type="checkbox" id="fGraded" ${graded || h?.manualCAD != null ? 'checked' : ''}></label>
    <div id="gradedBox" class="${graded || h?.manualCAD != null ? '' : 'hidden'}">
      <div class="two">
        <div class="field"><label>Grade (optional)</label><input id="fGrade" type="text" placeholder="e.g. PSA 10" value="${esc(h?.grade || '')}"></div>
        <div class="field"><label>My value per card (CAD)</label><input id="fManual" type="number" inputmode="decimal" step="0.01" min="0" placeholder="market" value="${h?.manualCAD ?? ''}"></div>
      </div>
    </div>
    <div class="actions">
      ${editing ? '<button class="btn danger" id="fDelete">Remove</button>' : ''}
      <button class="btn primary" id="fSave">${editing ? 'Save' : 'Add to collection'}</button>
    </div>
    <button class="btn go wide" id="fFlip">💸 Check flip profit / create listing</button>`;
}

function wireForm(card, h) {
  const updatePrice = () => {
    const v = card.variants.find((x) => x.key === $('#fVariant').value);
    const manual = $('#fGraded').checked && $('#fManual').value !== '' ? +$('#fManual').value : null;
    $('#fPrice').textContent = money(manual ?? toCAD(v?.amount, v?.cur));
    $('#fSrc').textContent = manual != null ? 'Your value' : v?.amount != null
      ? `Market ${v.cur === 'USD' ? 'US$' : '€'}${v.amount.toFixed(2)} · ${card.game === 'pokemon' && v.cur === 'USD' ? 'TCGplayer' : v.cur === 'EUR' ? 'Cardmarket' : 'TCGplayer'}`
      : 'No market price available — set your own value below';
  };
  updatePrice();
  $('#fVariant').addEventListener('change', updatePrice);
  $('#fManual').addEventListener('input', updatePrice);
  $('#fGraded').addEventListener('change', () => { $('#gradedBox').classList.toggle('hidden', !$('#fGraded').checked); updatePrice(); });
  $$('[data-step]').forEach((b) => b.addEventListener('click', () => { const q = $('#fQty'); q.value = Math.max(1, (+q.value || 1) + +b.dataset.step); }));
  $('#fSave').addEventListener('click', () => {
    const v = card.variants.find((x) => x.key === $('#fVariant').value);
    const qty = Math.max(1, Math.floor(+$('#fQty').value || 1));
    const cost = $('#fCost').value === '' ? null : Math.max(0, +$('#fCost').value);
    const graded = $('#fGraded').checked;
    const manual = graded && $('#fManual').value !== '' ? Math.max(0, +$('#fManual').value) : null;
    const grade = graded ? $('#fGrade').value.trim() : '';
    const fields = {
      variant: v.key, variantLabel: card.game === 'ygo' ? v.label : v.label,
      setName: card.game === 'ygo' ? (v.key === 'any' ? 'Any printing' : v.setName) : card.setName,
      amount: v.amount, cur: v.cur, qty, condition: $('#fCond').value, costCAD: cost, manualCAD: manual, grade,
    };
    if (h) {
      Object.assign(h, fields);
      toast('Saved');
    } else {
      // merge with identical existing holding
      const same = S.holdings.find((x) => x.game === card.game && x.cardId === card.cardId && x.variant === v.key
        && x.condition === fields.condition && (x.grade || '') === grade && x.manualCAD == null && manual == null);
      if (same) {
        if (cost != null || same.costCAD != null) {
          same.costCAD = ((same.costCAD ?? 0) * same.qty + (cost ?? 0) * qty) / (same.qty + qty);
        }
        same.qty += qty;
      } else {
        S.holdings.push({
          uid: uid(), game: card.game, cardId: card.cardId, name: card.name, number: card.number,
          rarity: card.rarity, image: card.image, imageLarge: card.imageLarge, link: card.link,
          addedAt: Date.now(), updatedAt: Date.now(), ...fields,
        });
      }
      toast(`Added ${qty} × ${card.name}`);
    }
    recordHistory(); save(); closeSheet(); renderPortfolio();
    // refresh "owned" badges in search results
    $$('#results .tile').forEach((t) => { const i = +t.dataset.i; t.outerHTML = tile(resultCards[i], i); });
  });
  $('#fFlip').addEventListener('click', () => {
    const v = card.variants.find((x) => x.key === $('#fVariant').value);
    openFlip({ cards: [card], confident: true, variantKey: v?.key, condition: $('#fCond').value, paid: h?.costCAD ?? null });
  });
  $('#fDelete')?.addEventListener('click', () => {
    if (!confirm(`Remove ${h.name} from your collection?`)) return;
    S.holdings = S.holdings.filter((x) => x.uid !== h.uid);
    recordHistory(); save(); closeSheet(); renderPortfolio(); toast('Removed');
  });
}

function openCard(card) { openSheet(cardForm(card, null)); wireForm(card, null); }
function openHolding(h) {
  // build a card object from the stored holding; variant list is just the stored one until fresh data loads
  const card = {
    game: h.game, cardId: h.cardId, name: h.name, setName: h.setName, number: h.number, rarity: h.rarity,
    image: h.image, imageLarge: h.imageLarge, link: h.link,
    variants: [{ key: h.variant, label: h.variantLabel, setName: h.setName, amount: h.amount, cur: h.cur }],
  };
  openSheet(cardForm(card, h)); wireForm(card, h);
}

// ---------------- Settings ----------------
function renderSettings() {
  const r = S.rates;
  $('#rateInfo').textContent = `1 USD = ${r.USD.toFixed(4)} CAD · 1 EUR = ${r.EUR.toFixed(4)} CAD` + (r.at ? ` · updated ${ago(r.at)} (${r.src})` : ' · not yet fetched');
  $('#autoRefresh').checked = S.autoRefresh;
  $('#versionInfo').textContent = `Card Vault v${VERSION} · ${S.holdings.length} entries stored on this device`;
}
$('#autoRefresh').addEventListener('change', (e) => { S.autoRefresh = e.target.checked; save(); });

$('#exportBtn').addEventListener('click', async () => {
  const data = JSON.stringify({ app: 'card-vault', version: VERSION, exportedAt: new Date().toISOString(), ...S }, null, 1);
  const name = `card-vault-backup-${today()}.json`;
  const file = new File([data], name, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Card Vault backup' }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.holdings)) throw new Error('Not a Card Vault backup');
    if (!confirm(`Replace your current collection with this backup (${d.holdings.length} entries)?`)) return;
    S = { ...DEFAULT, holdings: d.holdings, history: d.history || [], flips: d.flips || [], rates: d.rates || DEFAULT.rates, lastRefresh: d.lastRefresh || 0, autoRefresh: d.autoRefresh ?? true };
    save(); renderPortfolio(); renderSettings(); toast('Backup restored');
  } catch (err) { toast('Import failed: ' + err.message); }
  e.target.value = '';
});
$('#wipeBtn').addEventListener('click', () => {
  if (!confirm('Delete your entire collection and history from this phone? Export a backup first if unsure.')) return;
  S = { ...DEFAULT }; save(); renderPortfolio(); renderSettings(); toast('All data deleted');
});

// ---------------- Scan (camera → read card → identify) ----------------
let scanGame = 'pokemon', scanning = false, sheetOnClose = null;
const SCAN_TIP = 'Tip: good light, card flat, name and number readable.';
$('#scanGame').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  scanGame = b.dataset.g; $$('#scanGame button').forEach((x) => x.classList.toggle('on', x === b));
  resetScanView();
  if (isLive()) startLive(); else { stopLive(); setLiveUI(false); prepareScanner(); }
});
let readyFor = {};
async function prepareScanner() {
  const st = $('#scanStatus');
  if (readyFor[scanGame]) return;
  st.textContent = 'Getting the scanner ready (first time takes a moment)…';
  try {
    await Promise.all([
      getOCR(),
      scanGame === 'pokemon' ? loadPokemonIndex(store) : scanGame === 'mtg' ? loadMtgNames(store) : null,
    ]);
    readyFor[scanGame] = true;
    st.textContent = SCAN_TIP;
  } catch (e) {
    st.textContent = 'Scanner needs internet the first time. ' + e.message;
  }
}
async function enterScan() {
  if (isLive()) startLive(); else { setLiveUI(false); prepareScanner(); }
  if (cameraOn()) return;
  try {
    await startCamera($('#camVideo'));
    $('#camOff').classList.add('hidden');
  } catch (e) {
    $('#camOffMsg').textContent = e.name === 'NotAllowedError'
      ? 'Camera permission was blocked. Allow it in Settings → Safari → Camera, or use a photo instead.'
      : 'Camera is off. ' + (e.message || '');
    $('#camOff').classList.remove('hidden');
  }
}
function leaveScan() { stopLive(); if (cameraOn()) stopCamera($('#camVideo')); resetScanView(); }
$('#camStart').addEventListener('click', () => enterScan());
function resetScanView() {
  const mp = $('#marketPill'); mp.classList.remove('on-card'); mp.style.left = mp.style.top = mp.style.right = mp.style.transform = '';
  $('#camFreeze').classList.add('hidden');
  $('#guide').classList.remove('found', 'busy');
  $('#marketPill').classList.add('hidden');
  $('#camMsg').textContent = 'Hold one card inside the frame';
  $('#shutter').disabled = false;
  if (isLive()) { setPaused(false); setLiveUI(true); }
}
function freezeWith(canvas) {
  const f = $('#camFreeze'); f.width = canvas.width; f.height = canvas.height;
  f.getContext('2d').drawImage(canvas, 0, 0); f.classList.remove('hidden');
}
$('#shutter').addEventListener('click', () => {
  if (scanning) return;
  if (!cameraOn()) { enterScan(); return; }
  if (isLive()) { setPaused(!L.paused); return; }
  try {
    const { frame, card } = grabGuide($('#camVideo'), $('#cam'), $('#guide'));
    freezeWith(frame);
    runScan(card, false, frame);
  } catch (e) { toast(e.message); }
});
$('#photoInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || scanning) return;
  try {
    if (isLive()) { $('#scanStatus').textContent = 'Looking at your photo…'; if (await livePhoto(f)) { $('#scanStatus').textContent = 'Tap a card for details.'; return; } }
    const card = await cardFromFile(f); freezeWith(card); runScan(card, true); // read the text instead
  } catch (err) { toast('Could not open that photo'); resetScanView(); }
});
$('#typeBtn').addEventListener('click', () => { $(`#searchGame [data-g=${scanGame}]`).click(); goto('search'); });

async function identify(game, ocr) {
  if (game === 'pokemon') return identifyPokemon(store, ocr);
  if (game === 'mtg') return identifyMtg(store, ocr, mtgNormalize);
  return identifyYgo(ocr, ygoNormalize);
}
async function runScan(card, fromPhoto, frame = null) {
  scanning = true;
  $('#shutter').disabled = true;
  $('#guide').classList.add('busy');
  const st = $('#scanStatus'), game = scanGame;
  try {
    st.textContent = 'Reading card…'; $('#camMsg').textContent = 'Reading…';
    await prepareScanner();
    let ocr = await readCard(card, game, { full: fromPhoto });
    st.textContent = 'Finding the card…';
    let res = await identify(game, ocr);
    if (!res.confident && frame) { // not sure: read everything the camera sees (card may not be lined up)
      st.textContent = 'Looking closer…';
      const all = await readAll(frame);
      const res2 = await identify(game, { top: '', bottom: '', mid: '', all });
      if (res2.cards.length && (res2.confident || !res.cards.length)) res = res2;
      else if (res2.cards.length) { // merge: stronger reading first, drop duplicates
        const [a, b] = (res2.score || 0) > (res.score || 0) ? [res2, res] : [res, res2];
        const seen = new Set(a.cards.map((c) => c.cardId));
        res = { ...a, cards: [...a.cards, ...b.cards.filter((c) => !seen.has(c.cardId))].slice(0, 12) };
      }
    }
    $('#guide').classList.remove('busy');
    if (!res.cards.length) {
      st.textContent = "Couldn't read that card. More light, hold it closer, or tap 🔍 to type the name.";
      setTimeout(resetScanView, 1400);
      return;
    }
    $('#guide').classList.add('found');
    navigator.vibrate?.(30);
    st.textContent = res.confident ? 'Found it.' : 'Best guesses below. Tap the right card.';
    sheetOnClose = () => { resetScanView(); $('#scanStatus').textContent = SCAN_TIP; };
    openFlip({ ...res, photo: thumbJPEG(card), showPill: true });
  } catch (e) {
    $('#guide').classList.remove('busy');
    st.textContent = 'Scan failed: ' + e.message;
    setTimeout(resetScanView, 1400);
  } finally {
    scanning = false;
  }
}

// ---------------- Flip check sheet ----------------
let F = null; // current flip context
function openFlip(opts) {
  F = { idx: 0, condition: 'Near Mint', paid: null, ...opts };
  renderFlip();
}
function flipVariant() {
  const card = F.cards[F.idx];
  return card.variants.find((v) => v.key === F.variantKey) || bestVariant(card);
}
const srcName = (card, v) => (v.amount == null ? 'No market data' : v.cur === 'EUR' ? 'Cardmarket' : card.game === 'ygo' ? 'TCGplayer (YGOPRODeck)' : 'TCGplayer');
function renderFlip() {
  const card = F.cards[F.idx], v = flipVariant();
  const market = toCAD(v.amount, v.cur);
  const cands = F.cards.length > 1 ? `
    <div class="cands-label">${F.confident ? 'Other possible matches' : 'Not 100% sure. Tap the right card:'}</div>
    <div class="cands">${F.cards.map((c, i) => { const bv = bestVariant(c); return `<button data-ci="${i}" class="${i === F.idx ? 'on' : ''}"><img src="${esc(c.image)}" alt=""><b>${money(toCAD(bv.amount, bv.cur))}</b>${esc(c.game === 'pokemon' ? c.number : c.setName).slice(0, 18)}</button>`; }).join('')}</div>` : '';
  const vSel = card.variants.length > 1
    ? `<select id="flVar">${card.variants.map((x) => `<option value="${esc(x.key)}" ${x.key === v.key ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`
    : `<b>${esc(v.label)}</b>`;
  openSheet(`${cands}
    <div class="flip-card">
      <div class="flip-head">
        ${card.image ? `<img src="${esc(card.image)}" alt="">` : ''}
        <div><h2>${esc(card.name)} ${esc(card.game === 'pokemon' ? card.number : '')}</h2>
        <div class="sub">${esc(card.game === 'ygo' && v.setName ? v.setName : card.setName)}${card.rarity ? ', ' + esc(card.rarity.toLowerCase()) : ''}</div></div>
      </div>
      <div class="flip-rows">
        <div class="flip-row"><span>Card</span><b>${esc(card.number || card.name)}</b></div>
        <div class="flip-row"><span>Version</span>${vSel}</div>
        <div class="flip-row"><span>Condition</span><select id="flCond">${CONDITIONS.map((c) => `<option ${c === F.condition ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
        <div class="flip-row"><span>Price source</span><b>${srcName(card, v)}</b></div>
        <div class="flip-row"><span>Card price (asking)</span><span class="money-in">$<input id="flPaid" type="number" inputmode="decimal" step="0.01" min="0" placeholder="0.00" value="${F.paid ?? ''}"></span></div>
        <div class="flip-row"><span>Market price</span><b>${money(market)}</b></div>
        <div class="flip-row profit"><span>Your profit</span><b id="flProfit"></b></div>
      </div>
    </div>
    <div class="actions">
      <button class="btn" id="flAdd">Add to collection</button>
      <button class="btn sell" id="flList">List it →</button>
    </div>`);
  const upd = () => {
    const paid = $('#flPaid').value === '' ? null : +$('#flPaid').value;
    F.paid = paid;
    const p = $('#flProfit');
    if (paid == null || market == null) { p.textContent = market == null ? '—' : 'Enter the asking price'; p.className = 'prompt'; }
    else { const d = market - paid; p.textContent = `${signed(d)}${paid > 0 ? ` (${d >= 0 ? '+' : ''}${((d / paid) * 100).toFixed(0)}%)` : ''}`; p.className = d >= 0 ? 'pos' : 'neg'; }
  };
  upd();
  if (F.showPill && $('#view-scan').classList.contains('active')) {
    $('#marketPillVal').textContent = money(market);
    $('#marketPill').classList.toggle('hidden', market == null);
  }
  $('#flPaid').addEventListener('input', upd);
  $('#flCond').addEventListener('change', (e) => { F.condition = e.target.value; });
  $('#flVar')?.addEventListener('change', (e) => { F.variantKey = e.target.value; renderFlip(); });
  $$('.cands button').forEach((b) => b.addEventListener('click', () => { F.idx = +b.dataset.ci; F.variantKey = null; renderFlip(); }));
  $('#flAdd').addEventListener('click', () => {
    const card = F.cards[F.idx], v = flipVariant();
    S.holdings.push({
      uid: uid(), game: card.game, cardId: card.cardId, name: card.name, number: card.number,
      rarity: card.rarity, image: card.image, imageLarge: card.imageLarge, link: card.link,
      addedAt: Date.now(), updatedAt: Date.now(),
      variant: v.key, variantLabel: v.label, setName: card.game === 'ygo' ? (v.key === 'any' ? 'Any printing' : v.setName) : card.setName,
      amount: v.amount, cur: v.cur, qty: 1, condition: F.condition, costCAD: F.paid, manualCAD: null, grade: '',
    });
    recordHistory(); save(); renderPortfolio();
    toast(`Added ${card.name} to your collection`);
    closeSheet();
  });
  $('#flList').addEventListener('click', () => openListing());
}

// ---------------- Listing (auto-filled) ----------------
function openListing() {
  const card = F.cards[F.idx], v = flipVariant();
  const market = toCAD(v.amount, v.cur);
  const setName = card.game === 'ygo' && v.setName ? v.setName : card.setName;
  const title = `${card.name} ${card.game === 'mtg' ? '' : card.number}`.trim() + (card.game === 'mtg' ? ` (${card.number})` : '');
  const bits = [setName, card.rarity && card.rarity.toLowerCase(), v.label && !/^normal$/i.test(v.label) ? v.label.toLowerCase() : '', F.condition.toLowerCase()].filter(Boolean);
  const headline = bits.join(', ').replace(/^([^,]+), /, '$1 ');
  const photos = [F.photo, card.imageLarge || card.image].filter(Boolean);
  openSheet(`
    <div class="flip-card">
      <div class="listing-top"><h2>Your listing</h2><span class="ai-chip">Filled in automatically</span></div>
      <div class="fill-bar"><div id="fillBar"></div></div>
      <div class="lfield"><label>Title</label><div class="lbox"><input id="lsTitle" value="${esc(title)}"><span class="ok">✓</span></div></div>
      <div class="lfield"><label>Headline</label><div class="lbox"><textarea id="lsHead" rows="2">${esc(headline)}</textarea><span class="ok">✓</span></div></div>
      <div class="two">
        <div class="lfield"><label>Price (CAD)</label><div class="lbox"><input id="lsPrice" type="number" inputmode="decimal" step="0.01" value="${market != null ? market.toFixed(2) : ''}"><span class="ok">✓</span></div></div>
        <div class="lfield"><label>You paid</label><div class="lbox"><input id="lsPaid" type="number" inputmode="decimal" step="0.01" value="${F.paid ?? ''}" placeholder="0.00"><span class="ok">✓</span></div></div>
      </div>
      <div class="lfield"><label>Shipping</label><div class="lbox"><select id="lsShip"><option>Tracked shipping</option><option>Lettermail (untracked)</option><option>Local pickup</option></select><span class="ok">✓</span></div></div>
      <div class="lfield"><label>Photos</label><div class="photos">${photos.map((p) => `<img src="${esc(p)}" alt="">`).join('')}</div></div>
    </div>
    <div class="actions">
      <button class="btn" id="lsShare">Share / copy</button>
      <button class="btn go" id="lsSave">Save listing</button>
    </div>`);
  // fill-in animation like the reference
  const boxes = $$('.lbox');
  boxes.forEach((b, i) => setTimeout(() => { b.classList.add('done'); $('#fillBar') && ($('#fillBar').style.width = ((i + 1) / boxes.length) * 100 + '%'); }, 180 + i * 220));
  const collect = () => ({
    uid: uid(), game: card.game, cardId: card.cardId, name: card.name, number: card.number, setName, rarity: card.rarity,
    image: card.image, variant: v.key, variantLabel: v.label, amount: v.amount, cur: v.cur, condition: F.condition,
    title: $('#lsTitle').value.trim(), headline: $('#lsHead').value.trim(),
    listPrice: $('#lsPrice').value === '' ? null : +$('#lsPrice').value,
    paid: $('#lsPaid').value === '' ? null : +$('#lsPaid').value,
    shipping: $('#lsShip').value, photo: F.photo || null, status: 'listed', createdAt: Date.now(),
  });
  $('#lsShare').addEventListener('click', () => shareListing(collect()));
  $('#lsSave').addEventListener('click', () => {
    const f = collect();
    S.flips.unshift(f);
    if (!trySave()) { f.photo = null; save(); }
    showListed(f);
  });
}
function trySave() { try { localStorage.setItem(KEY, JSON.stringify(S)); return true; } catch { return false; } }
function listingText(f) {
  return `${f.title}\n${f.headline}\n\nPrice: ${money(f.listPrice)} CAD\nCondition: ${f.condition}\nShipping: ${f.shipping}`;
}
async function shareListing(f) {
  const text = listingText(f);
  try {
    const files = [];
    if (f.photo) { const blob = await (await fetch(f.photo)).blob(); files.push(new File([blob], 'card.jpg', { type: 'image/jpeg' })); }
    if (files.length && navigator.canShare?.({ files, text })) { await navigator.share({ files, text, title: f.title }); return; }
    if (navigator.share) { await navigator.share({ text, title: f.title }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); toast('Listing copied. Paste it into eBay, Facebook, Whop…'); }
  catch { toast('Could not share on this device'); }
}
function profitOf(f) {
  const sale = f.status === 'sold' ? f.soldPrice : f.listPrice;
  return sale != null && f.paid != null ? sale - f.paid : null;
}
function showListed(f) {
  const p = profitOf(f);
  openSheet(`
    <div class="flip-card">
      <div class="flip-head">
        ${f.image ? `<img src="${esc(f.image)}" alt="">` : ''}
        <div><h2>${esc(f.title)}</h2><div class="sub">${esc(f.headline)}</div></div>
      </div>
      <div class="flip-row" style="padding-top:14px">
        <div><div style="color:#888;font-size:13px">${f.status === 'sold' ? 'Sold for' : 'Listed for'}</div><div class="listed-price">${money(f.status === 'sold' ? f.soldPrice : f.listPrice)}</div></div>
        <span class="live-chip">✓ ${f.status === 'sold' ? 'Sold' : 'Ready to post'}</span>
      </div>
      <div class="flip-rows">
        <div class="flip-row"><span>Shipping</span><b>${esc(f.shipping)}</b></div>
        <div class="flip-row"><span>Market price</span><b>${money(toCAD(f.amount, f.cur))}</b></div>
        <div class="flip-row"><span>You paid</span><b>${money(f.paid)}</b></div>
        <div class="flip-row profit"><span>Profit</span><b class="${p == null ? '' : p >= 0 ? 'pos' : 'neg'}">${p == null ? '—' : signed(p)}</b></div>
      </div>
    </div>
    <div class="actions">
      <button class="btn" id="liShare">Share listing</button>
      ${f.status === 'sold' ? '<button class="btn" id="liUnsell">Mark unsold</button>' : '<button class="btn go" id="liSold">Mark sold</button>'}
    </div>
    <button class="btn danger wide" id="liDel">Delete</button>`);
  $('#liShare').addEventListener('click', () => shareListing(f));
  $('#liSold')?.addEventListener('click', () => {
    const v = prompt('Sold for how much (CAD)?', f.listPrice ?? '');
    if (v === null) return;
    f.status = 'sold'; f.soldPrice = +v || 0; f.soldAt = Date.now();
    save(); renderFlips(); showListed(f); toast('Nice flip!');
  });
  $('#liUnsell')?.addEventListener('click', () => { f.status = 'listed'; delete f.soldPrice; save(); renderFlips(); showListed(f); });
  $('#liDel').addEventListener('click', () => {
    if (!confirm('Delete this listing?')) return;
    S.flips = S.flips.filter((x) => x.uid !== f.uid); save(); renderFlips(); closeSheet();
  });
}

// ---------------- Flips list ----------------
let flipFilter = 'all';
$('#flipFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  flipFilter = b.dataset.f; $$('#flipFilter button').forEach((x) => x.classList.toggle('on', x === b)); renderFlips();
});
function renderFlips() {
  let sold = 0, pot = 0;
  for (const f of S.flips) { const p = profitOf(f); if (p == null) continue; if (f.status === 'sold') sold += p; else pot += p; }
  $('#flipProfit').textContent = signed(sold); $('#flipProfit').className = sold >= 0 ? 'up' : 'down';
  $('#flipPotential').textContent = signed(pot);
  const list = S.flips.filter((f) => flipFilter === 'all' || f.status === flipFilter);
  $('#emptyFlips').classList.toggle('hidden', S.flips.length > 0);
  $('#flipList').innerHTML = list.map((f) => {
    const p = profitOf(f);
    return `<button class="hold" data-fid="${f.uid}">
      ${f.photo || f.image ? `<img loading="lazy" src="${esc(f.photo || f.image)}" alt="">` : '<div class="thumb-ph"></div>'}
      <div class="mid">
        <div class="name">${esc(f.title)}</div>
        <div class="meta"><span class="status-chip ${f.status}">${f.status}</span> ${esc(f.setName)}</div>
        <div class="meta">Paid ${money(f.paid)}</div>
      </div>
      <div class="right">
        <div class="val">${money(f.status === 'sold' ? f.soldPrice : f.listPrice)}</div>
        ${p != null ? `<div class="g ${p >= 0 ? 'up' : 'down'}">${signed(p)}</div>` : ''}
      </div>
    </button>`;
  }).join('');
}
$('#flipList').addEventListener('click', (e) => {
  const b = e.target.closest('.hold'); if (!b) return;
  const f = S.flips.find((x) => x.uid === b.dataset.fid); if (f) showListed(f);
});

// ---------------- LIVE video mode (Pokémon): price tags stick to every card the camera sees ----------------
const L = { running: false, paused: false, worker: null, ready: null, busy: false, seq: 0, tracks: [], els: new Map(), view: null, stamp: 0 };
const cardCache = new Map(), cardNow = new Map(); // promises / loaded cards
function cachedCard(id) {
  if (!cardCache.has(id)) cardCache.set(id, pkmnCard(id).then((c) => { cardNow.set(id, c); return c; }).catch((e) => { setTimeout(() => cardCache.delete(id), 3000); throw e; }));
  return cardCache.get(id);
}
const isLive = () => scanGame === 'pokemon';
function setLiveUI(on) {
  $('#cam').classList.toggle('live', on);
  $('#liveLayer').classList.toggle('hidden', !on);
  $('#guide').classList.toggle('hidden', on);
  $('#layoutRow').classList.toggle('hidden', !on);
  $('#shutter').classList.toggle('pause', on && !L.paused);
  $('#camMsg').textContent = on ? '' : 'Hold one card inside the frame';
}
function loadLive() {
  if (!L.ready) {
    L.ready = (async () => {
      const idx = await loadPokemonIndex(store);
      const w = new Worker('live-worker.js');
      await new Promise((ok, no) => {
        w.onmessage = ({ data }) => (data.type === 'ready' ? ok() : no(new Error(data.message)));
        w.onerror = (e) => no(new Error(e.message || 'scanner could not start'));
        w.postMessage({ type: 'init', names: idx.rows.map((r) => [r[0], idx.names[r[2]]]) });
      });
      w.onmessage = ({ data }) => onLiveResult(data);
      w.onerror = () => { L.busy = false; };
      L.worker = w;
    })().catch((e) => { L.ready = null; throw e; });
  }
  return L.ready;
}
async function startLive() {
  setLiveUI(true);
  const st = $('#scanStatus');
  if (!L.worker) st.textContent = 'Getting the live scanner ready (first time takes a moment)…';
  try { await loadLive(); } catch (e) { st.textContent = 'Could not start the live scanner. Check your internet and reopen Scan. ' + e.message; return; }
  if (!isLive() || !$('#view-scan').classList.contains('active')) return; // left meanwhile
  st.textContent = 'Point at your cards. Tap one for details.';
  if (!L.running) { L.running = true; L.worker.postMessage({ type: 'reset' }); liveLoop(); follow(); }
}
function stopLive() { L.running = false; L.seq++; L.busy = false; clearLive(); nudge(0, 0); }
function clearLive() { L.tracks = []; drawLive(); }

// send the visible part of the camera picture to the background thread, one frame at a time
const mkGrab = () => { const c = document.createElement('canvas'); return { c, g: c.getContext('2d', { willReadFrequently: true }), small: null }; };
let shown = mkGrab(), sent = mkGrab(); // picture the visible tags belong to / picture being worked on
const tiny = mkGrab(), TW = 80, REACH = 12;
function visiblePart(v, B) {
  const s = Math.max(B.width / v.videoWidth, B.height / v.videoHeight), sw = B.width / s, sh = B.height / s;
  return [(v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh];
}
function tinyGray(v, part, B) {
  const h = Math.round((TW * B.height) / B.width);
  if (tiny.c.width !== TW || tiny.c.height !== h) { tiny.c.width = TW; tiny.c.height = h; }
  tiny.g.drawImage(v, ...part, 0, 0, TW, h);
  const d = tiny.g.getImageData(0, 0, TW, h).data, o = new Float32Array(TW * h); let m = 0;
  for (let i = 0; i < o.length; i++) m += o[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  m /= o.length; for (let i = 0; i < o.length; i++) o[i] -= m;
  return { o, h };
}
// how far the picture slid between two tiny frames; diff = how unalike they still are after lining up
function slide(a, b) {
  const { h } = a, cost = (dx, dy) => {
    let sum = 0, n = 0;
    for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y += 2) for (let x = Math.max(0, -dx) + (y >> 1 & 1); x < Math.min(TW, TW - dx); x += 2) { sum += Math.abs(a.o[y * TW + x] - b.o[(y + dy) * TW + x + dx]); n++; }
    return sum / n;
  };
  let best = [0, 0, cost(0, 0)];
  for (let dy = -REACH; dy <= REACH; dy += 2) for (let dx = -REACH; dx <= REACH; dx += 2) { const c = cost(dx, dy); if (c < best[2]) best = [dx, dy, c]; }
  const [mx, my] = best;
  for (let dy = my - 1; dy <= my + 1; dy++) for (let dx = mx - 1; dx <= mx + 1; dx++) { const c = cost(dx, dy); if (c < best[2]) best = [dx, dy, c]; }
  const sub = (l, c, r) => { const q = l + r - 2 * c; return q > 0 ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * q))) : 0; };
  const [x, y, c] = best;
  return { dx: x + sub(cost(x - 1, y), c, cost(x + 1, y)), dy: y + sub(cost(x, y - 1), c, cost(x, y + 1)), diff: c };
}
function nudge(x, y, hide) {
  const tr = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
  for (const id of ['#liveSvg', '#liveTags', '#marketPill']) { const st = $(id).style; st.translate = tr; st.opacity = hide ? 0 : ''; }
}
// between results: keep the tags glued on while the camera moves, hide them the moment the scene changes
let lastFollow = 0;
function follow() { if (L.running) { requestAnimationFrame(follow); if (performance.now() - lastFollow > 30) follow1(); } }
function follow1() {
  if (L.paused || !L.tracks.length || !shown.small) return;
  const v = $('#camVideo'); if (!v.videoWidth || v.readyState < 2) return;
  lastFollow = performance.now();
  const B = $('#cam').getBoundingClientRect(); if (!B.width) return;
  const cur = tinyGray(v, visiblePart(v, B), B); if (cur.h !== shown.small.h) return;
  const m = slide(shown.small, cur), k = B.width / TW;
  nudge(m.dx * k, m.dy * k, m.diff > 26);
}
function liveLoop() {
  if (!L.running) return;
  const v = $('#camVideo'), B = $('#cam').getBoundingClientRect();
  if (L.busy && performance.now() - L.stamp > 8000) L.busy = false; // never get stuck
  if (!L.busy && !L.paused && cameraOn() && v.videoWidth && v.readyState >= 2 && B.width) {
    const part = visiblePart(v, B), w = 640, h = Math.round((w * B.height) / B.width);
    if (sent.c.width !== w || sent.c.height !== h) { sent.c.width = w; sent.c.height = h; }
    sent.g.drawImage(v, ...part, 0, 0, w, h); sent.small = tinyGray(v, part, B);
    const buf = sent.g.getImageData(0, 0, w, h).data.buffer;
    L.busy = true; L.stamp = performance.now();
    L.worker.postMessage({ type: 'frame', seq: ++L.seq, w, h, buf }, [buf]);
  }
  setTimeout(liveLoop, L.busy ? 25 : 60);
}
function onLiveResult(m) {
  if (m.seq !== L.seq) return; // from before a pause/stop
  L.busy = false;
  if (m.type === 'error') { console.warn(m.message); L.photoDone?.([]); return; }
  if (m.type === 'photo') { L.photoDone?.(m.tracks); return; }
  if (L.paused || !L.running) return;
  const k = $('#cam').getBoundingClientRect().width / m.w;
  [shown, sent] = [sent, shown];
  L.tracks = m.tracks.filter((t) => t.id).map((t) => ({ ...t, q: t.q.map((p) => [p[0] * k, p[1] * k]) }));
  drawLive(); lastFollow = 0; follow1();
}
const tagValue = (card) => { const v = bestVariant(card); return toCAD(v.amount, v.cur); };
function drawLive() {
  const svg = $('#liveSvg'), tags = $('#liveTags'), alive = new Set();
  let top = null;
  for (const t of L.tracks) {
    alive.add(t.key);
    t.card = cardNow.get(t.id); if (!t.card) cachedCard(t.id).then(() => drawLive()).catch(() => {});
    t.v = t.card ? tagValue(t.card) : null;
    if (t.v != null && (!top || t.v > top.v)) top = t;
  }
  for (const [k, e] of L.els) if (!alive.has(k)) { e.halo.remove(); e.poly.remove(); e.tag.remove(); L.els.delete(k); }
  for (const t of L.tracks) {
    let e = L.els.get(t.key);
    if (!e) {
      const mk = () => svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'polygon'));
      e = { halo: mk(), poly: mk(), tag: tags.appendChild(document.createElement('button')) };
      e.halo.setAttribute('class', 'halo'); e.tag.className = 'tag'; e.poly.dataset.key = e.tag.dataset.key = t.key;
      L.els.set(t.key, e);
    }
    const pts = t.q.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
    e.halo.setAttribute('points', pts); e.poly.setAttribute('points', pts);
    const win = t === top && top.v > 0;
    e.poly.setAttribute('class', win ? 'card win' : 'card'); e.halo.classList.toggle('on', win);
    e.tag.classList.toggle('win', win); e.poly.dataset.id = t.id;
    const txt = !t.card ? '…' : t.v == null ? 'No price' : money(t.v);
    if (e.tag.textContent !== txt) e.tag.textContent = txt;
    const cx = t.q.reduce((s, p) => s + p[0], 0) / 4, cy = t.q.reduce((s, p) => s + p[1], 0) / 4;
    e.tag.style.transform = `translate(${cx.toFixed(1)}px, ${cy.toFixed(1)}px) translate(-50%, -50%)`;
  }
  const pill = $('#marketPill');
  if (top && top.v > 0 && isLive()) {
    $('#marketPillVal').textContent = money(top.v);
    pill.classList.add('on-card'); pill.classList.remove('hidden');
    const B = $('#cam').getBoundingClientRect(), pw = pill.offsetWidth, ph = pill.offsetHeight, xs = top.q.map((p) => p[0]), y = Math.min(top.q[0][1], top.q[1][1]);
    pill.style.right = 'auto'; pill.style.left = '0'; pill.style.top = '0';
    pill.style.transform = `translate(${Math.min(B.width - pw - 6, Math.max(6, (Math.min(...xs) + Math.max(...xs)) / 2 - pw / 2)).toFixed(1)}px, ${Math.max(6, y - ph * 0.8).toFixed(1)}px)`;
  } else if (isLive()) pill.classList.add('hidden');
}
function setPaused(p) {
  L.paused = p;
  $('#shutter').classList.toggle('pause', !p);
  $('.live-dot').classList.toggle('paused', p);
  $('.live-dot').textContent = p ? '❚❚ PAUSED' : '● LIVE';
  $('#camFreeze').classList.remove('contain');
  if (p) {
    // freeze the exact picture the tags were computed on, so they line up
    L.seq++; L.busy = false;
    nudge(0, 0);
    if (shown.small) freezeWith(shown.c);
  } else { $('#camFreeze').classList.add('hidden'); clearLive(); }
  $('#camMsg').textContent = p ? 'Paused. Tap a card, or the button to go live again' : '';
}
async function openTrack(t) {
  if (!t) return;
  if (!L.paused) setPaused(true);
  let card; try { card = await cachedCard(t.id); } catch { toast('Could not load that card. Check your internet.'); return; }
  const others = await Promise.all(t.cands.filter((id) => id !== t.id).slice(0, 6).map((id) => cachedCard(id).catch(() => null)));
  sheetOnClose = () => setPaused(false);
  openFlip({ cards: [card, ...others.filter(Boolean)], confident: true, photo: cutOut(t), showPill: false });
}
// picture of just this card, for the listing
function cutOut(t) {
  const f = $('#camFreeze'), B = $('#cam').getBoundingClientRect(), fit = f.classList.contains('contain') ? Math.min : Math.max;
  const s = fit(B.width / f.width, B.height / f.height), ox = (B.width - f.width * s) / 2, oy = (B.height - f.height * s) / 2;
  const xs = t.q.map((p) => (p[0] - ox) / s), ys = t.q.map((p) => (p[1] - oy) / s), x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.min(f.width, Math.max(...xs)) - x); c.height = Math.max(1, Math.min(f.height, Math.max(...ys)) - y);
  c.getContext('2d').drawImage(f, x, y, c.width, c.height, 0, 0, c.width, c.height);
  return thumbJPEG(c);
}
$('#liveLayer').addEventListener('click', (e) => { const k = e.target.closest('[data-key]')?.dataset.key; if (k) openTrack(L.tracks.find((t) => String(t.key) === k)); });

// a photo from the library: same tags, on the still picture. Returns false if nothing was recognised.
async function livePhoto(file) {
  await loadLive();
  const url = URL.createObjectURL(file), img = new Image(); img.src = url; await img.decode();
  const k = Math.min(1, 1100 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  setPaused(true); clearLive(); freezeWith(c); $('#camFreeze').classList.add('contain'); $('#camOff').classList.add('hidden');
  const buf = g.getImageData(0, 0, c.width, c.height).data.buffer;
  const tracks = await new Promise((ok) => { L.photoDone = ok; L.worker.postMessage({ type: 'photo', seq: ++L.seq, w: c.width, h: c.height, buf }, [buf]); });
  L.photoDone = null;
  if (!tracks.length) return false;
  const B = $('#cam').getBoundingClientRect(), s = Math.min(B.width / c.width, B.height / c.height), ox = (B.width - c.width * s) / 2, oy = (B.height - c.height * s) / 2;
  L.tracks = tracks.map((t) => ({ ...t, q: t.q.map((p) => [p[0] * s + ox, p[1] * s + oy]) })); drawLive();
  if (tracks.length === 1) openTrack(L.tracks[0]);
  return true;
}

// ---------------- Boot ----------------
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS && !standalone && !localStorage.getItem('cardvault:tipDismissed')) $('#installTip').classList.remove('hidden');

renderPortfolio();
if (S.autoRefresh && Date.now() - S.lastRefresh > 6 * 3600e3) refreshAll({ silent: true });
// also refresh when the app comes back to the foreground after a long time
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    renderPortfolio();
    if (S.autoRefresh && Date.now() - S.lastRefresh > 6 * 3600e3) refreshAll({ silent: true });
  }
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
