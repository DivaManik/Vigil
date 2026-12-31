// The living background: a sunset picture in four layers (sky, lake, tower, grass) that all move on their own.
// The sun stands higher when the share price is higher. The light changes with the page and the loan,
// and it is night when the market is closed. The robot keeps watch on the tower and shows how it feels. One still picture with reduced motion.
const skyImg = "/scene/sky.webp", lakeImg = "/scene/lake.webp", towerImg = "/scene/tower.webp", grassImg = "/scene/grass.webp", robotImg = "/scene/robot.webp";

const hex = (s) => s.split(" ").flatMap((h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255));
// The light: dark parts, middle, bright parts, sun. Then how strong it is, and where the camera looks.
const LOOKS = Object.fromEntries(Object.entries({
  safe: ["4b2f55 e79a8c ffeccf fff3c4", .16, 0],
  rise: ["5b3a1c efad3f fff3bd fffbd0", .62, 0],
  fall: ["5a2320 ef7f3c ffdcae ffe39a", .66, 0],
  crash: ["4a1024 e2503f ffc2a8 ffc27a", .74, 0],
  lend: ["1f4a4c 6fbfa8 fdf3cf fff6c8", .62, .5],
  history: ["571f4a e87f9d ffdcd6 ffe7c4", .62, -.5],
  privacy: ["1f2a63 7f9ee8 e6e9ff fff1e4", .68, .45],
  replay: ["35205f a583df f3dcf7 ffe6cf", .66, -.45],
  ready: ["3b4640 a9b09a f5efdc fff6dc", .66, .25],
  night: ["020714 0b2036 24506b eaf7f2", .93, 0],
}).map(([k, [c, amt, pan]]) => [k, { c: hex(c), amt, pan }]));

