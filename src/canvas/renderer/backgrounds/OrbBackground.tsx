import { useEffect, useRef } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass }      from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { AfterimagePass }  from "three/examples/jsm/postprocessing/AfterimagePass.js";
import { OutputPass }      from "three/examples/jsm/postprocessing/OutputPass.js";
import { useVoice }        from "../../../voice/VoiceContext";

// ── Ashima 3D simplex noise (verbatim from original) ────────────────────────
const GLSL_NOISE = `
vec3 _mod289(vec3 x){return x-floor(x*(1./289.))*289.;}
vec4 _mod289(vec4 x){return x-floor(x*(1./289.))*289.;}
vec4 _perm(vec4 x){return _mod289(((x*34.)+1.)*x);}
float snoise(vec3 v){
  const vec2 C=vec2(1./6.,1./3.);
  const vec4 D=vec4(0.,.5,1.,2.);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=_mod289(i);
  vec4 p=_perm(_perm(_perm(i.z+vec4(0.,i1.z,i2.z,1.))+i.y+vec4(0.,i1.y,i2.y,1.))+i.x+vec4(0.,i1.x,i2.x,1.));
  float n_=.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.+1.;
  vec4 s1=floor(b1)*2.+1.;
  vec4 sh=-step(h,vec4(0.));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=inversesqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);
  m=m*m;
  return 42.*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
`;

const VERT = `
${GLSL_NOISE}
uniform float uTime; uniform float uAudio; uniform float uBreathe;
uniform float uState; uniform float uFluid;
varying vec3 vNormal; varying vec3 vPos; varying float vN;
void main(){
  float n1=snoise(position*0.6+uTime*0.10)*0.14*uFluid;
  float n2=snoise(position*1.8+uTime*0.32)*0.055;
  float n3=snoise(position*4.5+uTime*0.90)*0.018;
  float proc=step(1.5,uState)*step(uState,2.5);
  n3+=proc*snoise(position*7.0+uTime*2.8)*0.03;
  float disp=(n1+n2+n3)*(1.0+uBreathe*0.09)+uAudio*0.42;
  vN=disp;
  vec3 displaced=position+normal*disp;
  vNormal=normalize(normalMatrix*normal);
  vPos=(modelMatrix*vec4(displaced,1.0)).xyz;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(displaced,1.0);
}`;

const FRAG = `
uniform float uTime; uniform float uAudio; uniform float uState;
uniform vec3 uCoreColor; uniform vec3 uEdgeColor; uniform float uGlow;
varying vec3 vNormal; varying vec3 vPos; varying float vN;
void main(){
  vec3 V=normalize(cameraPosition-vPos);
  float fresnel=pow(1.0-max(dot(vNormal,V),0.0),2.8);
  vec3 mid=mix(uCoreColor,uEdgeColor,0.5);
  vec3 col=mix(uCoreColor,mid,smoothstep(0.0,0.5,fresnel));
  col=mix(col,uEdgeColor,smoothstep(0.4,1.0,fresnel));
  float isSpeaking=step(2.5,uState);
  vec3 speakColor=mix(uEdgeColor,vec3(0.6,0.9,1.0),0.4);
  col=mix(col,speakColor,isSpeaking*uAudio*0.5);
  float shimmer=smoothstep(0.05,0.25,vN);
  col+=uEdgeColor*shimmer*uGlow*0.6;
  float scan=sin(vPos.y*55.0+uTime*1.4)*0.018+0.982;
  col*=scan;
  gl_FragColor=vec4(col,0.88+fresnel*0.12);
}`;

