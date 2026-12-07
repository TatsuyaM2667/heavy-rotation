// Pure data layer: parse exports from each service into one play format, then rank.
// Play = { title, artist, ts (epoch ms), ms (listened ms), count, src, art? }

const DAY = 86400000;
const AVG_MS = 210000; // shortcut: YouTube exports carry no duration, so assume 3.5 min per play

export function parseFile(name, text) {
  if (name.toLowerCase().endsWith('.csv')) return parseAppleCsv(text);
  if (/\.html?$/i.test(name)) return parseYouTubeHtml(text);
  const json = JSON.parse(text);
  if (!Array.isArray(json)) throw new Error(`${name} は読み込めない形式です。Spotify と YouTube は .json、Apple Music は .csv を選んでください。`);
  const s = json.find(Boolean) || {};
  if ('master_metadata_track_name' in s) return parseSpotifyExtended(json);
  if ('trackName' in s && 'endTime' in s) return parseSpotifyAccount(json);
  if ('header' in s && 'time' in s) return parseYouTube(json);
  throw new Error(`${name} は読み込めない形式です。Spotify と YouTube は .json、Apple Music は .csv を選んでください。`);
}

// Spotify "Extended streaming history" (Streaming_History_Audio_*.json)
function parseSpotifyExtended(rows) {
  return rows
    .filter(r => r.master_metadata_track_name && r.ms_played >= 30000) // Spotify counts a stream at 30s
    .map(r => ({
      title: r.master_metadata_track_name,
      artist: r.master_metadata_album_artist_name || '',
      ts: Date.parse(r.ts), ms: r.ms_played, count: 1, src: 'spotify', album: r.master_metadata_album_album_name || undefined,
    }));
}

// Spotify "Account data" (StreamingHistory_music_*.json)
function parseSpotifyAccount(rows) {
  return rows
    .filter(r => r.trackName && r.msPlayed >= 30000)
    .map(r => ({
      title: r.trackName, artist: r.artistName,
      ts: Date.parse(r.endTime.replace(' ', 'T') + 'Z'), ms: r.msPlayed, count: 1, src: 'spotify',
    }));
}

