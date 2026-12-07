import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import gsap from 'gsap';
import { parseFile, buildChart, demoPlays, mergePlays, newSinceLast, ytToResolve, settleYouTube, nicoPlays, topArtists } from './data.js';
import {
  SPOTIFY_ID, LASTFM_KEY, APPLE_TOKEN, spotifyLogin, spotifyLogout, spotifyToken, spotifyRecent, spotifyTop, lastfmFetch, listenbrainzFetch, resolveVideos,
  appleLinked, appleLogin, appleLogout, appleRecent, ytStatus, ytLogin, ytLogout, ytRecent, lookup,
} from './sources.js';
import { createStage } from './stage.js';
import { runShow } from './show.js';
import { unlockAudio } from './viz.js';

const $ = id => document.getElementById(id);
const stage = createStage($('stage'));
const home = $('home'), showRoot = $('show'), status = $('status');

// IndexedDB, not localStorage: a multi-year Spotify export is far past localStorage's ~5MB
function kv(mode, op) {
  return new Promise((res, rej) => {
    const open = indexedDB.open('heavy-rotation', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode), req = op(tx.objectStore('kv'));
      tx.oncomplete = () => res(req.result);
      tx.onerror = () => rej(tx.error);
    };
  });
}
let plays = await kv('readonly', s => s.get('plays')).catch(() => null) || [];
let spTop = null, period = 'week', kind = 'songs';
// once: the old merge dropped songs played on repeat; re-read ListenBrainz / Last.fm in full to get them back
if (!localStorage.getItem('merge_v3')) { ['lb_from', 'fm_from'].forEach(k => localStorage.removeItem(k)); localStorage.setItem('merge_v3', '1'); } // v3: also backfills album names

const save = () => kv('readwrite', s => s.put(plays, 'plays')).then(() => '',
  () => 'ブラウザに記録を保存できませんでした。今回は使えますが、次に開いたときはもう一度読み込んでください。');

const time = new Intl.DateTimeFormat('ja-JP', { hour: 'numeric', minute: '2-digit' });
const auth = () => !!localStorage.getItem('sp_auth');
let yts = await ytStatus(); // null when the YouTube Music helper isn't running

const stamp = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const ago = t => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'たった今' : m < 60 ? `${m}分前` : m < 1440 ? `${Math.round(m / 60)}時間前` : stamp.format(t);
};

