import * as THREE from "three";

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

// Keep the two strips and their polished rails from internal_architecture.py.
// Bend the existing vertices along the outgoing and return paths independently.
// No second GLB, coplanar overlay or change to the assembly part hierarchy.
export function foldFilm(
  geometry: THREE.BufferGeometry,
  name: string,
  reels?: THREE.BufferGeometry,
) {
  if (reels && name === "Optical_Film") {
    geometry.copy(reels);
    return;
  }
  if (name !== "Optical_Film" && name !== "Optical_Film_Edge") return;
  const position = geometry.getAttribute("position");
  const sheet = name === "Optical_Film";
  const curve = (...points: number[][]) =>
    new THREE.CatmullRomCurve3(
      points.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    );
  // Adapt the two S-curves from Film's leader.py to the actual 0.204-deep
  // optical bay. The outer span rides over the flange before turning back.
  const paths = [
    curve(
      [0.367, 1.423, 0.049],
      [0.61, 1.48, 0.046],
      [0.76, 1.67, 0.042],
      [0.79, 1.86, 0.039],
      [0.733, 2.16, 0.048],
    ),
    curve(
      [-0.201, 0.952, 0.133],
      [0.14, 0.936, 0.122],
      [0.585, 1.131, 0.107],
      [0.81, 1.39, 0.094],
      [0.885, 1.7, 0.084],
      [0.84, 1.98, 0.075],
      [0.795, 2.236, 0.069],
    ),
  ];
  // Recover the longitudinal and transverse coordinates of the original
  // Bezier strips, including the tiny circular cross sections of their rails.
  const guides = [
    [
      [0.31, 1.16],
      [0.99, 1.33],
      [1, 1.78],
      [0.73, 2.2],
    ],
    [
      [0.03, 0.94],
      [0.97, 1.13],
      [1.14, 1.75],
      [0.84, 2.13],
    ],
  ].map(
    (points) =>
      new THREE.CubicBezierCurve(
        ...(points.map(([x, y]) => new THREE.Vector2(x, y)) as [
          THREE.Vector2,
          THREE.Vector2,
          THREE.Vector2,
          THREE.Vector2,
        ]),
      ),
  );
  const point = new THREE.Vector2();
  const bent = new Set<number>();
  for (const [side, path] of paths.entries()) {
    const mid = side ? -0.014 : 0.016;
    const radius = side ? 0.055 : 0.05;
    const samples = Array.from({ length: 41 }, (_, i) => {
      const t = i / 40,
        centre = guides[side].getPoint(t),
        normal = guides[side].getTangent(t);
      normal.set(-normal.y, normal.x);
      const target = path.getPointAt(t),
        tangent = path.getTangentAt(t);
      return { centre, normal, target, tangent, t };
    });
    for (let i = 0; i < position.count; i++) {
      const z = position.getZ(i);
      if (Math.abs(z - mid - (sheet ? 0 : 0.006)) > (sheet ? 0.0041 : 0.004))
        continue;
      point.set(position.getX(i), position.getY(i));
      if (point.x < -0.05 || point.x > 1.1 || point.y < 0.88 || point.y > 2.24)
        continue;
      let nearest = Infinity,
        found = samples[0],
        sign = 0;
      for (const sample of samples) {
        const dx = point.x - sample.centre.x,
          dy = point.y - sample.centre.y;
        const u = dx * sample.normal.x + dy * sample.normal.y;
        const dist =
          (Math.abs(u) - radius) ** 2 +
          (dx * sample.normal.y - dy * sample.normal.x) ** 2;
        if (dist < nearest) {
          nearest = dist;
          found = sample;
          sign = Math.sign(u);
        }
      }
      if (nearest > 0.005 ** 2) continue;
      const { target, tangent, t, centre, normal } = found;
      const lateral =
        point.sub(centre).dot(normal) +
        sign * (side ? 0.024 : 0.012) * Math.sin(Math.PI * t);
      bent.add(i);
      position.setXYZ(
        i,
        target.x - tangent.y * lateral,
        target.y + tangent.x * lateral,
        target.z + z - mid + sign * 0.012 * Math.sin(Math.PI * t),
      );
    }
  }
  if (!bent.size) return;
  if (reels && !sheet) {
    const indices = geometry.index?.array;
    const kept: number[] = [];
    for (let i = 0; i < (indices?.length ?? position.count); i += 3) {
      const a = indices?.[i] ?? i,
        b = indices?.[i + 1] ?? i + 1,
        c = indices?.[i + 2] ?? i + 2;
      if (!bent.has(a) && !bent.has(b) && !bent.has(c)) kept.push(a, b, c);
    }
    geometry.setIndex(kept);
    return;
  }
  // Recompute only bent vertex normals. The shared edge mesh also contains
  // the baseline ring lips, seams and hundreds of unmodified vertical ribs.
  const originalNormals = geometry.getAttribute("normal").clone();
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute("normal");
  for (let i = 0; i < position.count; i++) {
    if (!bent.has(i))
      normals.setXYZ(
        i,
        originalNormals.getX(i),
        originalNormals.getY(i),
        originalNormals.getZ(i),
      );
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

const common = `
varying vec3 vFilmPoint;
varying vec3 vFilmEye;
uniform vec4 filmCue;
uniform float filmAssembly;
float band(float x, float w) { return exp(-.5*x*x/(w*w)); }
`;

// The projected reflection shifts with the viewer, including in exploded
// view. The low-frequency density follows vellum.py's four radial lobes.
const cover = `
vec2 p = vFilmPoint.xy;
vec2 under = p - .138*vFilmEye.xy;
float drive = length(under-vec2(-.425,1.8));
float follower = length(under-vec2(1.125,2.455));
float clear = glassRevealAtHeight(archiveClarity,vArchiveHeight);
float density = (.238*band(drive-.583,.105)+.236*band(drive-.844,.106));
float amber = (.253*band(follower-.282,.098)+.199*band(follower-.421,.098));
vec3 vellum = mix(vec3(1.20,1.088,1.038),vec3(.105,.13,.141),rhineTheme);
vellum -= filmAssembly*(1.-rhineTheme*.937)*(density*vec3(1.61,1.67,1.55)+amber*vec3(1.44,1.72,1.79));
float glint = band(p.x+1.96+.21*p.y-1.5*vFilmEye.x,.38);
vellum += .038*glint + .028*band(p.y-.32-.09*p.x,.17);
float face = smoothstep(.16,.55,abs(vFilmEye.z));
float frost = (1.-clear)*archiveQuality*face;
outgoingLight = mix(outgoingLight,vellum, frost*mix(.70,.47,rhineTheme));
// A bright edge against the paper, leaving the dark annuli uncovered.
float margin = min(2.5-abs(p.x),min(p.y,3.7-p.y));
float edgeLight = .34*band(margin-.021,.012)+.21*band(margin-.065,.007);
float glazing = smoothstep(.36,.84,dot(outgoingLight,vec3(.2126,.7152,.0722)));
outgoingLight += (vec3(.048,.001,-.032)*glazing+edgeLight)*archiveQuality*clear*(1.-rhineTheme);
// The inner wall catches a sharp displaced reflection above the winding.
float lineWidth=clamp(fwidth(drive)*.66,.003,.014);
float glimmer=band(drive-.606,lineWidth)+band(drive-.905,lineWidth)
  +band(follower-.334,lineWidth)+band(follower-.558,lineWidth);
float contact=band(drive-.618,lineWidth)+band(drive-.924,lineWidth)
  +band(follower-.344,lineWidth)+band(follower-.571,lineWidth);
float glintWeight=filmAssembly*clear*face*archiveQuality;
outgoingLight=outgoingLight*(1.-.35*contact*glintWeight)+.43*glimmer*glintWeight;
float amberEdge=band(drive-.93,.025)*smoothstep(.38,.88,(1.8-under.y)/.94);
outgoingLight=mix(outgoingLight,vec3(.57,.175,.023),.62*amberEdge*glintWeight);
float picked = band(filmCue.x,.485)*filmCue.y*filmCue.z;
outgoingLight = mix(outgoingLight,vec3(2.01,1.15,.37),
  picked*mix(.82,.89*band(p.x+2.25,.27)*band(p.y-1.89,1.12),archiveQuality));
// Stamped rim and the two fine reflected edges on the clear laminate.
float rimShade = .20*band(margin-.054,.011)+.115*band(margin-.093,.006);
float contour=band(margin-.014,.009);
outgoingLight*=1.-archiveQuality*clear*face*rimShade;
outgoingLight+=archiveQuality*face*(1.-.82*rhineTheme)*(.54*contour+.29*band(margin-.041,.007));
outgoingLight += (.052*glint + .045*band(abs(p.x)-2.461,.011))*archiveQuality*face;
`;

const rings = `
vec2 big = vFilmPoint.xy-vec2(-.425,1.80);
vec2 small = vFilmPoint.xy-vec2(1.125,2.455);
bool spindle = length(small)/.58 < length(big)/.95;
vec2 r = spindle ? small/.58 : big/.95;
float radius = length(r);
float lens = length(r+vec2(.041,-.053)+vFilmEye.xy*.078);
float ring = smoothstep(.28,.31,radius)*(1.-smoothstep(1.01,1.045,radius));
float w = clamp(fwidth(lens)*1.3,.009,.036);
float rim = band(lens-(spindle?.577:.624),w)+band(lens-.977,w);
float shade = band(radius-(spindle?.705:.596),spindle?.134:.039)+.75*band(radius-.95,.039);
float softbox = pow(max(0.,dot(reflect(-normalize(vViewPosition),normal),normalize(vec3(-.42,.44,.79)))),38.);
float arc = dot(normalize(r),normalize(vec2(-.56,.82)+vFilmEye.xy*.6));
vec3 metal = outgoingLight * mix(vec3(.68,.696,.728),vec3(.84,.87,.88),rhineTheme);
metal *= 1.-.62*shade+.14*arc;
metal *= 1.-.31*band(radius-(spindle?.82:.986),.013)-.26*band(radius-.63,.011);
metal += vec3(1.,.96,.904)*(.47*rim*(.64+.36*arc)+softbox*.30);
outgoingLight = mix(outgoingLight,metal,ring);
`;

const ribbon = `
float edge = 1.-abs(dot(normal,normalize(vViewPosition)));
float flash = band(vFilmPoint.x+.24*vFilmPoint.y+vFilmEye.x*.52-1.06,.075);
// Roll off the studio reflection before it reaches the outer transmission pass.
vec3 base = outgoingLight / (1. + outgoingLight);
outgoingLight = base*.55 + vec3(.96,.93,.87)*(.74*flash+.32*edge);
`;

// The backdrop is lit by a broad panel. Its light is strongest on the
// hinge and falls off towards the foot, with a separate bevel reflection.
const stack = `
float h = vFilmPoint.y/3.7;
float rear = smoothstep(.0,4.,-vShelf.y);
float side = abs(vShelf.x);
float toe = smoothstep(0.,.36,.99-h);
float hinge = band(h-.986,.024);
float depth = smoothstep(.04,.96,abs(vShelf.y)/8.);
float key = smoothstep(.05,.82,abs(normal.y));
float bank = mix(.34,.56, rear) - .165*depth;
vec3 paper = vec3(.82,.782,.753);
vec3 tint = vec3(1.,.744,.548)*max(.092,bank-.14*toe+.094*hinge+.024*key);
float strip = band(vFilmPoint.z-.155,.011) + .56*band(vFilmPoint.z+.082,.013);
tint += vec3(.21,.175,.136)*strip*key;
tint += vec3(.45,.39,.32)*band(vFilmPoint.x+2.432,.036)*band(h-.73,.25);
tint += vec3(.73,.62,.5)*band(vFilmPoint.x+2.17,.088)*smoothstep(.962,.997,h);
tint += .18*band(h-.66,.19)*abs(normal.x);
tint = mix(tint,paper,clamp(.19*rear+.15*smoothstep(.6,2.,side)+filmCue.w*(.06+.88*smoothstep(0.,1.,side)),0.,1.));
// Narrow reflected pool at the mouth of the rack as the lens turns.
tint += filmCue.w*vec3(.64,.54,.50)*band(vShelf.y-1.,1.35)*(1.-smoothstep(.0,.85,side));
float dark = vRhineTheme;
vec3 lit = mix(outgoingLight,tint,.91*(1.-dark));
float beam = band(vShelf.y-filmCue.x,.485)*filmCue.y;
beam *= mix(1.,.13,smoothstep(.0,1.8,side)*smoothstep(-2.,0.,filmCue.x));
vec3 amberLight = mix(vec3(1.72,.802,.205),vec3(1.81,1.18,.48),key);
lit = mix(lit,amberLight,beam*(.97-.47*dark));
outgoingLight = mix(outgoingLight,lit,filmCue.z);
`;

export function applyFilmShader(
  shader: Shader,
  name: string,
  cue: THREE.IUniform<THREE.Vector4>,
  instanced = false,
  assembly?: THREE.IUniform<number>,
  visitReels = false,
) {
  let body = "";
  if (instanced) body = stack;
  else if (name === "Frosted_Polymer") body = cover;
  else if (name === "Optical_Film")
    body = visitReels
      ? ribbon +
        `
    float shine=pow(max(0.,dot(reflect(-normalize(vViewPosition),normal),normalize(vec3(-.42,.44,.79)))),29.);
    vec3 glass=mix(vec3(.155,.132,.12),vec3(.93,.88,.8),.28+edge*.48);
    if(vVisitPart>2.5){
      outgoingLight=glass+.78*shine;
      diffuseColor.a=(.115+.36*edge+.19*shine)*mix(1.,.62,rhineTheme);
    }else{
      diffuseColor.a=(vVisitPart>1.5?.21:.34)+edge*.31;
    }
    if(vVisitPart>4.5){outgoingLight=vec3(.64,.185,.022)+.31*shine;diffuseColor.a=.84;}
    if(vVisitPart>6.5){outgoingLight=vec3(.112,.102,.105)+.29*edge+.37*shine;diffuseColor.a=.78;}
  `
      : ribbon;
  else if (
    [
      "Optical_Edges",
      "Subsurface_Optics",
      "Optical_Film_Edge",
      "Amber_Optical_Inlay",
    ].includes(name)
  )
    body = rings;
  else if (
    ["Case_Engraving", "Moulded_Lettering", "Champagne_Index"].includes(name)
  )
    body = "outgoingLight *= .20 + .56*rhineTheme;";
  const shell =
    !instanced &&
    [
      "Frosted_Polymer",
      "Ivory_Edges",
      "Optical_Diffuser",
      "Index_Inlay",
      "Titanium_Fasteners",
    ].includes(name);
  if (name === "Titanium_Fasteners" && !instanced)
    body += "outgoingLight *= mix(1.,.43,archiveQuality);";
  if (name === "Optical_Film_Edge")
    body += "outgoingLight *= .56 + .31*rhineTheme;";
  if (name === "Amber_Optical_Inlay")
    body +=
      "outgoingLight = mix(outgoingLight*vec3(1.24,.79,.51),vec3(.43,.206,.068),.56*rhineTheme);";
  if (name === "Index_Inlay" && !instanced)
    body +=
      "outgoingLight *= mix(vec3(1.),vec3(.91,.708,.535),archiveQuality*(1.-rhineTheme));";
  if (shell)
    body += `{
    vec3 lifted = outgoingLight;
    float vRhineTheme = rhineTheme;
    ${stack}
    outgoingLight = mix(outgoingLight,lifted,archiveQuality);
    float underLight = (1.-rhineTheme)*archiveQuality*band(vFilmPoint.x+2.48,.145);
    outgoingLight+=underLight*vec3(.91,.348,.083)*band(vFilmPoint.y-2.21,.94)*(1.-archiveClarity);
    if(filmCue.z>.9) outgoingLight+=vec3(.87,.46,.084)*filmCue.y*band(filmCue.x,.6)*band(vFilmPoint.x+2.467,.105)*band(vFilmPoint.y-1.95,1.19);
  }`;
  if (!body) return;
  shader.uniforms.filmCue = cue;
  if (name === "Frosted_Polymer" && !instanced)
    shader.uniforms.filmAssembly = assembly ?? { value: 1 };
  const varyings =
    "varying vec3 vFilmPoint; varying vec3 vFilmEye;\n" +
    (instanced || shell ? "varying vec2 vShelf;\n" : "");
  if (visitReels) {
    shader.vertexShader =
      "attribute float visitPart; varying float vVisitPart;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvVisitPart=visitPart;",
      );
    shader.fragmentShader =
      "varying float vVisitPart;\n" + shader.fragmentShader;
  }
  shader.vertexShader =
    varyings +
    shader.vertexShader.replace(
      "#include <project_vertex>",
      `
    #include <project_vertex>
    vFilmPoint = position;
    vFilmEye = normalize((-mvPosition.xyz) * mat3(modelViewMatrix));
    ${instanced ? "vShelf = vec2(instanceMatrix[3].x/5.2,(instanceMatrix[3].z+2.17)/.62);" : shell ? "vShelf = vec2(modelMatrix[3].x/5.2,(modelMatrix[3].z+2.17)/.62);" : ""}
  `,
    );
  shader.fragmentShader =
    common +
    (instanced || shell ? "varying vec2 vShelf;\n" : "") +
    shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `{ ${body} }\n#include <opaque_fragment>`,
    );
}
