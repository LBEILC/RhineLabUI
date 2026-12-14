"""Read existing Visit geometry and animated node controls using background Blender.

Run from the web worktree, with Visit-Full.blend already loaded and autoexec off.
No asset creation, texture baking, scene edits or saves. Keep the output local.
"""
import bpy
import runpy
from pathlib import Path
from struct import pack
from mathutils import Matrix

scene = bpy.data.scenes["VISIT   /   X-001"]
tray = scene.objects["Lane +0   /   +00"]
nodes = next(n.node_tree for n in tray.data.materials[0].node_tree.nodes if n.type == 'GROUP')
values = [n for n in nodes.nodes if n.type == 'VALUE']
ramps = [n for n in nodes.nodes if n.type == 'VALTORGB']
assert len(ramps) == 22 and len(values) == 13 and values[9].label == "Top falloff"
output = Path(__file__).resolve().parents[1] / ".tools" / "visit-daylight.bin"
output.parent.mkdir(exist_ok=True)
data = bytearray(b"RLF1")
def byte(v):
    return max(0, min(255, round(v * 255)))

# Object colors carry three scalar exposure keys plus inverse lamp intensity.
# One row per instance, one sample per two source frames. No screen pixels.
for lane in range(-2, 3):
    for row in range(-17, 15):
        item = scene.objects["Lane %+d   /   %+.2d" % (lane, row)]
        curves = {c.array_index: c for c in item.animation_data.action.fcurves if c.data_path == "color"}
        for f in range(673, 1026, 2):
            data.extend(byte(curves[j].evaluate(f)) for j in range(4))
# Keep only vertical travel for background rows. The selected lift remains
# constrained by the web interaction. Quantize to 1/2048 world units.
for lane in range(-2, 3):
    for row in range(-17, 15):
        item = scene.objects["Lane %+d   /   %+.2d" % (lane, row)]
        curve = item.animation_data.action.fcurves.find("location", index=2)
        for f in range(673, 1026, 2):
            data.extend(pack("<h", max(-32768, min(32767, round(curve.evaluate(f)*2048)))))
for ramp in ramps:
    for i in range(256):
        data.extend(map(byte, ramp.color_ramp.evaluate(i / 255)))
curves = {c.data_path: c for c in nodes.animation_data.action.fcurves}
for f in range(673, 1025):
    for n in values:
        data.extend(pack("<f", curves[n.outputs[0].path_from_id("default_value")].evaluate(f)))

def mesh_group(objects):
    points, indices, keys = [], [], {}
    for ob, layer in objects:
        obj = scene.objects[ob]
        mesh = obj.data
        mesh.calc_loop_triangles()
        transform = Matrix.Identity(4)
        current = obj
        while current.parent and current.parent.name != 'Table / azimuth':
            current = current.parent
            transform = current.matrix_basis @ transform
        for face in mesh.loop_triangles:
            channel = face.material_index if layer < 0 else layer
            for i in face.vertices:
                key = (ob, i, channel)
                if key not in keys:
                    x, y, z = transform @ mesh.vertices[i].co
                    if layer < 0:
                        p = (x, z, .166 - y)
                    else:
                        # Fit both shaft centres onto the web cassette. Preserve
                        # the follower incline and keep everything below the lid.
                        p = (-.425 + (x+6.64)*.002494, 1.8 + (y+22.96)*.00260 + (x+6.64)*.00013,
                             (.101 + (z-186)*.00066 if layer >= 7 else .002 + z * .00102))
                    keys[key] = len(points)
                    points.append((*p, channel))
                indices.append(keys[key])
    print("Visit:", len(points), "vertices", len(indices)//3, "triangles")
    data.extend(pack("<II", len(points), len(indices)))
    for x,y,z,k in points:
        data.extend(pack("<hhhH",round(x*8000),round(y*8000),round(z*32000),k))
    data.extend(pack("<%dH" % len(indices), *indices))

mesh_group([(tray.name, -1)])
mesh_group([("Leader / capstan", 1), ("Leader / return", 2),
            ("Drive / optical window", 3), ("Follower / sloping disc", 4),
            ("Crescent / amber film", 5), ("Follower / amber annulus", 6)] + [
                (part + suffix, k) for suffix in ("", ".001", ".002")
                for k, part in enumerate(("Clamp / receptor", "Clamp / flange", "Clamp / glass", "Clamp / cut"), 7)])
output.write_bytes(data)
print(output, len(data))

lighting = runpy.run_path(str(Path(__file__).with_name("visit_lighting.py")))
lighting["extract"](scene, tray, nodes, values, ramps, output, data)