function refresh(msg = status.textContent) {
  const by = {}, newest = {};
  for (const p of plays) {
    const s = p.src === 'spotify-api' ? 'spotify' : p.src;
    by[s] = (by[s] || 0) + p.count;
    if (!(p.ts <= newest[s])) newest[s] = p.ts;
  }
  document.querySelectorAll('.sources li').forEach(li => {
    const n = by[li.dataset.src], t = newest[li.dataset.src];
    // the newest play per service shows where a delay sits (e.g. Last.fm → ListenBrainz import running behind)
    li.querySelector('output').textContent = n ? `${n.toLocaleString()} 回・最新 ${ago(t)}` : 'なし';
    li.classList.toggle('on', !!n);
  });
  const fm = localStorage.getItem('fm_user');
  // a login that can't work here (no API key on this deploy, no local YouTube helper) isn't shown at all:
  // a greyed-out button only read as "broken"
  $('spLogin').hidden = auth() || !SPOTIFY_ID; $('spOn').hidden = !auth();
  $('amLogin').hidden = appleLinked() || !APPLE_TOKEN; $('amOn').hidden = !appleLinked();
  $('ytLogin').hidden = !!yts?.linked || !yts?.configured; $('ytOn').hidden = !yts?.linked;
  $('ytCode').hidden = !yts?.pending || yts.linked;
  if (yts?.pending) { $('ytUrl').href = $('ytUrl').textContent = yts.pending.verification_url; $('ytUserCode').textContent = yts.pending.user_code; }
  $('fmForm').hidden = !!fm; $('fmOn').hidden = !fm;
  $('fmName').textContent = fm || '';
  // Last.fm keys now need a paid Pro plan: only show it when one is configured (or already linked)
  if (!LASTFM_KEY && !fm) $('fmForm').hidden = true;
  $('fmNote').hidden = !LASTFM_KEY;
  document.querySelector('li[data-src=lastfm]').hidden = !LASTFM_KEY && !by.lastfm;
  const lb = localStorage.getItem('lb_user');
  $('lbForm').hidden = !!lb; $('lbOn').hidden = !lb; $('lbName').textContent = lb || '';
  $('syncState').textContent = lastSync && linked() ? `${time.format(lastSync)} に更新しました（新しい再生 ${lastAdded.toLocaleString()} 回）。開いている間は2分ごとに更新します。` : '';
  $('syncNow').hidden = !linked();
  // say where a delay sits: has ListenBrainz got the play yet, and has this app taken in everything it has?
  const lbHave = lbLatest && plays.some(p => p.ts === lbLatest);
  $('lbState').textContent = !lbLatest ? '' : lbHave
    ? `ListenBrainz に届いている最新の再生は ${ago(lbLatest)} のもので、ここまで全部取り込んでいます。それより後に聴いた曲は、まだ Spotify などから ListenBrainz に届いていません（届くまで数分〜数時間かかることがあります）。`
    : `ListenBrainz には ${ago(lbLatest)} の再生まで届いていますが、まだ取り込めていません。「今すぐ全部更新」を押してください。`;
  $('lbState').classList.toggle('warn', !!lbLatest && !lbHave);
  status.textContent = msg;
  $('clear').hidden = !plays.length;
  fillArtists();
}

const linked = () => auth() || appleLinked() || yts?.linked || !!localStorage.getItem('fm_user') || !!localStorage.getItem('lb_user');

// Apple Music / YouTube Music: diff the timestamp-less "recently played" list against last time's.
function pullList(key, label, list, notes) {
  const prev = JSON.parse(localStorage.getItem(key + '_prev') || 'null');
  const r = newSinceLast(prev, list, +localStorage.getItem(key + '_since') || Date.now(), Date.now());
  plays = mergePlays(plays, r.plays.map(({ id, played, ...p }) => p));
  if (r.gap) notes.push(`${label}: 前回から聴いた曲が多く、一部を取り込めていない可能性があります。`);
  localStorage.setItem(key + '_prev', JSON.stringify(list.map(x => x.id)));
  localStorage.setItem(key + '_since', Date.now());
}

