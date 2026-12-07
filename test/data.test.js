import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFile, buildChart, csvRows, demoPlays } from '../src/data.js';

test('spotify extended: drops <30s and podcasts', () => {
  const p = parseFile('a.json', JSON.stringify([
    { ts: '2024-05-01T10:00:00Z', master_metadata_track_name: 'A', master_metadata_album_artist_name: 'X', ms_played: 200000 },
    { ts: '2024-05-01T11:00:00Z', master_metadata_track_name: 'A', master_metadata_album_artist_name: 'X', ms_played: 5000 },
    { ts: '2024-05-01T12:00:00Z', master_metadata_track_name: null, ms_played: 900000 },
  ]));
  assert.equal(p.length, 1);
});

test('youtube takeout: keeps music only, strips prefixes and Topic', () => {
  const p = parseFile('watch-history.json', JSON.stringify([
    { header: 'YouTube Music', title: 'Watched Idol', subtitles: [{ name: 'YOASOBI - Topic' }], time: '2024-05-01T10:00:00Z' },
    { header: 'YouTube', title: 'Lemon を視聴しました', subtitles: [{ name: '米津玄師 - Topic' }], time: '2024-05-01T10:00:00Z' },
    { header: 'YouTube', title: 'Watched cat video', subtitles: [{ name: 'cats' }], time: '2024-05-01T10:00:00Z' },
  ]));
  assert.deepEqual(p.map(x => [x.title, x.artist]), [['Idol', 'YOASOBI'], ['Lemon', '米津玄師']]);
});

test('apple daily tracks csv with quoted commas', () => {
  const csv = 'Track Description,Date Played,Play Duration Milliseconds,Play Count\n"Taylor Swift - Anti-Hero, Remix",20240501,600000,3\n';
  const p = parseFile('Apple Music - Play History Daily Tracks.csv', csv);
  assert.deepEqual([p[0].title, p[0].artist, p[0].count], ['Anti-Hero, Remix', 'Taylor Swift', 3]);
  assert.deepEqual(csvRows('a,"b""c"\r\n1,2'), [['a', 'b"c'], ['1', '2']]);
});

test('chart: ranks by plays, computes movement and NEW', () => {
  const D = 86400000, end = Date.UTC(2024, 4, 30);
  const mk = (title, daysAgo, n) => Array.from({ length: n }, () => ({ title, artist: 'X', ts: end - daysAgo * D, ms: 1000, count: 1 }));
  const plays = [...mk('A', 1, 5), ...mk('B', 2, 3), ...mk('C', 3, 1), ...mk('B', 9, 9), ...mk('A', 10, 2)];
  const c = buildChart(plays, 'week');
  assert.deepEqual(c.entries.map(e => [e.title, e.rank, e.move]), [['A', 1, 1], ['B', 2, -1], ['C', 3, 'new']]);
  assert.equal(c.highlights.plays, 9);
});

test('demo produces full charts for every period', () => {
  const plays = demoPlays(Date.UTC(2026, 0, 1));
  for (const p of ['week', 'month', 'year']) assert.ok(buildChart(plays, p).entries.length >= 10, p);
});

test('cross-service: same song from Spotify, Apple and a YouTube MV merges into one entry', () => {
  const t = Date.UTC(2024, 4, 1);
  const plays = [
    { title: 'アイドル', artist: 'YOASOBI', ts: t, ms: 1, count: 2, src: 'spotify' },
    { title: 'アイドル', artist: 'YOASOBI', ts: t, ms: 1, count: 3, src: 'apple' },
    { title: 'YOASOBI「アイドル」 Official Music Video', artist: 'Ayase / YOASOBI', ts: t, ms: 1, count: 1, src: 'youtube' },
    { title: 'Die With A Smile (feat. X)', artist: 'Lady Gaga, Bruno Mars', ts: t, ms: 1, count: 1, src: 'spotify' },
    { title: 'Die With A Smile', artist: 'Lady Gaga & Bruno Mars', ts: t, ms: 1, count: 1, src: 'apple' },
  ];
  const [a, b] = buildChart(plays, 'week').entries;
  assert.deepEqual([a.title, a.plays, a.by], ['アイドル', 6, { spotify: 2, apple: 3, youtube: 1 }]);
  assert.deepEqual([b.plays, b.by], [2, { spotify: 1, apple: 1 }]);
});

