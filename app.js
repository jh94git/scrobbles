/* Scrobbles: personal listening stats from ListenBrainz, worked out entirely on your phone. */
'use strict';

const API = 'https://api.listenbrainz.org/1';
const PAGE_SIZE = 1000;
const DAY = 86400;
const PLACEHOLDER_IMG = '2a96cbd8b46e442fc41c2b86b821562f';
const SEP = '\u0001';
// iOS system colours; '' means the default system blue for the current theme
const ACCENTS = ['', '#5e5ce6', '#bf5af2', '#ff375f', '#ff9f0a', '#30d158', '#40c8e0', '#ff453a'];
const ICON = {
  chev: '<span class="chev"><svg class="i" viewBox="0 0 8 14"><path d="M1 1l6 6-6 6"/></svg></span>',
  left: '<svg class="i" viewBox="0 0 24 24"><path d="M15 4l-8 8 8 8"/></svg>',
  right: '<svg class="i" viewBox="0 0 24 24"><path d="M9 4l8 8-8 8"/></svg>',
};

/* ---------- settings ---------- */
const cfg = {
  get user() { return localStorage.getItem('lb_user') || ''; },
  get token() { return localStorage.getItem('lb_token') || ''; },
  get theme() { return localStorage.getItem('theme') || 'system'; },
  get accent() { const a = localStorage.getItem('accent') || ''; return ACCENTS.includes(a) ? a : ''; },
  set(k, v) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); },
};

function applyTheme() {
  const t = cfg.theme === 'system'
    ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : cfg.theme;
  document.documentElement.dataset.theme = t;
  const st = document.documentElement.style;
  if (cfg.accent) { st.setProperty('--accent', cfg.accent); st.setProperty('--accent-soft', cfg.accent + '2e'); }
  else { st.removeProperty('--accent'); st.removeProperty('--accent-soft'); }
  document.querySelector('meta[name=theme-color]').content = t === 'light' ? '#f2f2f7' : '#000000';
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
let amb = new Map();   // artist name -> MusicBrainz artist id ('' = looked up, none found)
let ambDirty = false;
async function saveAmb() {
  if (!ambDirty) return;
  ambDirty = false;
  await idbPut('meta', [{ k: 'amb', m: [...amb] }]);
}

async function loadAll() {
  S = await idbAll('plays');
  S.sort((x, y) => x.t - y.t);
  keys = new Set(S.map(p => p.k));
  art = new Map((await idbAll('art')).map(r => [r.k, r.u]));
  const am = await idbGet('meta', 'amb');
  amb = new Map(am ? am.m : []);
  await loadExtras();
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

/* ---------- ListenBrainz API ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
class ApiError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

async function api(path, params = {}, { token = cfg.token, body = null, base = API, notFound = 'That ListenBrainz username was not found.' } = {}) {
  const qs = new URLSearchParams(params).toString();
  const headers = token ? { Authorization: 'Token ' + token } : {};
  if (body) headers['Content-Type'] = 'application/json';
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    let wait = 1000 * 2 ** attempt;
    try {
      const r = await fetch(base + path + (qs ? '?' + qs : ''), body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
      const left = +r.headers.get('X-RateLimit-Remaining');
      const resetIn = +r.headers.get('X-RateLimit-Reset-In');
      if (r.ok) {
        // slow down politely as we near the rate limit
        if (r.headers.has('X-RateLimit-Remaining') && left < 3 && resetIn) await sleep((resetIn + 1) * 1000);
        if (r.status === 204) return null;
        const txt = await r.text();
        return txt ? JSON.parse(txt) : null;
      }
      if (r.status === 404) throw new ApiError(404, notFound);
      if (r.status === 400) {
        let m = 'ListenBrainz could not handle that request.';
        try { const j = await r.json(); if (j && j.error) m = j.error; } catch (_) { /* keep default */ }
        throw new ApiError(400, m);
      }
      if (r.status === 401) throw new ApiError(401, 'That ListenBrainz user token is not valid. Copy it again from listenbrainz.org/settings, or leave it blank.');
      if (r.status === 429) { wait = ((resetIn || 10) + 1) * 1000; lastErr = new Error('ListenBrainz is rate limiting requests. Try again in a minute.'); }
      else lastErr = new Error('ListenBrainz returned HTTP ' + r.status);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      lastErr = lastErr || new Error('Network error. Check your connection.');
    }
    await sleep(wait);
  }
  throw lastErr;
}
const listensPath = user => '/user/' + encodeURIComponent(user) + '/listens';
const countPath = user => '/user/' + encodeURIComponent(user) + '/listen-count';

