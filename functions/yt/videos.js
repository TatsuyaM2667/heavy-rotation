// GET /yt/videos?q=…[&type=songs] → [{ id, title, type, artists, duration }]
import { searchVideos } from '../../server/innertube.js';

export async function onRequestGet({ request }) {
  const u = new URL(request.url), q = u.searchParams.get('q')?.trim();
  if (!q) return Response.json({ error: 'q がありません' }, { status: 400 });
  try {
    return Response.json(await searchVideos(q, u.searchParams.get('type') || 'videos'), { headers: { 'cache-control': 'public, max-age=86400' } });
  } catch (e) {
    return Response.json({ error: `YouTube で動画を検索できませんでした（${e.message}）` }, { status: 502 });
  }
}