const QUAD = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const FRAG = `precision highp float;
uniform vec2 R,M;uniform float T,H,N,S,A,P,D,J;uniform vec3 C[4];uniform sampler2D K,L,W,G,B;
float h1(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
vec3 light(vec3 c,float k){float l=dot(c,vec3(.3,.55,.15));vec3 m=l<.5?mix(C[0],C[1],l*2.):mix(C[1],C[2],l*2.-1.);return mix(c,m,A*k);}
void main(){
vec2 u=gl_FragCoord.xy/R;float a=R.x/R.y,q=a/1.7778,v=1.-u.y,wide=smoothstep(.75,1.35,a),big=max(q,1.),px=1./R.y;
vec2 cam=vec2(P*.05+M.x*.012,M.y*.008);
vec2 X=vec2((u.x-.5)*q,v-.5)/big/1.07;
// sky: it drifts, and the clouds slowly roll
vec2 s=vec2((u.x-.5)*a*.55+cam.x*.5+T*.014,v*.80+.02+cam.y*.4);
vec2 fl=vec2(vn(s*vec2(5.,7.)+T*.03)-.5,vn(s*vec2(6.,8.)+9.-T*.025)-.5)*.055;
float f1=fract(T*.07),f2=fract(f1+.5);
vec3 c=mix(texture2D(K,s+fl*(f1-.5)).rgb,texture2D(K,s+fl*(f2-.5)).rgb,abs(f1*2.-1.));
float l=dot(c,vec3(.3,.55,.15));
c=light(c,1.);
// calm light behind the words
float calm=smoothstep(.85,.1,u.x*mix(.7,1.,wide))*smoothstep(.75,.15,v);c=mix(c,mix(C[2],C[0],N*.75),calm*mix(.34,.5,N));
// sun or moon, partly behind the clouds
vec2 sp=vec2(mix(.80,.70,wide)-cam.x*.6,H),d=(u-vec2(sp.x,1.-sp.y))*vec2(a,1.);float r=mix(.036,.052,wide),e=length(d);
float veil=mix(smoothstep(.60,.86,l),1.,.45);
c+=C[3]*(1.-N)*(exp(-e*5.)*.30+exp(-e*15.)*.38)*(1.-c*.55);
c=mix(c,mix(vec3(1.),C[3],.35),(1.-N)*smoothstep(r*1.12,r*.86,e)*veil);
if(N>.01){
vec2 z=u*vec2(a,1.)*26.,g=floor(z);float k=h1(g);vec2 o=fract(z)-vec2(.2+.6*h1(g+7.),.2+.6*h1(g+3.));float w=.022+.035*h1(g+5.);
c+=N*step(.78,k)*smoothstep(w+.03,w,length(o))*(.5+.45*sin(T*1.6+k*900.))*mix(.35,1.,smoothstep(.45,.75,u.x))*smoothstep(.95,.6,l);
c+=N*C[3]*(exp(-e*6.)*.16);c=mix(c,C[3],N*smoothstep(r+px,r-px,e)*(1.-smoothstep(r*.92+px,r*.92-px,length(d-vec2(-r*.42,r*.3)))));}
// mountains and lake
vec2 m=X+.5+vec2(cam.x*.9,cam.y*.7+S*.03);float far=clamp((m.y-.63)/.37,0.,1.),wet=smoothstep(.628,.645,m.y);
vec2 rp=vec2(sin(m.y*mix(420.,120.,far)-T*2.1+sin(m.x*22.+T*.6)*1.6),sin(m.y*mix(260.,90.,far)+T*1.4+m.x*30.));
vec4 k=texture2D(L,m+wet*vec2(rp.x*.0045,rp.y*.0022)*(.35+far*1.5));
vec3 kc=light(k.rgb,mix(.92,1.,N));
float mist=vn(vec2(m.x*5.-T*.05,m.y*9.+T*.02))*vn(vec2(m.x*9.+T*.035,m.y*14.));kc=mix(kc,mix(C[2],C[1],.35),mist*smoothstep(.46,.60,m.y)*smoothstep(.66,.61,m.y)*mix(1.,.5,N));
float gl=pow(vn(vec2(m.x*90.,m.y*330.-T*1.5))*vn(vec2(m.x*60.+T*.9,m.y*250.+T)),2.2),road=exp(-pow((u.x-sp.x)*a/(.05+far*.22),2.));
kc+=wet*C[3]*(gl*(.5+road*2.6)+road*.13)*mix(1.,.55,N);
c=mix(c,kc,k.a);
// hill and tower, with its mirror picture in the water
float sc=mix(.42,1.04,wide),gx=mix(.90,.85,wide)-cam.x*1.7,gy=mix(.635,.585,wide)-cam.y*1.4-S*.10;
vec2 t=vec2(.745+(u.x-gx)*q/big/sc,.585+(v-gy)/big/sc);
float shore=.708+max(0.,t.x-.47)*.125;
vec2 tm=vec2(t.x+rp.x*.004,2.*shore-t.y+rp.y*.006);vec4 y=texture2D(W,tm);
if(t.x>0.&&t.x<1.&&t.y>shore-.01&&tm.y>0.)c=mix(c,light(y.rgb,1.)*.72,y.a*.5*smoothstep(shore+.17,shore,t.y)*smoothstep(.02,.10,tm.y));
y=t.x>0.&&t.x<1.&&t.y>0.&&t.y<1.?texture2D(W,t):vec4(0.);
vec2 lp=(t-vec2(.7475,.283))*vec2(1.7778,1.);float ll=length(lp),fire=.86+.09*sin(T*2.3)+.05*sin(T*7.1)*sin(T*3.7);
float lamp=smoothstep(.055,.02,length(lp*vec2(1.,1.25)))*smoothstep(.25,.6,y.r-y.b+.25);
vec3 yc=mix(light(y.rgb,mix(.62,1.,N)),y.rgb*(1.+.35*fire),lamp);
// at night the lamp turns
float an=T*.55,ca=cos(an);float beam=0.;
if(N>.01){float bx=lp.x*sign(ca),len=.12+.95*abs(ca);beam=smoothstep(0.,.03,bx)*smoothstep(len,0.,bx)*smoothstep(.012+bx*.13,0.,abs(lp.y+bx*.03))*(.25+.75*abs(ca));}
c=mix(c,yc,y.a);
c+=vec3(1.,.66,.28)*fire*(exp(-ll*20.)*mix(.55,.8,N)+exp(-ll*6.5)*mix(.10,.30,N))+vec3(1.,.80,.5)*beam*N*.55;
// the robot, an old knight, sits in the grass with its back against the tower. D = worried, J = glad, at night it lifts its lantern
// on pages where the camera moves right it sits further from the wall, so the card does not hide it
float go=max(P,0.);vec2 n=(t*vec2(2688.,1512.)-vec2(2189.+105.*go*wide,915.))/.088;
if(abs(n.x)<1500.&&n.y>-2100.&&n.y<500.){
vec2 s1=(n-vec2(20.,-190.))*vec2(.0014,.0066),s2=(n-vec2(290.,-30.))*vec2(.0052,.018),s3=(n-vec2(490.,-150.))*vec2(.0055,.020);
c*=1.-min(.62,.50*exp(-dot(s1,s1))*smoothstep(-430.,-230.,n.y)+.40*exp(-dot(s2,s2))+.34*exp(-dot(s3,s3)))*y.a;
float la=.06*(1.-2.*go);vec2 w=mat2(cos(la),sin(la),-sin(la),cos(la))*n+vec2(1090.,1762.);vec2 gp=w;
float hd=smoothstep(930.,780.,w.y)*smoothstep(1400.,1290.,w.x);w.y+=max(1500.-w.y,0.)*.007*sin(T*1.5);
float tw=(M.x*.05+.045*sin(T*.43)+.02*sin(T*.91)-.05*D)*hd;vec2 e=w-vec2(960.,860.);e=mat2(cos(tw),sin(tw),-sin(tw),cos(tw))*e+vec2(960.,860.);e.y-=hd*18.*D;
e.x+=smoothstep(1000.,1200.,w.y)*smoothstep(1480.,1350.,w.y)*smoothstep(560.,470.,w.x)*(12.*sin(T*1.3-w.y*.004)+6.*sin(T*2.3));
// now and then the foot swings
float fa=.13*sin(T*2.4)*smoothstep(0.,.5,sin(T*.5))*smoothstep(175.,95.,length(w-vec2(1375.,1610.)));e-=vec2(1300.,1650.);e=mat2(cos(fa),sin(fa),-sin(fa),cos(fa))*e+vec2(1300.,1650.);
vec2 rb=(e-vec2(215.,140.))/vec2(1510.,1630.);
if(rb.x>0.&&rb.x<1.&&rb.y>0.&&rb.y<1.){rb.x=clamp(rb.x,.004,.996)*.5;vec4 z=mix(texture2D(B,rb,-.7),texture2D(B,rb+vec2(.5,0.),-.7),smoothstep(.25,.75,N));
float fr=N*smoothstep(170.,70.,length((e-vec2(1538.,1090.))*vec2(1.3,.8)));
vec3 bc=mix(light(z.rgb*mix(vec3(.93,.87,.90),vec3(1.),N),mix(.7,1.,N)),z.rgb*(1.1+.4*fire),fr);bc+=N*z.rgb*vec3(1.,.62,.28)*fire*1.7*exp(-length(e-vec2(1538.,1090.))/330.);
// eyes: two small lights inside the helmet
float ss=.6*1512./(R.y*big*sc*.088);vec2 ey=e-vec2(1000.,612.)-vec2(M.x*34.+26.*sin(T*.43)-14.,M.y*12.+5.*sin(T*.71)+8.*D);ey.y+=ey.x*.06;
float bl=smoothstep(.94,.97,fract(T*.21))*smoothstep(1.,.985,fract(T*.21));vec2 ee=vec2(abs(ey.x)-92.,ey.y);
float eh=mix(56.,8.,bl),eye=(length(ee/vec2(33.,eh))-1.)*min(33.,eh);eye=max(eye,mix(-60.,(-ee.y-22.+ee.x*.8)*.8,D));
eye=mix(eye,max(abs(length(ee-vec2(0.,26.))-46.)-13.,ee.y-14.),J);
float in_=smoothstep(1.05,.9,length((e-vec2(990.,615.))/vec2(222.,112.)));
bc=mix(bc+vec3(1.,.60,.16)*.34*exp(-max(eye,0.)/42.)*in_,vec3(1.,.80,.36),smoothstep(ss,-ss,eye)*in_);
// grass in front of it
float gb=vn(vec2(n.x*.030,3.))*.6+vn(vec2(n.x*.075,9.))*.4,gy2=1575.+170.*smoothstep(1060.,1240.,gp.x)*smoothstep(1475.,1430.,gp.x)+40.*smoothstep(1430.,1480.,gp.x);
z.a*=smoothstep(12.,-12.,gp.y-gy2-24.+70.*gb);
c=mix(c,bc,z.a);}
}
if(N>.01){float d2=length(n-vec2(408.,-660.));c+=N*vec3(1.,.62,.24)*fire*(exp(-d2/230.)*.40+exp(-d2/620.)*.17);}
// grass in front, moved by the wind
float gs=mix(.62,1.18,wide);vec2 b=vec2(mix(u.x*.30,X.x/gs+.5,wide)+cam.x*2.,1.-(1.-v+.03-S*.05)/big/gs-cam.y*1.5);
float up=clamp((.99-b.y)*2.6,0.,1.);b.x+=up*up*(.013*sin(T*1.5+b.x*9.)+.007*sin(T*2.9+b.x*23.));
if(b.y>0.&&b.y<1.){vec4 gr=texture2D(G,b);c=mix(c,light(gr.rgb,mix(.6,1.,N))*mix(1.,.8,N),gr.a);}
c+=(h1(gl_FragCoord.xy+fract(T))-.5)*.012;gl_FragColor=vec4(c,1.);}`;

