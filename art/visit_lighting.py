"""Translate Visit's emission graphs and read the linked rack. Invoked by extract_visit.py."""
import ast
import json
from pathlib import Path
from struct import pack

import bpy
from mathutils import Euler, Vector


def compile_laminate(tray, group, values, ramps):
    # Emit only supported expressions, topologically, sharing the common node group.
    # Fail on new nodes rather than silently substituting a different material.
    target = next(n for n in group.nodes if n.type == 'GROUP_OUTPUT')
    cache, lines = {}, []

    def number(value):
        return str(float(round(value, 8)))

    def read(socket):
        scalar = socket.type == 'VALUE'
        if not socket.is_linked:
            v = socket.default_value
            return number(v) if scalar else 'vec3(' + ','.join(map(number, v[:3])) + ')'
        source = socket.links[0].from_socket
        ref = emit(source)
        if scalar and source.type == 'RGBA':
            return 'dot(' + ref + ',vec3(.2126,.7152,.0722))'
        if not scalar and source.type == 'VALUE':
            return 'vec3(' + ref + ')'
        return ref

    def emit(s):
        if s in cache:
            return cache[s]
        n = s.node
        if n.type == 'GROUP' and n.node_tree == group:
            return read(target.inputs[s.name])
        if n.type == 'TEX_COORD':
            return {'Generated': 'generated', 'Window': 'windowCoord'}[s.name]
        if n.type == 'OBJECT_INFO':
            return {'Color': 'exposure.rgb', 'Alpha': 'exposure.a', 'Object Index': 'objectIndex'}[s.name]
        if n.type == 'VALUE':
            return 'visitValues[%d]' % values.index(n)
        if n.type == 'SEPXYZ':
            return read(n.inputs[0]) + '.' + s.name.lower()
        if n.type == 'VALTORGB' and s.name == 'Color':
            expr = 'ramp(%d.,%s)' % (ramps.index(n), read(n.inputs[0]))
        elif n.type == 'MATH':
            a, b = map(read, n.inputs[:2])
            expr = {
                'MULTIPLY': '%s * %s', 'ADD': '%s + %s', 'SUBTRACT': '%s - %s',
                'GREATER_THAN': 'float(%s > %s)', 'LESS_THAN': 'float(%s < %s)',
                'MINIMUM': 'min(%s,%s)', 'DIVIDE': 'safeRatio(%s,%s)'
            }[n.operation] % (a, b)
        elif n.type == 'MIX_RGB' and n.blend_type == 'MIX':
            t, a, b = map(read, n.inputs)
            expr = f'mix({a},{b},clamp({t},0.,1.))'
        elif n.type == 'EMISSION':
            expr = '%s * %s' % tuple(map(read, n.inputs[:2]))
        else:
            raise ValueError((n.type, s.name))
        if getattr(n, 'use_clamp', False):
            expr = 'clamp(' + expr + ',0.,1.)'
        var = cache[s] = 'v%d' % len(cache)
        lines.append(('float' if s.type == 'VALUE' else 'vec3') + ' ' + var + '=' + expr + ';')
        return var

    colors = []
    for mat in tray.data.materials:
        out = next(n for n in mat.node_tree.nodes if n.type == 'OUTPUT_MATERIAL' and n.is_active_output)
        colors.append(emit(out.inputs['Surface'].links[0].from_socket))
    assert len(colors) == 17
    lines.extend('if(part==%d)return %s;' % (i, v) for i, v in enumerate(colors[1:], 1))
    lines.append('return %s;' % colors[0])
    print('Laminate:', len(cache), 'expressions,', len(colors), 'slots')
    return '\n'.join(lines).encode('ascii')


def curves(obj):
    a = obj.animation_data
    # Camera and camera data share an action but have independent slots.
    bag = a.action.layers[0].strips[0].channelbag(a.action_slot)
    return {(c.data_path, c.array_index): c.evaluate for c in bag.fcurves}


