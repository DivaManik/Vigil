// Real-looking surfaces: poured concrete, aged brass, bare steel, matte paint with small wear.
import * as THREE from "three";
const diff = "/landing/c_diff.webp", nor = "/landing/c_nor.webp";

const NOISE = /* glsl */`
float h31(vec3 p){p=fract(p*.1031);p+=dot(p,p.zyx+31.32);return fract((p.x+p.y)*p.z);}
float vn(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
            mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm(vec3 p){return vn(p)*.54+vn(p*2.3)*.27+vn(p*5.1)*.13;}
`;
// the price chart and the branch shade the sun; shared by every surface
export const SUNU = { uPrice: { value: null }, uLeaf: { value: null }, uSunDir: { value: new THREE.Vector3() }, uFromSun: { value: new THREE.Matrix4() }, uBoard: { value: 1 }, uSway: { value: new THREE.Vector4() } };
const lit = (m) => { const old = m.onBeforeCompile; m.onBeforeCompile = (s, g) => { Object.assign(s.uniforms, SUNU); old?.call(m, s, g); }; return m; };
// gives a material a noise-driven change of colour and roughness, in the object's own space
function weather(m, body, world = false) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vP;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>\nvP = ${world ? "(modelMatrix*vec4(transformed,1.)).xyz" : "position"};`);
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vP;\n" + NOISE)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n" + body);
  };
  m.customProgramCacheKey = () => body + world;
  return m;
}
const load = (url, srgb) => { const t = new THREE.TextureLoader().load(url); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };

export function makeMaterials() {
  const map = load(diff, true), normalMap = load(nor);
  const concrete = lit(new THREE.MeshLambertMaterial({ map, normalMap, normalScale: new THREE.Vector2(1.5, 1.5), color: "#dedbd5" }));
  { const old = concrete.onBeforeCompile; concrete.onBeforeCompile = (s) => { old(s); s.uniforms.uStain = { value: stainTexture() };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vW;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = (modelMatrix*vec4(transformed,1.)).xyz;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vW; uniform sampler2D uStain;").replace("#include <map_fragment>", `#include <map_fragment>
      vec2 sq = vec2(vW.x, vW.y + vW.z*.8); float st = texture2D(uStain, sq*.031).r, s2 = texture2D(uStain, sq*.11+.37).g;
      diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(.33))), diffuseColor.rgb, .22) * vec3(1.98,2.03,2.08);
      diffuseColor.rgb *= mix(.74, 1.24, st) * mix(.86, 1.12, s2);
      // corner where the slab meets the wall, and the slab's underside, gather less light
      float up = vW.y - uFloor(vW.y), back = vW.z + 2.2;
      diffuseColor.rgb *= 1. - .42*exp(-max(back,0.)*2.2)*step(abs(up),.02+back) *step(.02,back) - .36*exp(-max(up,0.)*1.5)*(1.-step(.02,back));
      if(up < -1.58 && back < .02) diffuseColor.rgb *= 1. - .55*exp((up+1.6)*.9);`).replace("varying vec3 vW;", "varying vec3 vW; uniform float uFloor2; float uFloor(float y){ return y < -9. ? uFloor2 : 0.; }"); s.uniforms.uFloor2 = concrete.userData.floor = concrete.userData.floor || { value: -60 }; }; }
  const paint = (color, chip, rough = .5) => lit(weather(new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 }), /* glsl */`
    float g = fbm(vP*5.), sc = vn(vP*vec3(9.,26.,9.))*vn(vP*21.+5.), ch = smoothstep(.735,.76,sc)*smoothstep(.45,.6,vn(vP*2.3+1.7));
    diffuseColor.rgb *= mix(.9,1.06,g);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${chip}), ch*.8);
    roughnessFactor = clamp(roughnessFactor + (g-.45)*.35 + ch*.3, .2, 1.);`));
  const metal = (color, rough, dark) => lit(weather(new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 1 }), /* glsl */`
    float g = fbm(vP*4.+2.), s = vn(vP*vec3(60.,9.,60.));
    diffuseColor.rgb *= mix(vec3(${dark}), vec3(1.12), smoothstep(.2,.62,g)) * mix(.9,1.06,s);
    roughnessFactor = clamp(roughnessFactor + (.5-g)*.5 + (s-.5)*.12, .12, 1.);`));
  return {
    concrete,
    teal: paint("#0a4a43", ".62,.60,.52"), cream: paint("#c6bda8", ".25,.20,.14", .55),
    dark: paint("#15302c", ".3,.3,.28"), mint: paint("#74c3ab", ".7,.7,.6"),
    screen: lit(new THREE.MeshStandardMaterial({ color: "#071216", roughness: .55 })),
    chrome: metal("#b9bab8", .3, ".5"), brass: metal("#8f7142", .4, ".42,.38,.32"), steel: metal("#8b8d8e", .4, ".38"), bar: metal("#d29a38", .3, ".62,.5,.34"),
    bulb: lit(new THREE.MeshStandardMaterial({ color: "#e8ab2f", emissive: "#ffad1f", emissiveIntensity: .25, roughness: .55 })),
    flame: new THREE.MeshStandardMaterial({ color: "#ffbf55", emissive: "#ffa030", emissiveIntensity: 1.2 }),
    glass: new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: .08, transparent: true, opacity: .16, depthWrite: false }),
    ink: lit(new THREE.MeshLambertMaterial({ color: "#122a25" })),
    hidden: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
  };
}

// soft cloudy stains that repeat without a visible seam
let stain; function stainTexture() {
  if (stain) return stain; const N = 256, d = new Uint8Array(N * N * 4), rnd = (x, y, s) => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const n = (x, y, f, s) => { x = x / N * f; y = y / N * f; const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v), q = (p, r) => rnd((i + p) % f, (j + r) % f, s); return (q(0, 0) * (1 - a) + q(1, 0) * a) * (1 - b) + (q(0, 1) * (1 - a) + q(1, 1) * a) * b; };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 2; c++) { let v = 0, am = .5; for (let o = 0; o < 5; o++) { v += n(x, y, 4 << o, o + c * 9) * am; am *= .55; } d[(y * N + x) * 4 + c] = Math.max(0, Math.min(255, (v / 1.02 - .28) * 2.1 * 255)); }
  stain = new THREE.DataTexture(d, N, N); stain.wrapS = stain.wrapT = THREE.RepeatWrapping; stain.magFilter = THREE.LinearFilter; stain.minFilter = THREE.LinearMipmapLinearFilter; stain.generateMipmaps = true; stain.needsUpdate = true; return stain;
}
// shade of a branch outside the frame, already blurred
export function leafTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 512; const g = c.getContext("2d"); g.fillStyle = "#000"; g.fillRect(0, 0, 512, 512); g.filter = "blur(7px)"; g.fillStyle = g.strokeStyle = "#fff"; g.lineCap = "round";
  const rnd = (i) => { const v = Math.sin(i * 91.7) * 43758.5; return v - Math.floor(v); };
  const twig = (x, y, a, len, n, s) => { g.save(); g.translate(x, y); g.rotate(a); g.lineWidth = 6; g.beginPath(); g.moveTo(0, 0); g.lineTo(len, 0); g.stroke(); for (let i = 0; i < n; i++) { g.save(); g.translate(len * (.12 + .88 * i / (n - 1)), 0); g.rotate((i % 2 ? 1 : -1) * (.55 + rnd(s + i) * .7)); const l = 62 + rnd(s + i * 3) * 34, w = l * (.2 + rnd(s + i * 5) * .1); g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(l * .3, -w, l * .75, -w * .9, l, 0); g.bezierCurveTo(l * .75, w * .9, l * .3, w, 0, 0); g.fill(); g.restore(); } g.restore(); };
  twig(20, 40, .34, 420, 12, 1); twig(20, 200, .22, 300, 9, 40); twig(170, 15, .75, 260, 8, 80);
  const t = new THREE.CanvasTexture(c); return t;
}
// Sunlight: the chart's edge and the branch are calculated, objects drop shadows that soften with distance.
export function softSun(samples) {
  THREE.ShaderChunk.shadowmap_pars_fragment = THREE.ShaderChunk.shadowmap_pars_fragment
    .replace("float getShadow( sampler2D", /* glsl */`
    uniform sampler2D uPrice, uLeaf; uniform vec3 uSunDir; uniform mat4 uFromSun; uniform float uBoard; uniform vec4 uSway;
    float sunGate(vec3 c){
      vec3 P=(uFromSun*vec4(c,1.)).xyz; P-=uSunDir*((P.z+2.2)/uSunDir.z);
      float edge=texture2D(uPrice,vec2((P.x+45.)/135.,.5)).r, g=1.-uBoard*smoothstep(edge-.24,edge+.24,P.y);
      vec2 q=vec2((P.x+15.5)/11.,1.-(11.6-P.y)/11.); vec2 w=q-vec2(0.,1.); float lf=0.;
      if(q.x>-.1&&q.x<1.1&&q.y>-.1&&q.y<1.1){ lf=max(texture2D(uLeaf,vec2(0.,1.)+vec2(w.x*uSway.x-w.y*uSway.y,w.x*uSway.y+w.y*uSway.x)).r,.7*texture2D(uLeaf,vec2(.04,.93)+vec2(w.x*uSway.z-w.y*uSway.w,w.x*uSway.w+w.y*uSway.z)*1.25).r); lf*=smoothstep(1.1,.75,q.x)*smoothstep(-.1,.0,q.x)*smoothstep(1.1,1.,q.y); }
      return g*(1.-.8*lf);
    }
    vec2 vogel(int i,float n,float a){float r=sqrt((float(i)+.5)/n);float t=float(i)*2.39996+a;return r*vec2(cos(t),sin(t));}
    float softShadow(sampler2D map, vec3 c){
      float g=sunGate(c); if(g<.004)return 0.;
      float a=6.2832*fract(52.9829*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))), sum=0.,cnt=0.;
      for(int i=0;i<${samples};i++){float d=unpackRGBAToDepth(texture2D(map,c.xy+vogel(i,${samples}.,a)*.016));if(d<c.z){sum+=d;cnt+=1.;}}
      if(cnt<.5)return g;
      float r=clamp((c.z-sum/cnt)*.10,.0007,.016),s=0.;
      for(int i=0;i<${samples * 2};i++)s+=step(c.z,unpackRGBAToDepth(texture2D(map,c.xy+vogel(i,${samples * 2}.,a)*r)));
      return g*s/${samples * 2}.;
    }
    float getShadow( sampler2D`)
    .replace("shadow = texture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z );", "shadow = softShadow( shadowMap, shadowCoord.xyz );");
}
