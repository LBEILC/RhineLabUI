import * as THREE from "three";
import type { VisitHero } from "./visit-hero";

type Layer = [number, string, string, number, string];
type Stock = { label: Layer[]; layers: Layer[]; samples: number[][] };
type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

// sleeve.py builds these solid returns on the resin pressing. They are
// neither ink nor bevels on the removable clear sheet. Keep the original
// combined die only for the older comparison without a separate pressing.
const backingFills = new Set(["Frame / crown", "Frame / left", "Inlay / return", "Inlay / right"]);
export function isCoverMark([, name]: Layer) {
  return !backingFills.has(name);
}

// The drawing uses the 1584-unit die, measured from the top centre (938,136).
const dx = 5 / 1584, dy = 3.654 / 1050;
export const paperWidth = 276.2 * dx, paperHeight = 118.54 * dy;
export const paperLeft = (319.8 - 938) * dx, paperTop = 3.698 - (232 - 136) * dy;

function paint(c: CanvasRenderingContext2D, layer: Layer, color: string | CanvasGradient) {
  const path = new Path2D(layer[4]);
  if (layer[3]) {
    c.strokeStyle = color;
    c.lineWidth = layer[3];
    c.stroke(path);
  } else {
    c.fillStyle = color;
    c.fill(path, "evenodd");
  }
}

