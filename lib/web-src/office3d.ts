/*
 * PACX 3D office (ES module, three.js r187 vendored in /vendor/three, works offline).
 * Everything is built procedurally from /api/state: officeLayout (rooms, workstations, topologies), agentRegistry and
 * connections; nothing about agents is hardcoded. Companion bots found in the registry (pacx-auth-bot,
 * trello-claude-bot, dev-watch-bot) get their own zone; 4 site pillars (SG/MY/TH/PH) show the latest smoke/regression
 * status; the Trello board shows card briefs moving between lists (from /api/hub).
 * Sun/moon light, sky and lamps follow the real sun position in HCMC (daynight.js), or the manual Sáng / Tối override.
 * Rendering pauses when the section is hidden or the tab is in the background. 3D / 2D (orthographic plan) toggle.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

window.THREE = window.THREE || THREE;
const UI = window.PacxUI || { statusClass: () => 'is-skipped', siteStatus: () => ({}), esc: (s) => String(s), fmt: (s) => s, dur: (s) => s, state: () => null, hub: () => null };
const esc = UI.esc;
const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let SITES = ['SG', 'MY', 'TH', 'PH']; // replaced by the primary project's sites from config/projects.json
const LISTS: [string, RegExp][] = [['Done Dev', /done/i], ['Internal QA', /internal/i], ['Staging UAT', /uat|staging/i], ['In Progress', /progress/i]];

/* status -> colour (same hues as the tokens) */
const ST = {
  'is-pass': 0x22a35a, 'is-fail': 0xe5484d, 'is-blocked': 0xf07a2b, 'is-waiting': 0xe0a526, 'is-running': 0x3b82f6, 'is-skipped': 0x8a94a6,
};
const agentCls = (st) => {
  const s = String(st || '').toUpperCase();
  if (s === 'COMPLETED') return 'is-pass';
  if (s === 'FAILED' || s === 'DISCONNECTED') return 'is-fail';
  if (s === 'BLOCKED') return 'is-blocked';
  if (s === 'WAITING') return 'is-waiting';
  if (/WORKING|PROCESSING|DELEGATING/.test(s)) return 'is-running';
  return 'is-skipped';
};
const busy = (st) => /WORKING|PROCESSING|DELEGATING/.test(String(st || '').toUpperCase());
const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/* ---------------------------------------------------------------- shared assets */
const G: Record<string, any> = {};
const M: Record<string, any> = {};
const texCache = new Map();
function initAssets() {
  G.deskTop = new RoundedBoxGeometry(1.5, 0.06, 0.78, 2, 0.02);
  G.leg = new THREE.BoxGeometry(0.05, 0.72, 0.05);
  G.monitor = new RoundedBoxGeometry(0.78, 0.48, 0.04, 2, 0.015);
  G.screen = new THREE.PlaneGeometry(0.72, 0.42);
  G.stand = new THREE.CylinderGeometry(0.025, 0.025, 0.22, 8);
  G.standBase = new THREE.CylinderGeometry(0.12, 0.14, 0.02, 16);
  G.keyboard = new RoundedBoxGeometry(0.46, 0.02, 0.15, 1, 0.008);
  G.seat = new RoundedBoxGeometry(0.5, 0.08, 0.48, 2, 0.03);
  G.back = new RoundedBoxGeometry(0.5, 0.55, 0.07, 2, 0.03);
  G.pole = new THREE.CylinderGeometry(0.03, 0.03, 0.4, 8);
  G.chairBase = new THREE.CylinderGeometry(0.26, 0.26, 0.04, 5);
  G.torso = new THREE.CapsuleGeometry(0.19, 0.34, 4, 12);
  G.head = new THREE.SphereGeometry(0.15, 20, 14);
  G.hair = new THREE.SphereGeometry(0.155, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.55);
  G.arm = new THREE.CapsuleGeometry(0.05, 0.3, 3, 8);
  G.thigh = new THREE.BoxGeometry(0.13, 0.12, 0.42);
  G.indicator = new THREE.OctahedronGeometry(0.08, 0);
  G.ring = new THREE.TorusGeometry(0.15, 0.015, 8, 32);
  G.selRing = new THREE.RingGeometry(0.95, 1.08, 48);
  G.plate = new THREE.BoxGeometry(0.34, 0.08, 0.02);
  G.lampBase = new THREE.CylinderGeometry(0.06, 0.07, 0.02, 12);
  G.lampArm = new THREE.CylinderGeometry(0.012, 0.012, 0.36, 6);
  G.lampHead = new THREE.ConeGeometry(0.07, 0.1, 14, 1, true);
  G.bulb = new THREE.SphereGeometry(0.03, 8, 6);
  G.pool = new THREE.PlaneGeometry(1.4, 1.4);
  G.pot = new THREE.CylinderGeometry(0.2, 0.15, 0.36, 14);
  G.leaf = new THREE.IcosahedronGeometry(0.26, 0);
  G.packet = new THREE.SphereGeometry(0.07, 12, 8);
  G.card = new RoundedBoxGeometry(0.5, 0.16, 0.025, 1, 0.01);

  const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0.0, ...o });
  M.floor = std(0xe9e3d8, { roughness: 0.9 });
  M.ground = std(0xa9bb8f, { roughness: 1 });
  M.wall = std(0xf3efe8, { roughness: 0.95 });
  M.frame = std(0x3a4150, { roughness: 0.5, metalness: 0.3 });
  M.glass = new THREE.MeshStandardMaterial({ color: 0xa8cfe8, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.32, emissive: 0xffc27a, emissiveIntensity: 0, depthWrite: false });
  M.wood = std(0xc89f74, { roughness: 0.6 });
  M.deskTop = std(0xf4f1ec, { roughness: 0.45 });
  M.metal = std(0x9aa3b2, { roughness: 0.35, metalness: 0.6 });
  M.dark = std(0x262b35, { roughness: 0.5, metalness: 0.2 });
  M.chair = std(0x323846, { roughness: 0.8 });
  M.chairGold = std(0xc99a2e, { roughness: 0.5, metalness: 0.3 });
  M.keyboard = std(0xdfe3ea, { roughness: 0.6 });
  M.pot = std(0xf2ede4, { roughness: 0.7 });
  M.leaf = [std(0x4f8a4b), std(0x5f9f52), std(0x3e7a45)];
  M.hair = [std(0x2b2320), std(0x4a3426), std(0x14161c), std(0x6b4a2f)];
  M.skin = [std(0xf1c8a5), std(0xd9a47c), std(0xb98260), std(0xeab894)];
  M.trouser = std(0x2d3340, { roughness: 0.85 });
  M.lampShade = new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.5, side: THREE.DoubleSide });
  M.bulb = new THREE.MeshBasicMaterial({ color: 0xfff1c9 });
  M.pool = new THREE.MeshBasicMaterial({ map: radialTexture('rgba(255,214,150,0.85)'), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  M.plate = std(0x2f3542, { roughness: 0.4 });
  M.shadowCatcher = new THREE.ShadowMaterial({ opacity: 0.18 });
  M.led = [new THREE.MeshBasicMaterial({ color: 0x35d07f, toneMapped: false }), new THREE.MeshBasicMaterial({ color: 0xffb020, toneMapped: false }), new THREE.MeshBasicMaterial({ color: 0x1f2a22 })];
  initModelAssets();
}
function radialTexture(color) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 2, 64, 64, 64);
  gr.addColorStop(0, color); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function codeTexture() {
  if (texCache.has('code')) return texCache.get('code');
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#161b24'; g.fillRect(0, 0, 128, 256);
  for (let y = 6; y < 256; y += 9) {
    const indent = (Math.floor(hash('l' + y) * 4)) * 8; const w = 20 + hash('w' + y) * 80;
    g.fillStyle = `rgba(255,255,255,${0.35 + hash('a' + y) * 0.5})`; g.fillRect(6 + indent, y, Math.min(w, 116 - indent), 3);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 0.5); t.colorSpace = THREE.SRGBColorSpace;
  texCache.set('code', t); return t;
}
function textTexture(text, opt: Record<string, any> = {}) {
  const key = 'tx|' + text + '|' + JSON.stringify(opt);
  if (texCache.has(key)) return texCache.get(key);
  const w = opt.w || 256, h = opt.h || 64;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = opt.bg || '#2f3542'; g.fillRect(0, 0, w, h);
  g.fillStyle = opt.fg || '#f4f6fa'; g.font = `${opt.weight || 600} ${opt.size || 26}px "Segoe UI", system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  let s = String(text); while (g.measureText(s).width > w - 16 && s.length > 3) s = s.slice(0, -2) + '…';
  g.fillText(s, w / 2, h / 2 + 1);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  texCache.set(key, t); return t;
}
const tinted = (hex, f) => { const c = new THREE.Color(hex); return c.lerp(new THREE.Color(0xffffff), f); };

/* ---------------------------------------------------------------- module state */
let renderer, labelRenderer, scene, camPersp, camOrtho, camera, controls, controlsOrtho, pmrem;
let sun, moon, hemi, ambient;
let stage, canvas, msgEl;
let staticGroup, wsGroup, connGroup, zoneGroup, boardGroup, pillarGroup;
let bounds = { minX: -10, maxX: 10, minZ: -10, maxZ: 10 };
let started = false, running = false, sectionOn = false, view = '3d', topology = 'swarm', labelsOn = false;
let layoutSig = '';
const workstations = new Map(); // agentId -> ws record
const connections = new Map();
const cards = new Map();
const pillars = {};
const animated = []; // {fn}
const nightMats = []; // materials that glow at night
const pools = [];
let selection = { kind: null, id: null };
let lastState = null;
const clock = new THREE.Clock();
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let camTween = null;

function showMsg(text) { if (msgEl) { msgEl.hidden = !text; msgEl.textContent = text || ''; } }

/* ---------------------------------------------------------------- init */
function init() {
  if (started) return true;
  stage = document.getElementById('stageWrap'); canvas = document.getElementById('officeCanvas'); msgEl = document.getElementById('stageMsg');
  if (!stage || !canvas) return false;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  } catch (e) {
    showMsg('Trình duyệt không bật được WebGL nên không vẽ được văn phòng 3D. Tầng 2D theo task vẫn có ở mục Task & pipeline.');
    return false;
  }
  started = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;

  labelRenderer = new CSS2DRenderer();
  Object.assign(labelRenderer.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  labelRenderer.domElement.className = 'labels3d';
  stage.appendChild(labelRenderer.domElement);

  scene = new THREE.Scene();
  pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.35;
  scene.fog = new THREE.Fog(0xcfe3f3, 70, 190);

  camPersp = new THREE.PerspectiveCamera(36, 1, 0.8, 360);
  camOrtho = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.5, 500);
  camera = camPersp;
  controls = new OrbitControls(camPersp, canvas);
  Object.assign(controls, { enableDamping: !REDUCED, dampingFactor: 0.08, maxPolarAngle: Math.PI * 0.46, minDistance: 2.5, maxDistance: 140, screenSpacePanning: false });
  controlsOrtho = new OrbitControls(camOrtho, canvas);
  Object.assign(controlsOrtho, { enableRotate: false, enableDamping: !REDUCED, screenSpacePanning: true, minZoom: 0.3, maxZoom: 6 });
  controlsOrtho.enabled = false;
  controlsOrtho.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controlsOrtho.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };

  hemi = new THREE.HemisphereLight(0xdfeeff, 0xb7a68c, 0.9);
  ambient = new THREE.AmbientLight(0xffffff, 0.08);
  sun = new THREE.DirectionalLight(0xfff3df, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; sun.shadow.radius = 4;
  moon = new THREE.DirectionalLight(0x9db6ff, 0);
  scene.add(hemi, ambient, sun, sun.target, moon, moon.target);

  initAssets();
  staticGroup = new THREE.Group(); wsGroup = new THREE.Group(); connGroup = new THREE.Group(); zoneGroup = new THREE.Group(); boardGroup = new THREE.Group(); pillarGroup = new THREE.Group();
  scene.add(staticGroup, zoneGroup, wsGroup, connGroup, boardGroup, pillarGroup);

  // pointer: click selects (ignores drags)
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    pick(e);
  });
  canvas.addEventListener('dblclick', (e) => { const hit = pick(e); if (hit && hit.kind === 'agent') focusAgent(hit.id, true); });
  new ResizeObserver(resize).observe(stage);
  document.addEventListener('visibilitychange', updateRunning);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stage.classList.contains('is-full')) toggleFull(); });
  resize();
  applyDayNight(window.PacxDayNight ? window.PacxDayNight.state() : null);
  // ?debug3d: camera access for screenshots and visual checks (nothing is exposed otherwise)
  if (/[?&]debug3d\b/.test(location.search)) {
    window.__office3d = {
      wings() { return zoneGroup.children.filter((o) => String(o.name).startsWith('wing:')).map((o) => o.name.slice(5)); },
      look(agentIndex = 0, dist = 3, yaw = 0.6, pitch = 0.45) {
        const w = [...workstations.values()][agentIndex]; if (!w) return false;
        const t = w.target.clone(); t.y = 0.95;
        const d = new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)).multiplyScalar(dist);
        controls.target.copy(t); camPersp.position.copy(t.clone().add(d)); controls.update(); camTween = null; renderOnce(); return w.agent.id;
      },
      count: () => workstations.size,
      info: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }),
    };
  }
  return true;
}

function resize() {
  if (!renderer) return;
  const w = Math.max(200, stage.clientWidth), h = Math.max(200, stage.clientHeight);
  renderer.setSize(w, h, false);
  labelRenderer.setSize(w, h);
  camPersp.aspect = w / h; camPersp.updateProjectionMatrix();
  fitOrtho();
  if (!running) renderOnce();
}
function fitOrtho() {
  if (!camOrtho || !stage) return;
  const w = Math.max(200, stage.clientWidth), h = Math.max(200, stage.clientHeight);
  const spanX = bounds.maxX - bounds.minX + 6, spanZ = bounds.maxZ - bounds.minZ + 6;
  const half = Math.max(spanZ / 2, spanX / 2 * h / w);
  camOrtho.left = -half * w / h; camOrtho.right = half * w / h; camOrtho.top = half; camOrtho.bottom = -half;
  camOrtho.updateProjectionMatrix();
}

/* ---------------------------------------------------------------- day / night */
function applyDayNight(st) {
  if (!scene) return;
  let alt = 45, az = 135, f = 1;
  if (st && st.sun) {
    alt = st.sun.altitude; az = st.sun.azimuth; f = st.daylight;
    if (st.mode === 'light' && alt < 8) { alt = 42; az = 140; f = 1; }
    if (st.mode === 'dark' && alt > -6) { alt = -25; az = 250; f = 0; }
  }
  const cx = (bounds.minX + bounds.maxX) / 2, cz = (bounds.minZ + bounds.maxZ) / 2;
  const r = THREE.MathUtils.degToRad;
  const dir = new THREE.Vector3(Math.cos(r(Math.max(alt, 4))) * Math.sin(r(az)), Math.sin(r(Math.max(alt, 4))), -Math.cos(r(Math.max(alt, 4))) * Math.cos(r(az)));
  sun.target.position.set(cx, 0, cz);
  sun.position.set(cx + dir.x * 60, dir.y * 60, cz + dir.z * 60);
  const warm = clamp(1 - (alt - 2) / 25, 0, 1); // low sun is warmer
  sun.color.setRGB(1, lerp(0.96, 0.72, warm), lerp(0.9, 0.5, warm));
  sun.intensity = 2.6 * clamp((alt + 1) / 10, 0, 1);
  sun.castShadow = sun.intensity > 0.05;
  // moon roughly opposite the sun, always above the horizon at night
  moon.target.position.set(cx, 0, cz);
  moon.position.set(cx - dir.x * 50, 40, cz - dir.z * 50);
  moon.intensity = 0.55 * (1 - f);
  hemi.intensity = lerp(0.22, 0.95, f);
  hemi.color.setHSL(lerp(0.62, 0.58, f), lerp(0.45, 0.5, f), lerp(0.32, 0.85, f));
  hemi.groundColor.setHSL(0.09, 0.25, lerp(0.12, 0.55, f));
  ambient.intensity = lerp(0.18, 0.06, f);
  scene.environmentIntensity = lerp(0.12, 0.35, f);
  const night = new THREE.Color(0x0b1426), dusk = new THREE.Color(0xe9a571), day = new THREE.Color(0xbcdcf2);
  const sky = alt > 12 ? day.clone() : alt > -6 ? dusk.clone().lerp(day, clamp((alt + 2) / 14, 0, 1)).lerp(night, clamp((-alt) / 6, 0, 1)) : night.clone();
  scene.background = sky; scene.fog.color.copy(sky);
  const n = 1 - f;
  M.glass.emissiveIntensity = 0.55 * n; M.glass.opacity = lerp(0.32, 0.5, n);
  M.pool.opacity = 0.75 * n;
  for (const w of workstations.values()) if (w.pool) w.pool.visible = M.pool.opacity > 0.02;
  M.bulb.color.setHSL(0.12, 0.9, lerp(0.75, 0.85, n));
  nightMats.forEach((m) => { m.emissiveIntensity = (m.userData.base || 0.2) + (m.userData.night || 0.8) * n; });
  renderer.toneMappingExposure = lerp(1.15, 1.0, f);
  if (!running) renderOnce();
}
window.addEventListener('pacx:daynight', (e) => applyDayNight(e.detail));

/* ---------------------------------------------------------------- builders */
function mesh(geo, mat, x = 0, y = 0, z = 0, cast = true, recv = true) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = recv; return m;
}
/** 'Task #353 Room (SG, MY, TH, PH (PH back, D-353-07))' -> '#353 · SG MY TH PH'; other names lose their (...) and are capped. */
function shortName(name) {
  const n = String(name || '');
  const t = /task\s*#?\s*([\w-]+)/i.exec(n);
  if (t) { const sites = [...new Set((n.match(/\b(SG|MY|TH|PH)\b/g) || []))]; return '#' + t[1] + (sites.length ? ' · ' + sites.join(' ') : ''); }
  const base = n.replace(/\s*\(.*$/, '').replace(/\s*[·|]\s.*$/, '').replace(/\s+-\s.*$/, '').trim() || n;
  if (base.length <= 24) return base;
  // whole words only (the full name is in the tooltip), never a dangling "&" or ","
  let out = '';
  for (const w of base.split(/\s+/)) { if ((out + ' ' + w).trim().length > 24) break; out = (out + ' ' + w).trim(); }
  return (out || base.slice(0, 24)).replace(/[\s,&]+$/, '');
}
function roomLabel(name, prio) {
  const l = label(esc(shortName(name)), 'is-room', 0); l.element.title = String(name || ''); l.element.dataset.prio = String(prio); return l;
}
function label(html, cls, y = 0) {
  const el = document.createElement('div'); el.className = 'lbl3d ' + (cls || ''); el.innerHTML = html;
  const o = new CSS2DObject(el); o.position.y = y; o.center.set(0.5, 1); return o;
}
function roundedRectShape(w, d, r) {
  const s = new THREE.Shape(); const x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + d - r);
  s.quadraticCurveTo(x + w, y + d, x + w - r, y + d); s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
function floorTile(w, d, color, y, layer = 1) {
  const g = new THREE.ShapeGeometry(roundedRectShape(w, d, Math.min(0.5, w / 6, d / 6)));
  g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    color,
    roughness: 0.85,
    polygonOffset: true,
    polygonOffsetFactor: -2 * layer,
    polygonOffsetUnits: -2 * layer,
  }));
  m.position.y = y; m.receiveShadow = true; m.renderOrder = layer; return m;
}
function shelf(x, z, rotY) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rotY;
  const frame = M.wood;
  g.add(mesh(new THREE.BoxGeometry(1.6, 0.05, 0.38), frame, 0, 0.02, 0));
  [0.5, 1.0, 1.5].forEach((y) => g.add(mesh(new THREE.BoxGeometry(1.6, 0.04, 0.38), frame, 0, y, 0)));
  g.add(mesh(new THREE.BoxGeometry(0.05, 1.55, 0.38), frame, -0.78, 0.78, 0), mesh(new THREE.BoxGeometry(0.05, 1.55, 0.38), frame, 0.78, 0.78, 0));
  const colors = [0x3b6fb6, 0xc2553d, 0x4a8c5c, 0xd9a441, 0x6b5ca5, 0x2f8f8f];
  const bookGeo = new THREE.BoxGeometry(0.08, 0.34, 0.26);
  const books = new THREE.InstancedMesh(bookGeo, new THREE.MeshStandardMaterial({ roughness: 0.8 }), 36);
  const tmp = new THREE.Object3D(); let i = 0;
  [0.22, 0.72, 1.22].forEach((y, row) => {
    let bx = -0.7;
    while (bx < 0.65 && i < 36) {
      const h = 0.24 + hash(row + ':' + bx) * 0.14;
      tmp.position.set(bx, y + h / 2 - 0.15, 0); tmp.scale.set(1, h / 0.34, 1); tmp.rotation.z = hash('t' + i) > 0.85 ? 0.18 : 0; tmp.updateMatrix();
      books.setMatrixAt(i, tmp.matrix); books.setColorAt(i, new THREE.Color(colors[Math.floor(hash('c' + i + row) * colors.length)]));
      bx += 0.1 + hash('g' + i) * 0.03; i++;
    }
  });
  books.count = i; books.castShadow = true; g.add(books);
  return g;
}
function meetingTable(x, z) {
  const g = new THREE.Group(); g.position.set(x, 0, z);
  const top = mesh(new THREE.CylinderGeometry(1.25, 1.25, 0.06, 40), M.wood, 0, 0.74, 0); top.scale.z = 0.6; g.add(top);
  g.add(mesh(new THREE.CylinderGeometry(0.12, 0.25, 0.72, 16), M.metal, 0, 0.36, 0));
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2; const c = chair(M.chair); c.position.set(Math.cos(a) * 1.6, 0, Math.sin(a) * 1.0); c.rotation.y = -a - Math.PI / 2; g.add(c);
  }
  g.add(plant(1.9, -1.4, 0.9));
  return g;
}
/* ---- models (rebuilt 2026-11-14): jointed people, office chair, furnished desk, leafy plants ----
 * A workstation is modelled facing -z (desk in front of the person) inside `inner`, which is turned so the person faces
 * +x: from the default iso camera you see a three-quarter view of the face and the screen, never the back of a chair.
 * Static furniture of one workstation is baked into one mesh per material (few draw calls for 30+ desks). */
const UP = new THREE.Vector3(0, 1, 0);
const SHARED = new Set();
const share = (x) => { SHARED.add(x); return x; };
const capCache = new Map();
function capsule(r, len) {
  const k = r.toFixed(3) + '|' + len.toFixed(3);
  if (!capCache.has(k)) capCache.set(k, share(new THREE.CapsuleGeometry(r, Math.max(0.005, len), 4, 10)));
  return capCache.get(k);
}
/** A limb segment from a to b (parent-local points) as a group whose +Y points at b; children hang off its end. */
function limb(parent, a, b, r, mat, parentQ?) {
  const dir = b.clone().sub(a); const len = dir.length();
  const g = new THREE.Group(); g.position.copy(a);
  const qWorld = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
  g.quaternion.copy(parentQ ? parentQ.clone().invert().multiply(qWorld) : qWorld);
  g.add(mesh(capsule(r, len), mat, 0, len / 2, 0));
  g.userData.len = len; g.userData.q = qWorld; parent.add(g);
  return g;
}
/** Two-bone chain (upper -> lower) with an end piece; lower is a child of upper so it can be animated on its own. */
function chain(parent, p0, p1, p2, r1, r2, m1, m2) {
  const up = limb(parent, p0, p1, r1, m1);
  const lowParent = new THREE.Group(); lowParent.position.set(0, up.userData.len, 0); up.add(lowParent);
  const lo = limb(lowParent, new THREE.Vector3(), p2.clone().sub(p1), r2, m2, up.userData.q);
  return { up, lo };
}
/**
 * Merges the static meshes under `group` (skipping the sub-trees in `skip`, which animate) into as few meshes as possible:
 * untextured materials become per-vertex colours in two shared materials (matte / metal), textured ones keep their
 * material. Originals are removed and their private geometries freed. ~35 draw calls per desk become ~4.
 */
let BAKED, BAKED_METAL;
function bakeInPlace(group, skip = []) {
  if (!BAKED) {
    BAKED = share(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.05, side: THREE.DoubleSide }));
    BAKED_METAL = share(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.75 }));
  }
  const skipSet = new Set(skip);
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert();
  const found = [];
  const walk = (o) => { for (const c of o.children) { if (skipSet.has(c)) continue; if (c.isMesh && !c.isInstancedMesh) found.push(c); walk(c); } };
  walk(group);
  const buckets = new Map();
  for (const o of found) {
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    const textured = Boolean(mat.map) || mat.transparent;
    const key = textured ? mat : (mat.metalness > 0.5 ? BAKED_METAL : BAKED);
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    if (!textured) {
      const n = g.attributes.position.count, col = new Float32Array(n * 3), c = mat.color;
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    }
    g.clearGroups();
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    const list = buckets.get(key) || []; list.push(g); buckets.set(key, list);
    o.parent.remove(o);
    if (!SHARED.has(o.geometry) && !Object.values(G).includes(o.geometry)) o.geometry.dispose();
  }
  for (const [mat, list] of buckets) {
    const merged = mergeGeometries(list, false); list.forEach((g) => g.dispose());
    if (!merged) continue;
    const m = new THREE.Mesh(merged, mat); m.castShadow = true; m.receiveShadow = true; group.add(m);
  }
  return group;
}
function canvasTexture(w, h, draw, repeat?) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return share(t);
}
function initModelAssets() {
  // light oak floor planks
  M.floor.map = canvasTexture(512, 512, (g, w, h) => {
    const rows = 8, rh = h / rows;
    for (let r = 0; r < rows; r++) {
      let x = -hash('o' + r) * 180;
      while (x < w) {
        const len = 150 + hash(r + ':' + x) * 160; const tone = 0.9 + hash('t' + r + x) * 0.1;
        g.fillStyle = `rgb(${Math.round(226 * tone)},${Math.round(208 * tone)},${Math.round(182 * tone)})`; g.fillRect(x, r * rh, len, rh);
        g.strokeStyle = 'rgba(120,90,60,0.06)';
        for (let k = 0; k < 4; k++) { g.beginPath(); const yy = r * rh + 6 + hash('g' + r + x + k) * (rh - 12); g.moveTo(x + 4, yy); g.bezierCurveTo(x + len * 0.3, yy - 3, x + len * 0.6, yy + 3, x + len - 4, yy); g.stroke(); }
        g.fillStyle = 'rgba(90,64,40,0.25)'; g.fillRect(x, r * rh, 2, rh); x += len;
      }
      g.fillStyle = 'rgba(90,64,40,0.22)'; g.fillRect(0, r * rh, w, 2);
    }
  }, true);
  M.floor.color.setHex(0xffffff);
  M.deskWood = share(new THREE.MeshStandardMaterial({ color: 0xd8b98f, roughness: 0.55, map: canvasTexture(256, 64, (g, w, h) => {
    g.fillStyle = '#d9bc93'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) { g.strokeStyle = `rgba(140,100,60,${0.05 + hash('w' + i) * 0.08})`; g.beginPath(); const y = hash('y' + i) * h; g.moveTo(0, y); g.bezierCurveTo(w * 0.3, y + 4, w * 0.7, y - 4, w, y + 2); g.stroke(); }
  }) }));
  M.deskEdge = share(new THREE.MeshStandardMaterial({ color: 0x3c4250, roughness: 0.45, metalness: 0.4 }));
  M.panel = share(new THREE.MeshStandardMaterial({ color: 0xc9ccd2, roughness: 0.7 }));
  M.fabric = share(new THREE.MeshStandardMaterial({ color: 0x2f3a4d, roughness: 0.95 }));
  M.fabricGold = share(new THREE.MeshStandardMaterial({ color: 0xb98a2c, roughness: 0.7, metalness: 0.15 }));
  M.plastic = share(new THREE.MeshStandardMaterial({ color: 0x1d222b, roughness: 0.45, metalness: 0.1 }));
  M.chrome = share(new THREE.MeshStandardMaterial({ color: 0xc9ced8, roughness: 0.22, metalness: 0.9 }));
  M.white = share(new THREE.MeshStandardMaterial({ color: 0xf6f6f4, roughness: 0.5 }));
  M.paper = share(new THREE.MeshStandardMaterial({ color: 0xfbfaf6, roughness: 0.9 }));
  M.keys = share(new THREE.MeshStandardMaterial({ roughness: 0.6, map: canvasTexture(256, 80, (g, w, h) => {
    g.fillStyle = '#2a2f39'; g.fillRect(0, 0, w, h);
    const rows = 5, cols = 15, kw = w / cols, kh = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (r === 4 && c > 3 && c < 11) { if (c === 4) { g.fillStyle = '#e9ecf1'; g.fillRect(4 * kw + 2, r * kh + 2, 7 * kw - 4, kh - 4); } continue; }
      g.fillStyle = '#e9ecf1'; g.fillRect(c * kw + 2, r * kh + 2, kw - 4, kh - 4);
    }
  }) }));
  M.pad = share(new THREE.MeshStandardMaterial({ color: 0x343b48, roughness: 0.95 }));
  M.mugs = [0xe25b45, 0x2e7dd1, 0xf2c14e, 0x3fa37a].map((c) => share(new THREE.MeshStandardMaterial({ color: c, roughness: 0.4 })));
  M.books = [0x2e5c8a, 0x9c3d3d, 0x3f7d55, 0xc4943a].map((c) => share(new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 })));
  M.terracotta = share(new THREE.MeshStandardMaterial({ color: 0xc8714a, roughness: 0.85 }));
  M.soil = share(new THREE.MeshStandardMaterial({ color: 0x3d2b1f, roughness: 1 }));
  M.leaves = [0x3f8f4e, 0x56a85a, 0x2f7a46, 0x6cb86a].map((c) => share(new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, side: THREE.DoubleSide })));
  M.eye = share(new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.3 }));
  M.trousers = [0x2d3340, 0x3b4a63, 0x4a4036, 0x263b35].map((c) => share(new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 })));
  M.shoe = share(new THREE.MeshStandardMaterial({ color: 0x1e2026, roughness: 0.5 }));
  M.collar = share(new THREE.MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.7 }));
  M.lens = share(new THREE.MeshStandardMaterial({ color: 0x20242c, roughness: 0.2, metalness: 0.6 }));
  Object.values(G).forEach(share); Object.values(M).flat().forEach(share);
  G.pot2 = share(new THREE.LatheGeometry([[0, 0], [0.15, 0], [0.17, 0.03], [0.2, 0.3], [0.215, 0.31], [0.215, 0.34], [0.19, 0.34], [0, 0.34]].map(([x, y]) => new THREE.Vector2(x, y)), 24));
  G.leafBlade = share((() => { const s = new THREE.Shape(); s.moveTo(0, 0); s.quadraticCurveTo(0.09, 0.18, 0, 0.42); s.quadraticCurveTo(-0.09, 0.18, 0, 0); const g = new THREE.ShapeGeometry(s, 6); return g; })());
  G.torso2 = share((() => { const g = new THREE.LatheGeometry([[0, 0], [0.15, 0], [0.165, 0.07], [0.15, 0.2], [0.16, 0.3], [0.19, 0.4], [0.18, 0.45], [0.1, 0.5], [0, 0.51]].map(([x, y]) => new THREE.Vector2(x, y)), 20); g.scale(1, 1, 0.72); return g; })());
}

function plant(x, z, s = 1) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s);
  g.add(mesh(G.pot2, M.terracotta, 0, 0, 0));
  const soil = mesh(new THREE.CircleGeometry(0.19, 20), M.soil, 0, 0.31, 0, false, true); soil.rotation.x = -Math.PI / 2; g.add(soil);
  const seed = hash(x + ',' + z); const n = 11;
  for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2 + seed * 6; const tilt = 0.35 + hash('l' + i + seed) * 0.6; const sc = 1.1 + hash('s' + i + seed) * 0.9;
    const leaf = mesh(G.leafBlade, M.leaves[(i + Math.floor(seed * 4)) % 4], 0, 0.3, 0, true, false);
    leaf.scale.set(sc, sc, sc); leaf.rotation.set(0, 0, 0); leaf.rotateY(a); leaf.rotateX(-tilt);
    g.add(leaf);
  }
  return g;
}

/** Office chair facing -z: 5-star base on casters, gas lift, seat, curved backrest behind (+z), armrests. */
function chair(mat, opts: Record<string, any> = {}) {
  const g = new THREE.Group();
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * Math.PI * 2;
    const spoke = mesh(new THREE.BoxGeometry(0.035, 0.03, 0.27), M.plastic, Math.sin(a) * 0.135, 0.075, Math.cos(a) * 0.135); spoke.rotation.y = a; g.add(spoke);
    g.add(mesh(new THREE.SphereGeometry(0.028, 6, 5), M.plastic, Math.sin(a) * 0.27, 0.03, Math.cos(a) * 0.27));
  }
  g.add(mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.05, 12), M.plastic, 0, 0.09, 0));
  g.add(mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.3, 12), M.chrome, 0, 0.26, 0));
  g.add(mesh(new THREE.BoxGeometry(0.2, 0.04, 0.2), M.plastic, 0, 0.41, 0));
  g.add(mesh(new RoundedBoxGeometry(0.5, 0.08, 0.48, 3, 0.035), mat, 0, 0.46, 0));
  // backrest behind the sitter (+z), slightly reclined
  const backPad = mesh(new RoundedBoxGeometry(0.46, 0.48, 0.05, 3, 0.022), mat, 0, 0.82, 0.27); backPad.rotation.x = 0.1; g.add(backPad);
  g.add(mesh(new THREE.BoxGeometry(0.05, 0.32, 0.035), M.plastic, 0, 0.58, 0.27));
  if (opts.arms !== false) [-1, 1].forEach((sx) => {
    g.add(mesh(new THREE.BoxGeometry(0.03, 0.17, 0.03), M.plastic, sx * 0.27, 0.56, 0.06));
    g.add(mesh(new RoundedBoxGeometry(0.06, 0.03, 0.24, 2, 0.012), M.plastic, sx * 0.27, 0.65, 0.02));
  });
  return g;
}

/** Desk facing +z (the sitter's side): oak top with dark edge, frame legs, modesty panel, drawers, monitor(s), keyboard, mouse, props. */
function deskStatic(seed) {
  const d = new THREE.Group();
  d.add(mesh(new RoundedBoxGeometry(1.42, 0.04, 0.74, 2, 0.012), M.deskWood, 0, 0.73, 0));
  d.add(mesh(new THREE.BoxGeometry(1.43, 0.015, 0.75), M.deskEdge, 0, 0.705, 0));
  [-0.66, 0.66].forEach((x) => {
    d.add(mesh(new THREE.BoxGeometry(0.04, 0.69, 0.05), M.deskEdge, x, 0.35, -0.3), mesh(new THREE.BoxGeometry(0.04, 0.69, 0.05), M.deskEdge, x, 0.35, 0.3));
    d.add(mesh(new THREE.BoxGeometry(0.05, 0.03, 0.66), M.deskEdge, x, 0.015, 0));
  });
  d.add(mesh(new THREE.BoxGeometry(1.26, 0.3, 0.015), M.panel, 0, 0.5, -0.33));
  // drawer pedestal on the left
  d.add(mesh(new RoundedBoxGeometry(0.36, 0.6, 0.56, 2, 0.015), M.panel, -0.46, 0.32, -0.05));
  [0.5, 0.33, 0.14].forEach((y, i) => {
    d.add(mesh(new THREE.BoxGeometry(0.33, i === 2 ? 0.2 : 0.14, 0.008), M.white, -0.46, y, 0.235));
    d.add(mesh(new THREE.BoxGeometry(0.1, 0.012, 0.012), M.chrome, -0.46, y + (i === 2 ? 0.07 : 0.04), 0.245));
  });
  // monitor stand(s)
  const stand = (x, z, ry) => {
    const s = new THREE.Group(); s.position.set(x, 0.75, z); s.rotation.y = ry;
    s.add(mesh(new RoundedBoxGeometry(0.24, 0.016, 0.17, 2, 0.006), M.plastic, 0, 0.008, 0));
    const neck = mesh(new THREE.BoxGeometry(0.045, 0.27, 0.025), M.plastic, 0, 0.15, -0.03); neck.rotation.x = -0.12; s.add(neck);
    const bez = mesh(new RoundedBoxGeometry(0.74, 0.44, 0.03, 2, 0.012), M.plastic, 0, 0.34, -0.035); bez.rotation.x = -0.06; s.add(bez);
    d.add(s);
  };
  stand(0, -0.18, 0);
  const dual = seed > 0.6;
  if (dual) stand(0.66, -0.08, -0.55);
  // keyboard, mouse pad, mouse
  d.add(mesh(new RoundedBoxGeometry(0.46, 0.018, 0.155, 2, 0.006), M.plastic, -0.02, 0.759, 0.15));
  const keys = mesh(new THREE.PlaneGeometry(0.44, 0.137), M.keys, -0.02, 0.769, 0.15, false, true); keys.rotation.x = -Math.PI / 2; d.add(keys);
  const pad = mesh(new THREE.BoxGeometry(0.22, 0.004, 0.19), M.pad, 0.36, 0.752, 0.15); d.add(pad);
  const mouse = mesh(new THREE.SphereGeometry(0.03, 14, 10), M.white, 0.36, 0.762, 0.15); mouse.scale.set(0.8, 0.45, 1.25); d.add(mouse);
  // mug, notebook + papers, desk lamp
  const mugMat = M.mugs[Math.floor(seed * 97) % 4];
  d.add(mesh(new THREE.CylinderGeometry(0.035, 0.032, 0.09, 16), mugMat, 0.55, 0.795, 0.2));
  const handle = mesh(new THREE.TorusGeometry(0.022, 0.007, 8, 14), mugMat, 0.588, 0.795, 0.2); handle.rotation.y = Math.PI / 2; d.add(handle);
  const book = mesh(new RoundedBoxGeometry(0.2, 0.018, 0.27, 1, 0.004), M.books[Math.floor(seed * 13) % 4], -0.44, 0.759, 0.16); book.rotation.y = 0.25; d.add(book);
  const paper = mesh(new THREE.BoxGeometry(0.21, 0.01, 0.29), M.paper, -0.47, 0.773, 0.14); paper.rotation.y = 0.12; d.add(paper);
  const lamp = new THREE.Group(); lamp.position.set(-0.6, 0.75, -0.24); d.add(lamp);
  lamp.add(mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.02, 16), M.plastic, 0, 0.01, 0));
  const a1 = mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.3, 8), M.chrome, 0.04, 0.15, 0.02); a1.rotation.z = -0.3; lamp.add(a1);
  const a2 = mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.24, 8), M.chrome, 0.15, 0.3, 0.04); a2.rotation.z = 1.2; lamp.add(a2);
  const shade = mesh(new THREE.ConeGeometry(0.065, 0.1, 18, 1, true), M.lampShade, 0.25, 0.27, 0.05); shade.rotation.z = 0.5; lamp.add(shade);
  if (seed > 0.55) d.add(plant(0.58, -0.27, 0.34));
  return { d, dual };
}

/* ---- workstation (desk + chair + person, baked furniture, live screen and status) ---- */
function buildWorkstation(agent) {
  const root = new THREE.Group();
  const seed = hash(agent.id);
  const inner = new THREE.Group(); inner.rotation.y = -Math.PI / 2; root.add(inner); // person faces +x
  const human = agent.type === 'HUMAN_AUTHORITY';
  // static furniture, baked
  const furn = new THREE.Group();
  const { d, dual } = deskStatic(seed); d.position.z = -0.62; furn.add(d);
  const ch = chair(human ? M.fabricGold : M.fabric); ch.position.z = 0.06; furn.add(ch);
  inner.add(bakeInPlace(furn));
  // live screen(s): code texture tinted by status
  const screenMat = new THREE.MeshBasicMaterial({ map: codeTexture().clone(), color: 0x8a94a6, toneMapped: false });
  screenMat.map.needsUpdate = true;
  const screen = mesh(new THREE.PlaneGeometry(0.69, 0.39), screenMat, 0, 1.09, -0.818, false, false); screen.rotation.x = -0.06; inner.add(screen);
  if (dual) {
    const s2 = mesh(new THREE.PlaneGeometry(0.69, 0.39), screenMat, 0, 1.09, 0, false, false);
    const holder = new THREE.Group(); holder.position.set(0.66, 0, -0.62 - 0.08); holder.rotation.y = -0.55; inner.add(holder);
    s2.position.set(0, 1.09, -0.018); s2.rotation.x = -0.06; holder.add(s2);
  }
  // light pool of the lamp at night
  const pool = mesh(G.pool, M.pool, -0.4, 0.755, -0.7, false, false); pool.visible = M.pool.opacity > 0.02; pool.rotation.x = -Math.PI / 2; pool.scale.setScalar(0.7); inner.add(pool);
  inner.add(mesh(G.bulb, M.bulb, -0.35, 1.02, -0.81, false, false));
  // nameplate on the far edge of the desk, readable from both sides
  const plateMat = new THREE.MeshBasicMaterial({ map: textTexture(agent.shortName || agent.name || agent.id, { w: 256, h: 60, size: 24 }), toneMapped: false });
  const plate = mesh(G.plate, [M.plate, M.plate, M.plate, M.plate, plateMat, plateMat], 0.42, 0.8, -0.27, false, false); plate.rotation.y = 0.2; inner.add(plate);

  // ---- the person (seated, facing -z inside inner)
  const skin = M.skin[Math.floor(seed * 4)];
  const shirt = new THREE.MeshStandardMaterial({ color: new THREE.Color(agent.color || '#64748b'), roughness: 0.75 });
  const trousers = M.trousers[Math.floor(seed * 31) % 4];
  const body = new THREE.Group(); inner.add(body);
  // legs: thighs forward under the desk, shins down, shoes
  [-1, 1].forEach((sx) => {
    const hip = new THREE.Vector3(sx * 0.1, 0.53, 0.08), knee = new THREE.Vector3(sx * 0.115, 0.54, -0.33), ankle = new THREE.Vector3(sx * 0.12, 0.1, -0.37);
    limb(body, hip, knee, 0.068, trousers); limb(body, knee, ankle, 0.055, trousers);
    body.add(mesh(new RoundedBoxGeometry(0.1, 0.07, 0.21, 2, 0.03), M.shoe, sx * 0.12, 0.04, -0.42));
  });
  body.add(mesh(new RoundedBoxGeometry(0.33, 0.14, 0.26, 3, 0.06), trousers, 0, 0.55, 0.06));
  // spine: torso, collar, neck, head, arms (leans as one piece)
  const spine = new THREE.Group(); spine.position.set(0, 0.56, 0.07); body.add(spine);
  spine.add(mesh(G.torso2, shirt, 0, 0, 0));
  const collar = mesh(new THREE.TorusGeometry(0.068, 0.018, 8, 20), M.collar, 0, 0.49, -0.005, false, false); collar.rotation.x = Math.PI / 2; spine.add(collar);
  spine.add(mesh(new THREE.CylinderGeometry(0.048, 0.055, 0.1, 12), skin, 0, 0.53, 0));
  const headG = new THREE.Group(); headG.position.set(0, 0.68, -0.01); spine.add(headG);
  const head = mesh(new THREE.SphereGeometry(0.128, 22, 16), skin, 0, 0, 0); head.scale.set(0.95, 1.08, 1); headG.add(head);
  [-1, 1].forEach((sx) => {
    headG.add(mesh(new THREE.SphereGeometry(0.03, 10, 8), skin, sx * 0.123, -0.005, 0.005));
    const eye = mesh(new THREE.SphereGeometry(0.017, 8, 6), M.eye, sx * 0.043, 0.015, -0.115, false, false); eye.scale.set(1, 1.2, 0.6); headG.add(eye);
    const brow = mesh(new THREE.BoxGeometry(0.04, 0.008, 0.01), M.hair[Math.floor(seed * 97) % 4], sx * 0.045, 0.055, -0.118, false, false); brow.rotation.z = sx * -0.1; headG.add(brow);
  });
  const nose = mesh(new THREE.SphereGeometry(0.018, 10, 8), skin, 0, -0.015, -0.128, false, false); nose.scale.set(0.9, 1, 0.8); headG.add(nose);
  const mouthM = mesh(new THREE.TorusGeometry(0.022, 0.004, 6, 12, Math.PI), M.eye, 0, -0.05, -0.112, false, false); mouthM.rotation.set(0, 0, Math.PI); headG.add(mouthM);
  // hair: 4 styles
  const hairMat = M.hair[Math.floor(seed * 97) % 4]; const style = Math.floor(seed * 1013) % 4;
  const cap = mesh(new THREE.SphereGeometry(0.138, 22, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat, 0, 0.012, 0.012); cap.rotation.x = 0.42; cap.scale.set(0.97, 1.08, 1.02); headG.add(cap);
  if (style === 1) { const long = mesh(new THREE.CapsuleGeometry(0.1, 0.14, 4, 12), hairMat, 0, -0.07, 0.07); long.scale.set(1.25, 1, 0.62); headG.add(long); }
  if (style === 2) headG.add(mesh(new THREE.SphereGeometry(0.06, 14, 10), hairMat, 0, 0.1, 0.11));
  if (style === 3) for (let i = 0; i < 7; i++) { const a = i / 7 * Math.PI * 2; headG.add(mesh(new THREE.SphereGeometry(0.048, 8, 6), hairMat, Math.cos(a) * 0.075, 0.105 + Math.sin(i) * 0.01, Math.sin(a) * 0.075 + 0.02)); }
  if (seed > 0.72) {
    [-1, 1].forEach((sx) => { const lens = mesh(new THREE.TorusGeometry(0.03, 0.005, 6, 18), M.lens, sx * 0.045, 0.015, -0.128, false, false); headG.add(lens); });
    headG.add(mesh(new THREE.BoxGeometry(0.03, 0.005, 0.005), M.lens, 0, 0.02, -0.13, false, false));
  }
  // arms: shoulder -> elbow -> wrist, hands on the keyboard
  const arm = (sx) => {
    const sh = new THREE.Vector3(sx * 0.19, 0.43, -0.01), el = new THREE.Vector3(sx * 0.22, 0.22, -0.12), wr = new THREE.Vector3(sx * 0.11, 0.2, -0.4);
    spine.add(mesh(new THREE.SphereGeometry(0.058, 14, 10), shirt, sh.x, sh.y, sh.z));
    const c = chain(spine, sh, el, wr, 0.045, 0.038, shirt, shirt);
    const hand = mesh(new THREE.SphereGeometry(0.038, 12, 10), skin, 0, c.lo.userData.len + 0.02, 0); hand.scale.set(1, 1.15, 0.7); c.lo.add(hand);
    return c;
  };
  const armL = arm(-1), armR = arm(1);
  // bake: static body parts, the spine (minus head and forearms), the head and each forearm become one mesh each
  bakeInPlace(body, [spine]); bakeInPlace(spine, [headG, armL.lo.parent, armR.lo.parent]); bakeInPlace(headG); bakeInPlace(armL.lo); bakeInPlace(armR.lo);
  shirt.dispose();
  // status: floating gem, pulse ring, selection ring, label (in root space, above the head)
  const indMat = new THREE.MeshStandardMaterial({ color: 0x8a94a6, emissive: 0x8a94a6, emissiveIntensity: 0.6, roughness: 0.3 });
  const ind = mesh(G.indicator, indMat, 0, 1.68, 0, false, false); root.add(ind);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xe0a526, transparent: true, opacity: 0.0, toneMapped: false });
  const ring = mesh(G.ring, ringMat, 0, 1.68, 0, false, false); ring.rotation.x = Math.PI / 2; root.add(ring);
  const sel = mesh(G.selRing, new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.85, toneMapped: false }), 0, 0.03, 0, false, false); sel.rotation.x = -Math.PI / 2; sel.visible = false; root.add(sel);
  const lbl = label('', '', 0); lbl.position.set(0, 1.9, 0); root.add(lbl);
  lbl.element.addEventListener('click', () => select('agent', agent.id, true));
  root.traverse((o) => { if (o.isMesh) o.userData.pick = { kind: 'agent', id: agent.id }; });
  return { root, pool, screen, screenMat, spine, headG, armL, armR, ind, indMat, ring, ringMat, sel, lbl, seed, agent, target: new THREE.Vector3(), status: '', base: { l: armL.lo.quaternion.clone(), r: armR.lo.quaternion.clone() } };
}
const _q = new THREE.Quaternion(); const _x = new THREE.Vector3(1, 0, 0);
function animateWorkstation(w, t, dt) {
  const st = String(w.status).toUpperCase(); const m = REDUCED ? 0 : 1;
  w.root.position.lerp(w.target, Math.min(1, dt * 3));
  let lean = 0.02, headX = 0, headY = 0, typeL = 0, typeR = 0, lift = 0;
  if (busy(st)) {
    lean = -0.1 + Math.sin(t * 1.3 + w.seed) * 0.015 * m;
    typeL = Math.sin(t * 17 + w.seed * 9) * 0.09 * m; typeR = Math.sin(t * 17 + w.seed * 9 + 2.1) * 0.09 * m;
    headX = 0.1 + Math.sin(t * 2.2 + w.seed) * 0.03 * m;
    w.screenMat.map.offset.y = (w.screenMat.map.offset.y + dt * 0.12 * m) % 1;
  } else if (st === 'WAITING') {
    lean = 0.08; headY = Math.sin(t * 0.8 + w.seed * 5) * 0.55 * m; headX = -0.05; lift = -0.35;
  } else if (st === 'BLOCKED' || st === 'FAILED') {
    lean = -0.2; headX = 0.42; lift = -0.15;
  } else {
    lean = 0.05; headY = Math.sin(t * 0.3 + w.seed * 7) * 0.2 * m; lift = -0.2;
  }
  w.spine.rotation.x += (lean - w.spine.rotation.x) * Math.min(1, dt * 4);
  w.spine.position.y = 0.56 + Math.sin(t * 1.6 + w.seed * 4) * 0.004 * m;
  w.headG.rotation.x += (headX - w.headG.rotation.x) * Math.min(1, dt * 5);
  w.headG.rotation.y += (headY - w.headG.rotation.y) * Math.min(1, dt * 3);
  w.armL.lo.quaternion.copy(w.base.l).multiply(_q.setFromAxisAngle(_x, typeL + lift));
  w.armR.lo.quaternion.copy(w.base.r).multiply(_q.setFromAxisAngle(_x, typeR + lift));
  w.ind.position.y = 1.68 + Math.sin(t * 2 + w.seed * 6) * 0.04 * m; w.ind.rotation.y += dt * 1.2 * m;
  w.ring.position.y = w.ind.position.y;
  if (w.ringMat.opacity > 0) { const s = 1 + ((t * 0.8 + w.seed) % 1) * 0.9 * m; w.ring.scale.set(s, s, s); w.ringMat.opacity = 0.9 * (1 - ((t * 0.8 + w.seed) % 1) * m); }
  w.indMat.emissiveIntensity = 0.5 + (busy(st) ? 0.5 + Math.sin(t * 6) * 0.3 * m : 0.2);
}

function buildStatic(rooms, extra) {
  disposeGroup(staticGroup);
  nightMats.length = 0; pools.length = 0;
  const { minX, maxX, minZ, maxZ } = bounds;
  const w = maxX - minX, d = maxZ - minZ, cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  const ground = mesh(new THREE.PlaneGeometry(600, 600), M.ground, cx, -0.14, cz, false, true); ground.rotation.x = -Math.PI / 2; staticGroup.add(ground);
  const slab = mesh(new THREE.BoxGeometry(w, 0.12, d), M.floor, cx, -0.06, cz, false, true); staticGroup.add(slab);
  if (M.floor.map) M.floor.map.repeat.set(w / 2.6, d / 2.6);
  // walls with windows on the two far sides (back = -z, left = -x) so the camera always sees inside
  const H = 3.0, T = 0.18;
  const wallRun = (len, place) => {
    const n = Math.max(2, Math.round(len / 3.2)); const seg = len / n;
    place(mesh(new THREE.BoxGeometry(len, 0.85, T), M.wall), 0, 0.425);
    place(mesh(new THREE.BoxGeometry(len, 0.45, T), M.wall), 0, H - 0.225);
    for (let i = 0; i <= n; i++) place(mesh(new THREE.BoxGeometry(i === 0 || i === n ? 0.3 : 0.12, H - 1.3, T + 0.02), M.frame), -len / 2 + i * seg, 0.85 + (H - 1.3) / 2);
    for (let i = 0; i < n; i++) { const g = mesh(new THREE.PlaneGeometry(seg - 0.12, H - 1.3), M.glass, 0, 0, 0, false, false); place(g, -len / 2 + (i + 0.5) * seg, 0.85 + (H - 1.3) / 2); }
  };
  wallRun(w, (m, along, y) => { m.position.set(cx + along, y, minZ); staticGroup.add(m); });
  wallRun(d, (m, along, y) => { m.position.set(minX, y, cz + along); m.rotation.y = Math.PI / 2; staticGroup.add(m); });
  // low skirting on the near sides
  staticGroup.add(mesh(new THREE.BoxGeometry(w, 0.12, 0.1), M.frame, cx, 0.06, maxZ), mesh(new THREE.BoxGeometry(0.1, 0.12, d), M.frame, maxX, 0.06, cz));
  // shelves along the back wall, plants in the corners
  for (let x = minX + 2.2; x < maxX - 2; x += 7.5) staticGroup.add(shelf(x, minZ + 0.45, 0));
  [[minX + 0.7, minZ + 0.7], [maxX - 0.7, minZ + 0.7], [minX + 0.7, maxZ - 0.7], [maxX - 0.7, maxZ - 0.7]].forEach(([x, z]) => staticGroup.add(plant(x, z, 1.25)));
  // rooms: soft coloured rug, border, label on the back edge, plants
  rooms.forEach((r, i) => {
    const [rw, rd] = r.size || [6, 4]; const [x, , z] = r.center || [0, 0, 0];
    const border = floorTile(rw + 0.16, rd + 0.16, tinted(r.color || '#64748b', 0.25), 0.012, 2); border.position.x = x; border.position.z = z; staticGroup.add(border);
    const rug = floorTile(rw, rd, tinted(r.color || '#64748b', 0.82), 0.018, 3); rug.position.x = x; rug.position.z = z; rug.userData.pick = { kind: 'room', id: r.id }; staticGroup.add(rug);
    const l = roomLabel(r.name || r.id, 40); l.position.set(x, 0.05, z - rd / 2 + 0.25); l.center.set(0.5, 0); staticGroup.add(l);
    if (hash(r.id) > 0.35) staticGroup.add(plant(x + rw / 2 - 0.45, z - rd / 2 + 0.45, 0.8));
  });
  if (extra.meeting) staticGroup.add(meetingTable(extra.meeting[0], extra.meeting[1]));
  // shadow camera covers the building
  const ext = Math.max(w, d) * 0.62 + 4;
  Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: 160 });
  sun.shadow.camera.updateProjectionMatrix();
}

function updateWorkstation(w, agent) {
  w.agent = agent;
  const cls = agentCls(agent.status);
  const col = ST[cls];
  if (w.status !== agent.status) {
    w.status = agent.status;
    w.screenMat.color.setHex(cls === 'is-skipped' ? 0x56607a : col);
    w.indMat.color.setHex(col); w.indMat.emissive.setHex(col);
    w.ringMat.color.setHex(col);
    w.ringMat.opacity = cls === 'is-waiting' || cls === 'is-blocked' || cls === 'is-fail' ? 0.9 : 0;
    w.ring.visible = w.ringMat.opacity > 0;
    if (String(agent.status).toUpperCase() === 'DISCONNECTED') w.screenMat.color.setHex(0x1b1f27);
  }
  const short = agent.shortName || agent.name || agent.id;
  const act = busy(agent.status) || cls === 'is-waiting' ? (agent.latestActivity || agent.currentExecution || '') : '';
  const html = '<i style="background:#' + col.toString(16).padStart(6, '0') + '"></i>' + esc(short) + (act ? '<small>' + esc(String(act).slice(0, 40)) + '</small>' : '');
  if (w.lbl.element.__h !== html) { w.lbl.element.innerHTML = html; w.lbl.element.__h = html; w.lbl.element.title = (agent.name || '') + ' · ' + agent.status + (act ? ' · ' + act : ''); }
  w.lbl.element.dataset.prio = String(cls === 'is-fail' ? 72 : cls === 'is-blocked' ? 70 : busy(agent.status) ? 66 : cls === 'is-waiting' ? 62 : 20);
  w.lbl.element.classList.toggle('is-sel', selection.kind === 'agent' && selection.id === agent.id);
  w.lbl.element.classList.toggle('is-idle', !busy(agent.status) && !['is-waiting', 'is-blocked', 'is-fail'].includes(cls));
}
/* ---- companion zones: one per bot, in one column ("wing") per project; all from config/projects.json (state.projects) ---- */
const zoneDef = (b) => ({ key: b.id, project: b.project || null, match: (a) => a.id === 'bot:' + b.id || a.projectId === b.id, name: b.name + (b.label ? ' · ' + b.label : ''), color: b.color, props: b.props });
let ZONES = [
  { id: 'pacx-auth-bot', project: 'pacx', name: 'pacx-auth-bot', label: 'Auth & 2FA', color: '#10b981', props: 'vault' },
  { id: 'trello-claude-bot', project: 'pacx', name: 'trello-claude-bot', label: 'Trello & Git', color: '#0284c7', props: 'board' },
  { id: 'dev-watch-bot', project: null, name: 'dev-watch-bot', label: 'CVE & EOL', color: '#a855f7', props: 'rack' },
].map(zoneDef);
let PROJECTS: any[] = [{ id: 'pacx', name: 'PACX', color: '#3b82f6', primary: true }];
function syncRegistry(state) {
  const reg = state && state.projects;
  if (!reg || !Array.isArray(reg.bots)) return;
  ZONES = reg.bots.filter((b) => b.adapter !== 'self').map(zoneDef);
  PROJECTS = Array.isArray(reg.projects) && reg.projects.length ? reg.projects : PROJECTS;
  const prim = PROJECTS.find((p) => p.primary);
  if (prim && Array.isArray(prim.sites) && prim.sites.length) SITES = prim.sites.slice(0, 8);
}
/** Zones grouped by project: primary project first, then the others in registry order, shared bots last. */
function wingsOf(zoneList) {
  const order = [...PROJECTS].sort((a, b) => Number(b.primary === true) - Number(a.primary === true)).map((p) => p.id).concat([null]);
  return order.map((id) => {
    const p = PROJECTS.find((x) => x.id === id);
    return { id: id || 'shared', name: p ? p.name : 'Dùng chung', color: p ? p.color : '#64748b', zones: zoneList.filter((z) => (z.project || null) === id || (id === null && z.project && !PROJECTS.some((x) => x.id === z.project))) };
  }).filter((w) => w.zones.length);
}
function zoneOf(agent) { if (agent.type !== 'COMPANION_BOT') return null; return ZONES.find((z) => z.match(agent)) || null; }
function vaultProps(g) {
  const safe = new THREE.Group(); safe.position.set(-2.2, 0, -1.6); g.add(safe);
  safe.add(mesh(new RoundedBoxGeometry(1.0, 1.25, 0.85, 2, 0.05), M.dark, 0, 0.63, 0));
  const door = mesh(new RoundedBoxGeometry(0.86, 1.1, 0.05, 2, 0.03), new THREE.MeshStandardMaterial({ color: 0x4a5162, metalness: 0.7, roughness: 0.3 }), 0, 0.63, 0.44); safe.add(door);
  const dial = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 24), M.metal, 0.12, 0.72, 0.48); dial.rotation.x = Math.PI / 2; safe.add(dial);
  const handle = mesh(new THREE.BoxGeometry(0.04, 0.3, 0.05), M.metal, -0.22, 0.6, 0.48); safe.add(handle);
  const keyLight = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 0.8 });
  keyLight.userData = { base: 0.6, night: 1.2 }; nightMats.push(keyLight);
  safe.add(mesh(new THREE.BoxGeometry(0.16, 0.04, 0.02), keyLight, 0.12, 1.02, 0.47, false, false));
  animated.push((t) => { dial.rotation.y = REDUCED ? 0 : Math.sin(t * 0.7) * 1.2; });
}
function rackProps(g) {
  const rack = new THREE.Group(); rack.position.set(-2.3, 0, -1.6); g.add(rack);
  rack.add(mesh(new RoundedBoxGeometry(0.75, 1.9, 0.8, 2, 0.03), M.dark, 0, 0.95, 0));
  const ledGeo = new THREE.BoxGeometry(0.05, 0.025, 0.01); const leds = [];
  for (let i = 0; i < 10; i++) for (let j = 0; j < 3; j++) { const l = mesh(ledGeo, M.led[(i + j) % 2], -0.22 + j * 0.1, 0.25 + i * 0.16, 0.405, false, false); rack.add(l); leds.push(l); rack.add(mesh(new THREE.BoxGeometry(0.62, 0.01, 0.01), M.metal, 0, 0.32 + i * 0.16, 0.405, false, false)); }
  const dish = new THREE.Group(); dish.position.set(-1.1, 0, -1.8); g.add(dish);
  dish.add(mesh(new THREE.CylinderGeometry(0.05, 0.08, 1.1, 10), M.metal, 0, 0.55, 0));
  const bowl = mesh(new THREE.SphereGeometry(0.42, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.35), new THREE.MeshStandardMaterial({ color: 0xe8ebf1, roughness: 0.4, side: THREE.DoubleSide }), 0, 1.25, 0); bowl.rotation.x = -1.0; dish.add(bowl);
  animated.push((t) => {
    if (!REDUCED) dish.rotation.y = t * 0.4;
    leds.forEach((l, i) => { l.material = M.led[(Math.floor(t * 3 + i * 1.7) % 7 === 0) ? 2 : (i % 5 === 0 ? 1 : 0)]; });
  });
}
function boardProps(g, own = true) {
  // Trello board: 4 lists; cards are added/moved by syncCards() (only on trello-claude-bot's own board)
  const b = new THREE.Group(); b.position.set(-0.6, 0, -2.1); g.add(b);
  b.add(mesh(new RoundedBoxGeometry(3.6, 2.0, 0.08, 2, 0.04), new THREE.MeshStandardMaterial({ color: 0x1d3f63, roughness: 0.6 }), 0, 1.55, 0));
  b.add(mesh(new THREE.BoxGeometry(0.08, 0.6, 0.08), M.metal, -1.4, 0.3, 0), mesh(new THREE.BoxGeometry(0.08, 0.6, 0.08), M.metal, 1.4, 0.3, 0));
  LISTS.forEach(([name], i) => {
    const x = -1.32 + i * 0.88;
    b.add(mesh(new THREE.BoxGeometry(0.8, 1.78, 0.02), new THREE.MeshStandardMaterial({ color: 0xe9edf3, roughness: 0.8 }), x, 1.52, 0.05, false, true));
    const head = mesh(new THREE.PlaneGeometry(0.78, 0.17), new THREE.MeshBasicMaterial({ map: textTexture(name, { w: 256, h: 56, size: 26, bg: '#0f2a45', fg: '#ffffff' }), toneMapped: false }), x, 2.33, 0.065, false, false);
    b.add(head);
  });
  if (own) boardGroup.userData.anchor = b;
}
const WING_W = 8.6, ZONE_D = 7.6;
function buildZones(wings, origin) {
  disposeGroup(zoneGroup); disposeGroup(boardGroup); cards.clear();
  animated.length = 0;
  const out = {};
  wings.forEach((w, col) => {
    const wx = origin.x + col * WING_W;
    // a soft strip under the whole wing + the project name painted on the floor at its head (a floor sign scales with
    // the view and never covers other labels), so a new project reads as its own area
    if (wings.length > 1) {
      const len = w.zones.length * ZONE_D + 2.4;
      const strip = floorTile(WING_W - 0.6, len, tinted(w.color, 0.9), 0.006, 1); strip.position.set(wx, 0, origin.z - 5.15 + len / 2); zoneGroup.add(strip);
      const sign = mesh(new THREE.PlaneGeometry(WING_W - 1.2, 1.0), new THREE.MeshStandardMaterial({ map: textTexture(String(w.name).toUpperCase(), { w: 640, h: 96, size: 56, weight: 800, bg: w.color, fg: '#ffffff' }), roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }), wx, 0.022, origin.z - 4.45, false, true);
      sign.rotation.x = -Math.PI / 2; sign.renderOrder = 4; sign.userData.pick = { kind: 'zone', id: w.zones[0].key }; sign.name = 'wing:' + w.id;
      zoneGroup.add(sign);
    }
    w.zones.forEach((z, i) => buildZone(z, wx, origin.z + i * ZONE_D, out));
  });
  return out;
}
function buildZone(z, x, zPos, out) {
  {
    const g = new THREE.Group(); g.position.set(x, 0, zPos); zoneGroup.add(g);
    g.add(floorTile(6.6, 5.6, tinted(z.color, 0.25), 0.012, 2)); g.add(floorTile(6.44, 5.44, tinted(z.color, 0.82), 0.018, 3));
    const l = roomLabel(z.name, 45); l.position.set(0, 0.05, -2.55); l.center.set(0.5, 0); g.add(l);
    g.children.forEach((c) => { if (c.isMesh) c.userData.pick = { kind: 'zone', id: z.key }; });
    // only trello-claude-bot's board shows the Trello cards; another bot that picks "board" gets an empty one
    if (z.props === 'vault') vaultProps(g); else if (z.props === 'rack') rackProps(g);
    else if (z.props === 'board') { const own = z.key === 'trello-claude-bot'; boardProps(g, own); if (own) boardGroup.position.copy(g.position); }
    else deskProps(g, z.color);
    g.add(plant(2.8, -2.3, 0.9));
    out[z.key] = { x: g.position.x + 0.8, z: g.position.z + 0.6 };
  }
}
/** Default props of a bot added in the registry: a small server tower with a status strip in the bot's colour. */
function deskProps(g, color) {
  const t = new THREE.Group(); t.position.set(-2.3, 0, -1.7); g.add(t);
  t.add(mesh(new RoundedBoxGeometry(0.55, 1.15, 0.7, 2, 0.04), M.dark, 0, 0.58, 0));
  const strip = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), emissive: new THREE.Color(color), emissiveIntensity: 0.7 });
  strip.userData = { base: 0.5, night: 1.1 }; nightMats.push(strip);
  for (let i = 0; i < 4; i++) t.add(mesh(new THREE.BoxGeometry(0.4, 0.025, 0.01), strip, 0, 0.35 + i * 0.22, 0.356, false, false));
  t.add(mesh(new THREE.BoxGeometry(0.42, 0.14, 0.01), M.metal, 0, 1.0, 0.356, false, false));
}

/* ---- site pillars ---- */
function buildPillars(origin) {
  disposeGroup(pillarGroup);
  SITES.forEach((s, i) => {
    const g = new THREE.Group(); g.position.set(origin.x + i * 1.6, 0, origin.z); pillarGroup.add(g);
    g.add(mesh(new THREE.CylinderGeometry(0.5, 0.56, 0.12, 32), M.dark, 0, 0.06, 0));
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a94a6, emissive: 0x8a94a6, emissiveIntensity: 0.15, roughness: 0.35, metalness: 0.1 });
    mat.userData = { base: 0.15, night: 0.7 }; nightMats.push(mat);
    const col = mesh(new THREE.CylinderGeometry(0.3, 0.34, 1.7, 32), mat, 0, 0.97, 0); g.add(col);
    const capMat = new THREE.MeshBasicMaterial({ color: 0x8a94a6, toneMapped: false });
    const cap = mesh(new THREE.TorusGeometry(0.36, 0.04, 10, 40), capMat, 0, 1.86, 0, false, false); cap.rotation.x = Math.PI / 2; g.add(cap);
    const lbl = label('', 'is-site', 0); lbl.element.dataset.prio = '80'; lbl.position.set(0, 2.25, 0); g.add(lbl);
    g.traverse((o) => { if (o.isMesh) o.userData.pick = { kind: 'site', id: s }; });
    lbl.element.addEventListener('click', () => select('site', s, false));
    pillars[s] = { g, mat, capMat, lbl, col, status: null };
    animated.push((t) => { if (!REDUCED) cap.rotation.z = t * 0.6 + i; cap.position.y = 1.86 + (REDUCED ? 0 : Math.sin(t * 1.5 + i) * 0.03); });
  });
}
function updatePillars(state) {
  const ss = UI.siteStatus(state);
  SITES.forEach((s) => {
    const p = pillars[s]; if (!p) return;
    const x = ss[s] || {}; const cls = x.status ? UI.statusClass(x.status) : 'is-skipped';
    const col = ST[cls];
    p.mat.color.setHex(col); p.mat.emissive.setHex(col); p.capMat.color.setHex(col);
    const html = '<i style="background:#' + col.toString(16).padStart(6, '0') + '"></i>' + s + ' <small>' + esc(x.status || 'chưa có') + (x.total ? ' · ' + x.pass + '/' + x.total : '') + '</small>';
    if (p.lbl.element.__h !== html) { p.lbl.element.innerHTML = html; p.lbl.element.__h = html; }
    p.col.scale.y = x.total ? 0.55 + 0.45 * (x.pass / x.total) : 0.7; p.col.position.y = 0.12 + 0.85 * p.col.scale.y;
  });
}

/* ---- trello cards moving between lists ---- */
function syncCards(hub, state) {
  const anchor = boardGroup.userData.anchor; if (!anchor) return;
  const briefs = (hub && hub.trello && hub.trello.report && hub.trello.report.cardBriefs) || (state && state.reports && state.reports.cardBriefs) || [];
  const perCol = [0, 0, 0, 0]; const seen = new Set();
  briefs.forEach((b) => {
    const col = LISTS.findIndex(([, re]) => re.test(b.list || '')); if (col < 0) return;
    const row = perCol[col]++; if (row >= 8) return;
    const id = b.cardId || b.taskId || b.name; seen.add(id);
    const pos = new THREE.Vector3(-1.32 + col * 0.88, 2.1 - row * 0.2, 0.09);
    let c = cards.get(id);
    if (!c) {
      const mat = new THREE.MeshStandardMaterial({ color: b.touchesAuthPayment ? 0xc4b5fd : 0xfff2b3, roughness: 0.6 });
      const face = new THREE.MeshBasicMaterial({ map: textTexture('#' + (b.taskId || '?') + ' ' + String(b.name || '').replace(/^\[PACX\]\s*#?\d*\s*/, ''), { w: 320, h: 96, size: 30, bg: b.touchesAuthPayment ? '#ddd3ff' : '#fff6cc', fg: '#1f2937', weight: 600 }), toneMapped: true });
      const m = new THREE.Mesh(G.card, [mat, mat, mat, mat, face, mat]); m.castShadow = true; m.position.copy(pos);
      m.userData.pick = { kind: 'card', id };
      anchor.add(m); c = { m, col, from: pos.clone(), to: pos.clone(), t: 1, b }; cards.set(id, c);
    }
    c.b = b;
    if (!c.to.equals(pos)) { c.from = c.m.position.clone(); c.to = pos; c.t = c.col === col ? 0.6 : 0; c.col = col; }
  });
  for (const [id, c] of cards) if (!seen.has(id)) { anchor.remove(c.m); cards.delete(id); }
}
function animateCards(dt) {
  for (const c of cards.values()) {
    if (c.t >= 1) continue;
    c.t = Math.min(1, c.t + dt * (REDUCED ? 10 : 0.6));
    const e = c.t < 0.5 ? 2 * c.t * c.t : 1 - Math.pow(-2 * c.t + 2, 2) / 2;
    c.m.position.lerpVectors(c.from, c.to, e);
    c.m.position.z = c.to.z + Math.sin(Math.PI * e) * 0.5; // lifts off the board while it travels
  }
}

/* ---- connections ---- */
function syncConnections(conns, posOf) {
  const seen = new Set();
  (conns || []).slice(0, 24).forEach((c) => {
    const a = posOf(c.sourceAgentId) || (c.fromPos && new THREE.Vector3(c.fromPos[0], 0, c.fromPos[2]));
    const b = posOf(c.targetAgentId) || (c.toPos && new THREE.Vector3(c.toPos[0], 0, c.toPos[2]));
    if (!a || !b) return;
    const key = c.id + '|' + a.x.toFixed(1) + a.z.toFixed(1) + b.x.toFixed(1) + b.z.toFixed(1);
    seen.add(key);
    if (connections.has(key)) return;
    const p0 = new THREE.Vector3(a.x, 1.5, a.z + 0.36), p2 = new THREE.Vector3(b.x, 1.5, b.z + 0.36);
    const mid = p0.clone().lerp(p2, 0.5); mid.y += 1.2 + p0.distanceTo(p2) * 0.18;
    const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
    const color = new THREE.Color(c.color || '#38bdf8');
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.025, 6, false), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: c.active ? 0.75 : 0.3, toneMapped: false }));
    const packet = new THREE.Mesh(G.packet, new THREE.MeshBasicMaterial({ color, toneMapped: false }));
    packet.visible = Boolean(c.active);
    const g = new THREE.Group(); g.add(tube, packet); connGroup.add(g);
    tube.userData.pick = { kind: 'conn', id: c.id };
    connections.set(key, { g, curve, packet, speed: 0.25 + hash(key) * 0.2, off: hash(key) });
  });
  for (const [k, c] of connections) if (!seen.has(k)) { disposeGroup(c.g); connGroup.remove(c.g); connections.delete(k); }
}

/* ---------------------------------------------------------------- data update */
function activeLayout(state) {
  const L = state && state.officeLayout; if (!L) return { rooms: [], workstations: [], connections: [] };
  return (L.topologies && L.topologies[topology]) || L;
}
function update(state) {
  lastState = state;
  if (!started) return;
  syncRegistry(state);
  const L = activeLayout(state);
  const agents = new Map<string, any>(((state.agentRegistry && state.agentRegistry.activeAgents) || []).map((a) => [a.id, a]));
  // which companion zones exist (only for bots that are really in the registry)
  const zoneList = ZONES.filter((z) => [...agents.values()].some((a) => a.type === 'COMPANION_BOT' && z.match(a)));
  const movedRooms = new Set();
  const wsList = (L.workstations || []).map((ws) => ({ ws, agent: agents.get(ws.agentId) || ws.agent })).filter((x) => x.agent);
  // rooms that only held companion bots are shown as zones instead
  (L.rooms || []).forEach((r) => { const inRoom = wsList.filter((x) => x.ws.roomId === r.id); if (inRoom.length && inRoom.every((x) => zoneOf(x.agent))) movedRooms.add(r.id); });
  const rooms = (L.rooms || []).filter((r) => !movedRooms.has(r.id));
  // bounds of the pipeline rooms, then zones on the right, pillars and meeting area in front
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  rooms.forEach((r) => { const [w, d] = r.size || [6, 4]; const [x, , z] = r.center || [0, 0, 0]; minX = Math.min(minX, x - w / 2); maxX = Math.max(maxX, x + w / 2); minZ = Math.min(minZ, z - d / 2); maxZ = Math.max(maxZ, z + d / 2); });
  if (!isFinite(minX)) { minX = -8; maxX = 8; minZ = -6; maxZ = 6; }
  const zoneOrigin = { x: maxX + 5.5, z: minZ + 4.4 };
  const wings = wingsOf(zoneList);
  const deepest = Math.max(1, ...wings.map((w) => w.zones.length));
  const zonesEnd = zoneOrigin.z + (deepest - 1) * ZONE_D + 4.8;
  const pillarOrigin = { x: zoneOrigin.x - 2.4, z: Math.max(maxZ, zonesEnd) + 2.4 };
  const meeting = [minX + 3.2, maxZ + 3.2];
  const nb = { minX: minX - 2.4, maxX: zoneOrigin.x + Math.max(0, wings.length - 1) * WING_W + 5.0, minZ: Math.min(minZ - 2.4, zoneOrigin.z - 6.8), maxZ: Math.max(maxZ + 6, pillarOrigin.z + 2) };
  const sig = topology + '|' + rooms.map((r) => r.id + (r.center || []).join(',') + (r.size || []).join(',')).join(';') + '|' + wings.map((w) => w.id + ':' + w.name + ':' + w.zones.map((z) => z.key + z.props + z.color + z.name).join(',')).join(';') + '|' + SITES.join(',');
  let zonePos = (update as any)._zonePos || {};
  if (sig !== layoutSig) {
    layoutSig = sig; bounds = nb;
    buildStatic(rooms, { meeting });
    zonePos = (update as any)._zonePos = buildZones(wings, zoneOrigin);
    buildPillars(pillarOrigin);
    fitOrtho();
    applyDayNight(window.PacxDayNight ? window.PacxDayNight.state() : null);
    if (!(update as any)._framed) { (update as any)._framed = true; setCamera('iso', true); }
    else if ((update as any)._wings !== wings.length) setCamera('iso', false); // a project was added or removed: show all wings
    (update as any)._wings = wings.length;
  }
  // reconcile workstations
  const seen = new Set();
  wsList.forEach(({ ws, agent }) => {
    seen.add(agent.id);
    let w = workstations.get(agent.id);
    if (!w) { w = buildWorkstation(agent); workstations.set(agent.id, w); wsGroup.add(w.root); w.fresh = true; }
    const z = zoneOf(agent);
    const p = z && zonePos[z.key] ? new THREE.Vector3(zonePos[z.key].x, 0, zonePos[z.key].z) : new THREE.Vector3(ws.pos[0], 0, ws.pos[2]);
    w.target.copy(p);
    w.root.rotation.y = z ? 0 : ws.rotY || 0;
    if (w.fresh) { w.root.position.copy(p); w.fresh = false; }
    updateWorkstation(w, agents.get(agent.id) || agent);
    w.sel.visible = selection.kind === 'agent' && selection.id === agent.id;
  });
  for (const [id, w] of workstations) if (!seen.has(id)) { disposeGroup(w.root); wsGroup.remove(w.root); workstations.delete(id); }
  syncConnections(L.connections || [], (id) => { const w = workstations.get(id); return w ? w.target : null; });
  updatePillars(state);
  syncCards(UI.hub(), state);
  renderSide();
  if (!running) renderOnce();
}

/* ---------------------------------------------------------------- selection + side panel */
function pick(e) {
  const r = canvas.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects([wsGroup, pillarGroup, boardGroup, zoneGroup, connGroup, staticGroup], true);
  const hit = hits.find((h) => h.object.userData.pick);
  if (!hit) return null;
  const p = hit.object.userData.pick; select(p.kind, p.id, false); return p;
}
function select(kind, id, focus) {
  selection = { kind, id };
  for (const [aid, w] of workstations) { const on = kind === 'agent' && aid === id; w.sel.visible = on; w.lbl.element.classList.toggle('is-sel', on); }
  if (focus && kind === 'agent') focusAgent(id, false);
  renderSide();
  if (!running) renderOnce();
}
function focusAgent(id, close) {
  const w = workstations.get(id); if (!w) return;
  if (view === '2d') { camTween = { kind: 'ortho', target: w.target.clone() }; return; }
  const t = w.target.clone(); t.y = 1;
  const off = camPersp.position.clone().sub(controls.target);
  const dist = close ? 3.2 : Math.max(9, Math.min(off.length(), 24));
  off.setLength(dist);
  camTween = { kind: 'persp', target: t, pos: t.clone().add(off) };
}
function setCamera(preset, instant?) {
  const cx = (bounds.minX + bounds.maxX) / 2, cz = (bounds.minZ + bounds.maxZ) / 2;
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  const t = new THREE.Vector3(cx, 0, cz);
  const dirs = { iso: [0.78, 0.82, 1], overview: [0.25, 1.9, 0.6], front: [0, 0.55, 1] };
  // far enough that the whole floor fits the narrower field of view (a new project wing widens the floor)
  const radius = Math.hypot(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) / 2;
  const vf = THREE.MathUtils.degToRad(camPersp.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * (camPersp.aspect || 1));
  const fit = (radius / Math.sin(Math.min(vf, hf) / 2)) * 0.95;
  const d = new THREE.Vector3(...(dirs[preset] || dirs.iso)).normalize().multiplyScalar(Math.max(span * (preset === 'front' ? 0.95 : 1.02) + 6, fit));
  if (view === '2d') { camTween = { kind: 'ortho', target: t, reset: true }; return; }
  if (instant || REDUCED) { controls.target.copy(t); camPersp.position.copy(t.clone().add(d)); controls.update(); camTween = null; }
  else camTween = { kind: 'persp', target: t, pos: t.clone().add(d) };
}
function renderSide() {
  const ins = document.getElementById('officeInspector'), ros = document.getElementById('officeRoster');
  const s = lastState; if (!s || !ins || !ros) return;
  const all = ((s.agentRegistry && s.agentRegistry.activeAgents) || []);
  let h = '';
  const pill = (st, l?) => '<span class="px-status ' + UI.statusClass(st) + '">' + esc(l || st || '-') + '</span>';
  if (selection.kind === 'agent') {
    const a = all.find((x) => x.id === selection.id);
    if (a) {
      const tid = a.currentTask ? String(a.currentTask).split(/[\s,]+/)[0].replace(/^#/, '') : '';
      const canTask = s.canAct && /^[0-9A-Za-z_-]+$/.test(tid) && a.type === 'SUBAGENT';
      h = '<div class="inspector" style="--ag:' + esc(a.color || '') + '"><h3><span>' + esc(a.shortName || a.name) + '</span>' + pill(agentCls(a.status) === 'is-skipped' ? 'IDLE' : a.status, a.status) + '</h3><div class="small muted">' + esc(a.role || '') + '</div><dl class="kv"><dt>Đang làm</dt><dd>' + esc(a.latestActivity || a.currentExecution || '-') + '</dd><dt>Task</dt><dd>' + esc(a.currentTask || '-') + '</dd><dt>AI</dt><dd>' + esc(a.ai || '-') + '</dd><dt>Thời lượng</dt><dd>' + esc(UI.dur(a.durationSec)) + '</dd><dt>Phòng</dt><dd>' + esc(a.deptName || a.deptId || '-') + '</dd>' + (a.errorInfo ? '<dt>Lỗi</dt><dd style="color:var(--px-fail)">' + esc(a.errorInfo) + '</dd>' : '') + '</dl><div class="chips"><button type="button" class="btn sm" data-o3d-focus="' + esc(a.id) + '">Đến bàn</button>' +
        (canTask ? '<button type="button" class="btn sm danger" data-act="' + esc(JSON.stringify({ action: 'abort', id: tid })) + '" data-confirm="Đóng ngang task #' + esc(tid) + '?">Đóng ngang #' + esc(tid) + '</button>' : '') + '</div></div>';
    }
  } else if (selection.kind === 'site') {
    const ss = UI.siteStatus(s)[selection.id] || {};
    const cells = ((s.reports && s.reports.authMatrix && s.reports.authMatrix.cells) || []).filter((c) => c.site === selection.id);
    h = '<div class="inspector"><h3><span>Site ' + esc(selection.id) + '</span>' + pill(ss.status || 'SKIPPED', ss.status || 'chưa có') + '</h3><div class="small muted">Cổng ' + esc(ss.gateway || '-') + ' · ' + esc(UI.fmt(ss.at)) + '</div>' + (cells.length ? '<div class="chips">' + cells.map((c) => pill(c.status, UI.flowLabel(c.flow) + (c.verified === false ? ' (chưa kiểm chứng)' : ''))).join('') + '</div>' : '') + '<a class="btn sm" href="#smoke">Mở Smoke / Hồi quy</a></div>';
  } else if (selection.kind === 'card') {
    const c = cards.get(selection.id);
    if (c) h = '<div class="inspector" style="--ag:#0284c7"><h3><span>#' + esc(c.b.taskId || '?') + '</span>' + pill('WAITING', c.b.list || '-') + '</h3><div>' + esc(c.b.name) + '</div><div class="small muted">' + (c.b.acCount != null ? c.b.acCount + ' AC · ' : '') + esc(c.b.branch || '') + '</div><a class="btn sm" href="#trello">Mở Trello</a></div>';
  } else if (selection.kind === 'room' || selection.kind === 'zone') {
    const L = activeLayout(s); const r = (L.rooms || []).find((x) => x.id === selection.id);
    const z = ZONES.find((x) => x.key === selection.id);
    const inRoom = r ? (L.workstations || []).filter((w) => w.roomId === r.id).map((w) => all.find((a) => a.id === w.agentId)).filter(Boolean) : all.filter((a) => z && z.match(a));
    h = '<div class="inspector" style="--ag:' + esc((r && r.color) || (z && z.color) || '') + '"><h3><span>' + esc(r ? r.name : z ? z.name : selection.id) + '</span></h3>' + (inRoom.length ? inRoom.map((a) => '<button type="button" class="rrow" data-o3d-sel="' + esc(a.id) + '"><span class="sw" style="background:' + esc(a.color || '#888') + '"></span><span class="nm">' + esc(a.shortName || a.name) + '</span>' + pill(a.status) + '</button>').join('') : '<div class="small muted">Khu này chưa có agent.</div>') + (z ? '<a class="btn sm" href="#' + (z.key === 'pacx-auth-bot' ? 'auth' : z.key === 'trello-claude-bot' ? 'trello' : 'bots') + '">Xem chi tiết</a>' : '') + '</div>';
  }
  if (!h) h = '<div class="inspector"><h3><span>Văn phòng 3D</span></h3><div class="small muted">Bấm vào một agent, một phòng, cột site hoặc thẻ Trello để xem chi tiết. Kéo để xoay, cuộn để phóng to, chuột phải để dịch. Nhấp đúp để đến bàn.</div></div>';
  if (ins.__h !== h) { ins.innerHTML = h; ins.__h = h; }
  const order = { PROCESSING: 0, WORKING: 1, DELEGATING: 2, BLOCKED: 3, FAILED: 4, WAITING: 5, DISCONNECTED: 6, COMPLETED: 7, IDLE: 8 };
  const list = all.slice().sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || String(a.shortName || a.name).localeCompare(String(b.shortName || b.name)));
  const rh = list.map((a) => '<button type="button" class="rrow' + (selection.kind === 'agent' && selection.id === a.id ? ' is-sel' : '') + '" data-o3d-sel="' + esc(a.id) + '"><span class="sw" style="background:' + esc(a.color || '#888') + '"></span><span class="nm" title="' + esc(a.latestActivity || a.role || '') + '">' + esc(a.shortName || a.name) + '</span>' + pill(agentCls(a.status) === 'is-skipped' ? 'IDLE' : a.status, a.status) + '</button>').join('');
  if (ros.__h !== rh) { ros.innerHTML = rh; ros.__h = rh; }
}
document.addEventListener('click', (e) => {
  const s = e.target.closest && e.target.closest('[data-o3d-sel]');
  if (s) { select('agent', s.getAttribute('data-o3d-sel'), true); return; }
  const f = e.target.closest && e.target.closest('[data-o3d-focus]');
  if (f) { focusAgent(f.getAttribute('data-o3d-focus'), true); }
});

/* ---------------------------------------------------------------- loop */
function disposeGroup(g) {
  if (!g) return;
  g.traverse((o) => {
    if (o.isCSS2DObject && o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
    if (o.isMesh || o.isInstancedMesh) {
      if (o.geometry && !SHARED.has(o.geometry) && !Object.values(G).includes(o.geometry)) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => { if (m && !SHARED.has(m) && !Object.values(M).flat().includes(m)) m.dispose(); });
    }
  });
  while (g.children.length) g.remove(g.children[0]);
}
let frame = 0;
/**
 * Keeps the 3D labels readable: every few frames the visible labels are placed by priority (selected > site > failed /
 * blocked / working / waiting agent > zone > room > idle agent); a label that would overlap one already placed, or whose
 * centre is outside the stage, is hidden until there is room again. Hovering a label always shows it.
 */
function declutter() {
  if (!labelRenderer) return;
  const box = stage.getBoundingClientRect();
  const els = [...labelRenderer.domElement.querySelectorAll('.lbl3d')];
  const items = [];
  for (const el of els) {
    if (el.style.display === 'none' || el.offsetParent === null && !el.classList.contains('is-sel')) { el.classList.remove('is-clash'); continue; }
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const prio = el.classList.contains('is-sel') || el.matches(':hover') ? 999 : Number(el.dataset.prio || 30);
    items.push({ el, r, prio });
  }
  items.sort((a, b) => b.prio - a.prio);
  const placed = [];
  const PAD = 3;
  for (const it of items) {
    const { r } = it; const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    const outside = cx < box.left || cx > box.right || cy < box.top || cy > box.bottom;
    const clash = !outside && it.prio < 999 && placed.some((p) => r.left < p.right + PAD && r.right > p.left - PAD && r.top < p.bottom + PAD && r.bottom > p.top - PAD);
    const hide = outside || clash;
    it.el.classList.toggle('is-clash', hide);
    if (!hide) placed.push(r);
  }
}
function renderOnce() {
  if (!renderer) return;
  renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  declutter();
}
function loop() {
  if (!running) return;
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, clock.getDelta()); const t = clock.elapsedTime;
  for (const w of workstations.values()) animateWorkstation(w, t, dt);
  animated.forEach((fn) => fn(t, dt));
  animateCards(dt);
  for (const c of connections.values()) { if (c.packet.visible) c.packet.position.copy(c.curve.getPoint(((t * c.speed + c.off) % 1))); }
  if (camTween) {
    const k = Math.min(1, dt * 4);
    if (camTween.kind === 'persp') {
      controls.target.lerp(camTween.target, k); camPersp.position.lerp(camTween.pos, k);
      if (camPersp.position.distanceTo(camTween.pos) < 0.05) camTween = null;
    } else {
      controlsOrtho.target.lerp(camTween.target, k);
      camOrtho.position.set(controlsOrtho.target.x, 90, controlsOrtho.target.z + 0.001);
      if (camTween.reset) { camOrtho.zoom = lerp(camOrtho.zoom, 1, k); camOrtho.updateProjectionMatrix(); }
      if (controlsOrtho.target.distanceTo(camTween.target) < 0.05) camTween = null;
    }
  }
  (view === '2d' ? controlsOrtho : controls).update();
  renderer.shadowMap.autoUpdate = false;
  if (frame++ % 3 === 0) renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  if (frame % 6 === 0) declutter();
}
function updateRunning() {
  const should = started && sectionOn && !document.hidden;
  if (should && !running) { running = true; clock.getDelta(); loop(); }
  else if (!should) running = false;
}

/* ---------------------------------------------------------------- toolbar */
function setView(v) {
  if (!started) return;
  view = v === '2d' ? '2d' : '3d';
  camera = view === '2d' ? camOrtho : camPersp;
  controls.enabled = view === '3d'; controlsOrtho.enabled = view === '2d';
  if (view === '2d') { fitOrtho(); controlsOrtho.target.set((bounds.minX + bounds.maxX) / 2, 0, (bounds.minZ + bounds.maxZ) / 2); camOrtho.position.set(controlsOrtho.target.x, 90, controlsOrtho.target.z + 0.001); camOrtho.zoom = 1; camOrtho.updateProjectionMatrix(); camOrtho.lookAt(controlsOrtho.target); }
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === view)));
  if (!running) renderOnce();
}
function toggleFull() {
  stage.classList.toggle('is-full');
  const b = document.getElementById('btnFullscreen'); if (b) b.setAttribute('aria-pressed', String(stage.classList.contains('is-full')));
  setTimeout(resize, 30);
}
function wireToolbar() {
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.getAttribute('data-view'))));
  document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-cam]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    setCamera(b.getAttribute('data-cam'));
  }));
  const sel = document.getElementById('selTopology');
  if (sel) sel.addEventListener('change', () => { topology = sel.value; layoutSig = ''; if (lastState) update(lastState); setCamera('iso'); });
  const lb = document.getElementById('btnLabels');
  // default: only agents that need attention (working, waiting, blocked, failed) carry a label; the button shows every agent
  if (lb) lb.addEventListener('click', () => { labelsOn = !labelsOn; lb.setAttribute('aria-pressed', String(labelsOn)); stage.classList.toggle('labels-all', labelsOn); });
  const fb = document.getElementById('btnFullscreen'); if (fb) fb.addEventListener('click', toggleFull);
}

/* ---------------------------------------------------------------- boot */
function onSection(sec) {
  sectionOn = sec === 'office';
  if (sectionOn && !started) {
    if (init()) { wireToolbar(); const s = UI.state(); if (s) update(s); }
  }
  if (sectionOn && started) setTimeout(resize, 0);
  updateRunning();
}
window.addEventListener('pacx:section', (e) => onSection(e.detail));
window.addEventListener('pacx:state', (e) => { lastState = e.detail; if (started) update(e.detail); });
window.addEventListener('pacx:hub', (e) => { if (started) { syncCards(e.detail, lastState); if (!running) renderOnce(); } });
window.__office3D = {
  focusAgent: (id, close) => { select('agent', id, false); focusAgent(id, close); },
  setCameraPreset: (p) => setCamera(p), setView, update: (s) => update(s), isRunning: () => running,
};
if ((location.hash || '').replace('#', '') === 'office') onSection('office');
