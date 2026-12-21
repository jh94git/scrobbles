/* Scrobbles: fun stats. Wrapped, milestones, and genres / decades / origins. Loaded after discover.js. */
'use strict';

async function loadExtras() {
  const e = await idbGet('meta', 'enrich');
  enrich = { artists: (e && e.artists) || {}, albums: (e && e.albums) || {} };
  await loadPlex();
}

function funGridHtml() {
  const y = wrappedDefaultYear();
  return `<h2>Fun stats</h2><div class="smartgrid">
    <button class="smart tap" data-t="wrapped" data-x="${y}" style="--c:#ff375f"><b>Your ${y} Wrapped</b><span>Your year in music, tap through</span></button>
    <button class="smart tap" data-t="milestones" style="--c:#ff9f0a"><b>Milestones</b><span>Big numbers and records</span></button>
    <button class="smart tap" data-t="taste" style="--c:#5e5ce6"><b>Your Taste</b><span>Genres, decades and countries</span></button>
    <button class="smart tap" data-t="list" data-x="blasts" style="--c:#bf5af2"><b>Blasts from the Past</b><span>Artists you used to love</span></button>
  </div>`;
}

/* ---------- milestones ---------- */
function streakRuns() {
  const days = [...new Set(S.map(p => dayKey(fromS(p.t))))].sort((a, b) => a - b);
  const toDate = k => new Date(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100);
  const runs = [];
  let start = null, prev = null, len = 0;
  for (const k of days) {
    const d = toDate(k);
    if (prev && dayKey(addDays(prev, 1)) === k) len++;
    else { if (start) runs.push({ start, end: prev, len }); start = d; len = 1; }
    prev = d;
  }
  if (start) runs.push({ start, end: prev, len });
  return runs;
}
function milestonesView() {
  const nd = needData(); if (nd) return nd;
  let h = '';
  // next milestone
  const marks = [1, 100, 500, 1000, 2500, 5000, 10000, 25000, 50000, 75000, 100000, 150000, 200000, 250000, 300000, 400000, 500000, 750000, 1000000];
  const next = marks.find(m => m > S.length);
  if (next) {
    const recent = slice(nowS() - 90 * DAY, nowS() + 1).length / 90;
    const days = recent > 0 ? Math.ceil((next - S.length) / recent) : 0;
    h += `<div class="tiles">${tile('Next milestone', fmt(next))}${tile('To go', fmt(next - S.length), days ? `<div class="d">about ${days > 60 ? Math.round(days / 30) + ' months' : days + ' days'} at your current pace</div>` : '')}</div>`;
  }
  h += `<h2>Your milestones</h2><div class="card">${list(marks.filter(m => m <= S.length).reverse().map(m => {
    const p = S[m - 1];
    return row({ img: imgForTrack(p.a, p.n), t1: `Listen #${fmt(m)}`, t2: `${p.n} · ${p.a}`, right: fmtDate(fromS(p.t)), tap: { t: 'track', a: p.a, x: p.n } });
  }))}</div>`;

  // records
  const byDay = new Map(), trackDay = new Map(), artistsDay = new Map();
  for (const p of S) {
    const k = dayKey(fromS(p.t));
    byDay.set(k, (byDay.get(k) || 0) + 1);
    const tk = k + SEP + p.a + SEP + p.n;
    trackDay.set(tk, (trackDay.get(tk) || 0) + 1);
    let s = artistsDay.get(k); if (!s) artistsDay.set(k, s = new Set()); s.add(p.a);
  }
  const best = m => { let bk = null, bn = 0; for (const [k, n] of m) if (n > bn) { bk = k; bn = n; } return [bk, bn]; };
  const kDate = k => { const d = String(k).split(SEP)[0]; return new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)); };
  const [bd, bdn] = best(byDay);
  const [td, tdn] = best(trackDay);
  let ad = null, adn = 0; for (const [k, s] of artistsDay) if (s.size > adn) { ad = k; adn = s.size; }
  const runs = streakRuns().sort((a, b) => b.len - a.len);
  // longest gap between listens
  let gap = 0, gapEnd = null;
  for (let i = 1; i < S.length; i++) if (S[i].t - S[i - 1].t > gap) { gap = S[i].t - S[i - 1].t; gapEnd = S[i].t; }
  const [, ta, tn] = String(td).split(SEP);
  h += `<h2>Records</h2><div class="card">${list([
    row({ img: null, label: '🔥', t1: 'Biggest day', t2: fmtDate(kDate(bd)), right: fmt(bdn) + ' listens' }),
    row({ img: imgForTrack(ta, tn), t1: 'Most plays of one track in a day', t2: `${tn} · ${ta} · ${fmtDate(kDate(td))}`, right: '×' + tdn, tap: { t: 'track', a: ta, x: tn } }),
    row({ img: null, label: '🎨', t1: 'Most artists in a day', t2: fmtDate(kDate(ad)), right: fmt(adn) }),
    runs[0] ? row({ img: null, label: '📅', t1: 'Longest streak', t2: `${fmtDate(runs[0].start)} – ${fmtDate(runs[0].end)}`, right: runs[0].len + ' days' }) : '',
    gap > DAY ? row({ img: null, label: '🤫', t1: 'Longest silence', t2: `ended ${fmtDate(fromS(gapEnd))}`, right: Math.floor(gap / DAY) + ' days' }) : '',
  ])}</div>`;
  if (runs.length > 1) h += `<h2>Top streaks</h2><div class="card">${list(runs.slice(0, 5).map((r, i) => row({ img: null, label: String(i + 1), t1: `${r.len} days in a row`, t2: `${fmtDate(r.start)} – ${fmtDate(r.end)}` })))}</div>`;

  // firsts
  const first = S[0];
  const topA = topOf(S, 'artists').slice(0, 10).map(([a]) => a);
  const firstOf = new Map();
  for (const p of S) if (topA.includes(p.a) && !firstOf.has(p.a)) firstOf.set(p.a, p);
  h += `<h2>Firsts</h2><div class="card">${list([
    row({ img: imgForTrack(first.a, first.n), t1: 'Your first listen', t2: `${first.n} · ${first.a}`, right: fmtDate(fromS(first.t)), tap: { t: 'track', a: first.a, x: first.n } }),
    ...topA.map(a => { const p = firstOf.get(a); return row({ img: imgForArtist(a), t1: `First time: ${a}`, t2: p.n, right: fmtDate(fromS(p.t)), tap: { t: 'artist', a } }); }),
  ])}</div>`;
  return h;
}

/* ---------- genres, decades and origins (MusicBrainz + ListenBrainz data) ---------- */
let enrich = { artists: {}, albums: {} };
let enrichJob = null, enrichMsg = '';
const ENRICH_ARTISTS = 150, ENRICH_ALBUMS = 150;
const q = s => '"' + String(s).replace(/["\\]/g, ' ') + '"';
function setEnrichMsg(m) { enrichMsg = m; const el = document.getElementById('enrichMsg'); if (el) el.textContent = m; }
function enrichTargets() {
  return {
    artists: topOf(S, 'artists').slice(0, ENRICH_ARTISTS).map(([a]) => a),
    albums: topOf(S, 'albums').slice(0, ENRICH_ALBUMS).map(([k]) => k),
  };
}
function enrichPending() {
  const t = enrichTargets();
  return t.artists.filter(a => !enrich.artists[a]).length + t.artists.filter(a => enrich.artists[a] && enrich.artists[a].m && !enrich.artists[a].g).length + t.albums.filter(k => !(k in enrich.albums)).length;
}
function runEnrich() {
  if (!enrichJob) enrichJob = doEnrich().catch(e => { console.error(e); setEnrichMsg('Lookup stopped: ' + e.message); })
    .finally(() => { enrichJob = null; idbPut('meta', [{ k: 'enrich', ...enrich }]); if (state.stack.some(p => p.t === 'taste')) render(); });
  return enrichJob;
}
async function doEnrich() {
  const t = enrichTargets();
  const save = () => idbPut('meta', [{ k: 'enrich', ...enrich }]);
  // 1. country, type and IDs from MusicBrainz, 25 artists a request when we know their ID
  const known = t.artists.filter(a => !enrich.artists[a] && amb.get(a));
  for (let i = 0; i < known.length; i += 25) {
    setEnrichMsg(`Looking up your artists on MusicBrainz… ${Math.min(i + 25, known.length)} of ${known.length}`);
    const batch = known.slice(i, i + 25);
    const j = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(batch.map(a => 'arid:' + amb.get(a)).join(' OR '))}&fmt=json&limit=100`);
    const byId = new Map((j.artists || []).map(x => [x.id, x]));
    for (const a of batch) { const x = byId.get(amb.get(a)); enrich.artists[a] = artistInfo(x, amb.get(a)); }
    await save();
  }
  // artists without an ID: search by name, 10 a request
  const unknown = t.artists.filter(a => !enrich.artists[a]);
  for (let i = 0; i < unknown.length; i += 10) {
    setEnrichMsg(`Finding artists on MusicBrainz… ${Math.min(i + 10, unknown.length)} of ${unknown.length}`);
    const batch = unknown.slice(i, i + 10);
    const j = await mbFetch(`${MB}/artist/?query=${encodeURIComponent(batch.map(a => 'artist:' + q(a)).join(' OR '))}&fmt=json&limit=100`);
    for (const a of batch) {
      const lower = a.toLowerCase();
      const x = (j.artists || []).filter(r => r.name.toLowerCase() === lower).sort((r1, r2) => r2.score - r1.score)[0];
      enrich.artists[a] = artistInfo(x, x ? x.id : '');
      if (x && !amb.get(a)) { amb.set(a, x.id); ambDirty = true; }
    }
    await save();
  }
  await saveAmb();
  // 2. genres from ListenBrainz (only tags that MusicBrainz counts as genres)
  const needG = t.artists.filter(a => enrich.artists[a] && enrich.artists[a].m && !enrich.artists[a].g);
  for (let i = 0; i < needG.length; i += 50) {
    setEnrichMsg(`Loading genres… ${Math.min(i + 50, needG.length)} of ${needG.length}`);
    const batch = needG.slice(i, i + 50);
    const res = await api('/metadata/artist/', { artist_mbids: batch.map(a => enrich.artists[a].m).join(','), inc: 'tag' }) || [];
    const byId = new Map(res.map(x => [x.artist_mbid, x]));
    for (const a of batch) {
      const x = byId.get(enrich.artists[a].m);
      const tags = ((x && x.tag && x.tag.artist) || []).filter(tg => tg.genre_mbid).sort((p1, p2) => p2.count - p1.count).slice(0, 3).map(tg => tg.tag);
      enrich.artists[a].g = tags.length ? tags : ['-'];
    }
    await save();
  }
  // 3. release years for your top albums, 8 a request
  const albums = t.albums.filter(k => !(k in enrich.albums));
  for (let i = 0; i < albums.length; i += 8) {
    setEnrichMsg(`Finding release years… ${Math.min(i + 8, albums.length)} of ${albums.length}`);
    const batch = albums.slice(i, i + 8).map(k => k.split(SEP));
    const query = batch.map(([a, l]) => `(releasegroup:${q(l)} AND artist:${q(a)})`).join(' OR ');
    const j = await mbFetch(`${MB}/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=100`);
    for (const [a, l] of batch) {
      const years = (j['release-groups'] || []).filter(r => norm(r.title) === norm(l) &&
        (r['artist-credit'] || []).some(c => { const cn = norm(c.name || (c.artist && c.artist.name)); return cn && (cn === norm(a) || norm(a).startsWith(cn)); }))
        .map(r => parseInt(r['first-release-date'], 10)).filter(y => y > 1900);
      enrich.albums[a + SEP + l] = years.length ? Math.min(...years) : 0;
    }
    await save();
  }
  setEnrichMsg('');
}
function artistInfo(x, m) {
  if (!x) return { m: m || '' };
  const begin = x['life-span'] && parseInt(x['life-span'].begin, 10);
  return { m: x.id || m, c: x.country || (x.area && x.area['iso-3166-1-codes'] && x.area['iso-3166-1-codes'][0]) || '', ty: x.type || '', b: begin || 0 };
}
const flag = cc => /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map(ch => 0x1f1a5 + ch.charCodeAt(0))) : '🌐';
let regionNames; try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (_) { regionNames = null; }
const countryName = cc => { try { return (regionNames && regionNames.of(cc)) || cc; } catch (_) { return cc; } };
const cap = s => s.replace(/\b\w/g, ch => ch.toUpperCase());
function shareBars(rows, total, label) {
  const max = rows.length ? rows[0][1] : 1;
  return list(rows.map(([name, n, extra]) => `<li class="item"><div class="txt"><div class="t1">${label(name)}</div>
    <div class="bar" style="width:${(n / max * 100).toFixed(1)}%"></div>${extra ? `<div class="t2">${esc(extra)}</div>` : ''}</div><span class="n">${Math.round(n / total * 100)}%</span></li>`));
}
function genreShares(ps) {
  const m = new Map(); let total = 0;
  const counts = topOf(ps, 'artists');
  for (const [a, n] of counts) {
    const g = enrich.artists[a] && enrich.artists[a].g;
    if (!g || g[0] === '-') continue;
    total += n;
    for (const tag of g) m.set(tag, (m.get(tag) || 0) + n / g.length);
  }
  return { rows: [...m].sort((x, y) => y[1] - x[1]), total };
}
function tasteView() {
  const nd = needData(); if (nd) return nd;
  const pending = enrichPending();
  if (pending && !enrichJob) setTimeout(runEnrich, 50);
  let h = '';
  if (pending || enrichJob) h += `<div class="card pad small"><span class="spinner"></span><span id="enrichMsg">${esc(enrichMsg || 'Looking up genres, countries and release years for your top artists and albums…')}</span><div class="muted" style="font-size:13px;margin-top:6px">This takes a minute the first time. Results are saved on your phone.</div></div>`;
  const t = enrichTargets();
  const covered = t.artists.reduce((s, a) => s + (enrich.artists[a] ? playsOfArtistExact(a) : 0), 0);
  if (covered) h += `<p class="mutednote">Based on your top ${t.artists.length} artists and ${t.albums.length} albums, about ${Math.round(covered / S.length * 100)}% of your listening.</p>`;

  // genres
  const gs = genreShares(S);
  if (gs.rows.length) {
    h += `<h2>Genres</h2><div class="card">${shareBars(gs.rows.slice(0, 12), gs.total, g => esc(cap(g)))}</div>`;
    const years = [...new Set(S.map(p => fromS(p.t).getFullYear()))].sort((a, b) => b - a);
    h += `<h2>Genres by year</h2><div class="card">${list(years.map(y => {
      const r = genreShares(slice(toS(new Date(y, 0, 1)), toS(new Date(y + 1, 0, 1))));
      return `<li class="item"><div class="txt"><div class="t1">${y}</div><div class="t2">${r.rows.slice(0, 3).map(([g, n]) => `${esc(cap(g))} ${Math.round(n / r.total * 100)}%`).join(' · ') || 'Not enough data'}</div></div></li>`;
    }))}</div>`;
  }

  // decades
  const dec = new Map(), bestOf = new Map(); let dTotal = 0;
  for (const [k, n] of topOf(S, 'albums')) {
    const y = enrich.albums[k]; if (!y) continue;
    const d = Math.floor(y / 10) * 10;
    dec.set(d, (dec.get(d) || 0) + n); dTotal += n;
    if (!bestOf.has(d)) bestOf.set(d, [k, n, y]);
  }
  if (dTotal) {
    const ds = [...dec.keys()].sort((a, b) => a - b);
    const all = []; for (let d = ds[0]; d <= ds[ds.length - 1]; d += 10) all.push(d);
    const vals = all.map(d => dec.get(d) || 0);
    const pk = vals.indexOf(Math.max(...vals));
    h += `<h2>Decades</h2><div class="card pad">${barChart(vals, all.map(d => "'" + String(d).slice(2) + 's'), all.map((d, i) => `${d}s: ${Math.round(vals[i] / dTotal * 100)}% of album listens`), { hl: pk, caption: `Your music is mostly from the ${all[pk]}s, going by when your top albums came out.` })}</div>`;
    h += `<h2>Top album from each decade</h2><div class="card">${list(all.filter(d => bestOf.has(d)).reverse().map(d => {
      const [k, n, y] = bestOf.get(d); const [a, l] = k.split(SEP);
      return row({ img: art.get(k), t1: l, t2: `${a} · ${y}`, right: `${d}s`, tap: { t: 'album', a, x: l } });
    }))}</div>`;
  }

  // origins
  const cm = new Map(); let cTotal = 0;
  for (const [a, n] of topOf(S, 'artists')) {
    const c = enrich.artists[a] && enrich.artists[a].c; if (!c) continue;
    const e = cm.get(c) || { n: 0, artists: [] }; e.n += n; e.artists.push(a); cm.set(c, e); cTotal += n;
  }
  if (cTotal) {
    const rows = [...cm].sort((x, y) => y[1].n - x[1].n);
    h += `<h2>Where your artists are from</h2><p class="mutednote">Artists from ${rows.length} countr${rows.length === 1 ? 'y' : 'ies'}.</p>
      <div class="card">${shareBars(rows.map(([c, e]) => [c, e.n, e.artists.slice(0, 3).join(', ')]), cTotal, c => `${flag(c)}&nbsp; ${esc(countryName(c))}`)}</div>`;
  }
  if (!pending && !gs.rows.length && !dTotal && !cTotal) h += '<div class="card"><div class="emptybox">MusicBrainz didn\'t have details for your top artists.</div></div>';
  if (!pending && !enrichJob) h += `<div class="card" style="margin-top:16px"><button class="cell" id="reEnrich">Look Up Again</button></div>`;
  return h;
}
const playsOfArtistExact = a => { let n = 0; for (const p of S) if (p.a === a) n++; return n; };
document.addEventListener('click', e => {
  if (e.target.closest('#reEnrich')) { enrich = { artists: {}, albums: {} }; render(); }
});

