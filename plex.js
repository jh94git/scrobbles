/* Scrobbles: read your Plex music library so Discover can mark albums you already own.
   No playback, no links. The Plex token stays on this phone and is only sent to plex.tv and your own server. */
'use strict';

const PLEX_PRODUCT = 'Scrobbles';
let plex = null;               // { name, uri, at, albums: [[artist, title]] }
let plexAlbums = new Set(), plexArtists = new Set();
let plexBusy = '', plexErr = '', plexPin = null;

function plexCid() {
  let id = localStorage.getItem('plex_cid');
  if (!id) { id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)); localStorage.setItem('plex_cid', id); }
  return id;
}
const plexParams = extra => new URLSearchParams({ 'X-Plex-Product': PLEX_PRODUCT, 'X-Plex-Client-Identifier': plexCid(), ...extra }).toString();
async function plexJson(url, { method = 'GET', timeout = 15000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { method, headers: { Accept: 'application/json' }, signal: ctl.signal });
    if (r.status === 401) throw new Error('Plex didn\'t accept the sign-in. Sign in again.');
    if (!r.ok) throw new Error('Plex returned HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Plex didn\'t respond in time.');
    if (e instanceof TypeError) throw new Error('Couldn\'t reach Plex. Check that your server is on and allows remote access.');
    throw e;
  } finally { clearTimeout(timer); }
}

async function loadPlex() {
  const p = await idbGet('meta', 'plex');
  setPlex(p || null);
}
function setPlex(p) {
  plex = p;
  plexAlbums = new Set(); plexArtists = new Set();
  for (const [a, t] of (p && p.albums) || []) { plexAlbums.add(norm(a) + SEP + norm(t)); plexArtists.add(norm(a)); }
}
const plexHasArtist = a => plexArtists.size > 0 && plexArtists.has(norm(a));
const plexBadge = (a, album) => (plexAlbums.size && a && album && plexAlbums.has(norm(a) + SEP + norm(album)) ? 'In Plex' : '');

/* sign in with a Plex PIN: open Plex's sign-in page, then poll until it's approved */
async function preparePin() {
  if (plexPin && Date.now() - plexPin.made < 10 * 60 * 1000) return plexPin;
  const pin = await plexJson('https://plex.tv/api/v2/pins?' + plexParams({ strong: 'true' }), { method: 'POST' });
  plexPin = { id: pin.id, code: pin.code, made: Date.now() };
  return plexPin;
}
const pinUrl = pin => 'https://app.plex.tv/auth#?' + new URLSearchParams({ clientID: plexCid(), code: pin.code, 'context[device][product]': PLEX_PRODUCT }).toString();
async function plexSignIn() {
  // open the window straight away so iOS doesn't block it, then point it at Plex
  const blank = !plexPin;
  const w = blank ? window.open('about:blank', '_blank') : window.open(pinUrl(plexPin), '_blank');
  plexErr = ''; plexBusy = 'Waiting for you to sign in to Plex…'; render();
  try {
    const pin = await preparePin();
    if (blank && w) w.location.href = pinUrl(pin);
    const until = Date.now() + 10 * 60 * 1000;
    let token = null;
    while (!token && Date.now() < until) {
      await sleep(2000);
      const j = await plexJson(`https://plex.tv/api/v2/pins/${pin.id}?` + plexParams({ code: pin.code })).catch(() => null);
      token = j && j.authToken;
    }
    plexPin = null;
    if (!token) throw new Error('Sign-in timed out. Try again.');
    localStorage.setItem('plex_token', token);
    await plexConnect();
  } catch (e) {
    plexErr = e.message; plexBusy = ''; render();
  }
}

async function plexConnect({ uri = '', token = '' } = {}) {
  plexErr = ''; plexBusy = 'Finding your Plex server…'; render();
  try {
    let server;
    if (uri) {
      server = { name: 'Plex', uri: uri.replace(/\/+$/, ''), token };
      await plexJson(`${server.uri}/identity?` + plexParams({ 'X-Plex-Token': token }), { timeout: 8000 });
    } else {
      const account = localStorage.getItem('plex_token');
      const res = await plexJson('https://plex.tv/api/v2/resources?' + plexParams({ includeHttps: 1, includeRelay: 1, 'X-Plex-Token': account }));
      const servers = (res || []).filter(r => String(r.provides).includes('server')).sort((a, b) => (b.owned ? 1 : 0) - (a.owned ? 1 : 0));
      if (!servers.length) throw new Error('No Plex Media Server found on your account.');
      for (const s of servers) {
        // the app is served over HTTPS, so only HTTPS connections can work; direct before relay
        const conns = (s.connections || []).filter(c => c.protocol === 'https' || String(c.uri).startsWith('https'))
          .sort((a, b) => (a.relay - b.relay) || (b.local - a.local));
        for (const c of conns) {
          try {
            await plexJson(`${c.uri}/identity?` + plexParams({ 'X-Plex-Token': s.accessToken || account }), { timeout: 5000 });
            server = { name: s.name, uri: c.uri, token: s.accessToken || account };
            break;
          } catch (_) { /* try the next connection */ }
        }
        if (server) break;
      }
      if (!server) throw new Error('Found your Plex server but couldn\'t connect to it. Make sure it\'s running and Remote Access is on.');
    }
    localStorage.setItem('plex_server', JSON.stringify(server));
    await plexRefresh();
  } catch (e) {
    plexErr = e.message; plexBusy = ''; render();
  }
}

