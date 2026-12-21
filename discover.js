/* Scrobbles: detail pages, eras, smart playlists and the Discover tab. Loaded after app.js. */
'use strict';

const MB = 'https://musicbrainz.org/ws/2';
const caa = (rel, id, size = 250) => (rel && id ? `https://coverartarchive.org/release/${rel}/${id}-${size}.jpg` : null);
const mbidFromUrl = u => (String(u || '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) || [])[0] || '';
// "Song (2011 Remaster)" and "Song - Live" count as the same song for "have I heard this?"
const norm = s => String(s || '').toLowerCase().replace(/\s*[([].*?[)\]]/g, '').replace(/\s+-\s+.*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/* ---------- blocks that load from the network after the page renders ---------- */
const asyncJobs = [];
const asyncCache = new Map(); // key -> { html, at }
const inflight = new Map();
const ASYNC_TTL = 30 * 60 * 1000;

function asyncBlock(key, loader, { title = '', loading = 'Loading…', more = '' } = {}) {
  const c = asyncCache.get(key);
  const fresh = c && Date.now() - c.at < ASYNC_TTL;
  if (fresh && c.html == null) return '';
  if (!fresh) asyncJobs.push({ key, loader });
  const body = fresh ? c.html : `<div class="emptybox"><span class="spinner"></span>${esc(loading)}</div>`;
  return `<div data-asyncwrap="${esc(key)}">${title ? `<h2>${esc(title)}${more}</h2>` : ''}<div class="card" data-async="${esc(key)}">${body}</div></div>`;
}
function runAsyncJobs() {
  for (const { key, loader } of asyncJobs.splice(0)) {
    let p = inflight.get(key);
    if (!p) {
      p = Promise.resolve().then(loader).then(
        html => { asyncCache.set(key, { html, at: Date.now() }); return html; },
        err => {
          console.error(err);
          return `<div class="emptybox">${esc(err.message || 'Could not load this.')}<br><button class="linkbtn" data-retry="${esc(key)}">Try Again</button></div>`;
        }).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    p.then(html => {
      document.querySelectorAll('[data-asyncwrap]').forEach(w => {
        if (w.dataset.asyncwrap !== key) return;
        if (html == null) { w.remove(); return; }
        w.querySelector('[data-async]').innerHTML = html;
      });
    });
  }
}

/* ---------- MusicBrainz artist IDs (needed for the discovery APIs) ---------- */
let mbChain = Promise.resolve();
function mbFetch(url) {
  // MusicBrainz allows about one request a second
  const p = mbChain.then(() => fetch(url, { headers: { Accept: 'application/json' } })).then(r => {
    if (!r.ok) throw new Error('MusicBrainz returned HTTP ' + r.status);
    return r.json();
  });
  mbChain = p.catch(() => {}).then(() => sleep(1100));
  return p;
}
async function artistMbid(name, hint) {
  if (hint) { if (!amb.get(name)) { amb.set(name, hint); ambDirty = true; } return hint; }
  if (amb.has(name)) return amb.get(name) || null;
  const q = 'artist:"' + name.replace(/["\\]/g, ' ') + '"';
  const j = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(q)}&fmt=json&limit=5`);
  const list = j.artists || [];
  const lower = name.toLowerCase();
  const best = list.find(x => x.name.toLowerCase() === lower) || (list[0] && list[0].score >= 95 ? list[0] : null);
  amb.set(name, best ? best.id : '');
  ambDirty = true; saveAmb();
  return best ? best.id : null;
}

/* ---------- local lookups ---------- */
let countsMemo = { n: -1 };
function libCounts() {
  if (countsMemo.n !== S.length) {
    const artists = new Map(), heard = new Set();
    for (const p of S) {
      artists.set(p.a.toLowerCase(), (artists.get(p.a.toLowerCase()) || 0) + 1);
      heard.add(p.a.toLowerCase() + SEP + norm(p.n));
    }
    countsMemo = { n: S.length, artists, heard };
  }
  return countsMemo;
}
const playsOfArtist = name => libCounts().artists.get(String(name).toLowerCase()) || 0;
const heardTrack = (a, n) => libCounts().heard.has(String(a).toLowerCase() + SEP + norm(n));

function row({ img, label, t1, t2, right = '', tap = null, badge = '' }) {
  const attrs = tap ? ` class="item tap" data-t="${tap.t}" data-a="${esc(tap.a)}" data-x="${esc(tap.x || '')}" data-m="${esc(tap.m || '')}"` : ' class="item"';
  return `<li${attrs}>${thumb(img, label || t1)}<div class="txt"><div class="t1">${badge ? `<span class="badge">${esc(badge)}</span>` : ''}${esc(t1)}</div>${t2 ? `<div class="t2">${esc(t2)}</div>` : ''}</div>${right ? `<span class="n">${right}</span>` : ''}${tap ? ICON.chev : ''}</li>`;
}
const list = rows => `<ul class="list">${rows.join('')}</ul>`;
const yearBars = ps => {
  const y0 = fromS(S[0].t).getFullYear(), y1 = new Date().getFullYear();
  const years = [], vals = [];
  for (let y = y0; y <= y1; y++) { years.push(y); vals.push(0); }
  for (const p of ps) vals[fromS(p.t).getFullYear() - y0]++;
  return barChart(vals, years.map(y => "'" + String(y).slice(2)), vals.map((v, i) => `${years[i]}: ${fmt(v)} listens`), { every: Math.max(1, Math.ceil(years.length / 8)) });
};
function peakMonth(ps) {
  const m = new Map();
  for (const p of ps) { const d = fromS(p.t); const k = d.getFullYear() * 12 + d.getMonth(); m.set(k, (m.get(k) || 0) + 1); }
  let best = null, n = 0;
  for (const [k, c] of m) if (c > n) { best = k; n = c; }
  return best == null ? '' : MON[best % 12] + ' ' + Math.floor(best / 12);
}
function hero(img, title, sub, link) {
  return `<div class="hero">${img ? `<img src="${esc(img)}" alt="">` : `<div class="ph">${esc(title.charAt(0).toUpperCase())}</div>`}
    <h1>${esc(title)}</h1>${link || ''}${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;
}
const artistLink = a => `<button class="herolink tap" data-t="artist" data-a="${esc(a)}">${esc(a)}</button>`;

/* ---------- pages ---------- */
const pageHasHero = p => p.t === 'artist' || p.t === 'album' || p.t === 'track';
function pageTitle(p) {
  if (p.t === 'taste') return 'Your Taste';
  if (p.t === 'milestones') return 'Milestones';
  if (p.t === 'list') return (SMART[p.x] || {}).name || 'Playlist';
  if (p.t === 'album' || p.t === 'track') return p.x;
  return p.a;
}
function pageView(p) {
  if (p.t === 'album') return albumView(p.a, p.x);
  if (p.t === 'track') return trackView(p.a, p.x);
  if (p.t === 'list') return smartView(p.x);
  if (p.t === 'pl') return lbPlaylistView(p.x, p.a);
  if (p.t === 'taste') return tasteView();
  if (p.t === 'milestones') return milestonesView();
  return artistView(p.a, p.m);
}

function artistView(a, m) {
  const ps = S.filter(p => p.a === a);
  let h;
  if (ps.length) {
    const rank = topOf(S, 'artists').findIndex(([k]) => k === a) + 1;
    h = hero(imgForArtist(a), a, `#${rank} of all time`);
    const last30 = ps.filter(p => p.t >= nowS() - 30 * DAY).length;
    h += `<div class="tiles">${tile('Listens', fmt(ps.length))}${tile('Last 30 days', fmt(last30))}
      ${tile('First listen', fmtDate(fromS(ps[0].t), false) + `<small>${fromS(ps[0].t).getFullYear()}</small>`)}${tile('Last listen', ago(ps[ps.length - 1].t))}</div>`;
    h += `<h2>Listens per year</h2><div class="card pad">${yearBars(ps)}</div>`;
    h += `<h2>Top tracks</h2><div class="card">${rankList(topOf(ps, 'tracks'), 'tracks', 10)}</div>`;
    h += `<h2>Top albums</h2><div class="card">${rankList(topOf(ps, 'albums'), 'albums', 5)}</div>`;
  } else {
    h = hero(null, a, 'New to you: you haven\'t played this artist yet');
  }
  h += asyncBlock('sim:' + a, () => similarArtists(a, m), { title: 'Similar artists', loading: 'Finding similar artists…' });
  h += asyncBlock('pop:' + a, () => popularTracks(a, m, ps.length > 0), { title: ps.length ? 'Popular tracks you haven\'t played' : 'Popular tracks' });
  return h;
}

async function similarArtists(a, m) {
  const mbid = await artistMbid(a, m);
  if (!mbid) return '<div class="emptybox">Couldn\'t find this artist on MusicBrainz.</div>';
  const data = await api('/lb-radio/artist/' + mbid,
    { mode: 'easy', max_similar_artists: 15, max_recordings_per_artist: 1, pop_begin: 0, pop_end: 100 },
    { notFound: 'No similar artists found.' });
  const sims = [];
  for (const [k, recs] of Object.entries(data || {})) {
    if (k === mbid || !recs || !recs.length) continue;
    sims.push({ mbid: k, name: recs[0].similar_artist_name, rec: recs[0].recording_mbid });
  }
  if (!sims.length) return '<div class="emptybox">ListenBrainz has no similar artists for this one yet.</div>';
  const meta = await recordingMeta(sims.map(s => s.rec)).catch(() => ({}));
  return list(sims.slice(0, 12).map(s => {
    const md = meta[s.rec] || {};
    const rel = md.release || {};
    const n = playsOfArtist(s.name);
    if (!amb.get(s.name)) { amb.set(s.name, s.mbid); ambDirty = true; }
    return row({
      img: (n && imgForArtist(s.name)) || caa(rel.caa_release_mbid, rel.caa_id), t1: s.name,
      t2: n ? `You've played ${fmt(n)} time${n > 1 ? 's' : ''}` : `New to you${md.recording && md.recording.name ? ' · try “' + md.recording.name + '”' : ''}`,
      tap: { t: 'artist', a: s.name, m: s.mbid }, badge: plexHasArtist(s.name) ? 'In Plex' : '',
    });
  }));
}

async function popularTracks(a, m, known) {
  const mbid = await artistMbid(a, m);
  if (!mbid) return null;
  const recs = await api('/popularity/top-recordings-for-artist/' + mbid, {}, { notFound: 'No popular tracks found.' }) || [];
  const rows = recs.filter(r => !known || !heardTrack(a, r.recording_name)).slice(0, 10);
  if (!rows.length) return known ? '<div class="emptybox">You\'ve heard all of this artist\'s most popular tracks.</div>' : '<div class="emptybox">No popular tracks found.</div>';
  return list(rows.map(r => row({
    img: caa(r.caa_release_mbid, r.caa_id), t1: r.recording_name,
    t2: [r.release_name, r.total_user_count ? fmt(r.total_user_count) + ' listeners' : ''].filter(Boolean).join(' · '),
    badge: plexBadge(a, r.release_name),
  })));
}

async function recordingMeta(mbids) {
  const ids = [...new Set(mbids.filter(Boolean))];
  if (!ids.length) return {};
  return (await api('/metadata/recording/', {}, { body: { recording_mbids: ids, inc: 'artist release' } })) || {};
}

function albumView(a, l) {
  const ps = S.filter(p => p.a === a && p.l === l);
  const img = art.get(a + SEP + l);
  if (!ps.length) return hero(img, l, '', artistLink(a)) + '<div class="empty">No listens for this album.</div>';
  const rank = topOf(S, 'albums').findIndex(([k]) => k === a + SEP + l) + 1;
  let h = hero(img, l, `#${rank} album of all time`, artistLink(a));
  const tracks = topOf(ps, 'tracks');
  h += `<div class="tiles">${tile('Listens', fmt(ps.length))}${tile('Tracks played', fmt(tracks.length))}
    ${tile('First listen', fmtDate(fromS(ps[0].t), false) + `<small>${fromS(ps[0].t).getFullYear()}</small>`)}${tile('Last listen', ago(ps[ps.length - 1].t))}</div>`;
  h += `<h2>Tracks</h2><div class="card">${rankList(tracks, 'tracks', 50, false)}</div>`;
  h += `<h2>Listens per year</h2><div class="card pad">${yearBars(ps)}</div>`;
  return h;
}

function trackView(a, n) {
  const ps = S.filter(p => p.a === a && p.n === n);
  const img = imgForTrack(a, n);
  if (!ps.length) return hero(img, n, '', artistLink(a)) + '<div class="empty">No listens for this track.</div>';
  const rank = topOf(S, 'tracks').findIndex(([k]) => k === a + SEP + n) + 1;
  let h = hero(img, n, `#${rank} track of all time`, artistLink(a));
  h += `<div class="tiles">${tile('Listens', fmt(ps.length))}${tile('Peak month', esc(peakMonth(ps)))}
    ${tile('First listen', fmtDate(fromS(ps[0].t), false) + `<small>${fromS(ps[0].t).getFullYear()}</small>`)}${tile('Last listen', ago(ps[ps.length - 1].t))}</div>`;
  h += `<h2>Listens per year</h2><div class="card pad">${yearBars(ps)}</div>`;
  const hours = new Array(24).fill(0);
  for (const p of ps) hours[fromS(p.t).getHours()]++;
  const peak = hours.indexOf(Math.max(...hours));
  h += `<h2>When you play it</h2><div class="card pad">${barChart(hours, hours.map((_, i) => String(i)), hours.map((v, i) => `${String(i).padStart(2, '0')}:00: ${fmt(v)} listens`), { every: 3, hl: peak, caption: `Most often around ${String(peak).padStart(2, '0')}:00` })}</div>`;
  const albums = topOf(ps, 'albums');
  if (albums.length) h += `<h2>Albums</h2><div class="card">${rankList(albums, 'albums', 10)}</div>`;
  return h;
}

/* ---------- listening eras ---------- */
function erasView() {
  const nd = needData(); if (nd) return nd;
  const months = new Map(); // yyyy*12+m -> Map(artist -> count)
  for (const p of S) {
    const d = fromS(p.t), k = d.getFullYear() * 12 + d.getMonth();
    let m = months.get(k); if (!m) months.set(k, m = new Map());
    m.set(p.a, (m.get(p.a) || 0) + 1);
  }
  const keys = [...months.keys()].sort((x, y) => x - y);
  const tops = keys.map(k => {
    const m = months.get(k); let a = '', n = 0, tot = 0;
    for (const [x, c] of m) { tot += c; if (c > n) { a = x; n = c; } }
    return { k, a, n, tot };
  });
  // join months in a row where the same artist was on top
  const eras = [];
  for (const t of tops) {
    const last = eras[eras.length - 1];
    if (last && last.a === t.a && last.end === t.k - 1) { last.end = t.k; last.n += t.n; last.tot += t.tot; }
    else eras.push({ a: t.a, start: t.k, end: t.k, n: t.n, tot: t.tot });
  }
  const mname = k => MON[k % 12] + ' ' + Math.floor(k / 12);
  const big = eras.filter(e => e.end > e.start || e.n / e.tot >= 0.25).reverse();
  let h = `<p class="mutednote">An era is a run of months where one artist was your most played. Longer and more dominant runs show here.</p>`;
  h += `<h2>Your eras</h2><div class="card">${big.length ? list(big.slice(0, 40).map(e => {
    const len = e.end - e.start + 1;
    return row({ img: imgForArtist(e.a), t1: `${e.a} era`, t2: `${e.start === e.end ? mname(e.start) : mname(e.start) + ' – ' + mname(e.end)} · ${len} month${len > 1 ? 's' : ''}`,
      right: Math.round(e.n / e.tot * 100) + '%', tap: { t: 'artist', a: e.a } });
  })) : '<div class="emptybox">Not enough history yet.</div>'}</div>`;
  // artist of each year
  const years = new Map();
  for (const p of S) {
    const y = fromS(p.t).getFullYear();
    let m = years.get(y); if (!m) years.set(y, m = new Map());
    m.set(p.a, (m.get(p.a) || 0) + 1);
  }
  h += `<h2>Artist of the year</h2><div class="card">${list([...years.keys()].sort((x, y) => y - x).map(y => {
    let a = '', n = 0; for (const [x, c] of years.get(y)) if (c > n) { a = x; n = c; }
    return row({ img: imgForArtist(a), t1: a, t2: String(y), right: fmt(n), tap: { t: 'artist', a } });
  }))}</div>`;
  return h;
}

/* ---------- smart playlists from your own history ---------- */
function trackCounts(ps) {
  const m = new Map();
  for (const p of ps) {
    const k = p.a + SEP + p.n;
    const e = m.get(k);
    if (e) { e.c++; if (p.t > e.last) e.last = p.t; } else m.set(k, { a: p.a, n: p.n, c: 1, last: p.t, first: p.t });
  }
  return m;
}
const SMART = {
  obsessions: {
    name: 'Recent Obsessions', desc: 'What you can\'t stop playing in the last 30 days.', colour: '#ff375f',
    build() {
      return [...trackCounts(slice(nowS() - 30 * DAY, nowS() + 1)).values()].filter(e => e.c >= 3)
        .sort((x, y) => y.c - x.c).slice(0, 30).map(e => ({ ...e, sub: `${e.a} · ${e.c} plays this month` }));
    },
  },
  rising: {
    name: 'On the Rise', desc: 'Tracks you\'re playing much more in the last 60 days than the 60 before.', colour: '#30d158',
    build() {
      const now = nowS();
      const recent = trackCounts(slice(now - 60 * DAY, now + 1)), before = trackCounts(slice(now - 120 * DAY, now - 60 * DAY));
      return [...recent.values()].map(e => ({ ...e, prev: (before.get(e.a + SEP + e.n) || { c: 0 }).c }))
        .filter(e => e.c >= 3 && e.c >= 2 * e.prev + 2).sort((x, y) => (y.c - y.prev) - (x.c - x.prev)).slice(0, 30)
        .map(e => ({ ...e, sub: `${e.a} · ${e.prev} → ${e.c} plays` }));
    },
  },
  forgotten: {
    name: 'Forgotten Favourites', desc: 'Tracks you played a lot but haven\'t heard in six months or more.', colour: '#ff9f0a',
    build() {
      const cut = nowS() - 182 * DAY;
      return [...trackCounts(S).values()].filter(e => e.c >= 8 && e.last < cut).sort((x, y) => y.c - x.c).slice(0, 40)
        .map(e => ({ ...e, sub: `${e.a} · ${e.c} plays · last ${fmtDate(fromS(e.last))}` }));
    },
  },
  blasts: {
    name: 'Blasts from the Past', desc: 'Artists you loved but haven\'t played in over a year.', colour: '#bf5af2', artists: true,
    build() {
      const m = new Map();
      for (const p of S) { const e = m.get(p.a); if (e) { e.c++; e.last = p.t; } else m.set(p.a, { a: p.a, c: 1, last: p.t }); }
      const cut = nowS() - 365 * DAY;
      return [...m.values()].filter(e => e.c >= 20 && e.last < cut).sort((x, y) => y.c - x.c).slice(0, 40)
        .map(e => ({ ...e, sub: `${fmt(e.c)} listens · last played ${MON[fromS(e.last).getMonth()]} ${fromS(e.last).getFullYear()}` }));
    },
  },
  yearsago: {
    name: 'This Month, Years Ago', desc: 'Your most played tracks in this calendar month in earlier years.', colour: '#40c8e0',
    build() {
      const now = new Date(), month = now.getMonth(), ps = [];
      for (let y = now.getFullYear() - 1; y >= (S.length ? fromS(S[0].t).getFullYear() : y + 1); y--)
        for (const p of slice(toS(new Date(y, month, 1)), toS(new Date(y, month + 1, 1)))) ps.push(p);
      return [...trackCounts(ps).values()].sort((x, y) => y.c - x.c).slice(0, 30)
        .map(e => ({ ...e, sub: `${e.a} · ${e.c} plays in ${MON[month]} ${fromS(e.last).getFullYear()}${fromS(e.first).getFullYear() !== fromS(e.last).getFullYear() ? ' and earlier' : ''}` }));
    },
  },
  afterdark: {
    name: 'After Dark', desc: 'Your late-night tracks, played between 10 pm and 4 am over the last year.', colour: '#5e5ce6',
    build() {
      const ps = slice(nowS() - 365 * DAY, nowS() + 1).filter(p => { const h = fromS(p.t).getHours(); return h >= 22 || h < 4; });
      return [...trackCounts(ps).values()].filter(e => e.c >= 2).sort((x, y) => y.c - x.c).slice(0, 30).map(e => ({ ...e, sub: `${e.a} · ${e.c} late plays` }));
    },
  },
  weekend: {
    name: 'Weekend Favourites', desc: 'What you play most on Saturdays and Sundays over the last year.', colour: '#ffd60a',
    build() {
      const ps = slice(nowS() - 365 * DAY, nowS() + 1).filter(p => { const d = fromS(p.t).getDay(); return d === 0 || d === 6; });
      return [...trackCounts(ps).values()].filter(e => e.c >= 2).sort((x, y) => y.c - x.c).slice(0, 30).map(e => ({ ...e, sub: `${e.a} · ${e.c} weekend plays` }));
    },
  },
  deepcuts: {
    name: 'Deep Cuts', desc: 'Tracks by your 15 favourite artists that you\'ve only played once or twice.', colour: '#64d2ff',
    build() {
      const topA = topOf(S, 'artists').slice(0, 15).map(([a]) => a);
      const rank = new Map(topA.map((a, i) => [a, i]));
      return [...trackCounts(S.filter(p => rank.has(p.a))).values()].filter(e => e.c <= 2)
        .sort((x, y) => rank.get(x.a) - rank.get(y.a) || y.last - x.last).slice(0, 40)
        .map(e => ({ ...e, sub: `${e.a} · played ${e.c === 1 ? 'once' : 'twice'}` }));
    },
  },
};
const smartMemo = new Map();
function smartRows(id) {
  const c = smartMemo.get(id);
  if (c && c.n === S.length) return c.rows;
  const rows = SMART[id].build();
  smartMemo.set(id, { n: S.length, rows });
  return rows;
}
function smartRowHtml(id, e) {
  if (SMART[id].artists) return row({ img: imgForArtist(e.a), t1: e.a, t2: e.sub, tap: { t: 'artist', a: e.a } });
  return row({ img: imgForTrack(e.a, e.n), t1: e.n, t2: e.sub, tap: { t: 'track', a: e.a, x: e.n } });
}
function smartView(id) {
  const sp = SMART[id];
  if (!sp) return '<div class="empty">Playlist not found.</div>';
  const rows = smartRows(id);
  let h = `<p class="mutednote">${esc(sp.desc)}</p>`;
  if (!rows.length) return h + '<div class="card"><div class="emptybox">Nothing fits this playlist yet.</div></div>';
  h += `<div class="mutednote">${rows.length} ${sp.artists ? 'artists' : 'tracks'}</div>`;
  h += `<div class="card">${list(rows.map(e => smartRowHtml(id, e)))}</div>`;
  h += `<div class="card" style="margin-top:16px"><button class="cell" id="shareList" data-list="${id}">Share as Text</button></div>`;
  return h;
}
async function shareList(id) {
  const sp = SMART[id], rows = smartRows(id);
  const text = sp.name + '\n\n' + rows.map((e, i) => `${i + 1}. ${sp.artists ? e.a : e.a + ' – ' + e.n}`).join('\n');
  try {
    if (navigator.share) { await navigator.share({ title: sp.name, text }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); alert('Copied to clipboard.'); } catch (_) { /* ignore */ }
}

/* ---------- Discover tab ---------- */
const COLOURS = ['e53935', 'fb8c00', 'fdd835', '7cb342', '00897b', '039be5', '3949ab', '8e24aa', 'd81b60', '6d4c41', '212121', 'eeeeee'];
Object.assign(state, { radioPrompt: '', radioMode: 'easy', radioRun: '', colour: '' });

function discoverView() {
  const nd = needData(); if (nd) return nd;
  const u = cfg.user;
  let h = '<h2>From your history</h2><div class="smartgrid">';
  for (const [id, sp] of Object.entries(SMART)) {
    const n = smartRows(id).length;
    h += `<button class="smart tap${n ? '' : ' none'}" data-t="list" data-x="${id}" style="--c:${sp.colour}"><b>${esc(sp.name)}</b><span>${n} ${sp.artists ? 'artists' : 'tracks'}</span></button>`;
  }
  h += '</div>';

  h += asyncBlock('made:' + u, madeForYou, { title: 'Made for you', loading: 'Loading your ListenBrainz playlists…' });
  h += asyncBlock('recs:' + u, recommended, { title: 'Recommended tracks', loading: 'Loading recommendations…' });
  h += asyncBlock('fresh:' + u, freshReleases, { title: 'New releases from your artists', loading: 'Loading new releases…' });
  h += asyncBlock('missing:' + u, missingTracks, { title: 'Popular tracks you\'ve missed', loading: 'Checking your favourite artists…' });

  // radio
  const top3 = topOf(slice(nowS() - 90 * DAY, nowS() + 1), 'artists').slice(0, 3).map(([a]) => a);
  const chips = [...top3.map(a => `artist:(${a})`), 'tag:(shoegaze)', 'tag:(jazz)', `stats:${u}`, `recs:${u}`];
  h += `<h2>Radio</h2><div class="card pad">
    <p class="muted small" style="margin:0 0 10px">Make a playlist from a prompt. Use <b>artist:(name)</b>, <b>tag:(genre)</b>, <b>stats:username</b> or <b>recs:username</b>, and combine them with <b>and</b> / <b>or</b>.</p>
    <div class="searchbox"><input id="radioPrompt" placeholder="artist:(Radiohead)" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(state.radioPrompt)}"><button class="btn" id="radioGo">Go</button></div>
    <div class="chips">${chips.map(c => `<button class="chip" data-prompt="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div class="seg" data-set="radioMode" style="margin:10px 0 0">${[['easy', 'Familiar'], ['medium', 'Mixed'], ['hard', 'Adventurous']].map(([k, l]) => `<button data-v="${k}" class="${state.radioMode === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>`;
  if (state.radioRun) h += asyncBlock('radio:' + state.radioMode + ':' + state.radioRun, () => radio(state.radioRun, state.radioMode), { loading: 'Building your radio… this can take a few seconds.' });

  // colour
  h += `<h2>Discover by colour</h2><div class="card pad"><div class="colours">${COLOURS.map(c => `<button data-colour="${c}" class="${state.colour === c ? 'on' : ''}" style="background:#${c}" aria-label="Colour ${c}"></button>`).join('')}</div>
    <p class="muted small" style="margin:8px 0 0">Albums whose covers match the colour you pick.</p></div>`;
  if (state.colour) h += asyncBlock('colour:' + state.colour, () => byColour(state.colour), { loading: 'Finding covers…' });
  h += `<p class="secfoot" style="text-align:center;margin-top:24px">Recommendations, playlists, radio and releases from ListenBrainz.</p>`;
  return h;
}

async function madeForYou() {
  const j = await api(`/user/${encodeURIComponent(cfg.user)}/playlists/createdfor`, { count: 25 });
  const pls = ((j && j.playlists) || []).map(x => x.playlist).filter(Boolean);
  if (!pls.length) return '<div class="emptybox">No playlists yet. ListenBrainz makes Weekly Jams and Weekly Exploration once it has a few weeks of your listens.</div>';
  // newest of each kind ("Weekly Jams for x, week of …" -> "Weekly Jams")
  const seen = new Set(), keep = [];
  for (const p of pls.sort((x, y) => String(y.date).localeCompare(String(x.date)))) {
    const kind = String(p.title).split(/ for /i)[0];
    if (seen.has(kind) && keep.length >= 4) continue;
    seen.add(kind); keep.push(p);
    if (keep.length >= 8) break;
  }
  const short = t => String(t).split(/ for /i)[0];
  return list(keep.map(p => row({ img: null, label: '♫', t1: short(p.title), t2: p.date ? 'Made ' + fmtDate(new Date(p.date)) : '', tap: { t: 'pl', a: short(p.title), x: mbidFromUrl(p.identifier) } })));
}

function jspfRows(tracks) {
  return tracks.map(tr => {
    const ext = (tr.extension && tr.extension['https://musicbrainz.org/doc/jspf#track']) || {};
    const md = ext.additional_metadata || {};
    const am = mbidFromUrl((ext.artist_identifiers || [])[0]);
    const a = tr.creator || '';
    const heard = a && tr.title && heardTrack(a, tr.title);
    return row({
      img: caa(md.caa_release_mbid, md.caa_id), t1: tr.title || 'Unknown track',
      t2: [a, tr.album].filter(Boolean).join(' · '), right: heard ? 'Heard' : '', badge: plexBadge(a, tr.album),
      tap: a ? { t: 'artist', a, m: am } : null,
    });
  });
}
function lbPlaylistView(id) {
  if (!id) return '<div class="empty">Playlist not found.</div>';
  return asyncBlock('pl:' + id, async () => {
    const j = await api('/playlist/' + id, {}, { notFound: 'This playlist no longer exists.' });
    const tracks = (j && j.playlist && j.playlist.track) || [];
    if (!tracks.length) return '<div class="emptybox">This playlist is empty.</div>';
    return list(jspfRows(tracks));
  }, { loading: 'Loading playlist…' });
}

async function recommended() {
  const j = await api(`/cf/recommendation/user/${encodeURIComponent(cfg.user)}/recording`, { count: 60 });
  const ids = ((j && j.payload && j.payload.mbids) || []).map(x => x.recording_mbid);
  if (!ids.length) return '<div class="emptybox">No recommendations yet. ListenBrainz needs a few weeks of your listens first.</div>';
  const meta = await recordingMeta(ids);
  const rows = [];
  for (const id of ids) {
    const md = meta[id]; if (!md || !md.recording) continue;
    const a = (md.artist && md.artist.name) || '';
    if (heardTrack(a, md.recording.name)) continue;
    const rel = md.release || {};
    const am = md.artist && md.artist.artists && md.artist.artists[0] && md.artist.artists[0].artist_mbid;
    rows.push(row({ img: caa(rel.caa_release_mbid, rel.caa_id), t1: md.recording.name, t2: [a, rel.name].filter(Boolean).join(' · '), tap: { t: 'artist', a, m: am || '' }, badge: plexBadge(a, rel.name) }));
    if (rows.length >= 20) break;
  }
  return rows.length ? list(rows) : '<div class="emptybox">You\'ve already heard everything recommended right now. Check back next week.</div>';
}

async function freshReleases() {
  const j = await api(`/user/${encodeURIComponent(cfg.user)}/fresh_releases`, { days: 90, sort: 'release_date' });
  const rs = ((j && j.payload && j.payload.releases) || []).slice();
  if (!rs.length) return '<div class="emptybox">No new or upcoming releases from your artists in the last or next 90 days.</div>';
  const today = new Date().toISOString().slice(0, 10);
  rs.sort((x, y) => String(y.release_date).localeCompare(String(x.release_date)));
  const upcoming = rs.filter(r => r.release_date > today).reverse(), out = rs.filter(r => r.release_date <= today);
  const fmtRel = d => { const [y, m, dd] = String(d).split('-').map(Number); return y ? fmtDate(new Date(y, (m || 1) - 1, dd || 1), y !== new Date().getFullYear()) : ''; };
  const mk = r => row({
    img: caa(r.caa_release_mbid, r.caa_id), t1: r.release_name,
    t2: [r.artist_credit_name, r.release_group_primary_type].filter(Boolean).join(' · '),
    right: (r.release_date > today ? 'Out ' : '') + fmtRel(r.release_date),
    tap: { t: 'artist', a: r.artist_credit_name, m: (r.artist_mbids || [])[0] || '' }, badge: plexBadge(r.artist_credit_name, r.release_name),
  });
  let h = '';
  if (upcoming.length) h += `<div class="subhead">Coming soon</div>${list(upcoming.slice(0, 10).map(mk))}`;
  if (out.length) h += `${upcoming.length ? '<div class="subhead">Out now</div>' : ''}${list(out.slice(0, 25).map(mk))}`;
  return h;
}

async function missingTracks() {
  const top = topOf(slice(nowS() - 180 * DAY, nowS() + 1), 'artists').slice(0, 6).map(([a]) => a);
  if (!top.length) return null;
  const rows = [];
  for (const a of top) {
    let mbid;
    try { mbid = await artistMbid(a); } catch (_) { continue; }
    if (!mbid) continue;
    const recs = await api('/popularity/top-recordings-for-artist/' + mbid, {}, { notFound: '' }).catch(() => []) || [];
    for (const r of recs.filter(r => !heardTrack(a, r.recording_name)).slice(0, 2))
      rows.push(row({ img: caa(r.caa_release_mbid, r.caa_id), t1: r.recording_name, t2: `${a}${r.release_name ? ' · ' + r.release_name : ''}`, tap: { t: 'artist', a, m: mbid }, badge: plexBadge(a, r.release_name) }));
  }
  return rows.length ? list(rows) : '<div class="emptybox">You\'ve heard the most popular tracks of all your current favourites.</div>';
}

async function radio(prompt, mode) {
  const j = await api('/explore/lb-radio', { prompt, mode });
  const tracks = (j && j.payload && j.payload.jspf && j.payload.jspf.playlist && j.payload.jspf.playlist.track) || [];
  const fb = ((j && j.payload && j.payload.feedback) || []).filter(Boolean);
  if (!tracks.length) return `<div class="emptybox">${esc(fb[0] || 'No tracks for that prompt. Try another.')}</div>`;
  return `<div class="subhead">${esc(prompt)} · ${tracks.length} tracks</div>${list(jspfRows(tracks))}`;
}

async function byColour(hex) {
  const j = await api('/explore/color/' + hex, { count: 30 });
  const rs = (j && j.payload && j.payload.releases) || [];
  if (!rs.length) return '<div class="emptybox">No covers found for that colour.</div>';
  return `<div class="covers">${rs.map(r => {
    const u = caa(r.release_mbid, r.caa_id);
    return `<div class="cover tap" data-t="artist" data-a="${esc(r.artist_name || '')}">${u ? `<img loading="lazy" src="${esc(u)}" alt="">` : '<div class="ph"></div>'}${plexBadge(r.artist_name, r.release_name) ? '<i class="badge">In Plex</i>' : ''}<b>${esc(r.release_name || '')}</b><span>${esc(r.artist_name || '')}</span></div>`;
  }).join('')}</div>`;
}

/* ---------- Discover events ---------- */
function startRadio(prompt) {
  prompt = String(prompt || '').trim();
  if (!prompt) return;
  state.radioPrompt = prompt; state.radioRun = prompt;
  render();
}
document.addEventListener('click', e => {
  const retry = e.target.closest('[data-retry]');
  if (retry) { asyncCache.delete(retry.dataset.retry); render(); return; }
  const chip = e.target.closest('[data-prompt]');
  if (chip) { startRadio(chip.dataset.prompt); return; }
  if (e.target.closest('#radioGo')) { startRadio(document.getElementById('radioPrompt').value); return; }
  const col = e.target.closest('[data-colour]');
  if (col) { state.colour = state.colour === col.dataset.colour ? '' : col.dataset.colour; render(); return; }
  const sh = e.target.closest('#shareList');
  if (sh) shareList(sh.dataset.list);
});
document.addEventListener('keydown', e => {
  if (e.target.id === 'radioPrompt' && e.key === 'Enter') { e.preventDefault(); startRadio(e.target.value); }
});
document.addEventListener('input', e => { if (e.target.id === 'radioPrompt') state.radioPrompt = e.target.value; });
