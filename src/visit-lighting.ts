import * as THREE from "three";
import { InstanceUpdates } from "./instance-updates.ts";
import { VisitFinish } from "./visit-finish.ts";

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const frames = 84;
const stride = 6;
export const trayCount = 240;
export const sampleCount = 226;

export function rackId(lane: number, row: number) {
  const l = clamp(lane, -2, 2);
  return l <= 0 ? (l + 2) * 40 + clamp(row + 19, 0, 39)
    : 120 + (l - 1) * 60 + clamp(row + 39, 0, 59);
}

/** Local Blender transforms up to the flare. Leave extraction and all interaction
 * to the web rig. Positive Blender Y points towards negative web Z. */
export class VisitLighting {
  readonly finish: VisitFinish;
  insert?: THREE.CanvasTexture;
  focus = 0;
  aperture = 0;
  readonly program: string;
  private readonly eye: Float32Array;
  private readonly transforms: DataView;
  private indices?: InstanceUpdates;
  private t = 0;
  blend = 0;
  constructor(data: ArrayBuffer, offset: number) {
    offset = Math.ceil(offset / 4) * 4;
    this.eye = new Float32Array(data, offset, frames * 8);
    offset += this.eye.byteLength;
    this.transforms = new DataView(data, offset, trayCount * frames * stride);
    offset += this.transforms.byteLength;
    const size = new DataView(data, offset).getUint32(0, true);
    this.finish = new VisitFinish(new Uint8Array(data, offset + 4, size));
    offset += 4 + size;
    const code = new TextDecoder().decode(new Uint8Array(data, offset));
    if (!code.startsWith("float v0=") || !code.endsWith(";")) throw Error("Invalid Visit lighting");
    this.program = shader.replace("/* emission */", code);
  }
  attach(tray: THREE.BufferGeometry, capacity: number) {
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1)
      .setUsage(THREE.DynamicDrawUsage);
    if (this.indices) attribute.array.set(this.indices.attribute.array);
    tray.setAttribute("visitId", attribute);
    this.indices = new InstanceUpdates(attribute);
  }
  index(i: number, lane: number, row: number) {
    this.indices!.scalar(i, rackId(lane, row));
  }
  commit() { return this.indices!.commit(); }
  update(frame: number | null) {
    this.t = clamp((frame ?? 756) - 673, 0, frames - 1);
    this.blend = 1 - smoothstep(this.t, 71, 83);
  }
  camera(position: THREE.Vector3, aim: THREE.Vector3, fov: number, aspect: number, z: number) {
    const sample = (i: number) => lerp(this.eye[8 * Math.floor(this.t) + i],
      this.eye[8 * Math.ceil(this.t) + i], this.t % 1);
    const origin = new THREE.Vector3(sample(0), sample(2) - 4.6, z - sample(1));
    const a = sample(3), b = sample(4);
    const forward = new THREE.Vector3(-Math.sin(a) * Math.sin(b), -Math.cos(a), -Math.sin(a) * Math.cos(b));
    position.lerp(origin, this.blend);
    aim.lerp(origin.addScaledVector(forward, sample(6)), this.blend);
    const gate = 36 / (16 / 9) / Math.min(1, aspect);
    const focal = sample(5) / 1000;
    this.focus = sample(6);
    // Thin lens circle of confusion. The outermost Bokeh ring is at 0.4 UV.
    this.aperture = focal ** 2 / (sample(7) * (this.focus - focal) * this.focus * .036 * .8);
    return lerp(fov, THREE.MathUtils.radToDeg(2 * Math.atan(gate / (2 * sample(5)))), this.blend);
  }
  pose(obj: THREE.Object3D, lane: number, row: number, z: number) {
    const data = this.transforms;
    const start = rackId(lane, row) * frames * stride;
    const i = start + Math.floor(this.t) * stride, j = start + Math.ceil(this.t) * stride;
    const k = this.t % 1;
    const w = data.getUint8(i + 4);
    if (!w) return false;
    const sx = lerp(w, data.getUint8(j + 4) || w, k) / 768 + .75;
    const sy = lerp(data.getUint8(i + 5), data.getUint8(j + 5), k) / 768 + .5;
    const x = lerp(data.getInt16(i, true), data.getInt16(j, true), k) / 2048;
    const y = lerp(data.getInt16(i + 2, true), data.getInt16(j + 2, true), k) / 512;
    // A wider display can see beyond the film gate. Continue the outer rails.
    const extra = row - clamp(row, lane > 0 ? -39 : -19, 20);
    obj.position.x = lerp(obj.position.x, x + 5.2 * (lane - clamp(lane,-2,2)), this.blend);
    obj.position.z = lerp(obj.position.z, z - y - .166 * sy + extra * .448, this.blend);
    obj.scale.x = lerp(obj.scale.x, sx, this.blend);
    obj.scale.z = lerp(obj.scale.z, sy, this.blend);
    return true;
  }
}