function coverUrl(m) {
  if (!m) return null;
  if (m.caa_release_mbid && m.caa_id) return `https://coverartarchive.org/release/${m.caa_release_mbid}/${m.caa_id}-250.jpg`;
  return null;
}
function makePlay(t, a, l, n) { return { k: t + SEP + a + SEP + n, t, a, l: l || '', n }; }

// ListenBrainz listen objects (API responses and export files)
function parseListens(listens) {
  const plays = [], arts = [];
  for (const x of listens || []) {
    const md = x.track_metadata || {};
    if (!x.listened_at || !md.artist_name || !md.track_name) continue;
    const t = typeof x.listened_at === 'number' ? x.listened_at : Math.floor(Date.parse(x.listened_at) / 1000);
    if (!t) continue;
    const p = makePlay(t, md.artist_name, md.release_name, md.track_name);
    plays.push(p);
    const u = coverUrl(md.mbid_mapping);
    if (u && p.l) arts.push({ k: p.a + SEP + p.l, u });
    const mb = (md.mbid_mapping && md.mbid_mapping.artist_mbids) || (md.additional_info && md.additional_info.artist_mbids);
    if (mb && mb[0] && !amb.has(p.a)) { amb.set(p.a, mb[0]); ambDirty = true; }
  }
  return { plays, arts };
}
// Last.fm recenttracks JSON pages (from export tools)
function parseLastfmTracks(tr) {
  const plays = [], arts = [];
  for (const x of tr || []) {
    if (!x.date || (x['@attr'] && x['@attr'].nowplaying)) continue;
    const a = (x.artist && (x.artist['#text'] || x.artist.name)) || '';
    if (!a || !x.name) continue;
    const p = makePlay(+x.date.uts, a, x.album && x.album['#text'], x.name);
    plays.push(p);
    const imgs = x.image || [];
    const big = imgs.find(i => i.size === 'extralarge') || imgs[imgs.length - 1];
    const u = big && big['#text'];
    if (u && !u.includes(PLACEHOLDER_IMG) && p.l) arts.push({ k: p.a + SEP + p.l, u });
  }
  return { plays, arts };
}

async function savePlays({ plays, arts }) {
  const fresh = addPlays(plays);
  await idbPut('plays', fresh);
  const newArt = arts.filter(x => !art.has(x.k));
  for (const x of newArt) art.set(x.k, x.u);
  await idbPut('art', newArt);
  if (newArt.length) artistArt.clear();
  return fresh;
}