// Pull whatever was played since the last sync from every logged-in source.
let syncing = null, lastSync = 0, lastAdded = 0, lbLatest = 0;
// deep: the manual "update everything" button re-reads 30 days instead of 3 to catch very late scrobbles.
function sync(force = false, deep = false) {
  if (syncing) return syncing;
  if (!linked() && !location.search.includes('code=')) return Promise.resolve();
  if (!force && Date.now() - lastSync < 60000) return Promise.resolve();
  const overlap = deep ? 30 : 3, before = plays.length;
  syncing = (async () => {
    const notes = [];
    try {
      const token = SPOTIFY_ID && await spotifyToken();
      if (token) {
        status.textContent = 'Spotify から最新の再生を取り込んでいます';
        const r = await spotifyRecent(token);
        plays = mergePlays(plays, r.plays);
        if (r.gap) notes.push('前回から50曲以上聴いていたため、Spotify が覚えていない分は取り込めませんでした。Last.fm をつなぐと漏れなく記録できます。');
        spTop = await spotifyTop(token).catch(() => spTop);
      }
    } catch (e) { notes.push(e.message); }
    if (APPLE_TOKEN && appleLinked()) {
      try { status.textContent = 'Apple Music から最新の再生を取り込んでいます'; pullList('am', 'Apple Music', await appleRecent(), notes); }
      catch (e) { notes.push(e.message || 'Apple Music から取得できませんでした'); }
    }
    if (yts?.linked) {
      try { status.textContent = 'YouTube Music から最新の再生を取り込んでいます'; pullList('yt', 'YouTube Music', await ytRecent(), notes); }
      catch (e) { notes.push(e.message); }
    }
    const fm = localStorage.getItem('fm_user');
    if (fm && LASTFM_KEY) {
      try {
        status.textContent = 'Last.fm から最新の再生を取り込んでいます';
        plays = mergePlays(plays, await lastfmFetch(fm, (n, t) => { status.textContent = `Last.fm から取り込んでいます（${n} / ${t} ページ）`; }, overlap));
      } catch (e) { notes.push(e.message); }
    }
    const lb = localStorage.getItem('lb_user');
    if (lb) {
      try {
        status.textContent = 'ListenBrainz から最新の再生を取り込んでいます';
        const got = await listenbrainzFetch(lb, n => { status.textContent = `ListenBrainz から取り込んでいます（${n.toLocaleString()} 回分）`; }, overlap);
        // one play can sit on ListenBrainz twice (its Spotify importer + rescrobbled from the browser): merging the
        // plays with a known service first lets the unlabelled copy be recognised as the same listen
        plays = mergePlays(mergePlays(plays, got.filter(p => p.src !== 'listenbrainz')), got.filter(p => p.src === 'listenbrainz'));
        notes.push(got.partial);
        lbLatest = got.latest || lbLatest;
      } catch (e) { notes.push(e.message); }
    }
    lastSync = Date.now();
    lastAdded = plays.length - before;
    notes.push(await save());
    refresh(notes.filter(Boolean).join('\n'));
  })().finally(() => { syncing = null; });
  return syncing;
}

// niconico: the watch history can only be read on nicovideo.jp while logged in (nvapi allows only its own
// pages), so a bookmarklet reads it there and hands it over by postMessage, or as a file if this tab can't be reached.
async function importNico(items) {
  const r = nicoPlays(items, JSON.parse(localStorage.getItem('nico_seen') || '{}'));
  const before = plays.length;
  plays = mergePlays(plays, r.plays);
  localStorage.setItem('nico_seen', JSON.stringify(r.seen));
  refresh([`ニコニコの視聴履歴から ${(plays.length - before).toLocaleString()} 回分を取り込みました。`, await save()].filter(Boolean).join('\n'));
}
addEventListener('message', e => {
  if (!/^https:\/\/([a-z0-9-]+\.)*nicovideo\.jp$/.test(e.origin) || e.data?.type !== 'nico-history' || !Array.isArray(e.data.items)) return;
  importNico(e.data.items);
});
opener?.postMessage('hr-ready', '*'); // the bookmarklet waits for this before sending the history
{
  const app = JSON.stringify(location.origin);
  $('nicoLink').href = 'javascript:' + encodeURIComponent(`(async()=>{if(!/nicovideo\.jp$/.test(location.hostname)){alert('ニコニコ動画（nicovideo.jp）のページを開いてから押してください');return}const H={'X-Frontend-Id':'6','X-Frontend-Version':'0'},items=[];for(let p=1;p<=10;p++){const r=await fetch('https://nvapi.nicovideo.jp/v2/users/me/watch/history?page='+p+'&pageSize=100',{credentials:'include',headers:H});if(!r.ok){alert('視聴履歴を読めませんでした（'+r.status+'）。ニコニコにログインしているか確かめてください');return}const x=(await r.json()).data?.items||[];items.push(...x);if(x.length<100)break}const app=${app},w=open(app+'/');let sent=false;addEventListener('message',e=>{if(e.origin===app&&e.data==='hr-ready'&&!sent){sent=true;w.postMessage({type:'nico-history',items},app)}});setTimeout(()=>{if(sent)return;const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(items)],{type:'application/json'}));a.download='niconico-history.json';a.click();alert('Heavy Rotation に直接渡せなかったので niconico-history.json を保存しました。Heavy Rotation の画面にドロップしてください')},10000)})()`);
}

