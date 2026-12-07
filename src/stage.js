// three.js backdrop: stage beams, warp-speed particle tunnel, halo rings and the Blender vinyl.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import gsap from 'gsap';

export function createStage(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  const STUDIO = new THREE.Color(0x05060c); // dark studio; the song colour is mixed into it
  scene.background = STUDIO.clone();
  scene.fog = new THREE.FogExp2(STUDIO, 0.035);
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  camera.position.set(0, 0, 10);

  const accent = new THREE.Color(0x2632b8); // shared by beams/particles/rings; tweened per song
  const accentU = { value: accent };

  // Stage beams: open cones with additive gradient, swaying like moving-head lights
  const beamMat = new THREE.ShaderMaterial({
    uniforms: { color: accentU, intensity: { value: 0.2 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: 'uniform vec3 color; uniform float intensity; varying vec2 vUv; void main(){ gl_FragColor=vec4(color*pow(vUv.y,2.2)*intensity,1.); }',
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const beams = [];
  for (let i = 0; i < 7; i++) {
    const pivot = new THREE.Object3D();
    pivot.position.set((i - 3) * 3.2, 9, -8);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(2.4, 26, 48, 1, true), beamMat);
    cone.position.y = -13;
    pivot.add(cone);
    pivot.userData.phase = i * 0.9;
    scene.add(pivot);
    beams.push(pivot);
  }

  // Particle tunnel
  const N = 4000;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 14;
    pos.set([Math.cos(a) * r, Math.sin(a) * r, -Math.random() * 120], i * 3);
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pMat = new THREE.PointsMaterial({ size: 0.06, color: 0xffffff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  scene.add(new THREE.Points(pGeo, pMat));

  // Halo rings (Apple keynote-style glow)
  const ringMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending });
  ringMat.color = accent; // share the instance so tweening accent recolors the rings
  const rings = [5, 6.2, 7.6].map((r, i) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(r, 0.012 + i * 0.006, 8, 256), ringMat);
    m.position.z = -6;
    scene.add(m);
    return m;
  });

  // Vinyl from Blender (tools/make_vinyl.py)
  const vinyl = new THREE.Group();
  vinyl.visible = false;
  scene.add(vinyl);
  let labelMat = null;
  new GLTFLoader().load('/vinyl.glb', g => {
    g.scene.rotation.x = Math.PI / 2;
    g.scene.scale.setScalar(2.6);
    g.scene.traverse(o => {
      if (o.material?.name === 'Label') labelMat = o.material;
      if (o.material?.name === 'Vinyl') Object.assign(o.material, { envMapIntensity: 2.5, roughness: 0.12 });
    });
    vinyl.add(g.scene);
  });
  const texLoader = new THREE.TextureLoader().setCrossOrigin('anonymous');

  scene.add(new THREE.AmbientLight(0xffffff, 0.4));
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.set(4, 6, 8);
  scene.add(key);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.6, 0.5, 0.4);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const resize = () => {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const mouse = { x: 0, y: 0 };
  addEventListener('pointermove', e => { mouse.x = e.clientX / innerWidth - 0.5; mouse.y = e.clientY / innerHeight - 0.5; });

  const state = { warp: 1, bloom: 0.6, beam: 0.2, level: 0, still: matchMedia('(prefers-reduced-motion: reduce)').matches };
  let last = 0;
  renderer.setAnimationLoop(t => {
    const dt = Math.min((t - last) / 1000, 0.05); last = t;
    const s = t / 1000;
    const speed = state.still ? 0 : state.warp;
    for (let i = 0; i < N; i++) {
      let z = pos[i * 3 + 2] + dt * 8 * speed;
      if (z > 10) z -= 130;
      pos[i * 3 + 2] = z;
    }
    pGeo.attributes.position.needsUpdate = true;
    pMat.size = 0.05 + Math.min(speed, 12) * 0.012; // streak feel at warp
    if (!state.still) {
      beams.forEach(b => { b.rotation.z = Math.sin(s * 0.6 + b.userData.phase) * 0.45; b.rotation.x = Math.cos(s * 0.4 + b.userData.phase) * 0.25; });
      rings.forEach((r, i) => { r.rotation.x = Math.sin(s * 0.3 + i) * 0.5; r.rotation.y = s * (0.15 + i * 0.07); });
      vinyl.rotation.z -= dt * 2.2;
    }
    camera.position.x += (mouse.x * 1.2 - camera.position.x) * 0.04;
    camera.position.y += (-mouse.y * 0.8 - camera.position.y) * 0.04;
    camera.lookAt(0, 0, -4);
    // music level from the visualizer: beams flare, bloom swells and the halo rings breathe on the beat
    const lv = state.still ? 0 : state.level;
    bloom.strength = state.bloom + lv * 0.55;
    beamMat.uniforms.intensity.value = state.beam + lv * 0.22;
    rings.forEach((r, i) => r.scale.setScalar(1 + lv * (0.06 + i * 0.03)));
    scene.background.copy(STUDIO).lerp(accent, 0.06);
    scene.fog.color.copy(scene.background);
    composer.render();
  });

  return {
    setColor(css, d = 1.2) {
      const c = new THREE.Color(css), hsl = {};
      c.getHSL(hsl); // additive beams + bloom white out pale colours, so keep it deep and saturated
      c.setHSL(hsl.h, hsl.s < 0.15 ? hsl.s : Math.max(hsl.s, 0.55), Math.min(hsl.l, 0.45)); // grey stays grey (white light)
      gsap.to(accent, { r: c.r, g: c.g, b: c.b, duration: d, ease: 'power2.out' });
    },
    burst(power = 14) {
      gsap.fromTo(state, { warp: power }, { warp: 1, duration: 1.6, ease: 'expo.out' });
      gsap.fromTo(state, { beam: 0.6 }, { beam: 0.2, duration: 1.2, ease: 'power3.out' });
      gsap.fromTo(state, { bloom: 1.4 }, { bloom: 0.6, duration: 1.4, ease: 'power3.out' });
    },
    showVinyl(art) {
      if (labelMat && art) texLoader.load(art, tex => {
        tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace;
        Object.assign(labelMat, { map: tex, roughness: 0.85, envMapIntensity: 0.3, needsUpdate: true });
        labelMat.color.set(0x999999); // keep the label under the bloom threshold so the artwork reads
      });
      gsap.killTweensOf([vinyl.position, vinyl.rotation]); // a hide still running would set visible=false mid-entrance
      vinyl.visible = true;
      gsap.fromTo(vinyl.position, { x: 14, z: -10 }, { x: 3.2, z: -1, duration: 2.2, ease: 'expo.out' });
      gsap.fromTo(vinyl.rotation, { x: -1.2, y: 0.9 }, { x: -0.25, y: -0.35, duration: 2.2, ease: 'expo.out' });
    },
    pulse(v) { state.level = v; },
    hideVinyl() {
      if (!vinyl.visible) return;
      gsap.killTweensOf([vinyl.position, vinyl.rotation]);
      gsap.to(vinyl.position, { x: 16, duration: 0.8, ease: 'power3.in', onComplete: () => { vinyl.visible = false; } });
    },
  };
}
