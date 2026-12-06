// The broadcast: one GSAP master timeline with a label per rank so skip = seek to next label.
import gsap from 'gsap';
import { lookup, findVideos, artistPhoto } from './sources.js';
import { artistsOf, LIVE, NOT_MV } from './data.js';
import { createViz, detectBpm } from './viz.js';
import { sfx } from './sfx.js';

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
  const videos = findVideos(e), photo = artistPhoto(artistsOf(e.artist)[0]);
  if (!e.art || !e.preview) {
    const x = await lookup(e.title, e.artist);
    e.art ||= x?.art; e.preview = x?.preview;
  }
  e.color = (e.art && await artColor(e.art)) || hashColor(e.title);
  e.videos = (await videos).filter(v => !blocked.has(v.id));
  e.photo = await photo;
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
// Each candidate carries its chorus window (YouTube "most replayed" heatmap, see server/innertube.js)
const startAt = v => v.chorus?.start ?? Math.round((v.duration || 0) * 0.3);
const clipLen = v => (v.chorus ? v.chorus.end - v.chorus.start : 30);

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

const tease = (e, span) => e.plays == null ? ''
  : `<p class="card-tease"><span class="t-move">${e.move === 'new' ? '初登場' : e.last ? `前回 ${e.last}位` : ''}</span><span class="t-plays">${span}に <b data-count="${e.plays}">0</b> 回</span></p>`;

