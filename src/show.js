// The broadcast: one GSAP master timeline with a label per rank so skip = seek to next label.
import gsap from 'gsap';
import { lookup, findVideos } from './sources.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });
const fmtShort = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' });
const EASE = 'expo.out';

const hashColor = s => `hsl(${[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)} 85% 60%)`;

// Saturation-weighted average of the artwork, pushed to full brightness.
function artColor(url) {
  return new Promise(res => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = 16;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data;
      let r = 0, gg = 0, b = 0, w = 0;
      for (let i = 0; i < d.length; i += 4) {
        const k = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) + 8;
        r += d[i] * k; gg += d[i + 1] * k; b += d[i + 2] * k; w += k;
      }
      const m = Math.max(r, gg, b) / w || 1;
      if ((Math.max(r, gg, b) - Math.min(r, gg, b)) / w / m < 0.25) return res(null); // greyscale art would white out the stage
      res(`rgb(${(r / w / m * 255) | 0},${(gg / w / m * 255) | 0},${(b / w / m * 255) | 0})`);
    };
    img.onerror = () => res(null);
    img.src = url;
  });
}

async function enrich(e) {
  const videos = findVideos(e);
  if (!e.art || !e.preview) {
    const x = await lookup(e.title, e.artist);
    e.art ||= x?.art; e.preview = x?.preview;
  }
  e.color = (e.art && await artColor(e.art)) || hashColor(e.title);
  e.videos = (await videos).filter(v => !blocked.has(v.id));
}

// Labels often disable embedding on their official MVs (player error 101/150) and nothing in search results
// says so in advance, so we learn it at playback and skip those IDs on later shows.
const blocked = new Set(JSON.parse(localStorage.getItem('yt_blocked') || '[]'));
const block = id => { blocked.add(id); localStorage.setItem('yt_blocked', JSON.stringify([...blocked])); };

// YouTube IFrame API, loaded once on first use.
let ytApi;
const loadYT = () => ytApi ??= new Promise(res => {
  if (window.YT?.Player) return res(window.YT);
  window.onYouTubeIframeAPIReady = () => res(window.YT);
  document.head.append(Object.assign(document.createElement('script'), { src: 'https://www.youtube.com/iframe_api' }));
});
// Start near the chorus rather than on the intro: MVs ~30% in, live clips ~20% in (after the MC/intro).
const startAt = v => Math.round((v.duration || 0) * (v.kind === 'MV' ? 0.3 : 0.2));

