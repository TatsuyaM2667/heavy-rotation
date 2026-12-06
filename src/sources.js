// Network sources: Spotify Web API (PKCE, no backend) and iTunes Search for artwork + 30s previews.

const REDIRECT = location.origin + location.pathname;
const SCOPES = 'user-read-recently-played user-top-read';

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function spotifyLogin(clientId) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(64)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem('sp_verifier', verifier);
  localStorage.setItem('sp_client', clientId);
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: clientId, scope: SCOPES, redirect_uri: REDIRECT,
    code_challenge_method: 'S256', code_challenge: challenge,
  });
}

// Call on load: finishes the OAuth redirect if there is one. Returns an access token or null.
export async function spotifyToken() {
  const code = new URLSearchParams(location.search).get('code');
  if (code) {
    history.replaceState(null, '', REDIRECT);
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: localStorage.getItem('sp_client'), grant_type: 'authorization_code', code,
        redirect_uri: REDIRECT, code_verifier: sessionStorage.getItem('sp_verifier'),
      }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Spotify認証失敗: ' + (j.error_description || j.error));
    // shortcut: token kept 1h in sessionStorage without refresh; reconnect after expiry
    sessionStorage.setItem('sp_token', JSON.stringify({ t: j.access_token, exp: Date.now() + j.expires_in * 1000 }));
  }
  const s = JSON.parse(sessionStorage.getItem('sp_token') || 'null');
  return s && s.exp > Date.now() ? s.t : null;
}

const toPlay = (t, ts) => ({
  title: t.name, artist: t.artists.map(a => a.name).join(', '), ts, ms: t.duration_ms, count: 1,
  src: 'spotify-api', art: t.album.images[0]?.url,
});

// Recently played (real plays, last 50) + top tracks per term (Spotify's own ranking, no play counts).
export async function spotifyFetch(token) {
  const get = async p => {
    const r = await fetch('https://api.spotify.com/v1' + p, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error(`Spotify API ${r.status}`);
    return r.json();
  };
  const [recent, short, medium, long] = await Promise.all([
    get('/me/player/recently-played?limit=50'),
    ...['short_term', 'medium_term', 'long_term'].map(t => get(`/me/top/tracks?limit=50&time_range=${t}`)),
  ]);
  const top = j => j.items.map((t, i) => ({ ...toPlay(t, 0), rank: i + 1, plays: null, move: null, key: t.id }));
  return {
    plays: recent.items.map(i => toPlay(i.track, Date.parse(i.played_at))),
    top: { week: top(short), month: top(short), year: top(long), half: top(medium) },
  };
}

const cache = JSON.parse(localStorage.getItem('itunes') || '{}');
export async function lookup(title, artist) {
  const k = `${title}|${artist}`;
  if (!(k in cache)) {
    try {
      const r = await fetch('https://itunes.apple.com/search?' + new URLSearchParams({
        term: `${title} ${artist}`, entity: 'song', limit: 1, country: 'JP',
      }));
      const x = (await r.json()).results[0];
      cache[k] = x ? { art: x.artworkUrl100.replace('100x100bb', '1000x1000bb'), preview: x.previewUrl } : null;
      localStorage.setItem('itunes', JSON.stringify(cache));
    } catch { return null; } // offline / rate-limited: show gradient instead, retry next time
  }
  return cache[k];
}