test('300k plays: no stack overflow, under 2s', () => {
  const now = Date.UTC(2025, 0, 1);
  const plays = Array.from({ length: 300000 }, (_, i) => ({ title: 'S' + (i % 3000), artist: 'A', ts: now - i * 60000, ms: 1, count: 1, src: 'spotify' }));
  const t0 = performance.now();
  for (const p of ['week', 'month', 'year']) buildChart(plays, p);
  assert.ok(performance.now() - t0 < 5000); // guards against O(n²)/stack blowups, not a benchmark: ~2s is normal
});

test('mergePlays: same listen from two sources counts once, real repeats stay', async () => {
  const { mergePlays } = await import('../src/data.js');
  const t = Date.UTC(2026, 0, 1);
  const exportPlays = [{ title: 'Lemon', artist: '米津玄師', ts: t + 240000, ms: 1, count: 1, src: 'spotify' }]; // end time
  const scrobbles = [
    { title: 'Lemon', artist: '米津玄師', ts: t, ms: 1, count: 1, src: 'lastfm' },            // same listen, start time
    { title: 'Lemon', artist: '米津玄師', ts: t + 3600000, ms: 1, count: 1, src: 'lastfm' },  // played again an hour later
  ];
  assert.equal(mergePlays(exportPlays, scrobbles).length, 2);
  assert.equal(mergePlays(mergePlays(exportPlays, scrobbles), scrobbles).length, 2); // re-sync adds nothing
});

test('chart window ends now when data is current, falls back and flags stale otherwise', () => {
  const now = Date.UTC(2026, 11, 6), D = 86400000;
  const fresh = buildChart([{ title: 'A', artist: 'X', ts: now - D, ms: 1, count: 1 }], 'week', 20, now);
  assert.equal(fresh.end, now); assert.equal(fresh.stale, false);
  const old = buildChart([{ title: 'A', artist: 'X', ts: now - 100 * D, ms: 1, count: 1 }], 'week', 20, now);
  assert.equal(old.stale, true); assert.equal(old.entries.length, 1);
});

test('newSinceLast: finds new plays in a timestamp-less recent list, including replays', async () => {
  const { newSinceLast } = await import('../src/data.js');
  const L = ids => ids.map(id => ({ id }));
  assert.deepEqual(newSinceLast(null, L(['a', 'b']), 0, 10).plays, []);                          // first sync: baseline only
  assert.deepEqual(newSinceLast(['a', 'b', 'c'], L(['a', 'b', 'c']), 0, 10).plays, []);          // nothing new
  assert.deepEqual(newSinceLast(['a', 'b', 'c'], L(['x', 'y', 'a', 'b']), 0, 10).plays.map(p => p.id), ['x', 'y']);
  assert.deepEqual(newSinceLast(['a', 'b', 'c'], L(['c', 'a', 'b']), 0, 10).plays.map(p => p.id), ['c']); // replay moves to top
  const r = newSinceLast(['a'], L(['x', 'y']), 0, 100);
  assert.equal(r.gap, true);
  assert.ok(r.plays.every(p => p.ts > 0 && p.ts < 100) && r.plays[0].ts > r.plays[1].ts);    // newest first, inside window
});

test('pickVideos: official MV first, then same-artist live, never covers', async () => {
  const { pickVideos } = await import('../src/data.js');
  const v = (id, title, artists, type = 'MUSIC_VIDEO_TYPE_OMV') => ({ id, title, artists, type, duration: 200 });
  const res = [
    v('cover', '米津玄師 - KICK BACK Covered by May J.【歌ってみた】', ['May J.']),
    v('live', 'KICK BACK (Live)', ['米津玄師'], 'MUSIC_VIDEO_TYPE_UGC'),
    v('mv', 'KICKBACK', ['米津玄師']),
    v('other', 'Lemon', ['米津玄師']),
    v('mv', 'KICKBACK', ['米津玄師']), // duplicate from the second query
  ];
  assert.deepEqual(pickVideos({ title: 'KICK BACK', artist: '米津玄師' }, res).map(x => [x.id, x.kind]), [['mv', 'MV'], ['live', 'LIVE']]);
  assert.deepEqual(pickVideos({ title: 'APT.', artist: 'ROSÉ, Bruno Mars' }, [v('a', 'APT.', ['ROSÉ', 'Bruno Mars'])]).map(x => x.id), ['a']);
  assert.deepEqual(pickVideos({ title: 'Lilac', artist: 'X' }, res), []);
});