// The lifted shell and the instanced tray must look up the same exposure
// even halfway through a drag. Both origins are in the moving rack's space.
export const railExposure = `
    float x=clamp(rail.x,-2.,2.);
    float i=floor(x), j=ceil(x);
    float a=i<=0.?(i+2.)*40.+clamp(rail.y+19.,0.,39.):120.+(i-1.)*60.+clamp(rail.y+39.,0.,59.);
    float b=j<=0.?(j+2.)*40.+clamp(rail.y+19.,0.,39.):120.+(j-1.)*60.+clamp(rail.y+39.,0.,59.);
    visitExposure=mix(texture2D(visitLight,vec2((.5+t)/226.,(a+.5)/240.)),
      texture2D(visitLight,vec2((.5+t)/226.,(b+.5)/240.)),fract(x));
    visitShelf=rail;
`;

export const rackVertex = `
  visitCoord=vec3((position.x+2.502)/5.002,(.1792-position.z)/.3142,position.y/3.7023);
  visitScreen=gl_Position;
  visitLayer=visitPart;
  visitDark=archiveTheme;
  float l=visitId<120.?floor(visitId/40.)-2.:floor((visitId-120.)/60.)+1.;
  float r=visitId<120.?mod(visitId,40.)-19.:mod(visitId-120.,60.)-39.;
  visitShelf=vec2(l,r);
  float t=visitTime-673.-.5*max(0.,visitTime-771.);
  visitExposure=texture2D(visitLight,vec2((.5+t)/226.,(visitId+.5)/240.));
  if(visitOpening<.5){
    // In the looping scene the selection can change in mid-drag. Sample the
    // bank at the actual rail position so the whole rack doesn't flash.
    vec2 rail=vec2(instanceMatrix[3].x/5.2,(instanceMatrix[3].z+2.17)/visitPitch);
    ${railExposure}
  }
`;

const shader = `
uniform bool visitStandard;
uniform sampler2D visitInsert;
uniform vec3 visitInk;
float safeRatio(float x,float y){return y==0.?0.:x/y;}
vec3 laminateNodes(int part,vec3 generated,vec3 windowCoord,vec4 exposure,float objectIndex){
  /* emission */
}
vec3 laminate(){
  int part=int(visitLayer+.5);
  vec2 uv=.5+.5*visitScreen.xy/visitScreen.w;
  float id=max(0.,visitShelf.y+16.)+64.*step(.5,abs(visitShelf.x));
  vec4 e=visitExposure;
  e.a=mix(1.,e.a,visitOpening);
  vec3 c=laminateNodes(part,visitCoord,vec3(uv,0.),e,id);
  if(part==0 && visitCoord.y<.1 && visitTime>=681.+float(visitShelf.x==0.) && visitTime<738.
      && visitShelf.x>=0. && visitShelf.y>=-19. && visitShelf.y<=4.) {
    vec2 paper=(visitCoord.xz*vec2(5.002,3.7023)-vec2(.523,3.082))/vec2(.58,.29);
    c=mix(c,visitInk,texture2D(visitInsert,paper).a);
  }
  if(visitStandard)return c;
  // The project is Standard, while the rest of the web scene goes through
  // Three's ACES fit. Undo both matrices, not just its scalar fit.
  const mat3 before=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777);
  const mat3 after=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
  vec3 light=inverse(before)*unmap(inverse(after)*c);
  vec3 dark=vec3(.037,.049,.055)*(.24+1.34*c.g);
  if(part==3||part==4) dark=vec3(.239,.118,.047);
  return mix(light,mix(dark,vec3(.84,.435,.12),.61*(1.-e.a)/.84),visitDark);
}
`;