// Google Takeout "watch-history.json" (YouTube + YouTube Music). Rows that look like music are plays; every
// other video is kept as `maybe` so settleYouTube() can still turn an MV watched on plain YouTube into a play.
// Takeout's default watch-history.html: same records as the JSON export, one "outer-cell" each. Turned into the
// JSON shape so the music / MV handling stays in one place. Ads ("Google 広告から") have no channel, like in JSON.
function parseYouTubeHtml(html) {
  const text = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;|&emsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  const rows = [];
  for (const cell of html.split('<div class="outer-cell').slice(1)) {
    const body = cell.match(/mdl-typography--body-1">([\s\S]*?)<\/div>/)?.[1] || '';
    const links = [...body.matchAll(/<a href="([^"]*)">([\s\S]*?)<\/a>/g)];
    const video = links.find(l => /watch\?v=/.test(l[1])), channel = links.find(l => /\/channel\/|\/@/.test(l[1]));
    const when = body.split('<br>').map(text).reverse().find(s => /\d:\d\d:\d\d/.test(s));
    if (!video || !when) continue;
    rows.push({
      header: text(cell.match(/mdl-typography--title">([\s\S]*?)<\/p>/)?.[1] || ''),
      title: text(video[2]), titleUrl: text(video[1]), time: htmlTime(when),
      subtitles: channel ? [{ name: text(channel[2]) }] : undefined,
    });
  }
  if (!rows.length) throw new Error('この HTML から YouTube の再生履歴が見つかりませんでした。watch-history.html を選んでください。');
  return parseYouTube(rows);
}
const TZ = { JST: '+09:00', KST: '+09:00', UTC: 'Z', GMT: 'Z' };
// "2026/12/07 11:38:37 JST" (ja) → ISO; other locales ("Dec 7, 2026, 11:38:37 AM JST") are left to Date.parse
function htmlTime(s) {
  const m = s.match(/(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d\d):(\d\d)(?: ([A-Z]{2,4}))?/), z = n => n.padStart(2, '0');
  if (m) return `${m[1]}-${z(m[2])}-${z(m[3])}T${z(m[4])}:${m[5]}:${m[6]}${TZ[m[7]] ?? ''}`;
  return s.replace(/\u202f/g, ' ').replace(/ ([A-Z]{2,4})$/, (_, t) => (TZ[t] ? ` GMT${TZ[t] === 'Z' ? '' : TZ[t].replace(':', '')}` : ''));
}

function parseYouTube(rows) {
  const out = [];
  for (const r of rows) {
    if (!r.title || !r.subtitles) continue; // removed / private videos have no channel
    const channel = r.subtitles[0]?.name || '';
    const ytm = r.header === 'YouTube Music';
    const music = ytm || /( - Topic|VEVO|Official)$/i.test(channel)
      || /official (music )?video|music video|lyric video|\bM\/?V\b/i.test(r.title);
    const p = {
      title: r.title.replace(/^Watched /, '').replace(/ を視聴しました$/, ''),
      artist: channel.replace(/ - Topic$/, '').replace(/VEVO$/i, ''),
      ts: Date.parse(r.time), ms: AVG_MS, count: 1, src: 'youtube',
    };
    const vid = r.titleUrl?.match(/[?&]v=([\w-]{11})/)?.[1];
    if (vid) p.vid = vid;
    if (ytm) p.ytm = true;
    if (!music) { if (!vid) continue; p.maybe = true; }
    out.push(p);
  }
  return out;
}

// YouTube plays → song plays. `meta` maps video ID → { title, artist, type } as YouTube Music files it.
// ytToResolve picks the IDs worth looking up: everything that looks like music, plus other videos whose channel
// is an artist you already listen to (an MV on the artist's own channel rarely says "MV" in its title).
const SONG_TYPES = new Set(['MUSIC_VIDEO_TYPE_OMV', 'MUSIC_VIDEO_TYPE_ATV']);
// Which watched videos to look up. Not all: a full history is ~15,000 videos, mostly not music, and YouTube
// throttles that many lookups. Anything that could be a song: music-looking, from an official / artist channel,
// or titled like one ("米津玄師 - BOW AND ARROW", 「」, live). Lookups are cached by ID.
const SONGISH = /「.+」|『.+』|\s[-–]\s|\s[/／]\s|official|公式|\bm\/?v\b|music|live|ライブ|feat\.|歌|topic$|vevo$/i;
export function ytToResolve(add, have = []) {
  const known = new Set();
  for (const p of [...have, ...add]) if (!p.maybe) for (const a of artistsOf(p.artist)) if (a.length > 1) known.add(squash(a));
  const knownList = [...known];
  return [...new Set(add.filter(p => p.vid && (!p.maybe || SONGISH.test(p.title) || SONGISH.test(p.artist)
    || knownList.some(a => squash(p.title + p.artist).includes(a)))).map(p => p.vid))];
}

// Not a listen to a song: shorts and teasers are snippets, the rest isn't the song (covers are someone else's).
const NOT_SONG = /#?shorts?\b|teaser|trailer|予告|告知|発売|販売|見学|メイキング|making|behind|切り抜き|解説|interview|インタビュー|reaction|cover|カバー|歌ってみた|弾いてみた|叩いてみた|踊ってみた|karaoke|カラオケ|practice|digest|ダイジェスト|名言|まとめ|メドレー|medley|ピアノアレンジ|piano (cover|arrange)|\[ピアノ\]|生誕|突破|ありがとう|雑談|配信/i;
const MARKED = /「.+」|『.+』|\s[-–]\s|official|music video|\bm\/?v\b|live|ライブ/i;
const squash = s => s.normalize('NFKC').toLowerCase().replace(/[\s・.]/g, '');

// YouTube plays → song plays. `meta` maps video ID → { title, artist, type } as YouTube Music files it.
// - official MV / audio (OMV, ATV): the canonical song
// - anything else that names an artist you listen to (their channel's MVs and live videos are filed as
//   "official source" or plain uploads): the song name taken from the title
// - played in YouTube Music: kept as is
export function settleYouTube(add, meta, have = []) {
  const known = new Map(); // squashed name → display name
  const learn = a => { for (const x of artistsOf(a)) if (squash(x).length > 1) known.set(squash(x), x); };
  for (const p of have) if (p.src !== 'youtube') learn(p.artist);
  for (const m of Object.values(meta)) if (m && SONG_TYPES.has(m.type)) learn(m.artist);
  const names = [...known.keys()].sort((x, y) => y.length - x.length); // longest first
  const out = [];
  for (const { maybe, ytm, ...p } of add) {
    const m = p.vid && meta[p.vid];
    if (m && SONG_TYPES.has(m.type)) {
      // a few canonical titles are still the video's ("ヨルシカ - 左右盲（OFFICIAL VIDEO）")
      out.push({ ...p, title: /official|「|『|【/i.test(m.title) ? songTitle(m.title, m.artist) || m.title : m.title, artist: m.artist });
      continue;
    }
    if (NOT_SONG.test(p.title)) continue;
    if (ytm) { out.push({ ...p, title: songTitle(p.title, p.artist) || p.title }); continue; }
    if (!m && maybe) continue; // couldn't look it up and doesn't look like music
    const official = m?.type === 'MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC'; // uploaded by the artist's own channel
    if (m && !official && !MARKED.test(p.title)) continue;
    const where = squash(p.title + ' ' + p.artist), k = names.find(n => where.includes(n));
    const artist = k ? known.get(k) : !m && p.artist.replace(/\s*(official|公式).*$|【公式】|\s*\/.*$/gi, '').trim(); // unresolved music-looking: its channel
    const title = artist && songTitle(p.title, artist);
    if (title && title.length <= 40) out.push({ ...p, title, artist });
  }
  return out;
}

// The song name inside a video title: "amazarashi『さよならごっこ』MV", "神聖かまってちゃん - イマドキの子 2019.8.4 ...",
// "【初音ミク】ヴァンパイア【オリジナル】", "神っぽいな / ピノキオピー feat. 初音ミク" → the song.
export function songTitle(t, artist = '') {
  let s = (t || '').normalize('NFKC').replace(/【[^】]*】/g, ' '); // 【MV】【Live at ...『tour』】: never the song
  const q = s.match(/「(.+?)」|『(.+?)』/);
  if (q) return (q[1] || q[2]).trim();
  s = s.replace(/\[[^\]]*\]|#\S+/g, ' ')
    .replace(/[(（][^)）]*(official|music video|mv|live|lyric|audio|ver\.|remaster)[^)）]*[)）]/gi, ' ').trim();
  const a = (artist || '').normalize('NFKC');
  for (const name of [a, ...artistsOf(a)]) {
    if (name && s.toLowerCase().startsWith(name.toLowerCase())) { s = s.slice(name.length).replace(/^\s*[-–:：/|｜]?\s*/, ''); break; }
  }
  return s.replace(/\s+[/／|｜]\s+.*$/, '').replace(/\s*(feat|ft)\..*$/i, '')
    .replace(/\s+(official|music video|m\/?v|lyric video|full|live|ライブ)\b.*$/i, '').replace(/(live\s*)?tour\b.*$/i, '')
    .replace(/\s+\d{4}[./]\d{1,2}([./]\d{1,2})?.*$/, '').trim();
}

// Apple "Apple Music - Play History Daily Tracks.csv" or "Apple Music Play Activity.csv"
function parseAppleCsv(text) {
  const [head, ...rows] = csvRows(text);
  const col = n => head.indexOf(n);
  const desc = col('Track Description'), date = col('Date Played'), plays = col('Play Count');
  const dur = col('Play Duration Milliseconds');
  const song = col('Song Name'), start = col('Event Start Timestamp');
  const artist = [col('Artist Name'), col('Container Artist Name')].find(i => i >= 0) ?? -1;
  const out = [];
  for (const r of rows) {
    if (desc >= 0 && date >= 0) {
      const [a, ...t] = (r[desc] || '').split(' - ');
      const d = r[date];
      if (!t.length || !/^\d{8}$/.test(d)) continue;
      out.push({
        title: t.join(' - '), artist: a,
        ts: Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), 12),
        ms: +r[dur] || 0, count: +r[plays] || 1, src: 'apple',
      });
    } else if (song >= 0 && start >= 0 && r[song]) {
      if (dur >= 0 && +r[dur] < 30000) continue;
      out.push({
        title: r[song], artist: artist >= 0 ? r[artist] : '',
        ts: Date.parse(r[start]), ms: +r[dur] || AVG_MS, count: 1, src: 'apple',
      });
    }
  }
  if (!out.length && desc < 0 && song < 0) throw new Error('Apple Music の .csv ですが、曲名と再生日の列が見つかりません。Play History Daily Tracks.csv を選んでください。');
  return out;
}

