import { pickVideos, artistsOf } from './data.js';

// Network sources: Spotify Web API (PKCE, no backend), Last.fm scrobbles, iTunes Search for artwork + previews.
// Keys come from .env once (see .env.example) so the page itself only shows login buttons.

const env = import.meta.env || {}; // undefined under node (tests)
export const SPOTIFY_ID = env.VITE_SPOTIFY_CLIENT_ID || '';
export const LASTFM_KEY = env.VITE_LASTFM_API_KEY || '';
export const APPLE_TOKEN = env.VITE_APPLE_DEVELOPER_TOKEN || '';

const REDIRECT = globalThis.location ? location.origin + location.pathname : '';
const SCOPES = 'user-read-recently-played user-top-read';
const AVG_MS = 210000;

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function spotifyLogin() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem('sp_verifier', verifier);
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: SPOTIFY_ID, scope: SCOPES, redirect_uri: REDIRECT,
    code_challenge_method: 'S256', code_challenge: challenge,
  });
}

export const spotifyLogout = () => { localStorage.removeItem('sp_auth'); localStorage.removeItem('sp_after'); };

async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: SPOTIFY_ID, ...body }),
  });
  const j = await r.json();
  if (!r.ok) {
    if (j.error === 'invalid_grant') spotifyLogout(); // revoked or expired: user has to log in again
    throw new Error('Spotify にログインできませんでした（' + (j.error_description || j.error) + '）');
  }
  const old = JSON.parse(localStorage.getItem('sp_auth') || '{}');
  // refresh token persisted so the login survives reloads; personal local app, so localStorage is acceptable
  localStorage.setItem('sp_auth', JSON.stringify({ t: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000, refresh: j.refresh_token || old.refresh }));
  return j.access_token;
}

// Finishes the OAuth redirect if there is one, refreshes when expired. Returns an access token or null.
export async function spotifyToken() {
  const code = new URLSearchParams(location.search).get('code');
  if (code) {
    history.replaceState(null, '', REDIRECT);
    return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: sessionStorage.getItem('sp_verifier') });
  }
  const a = JSON.parse(localStorage.getItem('sp_auth') || 'null');
  if (!a) return null;
  if (a.exp > Date.now()) return a.t;
  return a.refresh ? tokenRequest({ grant_type: 'refresh_token', refresh_token: a.refresh }) : null;
}

const toPlay = (t, ts) => ({
  title: t.name, artist: t.artists.map(a => a.name).join(', '), ts, ms: t.duration_ms, count: 1,
  src: 'spotify-api', art: t.album.images[0]?.url, album: t.album.name,
});

async function spGet(token, path) {
  const r = await fetch('https://api.spotify.com/v1' + path, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error(`Spotify から取得できませんでした（${r.status}）`);
  return r.json();
}

// Spotify only remembers the last 50 plays, so we pull everything after the last sync each time.
// gap = true when 50 came back, i.e. there may have been more than Spotify still remembers.
export async function spotifyRecent(token) {
  const after = +localStorage.getItem('sp_after') || 0;
  const j = await spGet(token, `/me/player/recently-played?limit=50${after ? '&after=' + after : ''}`);
  const plays = j.items.map(i => toPlay(i.track, Date.parse(i.played_at)));
  const newest = plays.reduce((m, p) => Math.max(m, p.ts), after);
  localStorage.setItem('sp_after', newest);
  return { plays, gap: after > 0 && plays.length === 50 };
}

export async function spotifyTop(token) {
  const top = async range => (await spGet(token, `/me/top/tracks?limit=50&time_range=${range}`)).items
    .map((t, i) => ({ ...toPlay(t, 0), rank: i + 1, plays: null, move: null, key: t.id }));
  const [short, long] = await Promise.all([top('short_term'), top('long_term')]);
  return { week: short, month: short, year: long };
}

// Last.fm: full scrobble history (all services that scrobble: Spotify, Apple Music, YouTube Music…),
// incrementally from the last synced timestamp.
// ListenBrainz: free, no API key, CORS open. Pages backwards from now (max_ts) until reaching the last sync.
// Each listen says which app played it (music_service), so plays keep their real source, unlike Last.fm.
const LB_SRC = { 'spotify.com': 'spotify', 'music.apple.com': 'apple', 'youtube.com': 'youtube', 'music.youtube.com': 'youtube' };
// Scrobblers deliver late with the original timestamps (FastScrobbler's recovered plays, ListenBrainz's
// Last.fm import runs hours behind), so a cursor at "newest listen seen" would skip them forever. Each sync
// re-reads `overlapDays` before the cursor; mergePlays drops the ones already counted.
const DAY_S = 86400;
const sleep = ms => new Promise(res => setTimeout(res, ms));
// ListenBrainz answers a page in 3–15s and its gateway errors / rate-limit replies carry no CORS header,
// so the browser only sees "Failed to fetch": retry those with backoff, and pace by its rate-limit headers.
async function lbPage(url) {
  for (let wait = 2000; ; wait *= 2) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (r.status === 429 || r.status >= 500) throw new Error(`ListenBrainz から取得できませんでした（${r.status}）`);
      if (r.headers.get('X-RateLimit-Remaining') === '0') await sleep((+r.headers.get('X-RateLimit-Reset-In') + 1) * 1000);
      return r;
    } catch (e) {
      if (wait > 32000) throw e;
      await sleep(wait);
    }
  }
}