function makeCircleTex(): THREE.CanvasTexture {
  const size = 64;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const r = size / 2;
  const g = ctx.createRadialGradient(r, r, 0, r, r, r);
  g.addColorStop(0.0, "rgba(255,255,255,1.0)");
  g.addColorStop(0.4, "rgba(255,255,255,0.8)");
  g.addColorStop(1.0, "rgba(255,255,255,0.0)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

export function OrbBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { isSpeaking, isListening, sessionState } = useVoice();
  const voiceRef = useRef({ isSpeaking, isListening, sessionState });
  voiceRef.current = { isSpeaking, isListening, sessionState };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const W = canvas.offsetWidth, H = canvas.offsetHeight;

    // ── Renderer ─────────────────────────────────────────────────────────────
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;

    const scene  = new THREE.Scene();
    scene.background = new THREE.Color(0x00020a);
    const camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 100);
    camera.position.set(0, 0, 4.5);

    // ── Post-processing ───────────────────────────────────────────────────────
    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(W, H), 1.4, 0.5, 0.08);
    composer.addPass(bloom);
    const afterimage = new AfterimagePass(0.86);
    composer.addPass(afterimage);
    composer.addPass(new OutputPass());

    // ── Core orb ─────────────────────────────────────────────────────────────
    const orbMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime:      { value: 0 },
        uAudio:     { value: 0 },
        uBreathe:   { value: 0 },
        uState:     { value: 0 },
        uCoreColor: { value: new THREE.Color().setHSL(220 / 360, 0.90, 0.12) },
        uEdgeColor: { value: new THREE.Color().setHSL(190 / 360, 1.00, 0.52) },
        uGlow:      { value: 0.4 },
        uFluid:     { value: 1.0 },
      },
      vertexShader:   VERT,
      fragmentShader: FRAG,
      transparent: true,
    });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.0, 256, 256), orbMat));

    const glowMat = new THREE.MeshBasicMaterial({ color: 0x0033cc, transparent: true, opacity: 0.12, side: THREE.BackSide });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(0.72, 32, 32), glowMat));

    const coreLight = new THREE.PointLight(0x0055ff, 4.0, 8.0);
    scene.add(coreLight);

    // ── Particle clouds ───────────────────────────────────────────────────────
    const circleTex = makeCircleTex();
    const makeCloud = (count: number, rMin: number, rMax: number, color: number, size: number, opacity: number) => {
      const pos = new Float32Array(count * 3);
      const orig = new Float32Array(count * 3);
      const seed = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi   = Math.acos(2 * Math.random() - 1);
        const r     = rMin + Math.random() * (rMax - rMin);
        const x = r * Math.sin(phi) * Math.cos(theta);
        const y = r * Math.sin(phi) * Math.sin(theta);
        const z = r * Math.cos(phi);
        pos[i*3]=x;  pos[i*3+1]=y;  pos[i*3+2]=z;
        orig[i*3]=x; orig[i*3+1]=y; orig[i*3+2]=z;
        seed[i*3]=Math.random()*100; seed[i*3+1]=Math.random()*100; seed[i*3+2]=Math.random()*100;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos,  3));
      geo.setAttribute("orig",     new THREE.BufferAttribute(orig, 3));
      geo.setAttribute("seed",     new THREE.BufferAttribute(seed, 3));
      const mat = new THREE.PointsMaterial({ color, size, map: circleTex, alphaMap: circleTex, transparent: true, opacity, sizeAttenuation: true, blending: THREE.AdditiveBlending, depthWrite: false });
      const pts = new THREE.Points(geo, mat);
      pts.userData = { count };
      scene.add(pts);
      return pts;
    };
    const cloudInner = makeCloud(2400, 1.15, 1.8, 0x0077ff, 0.022, 0.65);
    const cloudMid   = makeCloud(3500, 1.8,  3.0, 0x0044cc, 0.014, 0.40);
    const cloudOuter = makeCloud(2000, 3.0,  4.8, 0x001a66, 0.008, 0.20);

    // ── Aurora streams ────────────────────────────────────────────────────────
    const makeAurora = (count: number, radius: number, heightRange: number, speed: number) => {
      const pos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        pos[i*3]   = Math.cos(a) * (radius + (Math.random()-0.5)*0.3);
        pos[i*3+1] = (Math.random()-0.5) * heightRange;
        pos[i*3+2] = Math.sin(a) * (radius + (Math.random()-0.5)*0.3);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({ color: 0x0033aa, size: 0.006, map: circleTex, alphaMap: circleTex, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false });
      const pts = new THREE.Points(geo, mat);
      pts.userData = { speed };
      scene.add(pts);
      return pts;
    };
    const auroras = [makeAurora(400, 3.8, 5.0, 0.003), makeAurora(300, 4.4, 3.5, -0.002)];

    // ── Animation loop ────────────────────────────────────────────────────────
    const clock = new THREE.Clock();
    let smoothAudio = 0, camAngle = 0, simPhase = 0, bloomBase = 1.4;
    let animId = 0;

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const dt = clock.getDelta();
      const t  = clock.getElapsedTime();

      // Map voice state → JAVIS state
      const v = voiceRef.current;
      let state = 0;
      if (v.isSpeaking)                state = 3;
      else if (v.isListening)          state = 1;
      else if (v.sessionState === "active") state = 2;

      // Simulated audio energy
      let rawAudio = 0;
      if (state === 3) { simPhase += dt * 2.8; rawAudio = 0.25 + 0.35 * Math.abs(Math.sin(simPhase * 1.2)) + (Math.random() < 0.04 ? Math.random() * 0.3 : 0); }
      else if (state === 2) rawAudio = 0.12 + 0.08 * Math.sin(t * 7);
      else if (state === 1) rawAudio = 0.04 + 0.03 * Math.sin(t * 2.5);
      smoothAudio += (rawAudio - smoothAudio) * 0.10;

      const breathe = (Math.sin(t * 0.78) + 1) * 0.5;

      orbMat.uniforms.uTime.value    = t;
      orbMat.uniforms.uAudio.value   = smoothAudio;
      orbMat.uniforms.uBreathe.value = breathe;
      orbMat.uniforms.uState.value   = state;

      const lightBase = 2.5 + breathe * 0.8;
      coreLight.intensity = lightBase + smoothAudio * 5.0;
      coreLight.color.setHSL(0.60 + smoothAudio * 0.04, 1.0, 0.55);
      glowMat.opacity = 0.08 + breathe * 0.06 + smoothAudio * 0.18;

      camAngle += 0.00015 + smoothAudio * 0.0003;
      camera.position.x = Math.sin(camAngle) * 0.4;
      camera.position.y = Math.sin(camAngle * 0.6) * 0.12;
      camera.lookAt(0, 0, 0);

      // Inner cloud drift
      const posA = cloudInner.geometry.attributes.position as THREE.BufferAttribute;
      const origA = cloudInner.geometry.attributes.orig as THREE.BufferAttribute;
      const seedA = cloudInner.geometry.attributes.seed as THREE.BufferAttribute;
      for (let i = 0; i < cloudInner.userData.count; i++) {
        const ox = origA.getX(i), oy = origA.getY(i), oz = origA.getZ(i);
        const sx = seedA.getX(i), sy = seedA.getY(i), sz = seedA.getZ(i);
        const dx = Math.sin(t*0.18+sx)*0.04 + Math.cos(t*0.09+sy)*0.02;
        const dy = Math.sin(t*0.13+sy)*0.04 + Math.cos(t*0.22+sz)*0.02;
        const dz = Math.sin(t*0.20+sz)*0.04 + Math.cos(t*0.15+sx)*0.02;
        const len = Math.sqrt(ox*ox+oy*oy+oz*oz);
        const push = smoothAudio * 0.25;
        posA.setXYZ(i, ox+dx+(ox/len)*push, oy+dy+(oy/len)*push, oz+dz+(oz/len)*push);
      }
      posA.needsUpdate = true;
      (cloudInner.material as THREE.PointsMaterial).opacity = 0.50 + smoothAudio * 0.35;

      // Mid cloud drift
      const posM = cloudMid.geometry.attributes.position as THREE.BufferAttribute;
      const origM = cloudMid.geometry.attributes.orig as THREE.BufferAttribute;
      for (let i = 0; i < cloudMid.userData.count; i++) {
        const ox = origM.getX(i), oy = origM.getY(i), oz = origM.getZ(i);
        posM.setXYZ(i, ox+Math.sin(t*0.09+ox)*0.03, oy+Math.cos(t*0.07+oy)*0.025, oz+Math.sin(t*0.11+oz)*0.03);
      }
      posM.needsUpdate = true;
      (cloudMid.material as THREE.PointsMaterial).opacity = 0.28 + smoothAudio * 0.20;

      cloudOuter.rotation.y += 0.0002;
      (cloudOuter.material as THREE.PointsMaterial).opacity = 0.14 + breathe * 0.05;

      auroras.forEach(a => {
        a.rotation.y += a.userData.speed;
        (a.material as THREE.PointsMaterial).opacity = 0.18 + breathe * 0.08;
      });

      bloom.strength = state === 3 ? bloomBase + 0.4 + smoothAudio * 1.2
                     : state === 2 ? bloomBase - 0.1 + Math.sin(t * 5) * 0.25
                     :               bloomBase + smoothAudio * 0.4;
      (afterimage as any).uniforms["damp"].value = state === 3 ? 0.91 : 0.86;

      composer.render();
    };

    animate();

    const ro = new ResizeObserver(() => {
      const w = canvas.offsetWidth, h = canvas.offsetHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      bloom.setSize(w, h);
    });
    ro.observe(canvas);

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      renderer.dispose();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 0 }}
    />
  );
}
