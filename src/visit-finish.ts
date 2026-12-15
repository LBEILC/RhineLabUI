import * as THREE from "three";
import type { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// Visit / porcelain.py uses piecewise linear tracks and display-space washes.
// Share OutputPass so lettering in the DOM stays outside the photographic finish.
type Track = [number, number][];
function at(track: Track, f: number) {
  if (f <= track[0][0]) return track[0][1];
  for (let i = 1; i < track.length; i++) {
    const [b, y] = track[i], [a, x] = track[i - 1];
    if (f <= b) return THREE.MathUtils.lerp(x, y, (f - a) / (b - a));
  }
  return track[track.length - 1][1];
}
const stops = [0,65,98,131,159,178,192,203,212,219,226,229,237,246,255];
const factor = [0,.435,.684,.829,.929,1,1,1,1,.70,.315,0,.232,.13,0];
const weight = [0,.61,.85,.92,1,1,1,1,.874,.58,.32,0,.39,.28,0];

export class VisitFinish {
  readonly ink = new THREE.Vector3();
  readonly trail = new THREE.Vector2();
  readonly standard = { value: false };
  readonly wall: THREE.Mesh;
  private readonly well = new THREE.Vector3();
  private readonly keys: Track[];
  private readonly controls = new Float32Array(21);
  private readonly grade = new THREE.DataTexture(new Uint8Array(256 * 4), 256, 1);
  private readonly amount = { value: 0 };
  private last = -1;
  constructor(data: Uint8Array) {
    const { channels, wall } = JSON.parse(new TextDecoder().decode(data));
    this.keys = channels;
    if (this.keys.length !== 29 || wall.length !== 4) throw Error("Unexpected Visit finish");
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(wall.flat(), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { well: { value: this.well } },
      vertexShader: `
        varying vec4 clip;
        void main(){ clip=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position=clip; }`,
      fragmentShader: `
        varying vec4 clip;
        uniform vec3 well;
        void main(){
          vec2 xy=.5+.5*clip.xy/clip.w-well.xy;
          float level=well.z*exp(-dot(vec2(21.,2.84),xy*xy));
          gl_FragColor=vec4(mix(vec3(.822786,.783538,.760525),vec3(.226966,.097587,.039546),level),1.);
        }`,
    });
    this.wall = new THREE.Mesh(geometry, material);
    this.wall.name = "Visit / light well";
    this.wall.visible = false;
    this.grade.minFilter = this.grade.magFilter = THREE.LinearFilter;
    this.grade.needsUpdate = true;
  }
  install(pass: OutputPass) {
    Object.assign(pass.uniforms, {
      porcelain: { value: this.controls },
      grade: { value: this.grade },
      gateAmount: this.amount,
      visitStandard: this.standard,
    });
    const mat = pass.material;
    mat.fragmentShader = mat.fragmentShader
      .replace("void main() {", finish + "\nvoid main() {")
      .replace("gl_FragColor.rgb = ACESFilmicToneMapping", "if(!visitStandard) gl_FragColor.rgb = ACESFilmicToneMapping")
      .replace("gl_FragColor = sRGBTransferOETF( gl_FragColor );", `
        gl_FragColor = sRGBTransferOETF( gl_FragColor );
        if(gateAmount>0.)gl_FragColor.rgb=mix(gl_FragColor.rgb,printStock(gl_FragColor.rgb),gateAmount);
      `);
    mat.needsUpdate = true;
  }
  update(frame: number | null, dark: number, softness: THREE.Vector4, hero = false) {
    const amount = frame === null ? 0 : hero ? 1 : 1 - THREE.MathUtils.smoothstep(frame, 815, 841);
    this.amount.value = amount * (1 - dark);
    this.trail.set(0, 0);
    if (!amount || frame === null) return;
    if (frame < 756) {
      this.well.set(at(this.keys[24],frame),at(this.keys[25],frame),at(this.keys[26],frame));
      this.trail.set(at(this.keys[27],frame),at(this.keys[28],frame)).multiplyScalar(1.25);
    }
    const p = this.controls;
    if (frame !== this.last) {
      this.last = frame;
      for (let i = 0; i < p.length; i++) p[i] = at(this.keys[i], frame);
      this.ink.set(at(this.keys[21], frame), at(this.keys[22], frame), at(this.keys[23], frame));
      if (frame > 681) p[1] = 0;
      if (frame < 676) p[5] = 0;
      // Tone curve and green-channel dye weight in a single 1D table.
      const dst = this.grade.image.data!;
      const pulse = (i: number) => (stops[i] - p[14]) * p[13] * factor[i] + p[15] * weight[i];
      for (let x = 0, i = 0; x < 256; x++) {
        while (x > stops[i + 1]) i++;
        const t = (x - stops[i]) / (stops[i + 1] - stops[i]);
        dst[x*4] = THREE.MathUtils.clamp(Math.round(x + THREE.MathUtils.lerp(pulse(i),pulse(i+1),t)),0,255);
        dst[x*4+1] = Math.round(255*THREE.MathUtils.lerp(weight[i],weight[i+1],t));
      }
      this.grade.needsUpdate = true;
    }
    // Gaussian core and broad veil share the existing 41 Bokeh samples.
    const focus = amount * (1 - THREE.MathUtils.smoothstep(frame, 750, 779));
    softness.x = THREE.MathUtils.lerp(softness.x, p[2] + p[3] * 8.34, focus);
    softness.y = THREE.MathUtils.lerp(softness.y, 5.21 * p[5], focus);
    softness.w *= 1 - amount;
  }
  dispose() { this.grade.dispose(); }
}

const finish = `
uniform bool visitStandard;
uniform float porcelain[21];
uniform float gateAmount;
uniform sampler2D grade;
float spot(vec2 xy, vec2 widths){
  vec2 q=xy/widths;
  return exp(-dot(q,q));
}
vec2 dye(float v){return texture2D(grade,vec2((.5+255.*v)/256.,.5)).rg;}
vec3 printStock(vec3 c){
  vec2 p=vec2(vUv.x,1.-vUv.y)*vec2(1920.,1080.);
  float sky=smoothstep(0.,1.184,p.x*.000418-p.y*.000641-porcelain[0]+.657);
  c=mix(c,vec3(252.,252.,251.)/255.,sky*.915*porcelain[1]);
  vec2 flash=p-vec2(porcelain[6],porcelain[7]);
  float glow=spot(flash,vec2(179.,163.))*.153+spot(flash+vec2(255.,-307.),vec2(216.,211.))*.092;
  c=mix(c,vec3(255.,218.,157.)/255.,glow*porcelain[8]);
  vec2 lamp=p-vec2(porcelain[9],porcelain[10]);
  c=mix(c,vec3(253.,214.,151.)/255.,porcelain[11]*spot(lamp,vec2(123.,175.)));
  c=mix(c,vec3(250.,201.,143.)/255.,porcelain[12]*spot(lamp+vec2(1.,20.),vec2(46.,122.)));
  c=vec3(dye(c.r).r,dye(c.g).r,dye(c.b).r);
  c+=dye(c.g).g*porcelain[16]*vec3(2.4-porcelain[13]*4.45,0.,porcelain[13]*4.05-1.66)/255.;
  c=mix(c,vec3(235.,223.,213.)/255.,porcelain[19]*spot(p-vec2(porcelain[17],porcelain[18]),vec2(757.,530.)));
  return mix(c,vec3(230.,223.,219.)/255.,porcelain[20]*spot(p-vec2(362.,401.),vec2(684.,514.)));
}
`;
