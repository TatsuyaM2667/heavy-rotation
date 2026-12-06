import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import gsap from 'gsap';
import { parseFile, buildChart, demoPlays } from './data.js';
import { spotifyLogin, spotifyToken, spotifyFetch } from './sources.js';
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
  () => 'ブラウザに記録を保存できませんでした。今回は使えますが、次に開いたときはもう一度ファイルを追加してください。');

function refresh(msg = '') {
  const by = plays.reduce((m, p) => { const s = p.src === 'spotify-api' ? 'spotify' : p.src; m[s] = (m[s] || 0) + p.count; return m; }, {});
  document.querySelectorAll('.sources li').forEach(li => {
    const n = by[li.dataset.src];
    li.querySelector('output').textContent = n ? `${n.toLocaleString()} 回` : li.dataset.src === 'spotify' && spTop ? 'ログイン済み' : 'なし';
    li.classList.toggle('on', !!n);
  });
  status.textContent = msg;
  $('clear').hidden = !plays.length;
}

function merge(add) {
  // API plays overlap the export's tail; keep only those newer than the export
  const newest = plays.reduce((m, p) => p.src === 'spotify-api' ? m : Math.max(m, p.ts), 0);
  const seen = new Set(plays.map(p => p.title + p.ts)); // re-login returns the same recent plays
  plays = plays.concat(add.filter(p => !seen.has(p.title + p.ts) && (p.src !== 'spotify-api' || p.ts > newest)));
}

async function importFiles(files) {
  const errs = [];
  for (const f of files) {
    try { merge(parseFile(f.name, await f.text())); }
    catch (e) { errs.push(e.message); }
  }
  refresh([...errs, await save()].filter(Boolean).join('\n'));
}

$('files').onchange = e => importFiles(e.target.files);
home.ondragover = e => { e.preventDefault(); home.classList.add('over'); };
home.ondragleave = e => { if (e.target === home) home.classList.remove('over'); };
home.ondrop = e => { e.preventDefault(); home.classList.remove('over'); importFiles(e.dataTransfer.files); };
document.querySelectorAll('[name=period]').forEach(r => r.onchange = () => { period = r.value; });

$('spId').value = localStorage.getItem('sp_client') || '';
$('spForm').onsubmit = e => { e.preventDefault(); if ($('spId').value.trim()) spotifyLogin($('spId').value.trim()); };
$('clear').onclick = async () => { plays = []; await save(); refresh(); };

function chartFor(source) {
  if (!source.some(p => p.src !== 'spotify-api') && spTop) {
    return { period, entries: spTop[period].slice(0, 20), highlights: null };
  }
  return buildChart(source, period);
}

async function start(source) {
  const chart = chartFor(source);
  if (!chart?.entries.length) { refresh('この期間の記録がありません。ファイルを追加するか、サンプルの記録で見てください。'); return; }
  await gsap.to(home, { autoAlpha: 0, scale: 0.96, filter: 'blur(12px)', duration: 0.6, ease: 'power3.in' });
  await runShow({
    chart, stage, root: showRoot,
    onExit: () => {
      showRoot.innerHTML = '';
      gsap.to(home, { autoAlpha: 1, scale: 1, filter: 'blur(0px)', duration: 0.8, ease: 'expo.out' });
    },
  });
}

$('start').onclick = () => start(plays);
$('demo').onclick = () => start(demoPlays());

gsap.fromTo('.wordmark', { fontVariationSettings: "'wdth' 62, 'wght' 900" }, { fontVariationSettings: "'wdth' 125, 'wght' 900", duration: 1.4, ease: 'expo.out' });
refresh();

try {
  const token = await spotifyToken();
  if (token) {
    status.textContent = 'Spotify から直近の再生を取得しています';
    const sp = await spotifyFetch(token);
    spTop = sp.top;
    merge(sp.plays);
    refresh(await save());
  }
} catch (e) { refresh(e.message); }