export async function listenbrainzFetch(user, onProgress, overlapDays = 3) {
  const seen = +localStorage.getItem('lb_from') || 0, plays = [];
  const from = seen && seen - overlapDays * DAY_S;
  for (let max = Math.floor(Date.now() / 1000) + 1; ;) {
    let r;
    try { r = await lbPage(`https://api.listenbrainz.org/1/user/${encodeURIComponent(user)}/listens?count=1000&max_ts=${max}`); }
    catch {
      // keep what arrived (merging is duplicate-safe) but leave the cursor alone, so the next sync re-reads the rest
      plays.partial = 'ListenBrainz が混み合っていて途中までしか取り込めませんでした。続きは次の更新で取り込みます。';
      return plays;
    }
    if (r.status === 404) throw new Error(`ListenBrainz に「${user}」というユーザーが見つかりません`);
    if (!r.ok) throw new Error(`ListenBrainz から取得できませんでした（${r.status}）`);
    const { payload } = await r.json();
    plays.latest ??= (payload.latest_listen_ts || 0) * 1000; // newest listen ListenBrainz has: shows where a delay sits
    const got = payload.listens.filter(l => l.listened_at > from);
    for (const { listened_at, track_metadata: t } of got) {
      const info = t.additional_info || {};
      plays.push({ title: t.track_name, artist: t.artist_name, album: t.release_name || undefined, ts: listened_at * 1000, ms: info.duration_ms || AVG_MS, count: 1, src: LB_SRC[info.music_service] || 'listenbrainz' });
    }
    onProgress?.(plays.length);
    if (got.length < 1000) break;
    max = got[got.length - 1].listened_at;
  }
  localStorage.setItem('lb_from', Math.floor(plays.reduce((m, p) => Math.max(m, p.ts), seen * 1000) / 1000));
  return plays;
}

