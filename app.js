/* Scrobbles: a personal Last.fm stats app that runs entirely on your phone. */
'use strict';

const API = 'https://ws.audioscrobbler.com/2.0/';
const PAGE_SIZE = 200;
const CONCURRENCY = 3;
const DAY = 86400;
const PLACEHOLDER_IMG = '2a96cbd8b46e442fc41c2b86b821562f';
const SEP = '\u0001';
const ACCENTS = ['#338ced', '#e76624', '#00a888', '#e24d8b', '#9887ef', '#eb6263', '#0aac23'];

/* ---------- settings ---------- */
const cfg = {
  get user() { return localStorage.getItem('lf_user') || ''; },
  get key() { return localStorage.getItem('lf_key') || ''; },
  get theme() { return localStorage.getItem('theme') || 'dark'; },
  get accent() { return localStorage.getItem('accent') || ACCENTS[0]; },
  set(k, v) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); },
};

function applyTheme() {
  const t = cfg.theme === 'system'
    ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : cfg.theme;
  document.documentElement.dataset.theme = t;
  document.documentElement.style.setProperty('--accent', cfg.accent);
  document.documentElement.style.setProperty('--accent-soft', cfg.accent + '2e');
  document.querySelector('meta[name=theme-color]').content = t === 'light' ? '#f4f4f5' : '#111214';
}