def finish_keys(scene, bank, eye, lens):
    # Read literal key pairs, never import or run the offline compositor.
    src = Path(bpy.data.filepath).parent / 'scripts/film/porcelain.py'
    tree = ast.parse(src.read_text('utf8'))
    channels = []
    for name, count in [('skylight', 2), ('diffusion', 4), ('filament', 7),
                        ('stock_response', 4), ('spill', 4)]:
        func = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name)
        calls = [n for n in ast.walk(func) if isinstance(n, ast.Call)
                 and isinstance(n.func, ast.Name) and n.func.id == 'curve']
        assert len(calls) == count
        for call in sorted(calls, key=lambda n: (n.lineno, n.col_offset)):
            channels.append([ast.literal_eval(v) for v in call.args[1:]])
    ink = bpy.data.materials["Inserts • type through plastic"].node_tree
    path = ink.nodes['Emission'].inputs[0].path_from_id('default_value')
    rgb = curves(ink)
    for k in range(3):
        channels.append([(f, round(rgb[path, k](f), 6)) for f in range(681, 738)])
    wall = scene.objects['Well • back wall']
    tree = wall.data.materials[0].node_tree
    controls = curves(tree)
    for name in ('Light well / lateral', 'Light well / height', 'Backlight dip'):
        node = next(n for n in tree.nodes if n.label == name)
        key = node.outputs[0].path_from_id('default_value')
        channels.append([(f, round(controls[key, 0](f), 6)) for f in range(673, 738)])

    # Measure shutter travel from the projected leading corner of visible trays.
    # One pair of RMS distances per frame, independent of the web resolution.
    shutter = curves(scene)['render.motion_blur_shutter', 0]
    x, y = [], []
    for f in range(673, 757):
        origin = Vector(eye['location', i](f) for i in range(3))
        view = Euler(tuple(eye['rotation_euler', i](f) for i in range(3))).to_matrix().transposed()
        scale = lens['lens', 0](f) / 36
        def project(c, t):
            p = Vector(c['location', i](t) for i in range(3))
            u, v, w = view @ (p + Vector((-2.2, 0, 3.7)) - origin)
            return Vector((u, v)) * (-scale / w)
        distances = []
        for c in bank:
            if c['hide_render', 0](f):
                continue
            p = project(c, f)
            if abs(p.x) < .51 and abs(p.y) < .29:
                distances.append((project(c, f+.5) - project(c, f-.5)) * shutter(f))
        for i, track in enumerate((x, y)):
            rms = (sum(d[i]**2 for d in distances) / max(1, len(distances)))**.5
            track.append((f, round(rms, 6)))
    channels.extend([x, y])
    positions = [[round(x, 4), round(z, 4), -round(y, 4)] for x, y, z in
                 (v.co for v in wall.data.vertices)]
    return json.dumps(dict(channels=channels, wall=positions), separators=(',', ':')).encode('ascii')


def extract(scene, tray, nodes, values, ramps, output, data):
    code = compile_laminate(tray, nodes, values, ramps)
    bank = []
    for lane in range(-2, 3):
        for row in range(-39 if lane > 0 else -19, 21):
            o = scene.objects["Lane %+d   /   %+.2d" % (lane, row)]
            assert o.pass_index == max(0, row + 16) + 64 * (lane != 0)
            bank.append(curves(o))
    assert len(bank) == 240
    buf = bytearray(b'RLF2')
    times = [*range(673, 771), *range(771, 1026, 2)]
    assert len(times) == 226
    for c in bank:
        for f in times:
            buf.extend(max(0, min(255, round(c['color', j](f)*255))) for j in range(4))
    for c in bank:
        for f in times:
            buf.extend(pack('<h', round(c['location', 2](f)*2048)))
    # Use the same color ramps, controls and meshes as RLF1.
    buf.extend(data[4 + 160 * 177 * 6:])
    buf.extend(bytes(-len(buf) % 4))
    cam = scene.camera
    eye, lens = curves(cam), curves(cam.data)
    assert not cam.parent and cam.data.sensor_width == 36
    for f in range(673, 757):
        buf.extend(pack('<8f', *(eye['location', j](f) for j in range(3)),
                        eye['rotation_euler', 0](f), eye['rotation_euler', 2](f),
                        lens['lens', 0](f), lens['dof.focus_distance', 0](f),
                        lens['dof.aperture_fstop', 0](f)))
    for c in bank:
        for f in range(673, 757):
            assert all(abs(c['rotation_euler', j](f)) < .00001 for j in range(3))
            assert abs(c['scale', 2](f) - 1) < .00001
            # Depth may exceed 32 units during entry. Reserve width zero for hidden trays.
            buf.extend(pack('<hhBB', round(c['location', 0](f)*2048),
                            round(c['location', 1](f)*512),
                            0 if c['hide_render', 0](f) else round((c['scale', 0](f)-.75)*768),
                            round((c['scale', 1](f)-.5)*768)))
    keys = finish_keys(scene, bank, eye, lens)
    buf.extend(pack('<I', len(keys)))
    buf.extend(keys)
    buf.extend(code)
    dest = output.with_name('visit-lighting.bin')
    dest.write_bytes(buf)
    print(dest, len(buf))