// Petals by day, fireflies at night, and a few birds: small shapes over the picture.
const PV = `attribute vec2 p;attribute vec4 s;uniform vec2 R,M;uniform float T,N,P,Q;varying vec2 o;varying vec4 z;varying float vA;
void main(){float a=R.x/R.y;vec2 c;float w,r;
if(s.w>.5){float g=fract(T/46.+Q);vec2 off=vec2(-s.x*.10,(s.y-.5)*.09)+vec2(0.,.008*sin(T*1.3+s.z*9.));c=vec2(-.15+g*1.4,.79+.05*sin(g*7.))+off;w=mix(.013,.02,s.z);r=.12*sin(T*.7+s.z*5.);vA=(1.-N)*.8*step(1.,a)*smoothstep(.5,.62,c.x);}
else{float dp=.35+s.z*.9,t=T*(.020+.022*s.z);c=vec2(fract(s.x+t*1.5+.03*sin(T*.8*dp+s.y*20.))*1.2-.1,1.08-fract(s.y+t)*1.2+.02*sin(T*1.1+s.x*30.));
vec2 f=vec2(fract(s.x+.02*sin(T*.35+s.y*40.)),.05+.5*s.y+.03*sin(T*.5+s.x*40.));c=mix(c,f,step(.5,N));c.x+=(M.x*.02-P*.09)*dp;w=mix(.006+.011*s.z,.012+.012*s.z,step(.5,N));r=T*(.6+s.z)*(s.x>.5?1.:-1.)+s.y*6.;
vA=mix(.92,.5+.5*sin(T*(1.+s.z)+s.x*50.),step(.5,N))*abs(N*2.-1.);}
o=p;z=vec4(s.xyz,s.w);vec2 k=p*w;if(s.w<.5&&N<.5)k.y*=.45+.55*abs(sin(T*(1.1+s.z)+s.x*9.));k=mat2(cos(r),-sin(r),sin(r),cos(r))*k;
gl_Position=vec4((c+k/vec2(a,1.))*2.-1.,0.,1.);}`;
const PF = `precision highp float;varying vec2 o;varying vec4 z;varying float vA;uniform float T,N;uniform vec3 C[4];
void main(){float k;vec3 c;
if(z.w>.5){float fl=sin(T*(7.+z.z*2.)+z.y*30.)*.55,x=abs(o.x),y=o.y-x*fl*(1.4-x)+.12*x;k=smoothstep(.13,.05,abs(y)+x*.05)*smoothstep(1.,.8,x);c=mix(C[0],vec3(.2,.14,.28),.5);}
else if(N>.5){float e=length(o);k=exp(-e*e*9.)+smoothstep(.22,.08,e);c=vec3(1.,.86,.45);k=min(k,1.)*smoothstep(1.,.7,e);}
else{float w=.62*sqrt(max(0.,1.-o.x*o.x))*(1.-.35*o.x);k=smoothstep(w,w-.14,abs(o.y))*smoothstep(1.,.9,abs(o.x))*(1.-smoothstep(.12,.0,abs(o.y))*step(.72,o.x));c=mix(mix(vec3(1.,.93,.93),C[1],.2+.2*z.z),vec3(1.),smoothstep(-.6,.8,o.y)*.45);}
k*=vA;gl_FragColor=vec4(c*k,k);}`;