async function importFiles(files) {
  const errs = [];
  for (const f of files) {
    try {
      if (f.name.startsWith('niconico-history')) { await importNico(JSON.parse(await f.text())); continue; }
      let add = parseFile(f.name, await f.text());
      // YouTube history: turn MV / live / audio uploads into plays of the song itself, drop non-music videos
      const ids = ytToResolve(add, plays);
      let meta = {};
      if (ids.length) {
        const known = await kv('readonly', s => s.get('ytmeta')).catch(() => null) || {};
        meta = await resolveVideos(ids, known, (n, t) => { status.textContent = `YouTube の動画を曲に照らし合わせています（${n.toLocaleString()} / ${t.toLocaleString()}）`; });
        await kv('readwrite', s => s.put(meta, 'ytmeta')).catch(() => {});
      }
      add = settleYouTube(add, meta, plays);
      // a Takeout file is the whole history: it replaces what an earlier one gave (judged by older rules)
      if (ids.length) plays = plays.filter(p => !(p.src === 'youtube' && p.vid));
      plays = mergePlays(plays, add);
    } catch (e) { errs.push(e.message); }
  }
  refresh([...errs, await save()].filter(Boolean).join('\n'));
}

$('files').onchange = e => importFiles(e.target.files);
home.ondragover = e => { e.preventDefault(); home.classList.add('over'); };
home.ondragleave = e => { if (e.target === home) home.classList.remove('over'); };
home.ondrop = e => { e.preventDefault(); home.classList.remove('over'); importFiles(e.dataTransfer.files); };
document.querySelectorAll('[name=period]').forEach(r => r.onchange = () => { period = r.value; });
document.querySelectorAll('[name=kind]').forEach(r => r.onchange = () => { kind = r.value; $('artistPick').hidden = kind !== 'songs'; });
// the artists you play most, to rank just one artist's songs
function fillArtists() {
  const sel = $('artistPick'), keep = sel.value;
  sel.replaceChildren(new Option('すべてのアーティスト', ''), ...topArtists(plays.length ? plays : demoPlays()).map(a => new Option(`${a.name} の曲`, a.name)));
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : '';
}

$('spLogin').disabled = !SPOTIFY_ID;
$('spLogin').title = SPOTIFY_ID ? '' : '.env に VITE_SPOTIFY_CLIENT_ID を設定すると使えます';
$('spLogin').onclick = () => spotifyLogin();
$('spOut').onclick = () => { spotifyLogout(); spTop = null; refresh(''); };
$('fmUser').disabled = !LASTFM_KEY;

const FIRST = 'ここから先に聴いた曲を記録していきます。ログイン前の分はこのサービスから取得できないので、ファイルで追加してください。';
$('amLogin').disabled = !APPLE_TOKEN;
$('amLogin').title = APPLE_TOKEN ? '' : '.env に VITE_APPLE_DEVELOPER_TOKEN を設定すると使えます';
$('amLogin').onclick = async () => {
  try { await appleLogin(); await sync(true); refresh(FIRST); }
  catch (e) { refresh(e.message || 'Apple Music にログインできませんでした'); }
};
$('amOut').onclick = async () => { await appleLogout(); refresh(''); };