/* ---------- IndexedDB ---------- */
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('scrobbles', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('plays', { keyPath: 'k' });
      d.createObjectStore('art', { keyPath: 'k' });
      d.createObjectStore('meta', { keyPath: 'k' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idbAll(store) {
  const d = await db();
  return new Promise((res, rej) => {
    const r = d.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbPut(store, rows) {
  if (!rows.length) return;
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const row of rows) os.put(row);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
async function idbGet(store, k) {
  const d = await db();
  return new Promise((res, rej) => {
    const r = d.transaction(store).objectStore(store).get(k);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbClear() {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(['plays', 'art', 'meta'], 'readwrite');
    for (const s of ['plays', 'art', 'meta']) tx.objectStore(s).clear();
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}

/* ---------- in-memory data ---------- */
let S = [];            // plays sorted by t ascending: {k,t,a,l,n}
let keys = new Set();
let art = new Map();   // "artist\u0001album" -> image url
let firstSeen = null;  // artist -> first timestamp (lazy)

async function loadAll() {
  S = await idbAll('plays');
  S.sort((x, y) => x.t - y.t);
  keys = new Set(S.map(p => p.k));
  art = new Map((await idbAll('art')).map(r => [r.k, r.u]));
  firstSeen = null;
}
function addPlays(rows) {
  const fresh = rows.filter(r => !keys.has(r.k));
  for (const r of fresh) keys.add(r.k);
  if (fresh.length) {
    S = S.concat(fresh).sort((x, y) => x.t - y.t);
    firstSeen = null;
  }
  return fresh;
}
function getFirstSeen() {
  if (!firstSeen) {
    firstSeen = new Map();
    for (const p of S) if (!firstSeen.has(p.a)) firstSeen.set(p.a, p.t);
  }
  return firstSeen;
}

/* ---------- Last.fm API ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
class ApiError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

async function api(method, params = {}, key = cfg.key) {
  const qs = new URLSearchParams({ method, api_key: key, format: 'json', ...params });
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const r = await fetch(API + '?' + qs);
      let j = null;
      try { j = await r.json(); } catch (_) { /* non-JSON */ }
      if (j && j.error) {
        const err = new ApiError(j.error, friendlyError(j.error, j.message));
        if (![8, 11, 16, 29].includes(j.error)) throw err;
        lastErr = err;
      } else if (r.ok && j) {
        return j;
      } else {
        lastErr = new Error('Last.fm returned HTTP ' + r.status);
      }
    } catch (e) {
      if (e instanceof ApiError && ![8, 11, 16, 29].includes(e.code)) throw e;
      lastErr = e instanceof ApiError ? e : new Error('Network error. Check your connection.');
    }
    await sleep(1000 * 2 ** attempt);
  }
  throw lastErr;
}
function friendlyError(code, msg) {
  return ({
    6: 'That Last.fm username was not found.',
    10: 'That API key is not valid. Copy it again from last.fm/api/accounts.',
    17: 'Your listening history is private. Turn off "Hide recent listening" in Last.fm privacy settings.',
    26: 'That API key has been suspended.',
    29: 'Last.fm is rate limiting requests. Try again in a minute.',
  })[code] || msg || ('Last.fm error ' + code);
}

function parseTracks(j) {
  let tr = j.recenttracks && j.recenttracks.track;
  if (!tr) return [];
  if (!Array.isArray(tr)) tr = [tr];
  const plays = [], arts = [];
  for (const x of tr) {
    if (!x.date || (x['@attr'] && x['@attr'].nowplaying)) continue;
    const t = +x.date.uts;
    const a = (x.artist && (x.artist['#text'] || x.artist.name)) || '';
    const l = (x.album && x.album['#text']) || '';
    const n = x.name || '';
    plays.push({ k: t + SEP + a + SEP + n, t, a, l, n });
    const imgs = x.image || [];
    const big = imgs.find(i => i.size === 'extralarge') || imgs[imgs.length - 1];
    const u = big && big['#text'];
    if (u && !u.includes(PLACEHOLDER_IMG) && l) arts.push({ k: a + SEP + l, u });
  }
  return { plays, arts };
}

/* ---------- sync ---------- */
let syncing = false;
async function sync({ quiet = false } = {}) {
  if (syncing || !cfg.user || !cfg.key) return;
  syncing = true;
  const btn = document.getElementById('syncBtn');
  btn.disabled = true; btn.textContent = 'Syncing…';
  try {
    const info = await api('user.getinfo', { user: cfg.user });
    const total = +info.user.playcount || 0;
    let st = (await idbGet('meta', 'sync')) || null;
    const user = cfg.user.toLowerCase();
    if (st && st.user !== user) { await idbClear(); await loadAll(); st = null; }

    const now = Math.floor(Date.now() / 1000);
    let params, isFull;
    if (!st || st.phase === 'full') {
      isFull = true;
      st = st || { k: 'sync', user, phase: 'full', anchor: now, done: [] };
      params = { to: st.anchor };
    } else {
      isFull = false;
      const lastT = S.length ? S[S.length - 1].t : 0;
      // overlap two weeks so late scrobbles from offline devices are picked up
      params = { from: Math.max(0, Math.min(lastT, st.anchor) - 14 * DAY), to: now };
    }

    const done = new Set(st.done || []);
    const fetchPage = async p => {
      const j = await api('user.getrecenttracks', { user: cfg.user, limit: PAGE_SIZE, page: p, ...params });
      const { plays, arts } = parseTracks(j);
      const fresh = addPlays(plays);
      await idbPut('plays', fresh);
      const newArt = arts.filter(x => !art.has(x.k));
      for (const x of newArt) art.set(x.k, x.u);
      await idbPut('art', newArt);
      return j;
    };

    showProgress(0, isFull ? 'Starting download of your history…' : 'Checking for new scrobbles…');
    let totalPages = st.totalPages;
    if (!done.has(1) || !totalPages || !isFull) {
      const j = await fetchPage(1);
      totalPages = +(j.recenttracks['@attr'] || {}).totalPages || 1;
      done.add(1);
    }
    st.totalPages = totalPages;
    const queue = [];
    for (let p = 2; p <= totalPages; p++) if (!(isFull && done.has(p))) queue.push(p);
    let saveTick = 0;
    const report = () => {
      const frac = isFull ? done.size / totalPages : (totalPages - queue.length) / totalPages;
      const label = isFull
        ? `Downloading history: ${S.length.toLocaleString()} of ~${total.toLocaleString()} scrobbles`
        : `Syncing page ${totalPages - queue.length} of ${totalPages}`;
      showProgress(frac, label);
    };
    report();
    const worker = async () => {
      while (queue.length) {
        const p = queue.shift();
        await fetchPage(p);
        done.add(p);
        if (isFull && ++saveTick % 10 === 0) {
          st.done = [...done];
          await idbPut('meta', [st]);
        }
        report();
        await sleep(150);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    st = { k: 'sync', user, phase: 'done', anchor: now, done: [], lastSync: Date.now() };
    await idbPut('meta', [st]);
    hideProgress();
    render();
  } catch (e) {
    console.error(e);
    showProgress(0, 'Sync stopped: ' + e.message, true);
    if (!quiet) setTimeout(hideProgress, 8000);
    render();
  } finally {
    syncing = false;
    btn.disabled = false; btn.textContent = 'Sync';
  }
}
let lastRender = 0;
function showProgress(frac, text, isErr) {
  const bar = document.getElementById('syncBar');
  bar.hidden = false;
  document.getElementById('syncFill').style.width = Math.round(frac * 100) + '%';
  const t = document.getElementById('syncText');
  t.textContent = text;
  t.style.color = isErr ? 'var(--bad)' : '';
  // refresh the view now and then so stats fill in while downloading
  if (Date.now() - lastRender > 4000 && S.length) { lastRender = Date.now(); render(); }
}
function hideProgress() { document.getElementById('syncBar').hidden = true; }

/* ---------- helpers ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => n.toLocaleString();
const nowS = () => Math.floor(Date.now() / 1000);
const toS = d => Math.floor(d.getTime() / 1000);
const fromS = s => new Date(s * 1000);
function sod(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function sow(d) { const x = sod(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function som(d) { const x = sod(d); x.setDate(1); return x; }
function soy(d) { const x = som(d); x.setMonth(0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function addMonths(d, n) { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; }
function dayKey(d) { return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function fmtDate(d, withYear = true) {
  return d.getDate() + ' ' + MON[d.getMonth()] + (withYear ? ' ' + d.getFullYear() : '');
}
function ago(t) {
  const s = nowS() - t;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < DAY) return Math.floor(s / 3600) + 'h ago';
  if (s < 7 * DAY) return Math.floor(s / DAY) + 'd ago';
  return fmtDate(fromS(t), fromS(t).getFullYear() !== new Date().getFullYear());
}
function lb(t) { // first index with S[i].t >= t
  let lo = 0, hi = S.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].t < t) lo = m + 1; else hi = m; }
  return lo;
}
function slice(from, to) { return S.slice(lb(from), lb(to)); } // [from, to)

function topOf(plays, kind) {
  const m = new Map();
  for (const p of plays) {
    let k;
    if (kind === 'artists') k = p.a;
    else if (kind === 'albums') { if (!p.l) continue; k = p.a + SEP + p.l; }
    else k = p.a + SEP + p.n;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
}
function artFor(kind, key) {
  if (kind === 'albums') return art.get(key);
  return null;
}
const artistArt = new Map();
function imgForArtist(a) {
  if (artistArt.has(a)) return artistArt.get(a);
  // most-played album that has artwork
  const counts = new Map();
  for (const p of S) if (p.a === a && p.l && art.has(a + SEP + p.l)) counts.set(p.l, (counts.get(p.l) || 0) + 1);
  let best = null, bn = 0;
  for (const [l, n] of counts) if (n > bn) { best = l; bn = n; }
  const u = best ? art.get(a + SEP + best) : null;
  artistArt.set(a, u);
  return u;
}
function imgForTrack(a, n) {
  for (let i = S.length - 1; i >= 0; i--) {
    const p = S[i];
    if (p.a === a && p.n === n && p.l && art.has(a + SEP + p.l)) return art.get(a + SEP + p.l);
  }
  return null;
}
function thumb(u, label) {
  return u ? `<img loading="lazy" src="${esc(u)}" alt="">` : `<div class="ph">${esc((label || '?').trim().charAt(0).toUpperCase() || '♪')}</div>`;
}
function rankList(rows, kind, limit, withImg = true) {
  if (!rows.length) return '<div class="empty">No scrobbles in this period.</div>';
  const max = rows[0][1];
  return '<ul class="list">' + rows.slice(0, limit).map(([k, n], i) => {
    const [a, x] = k.split(SEP);
    const t1 = kind === 'artists' ? a : x;
    const t2 = kind === 'artists' ? '' : a;
    let u = null;
    if (withImg) u = kind === 'artists' ? imgForArtist(a) : kind === 'albums' ? artFor(kind, k) : imgForTrack(a, x);
    return `<li class="item tap" data-artist="${esc(a)}">
      <span class="rank">${i + 1}</span>${withImg ? thumb(u, t1) : ''}
      <div class="txt"><div class="t1">${esc(t1)}</div>${t2 ? `<div class="t2">${esc(t2)}</div>` : ''}
      <div class="bar" style="width:${(n / max * 100).toFixed(1)}%"></div></div>
      <span class="n">${fmt(n)}</span></li>`;
  }).join('') + '</ul>';
}
/* single-series bar chart with tap/hover tooltips and a table view */
function barChart(values, labels, tips, { every = 1, hl = -1, caption = '' } = {}) {
  const max = Math.max(1, ...values);
  const bars = values.map((v, i) =>
    `<div class="b${v ? '' : ' zero'}${i === hl ? ' hl' : ''}" data-tip="${esc(tips[i])}"><i style="height:${v ? Math.max(2, v / max * 100) : 1}%"></i></div>`).join('');
  const axis = labels.map((l, i) => `<span>${i % every === 0 ? esc(l) : ''}</span>`).join('');
  const table = `<details><summary>Show as table</summary><table class="tv">${values.map((v, i) => `<tr><td>${esc(tips[i].split(':')[0])}</td><td>${fmt(v)}</td></tr>`).join('')}</table></details>`;
  return `<div class="bars">${bars}</div><div class="axis">${axis}</div>${caption ? `<div class="chart-cap">${esc(caption)}</div>` : ''}${table}`;
}
function pct(cur, prev) {
  if (!prev) return '';
  const d = Math.round((cur - prev) / prev * 100);
  return `<div class="d ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}% vs previous</div>`;
}
function tile(k, v, extra = '') { return `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div>${extra}</div>`; }

function streaks() {
  const days = new Set(S.map(p => dayKey(fromS(p.t))));
  let longest = 0, run = 0, prev = null;
  const sorted = [...days].sort((a, b) => a - b);
  for (const k of sorted) {
    const d = new Date(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100);
    run = prev && dayKey(addDays(prev, 1)) === k ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = d;
  }
  let cur = 0;
  let d = sod(new Date());
  if (!days.has(dayKey(d))) d = addDays(d, -1);
  while (days.has(dayKey(d))) { cur++; d = addDays(d, -1); }
  return { cur, longest, activeDays: days.size };
}

/* ---------- views ---------- */
const state = { tab: 'home', stack: [], chartKind: 'artists', chartPer: '30d', from: '', to: '', limit: 50, repType: 'month', repOff: 0 };
const view = () => document.getElementById('view');

function render() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === state.tab));
  if (!cfg.user || !cfg.key) { state.tab = 'settings'; }
  const artist = state.stack[state.stack.length - 1];
  const scrollY = window.scrollY;
  let html;
  if (artist) html = artistView(artist);
  else if (state.tab === 'home') html = homeView();
  else if (state.tab === 'charts') html = chartsView();
  else if (state.tab === 'reports') html = reportsView();
  else html = settingsView();
  view().innerHTML = html;
  document.getElementById('title').textContent = artist ? 'Artist' : ({ home: 'Scrobbles', charts: 'Charts', reports: 'Reports', settings: 'Settings' })[state.tab];
  if (syncing) window.scrollTo(0, scrollY);
}

function needData() {
  return S.length ? '' : `<div class="empty">${syncing ? 'Downloading your history. Stats appear here as it arrives.' : 'No scrobbles yet. Tap Sync to download your history.'}</div>`;
}

function homeView() {
  const nd = needData(); if (nd) return nd;
  const now = new Date();
  const today = slice(toS(sod(now)), nowS() + 1).length;
  const wkStart = sow(now);
  const thisWeek = slice(toS(wkStart), nowS() + 1).length;
  const elapsed = nowS() - toS(wkStart);
  const lastWeekSoFar = slice(toS(addDays(wkStart, -7)), toS(addDays(wkStart, -7)) + elapsed).length;
  const first = S[0].t;
  const days = Math.max(1, Math.ceil((nowS() - first) / DAY));
  const st = streaks();
  let h = `<div class="tiles">
    ${tile('Total scrobbles', fmt(S.length), `<div class="d muted">since ${fmtDate(fromS(first))}</div>`)}
    ${tile('Today', fmt(today))}
    ${tile('This week', fmt(thisWeek), pct(thisWeek, lastWeekSoFar).replace('previous', 'last week so far'))}
    ${tile('Daily average', fmt(Math.round(S.length / days)))}
    ${tile('Current streak', st.cur + (st.cur === 1 ? ' day' : ' days'))}
    ${tile('Longest streak', st.longest + ' days')}
  </div>`;

  const last7 = slice(nowS() - 7 * DAY, nowS() + 1);
  h += `<h2>Top artists, last 7 days</h2><div class="card">${rankList(topOf(last7, 'artists'), 'artists', 5)}</div>`;

  // on this day
  const otd = [];
  for (let y = now.getFullYear() - 1; y >= fromS(first).getFullYear(); y--) {
    const d = new Date(y, now.getMonth(), now.getDate());
    if (d.getMonth() !== now.getMonth()) continue;
    const ps = slice(toS(d), toS(addDays(d, 1)));
    if (ps.length) otd.push([y, ps]);
  }
  h += `<h2>On this day</h2>`;
  if (!otd.length) h += `<div class="card muted small">Nothing scrobbled on ${fmtDate(now, false)} in earlier years.</div>`;
  for (const [y, ps] of otd) {
    const tt = topOf(ps, 'tracks').slice(0, 3);
    h += `<div class="card"><b>${y}</b> <span class="muted small">· ${now.getFullYear() - y} year${now.getFullYear() - y > 1 ? 's' : ''} ago · ${fmt(ps.length)} scrobbles</span>
      <ul class="list">${tt.map(([k, n]) => { const [a, t] = k.split(SEP); return `<li class="item tap" data-artist="${esc(a)}">${thumb(imgForTrack(a, t), t)}<div class="txt"><div class="t1">${esc(t)}</div><div class="t2">${esc(a)}</div></div><span class="n">${n > 1 ? '×' + n : ''}</span></li>`; }).join('')}</ul></div>`;
  }

  const recent = S.slice(-15).reverse();
  h += `<h2>Recent scrobbles</h2><div class="card"><ul class="list">${recent.map(p => `<li class="item tap" data-artist="${esc(p.a)}">${thumb(art.get(p.a + SEP + p.l), p.n)}<div class="txt"><div class="t1">${esc(p.n)}</div><div class="t2">${esc(p.a)}${p.l ? ' · ' + esc(p.l) : ''}</div></div><span class="n">${ago(p.t)}</span></li>`).join('')}</ul></div>`;
  return h;
}

const PERIODS = [['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days'], ['12m', '12 months'], ['ytd', 'This year'], ['all', 'All time'], ['custom', 'Custom']];
function chartRange() {
  const n = nowS() + 1, now = new Date();
  switch (state.chartPer) {
    case '7d': return [n - 7 * DAY, n];
    case '30d': return [n - 30 * DAY, n];
    case '90d': return [n - 90 * DAY, n];
    case '12m': return [toS(addMonths(now, -12)), n];
    case 'ytd': return [toS(soy(now)), n];
    case 'all': return [0, n];
    default: {
      const f = state.from ? toS(new Date(state.from + 'T00:00:00')) : 0;
      const t = state.to ? toS(addDays(new Date(state.to + 'T00:00:00'), 1)) : n;
      return [f, t];
    }
  }
}
function chartsView() {
  const nd = needData(); if (nd) return nd;
  const [f, t] = chartRange();
  const ps = slice(f, t);
  const rows = topOf(ps, state.chartKind);
  let h = `<div class="seg" data-set="chartKind">${['artists', 'albums', 'tracks'].map(k => `<button data-v="${k}" class="${state.chartKind === k ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
    <div class="seg" data-set="chartPer">${PERIODS.map(([k, l]) => `<button data-v="${k}" class="${state.chartPer === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  if (state.chartPer === 'custom') {
    const iso = d => d.toISOString().slice(0, 10);
    h += `<div class="row"><input type="date" id="from" value="${esc(state.from || iso(fromS(S[0].t)))}"><span class="muted">to</span><input type="date" id="to" value="${esc(state.to || iso(new Date()))}"></div>`;
  }
  h += `<div class="muted small" style="margin:0 0 8px">${fmt(ps.length)} scrobbles · ${fmt(rows.length)} ${state.chartKind}</div>`;
  h += `<div class="card">${rankList(rows, state.chartKind, state.limit)}</div>`;
  if (rows.length > state.limit) h += `<button class="btn sec" id="more" style="width:100%">Show more</button>`;
  return h;
}

function reportRange() {
  const now = new Date(), o = state.repOff;
  let s, e, label;
  if (state.repType === 'week') {
    s = addDays(sow(now), -7 * o); e = addDays(s, 7);
    label = `${fmtDate(s, false)} – ${fmtDate(addDays(e, -1))}`;
  } else if (state.repType === 'month') {
    s = addMonths(som(now), -o); e = addMonths(s, 1);
    label = MON[s.getMonth()] + ' ' + s.getFullYear();
  } else {
    s = new Date(now.getFullYear() - o, 0, 1); e = new Date(now.getFullYear() - o + 1, 0, 1);
    label = String(s.getFullYear());
  }
  let prevS, prevE;
  if (state.repType === 'week') { prevS = addDays(s, -7); prevE = s; }
  else if (state.repType === 'month') { prevS = addMonths(s, -1); prevE = s; }
  else { prevS = new Date(s.getFullYear() - 1, 0, 1); prevE = s; }
  return { s, e, prevS, prevE, label };
}
function reportsView() {
  const nd = needData(); if (nd) return nd;
  const { s, e, prevS, prevE, label } = reportRange();
  const ps = slice(toS(s), toS(e));
  const now = new Date();
  const inProgress = e > now;
  // compare like-for-like when the period is still in progress
  const elapsed = Math.min(nowS(), toS(e)) - toS(s);
  const prevCount = slice(toS(prevS), inProgress ? toS(prevS) + elapsed : toS(prevE)).length;
  const oldest = S.length ? fromS(S[0].t) : now;
  const canPrev = prevE > oldest;
  let h = `<div class="seg" data-set="repType">${['week', 'month', 'year'].map(k => `<button data-v="${k}" class="${state.repType === k ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
    <div class="navper"><button id="prevPer" ${canPrev ? '' : 'disabled'} aria-label="Previous">‹</button><b>${esc(label)}</b><button id="nextPer" ${state.repOff > 0 ? '' : 'disabled'} aria-label="Next">›</button></div>`;
  if (!ps.length) return h + '<div class="empty">No scrobbles in this period.</div>';

  const fs = getFirstSeen();
  const artists = topOf(ps, 'artists');
  const newArtists = artists.filter(([a]) => fs.get(a) >= toS(s));
  const tracks = new Set(ps.map(p => p.a + SEP + p.n)).size;
  const nDays = Math.max(1, Math.ceil(elapsed / DAY));
  h += `<div class="tiles">
    ${tile('Scrobbles', fmt(ps.length), pct(ps.length, prevCount).replace('previous', inProgress ? 'same point last ' + state.repType : 'last ' + state.repType))}
    ${tile('Per day', fmt(Math.round(ps.length / nDays)))}
    ${tile('Artists', fmt(artists.length))}
    ${tile('New artists', fmt(newArtists.length), `<div class="d muted">first time ever</div>`)}
    ${tile('Different tracks', fmt(tracks))}
    ${tile('Repeat plays', Math.round((1 - tracks / ps.length) * 100) + '%', `<div class="d muted">replays of a track already played this period</div>`)}
  </div>`;

  // timeline
  let vals = [], labs = [], tips = [], every = 1, cap;
  if (state.repType === 'year') {
    for (let m = 0; m < 12; m++) {
      const a = new Date(s.getFullYear(), m, 1), b = new Date(s.getFullYear(), m + 1, 1);
      const c = slice(toS(a), toS(b)).length;
      vals.push(c); labs.push(MON[m][0]); tips.push(`${MON[m]}: ${fmt(c)} scrobbles`);
    }
    cap = 'Scrobbles per month';
  } else {
    for (let d = new Date(s); d < e; d = addDays(d, 1)) {
      const c = slice(toS(d), toS(addDays(d, 1))).length;
      vals.push(c);
      labs.push(state.repType === 'week' ? DOW[(d.getDay() + 6) % 7] : String(d.getDate()));
      tips.push(`${fmtDate(d, false)}: ${fmt(c)} scrobbles`);
    }
    every = state.repType === 'month' ? 5 : 1;
    cap = 'Scrobbles per day';
  }
  h += `<h2>Activity</h2><div class="card">${barChart(vals, labs, tips, { every, caption: cap })}</div>`;

  // listening clock
  const hours = new Array(24).fill(0);
  for (const p of ps) hours[fromS(p.t).getHours()]++;
  const peak = hours.indexOf(Math.max(...hours));
  h += `<h2>Listening clock</h2><div class="card">${barChart(hours, hours.map((_, i) => String(i)), hours.map((v, i) => `${String(i).padStart(2, '0')}:00: ${fmt(v)} scrobbles`), { every: 3, hl: peak, caption: `Busiest hour: ${String(peak).padStart(2, '0')}:00 to ${String((peak + 1) % 24).padStart(2, '0')}:00` })}</div>`;

  if (state.repType !== 'week') {
    const dow = new Array(7).fill(0);
    for (const p of ps) dow[(fromS(p.t).getDay() + 6) % 7]++;
    const pk = dow.indexOf(Math.max(...dow));
    h += `<h2>Day of the week</h2><div class="card">${barChart(dow, DOW, dow.map((v, i) => `${DOW[i]}: ${fmt(v)} scrobbles`), { hl: pk, caption: `Busiest day: ${DOW[pk]}` })}</div>`;
  }

  h += `<h2>Top artists</h2><div class="card">${rankList(artists, 'artists', 5)}</div>`;
  h += `<h2>Top albums</h2><div class="card">${rankList(topOf(ps, 'albums'), 'albums', 5)}</div>`;
  h += `<h2>Top tracks</h2><div class="card">${rankList(topOf(ps, 'tracks'), 'tracks', 5)}</div>`;
  h += `<h2>New discoveries</h2><div class="card">${newArtists.length ? rankList(newArtists, 'artists', 5) : '<div class="muted small">No new artists in this period.</div>'}</div>`;
  return h;
}

function artistView(a) {
  const ps = S.filter(p => p.a === a);
  const all = topOf(S, 'artists');
  const rank = all.findIndex(([k]) => k === a) + 1;
  let h = `<button class="back" id="back">‹ Back</button>`;
  if (!ps.length) return h + '<div class="empty">No scrobbles for this artist.</div>';
  const u = imgForArtist(a);
  h += `<div class="hero">${u ? `<img src="${esc(u)}" alt="">` : `<div class="ph"></div>`}<div><h2>${esc(a)}</h2>
    <div class="muted small">#${rank} all time</div></div></div>`;
  const last30 = ps.filter(p => p.t >= nowS() - 30 * DAY).length;
  h += `<div class="tiles">${tile('Scrobbles', fmt(ps.length))}${tile('Last 30 days', fmt(last30))}
    ${tile('First listen', fmtDate(fromS(ps[0].t)))}${tile('Last listen', ago(ps[ps.length - 1].t))}</div>`;
  const y0 = fromS(S[0].t).getFullYear(), y1 = new Date().getFullYear();
  const years = [], vals = [];
  for (let y = y0; y <= y1; y++) { years.push(y); vals.push(0); }
  for (const p of ps) vals[fromS(p.t).getFullYear() - y0]++;
  h += `<h2>Scrobbles per year</h2><div class="card">${barChart(vals, years.map(y => "'" + String(y).slice(2)), vals.map((v, i) => `${years[i]}: ${fmt(v)} scrobbles`), { every: Math.max(1, Math.ceil(years.length / 8)) })}</div>`;
  h += `<h2>Top tracks</h2><div class="card">${rankList(topOf(ps, 'tracks'), 'tracks', 10)}</div>`;
  h += `<h2>Top albums</h2><div class="card">${rankList(topOf(ps, 'albums'), 'albums', 5)}</div>`;
  return h;
}

function settingsView() {
  const setup = !cfg.user || !cfg.key;
  let h = '';
  if (setup) {
    h += `<div class="card"><h2 style="margin-top:0">Welcome</h2><p class="muted small">This app reads your Last.fm history and works out your stats on this phone. You need your username and a free Last.fm API key.</p>
      <ol class="small muted" style="padding-left:18px"><li>Open <b>last.fm/api/account/create</b> and sign in.</li><li>Enter any app name (for example "My stats"). Leave callback URL blank.</li><li>Copy the <b>API key</b> (not the shared secret) and paste it below.</li></ol></div>`;
  }
  h += `<div class="card"><label class="field"><span>Last.fm username</span><input id="user" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(cfg.user)}"></label>
    <label class="field"><span>API key</span><input id="key" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(cfg.key)}"></label>
    <div id="setErr" class="err"></div>
    <button class="btn" id="saveAcct">${setup ? 'Connect and download history' : 'Save'}</button></div>`;
  if (setup) return h;

  h += `<h2>Appearance</h2><div class="card">
    <div class="seg" data-set="theme">${[['dark', 'Dark'], ['light', 'Light'], ['system', 'Match iPhone']].map(([k, l]) => `<button data-v="${k}" class="${cfg.theme === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="muted small" style="margin-bottom:8px">Accent colour</div>
    <div class="swatches">${ACCENTS.map(c => `<button data-accent="${c}" class="${cfg.accent === c ? 'on' : ''}" style="background:${c}" aria-label="Accent ${c}"></button>`).join('')}</div></div>`;

  h += `<h2>Your data</h2><div class="card small">
    <p class="muted" style="margin-top:0">${fmt(S.length)} scrobbles stored on this phone.${S.length ? ` Oldest ${fmtDate(fromS(S[0].t))}.` : ''}<span id="lastSync"></span></p>
    <div class="row"><button class="btn sec" id="export">Export CSV</button><button class="btn sec" id="resync">Re-download everything</button></div>
    <div class="row"><button class="btn danger" id="wipe">Remove data and sign out</button></div></div>`;
  h += `<p class="muted small" style="text-align:center">Data from Last.fm. Not affiliated with Last.fm.</p>`;
  idbGet('meta', 'sync').then(st => {
    const el = document.getElementById('lastSync');
    if (el && st && st.lastSync) el.textContent = ' Last synced ' + ago(Math.floor(st.lastSync / 1000)) + '.';
  });
  return h;
}

async function exportCsv() {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = ['utc_time,unix,artist,album,track'];
  for (const p of S) lines.push([new Date(p.t * 1000).toISOString(), p.t, q(p.a), q(p.l), q(p.n)].join(','));
  const name = `scrobbles-${cfg.user}-${new Date().toISOString().slice(0, 10)}.csv`;
  const file = new File([lines.join('\n')], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const tab = e.target.closest('#tabs button');
  if (tab) {
    if (!cfg.user || !cfg.key) return;
    state.tab = tab.dataset.tab; state.stack = []; state.limit = 50;
    render(); window.scrollTo(0, 0); return;
  }
  const segBtn = e.target.closest('.seg button');
  if (segBtn) {
    const key = segBtn.parentElement.dataset.set, v = segBtn.dataset.v;
    if (key === 'theme') { cfg.set('theme', v); applyTheme(); }
    else { state[key] = v; if (key === 'repType') state.repOff = 0; state.limit = 50; }
    render(); return;
  }
  const sw = e.target.closest('[data-accent]');
  if (sw) { cfg.set('accent', sw.dataset.accent); applyTheme(); render(); return; }
  const it = e.target.closest('.item.tap');
  if (it) {
    const a = it.dataset.artist;
    if (state.stack[state.stack.length - 1] !== a) state.stack.push(a);
    render(); window.scrollTo(0, 0); return;
  }
  const id = e.target.id;
  if (id === 'back') { state.stack.pop(); render(); return; }
  if (id === 'more') { state.limit += 50; render(); return; }
  if (id === 'prevPer') { state.repOff++; render(); return; }
  if (id === 'nextPer') { state.repOff = Math.max(0, state.repOff - 1); render(); return; }
  if (id === 'syncBtn') { sync(); return; }
  if (id === 'export') { exportCsv(); return; }
  if (id === 'resync') {
    if (!confirm('Download your whole history again? This can take a few minutes.')) return;
    await idbClear(); await loadAll(); artistArt.clear(); render(); sync(); return;
  }
  if (id === 'wipe') {
    if (!confirm('Remove all scrobbles from this phone and forget your username and key?')) return;
    await idbClear(); await loadAll(); artistArt.clear();
    cfg.set('lf_user', null); cfg.set('lf_key', null); render(); return;
  }
  if (id === 'saveAcct') {
    const user = document.getElementById('user').value.trim();
    const key = document.getElementById('key').value.trim();
    const err = document.getElementById('setErr');
    if (!user || !key) { err.textContent = 'Enter both your username and API key.'; return; }
    e.target.disabled = true; err.textContent = 'Checking…';
    try {
      const j = await api('user.getinfo', { user }, key);
      cfg.set('lf_user', j.user.name || user); cfg.set('lf_key', key);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
      state.tab = 'home'; render(); sync();
    } catch (x) {
      err.textContent = x.message; e.target.disabled = false;
    }
  }
});
document.addEventListener('change', e => {
  if (e.target.id === 'from' || e.target.id === 'to') { state[e.target.id] = e.target.value; render(); }
});
// tooltips on bars: tap or hover
const tip = document.getElementById('tip');
function showTip(e) {
  const b = e.target.closest && e.target.closest('.b[data-tip]');
  if (!b) { tip.hidden = true; return; }
  const r = b.getBoundingClientRect();
  tip.textContent = b.dataset.tip; tip.hidden = false;
  tip.style.left = Math.min(window.innerWidth - 70, Math.max(70, r.left + r.width / 2)) + 'px';
  tip.style.top = (r.top + r.height - (b.querySelector('i').offsetHeight) - 4) + 'px';
}
document.addEventListener('pointerover', showTip);
document.addEventListener('pointerdown', showTip);
window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && cfg.user && cfg.key) sync({ quiet: true });
});
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

/* ---------- start ---------- */
(async function start() {
  applyTheme();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await loadAll();
  render();
  if (cfg.user && cfg.key) sync({ quiet: true });
})();
