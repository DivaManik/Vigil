// Vigil landing page mockup. One real-time 3D place: a concrete ledge where a robot looks after loans.
// The edge of the sunlight on the wall is the share price. Nothing here talks to a wallet or a chain.
import * as THREE from "three";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { TTFLoader } from "three/examples/jsm/loaders/TTFLoader.js";
import { Font } from "three/examples/jsm/loaders/FontLoader.js";
import { TextGeometry } from "three/examples/jsm/geometries/TextGeometry.js";
import { makeMaterials, softSun, leafTexture, SUNU } from "./materials.js";
import { makeScale, makeWeight, makeBar, makeBox, makeTin, ARM, HANG, PIVOT } from "./props.js";
import { makeRobot } from "./robot.js";

const file = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url); return r.arrayBuffer(); };

/** Builds the robot's ledge on the canvas #world and runs it. Call once; it throws where there is no WebGL. */
export async function startWorld({ onStep }) {
if (!document.createElement("canvas").getContext("webgl2")) throw new Error("no WebGL");
const [hdr, ttf, glb] = await Promise.all(["/landing/studio.hdr", "/landing/wall.ttf", "/landing/robot.glb"].map(file));
const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * t * (t * (t * 6 - 15) + 10); };
const keys = (k, x) => { let i = 0; while (i < k.length - 2 && x > k[i + 1][0]) i++; const [a, u] = k[i], [b, v] = k[i + 1], t = smooth(a, b, x); return Array.isArray(u) ? u.map((q, j) => lerp(q, v[j], t)) : lerp(u, v, t); };
const calm = matchMedia("(prefers-reduced-motion: reduce)"), touch = matchMedia("(pointer: coarse)").matches;
const small = () => innerWidth / innerHeight < .85;

let mobile = null;
// ---------- places ----------
const A = 0, B = 18, C = 36, D = 54, WALL = -2.2, FRONT = 2, ROBOT = -2.75, TIN = -4.55;
const SUN = new THREE.Vector3(-.5, .68, .53).normalize();
// the price as height on the wall, along the ledge
const PRICE = [[-40, 13], [-9, 12], [-3, 7.2], [0, 6.4], [3, 6.2], [5, 5.0], [7.5, 5.3], [10, 5.9], [12, 6.7], [14, 7.0], [16, 7.7], [18, 7.9], [21, 7.6], [23, 6.9], [25, 6.8], [26, 6.5], [29, 6.1], [31, 5.3], [32.6, 2.6], [33.6, 2.9], [35.5, 1.05], [38, 1.5], [41, .9], [46, 1.3], [54, 1.1], [80, 1.1]];
const wiggle = (x) => (Math.sin(x * 2.3) * .5 + Math.sin(x * 5.1 + 1) * .3 + Math.sin(x * 11.7 + 2) * .2) * .16;
const priceY = (x) => { let i = 0; while (i < PRICE.length - 2 && x > PRICE[i + 1][0]) i++; const [a, u] = PRICE[i], [b, v] = PRICE[i + 1]; return lerp(u, v, clamp((x - a) / (b - a))) + (x > -2 && x < 50 ? wiggle(x) : 0) + (mobile ? 3.6 * (1 - clamp((x - 1) / 4)) : 0); };
const DOLLARS = [[A, 400], [5, 392], [10, 431], [14, 455], [B, 480], [23, 441], [28, 352], [32, 291], [C, 260], [D, 260]];

softSun(touch ? 5 : 9);
const renderer = new THREE.WebGLRenderer({ canvas: $("#world"), antialias: true, powerPreference: "high-performance", stencil: false });
// A canvas whose context was taken away can be black: the page then reads as it does without 3D, on its own
// plain background, until it is loaded again.
let gone = false;
$("#world").addEventListener("webglcontextlost", () => { gone = true; document.body.classList.add("ready", "still"); delete document.body.dataset.tone; });
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.BasicShadowMap; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1;
const TOP = Math.min(devicePixelRatio, 1.6); let dpr = Math.min(TOP, 1.25);
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(24, 1, 1, 160), FOV = Math.tan(12 * Math.PI / 180);
scene.fog = new THREE.Fog("#c4c1ba", 30, 75); scene.background = scene.fog.color;
const M = makeMaterials();

// ---------- light ----------
const pm = new THREE.PMREMGenerator(renderer), hd = new RGBELoader().parse(hdr);
const eq = new THREE.DataTexture(hd.data, hd.width, hd.height, THREE.RGBAFormat, hd.type); eq.mapping = THREE.EquirectangularReflectionMapping; eq.minFilter = eq.magFilter = THREE.LinearFilter; eq.flipY = true; eq.needsUpdate = true;
scene.environment = pm.fromEquirectangular(eq).texture; scene.environmentRotation.y = 2.2;
const sun = new THREE.DirectionalLight("#fff0dc", 3.4), SW = 28; sun.castShadow = true; sun.shadow.mapSize.setScalar(2048);
Object.assign(sun.shadow.camera, { left: -SW / 2, right: SW / 2, top: SW / 2, bottom: -SW / 2, near: 1, far: 56 }); sun.shadow.normalBias = .06; sun.shadow.bias = -.0016; scene.add(sun, sun.target);
const sky = new THREE.HemisphereLight("#dfe8f2", "#a89f94", .5); scene.add(sky);
const lamp = new THREE.PointLight("#ffab4a", 0, 16, 1.7); scene.add(lamp);