// RFC4180-ish CSV: quoted fields, escaped quotes, newlines inside quotes
export function csvRows(text) {
  const rows = [[]]; let f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { rows.at(-1).push(f); f = ''; }
    else if (c === '\n') { rows.at(-1).push(f.replace(/\r$/, '')); f = ''; rows.push([]); }
    else f += c;
  }
  rows.at(-1).push(f.replace(/\r$/, ''));
  return rows.filter(r => r.length > 1 || r[0]);
}

export const PERIODS = { week: 7, month: 30, year: 365 };

// Cross-service matching: the same song is spelled differently on each service
// ("Idol (feat. X)", "Idol - Remastered", "YOASOBI「アイドル」Official Music Video", "YOASOBI - Topic").
const NOISE = /\s*[(\[（【][^)\]）】]*(feat|ft\.|with|remaster|official|music video|lyric|audio|mv|live|ver\.)[^)\]）】]*[)\]）】]/gi;
const SEP = /\s*(?:,|&|、|\/| x | feat\.?| ft\.| with )\s*/i;
// All credited artists, so "Ayase / YOASOBI" and "YOASOBI" can still match.
export const artistsOf = a => (a || '').normalize('NFKC').replace(/ - Topic$|VEVO$|Official$/i, '')
  .split(SEP).map(x => x.trim()).filter(Boolean);