let want = { ...LOOKS.safe, h: .31, n: 0, sad: 0, glad: 0 }, wake = () => {};
/** look: a name from LOOKS. price: moves the sun. */
export function sky(look, price) {
  want = { ...(LOOKS[look] || LOOKS.safe), h: .46 - .30 * Math.min(1, Math.max(0, (price - 180) / 440)), n: look === "night" ? 1 : 0, sad: look === "fall" || look === "crash" ? 1 : 0, glad: look === "rise" ? 1 : 0 }; wake();
}

let started = false;
export async function startSky() {
  if (started) return;
  started = true;
  const cv = document.createElement("canvas"); cv.id = "sky"; cv.setAttribute("aria-hidden", "true"); document.body.prepend(cv);
  const gl = cv.getContext("webgl", { alpha: false, antialias: false, depth: false, powerPreference: "low-power" });
  if (!gl) return cv.remove(); // the page's own soft gradient stays
  // Until a frame is really drawn, and whenever the context is lost, the canvas is not shown and the page's
  // own soft gradient is: a canvas without a picture can be black.
  let pictures = null, lost = false;
  cv.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; cv.classList.remove("on"); cv.hidden = true; });
  const still = matchMedia("(prefers-reduced-motion: reduce)"), now = { c: [...want.c], amt: want.amt, pan: want.pan, h: want.h, n: want.n, sad: want.sad, glad: want.glad, x: 0, y: 0, s: 0 };
  let cap = 2560, gap = 13, mx = 0, my = 0, last = 0, slow = 0, n = 0, id = 0, quiet = false;
  const size = () => { const k = Math.min(devicePixelRatio, cap / Math.max(innerWidth, innerHeight)); cv.width = Math.max(2, innerWidth * k | 0); cv.height = Math.max(2, innerHeight * k | 0); gl.viewport(0, 0, cv.width, cv.height); };
  pictures = await Promise.all([skyImg, lakeImg, towerImg, grassImg, robotImg].map((src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; }))).catch(() => null);
  if (!pictures) return cv.remove();
  // Programs, shapes and pictures on the graphics card; made again if the browser takes them away.
  let gpu = null;
  const build = () => {
    if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < Math.max(...pictures.map((i) => i.width))) return false;
    const program = (v, f) => { const p = gl.createProgram(); for (const [t, src] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error("sky", gl.getShaderInfoLog(s)); gl.attachShader(p, s); } gl.linkProgram(p); return p; };
    const scene = program(QUAD, FRAG), bits = program(PV, PF);
    if (![scene, bits].every((p) => gl.getProgramParameter(p, gl.LINK_STATUS))) return false;
    const names = ["R", "T", "H", "N", "M", "S", "A", "P", "C", "Q", "K", "L", "W", "G", "D", "J", "B"], at = (p) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])), U = at(scene), V = at(bits);
    const full = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, full); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const dots = []; let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 46; i++) { const s = [rnd(), rnd(), rnd(), i > 38 ? 1 : 0]; for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) dots.push(x, y, ...s); }
    const small = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, small); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dots), gl.STATIC_DRAW);
    pictures.forEach((im, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, i ? gl.CLAMP_TO_EDGE : gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, i === 4 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); if (i === 4) gl.generateMipmap(gl.TEXTURE_2D);
    });
    if (gl.getError() !== gl.NO_ERROR) return false; // a picture that did not arrive would be drawn black
    gl.useProgram(scene); [U.K, U.L, U.W, U.G, U.B].forEach((u, i) => gl.uniform1i(u, i)); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gpu = { scene, bits, U, V, full, small, dots };
    return true;
  };
  if (!build()) return cv.remove();
  const draw = (ms, dt) => {
    if (lost || gl.isContextLost()) return;
    const { scene, bits, U, V, full, small, dots } = gpu;
    const go = (k) => (dt ? 1 - Math.exp(-dt * k) : 1), t = ms / 1000 + 40, e = go(2.6);
    now.c = now.c.map((v, i) => v + (want.c[i] - v) * e); now.amt += (want.amt - now.amt) * e; now.n += (want.n - now.n) * e; now.pan += (want.pan - now.pan) * go(1.9); now.h += (want.h - now.h) * go(4); now.sad += (want.sad - now.sad) * go(6); now.glad += (want.glad - now.glad) * go(6);
    now.x += (mx - now.x) * go(3); now.y += (my - now.y) * go(3); now.s += (Math.min(1, scrollY / 900) - now.s) * go(6);
    for (const [p, u] of [[scene, U], [bits, V]]) {
      gl.useProgram(p); gl.uniform2f(u.R, cv.width, cv.height); gl.uniform1f(u.T, t); gl.uniform1f(u.N, now.n); gl.uniform2f(u.M, now.x, now.y); gl.uniform1f(u.P, now.pan); gl.uniform3fv(u.C, now.c);
      if (p === scene) { gl.uniform1f(u.H, now.h); gl.uniform1f(u.S, now.s); gl.uniform1f(u.A, now.amt); gl.uniform1f(u.D, now.sad); gl.uniform1f(u.J, now.glad); gl.disable(gl.BLEND); gl.bindBuffer(gl.ARRAY_BUFFER, full); const i = gl.getAttribLocation(p, "p"); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 2, gl.FLOAT, false, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); }
      else { gl.uniform1f(u.Q, .25); gl.enable(gl.BLEND); gl.bindBuffer(gl.ARRAY_BUFFER, small); const i = gl.getAttribLocation(p, "p"), j = gl.getAttribLocation(p, "s"); gl.enableVertexAttribArray(i); gl.enableVertexAttribArray(j); gl.vertexAttribPointer(i, 2, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(j, 4, gl.FLOAT, false, 24, 8); gl.drawArrays(gl.TRIANGLES, 0, dots.length / 6); gl.disableVertexAttribArray(j); }
    }
    cv.classList.add("on");
  };
  /** A frame now, with nothing moved on: a canvas that was just resized is empty until one is drawn. */
  const paint = () => (still.matches || quiet ? draw(0, 0) : draw(last || performance.now(), 1e-6));
  const loop = (t) => {
    id = requestAnimationFrame(loop); const d = t - last; if (d < gap) return; last = t; draw(t, Math.min(.1, d / 1000));
    // On a slow computer: fewer pictures a second, then a little smaller, then a sharp still.
    if (d < 500 && ++n === 90) { if (slow > 45) { if (gap < 30) gap = 30; else if (cap > 1600) { cap = 1600; size(); } else { cap = 2560; size(); cancelAnimationFrame(id); id = 0; quiet = true; } paint(); } n = slow = 0; } else if (d > gap + 27) slow++;
  };
  wake = () => { if (still.matches || quiet) requestAnimationFrame(() => draw(0, 0)); };
  const go = () => { cancelAnimationFrame(id); id = 0; if (lost) return; if (still.matches || quiet) wake(); else if (!document.hidden) id = requestAnimationFrame(loop); };
  size(); go(); addEventListener("resize", () => { size(); paint(); }); document.addEventListener("visibilitychange", go); still.addEventListener("change", go);
  cv.addEventListener("webglcontextrestored", () => {
    if (!build()) return cv.remove();
    lost = false; cv.hidden = false; size(); go();
  });
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") { mx = e.clientX / innerWidth * 2 - 1; my = e.clientY / innerHeight * 2 - 1; } }, { passive: true });
}
