// The robot from the film, now alive: it walks, breathes, blinks, looks around and feels.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
export async function makeRobot(M, glb) {
  const gltf = await new GLTFLoader().parseAsync(glb, "");
  const root = gltf.scene.getObjectByName("robot"), n = {};
  const swap = { teal: M.teal, cream: M.cream, dark: M.dark, chrome: M.chrome, brass: M.brass, bulb: M.bulb, strip: M.mint, ring: M.mint, screen: M.screen, jar: M.glass };
  root.traverse((o) => {
    if (o.isMesh) { o.material = swap[o.material.name] || M.cream; o.castShadow = o.material !== M.glass; o.receiveShadow = true; }
    else n[o.name] = o;
  });
  for (const o of n.lantern.children) if (o.isMesh && o.material === M.bulb) o.material = M.flame;
  for (const sx of [-1, 1]) { const d = new THREE.Mesh(new THREE.CylinderGeometry(.155, .165, .04, 48), M.mint); d.rotation.z = Math.PI / 2; d.position.set(sx * .925, .66, -.02); d.castShadow = d.receiveShadow = true; n.head.add(d); }
  // face: a small live screen
  const cv = document.createElement("canvas"); cv.width = 768; cv.height = 492; const c = cv.getContext("2d");
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1.2, .769), mat); plane.position.set(0, .68, .6135); n.head.add(plane);
  const f = { happy: 0, worry: 0, mouth: 0, wide: 0, gx: 0, gy: 0, blink: 0 };
  let drawn = "";
  function drawFace() {
    const key = Object.values(f).map((v) => v.toFixed(2)).join(); if (key === drawn) return; drawn = key;
    const U = 640, X = 384, Y = 246, AMB = "#ffc233"; // U pixels per world unit
    c.clearRect(0, 0, 768, 492); c.lineCap = c.lineJoin = "round"; c.fillStyle = c.strokeStyle = AMB;
    for (const s of [-1, 1]) {
      const x = X + (s * .27 + f.gx) * U, y = Y - (.06 + f.gy) * U, sq = Math.max(f.happy, f.blink);
      if (f.happy > .5) { // closed and smiling
        const k = clamp((f.happy - .5) * 2.4), w = .13 * U; c.lineWidth = .066 * U; c.beginPath(); c.moveTo(x - w, y + .045 * U); c.quadraticCurveTo(x, y + (.045 - .24 * k) * U, x + w, y + .045 * U); c.stroke();
      } else {
        const h = Math.max(.045, .36 * (1 - 1.75 * Math.min(sq, .52)) * (1 + .12 * f.wide)) * U, w = .22 * U * (1 + .08 * f.wide + .12 * clamp(sq)); c.beginPath(); c.roundRect(x - w / 2, y - h / 2, w, h, Math.min(w, h) / 2); c.fill();
        if (h > .16 * U) { c.fillStyle = "#fff7e2"; c.beginPath(); c.ellipse(x + (.04 + f.gx * .3) * U, y - h * .24, .03 * U, .042 * U, 0, 0, 7); c.fill(); c.fillStyle = AMB; }
      }
      if (f.worry > .05) { c.lineWidth = .036 * U; c.globalAlpha = clamp(f.worry * 2); c.beginPath(); c.moveTo(x - s * .09 * U, y - .235 * U - .045 * U * f.worry); c.lineTo(x + s * .09 * U, y - .235 * U + .035 * U * f.worry); c.stroke(); c.globalAlpha = 1; }
      c.fillStyle = "#ee8272"; c.globalAlpha = .9; c.beginPath(); c.ellipse(X + s * .455 * U, Y + .135 * U, (.066 + .014 * f.happy) * U, (.036 + .008 * f.happy) * U, 0, 0, 7); c.fill(); c.globalAlpha = 1; c.fillStyle = AMB;
    }
    const mx = X + f.gx * .5 * U, my = Y + .15 * U;
    if (f.mouth > .12) { c.beginPath(); if (f.worry > .4) c.ellipse(mx, my + .02 * U, .05 * U, .07 * U * f.mouth, 0, 0, 7); else { c.moveTo(mx - .1 * U, my - .03 * U); c.quadraticCurveTo(mx, my - .015 * U, mx + .1 * U, my - .03 * U); c.bezierCurveTo(mx + .1 * U, my + .15 * U * f.mouth, mx - .1 * U, my + .15 * U * f.mouth, mx - .1 * U, my - .03 * U); } c.fill(); }
    else { c.lineWidth = .036 * U; c.beginPath(); const w = lerp(.095, .075, f.worry) * U, d = lerp(.07, -.05, clamp(f.worry)) * U; c.moveTo(mx - w, my - d * .3); c.quadraticCurveTo(mx, my + d, mx + w, my - d * .3); c.stroke(); }
    tex.needsUpdate = true;
  }
  const hipsY = n.hips.position.y, handWorld = new THREE.Vector3(), q1 = new THREE.Quaternion(), e1 = new THREE.Euler();
  const S = { x: 0, vx: 0, z: 0, yaw: .3, vyaw: 0, phase: 0, walk: 0, sit: 0, bounce: 0, reach: 0, up: 0, wave: 0, lx: 0, ly: 0, ls: 0, lsv: 0, hop: 0, hopv: 0, next: 1.5, bt: 0, look: 0, lookT: 0, nextLook: 3 };
  const ease = (k, to, rate, dt) => { S[k] += (to - S[k]) * (1 - Math.exp(-rate * dt)); };
  // want: { x, z, y, yaw, sit, reach, up, wave, bounce, happy, worry, mouth, wide, lookX, lookY }
  function step(t, dt, want) {
    const px = S.x, k = 34, d = 2 * Math.sqrt(k) * .95; S.vx += (k * (want.x - S.x) - d * S.vx) * dt; S.vx = clamp(S.vx, -13, 13); S.x += S.vx * dt;
    const sp = Math.abs(S.vx), walking = clamp((sp - .12) / 1.1); ease("walk", walking, 9, dt); S.phase += Math.min(sp * 2.7, 17) * dt;
    ease("sit", want.sit || 0, 5, dt); ease("z", want.away && !want.sit ? 1.35 : want.z ?? .2, 11, dt);
    const yaw = walking > .25 ? Math.sign(S.vx) * .92 : want.yaw; S.vyaw += (70 * (yaw - S.yaw) - 13 * S.vyaw) * dt; S.yaw += S.vyaw * dt;
    for (const q of ["reach", "up", "wave", "bounce"]) ease(q, want[q] || 0, 9, dt);
    ease("lx", want.lookX || 0, 5, dt); ease("ly", want.lookY || 0, 5, dt);
    S.hopv += (-150 * S.hop - 12 * S.hopv) * dt; S.hop += S.hopv * dt;
    // eyes: blink at uneven moments, and look around when nothing happens
    if (t > S.next) { S.bt = t; S.next = t + (Math.random() < .2 ? .28 : 1.8 + Math.random() * 3.4); }
    if (t > S.nextLook) { S.lookT = Math.random() < .45 ? 0 : (Math.random() - .5) * 1.1; S.nextLook = t + 1.4 + Math.random() * 3; } ease("look", S.lookT, 4, dt);
    const blink = Math.exp(-(((t - S.bt - .07) / .055) ** 2)), w = S.walk, idle = 1 - w, br = Math.sin(t * 1.9), F = (q, to, r = 10) => { f[q] += (to - f[q]) * (1 - Math.exp(-r * dt)); };
    F("happy", want.happy || 0, 12); F("worry", want.worry || 0); F("mouth", want.mouth || 0); F("wide", want.wide || 0); f.blink = blink; F("gx", clamp(S.lx * .09 + S.look * .05 * idle, -.09, .09)); F("gy", clamp(S.ly * .05, -.05, .06)); drawFace();
    // body
    const ph = S.phase, bob = Math.abs(Math.sin(ph)) * .075 * w, joy = S.bounce * Math.abs(Math.sin(t * 6.2)) * .16, s = S.sit;
    root.position.set(S.x, want.y || 0, S.z); root.rotation.y = S.yaw;
    n.hips.position.y = lerp(hipsY, .2, s) + bob + joy + br * .009 * idle + Math.max(S.hop, -.12);
    const sq = 1 + br * .008 * idle - joy * .12 + clamp(-S.hop, 0, .12) * -.9; n.hips.scale.set(2 - sq, sq, 2 - sq); n.hips.position.y += 0;
    n.hips.rotation.set(.1 * w - .06 * s, 0, Math.sin(ph) * .055 * w + S.bounce * Math.sin(t * 3.1) * .05);
    const swing = Math.sin(ph) * .62 * w; const leg = (L, K, a, side) => { L.rotation.set(lerp(-a, -1.42 + Math.sin(t * 1.5 + side) * .05, s), 0, side * .02 * S.bounce); K.rotation.x = lerp(Math.max(0, a * 1.1 + .12 * w), 1.15 + Math.sin(t * 1.7 + side * 1.3) * .24, s); };
    leg(n.legL, n.knL, swing, 1); leg(n.legR, n.knR, -swing, -1);
    const up = Math.max(S.up, S.bounce * .85), wv = S.wave;
    n.armL.rotation.set(-1.3 * S.reach + swing * .8 - .12 - .1 * s, 0, .26 + 1.7 * up + 1.85 * wv + br * .025 + .15 * S.bounce * Math.sin(t * 12)); n.elL.rotation.set(-.25 - .25 * S.reach - .5 * s, 0, .5 * wv + .42 * wv * Math.sin(t * 7));
    n.armR.rotation.set(-.42 - .25 * up - swing * .5 - .25 * s, 0, -.3 - .3 * up - br * .02); n.elR.rotation.set(-.62 - .2 * s, 0, 0);
    // head follows the pointer, with a small tilt that never fully stops
    n.head.rotation.set(-.05 + br * .012 - S.ly * .16 + .05 * w + .05 * f.worry - .06 * S.bounce, S.lx * .42 + S.look * .22 * idle, Math.sin(t * .8) * .025 + Math.sin(ph) * .03 * w + .05 * f.worry * Math.sin(t * 9) * .5);
    // lantern hangs straight and swings when the body moves
    const acc = (S.vx - (S.pvx || 0)) / Math.max(dt, .004); S.pvx = S.vx; S.lsv += (-30 * S.ls - 1.5 * S.lsv - acc * .5) * dt; S.ls = clamp(S.ls + S.lsv * dt, -.8, .8);
    n.elR.updateWorldMatrix(true, false); n.elR.getWorldQuaternion(q1).invert(); e1.set(Math.sin(t * 1.3) * .03, S.yaw, S.ls + Math.sin(t * 1.7) * .02); n.lantern.quaternion.copy(q1).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(e1.x, 0, e1.z))).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), S.yaw));
    return px;
  }
  const hand = (out = handWorld) => { n.elL.updateWorldMatrix(true, false); return n.elL.localToWorld(out.set(0, -.4, .05)); };
  return { root, n, S, face: f, step, hand, poke() { S.hopv = 2.6; } };
}
