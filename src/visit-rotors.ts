import * as THREE from "three";
import type { VisitHero } from "./visit-hero";

// See art/extract_rotors.py. The data are the evaluated meshes, not
// cross-section approximations. Splits only occur at material boundaries.
export class VisitRotors {
  hero?: VisitHero;
  readonly groups: THREE.BufferGeometry[] = [];
  readonly ramps: THREE.DataTexture;
  readonly counts: { meshes: number; curves: number; materials: number; triangles: number };

  constructor(buffer: ArrayBuffer) {
    const head = new DataView(buffer);
    if (head.getUint32(0) !== 0x524c5231) throw Error("Unexpected Visit rotor file");
    const meshes = head.getUint32(4, true), curves = head.getUint32(8, true);
    const materials = head.getUint32(12, true);
    const size = 2 * 256 * materials * 4;
    this.ramps = new THREE.DataTexture(new Uint8Array(buffer, 16, size), 256, materials * 2);
    this.ramps.minFilter = this.ramps.magFilter = THREE.LinearFilter;
    this.ramps.needsUpdate = true;
    let offset = size + 16, triangles = 0;
    for (let layer = 0; layer < 2; layer++) {
      const count = head.getUint32(offset, true), length = head.getUint32(offset + 4, true);
      offset += 8;
      const positions = new Float32Array(count * 3), generated = new Uint16Array(count * 3);
      const material = new Uint8Array(count * 2);
      for (let i = 0; i < count; i++, offset += 14) {
        for (let j = 0; j < 3; j++) {
          positions[3 * i + j] = head.getInt16(offset + j * 2, true) / 8000;
          generated[3 * i + j] = head.getUint16(offset + 8 + j * 2, true);
        }
        material[2 * i] = head.getUint8(offset + 6);
        material[2 * i + 1] = head.getUint8(offset + 7);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geo.setAttribute("generated", new THREE.BufferAttribute(generated, 3, true));
      geo.setAttribute("coating", new THREE.BufferAttribute(material, 2));
      const indices = new Uint32Array(buffer, offset, length);
      geo.setIndex(new THREE.BufferAttribute(indices, 1));
      // dock.py uses a compressed sheet. Compensate for the eye-height change
      // when fitting its full depth between the interactive cover and backing.
      geo.translate(0, -.102, 0);
      this.groups.push(geo);
      triangles += length / 3;
      offset += length * 4;
    }
    if (offset !== buffer.byteLength) throw Error("Unexpected rotor geometry length");
    this.counts = { meshes, curves, materials, triangles };
  }

  attach(group: THREE.Group, viewer = false) {
    return this.groups.map((geometry, i) => {
      const mesh = new THREE.Mesh(viewer ? geometry.clone() : geometry, new THREE.MeshBasicMaterial());
      mesh.userData.surface = "Visit_Rotor";
      mesh.userData.assemblyPart = i ? "optical-lenses" : "optical-core";
      mesh.name = i ? "Visit / lenses" : "Visit / drums";
      mesh.renderOrder = 24 + i;
      group.add(mesh);
      return mesh;
    });
  }

  // In the viewer the cover and reels can be metres apart. From the rear
  // the lid is behind the reels, so its transmission capture must exclude
  // them. Draw them over the glass, still depth-tested against the backing.
  orderForView(reels: THREE.Mesh[], eyeZ: number) {
    if (!this.hero) return;
    for (const [i, mesh] of reels.entries()) {
      const rear = eyeZ < (mesh.parent?.position.z ?? 0) + .07;
      const material = mesh.material as THREE.MeshBasicMaterial;
      material.forceSinglePass = true;
      material.transparent = rear;
      mesh.renderOrder = rear ? 25 - i : 24 + i;
    }
  }
  prepare(mesh: THREE.Mesh) {
    // Three's glass captures only the opaque queue. Accumulate transmitted
    // emission there, after the substrate and before the cover samples it.
    const mat = new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: this.hero ? THREE.OneFactor : THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    mesh.material = mat;
    const amount = mesh.userData.appearance = { value: 0 };
    const night = mesh.userData.themeAmount = { value: 0 };
    mat.customProgramCacheKey = () => "visit-rotor";
    mat.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, {
        visitPigments: { value: this.ramps }, materialCount: { value: this.counts.materials },
        showReels: amount, night,
      });
      shader.vertexShader = varying + "attribute vec3 generated; attribute vec2 coating;\n" +
        shader.vertexShader.replace("#include <project_vertex>", `
          #include <project_vertex>
          coord=generated;
          pigment=coating;
          ray=normalize((-mvPosition.xyz)*mat3(modelViewMatrix));
          point=position;
        `);
      shader.fragmentShader = varying + (this.hero?.rotor(shader) ?? optics) + shader.fragmentShader.replace(
        "#include <opaque_fragment>", "gl_FragColor=rotor();",
      );
    };
  }
}

const varying = `
varying vec3 coord,ray,point;
varying vec2 pigment;
`;

const optics = `
uniform sampler2D visitPigments;
uniform float materialCount,showReels,night;
vec4 rotor(){
  vec2 unit=coord.xy*2.-1.;
  float r=length(unit);
  float k=floor(pigment.y+.5);
  vec3 n=normalize(cross(dFdx(point),dFdy(point)));
  float a=smoothstep(.43,.96,length(ray.xy));
  float u=r;
  if(k==4.)u=coord.z;
  if(k==5.)u=.627-.508*atan(unit.y,-unit.x);
  if(k==6.)u=.5+.48*dot(n,vec3(.65,.72,.235));
  vec2 st=vec2((.5+255.*clamp(u,0.,1.))/256.,(.5+2.*pigment.x)/(2.*materialCount));
  vec4 face=texture2D(visitPigments,st);
  vec4 slope=texture2D(visitPigments,st+vec2(0.,.5/materialCount));
  if(k==1.||k==2.)a=mix(k==1.?.162:.122,1.,a);
  vec4 c=mix(face,slope,a);
  if(k==1.||k==2.){
    // acetate.py: moving softbox and two lobes over the generated radius.
    vec2 axis=normalize(unit);
    float wave=sin(dot(coord,vec3(5.43,6.14,.22))+1.8+3.2*ray.x);
    float flash=pow(max(wave,0.),3.47)*.052;
    float cloud=sin(dot(coord.xy,vec2(13.,17.))+sin(28.*coord.y)*.84);
    flash+=pow(max(dot(axis,normalize(vec2(-.32,-.94)+ray.xy)),0.),6.)*(k==1.?.069:.027);
    c.rgb=mix(c.rgb*(1.+.048*cloud),vec3(.91,.89,.85),flash);
    c.a+=.068*pow(max(dot(axis,vec2(-.72,.69)),0.),3.1);
  }
  // The film uses Standard, the web renderer has one final ACES pass.
  // Precondition the emitted light so the dark channels aren't washed out.
  vec3 rgb=clamp(c.rgb,vec3(.004),vec3(.963));
  vec3 den=1.-.983729*rgb, num=.0245786-.432951*rgb;
  vec3 linear=(.6/1.05)*(-num+sqrt(num*num+4.*den*(.238081*rgb+.000090537)))/(2.*den);
  linear=mix(linear,c.rgb,.98*smoothstep(.63,.88,c.g));
  c.rgb=mix(linear,c.rgb*vec3(.59,.65,.73)+.018,night);
  c.a=clamp(c.a,0.,1.)*showReels;
  return c;
}
`;
