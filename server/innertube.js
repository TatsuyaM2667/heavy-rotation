// YouTube / YouTube Music web-client endpoints (the same requests ytmusicapi makes), no login or API key.
// Used by the Pages Functions in functions/yt/ and, in dev, by the Vite middleware in vite.config.js.
// shortcut: unofficial endpoints, so YouTube can change the response shape; every caller degrades to "no data"
// (the show falls back to artwork, a fixed chorus guess, or the raw title).
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:88.0) Gecko/20100101 Firefox/88.0';
const P = { videos: 'EgWKAQIQAWoMEA4QChADEAQQCRAF', songs: 'EgWKAQIIAWoMEA4QChADEAQQCRAF', artists: 'EgWKAQIgAWoMEA4QChADEAQQCRAF' }; // ytmusicapi get_search_params()

async function call(endpoint, body, web = false) {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const host = web ? 'www.youtube.com' : 'music.youtube.com';
  const client = web ? { clientName: 'WEB', clientVersion: `2.${day}.01.00` } : { clientName: 'WEB_REMIX', clientVersion: `1.${day}.01.00` };
  const r = await fetch(`https://${host}/youtubei/v1/${endpoint}?alt=json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `https://${host}`, 'user-agent': UA },
    body: JSON.stringify({ context: { client: { ...client, hl: 'ja', gl: 'JP' } }, ...body }),
  });
  if (!r.ok) throw new Error(`YouTube ${r.status}`);
  return r.json();
}

const shelf = j => (j.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [])
  .find(c => c.musicShelfRenderer)?.musicShelfRenderer.contents || [];
const cols = m => (m?.flexColumns || []).map(c => c.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []);

// type: 'videos' (MVs, live clips) or 'songs' (official audio, which labels rarely block from embedding)
export async function searchVideos(q, type = 'videos') {
  const items = shelf(await call('search', { query: q, params: P[type] || P.videos }));
  return items.map(({ musicResponsiveListItemRenderer: m }, pos) => {
    const watch = m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint;
    const [title = [], meta = []] = cols(m);
    const len = meta.map(x => x.text).find(t => /^\d+(:\d\d)+$/.test(t)) || '';
    return {
      id: m?.playlistItemData?.videoId || watch?.videoId,
      title: title.map(x => x.text).join(''),
      type: watch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType,
      artists: meta.filter(x => x.navigationEndpoint?.browseEndpoint).map(x => x.text), // linked runs = artists/channels
      duration: len.split(':').reduce((s, n) => s * 60 + +n, 0),
      pos, // rank in YouTube's results
    };
  }).filter(v => v.id);
}

// The chorus, from YouTube's "most replayed" heatmap: the hottest stretch of the song, grown outwards while it
// stays well above the song's typical level. Returns { start, end } in seconds, or null without a heatmap.
export function chorusFrom(markers) {
  const n = markers.length;
  if (n < 20) return null;
  const v = markers.map((_, i) => (markers[Math.max(i - 1, 0)].v + markers[i].v + markers[Math.min(i + 1, n - 1)].v) / 3);
  // the opening is always "hot" (everyone starts there; on new uploads the whole intro is): never pick it
  const total = markers[n - 1].start + markers[n - 1].len;
  const lo = Math.max(Math.floor(n * 0.12), markers.findIndex(m => m.start >= Math.min(25, total * 0.3))), hi = Math.ceil(n * 0.94);
  let peak = lo;
  for (let i = lo; i < hi; i++) if (v[i] > v[peak]) peak = i;
  const base = v.slice(lo, hi).sort((a, b) => a - b)[(hi - lo) >> 1];
  const thr = base + (v[peak] - base) * 0.45;
  let l = peak, r = peak;
  while (l > lo && v[l - 1] >= thr) l--;
  while (r < hi - 1 && v[r + 1] >= thr) r++;
  let start = markers[l].start, end = markers[r].start + markers[r].len;
  const mid = (markers[peak].start + markers[peak].start + markers[peak].len) / 2;
  if (end - start < 20) { start = Math.max(markers[lo].start, mid - 12.5); end = start + 25; } // a lone spike: give it a full phrase
  if (end - start > 30) { start = Math.max(start, mid - 15); end = start + 30; } // the chorus, not the whole second half
  start = Math.max(0, start - 1.5); // lead-in so the first word isn't clipped
  return { start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10 };
}

export async function chorus(id) {
  const j = await call('next', { videoId: id }, true);
  const list = (j.frameworkUpdates?.entityBatchUpdate?.mutations || [])
    .map(m => m.payload?.macroMarkersListEntity?.markersList).find(l => l?.markerType === 'MARKER_TYPE_HEATMAP' || l?.markers?.[0]?.intensityScoreNormalized != null);
  return chorusFrom((list?.markers || []).map(m => ({ start: +m.startMillis / 1000, len: +m.durationMillis / 1000, v: +m.intensityScoreNormalized })));
}

// Canonical song for a video ID, as YouTube Music files it: an MV or a live clip on the artist's channel
// becomes { title: 'KICKBACK', artist: '米津玄師', type: 'MUSIC_VIDEO_TYPE_OMV' }.
// Uses the watch-next queue: the `player` endpoint answers datacenter IPs (Cloudflare) without videoDetails.
export async function resolve(id) {
  const j = await call('next', { videoId: id, isAudioOnly: true, enablePersistentPlaylistPanel: true });
  const v = j.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]
    ?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents?.[0]?.playlistPanelVideoRenderer;
  if (!v) return null;
  const by = v.longBylineText?.runs || [];
  const artists = by.filter(r => r.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ARTIST').map(r => r.text);
  return {
    title: (v.title?.runs || []).map(r => r.text).join(''),
    artist: artists.join(', ') || by[0]?.text || '',
    type: v.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType || null,
  };
}

// Artist photo: the wide header image of the artist's YouTube Music page (2880×1200).
export async function artist(name) {
  const m = shelf(await call('search', { query: name, params: P.artists }))[0]?.musicResponsiveListItemRenderer;
  const id = m?.navigationEndpoint?.browseEndpoint?.browseId;
  if (!id) return null;
  const h = (await call('browse', { browseId: id })).header;
  const th = (h?.musicImmersiveHeaderRenderer || h?.musicVisualHeaderRenderer)?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails
    || m.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const photo = th.at(-1)?.url;
  return photo ? { name: cols(m)[0]?.[0]?.text || name, photo } : null;
}

// Shared request handling for the functions: ?ids=a,b,c (max 40) → { a: …, b: … }, failures → null
export async function many(request, fn) {
  const ids = (new URL(request.url).searchParams.get('ids') || '').split(',').filter(x => /^[\w-]{11}$/.test(x)).slice(0, 40);
  if (!ids.length) return Response.json({ error: 'ids がありません' }, { status: 400 });
  const out = Object.fromEntries(await Promise.all(ids.map(async id => [id, await fn(id).catch(() => null)])));
  return Response.json(out, { headers: { 'cache-control': 'public, max-age=86400' } });
}
