// LED spectrum along the bottom of the show, plus a 0–1 level the 3D stage pulses to.
// Two sources: a real FFT of the iTunes preview (its CDN allows CORS), or, while a YouTube clip plays (the
// iframe's audio is cross-origin and can't be analysed), a beat pattern at the song's tempo, detected from
// that same preview. The beat's phase is a guess, so it follows the tempo, not the exact downbeat.
let ctx = null;
// Must run inside a click handler: browsers only start audio contexts on a user gesture.
export function unlockAudio() {
  ctx ??= new AudioContext();
  ctx.resume();
}
export const audioCtx = () => ctx;

const bpmCache = new Map();
// Tempo from onset-strength autocorrelation over the 30s preview; folded into 80–170 BPM.
export function detectBpm(url) {
  if (!url || !ctx) return Promise.resolve(null);
  if (!bpmCache.has(url)) bpmCache.set(url, fetch(url).then(r => r.arrayBuffer()).then(b => ctx.decodeAudioData(b)).then(buf => {
    const x = buf.getChannelData(0), hop = 512, rate = buf.sampleRate / hop;
    const env = new Float32Array(Math.floor(x.length / hop));
    for (let i = 0; i < env.length; i++) { let e = 0; for (let j = i * hop; j < (i + 1) * hop; j++) e += x[j] * x[j]; env[i] = Math.sqrt(e); }
    const on = env.map((v, i) => Math.max(0, v - (env[i - 1] ?? v)));
    let best = 0, lag = 0;
    for (let l = Math.round(rate * 60 / 180); l <= Math.round(rate * 60 / 60); l++) {
      let s = 0;
      for (let i = l; i < on.length; i++) s += on[i] * on[i - l];
      if (s > best) { best = s; lag = l; }
    }
    let bpm = 60 * rate / lag;
    while (bpm < 80) bpm *= 2;
    while (bpm > 170) bpm /= 2;
    return Math.round(bpm);
  }).catch(() => null));
  return bpmCache.get(url);
}

export function createViz(canvas) {
  const g = canvas.getContext('2d');
  const BARS = 40, SEG = 14;
  const vals = new Float32Array(BARS), peaks = new Float32Array(BARS);
  let analyser = null, data = null, mode = 'idle', bpm = 120, t0 = 0, color = '#ffe500', level = 0, raf = 0;


  function frame(now) {
    raf = requestAnimationFrame(frame);
    const cw = Math.round(canvas.clientWidth * devicePixelRatio), chh = Math.round(canvas.clientHeight * devicePixelRatio);
    if (canvas.width !== cw || canvas.height !== chh) { canvas.width = cw; canvas.height = chh; } // follows layout and resizes
    const t = now / 1000;
    for (let i = 0; i < BARS; i++) {
      const x = i / (BARS - 1);
      let v = 0;
      if (mode === 'fft' && analyser) {
        if (i === 0) analyser.getByteFrequencyData(data);
        v = data[Math.floor(Math.pow(x, 1.6) * (data.length * 0.7))] / 255; // log-ish spacing: more bars for lows
      } else if (mode === 'beat') {
        const ph = ((now - t0) / 1000 * bpm / 60) % 1;
        const kick = Math.exp(-ph * 7), hat = Math.exp(-((ph + 0.5) % 1) * 12);
        const wobble = 0.5 + 0.5 * Math.sin(t * 2.3 + i * 0.9) * Math.sin(t * 1.3 + i * 0.37);
        v = kick * Math.pow(1 - x, 1.4) * 0.95 + hat * x * 0.45 + wobble * 0.35 * (1 - x * 0.4);
      }
      vals[i] += (Math.min(v, 1) - vals[i]) * (v > vals[i] ? 0.6 : 0.18);
      peaks[i] = Math.max(vals[i], peaks[i] - 0.012);
    }
    level = (vals[0] + vals[1] + vals[2] + vals[3]) / 4;

    const W = canvas.width, H = canvas.height, half = BARS, bw = W / (half * 2), segH = H / SEG;
    g.clearRect(0, 0, W, H);
    for (let i = 0; i < BARS; i++) {
      const lit = Math.round(vals[i] * SEG), pk = Math.min(SEG - 1, Math.round(peaks[i] * SEG));
      for (const side of [-1, 1]) { // mirrored from the centre: lows in the middle
        const x = W / 2 + side * (i + (side > 0 ? 0 : 1)) * bw;
        for (let s = 0; s < lit; s++) {
          g.fillStyle = s >= SEG - 3 ? '#ffffff' : color;
          g.globalAlpha = 0.35 + 0.65 * (s / SEG);
          g.fillRect(x + 1, H - (s + 1) * segH + 1, bw - 2, segH - 2);
        }
        if (pk > 0) { g.globalAlpha = 1; g.fillStyle = '#ffffff'; g.fillRect(x + 1, H - (pk + 1) * segH + 1, bw - 2, 2); }
      }
    }
    g.globalAlpha = 1;
  }
  raf = requestAnimationFrame(frame);

  return {
    get level() { return level; },
    color(c) { color = c; },
    // route a CORS-enabled <audio> through the analyser (it still plays through the speakers)
    audio(el) {
      if (ctx?.state !== 'running') return; // a suspended context would silence the element
      if (!analyser) { analyser = ctx.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.7; data = new Uint8Array(analyser.frequencyBinCount); analyser.connect(ctx.destination); }
      ctx.createMediaElementSource(el).connect(analyser);
      mode = 'fft';
    },
    beat(b) { bpm = b || 120; t0 = performance.now(); mode = 'beat'; },
    idle() { mode = 'idle'; },
    destroy() { cancelAnimationFrame(raf); },
  };
}
