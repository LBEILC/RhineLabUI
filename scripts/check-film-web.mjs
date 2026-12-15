// Run in a fresh Node process. The URL flag is read once during module load.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

globalThis.location = { search: "?film=1" };
const { ArchiveVisibility } = await import("../src/archive-visibility.ts");
const { filmLens, filmField, filmLift, filmLamp } =
  await import("../src/film-motion.ts");
const { decryptionFrame, DecryptionController } =
  await import("../src/decryption.ts");
const { foldFilm } = await import("../src/film-optics.ts");

// The cover's ghost image should disappear when the rings separate from it.
const { CardAppearance } = await import("../src/appearance.ts");
const cue = { value: new THREE.Vector4() };
const appearance = new CardAppearance(cue);
const cover = new THREE.Mesh(
  new THREE.BoxGeometry(),
  new THREE.MeshPhysicalMaterial(),
);
const group = new THREE.Group();
group.add(cover);
cover.userData.surface = "Frosted_Polymer";
appearance.register(
  cover.userData.surface,
  cover.material,
  cover.material.clone(),
);
appearance.prepare(group);
appearance.apply(group, 1);
const shader = {
  uniforms: {},
  vertexShader: THREE.ShaderLib.physical.vertexShader,
  fragmentShader: THREE.ShaderLib.physical.fragmentShader,
};
cover.material.onBeforeCompile(shader, null);
assert.equal(shader.uniforms.filmCue, cue);
assert.ok(shader.fragmentShader.includes("float frost = (1.-clear)"));
for (const spread of [0, 0.175, 1, 0]) {
  appearance.setClarity(group, 0, spread);
  const expected = spread === 0 ? 1 : spread === 1 ? 0 : 0.5;
  assert.equal(shader.uniforms.filmAssembly.value, expected);
}
appearance.dispose(group);
appearance.disposeSources();

let lamp = -Infinity,
  lift = 0,
  clarity = 0;
for (let tick = 673 * 4; tick <= 1024 * 4; tick++) {
  const f = tick / 4;
  const lens = filmLens(f);
  assert.ok(Object.values(lens).every(Number.isFinite));
  assert.ok(lens.distance > 39 && lens.span > 5);
  assert.ok(filmLamp(f) >= lamp - 1e-12 && filmLamp(f) <= 0);
  assert.ok(filmLift(f) >= lift - 1e-12 && filmLift(f) <= 3.35);
  const state = decryptionFrame(f / 25);
  assert.ok(state.clarity >= clarity && state.clarity <= 1);
  lamp = filmLamp(f);
  lift = filmLift(f);
  clarity = state.clarity;
}
assert.deepEqual([lamp, lift, clarity], [0, 3.35, 1]);
assert.equal(filmLamp(757), 0);
assert.ok(Math.abs(filmLift(800) - 0.4) < 1e-12);
assert.ok(filmField(0, 1, 697.5) > filmField(0, -1, 697.5));
const shoulder = filmField(0, 1, 789) / filmField(0, 0, 789);
assert.ok(shoulder >= 0.25 && shoulder < 0.5);
assert.ok(filmLens(945).yaw > 0.9 && filmLens(995).yaw < 0.03);
const control = new DecryptionController();
control.enter();
control.update(0.03, true, true);
assert.equal(control.clarity, 1);
control.leave();
control.update(0.03, false, true);
assert.equal(control.clarity, 0);

async function readFold(model) {
  const buf = await readFile(
    new URL("../public/assets/archive-" + model + ".glb", import.meta.url),
  );
  const { scene } = await new GLTFLoader().parseAsync(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    "",
  );
  scene.updateMatrixWorld(true);
  const moved = { Optical_Film: [], Optical_Film_Edge: [] };
  scene.traverse((mesh) => {
    const name = mesh.material?.name.replace(/\.\d+$/, "");
    if (!Object.hasOwn(moved, name)) return;
    const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    const orig = geometry.attributes.position.clone();
    foldFilm(geometry, name);
    const { position, normal } = geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      if (Math.abs(position.getZ(i) - orig.getZ(i)) < 1e-6) continue;
      const z = position.getZ(i);
      assert.ok(z > -0.038 && z < 0.174);
      assert.ok(
        Number.isFinite(normal.getX(i) + normal.getY(i) + normal.getZ(i)),
      );
      moved[name].push([position.getX(i), position.getY(i), z]);
    }
  });
  assert.equal(moved.Optical_Film.length, 2 * 41 * 4);
  assert.equal(moved.Optical_Film_Edge.length, 4 * 41 * 9);
  return moved;
}
const whole = await readFold("cassette"),
  parts = await readFold("assembly");