export async function lastfmFetch(user, onProgress, overlapDays = 3) {
  const seen = +localStorage.getItem('fm_from') || 0;
  const from = seen && seen - overlapDays * DAY_S; // see listenbrainzFetch
  const page = async n => {
    const r = await fetch('https://ws.audioscrobbler.com/2.0/?' + new URLSearchParams({
      method: 'user.getrecenttracks', user, api_key: LASTFM_KEY, format: 'json', limit: 200, page: n, ...(from && { from: from + 1 }),
    }), { cache: 'no-store' });
    const j = await r.json();
    if (j.error) throw new Error(j.error === 6 ? `Last.fm に「${user}」というユーザーが見つかりません` : `Last.fm から取得できませんでした（${j.message}）`);
    return j.recenttracks;
  };
  const first = await page(1);
  const pages = +first['@attr'].totalPages || 0;
  const all = [first];
  for (let n = 2; n <= pages; n += 4) { // Last.fm allows ~5 requests/s
    all.push(...await Promise.all([n, n + 1, n + 2, n + 3].filter(x => x <= pages).map(page)));
    onProgress?.(Math.min(n + 3, pages), pages);
    await new Promise(r => setTimeout(r, 900));
  }
  const plays = all.flatMap(rt => [].concat(rt.track || []))
    .filter(t => t.date && !t['@attr']?.nowplaying) // the "now playing" row has no timestamp yet
    .map(t => ({ title: t.name, artist: t.artist['#text'], album: t.album?.['#text'] || undefined, ts: +t.date.uts * 1000, ms: AVG_MS, count: 1, src: 'lastfm' }));
  localStorage.setItem('fm_from', Math.floor(plays.reduce((m, p) => Math.max(m, p.ts), seen * 1000) / 1000));
  return plays;
}

// Apple Music via MusicKit on the Web (needs a developer token from a paid Apple Developer account).
let musicKit = null;
async function appleKit() {
  if (musicKit) return musicKit;
  if (!window.MusicKit) {
    await new Promise((res, rej) => {
      const sc = Object.assign(document.createElement('script'), { src: 'https://js-cdn.music.apple.com/musickit/v3/musickit.js', async: true });
      document.addEventListener('musickitloaded', res, { once: true });
      sc.onerror = () => rej(new Error('Apple Music のログイン部品を読み込めませんでした'));
      document.head.append(sc);
    });
  }
  musicKit = await MusicKit.configure({ developerToken: APPLE_TOKEN, app: { name: 'Heavy Rotation', build: '1' } });
  return musicKit;
}
export const appleLinked = () => localStorage.getItem('am_linked') === '1';
export async function appleLogin() { await (await appleKit()).authorize(); localStorage.setItem('am_linked', '1'); }
export async function appleLogout() {
  localStorage.removeItem('am_linked'); localStorage.removeItem('am_prev');
  await (await appleKit()).unauthorize().catch(() => {});
}
// Up to 50 recently played songs, newest first, without play times.
export async function appleRecent() {
  const mk = await appleKit();
  if (!mk.isAuthorized) { localStorage.removeItem('am_linked'); throw new Error('Apple Music のログインが切れました。もう一度ログインしてください。'); }
  const out = [];
  for (let offset = 0; offset < 50; offset += 10) { // 10 per page is within every documented limit
    const { data } = await mk.api.music('/v1/me/recent/played/tracks', { limit: 10, offset, types: 'songs' });
    out.push(...data.data);
    if (data.data.length < 10) break;
  }
  return out.map(x => ({
    id: x.id, title: x.attributes.name, artist: x.attributes.artistName, ms: x.attributes.durationInMillis || AVG_MS,
    art: x.attributes.artwork?.url.replace('{w}', 600).replace('{h}', 600), count: 1, src: 'apple',
  }));
}

// YouTube Music via the local helper (tools/ytmusic_server.py, proxied at /yt by Vite).
async function yt(path, method = 'GET') {
  const r = await fetch('/yt/' + path, { method }).catch(() => null);
  const j = r && await r.json().catch(() => null); // Vite answers with a non-JSON error when the helper is down
  if (!j) throw new Error('YouTube Music の補助サーバーが動いていません。npm run yt:install を一度実行してから npm run dev を起動し直してください。');
  if (!r.ok) throw new Error(j.error);
  return j;
}
export const ytStatus = () => yt('status').catch(() => null);
export const ytLogin = () => yt('login', 'POST');
export const ytLogout = () => { localStorage.removeItem('yt_prev'); return yt('logout', 'POST'); };
export async function ytRecent() {
  return (await yt('history')).map(x => ({ ...x, ms: x.ms || AVG_MS, count: 1, src: 'youtube' }));
}

