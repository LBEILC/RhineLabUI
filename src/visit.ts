import * as THREE from "three";
import { sampleCurve } from "./decryption";
import { VisitStock } from "./visit-stock";
import { VisitRotors } from "./visit-rotors";
import { VisitHero } from "./visit-hero";
import { VisitLighting, rackId, rackVertex, railExposure, trayCount, sampleCount } from "./visit-lighting";

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

const plates = import.meta.glob<string>(["../.tools/visit-stock.json", "../.tools/visit-hero.json"], {
  query: "?url", import: "default", eager: true,
});

// Geometry and shader parameters extracted by art/extract_visit.py. Optional on
// clean checkouts. These are object-local 1D color ramps, not film images.
const files = import.meta.glob<string>("../.tools/visit-*.bin", {
  query: "?url",
  import: "default",
  eager: true,
});
export async function loadVisit(filtering: number) {
  const plate = plates["../.tools/visit-stock.json"];
  const full = plate && files["../.tools/visit-rotors.bin"] &&
    new URLSearchParams(location.search).get("stock") !== "0";
  const useGraph = full && new URLSearchParams(location.search).get("lighting") !== "0";
  const url = (useGraph && files["../.tools/visit-lighting.bin"]) || files["../.tools/visit-daylight.bin"];
  if (!url) return;
  const heroUrl = useGraph && new URLSearchParams(location.search).get("hero") !== "0"
    && plates["../.tools/visit-hero.json"];
  const [res, stock, rotors, hero] = await Promise.all([
    fetch(url),
    full ? fetch(plate).then(r => r.json()) : undefined,
    full ? fetch(files["../.tools/visit-rotors.bin"]).then(r => r.arrayBuffer()) : undefined,
    heroUrl ? fetch(heroUrl).then(r => r.json()) : undefined,
  ]);
  if (!res.ok) throw Error("Visit data unavailable");
  const visit = new Visit(await res.arrayBuffer());
  if (stock && rotors) {
    const cassette = visit.lighting && hero ? new VisitHero(hero, visit) : undefined;
    visit.stock = new VisitStock(stock, filtering, cassette);
    if (visit.lighting) visit.lighting.insert = visit.stock.insert();
    visit.rotors = new VisitRotors(rotors);
    visit.rotors.hero = cassette;
  }
  return visit;
}

