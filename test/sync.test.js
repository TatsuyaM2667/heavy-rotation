// End-to-end of the ListenBrainz path (fetch → merge → chart) against a fake API: every bug that made plays
// "not show up" so far is pinned here, and `npm run deploy` refuses to ship while any of them fails.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = {};
globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
const { listenbrainzFetch } = await import('../src/sources.js');
const { mergePlays, buildChart } = await import('../src/data.js');

const NOW = Math.floor(Date.now() / 1000), MIN = 60;
let listens = [], fail = () => false, calls = 0;
const listen = (ago, title, artist = 'tayori', service = 'spotify.com') =>
  ({ listened_at: NOW - ago, track_metadata: { track_name: title, artist_name: artist, additional_info: { music_service: service, duration_ms: 240000 } } });
globalThis.fetch = async url => {
  calls++;
  if (fail(calls)) throw new TypeError('Failed to fetch'); // what a CORS-less gateway error looks like in a browser
  const max = +new URL(url).searchParams.get('max_ts');
  const page = listens.filter(l => l.listened_at < max).sort((a, b) => b.listened_at - a.listened_at).slice(0, 1000);
  return new Response(JSON.stringify({ payload: { listens: page, latest_listen_ts: Math.max(0, ...listens.map(l => l.listened_at)) } }), { status: 200 });
};
const sync = async have => mergePlays(have, await listenbrainzFetch('me', null));
const count = (plays, title) => buildChart(plays, 'week').entries.find(e => e.title === title)?.plays ?? 0;

beforeEach(() => { for (const k in store) delete store[k]; listens = []; fail = () => false; calls = 0; });

test('a listen that reaches ListenBrainz late (older timestamp than ones already synced) still counts', async () => {
  listens = [listen(10 * MIN, '月の唄')];
  let plays = await sync([]);
  listens.push(listen(2 * 60 * MIN, 'オリイト')); // Spotify → ListenBrainz delivered it an hour late
  plays = await sync(plays);
  assert.equal(count(plays, 'オリイト'), 1);
  assert.equal(plays.latest ?? undefined, undefined); // merge output is a plain array
});

test('a song on repeat counts every play, across syncs, and re-syncing adds nothing', async () => {
  listens = [listen(20 * MIN, 'オリイト')];
  let plays = await sync([]);
  listens.push(listen(16 * MIN, 'オリイト'), listen(12 * MIN, 'オリイト'));
  plays = await sync(plays);
  plays = await sync(plays);
  assert.equal(count(plays, 'オリイト'), 3);
});

test('a page failing like a CORS error is retried, nothing is lost', async () => {
  listens = Array.from({ length: 2500 }, (_, i) => listen(i * 5 * MIN, 'song' + (i % 40)));
  fail = n => n === 2; // the 2nd page fails once
  const plays = await sync([]);
  assert.equal(plays.length, 2500);
});

test('reports the newest listen ListenBrainz has, so the page can tell a delay upstream from a bug here', async () => {
  listens = [listen(30 * MIN, '蜃気楼'), listen(3 * MIN, '魔法')];
  const got = await listenbrainzFetch('me', null);
  assert.equal(got.latest, (NOW - 3 * MIN) * 1000);
  assert.ok(got.some(p => p.ts === got.latest));
});