// Rasterise the local splines once, independently of camera and viewport.
// The transparent areas still transmit the actual WebGL scene.
function moulding(layers: Layer[], filtering: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 2376;
  canvas.height = 1593;
  const c = canvas.getContext("2d")!;
  c.scale(1.5, 1.5);
  c.translate(-146, -136);
  c.lineJoin = "round";
  for (const layer of layers) {
    const [, name, color] = layer;
    if (color === "enamel") {
      const face = new Path2D(layer[4]);
      c.save();
      c.lineWidth = 5;
      c.strokeStyle = "#78593f";
      c.translate(3, 4);
      c.stroke(face);
      c.translate(-4, -5);
      c.strokeStyle = "#fffaf3";
      c.stroke(face);
      c.lineWidth = 2.3;
      c.strokeStyle = "#8c735f";
      c.stroke(face);
      c.restore();
      // Retain the glyph's coverage, including its transparent counters.
      c.globalCompositeOperation = "destination-out";
      c.fillStyle = "#000";
      c.fill(face, "evenodd");
      c.globalCompositeOperation = "source-over";
      c.globalAlpha = .54;
      paint(c, layer, "#dfd3c6");
      c.globalAlpha = 1;
    } else {
      const vent = name.startsWith("Vent");
      paint(c, layer, color.startsWith("#") ? color :
        vent ? name.includes("reflection") ? "#957d6e" : "#d5c6bc" : "#cbb29f");
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, filtering);
  return texture;
}

export class VisitStock {
  readonly hero?: VisitHero;
  readonly mould: THREE.CanvasTexture;
  readonly nodes = new Float32Array(27);
  readonly opening = { value: 0 };
  private readonly data: Stock;

  constructor(data: Stock, filtering: number, hero?: VisitHero) {
    this.data = data;
    this.hero = hero;
    this.mould = moulding(hero ? data.layers.filter(isCoverMark) : data.layers, filtering);
    this.update(null);
  }

  update(frame: number | null) {
    const t = THREE.MathUtils.clamp(((frame ?? 900) - 756) * .5, 0, 134);
    const a = this.data.samples[Math.floor(t)], b = this.data.samples[Math.ceil(t)];
    for (let i = 0; i < this.nodes.length; i++)
      this.nodes[i] = THREE.MathUtils.lerp(a[i], b[i], t % 1);
    this.opening.value = frame === null ? 0 : 1;
  }

  // Preserve the rigid web model. Match the projected top of Film's scaled
  // carriage, without scaling its contents or changing neighbouring rows.
  topOffset() {
    // Register the lower rule, 0.75 below the crown. The shorter Film
    // jacket also leaves more room between the sheet and the next tray.
    return this.nodes[25] + 2.4 * (this.nodes[26] - 1);
  }

  // The glancing shot shows just two lines through the inter-tray gap.
  // Reuse the die paths, fitted to the dimensions in Film's shelf_print().
  insert() {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 256;
    const c = canvas.getContext("2d")!;
    c.scale(512 / .58, 256 / .29);
    for (const layer of this.data.label) {
      const number = layer[1] === "NO.001";
      if (!number && layer[1] !== "RHINE LAB, LLC.") continue;
      c.save();
      c.translate(.01, number ? .193 : .008);
      c.scale(number ? .37 / 117.1 : .555 / 174.59, number ? .089 / 28.49 : .061 / 18.42);
      c.translate(number ? -331.33 : -329.4, number ? -298.79 : -244.83);
      paint(c, layer, "#fff");
      c.restore();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = this.mould.anisotropy;
    return tex;
  }

  draw(c: CanvasRenderingContext2D, index: number) {
    c.save();
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.scale(c.canvas.width / 276.2, c.canvas.height / 118.54);
    c.translate(-319.8, -232);
    const foil = c.createLinearGradient(512.8, 245, 590, 261);
    for (const [x, color] of [[0,"#222728"],[.55,"#272321"],[.68,"#665953"],
      [.72,"#ffeeda"],[.76,"#201e1d"],[.9,"#dacdc5"],[1,"#fff8f3"]] as const)
      foil.addColorStop(x, color);
    for (const layer of this.data.label) {
      const [, name, color] = layer;
      if (name === "Label / background") continue; // shader evaluates both paper lights
      if (name === "NO.001" && index !== 0) {
        // The film only has X-001. Fit live file numbers into its type box.
        const text = "NO." + String(index + 1).padStart(3, "0");
        c.save();
        c.font = '100px "Rhine Novecento Bold", MiSans';
        c.fillStyle = color;
        const m = c.measureText(text);
        c.translate(331.33, 298.79);
        c.scale(117.1 / (m.actualBoundingBoxRight + m.actualBoundingBoxLeft),
          28.49 / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent));
        c.fillText(text, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
        c.restore();
      } else {
        paint(c, layer, name === "Label / cut seal" ? foil : color);
      }
    }
    c.restore();
  }

  mount(label: THREE.Mesh) {
    label.scale.set(paperWidth / .99, paperHeight / .46, 1);
    label.position.set(paperLeft + paperWidth / 2, paperTop - paperHeight / 2, .22);
  }

  print(mat: THREE.MeshBasicMaterial) {
    if (this.hero) mat.toneMapped = true;
    mat.customProgramCacheKey = () => "visit-paper";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.stock = { value: this.nodes };
      shader.vertexShader = "uniform float stock[27];\n" + shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        transformed.xy += vec2(stock[23]*.99/276.2,stock[24]*.46/118.54);`,
      );
      if (this.hero) return this.hero.paper(shader);
      shader.fragmentShader = "uniform float stock[27];\n" + shader.fragmentShader.replace(
        "#include <map_fragment>",
        `vec4 ink = texture2D(map,vMapUv);
        vec3 paper = mix(vec3(stock[3],stock[4],stock[5]),vec3(stock[0],stock[1],stock[2]),vMapUv.y);
        // Preserve thin strokes when several ink edges fall in one pixel.
        float coverage = 1.-pow(max(0.,1.-ink.a),1.35);
        diffuseColor.rgb = mix(paper,ink.rgb,coverage);`,
      );
    };
  }

  hardware(shader: Shader, tab: boolean) {
    shader.uniforms.stock = { value: this.nodes };
    shader.uniforms.stockPlate = { value: this.mould };
    shader.fragmentShader = stockColors +
      shader.fragmentShader.replace("#include <opaque_fragment>", `{
        vec2 pin = vFilmPoint.x>0. ? vec2(2.38967,3.52648) : vec2(-2.3345,.13994);
        vec2 at = vFilmPoint.x>0. ? vec2(1543.6,40.7) : vec2(39.,1018.);
        vec2 delta = (vFilmPoint.xy-pin)*vec2(318.,-287.);
        vec3 metal = texture2D(stockPlate,vec2(0.,1.)+(at+delta)/vec2(1584.,-1062.)).rgb;
        vec3 ink = ${tab ? "vec3(stock[20],stock[21],stock[22])" : "metal"};
        outgoingLight=mix(outgoingLight,stockLinear(ink),archiveQuality*(1.-rhineTheme));
      }
      #include <opaque_fragment>`);
  }

  surface(shader: Shader, filmAssembly: THREE.IUniform<number>) {
    Object.assign(shader.uniforms, {
      stock: { value: this.nodes }, stockPlate: { value: this.mould }, stockOpening: this.opening, filmAssembly,
    });
    shader.vertexShader = "varying vec3 vFilmPoint,vFilmEye;\n" + shader.vertexShader.replace(
      "#include <project_vertex>", `#include <project_vertex>
      vFilmPoint=position;
      vFilmEye=normalize((-mvPosition.xyz)*mat3(modelViewMatrix));`,
    );
    shader.fragmentShader = stockUniforms + shader.fragmentShader.replace(
      "return textureBicubic( transmissionSamplerMap, fragCoord.xy, lod );",
      `if(roughness<.095) return textureLod(transmissionSamplerMap,fragCoord.xy,0.);
       return textureBicubic( transmissionSamplerMap, fragCoord.xy, lod );`,
    ).replace(
      "#include <opaque_fragment>", stockSurface + "\n#include <opaque_fragment>",
    );
  }
}

const stockColors = `
uniform float stock[27];
uniform sampler2D stockPlate;
// Visit uses Standard. Undo the fitted tone curve before the shared ACES pass.
vec3 stockLinear(vec3 c) {
  c=clamp(c,vec3(.005),vec3(.982));
  vec3 a=1.-.983729*c,b=.0245786-.432951*c;
  return (.6/1.05)*(-b+sqrt(b*b+4.*a*(.238081*c+.000090537)))/(2.*a);
}
`;

const stockUniforms = stockColors + `
varying vec3 vFilmPoint,vFilmEye;
uniform float filmAssembly;
uniform float stockOpening;
float band(float x,float w){return exp(-.5*x*x/(w*w));}
`;

const stockSurface = `{
  vec2 uv = vec2(vFilmPoint.x*.2+.5,vFilmPoint.y/3.7);
  vec2 q = vec2(1584.*uv.x,1062.-1062.*uv.y);
  float clear = glassRevealAtHeight(archiveClarity, vArchiveHeight);
  float gate = clamp((uv.y-stock[16])*4.61+.5,0.,1.)*stock[15];
  clear=mix(clear,gate,stockOpening);
  vec2 shift = (1.-stockOpening)*vFilmEye.xy*vec2(38.,-36.);
  vec2 drive = (q-vec2(stock[10],stock[11])-shift)*vec2(1.,1.044);
  vec2 follower = (q-vec2(stock[12],stock[13])-shift)*vec2(1.,1.045);
  float d=length(drive), f=length(follower), mass=stock[9]*filmAssembly;
  vec3 opal=vec3(stock[6],stock[7],stock[8]);
  opal=mix(opal,vec3(.468,.371,.328),mass*.238*band(d-184.6,33.38));
  opal=mix(opal,vec3(.456,.397,.381),mass*.236*band(d-267.3,33.41));
  opal=mix(opal,vec3(.474,.238,.133),mass*.253*band(f-89.2,30.89));
  opal=mix(opal,vec3(.314,.202,.168),mass*.199*band(f-133.5,30.91));
  float marks=band(length(q-vec2(234.,376.)),30.)+band(length(q-vec2(192.,590.)),30.)
    +band(length(q-vec2(292.,616.)),33.);
  opal=mix(opal,vec3(.171,.114,.072),.069*marks*mass);
  float kick=stock[14]*band(q.x-92.,63.)*band(q.y-515.,169.);
  opal=mix(opal,vec3(.922,.565,.238),kick);
  vec2 pin=q.x>792.?vec2(1549.,49.8):vec2(52.43,1021.84);
  vec2 drill=q.x>792.?vec2(1543.6,40.7):vec2(39.,1018.);
  vec2 offset=(drill-pin)*(1.-smoothstep(32.,82.,distance(q,pin)));
  vec4 die=texture2D(stockPlate,uv+offset/vec2(1584.,-1062.));
  float vent=step(1050.,q.x)*step(898.,q.y)*step(q.x,1377.)*step(q.y,963.);
  float cap=distance(q,pin);
  float bolt=1.-smoothstep(20.,26.,cap);
  float tab=step(55.5,q.x)*step(q.x,135.7)*step(q.y,57.5);
  float grazing=band(q.x-45.-vFilmEye.x*54.,28.);
  float raised=step(27.,q.x)*step(q.x,101.)*step(386.,q.y)*step(q.y,972.)*smoothstep(.03,.25,1.-die.a);
  float key=raised*stock[17];
  float a=max(max(.012+key,vent*.82),max(tab,bolt*stock[18]));
  float alpha=mix(a,1.,clear);
  vec3 stamp=mix(die.rgb,vec3(.21,.122,.064),key);
  die.a=mix(die.a,1.,raised);
  stamp=mix(stamp,vec3(stock[20],stock[21],stock[22]),tab);
  float face=smoothstep(.08,.31,abs(vFilmEye.z))*step(.19,vFilmPoint.z);
  float rim=1.-smoothstep(0.,7.,min(min(q.x,1584.-q.x),min(q.y,1062.-q.y)));
  float front=archiveQuality*face;
  vec3 sheet=mix(stockLinear(opal),outgoingLight,clear);
  float vaneFade=mix(1.,.09,vent*clear);
  sheet=mix(sheet,stockLinear(stamp),clamp(die.a*alpha*vaneFade,0.,1.));
  sheet+=.074*grazing+.26*rim+.11*bolt*band(cap-18.,2.);
  vec3 darkInk=mix(vec3(.024,.032,.037),stamp,.063+.22*raised+bolt*.42);
  vec3 night=mix(outgoingLight,darkInk,die.a*alpha);
  outgoingLight=mix(outgoingLight,mix(sheet,night,rhineTheme),front);
}`;
