"""Read the Visit sleeve in local drawing coordinates. No scene saves or renders.

Use the same background invocation as extract_visit.py. Keep the result private.
Only the specific printed inscriptions are read, never the font files.
"""
from pathlib import Path
import json
import bpy

scene = bpy.data.scenes["VISIT   /   X-001"]
bpy.context.window.scene = scene
scene.frame_set(997)
deps = bpy.context.evaluated_depsgraph_get()
panel = scene.objects["Face / stock"]
paper = scene.objects["Sheet / 001"]
layers = []
label = []
out = Path(__file__).resolve().parents[1] / ".tools" / "visit-stock.json"
out.parent.mkdir(exist_ok=True)


def path(points, closed=True):
    return "M" + " ".join(f"{v.x:.2f},{-v.y:.2f}" for v in points) + ("Z" if closed else "")


def lettering(obj, matrix):
    # Front cap boundary loops retain the counters, alternate figures and
    # kerning. Exclude the rim, reverse impression and intermediate glint.
    evaluated = obj.evaluated_get(deps)
    mesh = evaluated.to_mesh()
    edges = set()
    z = max(v.co.z for v in mesh.vertices)
    for face in mesh.polygons:
        if face.normal.z < .99999 or face.center.z < z - .00001:
            continue
        for edge in face.edge_keys:
            edges.symmetric_difference_update([edge])
    adjacency = {}
    for a, b in edges:
        adjacency.setdefault(a, set()).add(b)
        adjacency.setdefault(b, set()).add(a)
    result = ""
    while edges:
        a, b = start = min(edges)
        loop = [a]
        while True:
            edges.remove(tuple(sorted((a, b))))
            adjacency[a].remove(b)
            adjacency[b].remove(a)
            if b == start[0]:
                break
            loop.append(b)
            a, b = b, min(adjacency[b])
        result += path(matrix @ mesh.vertices[i].co for i in loop)
    evaluated.to_mesh_clear()
    assert result
    return result


def stroke(obj, matrix):
    paths = []
    for spline in obj.data.splines:
        assert spline.type == "POLY"
        paths.append(path((matrix @ p.co.xyz for p in spline.points), spline.use_cyclic_u))
    return "".join(paths)


def pigment(material):
    code = material.name.split(" / ")[-1].split(".")[0]
    return "#" + code if material.name.startswith("X-001 / ") else code


for obj in panel.children_recursive:
    if obj.type == 'EMPTY' or obj.name.startswith("Pressing"):
        continue
    printed = obj.parent == paper or obj.parent.parent == paper
    records = label if printed else layers
    matrix = obj.matrix_basis.copy()
    parent = obj.parent
    while parent not in (panel, paper):
        matrix = parent.matrix_basis @ matrix
        parent = parent.parent
    z = round(matrix.translation.z, 3)
    ink = pigment(obj.active_material)
    name = obj.name.split(".00")[0] if obj.type != "FONT" else obj.data.body
    if obj.type == "FONT":
        records.append([z, name, ink, 0, lettering(obj, matrix)])
    elif obj.type == "CURVE":
        width = round(obj.data.bevel_depth * 2 * matrix.to_scale().x, 3)
        records.append([z, name, ink, width, stroke(obj, matrix)])
    elif obj.name.startswith("Bolt / rim"):
        # Concentric turned shoulders, outside to inside.
        for i, material in enumerate(obj.data.materials):
            ring = obj.data.vertices[72*i:72*(i+1)]
            records.append([z+1+i*.47, name, pigment(material), 0,
                            path(matrix @ v.co for v in ring)])
    else:
        for face in obj.data.polygons:
            records.append([z, name, ink, 0,
                            path(matrix @ obj.data.vertices[i].co for i in face.vertices)])


def track(owner, prop, count):
    curves = owner.animation_data.action.fcurves
    return [curves.find(prop, index=i) for i in range(count)]


def sockets(name):
    tree = scene.objects[name].active_material.node_tree
    return [c for n in tree.nodes if n.type in ('RGB', 'VALUE')
            for c in track(tree, n.outputs[0].path_from_id("default_value"),
                           3 if n.type == 'RGB' else 1)]


lift = scene.objects["X-001   /   Z lift"]
tab = scene.objects["Index / folded tab"].active_material.node_tree
channels = (sockets("Label / background") + sockets("Frost • transmission front")
            + track(tab, 'nodes["Emission"].inputs[0].default_value', 3)
            + track(paper, "location", 2)
            + [track(lift, "location", 3)[2], track(lift, "scale", 3)[2]])
assert len(channels) == 27
samples = [[round(c.evaluate(f), 5) for c in channels] for f in range(756, 1025, 2)]
assert len(label) == 22 and len(layers) > 120
data = dict(layers=sorted(layers, key=lambda r: r[0]),
            label=sorted(label, key=lambda r: r[0]), samples=samples)
out.write_text(json.dumps(data, separators=(',', ':')), encoding="utf8")
print(len(label), len(layers), len(samples), out.stat().st_size)