for (const k of Object.keys(whole)) {
  for (const v of whole[k])
    assert.ok(
      parts[k].some((w) => Math.hypot(...w.map((x, i) => x - v[i])) < 1e-5),
      k + " assembled positions",
    );
}
// Changing the spacing must invalidate the projection cache even at rest.
const view = new ArchiveVisibility();
const eye = new THREE.PerspectiveCamera(5, 16 / 9, 5, 300);
eye.position.set(-48, 21, 38);
eye.lookAt(0, 0, 0);
eye.updateProjectionMatrix();
eye.updateMatrixWorld();
const baseline = view.update(eye, 90, 0, 0, false);
for (const pitch of [0.413, 0.466]) {
  const cells = view.update(eye, 90, 0, 0, false, pitch);
  assert.ok(cells.length > baseline.length);
  const keys = new Set(cells.map((c) => c.lane + "/" + c.row));
  for (let lane = -7; lane <= 11; lane++)
    for (let row = -90; row <= 110; row++) {
      const q = new THREE.Vector3(
        (lane - 2) * 5.2,
        0,
        (row - 15.5) * pitch,
      ).project(eye);
      if (Math.abs(q.x) < 1 && Math.abs(q.y) < 1 && Math.abs(q.z) < 1)
        assert.ok(keys.has(lane + "/" + row));
    }
}
const local = await readFile(
  new URL("../.tools/visit-daylight.bin", import.meta.url),
).catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
if (local) {
  assert.equal(local.toString("ascii", 0, 4), "RLF1");
  let start = 4 + 160 * 177 * 6 + 22 * 256 * 4 + 352 * 13 * 4;
  for (const [vertices, triangles] of [
    [863, 433],
    [6572, 12052],
  ]) {
    assert.equal(local.readUInt32LE(start), vertices);
    assert.equal(local.readUInt32LE(start + 4), triangles * 3);
    start += 8;
    if (vertices === 6572)
      for (let i = 0; i < vertices; i++) {
        const z = local.readInt16LE(start + i * 8 + 4) / 32000;
        assert.ok(z > -0.038 && z < 0.174, "Inside the cassette");
      }
    start += vertices * 8;
    for (let j = 0; j < triangles * 3; j++, start += 2)
      assert.ok(local.readUInt16LE(start) < vertices);
  }
  assert.equal(start, local.length);
  console.log(
    "Visit mesh indices, data lengths and optical cavity bounds passed.",
  );
}
const lighting = await readFile(new URL("../.tools/visit-lighting.bin", import.meta.url))
  .catch(e => { if (e.code !== "ENOENT") throw e; });