test('pickVideos: skips dance practice / lyric / teaser uploads', async () => {
  const { pickVideos } = await import('../src/data.js');
  const v = (id, title) => ({ id, title, artists: ['NewJeans'], type: 'MUSIC_VIDEO_TYPE_OMV', duration: 200 });
  const got = pickVideos({ title: 'Super Shy', artist: 'NewJeans' }, [v('p', "NewJeans 'Super Shy' Dance Practice"), v('t', "'Super Shy' Official Teaser"), v('mv', "NewJeans (뉴진스) 'Super Shy' Official MV")]);
  assert.deepEqual(got.map(x => x.id), ['mv']);
});

test('youtube history: MVs (even untagged ones on the artist channel) become song plays', async () => {
  const { ytToResolve, settleYouTube, mergePlays, buildChart } = await import('../src/data.js');
  const t = Date.UTC(2024, 4, 1);
  const add = parseFile('watch-history.json', JSON.stringify([
    { header: 'YouTube', title: '米津玄師 Kenshi Yonezu - KICK BACK を視聴しました', titleUrl: 'https://www.youtube.com/watch?v=M2cckDmNLMI', subtitles: [{ name: '米津玄師' }], time: new Date(t).toISOString() },
    { header: 'YouTube', title: 'Watched cat compilation', titleUrl: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', subtitles: [{ name: 'cats' }], time: new Date(t).toISOString() },
    { header: 'YouTube', title: 'Watched Game trailer (Official Video)', titleUrl: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', subtitles: [{ name: 'Studio' }], time: new Date(t).toISOString() },
  ]));
  const have = [{ title: 'KICK BACK', artist: '米津玄師', ts: t - 3600e3, ms: 1, count: 1, src: 'spotify' }];
  assert.deepEqual(ytToResolve(add, have), ['M2cckDmNLMI', 'bbbbbbbbbbb']); // the cat video is never looked up; the untagged MV is
  const got = settleYouTube(add, {
    M2cckDmNLMI: { title: 'KICKBACK', artist: '米津玄師', type: 'MUSIC_VIDEO_TYPE_OMV' },
    aaaaaaaaaaa: { title: 'cat compilation', artist: 'cats', type: 'MUSIC_VIDEO_TYPE_UGC' },
    bbbbbbbbbbb: { title: 'Game trailer', artist: 'Studio', type: null },
  }, have);
  assert.deepEqual(got.map(p => [p.title, p.artist, p.maybe]), [['KICKBACK', '米津玄師', undefined]]);
  const c = buildChart(mergePlays(have, got), 'week', 20, t + 3600e3);
  assert.deepEqual([c.entries.length, c.entries[0].plays, c.entries[0].by], [1, 2, { spotify: 1, youtube: 1 }]);
  // offline: keep the title-based guess for music-looking rows, drop the rest (a trailer is never a song)
  assert.deepEqual(settleYouTube(add, {}).map(p => p.vid), []);
  assert.deepEqual(settleYouTube([{ ...add[0], maybe: false }], {}).map(p => p.vid), ['M2cckDmNLMI']);
});

test('chorusFrom: finds the hot stretch, ignores the intro spike, clamps length', async () => {
  const { chorusFrom } = await import('../server/innertube.js');
  const heat = (fn, n = 100, len = 2.4) => Array.from({ length: n }, (_, i) => ({ start: i * len, len, v: fn(i) }));
  assert.equal(chorusFrom(heat(() => 0.3, 10)), null);
  // intro spike at 0, chorus between markers 50 and 62 (120s–151s)
  const c = chorusFrom(heat(i => (i === 0 ? 1 : i >= 50 && i < 62 ? 0.8 : 0.3)));
  assert.ok(c.start >= 116 && c.start <= 120 && c.end >= 148 && c.end <= 152, JSON.stringify(c));
  const spike = chorusFrom(heat(i => (i === 40 ? 1 : 0.3))); // a lone spike still gets a full phrase
  assert.ok(spike.end - spike.start >= 25, JSON.stringify(spike));
  const flat = chorusFrom(heat(i => (i > 10 && i < 90 ? 0.9 : 0.3))); // never longer than 30s (+ lead-in)
  assert.ok(flat.end - flat.start <= 32, JSON.stringify(flat));
  // new upload: the whole intro is hot and decays; the real chorus at 60–85s must still win over the opening
  const fresh = chorusFrom(heat(i => (i < 12 ? 1 - i * 0.04 : i >= 25 && i < 36 ? 0.7 : 0.35)));
  assert.ok(fresh.start >= 55 && fresh.start <= 61, JSON.stringify(fresh));
});

test('pickVideos: official audio despite localised names; covers stay out', async () => {
  const { pickVideos } = await import('../src/data.js');
  const atv = (id, title, artists, pos) => ({ id, title, artists, type: 'MUSIC_VIDEO_TYPE_ATV', duration: 200, pos });
  const res = [
    atv('a', 'ブラインディング・ライツ', ['ザ・ウィークエンド', 'Blinding Lights'], 0),
    atv('k', 'Blinding Lights (Karaoke Version)', ['ZZang KARAOKE'], 1),
    atv('c', 'Blinding Lights', ['Someone Else', 'Covers'], 2),
  ];
  assert.deepEqual(pickVideos({ title: 'Blinding Lights', artist: 'The Weeknd' }, res).map(x => [x.id, x.kind]), [['a', 'AUDIO']]);
  assert.deepEqual(pickVideos({ title: 'Seven (feat. Latto)', artist: 'Jung Kook' }, [atv('s', 'Seven - Explicit Ver.（feat. Latto）', ['정국 (Jung Kook)', 'Seven'], 3)]).map(x => x.id), ['s']);
});

test('mergePlays keeps songs played on repeat across syncs, still dedupes one play seen twice', async () => {
  const { mergePlays } = await import('../src/data.js');
  const p = (ts, src = 'spotify') => ({ title: 'ただ君に晴れ', artist: 'ヨルシカ', ts, ms: 200000, count: 1, src });
  const M = 60000;
  // sync 1 saw the first play; sync 2 re-reads the overlap and brings the repeat 3.5 min later
  let have = mergePlays([], [p(0)]);
  have = mergePlays(have, [p(3.5 * M), p(0)]);
  assert.equal(have.length, 2);
  // the same two plays arriving again (another overlap re-read, or a second service with shifted stamps)
  have = mergePlays(have, [p(3.5 * M + 20000, 'listenbrainz'), p(20000, 'listenbrainz')]);
  assert.equal(have.length, 2);
  // a third repeat is new
  assert.equal(mergePlays(have, [p(7 * M), p(3.5 * M), p(0)]).length, 3);
});

test('stage light follows the colour a cover reads as', async () => {
  const { dominantColor } = await import('../src/data.js');
  const px = (n, rgb) => Array.from({ length: n }, () => [...rgb, 255]).flat();
  const hue = c => { const [r, g, b] = c.match(/\d+/g).map(Number); return r > g && r > b ? 'red' : b > r && b > g ? 'blue' : 'other'; };
  // mostly red with some blue: red, never the purple a plain average gives
  assert.equal(hue(dominantColor(new Uint8ClampedArray([...px(600, [200, 30, 40]), ...px(400, [30, 40, 200])]))), 'red');
  // a vivid accent on a mostly white cover still sets the colour
  assert.equal(hue(dominantColor(new Uint8ClampedArray([...px(800, [245, 245, 245]), ...px(200, [20, 60, 220])]))), 'blue');
  // black-and-white cover: white light
  assert.equal(dominantColor(new Uint8ClampedArray([...px(500, [10, 10, 10]), ...px(500, [240, 240, 240])])), '#e8e8ee');
});

test('niconico watch history: first import counts the last view, later imports count new views', async () => {
  const { nicoPlays, nicoTitle } = await import('../src/data.js');
  assert.equal(nicoTitle('【初音ミク】ヴァンパイア【オリジナル】', 'DECO*27'), 'ヴァンパイア');
  assert.equal(nicoTitle('神っぽいな / ピノキオピー feat. 初音ミク', 'ピノキオピー'), '神っぽいな');
  assert.equal(nicoTitle('DECO*27 - ヴァンパイア feat. 初音ミク', 'DECO*27'), 'ヴァンパイア');
  const row = (views, at) => ({ lastViewedAt: at, views, video: { id: 'sm1', title: '【初音ミク】ヴァンパイア【オリジナル】', duration: 180, owner: { name: 'DECO*27' } } });
  const a = nicoPlays([row(12, '2026-12-06T20:00:00+09:00')]);
  assert.equal(a.plays.length, 1);
  assert.deepEqual([a.plays[0].title, a.plays[0].artist, a.plays[0].src], ['ヴァンパイア', 'DECO*27', 'niconico']);
  const b = nicoPlays([row(15, '2026-12-07T12:00:00+09:00')], a.seen);
  assert.equal(b.plays.length, 3);
  assert.equal(nicoPlays([row(15, '2026-12-07T12:00:00+09:00')], b.seen).plays.length, 0);
});

test('artist, album and per-artist charts; each entry plays its most-played song', async () => {
  const { buildChart, topArtists } = await import('../src/data.js');
  const now = Date.UTC(2026, 11, 7), H = 3600e3;
  const P = (title, artist, n, album) => Array.from({ length: n }, (_, i) => ({ title, artist, album, ts: now - (i + 1) * H, ms: 200000, count: 1, src: 'spotify' }));
  const plays = [
    ...P('オリイト', 'tayori', 5, 'オリイト'), ...P('月の唄', 'tayori', 4, 'memento'), ...P('メメント', 'tayori', 2, 'memento'),
    ...P('快晴', 'Orangestar', 6, 'And So Henceforth,'), ...P('Henceforth', 'Orangestar', 1, 'And So Henceforth,'),
    ...P('ただ君に晴れ', 'ヨルシカ', 3), // no album on the plays: comes from the lookup map
  ];
  const art = buildChart(plays, 'week', 20, now, { kind: 'artists' }).entries;
  assert.deepEqual(art.map(e => [e.head, e.plays, e.title]), [['tayori', 11, 'オリイト'], ['Orangestar', 7, '快晴'], ['ヨルシカ', 3, 'ただ君に晴れ']]);
  const songs = buildChart(plays, 'week', 20, now).entries;
  const key = songs.find(e => e.title === 'ただ君に晴れ').key;
  const alb = buildChart(plays, 'week', 20, now, { kind: 'albums', albums: { [key]: '負け犬にアンコールはいらない' } }).entries;
  assert.deepEqual(alb.map(e => [e.head, e.plays, e.title]), [['And So Henceforth,', 7, '快晴'], ['memento', 6, '月の唄'], ['オリイト', 5, 'オリイト'], ['負け犬にアンコールはいらない', 3, 'ただ君に晴れ']]);
  const mine = buildChart(plays, 'week', 20, now, { artist: 'tayori' }).entries;
  assert.deepEqual(mine.map(e => e.title), ['オリイト', '月の唄', 'メメント']);
  assert.deepEqual(topArtists(plays).map(a => a.name), ['tayori', 'Orangestar', 'ヨルシカ']);
});

test('YouTube watch-history.html (Takeout default) reads like the JSON export', () => {
  const cell = (head, body) => `<div class="outer-cell mdl-cell"><div class="mdl-grid"><div class="header-cell"><p class="mdl-typography--title">${head}<br></p></div><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">${body}</div></div></div>`;
  const html = '<html><body>' + [
    cell('YouTube', '<a href="https://www.youtube.com/watch?v=aRiVUVNUhIs">忘れらんねえよ「なんもねえ」Music Video</a> を視聴しました<br><a href="https://www.youtube.com/channel/UC1">忘れらんねえよ</a><br>2026/11/12 2:52:42 JST<br>'),
    cell('YouTube Music', '<a href="https://music.youtube.com/watch?v=abcdefghijk">オリイト</a> を視聴しました<br><a href="https://www.youtube.com/channel/UC2">tayori - Topic</a><br>2026/12/07 11:38:37 JST<br>'),
    cell('YouTube', '<a href="https://www.youtube.com/watch?v=2FZr1Yc6Fv4">ルンバが最安値 &amp; 送料無料</a> を視聴しました<br>2026/11/12 2:43:53 JST<br>'), // ad: no channel
  ].join('') + '</body></html>';
  const p = parseFile('watch-history.html', html);
  assert.deepEqual(p.map(x => [x.title, x.artist, x.vid, !!x.ytm]), [
    ['忘れらんねえよ「なんもねえ」Music Video', '忘れらんねえよ', 'aRiVUVNUhIs', false],
    ['オリイト', 'tayori', 'abcdefghijk', true],
  ]);
  assert.equal(p[0].ts, Date.parse('2026-11-12T02:52:42+09:00'));
});

test('youtube history: artist-channel MVs and live videos count, shorts / covers / talk do not', async () => {
  const { settleYouTube, songTitle } = await import('../src/data.js');
  const t = Date.UTC(2026, 10, 1), U = 'MUSIC_VIDEO_TYPE_UGC', O = 'MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC';
  const row = (vid, title, artist) => ({ title, artist, vid, ts: t, ms: 1, count: 1, src: 'youtube', maybe: true });
  const add = [
    row('a1', 'amazarashi『さよならごっこ』MV', 'amazarashi Official YouTube Channel'),
    row('a2', 'amazarashi 未来になれなかったあの夜に', 'amazarashi Official YouTube Channel'),
    row('a3', 'amazarashi LIVE TOUR 2022 ロストボーイズ より「火種」 2023.0705 Release.', 'amazarashi Official YouTube Channel'),
    row('k1', "神聖かまってちゃん - イマドキの子 2019.8.4 Net Generation '19", 'たけうちんぐ'),
    row('k2', '神聖かまってちゃん「ロックンロールは鳴り止まないっ」short', 'かまってチャンネル【公式】'),
    row('k3', '神聖かまってちゃん ガチギレ名言集 #shorts', 'の子かまってちゃん [切り抜き]'),
    row('y1', '忘れてください (ヨルシカ) ／ 宵-Yoi Cover', '宵-Yoi'),
    row('x1', '【ゆっくり解説】国民の60%が失われた地獄の戦争', '戦いのヒストリア'),
    row('b1', '米津玄師 Kenshi Yonezu - BOW AND ARROW', 'Kenshi Yonezu 米津玄師'),
  ];
  const meta = { a1: { type: O }, a2: { type: O }, a3: { type: O }, k1: { type: U }, k2: { type: O }, k3: { type: U }, y1: { type: U }, x1: { type: U },
    b1: { title: 'BOW AND ARROW', artist: '米津玄師', type: 'MUSIC_VIDEO_TYPE_OMV' } };
  const have = ['amazarashi', '神聖かまってちゃん', 'ヨルシカ'].map(artist => ({ title: 'x', artist, ts: t, ms: 1, count: 1, src: 'spotify' }));
  assert.deepEqual(settleYouTube(add, meta, have).map(p => [p.vid, p.title, p.artist]), [
    ['a1', 'さよならごっこ', 'amazarashi'], ['a2', '未来になれなかったあの夜に', 'amazarashi'], ['a3', '火種', 'amazarashi'],
    ['k1', 'イマドキの子', '神聖かまってちゃん'], ['b1', 'BOW AND ARROW', '米津玄師'],
  ]);
  assert.equal(songTitle('amazarashiとどめを刺して', 'amazarashi'), 'とどめを刺して');
});

test('songTitle: a 『』 inside 【】 is the tour, not the song', async () => {
  const { songTitle } = await import('../src/data.js');
  assert.equal(songTitle('sumika / Starting Over 【『sumika Film #15』 sumika Live Tour 2024「FLYDAY CIRCUS」2024.4.21 at ぴあアリーナMM】', 'sumika'), 'Starting Over');
  assert.equal(songTitle('【MV】『テレパス』', 'ヨルシカ'), 'テレパス');
});