async function plexRefresh() {
  const server = JSON.parse(localStorage.getItem('plex_server') || 'null');
  if (!server) return;
  plexErr = ''; plexBusy = 'Reading your music library…'; render();
  try {
    const tok = { 'X-Plex-Token': server.token };
    const secs = await plexJson(`${server.uri}/library/sections?` + plexParams(tok));
    const music = ((secs.MediaContainer && secs.MediaContainer.Directory) || []).filter(d => d.type === 'artist');
    if (!music.length) throw new Error('Your Plex server has no music library.');
    const albums = [];
    for (const sec of music) {
      for (let start = 0; ; start += 1000) {
        const j = await plexJson(`${server.uri}/library/sections/${encodeURIComponent(sec.key)}/all?` +
          plexParams({ ...tok, type: 9, 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': 1000 }), { timeout: 30000 });
        const items = (j.MediaContainer && j.MediaContainer.Metadata) || [];
        for (const it of items) if (it.title) albums.push([it.parentTitle || '', it.title]);
        plexBusy = `Reading your music library… ${fmt(albums.length)} albums`;
        const el = document.getElementById('plexBusy'); if (el) el.textContent = plexBusy;
        if (items.length < 1000) break;
      }
    }
    const p = { k: 'plex', name: server.name, at: Date.now(), albums };
    await idbPut('meta', [p]);
    setPlex(p);
    asyncCache.clear(); // redraw Discover with "In Plex" marks
    plexBusy = '';
    render();
  } catch (e) {
    plexErr = e.message; plexBusy = ''; render();
  }
}

async function plexDisconnect() {
  if (!confirm('Disconnect Plex and forget your library on this phone?')) return;
  ['plex_token', 'plex_server'].forEach(k => localStorage.removeItem(k));
  const d = await db();
  await new Promise(res => { const tx = d.transaction('meta', 'readwrite'); tx.objectStore('meta').delete('plex'); tx.oncomplete = res; tx.onerror = res; });
  setPlex(null); asyncCache.clear(); render();
}

function plexSettingsHtml() {
  const connected = !!localStorage.getItem('plex_server');
  if (!connected && !plexPin && !plexBusy) preparePin().catch(() => {}); // ready for a one-tap sign-in
  let h = '<div class="sechead">Plex</div><div class="card">';
  if (connected && plex) {
    h += `<div class="cell"><span class="lab">Server</span><span class="val">${esc(plex.name || 'Plex')}</span></div>
      <div class="cell"><span class="lab">Albums</span><span class="val">${fmt(plex.albums.length)}</span></div>
      <div class="cell"><span class="lab">Updated</span><span class="val">${ago(Math.floor(plex.at / 1000))}</span></div>
      <button class="cell" id="plexRefresh" ${plexBusy ? 'disabled' : ''}>Refresh Library</button>
      <button class="cell danger" id="plexOff">Disconnect Plex</button>`;
  } else {
    h += `<button class="cell" id="plexSignIn" ${plexBusy ? 'disabled' : ''}>Sign In with Plex</button>
      <button class="cell" id="plexManual">Use a Server Address and Token…</button>
      <div id="plexManualBox" hidden>
        <div class="cell"><label for="plexUri">Server</label><input id="plexUri" placeholder="https://…plex.direct:32400" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
        <div class="cell"><label for="plexTok">Token</label><input id="plexTok" type="password" placeholder="X-Plex-Token" autocapitalize="off" autocorrect="off" spellcheck="false"></div>
        <button class="cell" id="plexManualGo">Connect</button></div>`;
  }
  h += '</div>';
  if (plexBusy) h += `<div class="secfoot"><span class="spinner"></span><span id="plexBusy">${esc(plexBusy)}</span></div>`;
  if (plexErr) h += `<div class="err">${esc(plexErr)}</div>`;
  h += '<div class="secfoot">Marks albums you already own with “In Plex” across Discover. The app only reads album and artist names from your library and never plays anything.</div>';
  return h;
}

document.addEventListener('click', e => {
  if (e.target.closest('#plexSignIn')) { plexSignIn(); return; }
  if (e.target.closest('#plexRefresh')) { plexRefresh(); return; }
  if (e.target.closest('#plexOff')) { plexDisconnect(); return; }
  if (e.target.closest('#plexManual')) { const b = document.getElementById('plexManualBox'); if (b) b.hidden = !b.hidden; return; }
  if (e.target.closest('#plexManualGo')) {
    const uri = document.getElementById('plexUri').value.trim(), token = document.getElementById('plexTok').value.trim();
    if (!/^https:\/\//.test(uri)) { plexErr = 'The server address must start with https:// (try your plex.direct address).'; render(); return; }
    if (!token) { plexErr = 'Enter your Plex token.'; render(); return; }
    plexConnect({ uri, token });
  }
});