/* ---------- sync ---------- */
let syncing = false;
async function sync({ quiet = false } = {}) {
  if (syncing || !cfg.user) return;
  syncing = true;
  const btn = document.getElementById('syncBtn');
  btn.disabled = true; btn.classList.add('spin');
  try {
    const user = cfg.user;
    const total = (await api(countPath(user))).payload.count || 0;
    let st = (await idbGet('meta', 'sync')) || null;
    if (st && st.user !== user.toLowerCase()) { await idbClear(); await loadAll(); st = null; }
    if (!st) st = { k: 'sync', user: user.toLowerCase(), phase: 'full' };
    const now = nowS();

    if (st.phase === 'full') {
      // walk backwards from the oldest listen we have; resumes if interrupted
      let maxTs = st.cursor || now + 1;
      showProgress(0, 'Starting download of your history…');
      for (;;) {
        const j = await api(listensPath(user), { count: PAGE_SIZE, max_ts: maxTs });
        const ls = j.payload.listens || [];
        if (!ls.length) break;
        await savePlays(parseListens(ls));
        const oldest = Math.min(...ls.map(x => x.listened_at));
        if (oldest >= maxTs) break;
        maxTs = oldest;
        st.cursor = maxTs;
        await idbPut('meta', [st]);
        showProgress(total ? S.length / total : 0, `Downloading history: ${fmt(S.length)} of ${fmt(total)} listens`);
        await sleep(250);
      }
      st = { k: 'sync', user: st.user, phase: 'done', lastSync: Date.now(), since: now };
    } else {
      // newest first, back to two weeks before our latest listen (late submissions)
      const lastT = S.length ? S[S.length - 1].t : 0;
      const stop = Math.max(0, Math.min(lastT, st.since || lastT) - 14 * DAY);
      let maxTs = now + 1, pages = 0;
      showProgress(0, 'Checking for new listens…');
      for (;;) {
        const j = await api(listensPath(user), { count: PAGE_SIZE, max_ts: maxTs });
        const ls = j.payload.listens || [];
        if (!ls.length) break;
        await savePlays(parseListens(ls));
        const oldest = Math.min(...ls.map(x => x.listened_at));
        pages++;
        showProgress(Math.min(1, (now - oldest) / Math.max(1, now - stop)), `Syncing (${pages} page${pages > 1 ? 's' : ''})`);
        if (oldest <= stop || oldest >= maxTs) break;
        maxTs = oldest;
        await sleep(250);
      }
      st.lastSync = Date.now(); st.since = now;
    }
    await idbPut('meta', [st]);
    await saveAmb();
    hideProgress();
    render();
  } catch (e) {
    console.error(e);
    showProgress(0, 'Sync stopped: ' + e.message, true);
    if (!quiet) setTimeout(hideProgress, 8000);
    render();
  } finally {
    syncing = false;
    btn.disabled = false; btn.classList.remove('spin');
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
  if (!rows.length) return '<div class="emptybox">No listens in this period.</div>';
  const max = rows[0][1];
  return '<ul class="list">' + rows.slice(0, limit).map(([k, n], i) => {
    const [a, x] = k.split(SEP);
    const t1 = kind === 'artists' ? a : x;
    const t2 = kind === 'artists' ? '' : a;
    let u = null;
    if (withImg) u = kind === 'artists' ? imgForArtist(a) : kind === 'albums' ? artFor(kind, k) : imgForTrack(a, x);
    const t = kind === 'artists' ? 'artist' : kind === 'albums' ? 'album' : 'track';
    return `<li class="item tap" data-t="${t}" data-a="${esc(a)}" data-x="${esc(x || '')}">
      <span class="rank">${i + 1}</span>${withImg ? thumb(u, t1) : ''}
      <div class="txt"><div class="t1">${esc(t1)}</div>${t2 ? `<div class="t2">${esc(t2)}</div>` : ''}
      <div class="bar" style="width:${(n / max * 100).toFixed(1)}%"></div></div>
      <span class="n">${fmt(n)}</span>${ICON.chev}</li>`;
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
function tile(k, v, extra = '') { return `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div>${extra}</div>`; }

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
  if (!cfg.user) { state.tab = 'settings'; }
  const page = state.stack[state.stack.length - 1];
  const scrollY = window.scrollY;
  asyncJobs.length = 0;
  let html;
  if (page) html = pageView(page);
  else if (state.tab === 'home') html = homeView();
  else if (state.tab === 'charts') html = chartsView();
  else if (state.tab === 'discover') html = discoverView();
  else if (state.tab === 'reports') html = reportsView();
  else html = settingsView();
  const names = { home: 'Scrobbles', charts: 'Charts', discover: 'Discover', reports: 'Reports', settings: 'Settings' };
  const title = page ? pageTitle(page) : names[state.tab];
  view().innerHTML = (page && pageHasHero(page) ? '' : `<h1 class="large">${esc(title)}</h1>`) + html;
  document.getElementById('title').textContent = title;
  const back = document.getElementById('back');
  back.hidden = !page;
  const prev = state.stack[state.stack.length - 2];
  const bl = prev ? pageTitle(prev) : names[state.tab];
  document.getElementById('backLabel').textContent = bl.length > 14 ? 'Back' : bl;
  if (syncing) window.scrollTo(0, scrollY);
  updateNavBar();
  runAsyncJobs();
}

function updateNavBar() {
  const p = state.stack[state.stack.length - 1];
  const hero = p && pageHasHero(p);
  document.getElementById('top').classList.toggle('scrolled', hero ? window.scrollY > 200 : window.scrollY > 36);
}
window.addEventListener('scroll', updateNavBar, { passive: true });

function needData() {
  return S.length ? '' : `<div class="empty">${syncing ? 'Downloading your history. Stats appear here as it arrives.' : 'No listens yet. Tap Sync to download your history, or import a file in Settings.'}</div>`;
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
    ${tile('Total listens', fmt(S.length), `<div class="d muted">since ${fmtDate(fromS(first))}</div>`)}
    ${tile('Today', fmt(today))}
    ${tile('This week', fmt(thisWeek), pct(thisWeek, lastWeekSoFar).replace('previous', 'last week so far'))}
    ${tile('Daily average', fmt(Math.round(S.length / days)))}
    ${tile('Current streak', st.cur + `<small>${st.cur === 1 ? 'day' : 'days'}</small>`)}
    ${tile('Longest streak', st.longest + `<small>${st.longest === 1 ? 'day' : 'days'}</small>`)}
  </div>`;

  h += funGridHtml();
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
  if (!otd.length) h += `<div class="card"><div class="emptybox">Nothing played on ${fmtDate(now, false)} in earlier years.</div></div>`;
  for (const [y, ps] of otd) {
    const tt = topOf(ps, 'tracks').slice(0, 3);
    h += `<div class="sechead">${y} · ${now.getFullYear() - y} year${now.getFullYear() - y > 1 ? 's' : ''} ago · ${fmt(ps.length)} listens</div><div class="card">
      <ul class="list">${tt.map(([k, n]) => { const [a, t] = k.split(SEP); return `<li class="item tap" data-t="track" data-a="${esc(a)}" data-x="${esc(t)}">${thumb(imgForTrack(a, t), t)}<div class="txt"><div class="t1">${esc(t)}</div><div class="t2">${esc(a)}</div></div><span class="n">${n > 1 ? '×' + n : ''}</span></li>`; }).join('')}</ul></div>`;
  }

  const recent = S.slice(-15).reverse();
  h += `<h2>Recent listens</h2><div class="card"><ul class="list">${recent.map(p => `<li class="item tap" data-t="track" data-a="${esc(p.a)}" data-x="${esc(p.n)}">${thumb(art.get(p.a + SEP + p.l), p.n)}<div class="txt"><div class="t1">${esc(p.n)}</div><div class="t2">${esc(p.a)}${p.l ? ' · ' + esc(p.l) : ''}</div></div><span class="n">${ago(p.t)}</span></li>`).join('')}</ul></div>`;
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
  h += `<div class="mutednote">${fmt(ps.length)} listens · ${fmt(rows.length)} ${state.chartKind}</div>`;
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
  const segs = `<div class="seg" data-set="repType">${['week', 'month', 'year', 'eras'].map(k => `<button data-v="${k}" class="${state.repType === k ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>`;
  if (state.repType === 'eras') return segs + erasView();
  let h = segs + `
    <div class="navper"><button id="prevPer" ${canPrev ? '' : 'disabled'} aria-label="Previous">${ICON.left}</button><b>${esc(label)}</b><button id="nextPer" ${state.repOff > 0 ? '' : 'disabled'} aria-label="Next">${ICON.right}</button></div>`;
  if (!ps.length) return h + '<div class="empty">No listens in this period.</div>';

  const fs = getFirstSeen();
  const artists = topOf(ps, 'artists');
  const newArtists = artists.filter(([a]) => fs.get(a) >= toS(s));
  const tracks = new Set(ps.map(p => p.a + SEP + p.n)).size;
  const nDays = Math.max(1, Math.ceil(elapsed / DAY));
  h += `<div class="tiles">
    ${tile('Listens', fmt(ps.length), pct(ps.length, prevCount).replace('previous', inProgress ? 'same point last ' + state.repType : 'last ' + state.repType))}
    ${tile('Per day', fmt(Math.round(ps.length / nDays)))}
    ${tile('Artists', fmt(artists.length))}
    ${tile('New artists', fmt(newArtists.length), `<div class="d muted">first time ever</div>`)}
    ${tile('Different tracks', fmt(tracks))}
    ${tile('Repeat plays', Math.round((1 - tracks / ps.length) * 100) + '%', `<div class="d muted">replays within the period</div>`)}
  </div>`;

  // timeline
  let vals = [], labs = [], tips = [], every = 1, cap;
  if (state.repType === 'year') {
    for (let m = 0; m < 12; m++) {
      const a = new Date(s.getFullYear(), m, 1), b = new Date(s.getFullYear(), m + 1, 1);
      const c = slice(toS(a), toS(b)).length;
      vals.push(c); labs.push(MON[m][0]); tips.push(`${MON[m]}: ${fmt(c)} listens`);
    }
    cap = 'Listens per month';
  } else {
    for (let d = new Date(s); d < e; d = addDays(d, 1)) {
      const c = slice(toS(d), toS(addDays(d, 1))).length;
      vals.push(c);
      labs.push(state.repType === 'week' ? DOW[(d.getDay() + 6) % 7] : String(d.getDate()));
      tips.push(`${fmtDate(d, false)}: ${fmt(c)} listens`);
    }
    every = state.repType === 'month' ? 5 : 1;
    cap = 'Listens per day';
  }
  h += `<h2>Activity</h2><div class="card pad">${barChart(vals, labs, tips, { every, caption: cap })}</div>`;

  // listening clock
  const hours = new Array(24).fill(0);
  for (const p of ps) hours[fromS(p.t).getHours()]++;
  const peak = hours.indexOf(Math.max(...hours));
  h += `<h2>Listening clock</h2><div class="card pad">${barChart(hours, hours.map((_, i) => String(i)), hours.map((v, i) => `${String(i).padStart(2, '0')}:00: ${fmt(v)} listens`), { every: 3, hl: peak, caption: `Busiest hour: ${String(peak).padStart(2, '0')}:00 to ${String((peak + 1) % 24).padStart(2, '0')}:00` })}</div>`;

  if (state.repType !== 'week') {
    const dow = new Array(7).fill(0);
    for (const p of ps) dow[(fromS(p.t).getDay() + 6) % 7]++;
    const pk = dow.indexOf(Math.max(...dow));
    h += `<h2>Day of the week</h2><div class="card pad">${barChart(dow, DOW, dow.map((v, i) => `${DOW[i]}: ${fmt(v)} listens`), { hl: pk, caption: `Busiest day: ${DOW[pk]}` })}</div>`;
  }

  h += `<h2>Top artists</h2><div class="card">${rankList(artists, 'artists', 5)}</div>`;
  h += `<h2>Top albums</h2><div class="card">${rankList(topOf(ps, 'albums'), 'albums', 5)}</div>`;
  h += `<h2>Top tracks</h2><div class="card">${rankList(topOf(ps, 'tracks'), 'tracks', 5)}</div>`;
  h += `<h2>New discoveries</h2><div class="card">${newArtists.length ? rankList(newArtists, 'artists', 5) : '<div class="emptybox">No new artists in this period.</div>'}</div>`;
  return h;
}

function settingsView() {
  const setup = !cfg.user;
  let h = '';
  if (setup) {
    h += `<p class="mutednote" style="font-size:15px">This app reads your listening history from ListenBrainz and works out your stats on this phone. All you need is your ListenBrainz username.</p>`;
  }
  h += `<div class="sechead">ListenBrainz account</div><div class="card">
    <div class="cell"><label for="user">Username</label><input id="user" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Required" value="${esc(cfg.user)}"></div>
    <div class="cell"><label for="token">User token</label><input id="token" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Optional" value="${esc(cfg.token)}"></div>
    <button class="cell primary" id="saveAcct">${setup ? 'Connect and Download History' : 'Save'}</button></div>
    <div id="setErr" class="err"></div>
    <div class="secfoot">The token is only needed if downloads get rate limited. Find it at listenbrainz.org/settings.</div>`;
  if (setup) return h;

  const themes = [['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']];
  h += `<div class="sechead">Appearance</div><div class="card pad">
    <div class="seg" data-set="theme" style="margin-bottom:4px">${themes.map(([k, l]) => `<button data-v="${k}" class="${cfg.theme === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="swatches">${ACCENTS.map(c => `<button data-accent="${c}" class="${cfg.accent === c ? 'on' : ''}" style="background:${c || 'var(--accent-default, #0a84ff)'}" aria-label="Accent colour ${c || 'blue'}"></button>`).join('')}</div></div>`;

  h += plexSettingsHtml();
  h += `<div class="sechead">Your data</div><div class="card">
    <div class="cell"><span class="lab">Listens on this iPhone</span><span class="val">${fmt(S.length)}</span></div>
    ${S.length ? `<div class="cell"><span class="lab">Oldest listen</span><span class="val">${fmtDate(fromS(S[0].t))}</span></div>` : ''}
    <div class="cell"><span class="lab">Last synced</span><span class="val" id="lastSync">Never</span></div></div>
  <div class="card" style="margin-top:16px">
    <button class="cell" id="export">Export as CSV</button>
    <label class="cell">Import History File…<input type="file" id="importFile" accept=".csv,.json,.jsonl,.txt,text/csv,application/json" hidden></label>
    <button class="cell" id="resync">Re-download Everything</button></div>
  <div id="importMsg" class="secfoot"></div>
  <div class="secfoot">Import adds older listens from a Last.fm export (CSV or JSON) or a ListenBrainz export. Duplicates are skipped. Re-downloading removes imported listens, so import again afterwards.</div>
  <div class="card" style="margin-top:24px"><button class="cell danger" id="wipe">Remove Data and Sign Out</button></div>`;
  h += `<p class="secfoot" style="text-align:center;margin-top:24px">Listening data from ListenBrainz. Cover art from the Cover Art Archive.</p>`;
  idbGet('meta', 'sync').then(st => {
    const el = document.getElementById('lastSync');
    if (el && st && st.lastSync) el.textContent = ago(Math.floor(st.lastSync / 1000));
  });
  return h;
}

/* ---------- file import ---------- */
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; if (row.some(v => v !== '')) rows.push(row); row = [];
    } else f += c;
  }
  row.push(f); if (row.some(v => v !== '')) rows.push(row);
  return rows;
}
function parseWhen(v) {
  v = String(v || '').trim();
  if (!v) return 0;
  if (/^\d+(\.\d+)?$/.test(v)) { const n = +v; return Math.floor(n > 1e11 ? n / 1000 : n); }
  // "31 Jan 2021 18:05" or "31 Jan 2021, 18:05" (Last.fm style, UTC)
  const m = v.match(/^(\d{1,2}) (\w{3})\w* (\d{4}),? (\d{1,2}):(\d{2})/);
  if (m) {
    const mi = MON.findIndex(x => x.toLowerCase() === m[2].slice(0, 3).toLowerCase());
    if (mi >= 0) return Math.floor(Date.UTC(+m[3], mi, +m[1], +m[4], +m[5]) / 1000);
  }
  const d = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) || !/\d:\d/.test(v) ? v : v.replace(' ', 'T') + 'Z');
  return isNaN(d) ? 0 : Math.floor(d / 1000);
}
function parseImport(text) {
  const trimmed = text.trim();
  if (trimmed[0] === '[' || trimmed[0] === '{') {
    let items = [];
    try {
      const j = JSON.parse(trimmed);
      const walk = v => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object') {
          if (v.track_metadata) items.push({ lb: v });
          else if (v.recenttracks) walk(v.recenttracks.track);
          else if (v.track && Array.isArray(v.track)) walk(v.track);
          else if (v.date && v.artist) items.push({ lf: v });
          else Object.values(v).forEach(x => { if (x && typeof x === 'object') walk(x); });
        }
      };
      walk(j);
    } catch (_) {
      // JSON lines (ListenBrainz export)
      for (const line of trimmed.split('\n')) { try { const v = JSON.parse(line); if (v.track_metadata) items.push({ lb: v }); } catch (__) { /* skip */ } }
    }
    const a = parseListens(items.filter(x => x.lb).map(x => x.lb));
    const b = parseLastfmTracks(items.filter(x => x.lf).map(x => x.lf));
    return { plays: a.plays.concat(b.plays), arts: a.arts.concat(b.arts) };
  }
  const rows = parseCsv(text);
  if (!rows.length) return { plays: [], arts: [] };
  const head = rows[0].map(h => h.trim().toLowerCase());
  const find = names => head.findIndex(h => names.includes(h));
  let ia = find(['artist', 'artist_name', 'artist name']);
  let il = find(['album', 'release', 'release_name', 'album name']);
  let it = find(['track', 'track_name', 'song', 'title', 'name', 'track name']);
  let iw = find(['utc_time', 'unix', 'uts', 'timestamp', 'date', 'time', 'listened_at', 'played_at', 'date_utc']);
  let body = rows.slice(1);
  if (ia < 0 || it < 0 || iw < 0) {
    // headerless Last.fm CSV: artist, album, track, date
    if (rows[0].length >= 4 && parseWhen(rows[0][3])) { ia = 0; il = 1; it = 2; iw = 3; body = rows; }
    else throw new Error('Could not find artist, track and date columns in this file.');
  }
  const plays = [];
  for (const r of body) {
    const t = parseWhen(r[iw]);
    if (t && r[ia] && r[it]) plays.push(makePlay(t, r[ia].trim(), il >= 0 ? (r[il] || '').trim() : '', r[it].trim()));
  }
  return { plays, arts: [] };
}
async function importFile(file) {
  const msg = document.getElementById('importMsg');
  msg.textContent = 'Reading ' + file.name + '…';
  try {
    const parsed = parseImport(await file.text());
    if (!parsed.plays.length) throw new Error('No listens found in this file.');
    const fresh = await savePlays(parsed);
    await saveAmb();
    render();
    const m = document.getElementById('importMsg');
    if (m) m.textContent = `Added ${fmt(fresh.length)} listens (${fmt(parsed.plays.length - fresh.length)} were already here).`;
  } catch (e) {
    msg.textContent = 'Import failed: ' + e.message;
  }
}