const { rackId, trayCount, sampleCount, VisitLighting } = await import("../src/visit-lighting.ts");
let id = 0;
for (let l = -2; l <= 2; l++) {
  for (let n = l > 0 ? -39 : -19; n <= 20; n++) assert.equal(rackId(l, n), id++);
  assert.equal(rackId(l, 100), id - 1);
}
assert.equal(id, trayCount);
if (lighting) {
  assert.equal(lighting.toString("ascii", 0, 4), "RLF2");
  const offset = 4 + sampleCount * trayCount * 6;
  const mesh = local.subarray(4 + 160 * 177 * 6);
  assert.deepEqual(lighting.subarray(offset, offset + mesh.length), mesh);
  const rack = new VisitLighting(Uint8Array.from(lighting).buffer, offset + mesh.length);
  assert.equal(rack.program.match(/if\(part==\d+\)return/g).length, 16);
  assert.equal(rack.program.match(/=ramp\(/g).length, 22);
  const card = new THREE.Object3D();
  rack.update(711);
  assert.ok(rack.pose(card, 2, -39, 0));
  assert.ok(card.position.z < -15);
  const camera = new THREE.Vector3();
  const fov = rack.camera(camera, new THREE.Vector3(), 6, 1, 0);
  assert.ok(camera.x < -35 && fov > 7 && fov < 10);
  rack.update(756);
  assert.equal(rack.blend, 0);
  rack.update(null);
  assert.equal(rack.blend, 0);
  rack.finish.dispose();
  console.log("Visit graph, outer rails, optics and handoff passed.");
}
const rotors = await readFile(
  new URL("../.tools/visit-rotors.bin", import.meta.url),
).catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
if (rotors) {
  const { VisitRotors } = await import("../src/visit-rotors.ts");
  const data = new VisitRotors(Uint8Array.from(rotors).buffer);
  assert.deepEqual(data.counts, {
    meshes: 82, curves: 107, materials: 55, triangles: 257488,
  });
  const assembly = new THREE.Group();
  const parts = data.attach(assembly, true);
  assert.deepEqual(parts.map(m => m.userData.assemblyPart), ["optical-core", "optical-lenses"]);
  for (const mesh of parts) {
    const { index, attributes: { position, coating } } = mesh.geometry;
    for (const i of index.array) assert.ok(i < position.count);
    for (let i = 0; i < position.count; i++) {
      assert.ok(position.getZ(i) > -.038 && position.getZ(i) < .174);
      assert.ok(coating.getX(i) < data.counts.materials);
    }
    data.prepare(mesh);
    assert.equal(mesh.material.depthWrite, false);
    assert.equal(mesh.material.blending, THREE.CustomBlending);
  }
  const plate = JSON.parse(await readFile(new URL("../.tools/visit-stock.json", import.meta.url)));
  assert.equal(plate.layers.length, 148);
  assert.equal(plate.label.length, 22);
  assert.ok(plate.label.some(x => x[1] === "NO.001" && x[4].includes("Z")));
  assert.ok(plate.samples.every(row => row.length === 27 && row.every(Number.isFinite)));
  console.log("Visit direct rotors, coating indices and sleeve paths passed.");
  const hero = await readFile(new URL("../.tools/visit-hero.json", import.meta.url), "utf8").catch(e => {
    if (e.code !== "ENOENT") throw e;
  });
  if (hero) {
    const { VisitHero } = await import("../src/visit-hero.ts");
    const { isCoverMark } = await import("../src/visit-stock.ts");
    const marks = plate.layers.filter(isCoverMark);
    assert.equal(marks.length, 144);
    assert.ok(!marks.some(([, name]) => /^(Frame|Inlay) \//.test(name)));
    assert.ok(marks.some(([, name, ink]) => name === "RHINE LAB,LLC." && ink === "enamel"));
    assert.equal(marks.filter(([, name]) => name === "Lapped edge" || name === "Lipped edge").length, 7);
    const graphs = JSON.parse(hero);
    for (const { frames, tracks, code } of [graphs.shell, graphs.rotors]) {
      assert.ok(tracks.every(row => row.length === frames.length && row.every(Number.isFinite)));
      assert.ok(frames.every((f, i) => f === frames[0] + i * (frames[1] - frames[0])));
      for (const match of code.join("\n").matchAll(/heroKey\((\d+)\)/g))
        assert.ok(+match[1] < tracks.length);
    }
    data.hero = new VisitHero(graphs);
    const shader = { uniforms: {}, vertexShader: "#include <project_vertex>", fragmentShader: "#include <opaque_fragment>" };
    data.hero.shellMaterial(shader, "Frosted_Polymer", null);
    assert.match(shader.fragmentShader, /transmissionSamplerMap/);
    assert.match(shader.fragmentShader, /float mask=die\.a;/, "Blank areas between letters must remain clear");
    assert.equal((data.hero.rotor(shader).match(/case \d+:/g) ?? []).length, data.counts.materials);
    data.prepare(parts[0]);
    assert.equal(parts[0].material.blendSrc, THREE.OneFactor);
    data.orderForView(parts, -4);
    assert.ok(parts.every(p => p.material.transparent && p.material.depthTest && p.material.forceSinglePass));
    assert.ok(parts[1].renderOrder < parts[0].renderOrder);
    data.orderForView(parts, 4);
    assert.ok(parts.every(p => !p.material.transparent));
    assert.ok(parts[0].renderOrder < parts[1].renderOrder);
    for (const f of [756, 827, 980, 1024, null]) {
      data.hero.update(f);
      assert.equal(shader.uniforms.opening.value, Number(f !== null));
      assert.ok(shader.uniforms.heroControls.value.every(Number.isFinite));
    }
    data.hero.dispose();
    console.log("Visit cassette graphs, premultiplied optics and playback controls passed.");
  }
}
console.log("Film lens, lamp, waves, reveal, return and folded assembly passed.");