// ---------- set ----------
const hash = (x) => { const s = Math.sin(x * 127.1) * 43758.5453; return s - Math.floor(s); }, n1 = (x) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return lerp(hash(i), hash(i + 1), u); };
const solid = (g, m, cast = true) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; return o; };
const wallG = new THREE.PlaneGeometry(150, 140); { const p = wallG.attributes.position, uv = wallG.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 9.5, p.getY(i) / 9.5); }
const wall = solid(wallG, M.concrete, false); wall.position.set(20, -45, WALL); scene.add(wall);
function ledgeGeometry(x0, x1, depth = FRONT, thick = 1.6) { // cast concrete slab with a worn, chipped front edge
  const prof = [[WALL, 0], [-1, 0], [0, 0], [1, 0], [depth - .4, 0], [depth - .22, 0], [depth - .12, 0], [depth - .06, -.004], [depth - .02, -.02], [depth, -.06], [depth, -.12], [depth, -.22], [depth, -.45], [depth, -thick + .05], [depth - .05, -thick], [WALL, -thick]];
  const step = .05, nx = Math.round((x1 - x0) / step), pos = [], uv = [], idx = [], m = prof.length; let acc = [0]; for (let j = 1; j < m; j++) acc.push(acc[j - 1] + Math.hypot(prof[j][0] - prof[j - 1][0], prof[j][1] - prof[j - 1][1]));
  for (let i = 0; i <= nx; i++) { const x = x0 + i * step, wear = Math.pow(clamp((n1(x * 1.3 + 7) - .5) * 2.4), 2) * .13 * (.35 + .65 * n1(x * 9)) + n1(x * 14) * .012;
    prof.forEach(([z, y], j) => { const near = j >= 4 && j <= 12 ? [0, 0, 0, 0, .25, .75, 1, .9, .55, .3, .1, 0, 0][j] : 0, r = near * wear * (1 + .5 * (hash(i * 3.1 + j * 17) - .5)); pos.push(x, y - r * (j < 10 ? .9 : .3), z - r); uv.push(x / 7.5, acc[j] / 7.5); }); }
  for (let i = 0; i < nx; i++) for (let j = 0; j < m - 1; j++) { const a = i * m + j, b = a + m; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
const slabs = [[-30, 84, 1.6], [D - 24, D + 24, 1.6], [-14, 66, 6.4], [D - 9, D + 9, 9]].map(([a, b, h]) => { const o = solid(ledgeGeometry(a, b, FRONT, h), M.concrete); scene.add(o); return o; }); // the last two are for phones, where the text sits on the slab's face
const slabMode = () => { slabs[0].visible = slabs[1].visible = !mobile; slabs[2].visible = slabs[3].visible = mobile; };

// the lower edge of the shade on the wall is the price chart; a branch outside the window moves in the wind
function chart() { const N = 1350, d = new Uint16Array(N * 4); for (let i = 0; i < N; i++) d[i * 4] = THREE.DataUtils.toHalfFloat(priceY(-45 + (i + .5) / N * 135)); const t = new THREE.DataTexture(d, N, 1, THREE.RGBAFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; SUNU.uPrice.value?.dispose(); SUNU.uPrice.value = t; }
SUNU.uLeaf.value = leafTexture(); SUNU.uSunDir.value.copy(SUN);

// ---------- loans on the ledge ----------
const stations = [];
function station(x, kind) {
  const s = makeScale(M), box = makeBox(M), g = s.g; g.position.x = x; scene.add(g); s.pans[0].load.add(box.g); box.g.position.y = .0;
  const w1 = makeWeight(M, 1.12), w2 = makeWeight(M, .86); w1.position.set(-.17, 0, .02); w2.position.set(.2, 0, .1); s.pans[1].load.add(w1, w2);
  const st = Object.assign(s, { x, kind, box, lid: kind === "A" ? -1.9 : 0, lidV: 0, lidTo: kind === "A" ? -1.9 : 0, bars: [], seed: x * 1.7 }); stations.push(st); return st;
}
const sA = station(A, "A"), sB = station(B, "B"), sC = station(C, "C"), sD = station(D, "D");
for (const x of [5.4, 10.8, 23.4, 41.4, 46.8]) station(x, "");
for (let i = 0; i < 3; i++) { const b = makeBar(M); b.position.set(-.0, .05 + (i === 2 ? .115 : 0), i === 1 ? .11 : i === 0 ? -.11 : 0); b.scale.setScalar(.92); sA.box.g.add(b); }
const tins = { B: makeTin(M), C: makeTin(M) }; tins.B.position.set(B + TIN, 0, .35); tins.C.position.set(C + TIN, 0, .35); scene.add(tins.B, tins.C);
const TINV = { B: { r: 0, v: 0 }, C: { r: 0, v: 0 } };
for (const s of [sB, sC]) for (let i = 0; i < 2; i++) { const b = makeBar(M); scene.add(b); s.bars.push({ m: b, at: s === sB ? "pan" : "tin", k: 0, from: new THREE.Vector3(), i }); }
const panSlot = (s, i, o) => s.box.g.localToWorld(o.set(i ? .19 : -.19, s.box.top, 0)), tinSlot = (s, i, o) => o.set(s.x + TIN + (i ? .03 : -.03), .05 + i * .12, .35 + (i ? .04 : -.05));

// ---------- words on the wall: solid letters, so they catch light and drop shadows ----------
const font = new Font(new TTFLoader().parse(ttf)), GEO = new Map(), words = {};
const letterG = (ch, size) => { const k = ch + size.toFixed(2); if (!GEO.has(k)) GEO.set(k, new TextGeometry(ch, { font, size, depth: .07, curveSegments: 6, bevelEnabled: true, bevelThickness: .008, bevelSize: .006, bevelSegments: 1 })); return GEO.get(k); };
const adv = (ch, size) => (font.data.glyphs[ch] || font.data.glyphs.a).ha * size / font.data.resolution;
const INK = M.ink, CREAM = new THREE.MeshStandardMaterial({ color: "#efe6d2", roughness: .75, emissive: "#ffcf93", emissiveIntensity: .035 });
function lay(id, lines, { x, y, size, lead = 1.0, mat = INK, z = WALL + .012, follow }) {
  if (words[id]) for (const l of words[id].letters) scene.remove(l.m); const letters = []; let row = 0;
  for (const line of lines) { let cx = x; for (const ch of line) { if (ch !== " ") { const m = solid(letterG(ch, size), mat); const w = adv(ch, size), hy = follow ? follow(cx + w / 2, row) : y - row * size * lead * 1.12; m.position.set(cx, hy, z); scene.add(m); letters.push({ m, x: cx, y: hy, w, row, ch, i: letters.length, o: 0, v: 0, r: 0, rv: 0, k: 0 }); } cx += adv(ch, size) * .985; } row++; }
  return (words[id] = { letters, size });
}
const width = (s, size) => [...s].reduce((a, c) => a + adv(c, size) * .985, 0);
let laidFor = 0; const ray = new THREE.Raycaster();
// where a screen point (0..1) of a resting camera view lands on the wall
function onWall(k, sx, sy) { const [cx, cy, h, yaw] = k, d = h / 2 / FOV, c = new THREE.PerspectiveCamera(24, aspect, 1, 200); c.position.set(cx + Math.sin(yaw) * d * Math.cos(.05), cy + Math.sin(.05) * d, Math.cos(yaw) * d * Math.cos(.05)); c.lookAt(cx, cy, 0); c.updateMatrixWorld(); ray.setFromCamera(new THREE.Vector2(sx * 2 - 1, 1 - sy * 2), c); return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -WALL), new THREE.Vector3()); }
function layWords() {
  mobile = small(); laidFor = aspect; chart(); const K = mobile ? tall : wide, h0 = K[0][1], d0 = K.at(-1)[1], edge = clamp(innerWidth * .042, 17, 64) / innerWidth;
  const hero = mobile ? ["Borrow against", "your shares.", "A robot watches", "the loan."] : ["Borrow against", "your shares. A robot", "watches the loan."];
  if (mobile) { const a = onWall(h0, edge, .23), b = onWall(h0, 1 - edge * 1.6, .23), s = (b.x - a.x) / width("A robot watches", 1); lay("hero", hero, { x: a.x, y: a.y, size: s, lead: 1.13 }); }
  else { const a = onWall(h0, edge, .27), b = onWall(h0, .545, .27), s = (b.x - a.x) / width("your shares. A robot", 1); lay("hero", hero, { x: a.x, y: a.y, size: s }); }
  if (mobile) lay("rises", ["The price", "rises"], { x: B - 4.35, size: 1.12, follow: (x, q) => 5.55 - q * 1.35 + (x - B + 4.35) * .13 });
  else lay("rises", ["The price rises"], { x: 7.7, size: 1.12, follow: (x) => priceY(x) - wiggle(x) - 1.26 });
  const fx = mobile ? C - 4.35 : 26.3, fy = (x, q) => (mobile ? 5.3 : 5.0) - q * 1.3 - (x - fx) * .15, fo = { x: fx, size: mobile ? 1.03 : 1.04, mat: mobile ? CREAM : INK }; lay("falls", ["The price"], { ...fo, follow: (x) => fy(x, 0) }); lay("drop", ["falls"], { ...fo, size: mobile ? 1.05 : 1.16, follow: (x) => fy(x, 1) });
  const nl = mobile ? ["It watches", "without seeing"] : ["It watches", "without seeing"], na = onWall(d0, mobile ? edge : .6, mobile ? .2 : .27), nb = onWall(d0, mobile ? 1 - edge * 1.6 : 1 - edge, .27); lay("night", nl, { x: na.x, y: na.y, size: (nb.x - na.x) / width("without seeing", 1), mat: CREAM });
}

// ---------- camera path: down to the ledge, along it, then down the wall ----------
const T = { hero: .075, a0: .17, lock: .205, a1: .27, b0: .43, b1: .54, c0: .70, c1: .80, d0: .925 };
// centre x, centre y, visible height, turn
const wide = [[0, [-4.9, 3.55, 9.4, -.2]], [T.hero, [-4.7, 3.4, 9.2, -.2]], [T.a0, [-2.45, 1.75, 5.7, -.1]], [T.a1, [-2.2, 1.8, 5.8, -.07]], [.335, [7.2, 3.45, 9.9, -.06]], [T.b0, [B - 3.6, 3.5, 9.9, -.05]], [T.b1, [B - 3.2, 3.35, 9.5, 0]], [.625, [25.4, 3.3, 9.5, .02]], [T.c0, [C - 3.6, 2.6, 8.2, .03]], [T.c1, [C - 3.4, 2.5, 7.9, .05]], [T.d0, [D + .6, 2.35, 7.6, 0]], [1, [D + .6, 2.35, 7.6, 0]]];
const tall = [[0, [-1.25, 3.05, 13.6, -.1]], [T.hero, [-1.25, 2.95, 13.4, -.1]], [T.a0, [-1.0, .35, 11.8, -.08]], [T.a1, [-1.0, .4, 11.6, -.06]], [T.b0, [B - 1.75, 2.2, 14.6, -.03]], [T.b1, [B - 1.6, 2.1, 14.4, 0]], [T.c0, [C - 1.75, .7, 13.4, .03]], [T.c1, [C - 1.6, .7, 13.2, .04]], [T.d0, [D - 1.25, 1.9, 14, 0]], [1, [D - 1.25, 1.9, 14, 0]]];
const walk = [[0, A], [T.a1, A], [T.b0 - .015, B], [T.b1, B], [T.c0 - .015, C], [T.c1, C], [T.d0 - .015, D], [1, D]];

// ---------- page ----------
const story = $(".story"), chapters = $$(".chapter"), spots = $$("[data-spot]"), pointer = { x: 0, y: 0, sx: 0, sy: 0, v: 0 };
addEventListener("pointermove", (e) => { const x = e.clientX / innerWidth * 2 - 1, y = 1 - e.clientY / innerHeight * 2; pointer.v = Math.min(1, pointer.v + Math.hypot(x - pointer.x, y - pointer.y)); pointer.x = x; pointer.y = y; }, { passive: true });
let W = 1, H = 1, E = 1, uWall = 1, camEnd = 2.35, floorY = -60, aspect = 1; const props = {};
{ // two small shelves for "who can see what"
  const mk = (open) => { const g = new THREE.Group(), slab = solid(new THREE.BoxGeometry(2.9, .32, 1.7), M.concrete); { const uv = slab.geometry.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * .4 + (open ? .3 : 0), uv.getY(i) * .1); } slab.position.set(0, -.16, 0); const box = makeBox(M); box.g.scale.setScalar(1.75); box.g.rotation.y = open ? -.32 : .32; g.add(slab, box.g);
    if (open) { for (let i = 0; i < 3; i++) { const b = makeBar(M); b.position.set(0, .33 + (i === 2 ? .115 : 0), i === 1 ? .11 : i === 0 ? -.11 : 0); b.scale.setScalar(1.05); box.g.add(b); } }
    scene.add(g); return { g, box, k: 0, open }; };
  props.shut = mk(false); props.open = mk(true); }