const SOURCES = { spotify: 'Spotify', apple: 'Apple Music', youtube: 'YouTube', lastfm: 'Last.fm', listenbrainz: 'ListenBrainz' };
const srcBar = (by, cls = '') => {
  const parts = Object.entries(by || {}).filter(([, v]) => v).sort((a, b) => b[1] - a[1]);
  return parts.length ? `<div class="srcbar ${cls}" role="img" aria-label="${parts.map(([k, v]) => `${SOURCES[k] || k} ${v}回`).join('、')}">${parts.map(([k, v]) => `<i class="s-${k}" style="flex:${v}"></i>`).join('')}</div>` : '';
};
const srcLegend = (by, pct) => {
  const tot = Object.values(by).reduce((s, v) => s + v, 0);
  return `<ul class="legend">${Object.entries(by).filter(([, v]) => v).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<li class="s-${k}">${SOURCES[k] || k} <b>${pct ? Math.round(v / tot * 100) + '%' : v + '回'}</b></li>`).join('')}</ul>`;
};

const moveHtml = e =>
  e.move === 'new' ? '<span class="move new">初登場</span>'
  : e.move == null ? ''
  : e.move > 0 ? `<span class="move up">↑${e.move}<small>前回${e.last}位</small></span>`
  : e.move < 0 ? `<span class="move down">↓${-e.move}<small>前回${e.last}位</small></span>`
  : '<span class="move stay">前回と同じ</span>';

const artHtml = e => e.art
  ? `<img src="${esc(e.art)}" alt="" crossorigin="anonymous">`
  : `<div class="art-fallback" style="--c:${e.color}">${esc(e.title.slice(0, 1))}</div>`;

const entryHtml = e => `
  <section class="entry ${e.rank <= 3 ? 'top' : ''}" style="--accent:${e.color}" aria-label="${e.rank}位 ${esc(e.title)} ${esc(e.artist)}">
    <div class="rank">${e.rank}</div>
    <figure class="art${e.videos?.length ? ' wide' : ''}">${artHtml(e)}<div class="yt"></div><div class="art-shine"></div></figure>
    <div class="meta">
      ${moveHtml(e)}
      <div class="line"><h2>${esc(e.title)}</h2></div>
      <div class="line"><p>${esc(e.artist)}</p></div>
      ${e.plays != null ? `<div class="count"><b>${e.plays}</b>回 <span>${Math.round(e.ms / 60000)}分</span></div>${srcBar(e.by)}${srcLegend(e.by)}` : '<div class="count">Spotify のトップトラック</div>'}
    </div>
  </section>`;

const PERIOD = {
  week: { name: '週間', now: '今週', span: 'この1週間' },
  month: { name: '月間', now: '今月', span: 'この30日' },
  year: { name: '年間', now: '今年', span: 'この1年' },
};

export async function runShow({ chart, stage, root, onExit }) {
  const { entries, highlights: h, period } = chart;
  const P = PERIOD[period];
  const n = entries.length;
  root.innerHTML = '<p class="loading">チャートを集計しています</p>';
  await Promise.all(entries.map(enrich));

  const range = chart.start ? `${fmt.format(chart.start)} – ${fmt.format(chart.end - 1)}` : 'Spotify のトップトラック';
  const topArtistArt = h?.topArtist && entries.find(e => e.artist.includes(h.topArtist[0]))?.art;
  const tickerText = entries.map(e => `<span><b>${e.rank}位</b>${esc(e.title)}<i>${esc(e.artist)}</i></span>`).join('');
  const bySrc = h ? Object.fromEntries(h.bySource) : {};

  root.innerHTML = `
    <div class="show">
      <div class="bug"><b>HR</b><span>${P.name}<br>${chart.start ? fmtShort.format(chart.start) + '–' + fmtShort.format(chart.end - 1) : ''}</span></div>
      <div class="intro">
        <p class="intro-when">${range}</p>
        <h1 class="intro-title">Heavy<br>Rotation</h1>
        <p class="intro-sub">${chart.stale ? `記録が${fmt.format(chart.end - 1)}までしかないため、その日までの${P.name}チャートです。` : `${P.name}チャート、${n}位から発表します`}</p>
      </div>
      <div class="slot">${entries.map(entryHtml).join('')}</div>
      <ol class="ladder">${entries.map(e => `<li style="--accent:${e.color}"><b>${e.rank}</b><span>${esc(e.title)}</span></li>`).join('')}</ol>
      <div class="interstitial top3"><span>ここからは上位3曲</span><strong>TOP 3</strong></div>
      <div class="interstitial drum"><span>${P.now}の第1位は</span><strong>1</strong></div>
      ${h ? `
      <div class="hl hl-min"><p>${P.span}に聴いた時間</p><strong data-count="${h.minutes}">0</strong><p>分</p></div>
      <div class="hl hl-artist">${topArtistArt ? `<img src="${esc(topArtistArt)}" alt="">` : ''}<p>いちばん聴いたアーティスト</p><strong>${esc(h.topArtist?.[0] || '—')}</strong><p>${h.topArtist?.[1] || 0}回</p></div>
      <div class="hl hl-mix"><p>どこで聴いたか</p>${srcBar(bySrc, 'big')}${srcLegend(bySrc, true)}
        <p class="sum">${h.plays.toLocaleString()}回再生、${h.tracks.toLocaleString()}曲、${h.artists.toLocaleString()}組のアーティスト。${h.peakHour != null ? `よく聴くのは${h.peakHour}時台。` : ''}</p></div>` : ''}
      <div class="finale">
        <header><h2>Heavy Rotation</h2><p>${P.name}チャート ${range}</p></header>
        <ol>${entries.map(e => `<li style="--accent:${e.color}"><b class="pos">${e.rank}</b>${e.art ? `<img src="${esc(e.art)}" alt="">` : '<i class="noart"></i>'}<div class="t"><span>${esc(e.title)}</span><small>${esc(e.artist)}</small></div>${moveHtml(e)}${e.plays != null ? `<span class="n">${e.plays}回</span>${srcBar(e.by, 'mini')}` : ''}</li>`).join('')}</ol>
        <div class="finale-actions"><button class="replay">もう一度見る</button><button class="exit">最初の画面に戻る</button></div>
      </div>
      <div class="ticker" aria-hidden="true"><div class="ticker-track">${tickerText}${tickerText}</div></div>
      <div class="flash"></div>
      <div class="confetti"></div>
      <nav class="controls"><button class="mute">音を消す</button><button class="skip">次へ</button></nav>
    </div>`;

  const q = s => root.querySelector(s), qa = s => [...root.querySelectorAll(s)];
  const show = q('.show');

  // Audio: 30s iTunes previews for the top 3
  let audio = null, muted = false;
  const stopAudio = () => { if (audio) { const a = audio; gsap.to(a, { volume: 0, duration: 0.6, onComplete: () => a.pause() }); audio = null; } };
  // MV / live clip: plays inside the entry's frame; falls through the candidates when embedding is blocked
  let player = null, seq = 0;
  const stopVideo = () => {
        seq++;
    qa('.art.playing').forEach(f => f.classList.remove('playing'));
    if (!player) return;
    const p = player, o = { v: 80 };
    player = null;
    gsap.to(o, { v: 0, duration: 0.4, onUpdate: () => p.setVolume?.(o.v), onComplete: () => p.destroy?.() });
  };
  const playVideo = async (fig, list, fallback) => {
    stopVideo();
    const my = seq, YT = await loadYT();
    if (my !== seq) return; // skipped while the API was loading
    const host = fig.querySelector('.yt');
    host.innerHTML = '<div></div>';
    let i = 0;
    player = new YT.Player(host.firstChild, {
      videoId: list[0].id, width: '100%', height: '100%',
      playerVars: { autoplay: 1, controls: 0, start: startAt(list[0]), rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0 },
      events: {
        onReady: ev => { if (my !== seq) return; if (muted) ev.target.mute(); else ev.target.unMute(); ev.target.setVolume(80); ev.target.playVideo(); },
        onStateChange: ev => { if (my === seq && ev.data === YT.PlayerState.PLAYING) { fig.dataset.kind = list[i].kind; fig.classList.add('playing'); } },
        onError: ev => {
          if (my !== seq) return;
          if (ev.data === 101 || ev.data === 150) block(list[i].id);
          if (++i < list.length) return ev.target.loadVideoById({ videoId: list[i].id, startSeconds: startAt(list[i]) });
          fig.classList.remove('wide'); // nothing embeddable: back to the artwork (and preview audio for the top 3)
          fallback();
        },
      },
    });
  };

  const playAudio = url => {
    stopAudio();
    if (!url) return;
    audio = new Audio(url); audio.volume = 0; audio.muted = muted;
    audio.play().catch(() => {});
    gsap.to(audio, { volume: 0.8, duration: 1.5 });
  };

  const tl = gsap.timeline({ paused: true });
  const fx = (fn, at) => tl.call(fn, null, at);

  // Intro
  tl.addLabel('intro')
    // the wordmark stretches from the narrowest to the widest cut of Archivo
    .fromTo('.intro-title', { fontVariationSettings: "'wdth' 62, 'wght' 900", clipPath: 'inset(0 100% 0 0)' }, { fontVariationSettings: "'wdth' 125, 'wght' 900", clipPath: 'inset(0 0% 0 0)', duration: 1.6, ease: EASE })
    .from('.bug', { xPercent: 120, duration: 0.6, ease: EASE }, '<0.3')
    .from('.intro-when, .intro-sub', { opacity: 0, duration: 0.6, stagger: 0.2 }, '<0.4')
    .from('.ticker', { yPercent: 100, duration: 0.6, ease: EASE }, '<')
    .to('.intro', { clipPath: 'inset(0 0 0 100%)', duration: 0.5, ease: 'power3.in' }, '+=1.4');

  const ladder = qa('.ladder li');
  entries.slice().reverse().forEach(e => {
    const el = qa('.entry')[e.rank - 1];
    const fast = e.rank > 10, top = e.rank <= 3;
    const vid = e.videos?.length > 0;
    const hold = (fast ? 1.2 : top ? 6 : 2.4) + (vid ? (fast ? 1.2 : 2.2) : 0); // let the clip actually play
    const s = sel => el.querySelector(sel);

    if (e.rank === 3 && n >= 3) {
      tl.addLabel('top3');
      fx(() => { stage.burst(25); stage.setColor('#FFE500', 0.6); }, 'top3+=0.01');
      tl.set('.top3', { autoAlpha: 1 })
        .from('.top3 span', { opacity: 0, duration: 0.5 })
        .fromTo('.top3 strong', { fontVariationSettings: "'wdth' 125, 'wght' 900", letterSpacing: '0.4em', opacity: 0 }, { fontVariationSettings: "'wdth' 62, 'wght' 900", letterSpacing: '0em', opacity: 1, duration: 1.2, ease: EASE }, '<0.3')
        .to('.top3', { clipPath: 'inset(0 0 100% 0)', duration: 0.5, ease: 'power3.in' }, '+=1');
    }
    if (e.rank === 1) {
      tl.addLabel('drum');
      fx(() => stage.burst(4), 'drum+=0.01');
      tl.set('.drum', { autoAlpha: 1 })
        .from('.drum span', { opacity: 0, duration: 0.6 })
        .from('.drum strong', { opacity: 0, scale: 0.6, duration: 1.6, ease: 'power1.in' }, '<')
        .to('.drum strong', { x: 'random(-6,6)', y: 'random(-4,4)', duration: 0.05, repeat: 14, yoyo: true }, '<0.8') // drumroll shake
        .to('.drum', { autoAlpha: 0, scale: 2.5, duration: 0.4, ease: 'power3.in' })
        .fromTo('.flash', { opacity: 1 }, { opacity: 0, duration: 1.4, ease: 'power2.out', immediateRender: false });
    }

    const L = `e${e.rank}`;
    tl.addLabel(L);
    fx(() => {
      stage.setColor(e.color, fast ? 0.5 : 1.2);
      stage.burst(top ? 30 : fast ? 10 : 16);
      const audio = () => top && playAudio(e.preview);
      if (vid) playVideo(s('.art'), e.videos, audio); else audio();
      if (e.rank === 1) stage.showVinyl(e.art);
    }, L + '+=0.01');

    tl.set(el, { autoAlpha: 1 }, L)
      .fromTo(s('.rank'), { fontVariationSettings: "'wdth' 125, 'wght' 900", xPercent: -40, opacity: 0 }, { fontVariationSettings: "'wdth' 62, 'wght' 900", xPercent: 0, opacity: 1, duration: 1, ease: EASE }, L)
      .fromTo(s('.art'), { clipPath: 'inset(0 100% 0 0)', rotateY: -30 }, { clipPath: 'inset(0 0% 0 0)', rotateY: 0, duration: 0.9, ease: EASE }, L + '+=0.1')
      .fromTo(s('.art-shine'), { xPercent: -150 }, { xPercent: 150, duration: 1.2, ease: 'power2.inOut' }, L + '+=0.5')
      .from(el.querySelectorAll('.line > *'), { yPercent: 110, duration: 0.8, stagger: 0.08, ease: EASE }, L + '+=0.25')
      .from(s('.move') || [], { scale: 0, opacity: 0, duration: 0.6, ease: 'back.out(3)' }, L + '+=0.5')
      .from(el.querySelectorAll('.count, .legend'), { opacity: 0, duration: 0.5 }, L + '+=0.6')
      .from(el.querySelectorAll('.srcbar i'), { scaleX: 0, transformOrigin: 'left', duration: 0.7, stagger: 0.1, ease: EASE }, L + '+=0.6')
      .to(ladder[e.rank - 1], { autoAlpha: 1, x: 0, duration: 0.5, ease: EASE }, L + '+=0.6');

    if (e.rank === 1) {
      tl.add(() => {
        const box = q('.confetti');
        box.innerHTML = Array.from({ length: 90 }, (_, i) => `<i style="--h:${i * 37 % 360}"></i>`).join('');
        gsap.fromTo(box.children, { x: 0, y: 0, opacity: 1, rotate: 0 },
          { x: 'random(-700,700)', y: 'random(-500,500)', rotate: 'random(-720,720)', opacity: 0, duration: 'random(1.6,3.2)', ease: 'expo.out' });
      }, L + '+=0.3');
    }

    tl.to(el, { clipPath: 'inset(0 0 0 100%)', duration: 0.4, ease: 'power3.in' }, `${L}+=${0.9 + hold}`)
      .set(el, { autoAlpha: 0 });
    fx(() => { stopAudio(); stopVideo(); }, '<');
    if (e.rank === 1) fx(() => stage.hideVinyl(), '<');
  });

  // Highlights
  if (h) tl.to('.ladder', { autoAlpha: 0, duration: 0.3 });
  for (const sel of h ? ['.hl-min', '.hl-artist', '.hl-mix'] : []) {
    const el = q(sel);
    tl.addLabel(sel);
    fx(() => stage.burst(8), sel + '+=0.01');
    tl.set(el, { autoAlpha: 1 }, sel)
      .from(el.children, { y: 40, opacity: 0, stagger: 0.12, duration: 0.9, ease: EASE }, sel)
      .from(el.querySelectorAll('.srcbar i'), { scaleX: 0, transformOrigin: 'left', stagger: 0.15, duration: 1, ease: EASE }, sel + '+=0.3');
    el.querySelectorAll('[data-count]').forEach(c => {
      const o = { v: 0 };
      tl.to(o, { v: +c.dataset.count, duration: 1.6, ease: 'power2.out', onUpdate: () => { c.textContent = Math.round(o.v).toLocaleString(); } }, sel + '+=0.2');
    });
    tl.to(el, { autoAlpha: 0, duration: 0.4 }, '+=2.2');
  }

  tl.addLabel('finale');
  fx(() => { stage.burst(10); stage.setColor(entries[0]?.color || '#1D2BD8'); }, 'finale+=0.01');
  tl.to('.ladder, .controls', { autoAlpha: 0, duration: 0.4 }, 'finale')
    .set('.finale', { autoAlpha: 1 })
    .fromTo('.finale h2', { fontVariationSettings: "'wdth' 62, 'wght' 900" }, { fontVariationSettings: "'wdth' 125, 'wght' 900", duration: 1.2, ease: EASE })
    .from('.finale li', { clipPath: 'inset(0 100% 0 0)', stagger: 0.035, duration: 0.6, ease: EASE }, '<0.2')
    .from('.finale-actions', { opacity: 0, duration: 0.6 });

  const skip = () => {
    stopAudio(); stopVideo();
    const next = tl.nextLabel();
    if (next != null) tl.seek(next).play(); else tl.progress(1);
  };
  const onKey = ev => {
    if (ev.key === 'ArrowRight' || ev.key === ' ') { ev.preventDefault(); skip(); }
    if (ev.key === 'Escape') { stopAudio(); stopVideo(); tl.progress(1); }
  };
  addEventListener('keydown', onKey);
  q('.skip').onclick = skip;
  q('.mute').onclick = e => { muted = !muted; if (audio) audio.muted = muted; if (player?.mute) muted ? player.mute() : player.unMute(); e.currentTarget.textContent = muted ? '音を出す' : '音を消す'; };
  q('.replay').onclick = () => { qa('.confetti i').forEach(i => i.remove()); tl.restart(); };
  q('.exit').onclick = () => { stopAudio(); stopVideo(); removeEventListener('keydown', onKey); tl.kill(); onExit(); };

  gsap.set(show, { autoAlpha: 1 });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) tl.progress(1);
  else tl.play();
}
