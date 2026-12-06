// GET /yt/videos?q=… → [{ id, title, type, artists, duration }]
// Cloudflare Pages Function (and the dev server, via vite.config.js). Same request ytmusicapi makes for
// search(filter="videos"): YouTube Music's web client endpoint, no login or API key.
// shortcut: unofficial endpoint, so YouTube can change the response shape; the show then falls back to artwork.
const PARAMS = 'EgWKAQIQAWoMEA4QChADEAQQCRAF'; // ytmusicapi get_search_params('videos')

export async function searchVideos(q) {
  const d = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const r = await fetch('https://music.youtube.com/youtubei/v1/search?alt=json', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://music.youtube.com', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:88.0) Gecko/20100101 Firefox/88.0' },
    body: JSON.stringify({ context: { client: { clientName: 'WEB_REMIX', clientVersion: `1.${d}.01.00`, hl: 'ja', gl: 'JP' } }, query: q, params: PARAMS }),
  });
  if (!r.ok) throw new Error(`YouTube ${r.status}`);
  const sections = (await r.json()).contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  const items = sections.find(c => c.musicShelfRenderer)?.musicShelfRenderer.contents || [];
  return items.map(({ musicResponsiveListItemRenderer: m }) => {
    const watch = m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint;
    const [title = [], meta = []] = (m?.flexColumns || []).map(c => c.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []);
    const len = meta.map(x => x.text).find(t => /^\d+(:\d\d)+$/.test(t)) || '';
    return {
      id: m?.playlistItemData?.videoId || watch?.videoId,
      title: title.map(x => x.text).join(''),
      type: watch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType,
      artists: meta.filter(x => x.navigationEndpoint?.browseEndpoint).map(x => x.text), // linked runs = artists/channels
      duration: len.split(':').reduce((s, n) => s * 60 + +n, 0),
    };
  }).filter(v => v.id);
}

export async function onRequestGet({ request }) {
  const q = new URL(request.url).searchParams.get('q')?.trim();
  if (!q) return Response.json({ error: 'q がありません' }, { status: 400 });
  try {
    return Response.json(await searchVideos(q), { headers: { 'cache-control': 'public, max-age=86400' } });
  } catch (e) {
    return Response.json({ error: `YouTube で動画を検索できませんでした（${e.message}）` }, { status: 502 });
  }
}
