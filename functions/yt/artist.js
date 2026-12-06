// GET /yt/artist?name=… → { name, photo } | null
import { artist } from '../../server/innertube.js';

export async function onRequestGet({ request }) {
  const name = new URL(request.url).searchParams.get('name')?.trim();
  if (!name) return Response.json({ error: 'name がありません' }, { status: 400 });
  const a = await artist(name).catch(() => null);
  return Response.json(a, { headers: { 'cache-control': `public, max-age=${a ? 604800 : 3600}` } });
}