const spotA = new THREE.SpotLight("#ffe6ca", 0, 18, .8, 1, 1.3), spotB = spotA.clone(); scene.add(spotA, spotA.target, spotB, spotB.target);

function resize() {
  W = innerWidth; H = innerHeight; aspect = W / H; renderer.setPixelRatio(dpr); renderer.setSize(W, H, false); cam.aspect = aspect; cam.updateProjectionMatrix();
  if (mobile !== small() || Math.abs(aspect / laidFor - 1) > .01) layWords();
  const last = (mobile ? tall : wide).at(-1)[1]; camEnd = last[1]; E = story.offsetHeight - H; const dist = last[2] / 2 / FOV; uWall = 2 * FOV * (dist - WALL) / H;
  for (const el of spots) { const r = el.getBoundingClientRect(), mid = r.top + scrollY + r.height / 2, p = props[el.dataset.spot]; if (p) { const u = 2 * FOV * dist / H; p.g.position.set(last[0] + (r.left + r.width / 2 - W / 2) * u * 1.02, camEnd - (mid - H / 2 - E) * uWall - .55, WALL + .85); p.g.scale.setScalar(Math.min(1, r.width * u / 3.1)); } }
  const max = document.documentElement.scrollHeight - H; floorY = camEnd - (max - E) * uWall - last[2] * (mobile ? .20 : .27); slabs[1].position.y = slabs[3].position.y = floorY; slabMode(); if (M.concrete.userData.floor) M.concrete.userData.floor.value = floorY; props.last = last;
  // Resizing empties the canvas; with reduced motion nothing else would draw it again.
  if (!gone && document.body.classList.contains("ready")) renderer.render(scene, cam);
}