async function exportCsv() {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = ['utc_time,unix,artist,album,track'];
  for (const p of S) lines.push([new Date(p.t * 1000).toISOString(), p.t, q(p.a), q(p.l), q(p.n)].join(','));
  const name = `listens-${cfg.user}-${new Date().toISOString().slice(0, 10)}.csv`;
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
    if (!cfg.user) return;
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
  const it = e.target.closest('.tap');
  if (it) {
    const d = it.dataset;
    openPage({ t: d.t || 'artist', a: d.a || '', x: d.x || '', m: d.m || '' });
    return;
  }
  const id = (e.target.closest('button[id]') || e.target).id;
  if (id === 'back') { const p = state.stack.pop(); render(); window.scrollTo(0, (p && p.y) || 0); return; }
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
    if (!confirm('Remove all listens from this phone and forget your username?')) return;
    await idbClear(); await loadAll(); artistArt.clear();
    cfg.set('lb_user', null); cfg.set('lb_token', null); render(); return;
  }
  if (id === 'saveAcct') {
    const user = document.getElementById('user').value.trim();
    const token = document.getElementById('token').value.trim();
    const err = document.getElementById('setErr');
    if (!user) { err.textContent = 'Enter your ListenBrainz username.'; return; }
    e.target.disabled = true; err.textContent = 'Checking…';
    try {
      const j = await api(countPath(user), {}, { token });
      if (token) await api('/validate-token', {}, { token }).then(v => { if (!v.valid) throw new ApiError(401, 'That user token is not valid. Copy it again from listenbrainz.org/settings, or leave it blank.'); });
      cfg.set('lb_user', (j.payload && j.payload.user_id) || user); cfg.set('lb_token', token || null);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
      state.tab = 'home'; render(); sync();
    } catch (x) {
      err.textContent = x.message; e.target.disabled = false;
    }
  }
});
document.addEventListener('change', e => {
  if (e.target.id === 'from' || e.target.id === 'to') { state[e.target.id] = e.target.value; render(); }
  if (e.target.id === 'importFile' && e.target.files[0]) importFile(e.target.files[0]);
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
  if (document.visibilityState === 'visible' && cfg.user) sync({ quiet: true });
});
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

function openPage(p) {
  if (p.t === 'wrapped') { openWrapped(+p.x || undefined); return; }
  const cur = state.stack[state.stack.length - 1];
  if (cur && cur.t === p.t && cur.a === p.a && cur.x === p.x) return;
  p.y = window.scrollY; // where to return to
  state.stack.push(p);
  render(); window.scrollTo(0, 0);
}

/* ---------- start ---------- */
document.addEventListener('DOMContentLoaded', async function start() {
  applyTheme();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await loadAll();
  render();
  if (cfg.user) sync({ quiet: true });
});
