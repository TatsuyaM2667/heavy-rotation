// Synthesised show cues (no audio files): heartbeat, snare roll and the crash on a reveal.
import { audioCtx } from './viz.js';

let out = null, noise = null, muted = false;
function bus() {
  const c = audioCtx();
  if (!c || c.state !== 'running') return null;
  if (!out) {
    out = c.createGain(); out.gain.value = muted ? 0 : 0.9; out.connect(c.destination);
    noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return c;
}
const env = (c, g, t, peak, attack, decay) => {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
};
function thump(c, t, f0, peak) {
  const o = c.createOscillator(), g = c.createGain();
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(38, t + 0.16);
  env(c, g, t, peak, 0.008, 0.2);
  o.connect(g).connect(out);
  o.start(t); o.stop(t + 0.3);
}
function burst(c, t, dur, peak, type, freq) {
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = noise; s.loop = true;
  f.type = type; f.frequency.value = freq;
  env(c, g, t, peak, 0.005, dur);
  s.connect(f).connect(g).connect(out);
  s.start(t); s.stop(t + dur + 0.1);
}

export const sfx = {
  mute(m) { muted = m; if (out) out.gain.value = m ? 0 : 0.9; },
  // "lub-dub"
  heartbeat(strength = 1) {
    const c = bus(); if (!c) return;
    const t = c.currentTime;
    thump(c, t, 95, 0.9 * strength);
    thump(c, t + 0.2, 80, 0.55 * strength);
  },
  // snare roll that swells over `dur` seconds
  roll(dur) {
    const c = bus(); if (!c) return;
    const t0 = c.currentTime;
    for (let t = 0, i = 0; t < dur; i++) {
      const k = t / dur;
      burst(c, t0 + t, 0.05, 0.05 + 0.45 * k * k, 'bandpass', 2200);
      t += 0.075 - 0.035 * k; // hits get closer together
    }
  },
  // crash + sub drop on a reveal
  hit(big = false) {
    const c = bus(); if (!c) return;
    const t = c.currentTime;
    burst(c, t, big ? 2.2 : 1.1, big ? 0.6 : 0.35, 'highpass', 5000);
    thump(c, t, big ? 140 : 110, big ? 1 : 0.7);
  },
};