// ---------- robot's jobs: they run on the clock, not on the scroll ----------
const job = { at: "", t: 0 }, v3 = new THREE.Vector3(), v4 = new THREE.Vector3(), tossed = { v: 0 };
function act(R, s, dt) { // returns what the robot wants while standing at a loan
  const w = { yaw: .3, happy: 0, lookX: .35 }, t = job.t;
  if (s === sA) { const locked = s.lidTo === 0; w.yaw = locked ? .5 : .36; w.reach = smooth(.0, .3, s.lidT || 0) * (1 - smooth(.7, 1.3, s.lidT || 0)); w.happy = locked && s.lidT > .5 && s.lidT < 3.2 ? 1 : 0; w.bounce = locked ? smooth(.6, .9, s.lidT) * (1 - smooth(1.8, 2.3, s.lidT)) : 0; w.lookY = -.25; if (!locked) { w.lookX = .6; w.lookY = -.45; } return w; }
  if (s === sB || s === sC) {
    const rise = s === sB, L = 2.3, i = Math.floor((t - .55) / L), q = (t - .55) - i * L, going = t > .55 && i < 2, a = rise ? 1.15 : -.95, b = rise ? -.85 : 1.1;
    if (!rise) { w.worry = 1 - smooth(4.4, 5.2, t); w.wide = 1 - smooth(.6, 1.6, t); w.mouth = .9 * (1 - smooth(.7, 1.3, t)); } else { w.happy = t < .55 || t > 5.2 ? 1 : 0; w.mouth = .8; }
    if (going) { const it = s.bars[i]; w.yaw = q < .85 ? a : b; w.reach = smooth(.1, .45, q) * (1 - smooth(1.75, 2.1, q)); w.up = smooth(1.05, 1.3, q) * (1 - smooth(1.5, 1.8, q)) * .5; w.happy = 0; w.mouth = rise ? .5 : 0; w.lookX = 0; w.lookY = -.2;
      if (q > .42 && it.at === (rise ? "pan" : "tin")) { it.m.getWorldPosition(it.from); it.at = "grab"; it.k = 0; if (rise) s.w += .5; }
      if (q > 1.38 && it.at === "grab") { it.from.copy(it.m.position); it.at = "fly"; it.k = 0; } }
    else if (t > 5.1) { w.bounce = 1 - smooth(6.4, 7.2, t); const c = (t - 7.2) % 6.5; w.happy = t < 8 || c > 4.8 ? 1 : 0; w.mouth = t < 8 || c > 4.8 ? .75 : 0; w.bounce = Math.max(w.bounce, t > 8 && c > 5 ? .6 : 0); w.yaw = c > 1.5 && c < 3.6 ? .85 : .25; w.lookX = c < 3.6 ? .3 : 0; }
    return w;
  }
  if (s === sD) return { sit: 1, z: 1.62, y: 0, yaw: .1, happy: (t % 9) > 6.2 ? 0 : 1, lookX: (t % 9) > 6.2 ? .5 : 0, lookY: -.05 };
  return w;
}
function bars(R, dt) {
  for (const s of [sB, sC]) { const rise = s === sB, goal = rise ? "tin" : "pan";
    for (const b of s.bars) {
      if (b.at === "pan") { panSlot(s, b.i, b.m.position); b.m.quaternion.setFromEuler(new THREE.Euler(0, .5 * b.i - .2, -s.th * .3)); }
      else if (b.at === "tin") { tinSlot(s, b.i, b.m.position); b.m.quaternion.setFromEuler(new THREE.Euler(.05, b.i * .9 + .3, .06)); }
      else if (b.at === "grab") { b.k = Math.min(1, b.k + dt / .3); R.hand(v3); b.m.position.lerpVectors(b.from, v3, smooth(0, 1, b.k)); b.m.rotation.set(0, R.S.yaw, 0); }
      else { b.k += dt / .52; const e = clamp(b.k); (goal === "tin" ? tinSlot : panSlot)(s, b.i, v4); b.m.position.lerpVectors(b.from, v4, e); b.m.position.y += 1.15 * 4 * e * (1 - e) * .55; b.m.rotation.set(e * 6.283, R.S.yaw * (1 - e), 0);
        if (e >= 1) { b.at = goal; if (goal === "tin") TINV.B.v = 1.5; else { s.w += .9; } } }
    }
    const n = s.bars.filter((b) => b.at === "pan").length; s.target = rise ? .05 + n * .085 : -.21 + n * .1;
  }
  for (const k of ["B", "C"]) { const q = TINV[k]; q.v += (-260 * q.r - 9 * q.v) * dt; q.r += q.v * dt; tins[k].rotation.z = q.r * .4; }
}
function resetJobs(rx) { if (Math.abs(rx - B - ROBOT) > 13) sB.bars.forEach((b) => (b.at = "pan")); if (Math.abs(rx - C - ROBOT) > 13) sC.bars.forEach((b) => (b.at = "tin")); }

