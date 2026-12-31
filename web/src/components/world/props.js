// The physical objects: balance scale, steel box, weights, brass bars, tin.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
const V = (x, y) => new THREE.Vector2(x, y), mesh = (g, m) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
const at = (o, x = 0, y = 0, z = 0) => (o.position.set(x, y, z), o);
const lathe = (pts, m) => mesh(new THREE.LatheGeometry(new THREE.SplineCurve(pts.map(([x, y]) => V(x, y))).getPoints(pts.length * 4), 40), m);
const lathe2 = (pts, m) => mesh(new THREE.LatheGeometry(pts.map(([x, y]) => V(x, y)), 48), m);

const LINK = new THREE.TorusGeometry(.03, .0085, 4, 9); LINK.scale(.72, 1.25, 1);
function chain(from, to, m) { // real links, each turned a quarter against the last
  const n = Math.round(from.distanceTo(to) / .056), o = new THREE.InstancedMesh(LINK, m, n), dir = to.clone().sub(from).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir), t = new THREE.Quaternion(), mtx = new THREE.Matrix4();
  for (let i = 0; i < n; i++) { t.setFromAxisAngle(new THREE.Vector3(0, 1, 0), i % 2 ? Math.PI / 2 : 0); mtx.compose(from.clone().lerp(to, (i + .5) / n), q.clone().multiply(t), new THREE.Vector3(1, 1, 1)); o.setMatrixAt(i, mtx); }
  o.castShadow = true; return o;
}
export const ARM = 1.32, HANG = 1.72, PIVOT = 2.55;
export function makeScale(M) {
  const g = new THREE.Group(), beam = new THREE.Group(), pans = [];
  g.add(lathe2([[0, 0], [.66, 0], [.67, .03], [.665, .1], [.63, .13], [.56, .15], [.55, .19], [.5, .22], [.36, .29], [.24, .4], [.16, .53], [.125, .62], [.15, .64], [.15, .69], [.1, .71], [.088, .8], [.088, 2.2], [.125, 2.22], [.125, 2.28], [.1, 2.3], [0, 2.3]], M.brass));
  g.add(at(mesh(new RoundedBoxGeometry(.24, .5, .2, 3, .02), M.brass), 0, PIVOT - .02, 0));
  g.add(at(lathe([[.0, .42], [.028, .3], [.075, .17], [.09, .1], [.05, .05], [.09, .02], [.1, 0], [0, 0]].reverse(), M.brass), 0, PIVOT + .23, 0));
  const s = new THREE.Shape(); // curved arm, thick in the middle, with an eye at each end
  s.moveTo(-ARM, .05); s.bezierCurveTo(-ARM * .75, .02, -ARM * .55, .22, -.1, .2); s.lineTo(.1, .2); s.bezierCurveTo(ARM * .55, .22, ARM * .75, .02, ARM, .05); s.lineTo(ARM, -.04); s.bezierCurveTo(ARM * .72, -.07, ARM * .5, .08, .1, .04); s.lineTo(-.1, .04); s.bezierCurveTo(-ARM * .5, .08, -ARM * .72, -.07, -ARM, -.04);
  beam.add(at(mesh(new THREE.ExtrudeGeometry(s, { depth: .07, bevelSize: .012, bevelThickness: .012, bevelSegments: 2, curveSegments: 24 }), M.brass), 0, -.06, -.035));
  const pin = mesh(new THREE.CylinderGeometry(.05, .05, .26, 24), M.brass); pin.rotation.x = Math.PI / 2; beam.add(at(pin, 0, .03, 0));
  for (const sx of [-1, 1]) {
    const eye = mesh(new THREE.TorusGeometry(.062, .03, 12, 28), M.brass); beam.add(at(eye, sx * ARM, -.055, 0));
    const pan = new THREE.Group(), top = new THREE.Vector3(0, -.2, 0);
    const ring = mesh(new THREE.TorusGeometry(.07, .013, 8, 24), M.brass); ring.scale.y = 1.35; ring.rotation.y = Math.PI / 2; pan.add(at(ring, 0, -.09, 0));
    for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + i * 2.0944 + .52; pan.add(chain(new THREE.Vector3(Math.cos(a) * .6, -HANG + .05, Math.sin(a) * .6), top, M.brass)); const e = mesh(new THREE.TorusGeometry(.045, .012, 8, 18), M.brass); pan.add(at(e, Math.cos(a) * .62, -HANG + .02, Math.sin(a) * .62)); e.rotation.y = -a; }
    pan.add(at(lathe2([[0, -.13], [.3, -.125], [.5, -.07], [.62, .02], [.645, .03], [.64, .045], [.6, .035], [.48, -.045], [.3, -.095], [0, -.1]], M.brass), 0, -HANG, 0));
    const load = new THREE.Group(); pan.add(at(load, 0, -HANG - .1, 0)); pans.push({ pan, load, sx, phi: 0, w: 0 }); g.add(pan);
  }
  g.add(at(beam, 0, PIVOT, 0));
  return { g, beam, pans, th: 0, w: 0, target: 0 };
}
export function makeWeight(M, s = 1) {
  return lathe2([[0, 0], [.16, 0], [.17, .012], [.17, .3], [.155, .325], [.08, .345], [.07, .37], [.075, .39], [.115, .405], [.12, .43], [.11, .455], [0, .46]].map(([x, y]) => [x * s, y * s]), M.steel);
}
export function makeBar(M) {
  const s = new THREE.Shape(); s.moveTo(-.1, 0); s.lineTo(.1, 0); s.lineTo(.075, .1); s.lineTo(-.075, .1);
  const g = new THREE.ExtrudeGeometry(s, { depth: .3, bevelSize: .012, bevelThickness: .012, bevelSegments: 3 }); g.translate(0, .012, -.15); g.rotateY(Math.PI / 2); return mesh(g, M.bar);
}
export function makeBox(M) { // riveted steel box with a lid that really opens
  const g = new THREE.Group(), W = .78, H = .4, D = .5, t = .035, wall = (w, h, d, x, y, z) => g.add(at(mesh(new RoundedBoxGeometry(w, h, d, 2, .012), M.steel), x, y, z));
  wall(W, t, D, 0, t / 2, 0); wall(W, H, t, 0, H / 2, D / 2 - t / 2); wall(W, H, t, 0, H / 2, -D / 2 + t / 2); wall(t, H, D, -W / 2 + t / 2, H / 2, 0); wall(t, H, D, W / 2 - t / 2, H / 2, 0);
  const lid = new THREE.Group(); lid.position.set(0, H, -D / 2); g.add(lid);
  lid.add(at(mesh(new RoundedBoxGeometry(W + .03, .11, D + .03, 3, .018), M.steel), 0, .055, D / 2));
  const riv = new THREE.SphereGeometry(.018, 12, 8); for (const x of [-1, 1]) for (const y of [.05, H - .06]) g.add(at(mesh(riv, M.steel), x * (W / 2 - .06), y, D / 2)); for (const x of [-1, 1]) lid.add(at(mesh(riv, M.steel), x * (W / 2 - .06), .055, D + .015));
  g.add(at(mesh(new RoundedBoxGeometry(.13, .12, .03, 2, .01), M.steel), 0, H - .08, D / 2 + .01));
  lid.add(at(mesh(new RoundedBoxGeometry(.1, .16, .025, 2, .01), M.steel), 0, .0, D + .03)); lid.add(at(mesh(new THREE.TorusGeometry(.028, .01, 8, 18), M.brass), 0, -.03, D + .05));
  return { g, lid, top: H + .11 };
}
export function makeTin(M) {
  const g = lathe2([[0, .02], [.36, .02], [.37, 0], [.4, 0], [.41, .02], [.41, .4], [.43, .415], [.43, .435], [.41, .44], [.395, .43], [.39, .05], [0, .05]], M.steel); return g;
}