const entryHtml = (e, span) => `
  <section class="entry ${e.rank <= 3 ? 'top' : ''}" style="--accent:${e.color}" aria-label="${e.rank}位 ${esc(e.title)} ${esc(e.artist)}">
    <div class="card">
      ${e.rank <= 3 ? tease(e, span) : ''}
      <div class="card-rank"><span>第</span><b>${e.rank}</b><span>位</span></div>
    </div>
    <div class="screen">
      ${e.photo ? `<div class="photo"><img src="${esc(e.photo)}" alt=""></div>` : ''}
      <div class="yt"></div>
      <figure class="art">${artHtml(e)}<div class="art-shine"></div></figure>
      <div class="lower">
        <div class="badge"><b>${e.rank}</b><span>位</span></div>
        <div class="meta">
          ${moveHtml(e)}
          <div class="line"><h2>${esc(e.title)}</h2></div>
          <div class="line"><p>${esc(e.artist)}</p></div>
          ${e.plays != null ? `<div class="count"><b>${e.plays}</b>回 <span>${Math.round(e.ms / 60000)}分</span></div>${srcBar(e.by)}${srcLegend(e.by)}` : '<div class="count">Spotify のトップトラック</div>'}
        </div>
      </div>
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
  const topArtistArt = h?.topArtist && (await artistPhoto(h.topArtist[0]) || entries.find(e => e.artist.includes(h.topArtist[0]))?.art);
  const bySrc = h ? Object.fromEntries(h.bySource) : {};

  root.innerHTML = `
    <div class="show">
      <div class="bug"><b>HR</b><span>${P.name}<br>${chart.start ? fmtShort.format(chart.start) + '–' + fmtShort.format(chart.end - 1) : ''}</span></div>
      <div class="intro">
        <p class="intro-when">${range}</p>
        <h1 class="intro-title">Heavy<br>Rotation</h1>
        <p class="intro-sub">${chart.stale ? `記録が${fmt.format(chart.end - 1)}までしかないため、その日までの${P.name}チャートです。` : `${P.name}チャート、${n}位から発表します`}</p>
      </div>
      <div class="slot">${entries.map(e => entryHtml(e, P.span)).join('')}</div>
      <div class="blackout"></div>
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
      <canvas class="viz" aria-hidden="true"></canvas>
      <div class="flash"></div>
      <div class="confetti"></div>
      <nav class="controls"><button class="mute">音を消す</button><button class="skip">次へ</button></nav>
    </div>`;

  const q = s => root.querySelector(s), qa = s => [...root.querySelectorAll(s)];
  const show = q('.show');

  // Visualizer, and the 3D stage pulsing to its level
  const viz = createViz(q('.viz'));
  const pulse = () => stage.pulse(viz.level);
  gsap.ticker.add(pulse);

  // Audio: the 30s iTunes preview, when no YouTube upload of the song can be embedded
  let audio = null, muted = false;
  const stopAudio = () => { viz.idle(); if (audio) { const a = audio; gsap.to(a, { volume: 0, duration: 0.6, onComplete: () => a.pause() }); audio = null; } };
  // MV / live clip / official audio. It starts loading, muted, while the rank card is up (`lead` seconds before
  // the chorus) so the chorus is already rolling at the cut; reveal() turns the sound up.
  // Falls through the candidates when a label blocks embedding.
  let player = null, seq = 0, cur = null;
  const stopVideo = () => {
    seq++; cur = null;
    qa('.screen[data-kind]').forEach(f => { f.classList.remove('playing'); delete f.dataset.kind; }); // so a replay shows the clip again
    if (!player) return;
    const p = player, o = { v: 80 };
    player = null;
    gsap.to(o, { v: 0, duration: 0.4, onUpdate: () => p.setVolume?.(o.v), onComplete: () => p.destroy?.() });
  };
  const playVideo = async (scr, list, lead, preview, onFail) => {
    stopVideo();
    const my = seq, st = cur = { revealed: false, ready: false, failed: false, onFail };
    const YT = await loadYT();
    if (my !== seq) return; // skipped while the API was loading
    const host = scr.querySelector('.yt');
    host.innerHTML = '<div></div>';
    let i = 0;
    const from = v => Math.max(0, startAt(v) - (st.revealed ? 0 : lead));
    st.at = () => startAt(list[i]);
    // a candidate that hasn't started within 9s (stalled, or a pre-roll ad) is skipped like a blocked one
    let watchdog = 0;
    const arm = () => { clearTimeout(watchdog); watchdog = setTimeout(() => { if (my === seq && !scr.dataset.kind) next(); }, 9000); };
    const next = () => {
      if (++i < list.length) { arm(); return player?.loadVideoById({ videoId: list[i].id, startSeconds: from(list[i]) }); }
      st.failed = true; // nothing embeddable: the preview audio takes over (now, or at the cut)
      if (st.revealed) onFail();
    };
    arm();
    player = new YT.Player(host.firstChild, {
      videoId: list[0].id, width: '100%', height: '100%',
      playerVars: { autoplay: 1, controls: 0, start: Math.floor(from(list[0])), rel: 0, playsinline: 1, iv_load_policy: 3, disablekb: 1, fs: 0, cc_load_policy: 0 },
      events: {
        onReady: ev => {
          if (my !== seq) return;
          st.ready = true;
          ev.target.setVolume(80);
          if (st.revealed && !muted) ev.target.unMute(); else ev.target.mute();
          ev.target.playVideo();
        },
        onStateChange: ev => {
          if (my !== seq || ev.data !== YT.PlayerState.PLAYING || scr.dataset.kind) return;
          // search results carry YouTube Music's short title; the real one can say "Dance Practice" or "Live at …"
          const real = ev.target.getVideoData?.().title || '';
          if (NOT_MV.test(real) && i + 1 < list.length) return next();
          clearTimeout(watchdog);
          // no captions: cc_load_policy alone loses to the viewer's saved caption setting and auto-captions
          ev.target.unloadModule?.('captions'); ev.target.unloadModule?.('cc');
          // some browsers/embeds ignore `start` and play from 0:00: put it back on the chorus
          if (ev.target.getCurrentTime() < from(list[i]) - 3) ev.target.seekTo(from(list[i]), true);
          scr.dataset.kind = list[i].kind === 'MV' && LIVE.test(real) ? 'LIVE' : list[i].kind;
          if (list[i].kind !== 'AUDIO') scr.classList.add('playing'); // official audio: keep the photo and artwork, the iframe only supplies sound
          detectBpm(preview).then(b => { if (my === seq) viz.beat(b); }); // tempo-synced bars: the iframe's audio can't be analysed
        },
        onError: ev => {
          if (my !== seq) return;
          if (ev.data === 101 || ev.data === 150) block(list[i].id);
          next();
        },
      },
    });
  };
  const reveal = () => {
    if (!cur) return;
    cur.revealed = true;
    if (cur.failed) return cur.onFail();
    if (cur.ready && player && player.getCurrentTime?.() < cur.at() - 2) player.seekTo(cur.at(), true); // never reveal the intro
    if (cur.ready && player && !muted) {
      player.unMute();
      const o = { v: 0 };
      gsap.to(o, { v: 80, duration: 0.5, onUpdate: () => player?.setVolume?.(o.v) });
      // the player sometimes drops an unMute sent while it is still settling a muted start: check and resend
      const my = seq;
      [700, 1500, 2500].forEach(ms => setTimeout(() => { if (my === seq && !muted && player?.isMuted?.()) player.unMute(); }, ms));
    }
  };

  const playAudio = url => {
    stopAudio();
    if (!url) return;
    audio = new Audio(); audio.crossOrigin = 'anonymous'; audio.src = url; // CORS so the analyser can read it
    audio.volume = 0; audio.muted = muted;
    viz.audio(audio);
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
    .to('.intro', { clipPath: 'inset(0 0 0 100%)', duration: 0.5, ease: 'power3.in' }, '+=1.4');

  const beat = (strength, at) => fx(() => { sfx.heartbeat(strength); stage.burst(3); }, at);
  entries.slice().reverse().forEach(e => {
    const el = qa('.entry')[e.rank - 1];
    const fast = e.rank > 10, top = e.rank <= 3;
    const s = sel => el.querySelector(sel);
    const card = s('.card'), scr = s('.screen');
    const vid = e.videos?.length > 0;
    // every song plays its whole chorus on the big screen (+1.5s slack for the player); the preview is 30s
    const clip = vid ? clipLen(e.videos[0]) : e.preview ? 29.5 : 0;
    const hold = Math.max(fast ? 1.2 : top ? 6 : 2.4, clip + 1.5);

    if (e.rank === 3 && n >= 3) {
      tl.addLabel('top3');
      fx(() => { stage.burst(25); stage.setColor('#FFE500', 0.6); sfx.hit(); }, 'top3+=0.01');
      tl.set('.top3', { autoAlpha: 1 })
        .from('.top3 span', { opacity: 0, duration: 0.5 })
        .fromTo('.top3 strong', { fontVariationSettings: "'wdth' 125, 'wght' 900", letterSpacing: '0.4em', opacity: 0 }, { fontVariationSettings: "'wdth' 62, 'wght' 900", letterSpacing: '0em', opacity: 1, duration: 1.2, ease: EASE }, '<0.3')
        .to('.top3', { clipPath: 'inset(0 0 100% 0)', duration: 0.5, ease: 'power3.in' }, '+=1');
    }
    if (e.rank === 1) {
      // lights out, a drumroll and the heartbeat under it
      tl.addLabel('drum');
      fx(() => { stage.setColor('#000000', 0.8); sfx.roll(3.2); }, 'drum+=0.01');
      tl.to('.blackout', { autoAlpha: 0.85, duration: 0.6 }, 'drum')
        .set('.drum', { autoAlpha: 1 }, 'drum')
        .from('.drum span', { opacity: 0, duration: 0.6 }, 'drum+=0.3')
        .from('.drum strong', { opacity: 0, scale: 0.6, duration: 2.4, ease: 'power1.in' }, '<')
        .to('.drum strong', { x: 'random(-8,8)', y: 'random(-5,5)', duration: 0.05, repeat: 18, yoyo: true }, '<1.4') // drumroll shake
        .to('.drum', { autoAlpha: 0, scale: 2.5, duration: 0.4, ease: 'power3.in' })
        .to('.blackout', { autoAlpha: 0, duration: 0.4 }, '<');
      [0.2, 1.0, 1.7, 2.3, 2.8].forEach((t, i) => beat(0.6 + i * 0.1, `drum+=${t}`));
    }

    // 1) the rank card: "第16位". Top 3 tease first: last week's position, then this week's plays counting up
    //    over a quickening heartbeat. The clip is loading underneath, muted.
    const L = `e${e.rank}`;
    const cardDur = top ? 4.8 : fast ? 1.5 : 2.2;
    const slam = top ? 3.6 : fast ? 0.15 : 0.7;
    tl.addLabel(L);
    fx(() => {
      stage.setColor(e.color, 0.6);
      viz.color(e.color);
      if (vid) playVideo(scr, e.videos, cardDur, e.preview, () => playAudio(e.preview));
    }, L + '+=0.01');
    tl.set(el, { autoAlpha: 1 }, L).set(card, { autoAlpha: 1, clipPath: 'inset(0 0 0 0)' }, L).set(scr, { autoAlpha: 0 }, L)
      .to('.viz', { autoAlpha: 0, duration: 0.3 }, L);
    if (top && s('.card-tease')) {
      const n0 = s('.card-tease [data-count]'), o = { v: 0 };
      tl.from(s('.t-move'), { yPercent: 100, opacity: 0, duration: 0.6, ease: EASE }, L + '+=0.2')
        .from(s('.t-plays'), { yPercent: 100, opacity: 0, duration: 0.6, ease: EASE }, L + '+=1.0')
        .to(o, { v: e.plays, duration: 2.2, ease: 'power2.in', onUpdate: () => { n0.textContent = Math.round(o.v); } }, L + '+=1.2');
      [0.3, 1.1, 1.8, 2.4, 2.9, 3.3].forEach((t, i) => beat(0.5 + i * 0.1, `${L}+=${t}`));
      tl.fromTo(card, { scale: 1 }, { scale: 1.025, duration: 0.12, yoyo: true, repeat: 11, ease: 'power1.inOut' }, L + '+=0.3'); // the card throbs with it
    } else if (!fast) beat(0.5, L + '+=0.05');
    fx(() => { sfx.hit(top); stage.burst(top ? 30 : fast ? 10 : 16); }, `${L}+=${slam}`);
    tl.fromTo(s('.card-rank b'), { fontVariationSettings: "'wdth' 125, 'wght' 900", scale: 1.7, opacity: 0 }, { fontVariationSettings: "'wdth' 62, 'wght' 900", scale: 1, opacity: 1, duration: 0.55, ease: 'expo.out' }, `${L}+=${slam}`)
      .from(s('.card-rank').querySelectorAll('span'), { opacity: 0, x: i => (i ? 40 : -40), duration: 0.4, ease: EASE }, `${L}+=${slam + 0.1}`);

    // 2) cut to the big screen: the clip (or the artist photo + artwork) full-bleed, a lower third with the song
    const R = tl.labels[L] + cardDur; // absolute time: GSAP can't chain "label+=a+=b"
    fx(() => {
      stage.burst(top ? 20 : 8);
      if (vid) reveal(); else playAudio(e.preview);
      if (e.rank === 1) { stage.showVinyl(e.art); sfx.hit(true); }
    }, R);
    tl.to(card, { clipPath: 'inset(0 0 0 100%)', duration: 0.3, ease: 'power3.in' }, R)
      .set(scr, { autoAlpha: 1 }, R)
      .fromTo(scr, { clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)', duration: 0.45, ease: 'expo.out' }, R)
      .fromTo('.flash', { opacity: top ? 0.9 : 0.35 }, { opacity: 0, duration: top ? 1.2 : 0.5, ease: 'power2.out', immediateRender: false }, R)
      .to('.viz', { autoAlpha: 1, duration: 0.5 }, R);
    if (e.photo) tl.fromTo(s('.photo img'), { scale: 1.14, xPercent: -2 }, { scale: 1, xPercent: 2, duration: hold + 1, ease: 'none' }, R); // slow push across the artist photo
    tl.fromTo(s('.art'), { clipPath: 'inset(0 100% 0 0)', rotateY: -30 }, { clipPath: 'inset(0 0% 0 0)', rotateY: 0, duration: 0.9, ease: EASE }, R + 0.15)
      .fromTo(s('.art-shine'), { xPercent: -150 }, { xPercent: 150, duration: 1.2, ease: 'power2.inOut' }, R + 0.6)
      .from(s('.badge'), { xPercent: -110, duration: 0.6, ease: EASE }, R + 0.2)
      .from(el.querySelectorAll('.line > *'), { yPercent: 110, duration: 0.8, stagger: 0.08, ease: EASE }, R + 0.35)
      .from(s('.lower .move') || [], { scale: 0, opacity: 0, duration: 0.6, ease: 'back.out(3)' }, R + 0.6)
      .from(scr.querySelectorAll('.count, .legend'), { opacity: 0, duration: 0.5 }, R + 0.7)
      .from(scr.querySelectorAll('.srcbar i'), { scaleX: 0, transformOrigin: 'left', duration: 0.7, stagger: 0.1, ease: EASE }, R + 0.7);

    if (e.rank === 1) {
      tl.add(() => {
        const box = q('.confetti');
        box.innerHTML = Array.from({ length: 120 }, (_, i) => `<i style="--h:${i * 37 % 360}"></i>`).join('');
        gsap.fromTo(box.children, { x: 0, y: 0, opacity: 1, rotate: 0 },
          { x: 'random(-800,800)', y: 'random(-500,500)', rotate: 'random(-720,720)', opacity: 0, duration: 'random(1.6,3.6)', ease: 'expo.out' });
      }, R + 0.2);
    }

    tl.to(el, { clipPath: 'inset(0 0 0 100%)', duration: 0.4, ease: 'power3.in' }, R + hold)
      .set(el, { autoAlpha: 0, clipPath: 'none' });
    fx(() => { stopAudio(); stopVideo(); }, '<');
    if (e.rank === 1) fx(() => stage.hideVinyl(), '<');
  });

  // Highlights
  if (h) tl.to('.viz', { autoAlpha: 0, duration: 0.3 });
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
  fx(() => { stage.burst(10); stage.setColor(entries[0]?.color || '#2632B8'); }, 'finale+=0.01');
  tl.to('.controls, .viz', { autoAlpha: 0, duration: 0.4 }, 'finale')
    .set('.finale', { autoAlpha: 1 })
    .fromTo('.finale h2', { fontVariationSettings: "'wdth' 62, 'wght' 900" }, { fontVariationSettings: "'wdth' 125, 'wght' 900", duration: 1.2, ease: EASE })
    .from('.finale li', { clipPath: 'inset(0 100% 0 0)', stagger: 0.035, duration: 0.6, ease: EASE }, '<0.2')
    .from('.finale-actions', { opacity: 0, duration: 0.6 });

  // seeking skips the timeline's callbacks (incl. the scheduled hideVinyl after #1): put the vinyl away here
  const skip = () => {
    stopAudio(); stopVideo(); stage.hideVinyl();
    const next = tl.nextLabel();
    if (next != null) tl.seek(next).play(); else tl.progress(1);
  };
  const onKey = ev => {
    if (ev.key === 'ArrowRight' || ev.key === ' ') { ev.preventDefault(); skip(); }
    if (ev.key === 'Escape') { stopAudio(); stopVideo(); stage.hideVinyl(); tl.progress(1); }
  };
  addEventListener('keydown', onKey);
  q('.skip').onclick = skip;
  q('.mute').onclick = e => { muted = !muted; sfx.mute(muted); if (audio) audio.muted = muted; if (player?.mute && cur?.revealed) muted ? player.mute() : player.unMute(); e.currentTarget.textContent = muted ? '音を出す' : '音を消す'; };
  q('.replay').onclick = () => { qa('.confetti i').forEach(i => i.remove()); stage.hideVinyl(); tl.restart(); };
  q('.exit').onclick = () => { stopAudio(); stopVideo(); stage.hideVinyl(); viz.destroy(); gsap.ticker.remove(pulse); stage.pulse(0); removeEventListener('keydown', onKey); tl.kill(); onExit(); };

  gsap.set(show, { autoAlpha: 1 });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) tl.progress(1);
  else tl.play();
}
