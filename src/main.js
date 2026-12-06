import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import gsap from 'gsap';
import { parseFile, buildChart, demoPlays, mergePlays } from './data.js';
import { SPOTIFY_ID, LASTFM_KEY, spotifyLogin, spotifyLogout, spotifyToken, spotifyRecent, spotifyTop, lastfmFetch } from './sources.js';
import { createStage } from './stage.js';
import { runShow } from './show.js';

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
let spTop = null, period = 'week';

const save = () => kv('readwrite', s => s.put(plays, 'plays')).then(() => '',
  () => 'ブラウザに記録を保存できませんでした。今回は使えますが、次に開いたときはもう一度読み込んでください。');

const time = new Intl.DateTimeFormat('ja-JP', { hour: 'numeric', minute: '2-digit' });
const auth = () => !!localStorage.getItem('sp_auth');

function refresh(msg = status.textContent) {
  const by = plays.reduce((m, p) => { const s = p.src === 'spotify-api' ? 'spotify' : p.src; m[s] = (m[s] || 0) + p.count; return m; }, {});
  document.querySelectorAll('.sources li').forEach(li => {
    const n = by[li.dataset.src];
    li.querySelector('output').textContent = n ? `${n.toLocaleString()} 回` : 'なし';
    li.classList.toggle('on', !!n);
  });
  const fm = localStorage.getItem('fm_user');
  $('spLogin').hidden = auth(); $('spOn').hidden = !auth();
  $('fmForm').hidden = !!fm; $('fmOn').hidden = !fm;
  $('fmName').textContent = fm || '';
  $('syncState').textContent = lastSync && (auth() || fm) ? `${time.format(lastSync)} に最新の再生を取り込みました。開いている間は5分ごとに更新します。` : '';
  status.textContent = msg;
  $('clear').hidden = !plays.length;
}

// Pull whatever was played since the last sync from every logged-in source.
let syncing = null, lastSync = 0;
function sync(force = false) {
  if (syncing) return syncing;
  const linked = auth() || location.search.includes('code=') || localStorage.getItem('fm_user');
  if (!linked) return Promise.resolve();
  if (!force && Date.now() - lastSync < 60000) return Promise.resolve();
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
    const fm = localStorage.getItem('fm_user');
    if (fm && LASTFM_KEY) {
      try {
        status.textContent = 'Last.fm から最新の再生を取り込んでいます';
        plays = mergePlays(plays, await lastfmFetch(fm, (n, t) => { status.textContent = `Last.fm から取り込んでいます（${n} / ${t} ページ）`; }));
      } catch (e) { notes.push(e.message); }
    }
    lastSync = Date.now();
    notes.push(await save());
    refresh(notes.filter(Boolean).join('\n'));
  })().finally(() => { syncing = null; });
  return syncing;
}

async function importFiles(files) {
  const errs = [];
  for (const f of files) {
    try { plays = mergePlays(plays, parseFile(f.name, await f.text())); }
    catch (e) { errs.push(e.message); }
  }
  refresh([...errs, await save()].filter(Boolean).join('\n'));
}

$('files').onchange = e => importFiles(e.target.files);
home.ondragover = e => { e.preventDefault(); home.classList.add('over'); };
home.ondragleave = e => { if (e.target === home) home.classList.remove('over'); };
home.ondrop = e => { e.preventDefault(); home.classList.remove('over'); importFiles(e.dataTransfer.files); };
document.querySelectorAll('[name=period]').forEach(r => r.onchange = () => { period = r.value; });

$('spLogin').disabled = !SPOTIFY_ID;
$('spLogin').title = SPOTIFY_ID ? '' : '.env に VITE_SPOTIFY_CLIENT_ID を設定すると使えます';
$('spLogin').onclick = () => spotifyLogin();
$('spOut').onclick = () => { spotifyLogout(); spTop = null; refresh(''); };
$('fmUser').disabled = !LASTFM_KEY;
$('fmForm').onsubmit = e => {
  e.preventDefault();
  const u = $('fmUser').value.trim();
  if (!u) return;
  if (u !== localStorage.getItem('fm_user')) localStorage.removeItem('fm_from');
  localStorage.setItem('fm_user', u);
  sync(true);
};
$('fmOut').onclick = () => { localStorage.removeItem('fm_user'); localStorage.removeItem('fm_from'); refresh(''); };
$('clear').onclick = async () => {
  plays = [];
  localStorage.removeItem('sp_after'); localStorage.removeItem('fm_from'); // so the next sync refetches from scratch
  refresh(await save());
};

function chartFor(source) {
  if (!source.some(p => p.src !== 'spotify-api') && spTop) {
    return { period, entries: spTop[period].slice(0, 20), highlights: null };
  }
  return buildChart(source, period);
}

async function start(source) {
  if (source === plays) { await sync(); source = plays; } // always show the latest
  const chart = chartFor(source);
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

$('start').onclick = () => start(plays);
$('demo').onclick = () => start(demoPlays());

gsap.fromTo('.wordmark', { fontVariationSettings: "'wdth' 62, 'wght' 900" }, { fontVariationSettings: "'wdth' 125, 'wght' 900", duration: 1.4, ease: 'expo.out' });
refresh('');
sync(true);
setInterval(() => sync(true), 5 * 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