// MV / live clip / official audio for a chart entry, each with its chorus window, via functions/yt/ (no key).
// undefined = unreachable / stalled (30s), null = not found
const getJson = url => fetch(url, { signal: AbortSignal.timeout(30000) }).then(r => (r.ok ? r.json() : undefined)).catch(() => undefined);
['yv2', 'yv3'].forEach(k => localStorage.removeItem(k)); // older chorus windows: from 0:00 / up to 45s
const vcache = JSON.parse(localStorage.getItem('yv4') || '{}');
export async function findVideos(song) {
  const k = `${song.title}|${song.artist}`;
  if (!(k in vcache)) {
    const q = `${song.title} ${artistsOf(song.artist)[0] || ''}`;
    const res = await Promise.all([[q, 'videos'], [q + ' live', 'videos'], [q, 'songs']].map(([s, type]) =>
      getJson(`/yt/videos?type=${type}&q=${encodeURIComponent(s)}`)));
    if (res.every(r => r === undefined)) return []; // search unavailable: don't cache, try again next show
    const list = pickVideos(song, res.flat().filter(Boolean)).map(({ id, kind, duration }) => ({ id, kind, duration }));
    const ch = list.length ? await getJson('/yt/chorus?v=3&ids=' + list.map(v => v.id).join(',')) /* v: bust day-long HTTP caches of old windows */ || {} : {};
    // no heatmap (new or niche upload): guess the first chorus at ~30% for 30s
    vcache[k] = list.map(v => ({ ...v, chorus: ch[v.id] || { start: Math.max(25, Math.round(v.duration * 0.3)), end: Math.max(25, Math.round(v.duration * 0.3)) + 30 } }));
    localStorage.setItem('yv4', JSON.stringify(vcache));
  }
  return vcache[k];
}

// Artist photo (wide YouTube Music header), cached per artist name.
const acache = JSON.parse(localStorage.getItem('ap') || '{}');
export async function artistPhoto(name) {
  if (!name) return null;
  if (!(name in acache)) {
    const a = await getJson('/yt/artist?name=' + encodeURIComponent(name));
    if (a === undefined) return null;
    acache[name] = a?.photo || null;
    localStorage.setItem('ap', JSON.stringify(acache));
  }
  return acache[name];
}

// Video ID → canonical song (see settleYouTube in data.js). 40 IDs per request, 4 requests at a time.
export async function resolveVideos(ids, known = {}, onProgress) {
  const todo = ids.filter(id => !(id in known)), meta = { ...known };
  let left = todo, done = 0;
  // a whole batch fails now and then when YouTube is busy (a full history is ~400 batches): retry those rounds
  for (let round = 0; left.length && round < 4; round++) {
    if (round) await new Promise(r => setTimeout(r, 3000 * round));
    const chunks = Array.from({ length: Math.ceil(left.length / 40) }, (_, i) => left.slice(i * 40, i * 40 + 40)), failed = [];
    for (let i = 0; i < chunks.length; i += 4) {
      const part = chunks.slice(i, i + 4), got = await Promise.all(part.map(c => getJson('/yt/resolve?ids=' + c.join(','))));
      got.forEach((g, k) => {
        if (!g) { failed.push(...part[k]); return; }
        for (const [id, m] of Object.entries(g)) if (m) meta[id] = m; // null = no such video: looked up again next import
        done += part[k].length;
      });
      onProgress?.(done, todo.length);
    }
    left = failed;
  }
  return meta;
}

const cache = JSON.parse(localStorage.getItem('itunes') || '{}');
export async function lookup(title, artist) {
  const k = `${title}|${artist}`;
  if (!(k in cache) || (cache[k] && !('album' in cache[k]))) { // entries cached before albums were kept: look again
    try {
      const r = await fetch('https://itunes.apple.com/search?' + new URLSearchParams({
        term: `${title} ${artist}`, entity: 'song', limit: 1, country: 'JP',
      }));
      const x = (await r.json()).results[0];
      cache[k] = x ? { art: x.artworkUrl100.replace('100x100bb', '1000x1000bb'), preview: x.previewUrl, album: x.collectionName || '' } : null;
      localStorage.setItem('itunes', JSON.stringify(cache));
    } catch { return null; } // offline / rate-limited: show gradient instead, retry next time
  }
  return cache[k];
}