export class Visit {
  readonly lighting?: VisitLighting;
  stock?: VisitStock;
  rotors?: VisitRotors;
  readonly tray: THREE.BufferGeometry;
  readonly reels: THREE.BufferGeometry;
  readonly material = new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide,
    fog: false,
  });
  private readonly values = new Float32Array(13);
  private readonly frame = { value: 789 };
  private readonly heights: Int16Array;
  readonly pitch = { value: 0.62 };
  private readonly samples: Float32Array;
  private readonly opening = { value: 0 };
  private readonly softness = { value: new THREE.Vector4() };
  private readonly light: THREE.DataTexture;
  private readonly ramps: THREE.DataTexture;
  constructor(buffer: ArrayBuffer) {
    const format = new DataView(buffer).getUint32(0);
    const count = format === 0x524c4632 ? trayCount : 160;
    if (format !== 0x524c4631 && format !== 0x524c4632)
      throw Error("Invalid Visit data");
    let offset = 4;
    function lut(w: number, h: number) {
      const tex = new THREE.DataTexture(
        new Uint8Array(buffer, offset, 4 * w * h),
        w,
        h,
      );
      offset += 4 * w * h;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      return tex;
    }
    const width = format === 0x524c4632 ? sampleCount : 177;
    this.light = lut(width, count);
    this.heights = new Int16Array(buffer, offset, width * count);
    offset += width * count * 2;
    this.ramps = lut(256, 22);
    this.samples = new Float32Array(buffer, offset, 352 * 13);
    offset += 352 * 13 * 4;
    function unpack() {
      const count = new DataView(buffer, offset);
      const n = count.getUint32(0, true),
        m = count.getUint32(4, true);
      offset += 8;
      const src = new Int16Array(buffer, offset, n * 4);
      offset += 8 * n;
      const pos = new Float32Array(n * 3),
        part = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos[3 * i] = src[4 * i] / 8000;
        pos[3 * i + 1] = src[4 * i + 1] / 8000;
        pos[3 * i + 2] = src[4 * i + 2] / 32000;
        part[i] = src[4 * i + 3];
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("visitPart", new THREE.BufferAttribute(part, 1));
      geo.setIndex(
        new THREE.BufferAttribute(new Uint16Array(buffer, offset, m), 1),
      );
      offset += 2 * m;
      geo.computeVertexNormals();
      return geo;
    }
    this.tray = unpack();
    this.reels = unpack();
    if (format === 0x524c4632) this.lighting = new VisitLighting(buffer, offset);
    else if (offset !== buffer.byteLength) throw Error("Unexpected Visit geometry");
    this.material.name = "Visit / laminate";
    this.material.onBeforeCompile = (shader) => {
      this.bindRack(shader);
      shader.vertexShader =
        vertex +
        shader.vertexShader.replace(
          "#include <project_vertex>",
          this.lighting ? "#include <project_vertex>\n" + rackVertex : `
      #include <project_vertex>
      visitCoord=vec3(position.x/5.+.5,(.1792-position.z)/.3142,1.-position.y/3.7023);
      visitScreen = gl_Position;
      visitLayer = visitPart;
      visitDark = archiveTheme;
      vec2 shelf=vec2(instanceMatrix[3].x/5.2,(instanceMatrix[3].z+2.17)/visitPitch);
      visitShelf=shelf;
      vec2 at=clamp(floor(shelf+.5),vec2(-2.,-17.),vec2(2.,14.));
      float row=(at.x+2.)*32.+at.y+17.;
      visitExposure=texture2D(visitLight,vec2((.5+(visitTime-673.)*.5)/177.,(row+.5)/160.));
      `,
        );
      if (this.lighting) shader.vertexShader = "attribute float visitId;\nuniform float visitOpening;\n" + shader.vertexShader;
      shader.fragmentShader =
        (this.stock ? "#define VISIT_STOCK\n" : "") +
        header + (this.lighting?.program ?? legacy) +
        shader.fragmentShader.replace(
          "#include <opaque_fragment>",
          "outgoingLight=laminate();\n#include <opaque_fragment>",
        );
    };
  }
  private bindRack(shader: Shader) {
    if (this.lighting) {
      shader.uniforms.visitStandard = this.lighting.finish.standard;
      shader.uniforms.visitInsert = { value: this.lighting.insert };
      shader.uniforms.visitInk = { value: this.lighting.finish.ink };
    }
    Object.assign(shader.uniforms, {
      visitLight: { value: this.light },
      visitRamps: { value: this.ramps },
      visitValues: { value: this.values },
      visitPitch: this.pitch,
      visitTime: this.frame,
      visitOpening: this.opening,
    });
  }

  // Start each lifting shell at the rack's actual material, including side
  // shading and top light. A returning copy runs this same blend backwards.
  blendRack(shader: Shader, surface: string) {
    if (!this.lighting) return;
    this.bindRack(shader);
    // Keep the same uniform bindings when Three reuses either program, but
    // leave the tray node graph out of close-ups and the turntable entirely.
    const rackOnly = (source: string) => `\n#ifdef RHINE_RACK\n${source}\n#endif\n`;
    const layer = surface === "Index_Inlay" ? "(abs(normal.y)>.7?3.:4.)"
      : surface === "Titanium_Fasteners" ? "13."
      : "(abs(normal.z)>.7?0.:abs(normal.y)>.7?1.:2.)";
    shader.vertexShader = rackOnly(vertex + "uniform float rhineTheme;") +
      shader.vertexShader.replace("#include <project_vertex>", `
        #include <project_vertex>
        #ifdef RHINE_RACK
        {
          visitCoord=clamp(vec3((position.x+2.502)/5.002,(.1792-position.z)/.3142,position.y/3.7023),0.,1.);
          visitScreen=gl_Position;
          visitLayer=${layer};
          visitDark=rhineTheme;
          vec2 rail=vec2(modelMatrix[3].x/5.2,(modelMatrix[3].z+2.17)/visitPitch);
          float t=visitTime-673.-.5*max(0.,visitTime-771.);
          ${railExposure}
        }
        #endif
      `);
    shader.fragmentShader = rackOnly(header + this.lighting.program) +
      shader.fragmentShader.replace("#include <opaque_fragment>", `
        #ifdef RHINE_RACK
        if(archiveQuality<1.)
          outgoingLight=mix(laminate(),outgoingLight,archiveQuality);
        #endif
        #include <opaque_fragment>
      `);
  }
  installFocus(mat: THREE.ShaderMaterial) {
    mat.uniforms.visitLens = this.softness;
    mat.uniforms.visitTrail = { value: this.lighting?.finish.trail ?? new THREE.Vector2() };
    mat.fragmentShader =
      "uniform vec4 visitLens;\nuniform vec2 visitTrail;\n" +
      mat.fragmentShader
        .replace(
          "vec2 dofblur9",
          `
      // Use the existing 41 taps. The mask affects optics only, never HUD text.
      vec2 edge=abs(vUv*2.-1.);
      float margin=dot(edge*edge,edge*edge);
      float diffusion=visitLens.x+visitLens.y*min(1.,margin+.45*smoothstep(.55,1.,1.-vUv.y));
      dofblur=vec2(min(maxblur,max(abs(dofblur.x)*visitLens.z,diffusion/768.)));
      ${this.lighting ? "dofblur=sqrt(dofblur*dofblur+visitTrail*visitTrail);" : ""}
      vec2 dofblur9`,
        )
        .replace(
          "gl_FragColor.a = 1.0;",
          `
      gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(1.26,1.22,1.19),visitLens.w*min(1.,margin));
      gl_FragColor.a = 1.0;`,
        );
  }
  height(lane: number, row: number) {
    const i = this.lighting ? rackId(lane, row) * sampleCount : ((lane + 2) * 32 + row + 17) * 177;
    const f = this.frame.value;
    const t = this.lighting ? f - 673 - .5 * Math.max(0, f - 771) : (f - 673) * .5;
    return (
      THREE.MathUtils.lerp(
        this.heights[i + Math.floor(t)],
        this.heights[i + Math.ceil(t)],
        t % 1,
      ) / 2048
    );
  }
  update(source: number | null, detail: number, dark: number) {
    this.stock?.update(source);
    this.stock?.hero?.update(source);
    this.lighting?.update(source);
    const f = THREE.MathUtils.clamp(source ?? 789, 673, 1024);
    this.frame.value = f;
    this.pitch.value =
      source === null
        ? 0.62
        : sampleCurve(
            [
              [673, 0.448],
              [740, 0.448],
              [765, 0.413],
              [815, 0.415],
              [840, 0.466],
            ],
            f,
          );
    this.opening.value = source === null ? 0 : 1;
    const i = Math.floor(f) - 673;
    for (let j = 0; j < 13; j++)
      this.values[j] = THREE.MathUtils.lerp(
        this.samples[i * 13 + j],
        this.samples[Math.min(351, i + 1) * 13 + j],
        f % 1,
      );
    if (source === null)
      this.softness.value.set(
        0.78 * (1 - detail),
        1.1 * (1 - detail),
        1.15,
        0.05 * (1 - dark) * (1 - detail),
      );
    else {
      const a = sampleCurve(
        [
          [673, 1.4],
          [698, 3.2],
          [709, 1.6],
          [730, 1.2],
          [744, 2.7],
          [758, 2.25],
          [785, 1.62],
          [828, 1.15],
          [849, 0.41],
          [974, 0.23],
          [990, 0.1],
        ],
        f,
      );
      const b = sampleCurve(
        [
          [673, 2.5],
          [699, 5.2],
          [711, 3.1],
          [742, 5.8],
          [759, 4],
          [789, 2.3],
          [842, 1.2],
          [980, 0.45],
        ],
        f,
      );
      this.softness.value.set(a * 1.18, b * 1.17, 2.01, b * 0.043 * (1 - dark));
      if (this.stock) {
        const sharp = THREE.MathUtils.smoothstep(f, 756, 779);
        this.softness.value.x *= 1 - .79 * sharp;
        this.softness.value.z *= 1 - .93 * sharp;
      }
    }
    this.lighting?.finish.update(source, dark, this.softness.value, !!this.stock?.hero);
    if (this.lighting?.blend) this.softness.value.z = THREE.MathUtils.lerp(
      this.softness.value.z, 1, this.lighting.blend);
  }
  dispose() {
    this.stock?.hero?.dispose();
    this.lighting?.finish.dispose();
    this.lighting?.insert?.dispose();
    this.stock?.mould.dispose();
    this.rotors?.ramps.dispose();
    this.light.dispose();
    this.ramps.dispose();
    this.reels.dispose();
  }
}

