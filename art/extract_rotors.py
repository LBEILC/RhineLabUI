"""Read the complete VISIT turntable in background Blender, without renders or saves."""
from pathlib import Path
import runpy
from struct import pack
from collections import Counter
from mathutils import Vector
import bpy

s = bpy.data.scenes["VISIT   /   X-001"]
bpy.context.window.scene = s
s.frame_set(997)
deps = bpy.context.evaluated_depsgraph_get()
wheel = s.objects["Table / azimuth"]
out = Path(__file__).resolve().parents[1] / ".tools" / "visit-rotors.bin"
out.parent.mkdir(exist_ok=True)
counts = Counter()
pigments = {}
groups = [([], []), ([], [])]
names = [[], []]


def kind(m):
    return {"Glass / drive": 1, "Glass / follower": 2, "Glass / meniscus": 3,
            "Core / reflected sleeve": 4, "Amber / inside gate": 5,
            "Index / laminate": 6, "Index / matte steel": 6,
            "Collar / burnished slot": 7}.get(m.name, 0)


def samples(m, tilted):
    # Constant emissive layers use the actual Angle and Coverage controls.
    # Radial nodes retain both ramps (daylight and inclined), sampled locally.
    nodes = m.node_tree.nodes
    emission = nodes["Emission"]
    source = emission.inputs[0]
    mix = source.links[0].from_node if source.is_linked else None
    ramps = [n.color_ramp for n in nodes if n.type == 'VALTORGB']
    controls = {n.label: n for n in nodes if n.type == 'VALUE'}

    def value(label, default):
        if label not in controls:
            return default
        socket = controls[label].outputs[0]
        action = m.node_tree.animation_data.action
        return action.fcurves.find(socket.path_from_id("default_value")).evaluate(1166 if tilted else 997)

    alpha = value('Coverage', value('Cover', value('Adhesive', value('Opacity', value('Blocking', 1)))))
    for i in range(256):
        t = i / 255
        a = alpha
        k = kind(m)
        if k in (1, 2):
            c = ramps[tilted].evaluate(t)
            a = value('Optical depth', .738)
        elif k == 3:
            c = ramps[0].evaluate(t)
            a = ramps[1].evaluate(t)[0]
        elif k == 4:
            c = ramps[1 if tilted else 2].evaluate(t)
            a = ramps[0].evaluate(t)[0]
        elif k == 5:
            c = ramps[0 if tilted else 1].evaluate(t)
        elif k in (6, 7):
            c = ramps[0].evaluate(t)
        elif mix and mix.type == 'MIX_RGB':
            f = value("Angle", 0)
            ca, cb = mix.inputs[1:3]
            if ca.is_linked or cb.is_linked:
                if 'Elevation' in controls:
                    ca = ca.default_value
                    cb = next(n for n in nodes if n.type == 'MIX_RGB' and n != mix).inputs[2].default_value
                    c = Vector(ca).lerp(Vector(cb), value('Elevation', 0))
                else:
                    c = m.diffuse_color
            else:
                c = Vector(ca.default_value).lerp(Vector(cb.default_value), f)
        else:
            c = source.default_value
        yield bytes(max(0, min(255, round(v*255))) for v in (*c[:3], a))


for obj in wheel.children_recursive:
    # No sight towers. Keep the three terminal ferrules in the cavity.
    if obj.type == 'EMPTY' or obj.name.startswith(('Sight /', 'Catch light')):
        continue
    transform = obj.matrix_basis.copy()
    p = obj.parent
    while p != wheel:
        transform = p.matrix_basis @ transform
        p = p.parent
    evaluated = obj.evaluated_get(deps)
    mesh = evaluated.to_mesh()
    mesh.calc_loop_triangles()
    counts[obj.type] += 1
    counts['vertices'] += len(mesh.vertices)
    counts['triangles'] += len(mesh.loop_triangles)
    coords = [v.co.copy() for v in mesh.vertices]
    world = [transform @ v for v in coords]
    # Keep the covers, retaining lips, highlights and ribbon together as
    # the separable inspection layer. Never split a turned object in two.
    layer = int(sum(v.z for v in world)/len(world) >= 89 or
                obj.name.startswith(('Leader /', 'Tension cord', 'Stray light', 'Feed slot')))
    names[layer].append(obj.name)
    vertices, triangles = groups[layer]
    lookup = {}
    bounds = [(min(v[i] for v in coords), max(v[i] for v in coords)) for i in range(3)]
    for face in mesh.loop_triangles:
        material = mesh.materials[face.material_index]
        slot = pigments.setdefault(material, len(pigments))
        triangle = []
        for i in face.vertices:
            key = (i, slot)
            if key not in lookup:
                v = coords[i]
                # Preserve the source Generated coordinates for the optical ramps.
                uvw = [(v[j]-lo)/max(.0001, hi-lo) for j,(lo,hi) in enumerate(bounds)]
                if kind(material) == 5:
                    uvw[0] = .5 + v.x/850
                    uvw[1] = .5 + v.y/850
                x,y,z = world[i]
                if obj.name.startswith("Clamp /"):
                    z = 101 + (z-186)*.46
                # Fixed dock registration from film/dock.py, including its
                # oblique projection. Only depth is fitted to the web cavity.
                point = (-.41766+x*.00250105, 1.95689+y*.00275869+z*.000181,
                         .009+z*.00098)
                assert -.038 < point[2] < .174, (obj.name, point)
                lookup[key] = len(vertices)
                vertices.append(pack('<hhhBBHHH', *(round(a*8000) for a in point),
                                     slot, kind(material),
                                     *(round(min(1, max(0, u))*65535) for u in uvw)))
            triangle.append(lookup[key])
        triangles.append((sum(world[i].z for i in face.vertices), triangle))
    evaluated.to_mesh_clear()

data = bytearray(pack('<4sIII', b'RLR1', counts['MESH'], counts['CURVE'], len(pigments)))
for m in pigments:
    for tilted in (0, 1):
        data.extend(b''.join(samples(m, tilted)))
for j,(vertices,triangles) in enumerate(groups):
    print('layer', j, len(vertices), len(triangles))
    data.extend(pack('<II', len(vertices), len(triangles)*3))
    data.extend(b''.join(vertices))
    # Primary viewing direction is through the lid. Both front and back faces
    # transmit, with the farthest triangles accumulated first.
    data.extend(b''.join(pack('<III', *row) for _,row in sorted(triangles, key=lambda item:item[0])))
out.write_bytes(data)
print(counts, len(pigments), out.stat().st_size)
out.with_suffix('.txt').write_text('\n\n'.join('\n'.join(group) for group in names), encoding='utf8')

hero = runpy.run_path(str(Path(__file__).with_name('visit_hero.py')))
hero['extract'](pigments, out)