export function normTitle(t, artist) {
  let s = (t || '').normalize('NFKC');
  const q = s.match(/「(.+?)」|『(.+?)』/); // JP MV titles put the song in brackets
  if (q) s = q[1] || q[2];
  s = s.replace(NOISE, '').replace(/\s+-\s+(.*remaster.*|.*version.*|live.*|mono|stereo)$/i, '');
  const a = (artist || '').normalize('NFKC').replace(/ - Topic$/, '');
  if (a && s.toLowerCase().startsWith(a.toLowerCase() + ' - ')) s = s.slice(a.length + 3); // "Artist - Title"
  return s.toLowerCase().replace(/[\s"'’.!?]/g, '');
}
const cache = new WeakMap(); // regex work is the hot path on 100k+ plays
function ident(p) {
  let c = cache.get(p);
  if (!c) cache.set(p, c = { t: normTitle(p.title, p.artist), a: artistsOf(p.artist).map(x => x.toLowerCase().replace(/\s+/g, '')) });
  return c;
}
const SRC = { 'spotify-api': 'spotify', demo: 'spotify' };

// Adds plays that aren't already known. The same listen often arrives twice (Spotify export + Spotify login,
// or Spotify + its Last.fm scrobble) with timestamps a song-length apart (end time vs start time),
// so "same song within 6 minutes" counts as one listen. Repeats inside one batch are kept.
export function mergePlays(have, add, tol = 6 * 60000) {
  // each stored play absorbs at most one incoming play (the nearest in time): a song on repeat is several
  // plays minutes apart, which a plain "any stored play within 6 min?" check collapsed into one
  const idx = new Map();
  for (const p of have) { const t = ident(p).t; (idx.get(t) || idx.set(t, []).get(t)).push(p); }
  const fresh = [];
  for (const p of add) {
    const near = idx.get(ident(p).t) || [];
    let j = -1;
    near.forEach((q, k) => { if (Math.abs(q.ts - p.ts) < tol && (j < 0 || Math.abs(q.ts - p.ts) < Math.abs(near[j].ts - p.ts))) j = k; });
    if (j < 0) { fresh.push(p); continue; }
    if (p.album && !near[j].album) near[j].album = p.album; // a re-read can fill in what an older import lacked
    near.splice(j, 1);
  }
  return have.concat(fresh);
}

// Same song = same normalized title and at least one shared artist.
function rank(plays) {
  const byTitle = new Map(), all = [];
  const find = (t, a) => byTitle.get(t)?.find(e => e.arts.some(x => a.includes(x)));
  for (const p of plays) {
    const { t, a } = ident(p), src = SRC[p.src] || p.src;
    let e = find(t, a);
    if (!e) {
      e = { title: p.title, artist: p.artist, plays: 0, ms: 0, art: p.art, by: {}, src, t, arts: [...a] };
      (byTitle.get(t) || byTitle.set(t, []).get(t)).push(e);
      all.push(e);
    } else {
      for (const x of a) if (!e.arts.includes(x)) e.arts.push(x);
      if (e.src === 'youtube' && src !== 'youtube') Object.assign(e, { title: p.title, artist: p.artist, src }); // video titles are the noisiest
    }
    e.plays += p.count; e.ms += p.ms; e.art ||= p.art; e.album ||= p.album;
    e.by[src] = (e.by[src] || 0) + p.count;
  }
  all.sort((x, y) => y.plays - x.plays || y.ms - x.ms).forEach((e, i) => { e.rank = i + 1; });
  return { entries: all, find };
}

// Picks what to play for a chart entry from YouTube search results, CDTV-style: the official MV first,
// otherwise a live performance of the same song by the same artist. Covers/karaoke share the title but not
// the artist, so both must match. Returns up to 6 in order (later ones are fallbacks if embedding is blocked).
export const LIVE = /live|ライブ|first take|tour|武道館|ドーム|fes/i;
export const NOT_MV = /practice|teaser|behind|making|reaction|lyric|歌詞|karaoke|カラオケ|cover|歌ってみた|instrumental|shorts/i;
export function pickVideos(song, results) {
  const t = normTitle(song.title, song.artist);
  const key = s => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const arts = artistsOf(song.artist).map(key).filter(a => a.length > 1);
  // "정국 (Jung Kook)" credits "Jung Kook": containment either way
  const byArtist = r => r.artists.some(a => (a = key(a)) && arts.some(x => a.includes(x) || x.includes(a)));
  const seen = new Set(), uniq = results.filter(r => r.id && !seen.has(r.id) && seen.add(r.id) && !NOT_MV.test(r.title));
  const own = uniq.filter(byArtist);
  // YouTube uploads are often titled "Artist 'Song' Official MV": also try the quoted part
  const quoted = s => s.match(/['"「『‘“](.+?)['"」』’”]/)?.[1];
  const same = s => normTitle(s, song.artist) === t || (quoted(s) != null && normTitle(quoted(s), song.artist) === t);
  const mv = own.filter(r => r.type === 'MUSIC_VIDEO_TYPE_OMV' && !LIVE.test(r.title) && same(r.title));
  const live = own.filter(r => LIVE.test(r.title) && normTitle(r.title.replace(LIVE, ''), song.artist).includes(t));
  // official audio ("Topic" uploads) is the last resort: labels rarely block it, so the chorus still plays.
  // Song search localises names (ブラインディング・ライツ / ザ・ウィークエンド) but the album run keeps the original,
  // so accept a single whose album is the song, and the top hit even when the artist is spelled differently.
  const audio = uniq.filter(r => r.type === 'MUSIC_VIDEO_TYPE_ATV' && (same(r.title) || r.artists.some(same)) && (byArtist(r) || r.pos === 0));
  return [...mv.slice(0, 3).map(r => ({ ...r, kind: 'MV' })), ...live.slice(0, 2).map(r => ({ ...r, kind: 'LIVE' })), ...audio.slice(0, 1).map(r => ({ ...r, kind: 'AUDIO' }))].slice(0, 6);
}

// Apple Music and YouTube Music only expose a "recently played" list: newest first, no timestamps, and a song
// that is played again jumps back to the top. New plays = the head of the list in front of the part that still
// matches last time's order. Their times are unknown, so they are spread between the last sync and now.
// First sync only records the list (nothing is known about when those songs were played).
export function newSinceLast(prev, list, since, now) {
  const ids = list.map(x => x.id);
  if (!prev) return { plays: [], gap: false };
  let k = 0;
  for (; k < ids.length; k++) {
    const head = ids.slice(0, k), rest = ids.slice(k);
    const old = prev.filter(id => !head.includes(id));
    if (rest.every((id, i) => i >= old.length || id === old[i])) break;
  }
  const step = (now - since) / Math.max(k, 1);
  return {
    plays: list.slice(0, k).map((x, i) => ({ ...x, ts: Math.round(now - (i + 0.5) * step) })),
    gap: k === ids.length && k > 0, // the whole list is new: more may have been played than the list holds
  };
}

// Rolling window ending now, compared with the window before it. If the newest play is older than the window
// (only an old export loaded), end at that play instead and flag the chart as stale.
// kind: 'songs' (optionally only `artist`'s songs), 'artists' or 'albums'. An artist / album entry carries its
// most-played song (title/artist/art), which is what the show plays, plus head/sub for what it displays.
// albums: song key → album name for songs whose plays don't say (looked up elsewhere).
export function buildChart(plays, period, size = 20, now = Date.now(), { kind = 'songs', artist = '', albums = {} } = {}) {
  if (artist) { const a = artistKey(artist); plays = plays.filter(p => artistsOf(p.artist).some(x => artistKey(x) === a)); }
  if (!plays.length) return null;
  const days = PERIODS[period];
  const newest = plays.reduce((m, p) => Math.max(m, p.ts), 0); // spread would overflow the stack on 100k+ plays
  const stale = newest < now - days * DAY;
  const end = stale ? newest + 1 : now;
  const start = end - days * DAY, prevStart = start - days * DAY;
  const cur = plays.filter(p => p.ts >= start && p.ts < end);
  const prev = rank(plays.filter(p => p.ts >= prevStart && p.ts < start));
  const ranked = rank(cur);
  let entries;
  if (kind === 'songs') {
    entries = ranked.entries.slice(0, size).map(e => {
      const last = prev.find(e.t, e.arts)?.rank ?? null;
      return { ...e, key: songKey(e), last, move: last == null ? 'new' : last - e.rank };
    });
  } else {
    const keyOf = kind === 'artists' ? e => artistsOf(e.artist)[0] || null
      : e => { const al = e.album || albums[songKey(e)]; return al ? cleanAlbum(al) + '\u0000' + artistKey(artistsOf(e.artist)[0] || '') : null; };
    const before = new Map(group(prev.entries, keyOf).map(g => [g.key, g.rank]));
    entries = group(ranked.entries, keyOf).slice(0, size).map(g => {
      const last = before.get(g.key) ?? null, top = g.top;
      const head = kind === 'artists' ? g.name : cleanAlbum(g.name.split('\u0000')[0]);
      const more = `「${top.title}」${g.songs > 1 ? `ほか${g.songs - 1}曲` : ''}`;
      const sub = kind === 'artists' ? more : `${artistsOf(top.artist)[0] || top.artist}　${more}`;
      return { ...top, key: g.key, rank: g.rank, plays: g.plays, ms: g.ms, by: g.by, head, sub, last, move: last == null ? 'new' : last - g.rank };
    });
  }
  return { period, kind, artist, start, end, stale, entries, highlights: highlights(cur, ranked.entries.length) };
}

const songKey = e => e.t + '\u0000' + e.arts[0];
const artistKey = a => (a || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const cleanAlbum = a => a.replace(/\s+-\s+(Single|EP)$/i, '');

// Song entries (already ranked, most played first) grouped by artist or album; `top` = the group's most-played song.
function group(songs, keyOf) {
  const m = new Map();
  for (const e of songs) {
    const k = keyOf(e);
    if (!k) continue;
    const id = k.includes('\u0000') ? k : artistKey(k);
    let g = m.get(id);
    if (!g) m.set(id, g = { key: id, name: k, top: e, plays: 0, ms: 0, by: {}, songs: 0 });
    g.plays += e.plays; g.ms += e.ms; g.songs++;
    for (const [s, n] of Object.entries(e.by)) g.by[s] = (g.by[s] || 0) + n;
  }
  const all = [...m.values()].sort((x, y) => y.plays - x.plays || y.ms - x.ms);
  all.forEach((g, i) => { g.rank = i + 1; });
  return all;
}

// Artists by all-time plays, for picking whose songs to rank.
export function topArtists(plays, n = 60) {
  const m = new Map();
  for (const p of plays) {
    const a = artistsOf(p.artist)[0];
    if (!a) continue;
    const k = artistKey(a), x = m.get(k) || m.set(k, { name: a, plays: 0 }).get(k);
    x.plays += p.count;
  }
  return [...m.values()].sort((x, y) => y.plays - x.plays).slice(0, n);
}

function highlights(plays, tracks) {
  const by = f => {
    const m = new Map();
    for (const p of plays) { const k = f(p); m.set(k, (m.get(k) || 0) + p.count); }
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const artists = by(p => artistsOf(p.artist)[0] || '').filter(([a]) => a);
  const hours = by(p => new Date(p.ts).getHours());
  return {
    minutes: Math.round(plays.reduce((s, p) => s + p.ms, 0) / 60000),
    plays: plays.reduce((s, p) => s + p.count, 0),
    tracks,
    bySource: by(p => SRC[p.src] || p.src),
    artists: artists.length,
    topArtist: artists[0] || null,
    peakHour: hours[0]?.[0] ?? null,
  };
}

// Demo: plausible year of listening so the show runs without any import.
const DEMO = [
  ['アスノヨゾラ哨戒班', 'Orangestar'], ['ただ君に晴れ', 'ヨルシカ'], ['ケセラセラ', 'Mrs. GREEN APPLE'], ['緑地化計画', '文藝天国'],
  ['前前前世', 'RADWIMPS'], ['オリイト', 'tayori'], ['だから僕は音楽を辞めた', 'ヨルシカ'], ['快晴', 'Orangestar'],
  ['ライラック', 'Mrs. GREEN APPLE'], ['宿命論とチューリップ', '文藝天国'], ['スパークル', 'RADWIMPS'], ['風のたより', 'tayori'],
  ['春泥棒', 'ヨルシカ'], ['Henceforth', 'Orangestar'], ['青と夏', 'Mrs. GREEN APPLE'], ['シュノーケル', '文藝天国'],
  ['なんでもないや', 'RADWIMPS'], ['ゴースト', 'tayori'], ['花に亡霊', 'ヨルシカ'], ['DAYBREAK FRONTLINE', 'Orangestar'],
  ['ダンスホール', 'Mrs. GREEN APPLE'], ['エア・ブラスト', '文藝天国'], ['愛にできることはまだあるかい', 'RADWIMPS'], ['月の唄', 'tayori'],
  ['言って。', 'ヨルシカ'], ['空奏列車', 'Orangestar'], ['点描の唄', 'Mrs. GREEN APPLE'], ['初恋', '文藝天国'],
];

export function demoPlays(now = Date.now(), seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = [];
  for (let d = 0; d < 760; d++) {
    // each song's popularity drifts over time so ranks move week to week
    DEMO.forEach(([title, artist], i) => {
      const w = Math.max(0, Math.sin(d / (25 + i * 3) + i) + 0.6) * (1.6 - i / DEMO.length);
      const n = Math.floor(w * rnd() * 2.2);
      for (let k = 0; k < n; k++) {
        out.push({ title, artist, ts: now - d * DAY - rnd() * DAY, ms: 150000 + rnd() * 90000, count: 1, src: 'demo' });
      }
    });
  }
  return out;
}

// The colour the cover reads as: the hue that covers the most of it (weighted by how vivid each pixel is),
// averaged within that hue only. A plain average turned red + blue covers into a purple neither has.
export function dominantColor(d) {
  const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let vivid = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2], max = Math.max(r, g, b), min = Math.min(r, g, b), s = max ? (max - min) / max : 0;
    if (s < 0.2 || max < 40) continue; // greys, whites and near-black don't vote
    let h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
    h = ((h * 60) + 360) % 360;
    const w = s * (max / 255), k = bins[Math.floor(h / 30)];
    k.w += w; k.r += r * w; k.g += g * w; k.b += b * w; vivid++;
  }
  if (vivid < d.length / 4 * 0.06) return '#e8e8ee'; // black-and-white cover: white light, not a made-up colour
  const k = bins.reduce((a, x) => (x.w > a.w ? x : a));
  return `rgb(${(k.r / k.w) | 0},${(k.g / k.w) | 0},${(k.b / k.w) | 0})`;
}

// niconico watch history (nvapi v2, read on nicovideo.jp by the bookmarklet): one row per video with the last
// view time and the user's running view count. Plays = how much that count grew since the last import; a first
// import only knows the last view happened, so it counts one there (older views have no date to chart them by).
export function nicoPlays(items, seen = {}) {
  const plays = [], next = { ...seen };
  for (const it of items) {
    const v = it.video || it, last = Date.parse(it.lastViewedAt || ''), views = Math.max(1, +it.views || 1);
    if (!v.id || !v.title || !last) continue;
    const n = v.id in seen ? views - seen[v.id] : 1, ms = (v.duration || 210) * 1000;
    next[v.id] = views;
    for (let k = 0; k < Math.min(n, 50); k++) plays.push({ title: nicoTitle(v.title, v.owner?.name), artist: v.owner?.name || '', ts: last - k * ms, ms, count: 1, src: 'niconico' });
  }
  return { plays, seen: next };
}

export const nicoTitle = (t, owner) => songTitle(t, owner) || t;