const varyings = `
varying vec3 visitCoord;
varying vec4 visitScreen;
varying float visitLayer;
varying float visitDark;
varying vec2 visitShelf;
varying vec4 visitExposure;
`;
const vertex =
  varyings +
  `
uniform sampler2D visitLight;
uniform float visitTime;
uniform float visitPitch;
attribute float visitPart;
attribute float archiveTheme;
`;

// Reimplement Archive • daylight through the trays. All 17 material slots
// share a draw call. Convert the Standard look back to pre-ACES scene values.
const header =
  varyings +
  `
uniform sampler2D visitRamps;
uniform float visitTime;
uniform float visitValues[13];
uniform float visitOpening;
vec3 ramp(float n,float u) {return texture2D(visitRamps,vec2((.5+255.*clamp(u,0.,1.))/256.,(n+.5)/22.)).rgb;}
float weight(float n,float u){return ramp(n,u).r;}
vec3 ink(float q){return mix(ramp(7.,q),ramp(8.,q),visitValues[0]);}
vec3 unmap(vec3 c){
  c=clamp(c,vec3(.005),vec3(.972));
  vec3 a=1.-.983729*c,b=.0245786-.432951*c;
  return (.6/1.05)*(-b+sqrt(b*b+4.*a*(.238081*c+.000090537)))/(2.*a);
}
`;
const legacy = `
vec3 laminate(){
  float u=visitCoord.x,v=visitCoord.y,z=visitCoord.z;
  vec2 p=.5+.5*visitScreen.xy/visitScreen.w;
  float x=p.x,y=p.y;
  vec4 e=visitExposure;
  float a=visitOpening,side=abs(visitShelf.x);
  float daylight=a*(1.-smoothstep(706.,728.,visitTime));
  float shade=a*smoothstep(740.,756.,visitTime)*(1.-smoothstep(815.,844.,visitTime));
  float lamp=a*clamp((1.-e.a)/.84,0.,1.);
  float passing=lamp*(1.-smoothstep(754.,771.,visitTime));
  float tone=mix(e.r,e.b,u)+4.*u*(1.-u)*(e.g-.5*(e.r+e.b));
  float neutral=.797+.06*u-.115*smoothstep(0.,8.,visitShelf.y);
  tone=mix(mix(neutral,tone,.49),tone,a);
  tone-=daylight*.066+shade*(.037+.033*smoothstep(0.,1.,side));
  float cap=tone+(weight(0.,v)-.5)*.19+weight(1.,u)*.04;
  float front=tone+(weight(2.,z)-.695)*((.96-tone)*.453+.043)-weight(5.,z)*visitValues[1];
  float end=min(.96,tone+(weight(3.,v)-.5)*.144+(weight(4.,z)-.535)*.484+step(visitShelf.y,-.5)*.025);
  end-=visitValues[2]*weight(6.,z)+visitValues[3];
  vec3 top=mix(ink(cap),ramp(13.,v),lamp*.716);
  vec3 plane=mix(ink(front),vec3(1.,.73,.411),lamp*.385);
  vec3 wall=mix(ink(end),vec3(1.,.914,.617),lamp*.68);
  wall=mix(wall,vec3(1.,.96,1.),weight(14.,z)*visitValues[4]);
  plane=mix(plane,vec3(1.,.916,.83),visitValues[5]*weight(15.,x)*weight(16.,z));
  int part=int(visitLayer+.5);
  vec3 c=plane;
  if(part==1)c=top;
  if(part==2)c=wall;
  if(part==3||part==4)c=mix(top,vec3(.82,.713,.621),.72);
  if(part==5)c=mix(plane,vec3(.566,.429,.35),.746);
  if(part==6)c=mix(plane,vec3(.938,.833,.768),.048);
  if(part==7)c=mix(top,vec3(1.,.927,.871),.128);
  if(part==8)c=mix(wall,vec3(1.,.716,.61),.087);
  if(part==9||part==10)c=mix(plane,vec3(.205,.13,.095),.15);
  if(part>10)c=mix(plane,vec3(.23,.181,.153),part==12||part==14?.09:.51);
  float bleach=exp(-pow(abs(z-.21)*4.6,2.));
  if(part==2||part==8){
    float gloss=exp(-abs(v-.31)*26.)+.52*exp(-abs(v-.72)*47.);
    c=mix(c,vec3(1.,.947,.912),.23*bleach);
    c+=vec3(.215,.163,.142)*gloss-.048*smoothstep(.55,.94,v);
    c+=vec3(.19,.121,.071)*smoothstep(.066,.20,z)*(1.-a*.53);
  }
  if(part==1||part==7){
    float streak=.26*exp(-abs(v-.194)*48.)+.145*exp(-abs(v-.526)*29.);
    c+=vec3(.95,.894,.853)*streak;
    c=mix(c,vec3(.986,.878,.74),.18*exp(-abs(u-.04)*18.));
  }
  if(part==0){
    float lip=exp(-abs(z-.004)*159.);
    c+=vec3(.21,.152,.108)*lip;
    c+=vec3(.131,.104,.081)*exp(-abs(u-.006)*103.);
  }
  if(part==3||part==4)c=mix(c,top,.72);
  #ifdef VISIT_STOCK
  float inspection = mix(.75,smoothstep(754.,780.,visitTime),a);
  vec3 resin=c;
  if(part==1||part==7)resin=mix(plane,top,.33)+.028;
  if(part==3||part==4)resin=mix(plane,vec3(.868,.81,.762),.41);
  if(part==2||part==8)resin=mix(wall,c,.41);
  if(part==9||part==10)resin=mix(plane,vec3(.34,.25,.19),.22);
  if(part>10)resin=part==12||part==14?vec3(.96,.884,.82):
    (part==11?plane*.65:part==13?vec3(.249,.17,.11):vec3(.08,.052,.037));
  c=mix(c,resin,inspection);
  #endif
  c*=mix(vec3(1.053,.986,.913),vec3(1.),smoothstep(.52,.8,c.g));
  if(part==1)c=mix(c,vec3(.91,.765,.63),.105*(1.-lamp));
  float air=weight(17.,y/max(.001,visitValues[6]))+visitValues[7]*weight(18.,x);
  air=air*visitValues[8]+weight(19.,(1.-y)/visitValues[9])+weight(20.,x)*visitValues[10];
  air+=weight(21.,x)*visitValues[11]+step(.5,side)*visitValues[12];
  air=mix(.29*pow(abs(2.*x-1.),3.)+.38*smoothstep(.7,1.,y),air,a);
  air+=.76*smoothstep(10.,18.,-visitShelf.y)*(1.-a);
  float pool=exp(-abs(visitShelf.y)*.65-abs(visitShelf.x)*1.63);
  c=mix(c,vec3(1.,.731,.396),pool*(.43-.22*a)*exp(-abs(u-.038)*5.));
  c+=vec3(.11,.085,.045)*lamp;
  c=mix(c,vec3(1.,.684,.282),passing*.48);
  float distant=smoothstep(14.,20.,visitShelf.y);
  air+=a*(distant+.69*smoothstep(11.,17.,-visitShelf.y));
  air*=1.-shade*.38-daylight*.14;
  c*=mix(vec3(1.),vec3(.988,.939,.893),shade);
  #ifdef VISIT_STOCK
  c=mix(c,vec3(.85,.775,.726),.105*inspection);
  c=mix(c,vec3(dot(c,vec3(.25,.55,.2))),.29*inspection);
  if(part==0||part==1) c*=1.-.12*inspection*exp(-abs(z-.03)*6.);
  if(part==2) c+=.069*inspection*smoothstep(.22,.48,z);
  #endif
  air+=.14*(1.-a)*smoothstep(.41,.63,x)*(1.-smoothstep(.64,.86,x));
  vec3 light=mix(unmap(c),vec3(1.184,1.073,.997),clamp(air,0.,1.));
  vec3 smoke=vec3(.037,.049,.055)*(.24+1.34*c.g);
  if(part==3||part==4) smoke=mix(vec3(.239,.118,.047),vec3(.041,.05,.055),min(1.,air));
  return mix(light,mix(smoke,vec3(.84,.435,.12),lamp*.61),visitDark);
}
`;