/* ---------- Wrapped ---------- */
function wrappedDefaultYear() {
  const now = new Date();
  return now.getMonth() >= 10 || !S.length || fromS(S[0].t).getFullYear() === now.getFullYear() ? now.getFullYear() : now.getFullYear() - 1;
}
let story = null;
function wrappedSlides(y) {
  const ps = slice(toS(new Date(y, 0, 1)), toS(new Date(y + 1, 0, 1)));
  if (!ps.length) return [{ bg: '#3a3a3c', html: `<div class="big">No listens in ${y}</div>` }];
  const artists = topOf(ps, 'artists'), tracks = topOf(ps, 'tracks'), albums = topOf(ps, 'albums');
  const fs = getFirstSeen();
  const yStart = toS(new Date(y, 0, 1));
  const newA = artists.filter(([a]) => fs.get(a) >= yStart);
  const days = new Set(ps.map(p => dayKey(fromS(p.t)))).size;
  const months = new Array(12).fill(0); for (const p of ps) months[fromS(p.t).getMonth()]++;
  const bm = months.indexOf(Math.max(...months));
  const hours = new Array(24).fill(0); for (const p of ps) hours[fromS(p.t).getHours()]++;
  const ph = hours.indexOf(Math.max(...hours));
  const dow = new Array(7).fill(0); for (const p of ps) dow[(fromS(p.t).getDay() + 6) % 7]++;
  const pd = dow.indexOf(Math.max(...dow));
  const persona = ph >= 22 || ph < 4 ? ['Night owl', 'You did your best listening after dark.'] : ph < 9 ? ['Early bird', 'You started your days with music.'] : ph < 17 ? ['Daytime listener', 'Music kept you company through the day.'] : ['Evening unwinder', 'Your evenings had a soundtrack.'];
  const runs = (() => { const ds = [...new Set(ps.map(p => dayKey(fromS(p.t))))].sort((a, b) => a - b); let best = 0, run = 0, prev = null; for (const k of ds) { const d = new Date(Math.floor(k / 10000), Math.floor(k / 100) % 100 - 1, k % 100); run = prev && dayKey(addDays(prev, 1)) === k ? run + 1 : 1; best = Math.max(best, run); prev = d; } return best; })();
  const [ta, tn] = tracks[0][0].split(SEP);
  const [aa, al] = albums.length ? albums[0][0].split(SEP) : ['', ''];
  const gs = genreShares(ps);
  const topList = (rows, fn) => `<ol class="slist">${rows.slice(0, 5).map(([k, n], i) => `<li><span>${i + 1}</span>${fn(k)}<em>${fmt(n)}</em></li>`).join('')}</ol>`;
  const img = u => u ? `<img class="sart" src="${esc(u)}" alt="">` : '';
  const slides = [
    { bg: '#ff375f', html: `<div class="kicker">Your</div><div class="big">${y}</div><div class="kicker">in music</div><p class="sline">${fmt(ps.length)} listens across ${days} days.</p>` },
    { bg: '#5e5ce6', html: `<div class="kicker">Your top artist</div>${img(imgForArtist(artists[0][0]))}<div class="big2">${esc(artists[0][0])}</div><p class="sline">${fmt(artists[0][1])} listens, ${Math.round(artists[0][1] / ps.length * 100)}% of your year.${fs.get(artists[0][0]) >= yStart ? ' And you only discovered them this year!' : ` You first played them in ${fromS(fs.get(artists[0][0])).getFullYear()}.`}</p>` },
    { bg: '#bf5af2', html: `<div class="kicker">Your top artists</div>${topList(artists, k => esc(k))}` },
    { bg: '#ff9f0a', html: `<div class="kicker">Your song of the year</div>${img(imgForTrack(ta, tn))}<div class="big2">${esc(tn)}</div><p class="sline">${esc(ta)} · played ${fmt(tracks[0][1])} times.</p>` },
    { bg: '#30d158', html: `<div class="kicker">Your top songs</div>${topList(tracks, k => { const [a, n] = k.split(SEP); return `${esc(n)}<small>${esc(a)}</small>`; })}` },
  ];
  if (albums.length) slides.push({ bg: '#40c8e0', html: `<div class="kicker">Your album of the year</div>${img(art.get(albums[0][0]))}<div class="big2">${esc(al)}</div><p class="sline">${esc(aa)} · ${fmt(albums[0][1])} listens.</p>` });
  slides.push({ bg: '#0a84ff', html: `<div class="kicker">Your biggest month</div><div class="big2">${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][bm]}</div>
    <div class="sbars">${months.map((v, i) => `<i style="height:${Math.max(3, v / Math.max(...months) * 100)}%" class="${i === bm ? 'on' : ''}"></i>`).join('')}</div><div class="saxis">${MON.map(m => `<span>${m[0]}</span>`).join('')}</div><p class="sline">${fmt(months[bm])} listens that month.</p>` });
  slides.push({ bg: '#ff453a', html: `<div class="kicker">New discoveries</div><div class="big">${fmt(newA.length)}</div><p class="sline">artists you heard for the first time.</p>${newA.length ? `<p class="sline">Your favourite find: <b>${esc(newA[0][0])}</b>.</p>` : ''}` });
  slides.push({ bg: '#1c1c1e', html: `<div class="kicker">Your listening style</div><div class="big2">${persona[0]}</div><p class="sline">${persona[1]} Your peak hour was ${String(ph).padStart(2, '0')}:00, your favourite day was ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][pd]}, and your longest streak was ${runs} day${runs === 1 ? '' : 's'} in a row.</p>` });
  if (gs.rows.length) slides.push({ bg: '#ffd60a', dark: true, html: `<div class="kicker">Your top genres</div>${topList(gs.rows.map(([g, n]) => [g, Math.round(n / gs.total * 100)]), k => esc(cap(k)))}<p class="sline small">% of your listening</p>` });
  slides.push({ bg: '#000', html: `<div class="kicker">${y} wrapped</div><div class="sgrid">
    <div><small>Top artist</small><b>${esc(artists[0][0])}</b></div><div><small>Top song</small><b>${esc(tn)}</b></div>
    <div><small>Listens</small><b>${fmt(ps.length)}</b></div><div><small>New artists</small><b>${fmt(newA.length)}</b></div>
    ${gs.rows.length ? `<div><small>Top genre</small><b>${esc(cap(gs.rows[0][0]))}</b></div>` : ''}<div><small>Style</small><b>${persona[0]}</b></div></div>
    <button class="sshare" id="storyShare">Share</button>`,
    share: `My ${y} in music: ${fmt(ps.length)} listens. Top artist ${artists[0][0]}, top song "${tn}" by ${ta}. ${fmt(newA.length)} new artists discovered.` });
  return slides;
}
function openWrapped(year) {
  const y = year || wrappedDefaultYear();
  story = { y, i: 0, slides: wrappedSlides(y) };
  if (enrichPending() && !enrichJob) runEnrich(); // genres appear in Wrapped once looked up
  let el = document.getElementById('story');
  if (!el) { el = document.createElement('div'); el.id = 'story'; document.body.appendChild(el); }
  el.hidden = false;
  document.body.style.overflow = 'hidden';
  drawStory();
}
function drawStory() {
  const el = document.getElementById('story');
  const s = story.slides[story.i];
  const years = [...new Set(S.map(p => fromS(p.t).getFullYear()))].sort((a, b) => b - a);
  el.style.background = `linear-gradient(160deg, ${s.bg}, color-mix(in srgb, ${s.bg} 45%, #000))`;
  el.classList.toggle('darktext', !!s.dark);
  el.innerHTML = `<div class="sprog">${story.slides.map((_, i) => `<i class="${i < story.i ? 'done' : i === story.i ? 'on' : ''}"></i>`).join('')}</div>
    <button class="sclose" id="storyClose" aria-label="Close">✕</button>
    ${story.i === 0 && years.length > 1 ? `<div class="syears">${years.map(y => `<button data-year="${y}" class="${y === story.y ? 'on' : ''}">${y}</button>`).join('')}</div>` : ''}
    <div class="sbody">${s.html}</div><div class="shint">${story.i < story.slides.length - 1 ? 'Tap to continue' : 'Tap ✕ to close'}</div>`;
}
document.addEventListener('click', async e => {
  const el = document.getElementById('story');
  if (!el || el.hidden || !el.contains(e.target)) return;
  if (e.target.closest('#storyClose')) { el.hidden = true; document.body.style.overflow = ''; story = null; return; }
  const yb = e.target.closest('[data-year]');
  if (yb) { openWrapped(+yb.dataset.year); return; }
  if (e.target.closest('#storyShare')) {
    const text = story.slides[story.slides.length - 1].share;
    try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); alert('Copied to clipboard.'); } } catch (_) { /* cancelled */ }
    return;
  }
  const back = e.clientX < window.innerWidth * 0.3;
  story.i = Math.max(0, Math.min(story.slides.length - 1, story.i + (back ? -1 : 1)));
  drawStory();
});