$('ytLogin').disabled = !yts?.configured;
$('ytLogin').title = yts ? (yts.configured ? '' : '.env に YTMUSIC_CLIENT_ID と YTMUSIC_CLIENT_SECRET を設定すると使えます') : 'npm run yt:install を一度実行してから npm run dev を起動し直すと使えます';
$('ytLogin').onclick = async () => {
  try {
    await ytLogin();
    yts = await ytStatus(); refresh('');
    // wait for the code to be entered on Google's page
    const t = setInterval(async () => {
      yts = await ytStatus();
      if (yts?.linked || !yts?.pending) { clearInterval(t); if (yts?.linked) { await sync(true); refresh(FIRST); } else refresh('YouTube Music のログインが完了しませんでした。もう一度お試しください。'); }
    }, 3000);
  } catch (e) { refresh(e.message); }
};
$('ytOut').onclick = async () => { await ytLogout().catch(() => {}); yts = await ytStatus(); refresh(''); };
$('fmForm').onsubmit = e => {
  e.preventDefault();
  const u = $('fmUser').value.trim();
  if (!u) return;
  if (u !== localStorage.getItem('fm_user')) localStorage.removeItem('fm_from');
  localStorage.setItem('fm_user', u);
  sync(true);
};
$('fmOut').onclick = () => { localStorage.removeItem('fm_user'); localStorage.removeItem('fm_from'); refresh(''); };
$('lbForm').onsubmit = e => {
  e.preventDefault();
  const u = $('lbUser').value.trim();
  if (!u) return;
  if (u !== localStorage.getItem('lb_user')) localStorage.removeItem('lb_from');
  localStorage.setItem('lb_user', u);
  sync(true);
};
$('lbOut').onclick = () => { localStorage.removeItem('lb_user'); localStorage.removeItem('lb_from'); refresh(''); };
$('syncNow').onclick = async e => {
  const b = e.currentTarget;
  b.disabled = true; b.textContent = '更新しています';
  await syncing; // let a running background sync finish, then do the full one
  await sync(true, true);
  b.disabled = false; b.textContent = '今すぐ全部更新';
};
$('clear').onclick = async () => {
  plays = [];
  ['sp_after', 'fm_from', 'lb_from', 'am_prev', 'yt_prev', 'nico_seen'].forEach(k => localStorage.removeItem(k)); // next sync refetches from scratch
  refresh(await save());
};

async function chartFor(source) {
  const artist = kind === 'songs' ? $('artistPick').value : '';
  if (kind === 'songs' && !artist && !source.some(p => p.src !== 'spotify-api') && spTop) {
    return { period, entries: spTop[period].slice(0, 20), highlights: null };
  }
  const albums = {};
  if (kind === 'albums') {
    // most plays don't carry an album name: look up the period's top songs that lack one (cached)
    const need = (buildChart(source, period, 80) || { entries: [] }).entries.filter(e => !e.album);
    for (let i = 0; i < need.length; i++) {
      status.textContent = `アルバムを調べています（${i + 1} / ${need.length}）`;
      const x = await lookup(need[i].title, need[i].artist);
      if (x?.album) albums[need[i].key] = x.album;
    }
    status.textContent = '';
  }
  return buildChart(source, period, 20, Date.now(), { kind, artist, albums });
}

async function start(source) {
  if (source === plays) { await sync(); source = plays; } // always show the latest
  const chart = await chartFor(source);
  if (!chart?.entries.length) { refresh('この期間の記録がありません。ログインするかファイルを追加するか、サンプルの記録で見てください。'); return; }
  await gsap.to(home, { autoAlpha: 0, scale: 0.96, duration: 0.6, ease: 'power3.in' });
  await runShow({
    chart, stage, root: showRoot,
    onExit: () => {
      showRoot.innerHTML = '';
      gsap.to(home, { autoAlpha: 1, scale: 1, duration: 0.8, ease: 'expo.out' });
    },
  });
}

$('start').onclick = () => { unlockAudio(); start(plays); };
$('demo').onclick = () => { unlockAudio(); start(demoPlays()); };

gsap.fromTo('.wordmark', { fontVariationSettings: "'wdth' 62, 'wght' 900" }, { fontVariationSettings: "'wdth' 125, 'wght' 900", duration: 1.4, ease: 'expo.out' });
refresh('');
sync(true);
setInterval(() => sync(true), 2 * 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