// ---------- one frame ----------
let R, ps = 0, vs = 0, last = performance.now(), clock = 0, atEnd = false, slow = 0, fast = 0, cap = 9, dawn = 0; const shut = { current: -1 };
function simulate(dt, p, past) {
  clock += dt; const t = clock, S = R.S; pointer.sx += (pointer.x - pointer.sx) * (1 - Math.exp(-5 * dt)); pointer.sy += (pointer.y - pointer.sy) * (1 - Math.exp(-5 * dt)); pointer.v *= Math.exp(-3 * dt);
  // robot
  const nearEnd = floorY + 9 > camY(past) && past > H * .4;
  if (nearEnd !== atEnd) { atEnd = nearEnd; S.x = atEnd ? endX() : D + ROBOT; S.vx = 0; S.sit = atEnd ? 0 : 1; S.z = atEnd ? .3 : 1.62; job.at = ""; }
  let want; if (atEnd) { const c = clock % 7; want = { x: endX(), y: floorY, yaw: mobile ? .1 : .28, wave: c < 4.6 ? 1 : 0, happy: c < 4.6 ? 1 : 0, mouth: .8, bounce: c > 4.4 && c < 5.4 ? .7 : 0, z: .4 }; }
  else { const goal = keys(walk, p), home = [sA, sB, sC, sD].find((s) => Math.abs(goal - s.x) < .06); want = { x: goal + ROBOT, away: Math.abs(goal + ROBOT - S.x) > .35 || !home, yaw: 1.1, happy: S.walk > .5 && goal < 19 ? 1 : 0, mouth: goal < 19 ? .7 : .3, worry: goal > 22 && goal < 35.8 ? smooth(22, 30, goal) : 0, wide: goal > 24 && goal < 35.8 ? 1 : 0 };
    if (home && Math.abs(S.x - want.x) < .5) { if (job.at !== home.kind) { job.at = home.kind; job.t = 0; } job.t += dt; Object.assign(want, act(R, home, dt)); } else { job.at = ""; } }
  want.lookX = (want.lookX || 0) * .7 + pointer.sx * .55; want.lookY = (want.lookY || 0) * .7 + pointer.sy * .5; want.y = want.y || 0; R.step(t, dt, want); resetJobs(S.x); bars(R, dt);
  // lid of the first box
  const lock = p > T.lock; if (lock && sA.lidTo !== 0) { sA.lidTo = 0; sA.lidT = 0; } if (!lock && sA.lidTo === 0) { sA.lidTo = -1.9; sA.lidT = 0; } sA.lidT = (sA.lidT || 0) + dt; if (sA.lidT > .3) { sA.lidV += (-70 * (sA.lid - sA.lidTo) - 9 * sA.lidV) * dt; sA.lid += sA.lidV * dt; if (sA.lid > 0) { sA.lid = 0; if (sA.lidV > 1) sA.w += .35; sA.lidV *= -.28; } }
  // scales: real pendulums, never quite still
  for (const s of stations) {
    const vis = Math.abs(s.x - view.cx) < Math.max(15, view.h * aspect * .5 + 12) && view.cy > -14; s.g.visible = vis; if (!vis) continue;
    if (!s.kind) s.target = clamp((priceY(s.x) - 6.7) * .055, -.2, .14); if (s === sD || s === sA) s.target = 0;
    const push = Math.sin(t * .83 + s.seed) * .05 + Math.sin(t * 1.37 + s.seed * 2.1) * .035 + pointer.v * .5 * Math.exp(-(((view.cx + pointer.sx * view.h * aspect / 2 - s.x) / 2.2) ** 2)) * Math.sin(t * 5);
    s.w += (-7.5 * (s.th - s.target) - .75 * s.w + push) * dt; s.th = clamp(s.th + s.w * dt, -.34, .34); s.beam.rotation.z = s.th; // positive: left pan down
    for (const q of s.pans) { const cx = Math.cos(s.th) * ARM * q.sx, cy = Math.sin(s.th) * ARM * q.sx; q.w += (-5.7 * q.phi - .55 * q.w + s.w * .9 * q.sx * .4 + push * .5) * dt; q.phi += q.w * dt; q.pan.position.set(cx + Math.sin(s.th) * .055, PIVOT + cy - .055, 0); q.pan.rotation.set(q.phi * .5, Math.sin(t * .31 + s.seed) * .06, q.phi); }
    s.box.lid.rotation.x = s.lid;
  }
  // letters: rise into place, or drop off the wall
  const cx = view.cx, half = view.h * aspect / 2;
  for (const [id, wd] of Object.entries(words)) for (const l of wd.letters) {
    if (id === "drop") l.m.visible = mobile ? cx > C - 3.6 + l.i * .1 : cx + half * .78 > l.x; if (id === "hero") { const g = intro > .25 + l.i * .022 ? 0 : -1; l.o += ((g ? -.9 : 0) - l.o) * (1 - Math.exp(-7 * dt)); l.k += ((g ? 0 : 1) - l.k) * (1 - Math.exp(-6 * dt)); const ex = smooth(T.hero, T.a0 - .01, p - l.i * .0006); l.m.position.set(l.x, l.y + l.o + ex * 3, WALL + .012 - .1 * (1 - l.k)); l.m.scale.z = Math.max(.02, l.k); l.m.visible = l.k > .03 && ex < .98; }
    else if (id === "rises") { const on = (mobile ? cx > B - 4 + l.i * .1 : cx + half * .62 > l.x) ? 1 : 0; l.v += (60 * ((on ? 0 : -2.6 - l.i * .1) - l.o) - 9.5 * l.v) * dt; l.o += l.v * dt; l.m.position.y = l.y + l.o + Math.sin(t * 1.1 - l.i * .45) * .035; l.m.position.z = WALL + .012 - clamp(-l.o) * .1; l.m.visible = l.o > -1.4; l.m.rotation.z = l.v * .02; }
    else if (id === "falls") { const on = (mobile ? cx > C - 4.4 + l.i * .1 : cx + half * .74 > l.x && cx - half * 1.3 < l.x) ? 1 : 0; l.k += (on - l.k) * (1 - Math.exp(-7 * dt)); l.m.scale.z = Math.max(.02, l.k); l.m.visible = l.k > .04; l.m.position.z = WALL + .012 - .1 * (1 - l.k); l.m.position.y = l.y + Math.sin(t * .9 - l.i * .4) * .025; l.m.rotation.z = -.045; }
    else if (id === "drop") { const go = cx > (mobile ? C - 2.3 : 30.9) + l.i * .16; const fl = mobile ? -.3 - l.i * .05 : .02 - l.y;
      if (!go) { l.state = 0; l.o += (0 - l.o) * (1 - Math.exp(-6 * dt)); l.r += (0 - l.r) * (1 - Math.exp(-6 * dt)); l.k += (0 - l.k) * (1 - Math.exp(-6 * dt)); l.v = 0; l.rv = (hash(l.i + 3) - .5) * 2.4; }
      else if (l.o > fl || Math.abs(l.v) > .05) { l.v -= 22 * dt; l.o += l.v * dt; l.r += l.rv * dt; l.k += (1 - l.k) * (1 - Math.exp(-5 * dt)); if (l.o < fl) { l.o = fl; l.v *= -.34; l.rv = -l.rv * .5; if (Math.abs(l.v) < .7) l.v = 0; } } else { l.r += ([-.09, .06, -.03, .04, -.12][l.i] - l.r) * (1 - Math.exp(-8 * dt)); l.k += (1 - l.k) * .1; }
      l.m.position.y = l.y + l.o + Math.abs(Math.sin(l.r)) * l.w * .5; l.m.position.z = WALL + .012 + (mobile ? 0 : l.k) * (1.15 + hash(l.i) * .3); l.m.position.x = l.x + l.k * l.i * .07; l.m.rotation.set(0, l.k * (hash(l.i + 9) - .5) * .5, l.r); }
  }
  for (const k of ["open", "shut"]) { const q = props[k], on = Math.abs(q.g.position.y - view.cy) < 4.2; q.k += ((on && q.open ? 1 : 0) - q.k) * (1 - Math.exp(-3.4 * dt)); q.box.lid.rotation.x = -1.95 * q.k; q.box.g.rotation.y = (q.open ? -.32 : .32) + Math.sin(t * .5 + (q.open ? 2 : 0)) * .05 + pointer.sx * .12; }
}
const endX = () => props.last[0] + (mobile ? 0 : -props.last[2] * aspect * .2), camY = (past) => camEnd - past * uWall;
const view = { cx: 0, cy: 3, h: 9, yaw: 0 }; let intro = 0;
function frame(dt, raw, past) {
  // the camera has weight: it catches up with the scroll and settles
  const n = calm.matches ? 60 : 7.2; vs += (n * n * (raw - ps) - 2 * n * .92 * vs) * dt; ps += vs * dt; if (calm.matches) { ps = raw; vs = 0; } const p = clamp(ps);
  const [cx, cy, h, yaw] = keys(mobile ? tall : wide, p), t = clock, br = calm.matches ? 0 : 1, free = 1 - smooth(0, H * .3, past);
  view.cx = cx; view.cy = past > 0 ? camY(past) : cy; view.h = h; const d = h / 2 / FOV, ya = yaw * free + (pointer.sx * .045 + Math.sin(t * .23) * .012) * free * br, pi = .05 * free + (-pointer.sy * .02 + Math.sin(t * .31) * .006) * free * br;
  cam.position.set(cx + Math.sin(ya) * d * Math.cos(pi), view.cy + Math.sin(pi) * d, Math.cos(ya) * d * Math.cos(pi)); cam.lookAt(cx, view.cy, 0); cam.rotateZ(clamp(vs * -.012, -.01, .01) * br); cam.updateMatrixWorld();
  for (let k = Math.min(4, Math.ceil(dt / .009)), i = 0; i < k; i++) simulate(dt / k, p, past);
  // time of day
  const fall = smooth(T.b1 + .05, T.c0 - .03, p) * (1 - dawn), night = smooth(T.c1 + .01, T.d0 - .015, p) * (1 - dawn), low = night * (past > 0 ? 1 : 1); dawn = smooth(floorY + 8.5, floorY + 4.2, view.cy) * (past > 0 ? 1 : 0);
  const cloud = 1 + (Math.sin(t * .37) * .5 + Math.sin(t * .83 + 2) * .5) * .07;
  const moon = night > .5; sun.intensity = moon ? .55 * smooth(.5, 1, night) : 3.7 * cloud * (1 - smooth(0, .5, night)); sun.color.set(moon ? "#b4c2dc" : "#ffecd2"); if (!moon && dawn > 0) sun.color.lerp(new THREE.Color("#ffe0bd"), dawn); SUNU.uBoard.value = moon || view.cy < -9 ? 0 : 1; { const q = Math.sin(t * .55) * .028 + Math.sin(t * 1.31) * .011, z = Math.sin(t * .47 + 1.4) * .04 + Math.sin(t * 1.7) * .012 + .05; SUNU.uSway.value.set(Math.cos(q), Math.sin(q), Math.cos(z), Math.sin(z)); }
  scene.environmentIntensity = lerp(lerp(.62, .4, fall), .085, low); sky.intensity = lerp(lerp(1.15, .85, fall), .2, low); sky.color.set("#e4e9ee").lerp(new THREE.Color("#a3b2c9"), Math.max(low, fall * .5));
  scene.fog.color.set("#c0bcb4").lerp(new THREE.Color("#6d7074"), fall * .8).lerp(new THREE.Color("#0b0f14"), low); 
  if (past > 0 && dawn > 0) scene.fog.color.lerp(new THREE.Color("#c0bcb4"), dawn); const fl = 1 + Math.sin(t * 11) * .025 + Math.sin(t * 7.3 + 1) * .035 + Math.sin(t * 2.1) * .03, lit = Math.max(fall * .45, low) * (1 - dawn); R.n.lantern.getWorldPosition(v3); lamp.position.set(v3.x + .25 * R.S.sit, v3.y - .3 + .75 * R.S.sit, v3.z + lerp(.5, .75, R.S.sit)); lamp.intensity = lerp(19, 13, R.S.sit) * lit * fl * (past > H * .9 && !atEnd ? 0 : 1); M.flame.emissiveIntensity = lerp(.7, 5, lit) * fl; M.bulb.emissiveIntensity = lerp(.12, 1.1, lit) * fl; CREAM.emissiveIntensity = .03 + .1 * low;
  const pv = smooth(H * .2, H * .7, past) * (1 - dawn); for (const [l, q] of [[spotA, props.shut], [spotB, props.open]]) { // over the text below, one of them becomes a lantern beam that follows the pointer
    const free2 = l === spotA ? smooth(q.g.position.y - 4.5, q.g.position.y - 9, view.cy) : 0, px = cx + pointer.sx * h * aspect * .42 + Math.sin(t * .4) * .7, py = view.cy + pointer.sy * h * .38 + Math.cos(t * .33) * .5;
    l.position.set(lerp(q.g.position.x - 1.4, px, free2), lerp(q.g.position.y + 4.6, py + 1, free2), lerp(5.2, 6.4, free2)); l.target.position.set(lerp(q.g.position.x, px, free2), lerp(q.g.position.y, py, free2), lerp(q.g.position.z, WALL, free2)); l.target.updateMatrixWorld(); l.intensity = lerp(44, 22, free2) * pv; }
  const tx = Math.round(cx * 8) / 8, ty = Math.round((view.cy < -8 ? view.cy : Math.max(view.cy, 2.6)) * 8) / 8; sun.target.position.set(tx, ty, -.5); sun.position.copy(sun.target.position).addScaledVector(SUN, 28); sun.updateMatrixWorld(); sun.target.updateMatrixWorld(); sun.shadow.updateMatrices(sun); SUNU.uFromSun.value.copy(sun.shadow.matrix).invert();
  lamp.visible = lamp.intensity > .3; spotA.visible = spotB.visible = pv > .01;
  page(p, past, night); renderer.render(scene, cam);
}
const dollar = $("#price"), hud = $(".hud"); let shown = "";
function page(p, past, night) {
  const span = [[-1, T.hero + .03], [T.a0 - .02, T.a1 + .012], [T.b0 - .025, T.b1 + .02], [T.c0 - .025, T.c1 + .015], [T.d0 - .02, 2]];
  chapters.forEach((el, i) => { const [a, b] = span[i], on = p > a && p < b; if (el.classList.contains("on") !== on) el.classList.toggle("on", on); });
  document.body.dataset.tone = past > 0 ? (dawn > .6 ? "day" : "night") : p > (T.c1 + T.d0) / 2 - .02 ? "night" : "day";
  // the header reads the wall behind it: light words on shade, dark words on sun
  const hw = view.h * aspect * .55, top = view.cy + view.h * .5, shade = (sx) => (document.body.dataset.tone === "night" && dawn <= .6) || (view.cy > -9 && past < H && priceY(view.cx + (sx - .5) * 2 * hw) < top - .1);
  const bar = $(".top"); bar.classList.toggle("sl", shade(.07)); bar.classList.toggle("sn", shade(.72)); bar.classList.toggle("sb", shade(.91));
  hud.classList.toggle("on", p > T.a0 - .02 && past < H * .25); $(".top").classList.toggle("solid", past > H * .5);
  const v = "$" + Math.round(keys(DOLLARS, view.cx + (mobile ? 1.6 : 3.3))); if (v !== shown) { dollar.textContent = shown = v; }
  const step = p > T.c0 + .02 ? 3 : p > T.b0 + .02 ? 2 : 1; if (step !== shut.current) { shut.current = step; onStep(step); }
}
addEventListener("click", (e) => { if (e.target.closest("a,button")) return; const r = new THREE.Raycaster(); r.setFromCamera(new THREE.Vector2(e.clientX / W * 2 - 1, 1 - e.clientY / H * 2), cam); if (R && r.intersectObject(R.root, true).length) R.poke(); });
let stirred = performance.now(); const stir = () => (stirred = performance.now());
for (const e of ["scroll", "resize", "click", "keydown"]) addEventListener(e, stir, { passive: true });
function tick(now) {
  if (gone) return;
  requestAnimationFrame(tick);
  if (calm.matches && now - stirred > 2500) { last = now; return; }
  const gap = now - last, dt = Math.min(.05, gap / 1000); last = now; intro += dt;
  const past = scrollY - E; frame(dt, clamp(scrollY / E), Math.max(0, past));
  // keep it smooth on weaker machines: lower the drawing resolution, never the motion
  if (intro > 2.5 && gap < 250) { slow = gap > 25 ? slow + 1 : Math.max(0, slow - .34); fast = gap < 11 ? fast + 1 : Math.max(0, fast - 6); if (slow > 22 && dpr > .9) { dpr = Math.max(.9, dpr * .86); slow = fast = 0; cap = dpr; resize(); } else if (fast > 240 && dpr < Math.min(TOP, cap)) { dpr = Math.min(TOP, cap, dpr * 1.12); fast = 0; resize(); } }
}
R = await makeRobot(M, glb); scene.add(R.root); R.root.traverse((o) => (o.frustumCulled = true)); R.S.x = ROBOT; R.S.z = .2; resize(); addEventListener("resize", resize); document.fonts.ready.then(resize);
  // prepare the light set-up we open with, show the page, then prepare the others in the background so nothing stutters later
  const sets = [[0, 0], [1, 0], [0, 1], [1, 1]], prep = ([b, c]) => { const v = stations.map((q) => q.g.visible); lamp.visible = !!b; spotA.visible = spotB.visible = !!c; stations.forEach((q) => (q.g.visible = true)); const job = renderer.compileAsync(scene, cam); stations.forEach((q, k) => (q.g.visible = v[k])); return job; };
  await prep(sets.shift()); setTimeout(async () => { for (const q of sets) await prep(q); }, 2300);
  ps = clamp(scrollY / E); R.S.x = keys(walk, ps) + ROBOT; frame(.016, ps, Math.max(0, scrollY - E)); document.body.classList.add("ready"); last = stir(); requestAnimationFrame(tick);
}
