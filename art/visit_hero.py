"""Translate the closed Visit cassette's emission and transmission node trees.

Invoked after extract_rotors.py in the same background Blender process. The
rotor material order comes from the actual evaluated triangles in that export.
No scene writes. No source footage, image textures or screen captures.
"""
import base64
import json

import bpy


def number(v):
    return str(round(float(v), 9))


class Graph:
    def __init__(self, frames):
        self.frames = frames
        self.tracks = {}
        self.ramps = bytearray()

    def control(self, socket):
        scalar = socket.type == 'VALUE'
        path = socket.path_from_id('default_value')
        refs = []
        for i in range(1 if scalar else 3):
            fc = self.anim.get((path, i))
            if fc is None:
                v = socket.default_value
                refs.append(number(v if scalar else v[i]))
                continue
            values = tuple(round(fc.evaluate(f), 6) for f in self.frames)
            if max(values) == min(values):
                refs.append(number(values[0]))
            else:
                index = self.tracks.setdefault(values, len(self.tracks))
                refs.append('heroKey(%d)' % index)
        return refs[0] if scalar else 'vec3(' + ','.join(refs) + ')'

    def read(self, socket):
        if not socket.is_linked:
            return self.control(socket)
        source = socket.links[0].from_socket
        value = self.emit(source)
        if socket.type == 'VALUE' and source.type != 'VALUE':
            return 'dot(%s,vec3(.2126,.7152,.0722))' % value
        if socket.type != 'VALUE' and source.type == 'VALUE':
            return 'vec3(%s)' % value
        return value

    def emit(self, socket):
        if socket in self.cache:
            return self.cache[socket]
        node = socket.node
        kind = node.type
        inputs = node.inputs
        if kind == 'TEX_COORD':
            return {'Generated': 'generated', 'Object': 'objectPoint'}[socket.name]
        if kind == 'NEW_GEOMETRY':
            return {'Normal': 'normalDir', 'True Normal': 'normalDir', 'Position': 'objectPoint'}[socket.name]
        if kind == 'OBJECT_INFO' and socket.name == 'Location':
            return 'vec3(0.)'
        if kind == 'LIGHT_PATH' and socket.name == 'Transparent Depth':
            return 'layerDepth'
        if kind == 'SEPXYZ':
            return self.read(inputs[0]) + '.' + socket.name.lower()
        if kind in ('VALUE', 'RGB'):
            expr = self.control(socket)
            if node.label in ('Drive • X', 'Follower • X'):
                expr += ' + parallax.x'
            if node.label in ('Drive • Y', 'Follower • Y'):
                expr += ' + parallax.y'
            if node.label == 'Density':
                expr += ' * assembled'
            if node.label == 'Dissolving emulsion':
                expr = 'mix(clearAtPoint,%s,opening)' % expr
            if node.label == 'Clear line':
                expr = 'mix(-1.,%s,opening)' % expr
        elif kind == 'MIX_RGB' and node.blend_type == 'MIX':
            factor, a, b = map(self.read, inputs[:3])
            expr = f'mix({a},{b},clamp({factor},0.,1.))'
        elif kind == 'VALTORGB':
            idx = len(self.ramps) // 1024
            for j in range(256):
                self.ramps.extend(max(0, min(255, round(c * 255)))
                                  for c in node.color_ramp.evaluate(j / 255))
            expr = 'heroRamp(%d.,%s)' % (idx, self.read(inputs[0]))
        elif kind in ('MATH', 'VECT_MATH'):
            a = self.read(inputs[0])
            op = node.operation
            unary = {'ABSOLUTE': 'abs(%s)', 'SQRT': 'sqrt(max(0.,%s))', 'SINE': 'sin(%s)',
                     'LENGTH': 'length(%s)', 'NORMALIZE': 'normalize(%s)'}
            if op in unary:
                expr = unary[op] % a
            else:
                b = self.read(inputs['Scale'] if op == 'SCALE' else inputs[1])
                expr = {
                    'ADD': '%s + %s', 'MULTIPLY': '%s * %s', 'SUBTRACT': '%s - %s',
                    'POWER': 'pow(max(0.,%s),%s)', 'ARCTAN2': 'atan(%s,%s)',
                    'SCALE': '%s * %s', 'DOT_PRODUCT': 'dot(%s,%s)', 'MAXIMUM': 'max(%s,%s)',
                    'DISTANCE': 'distance(%s,%s)', 'LESS_THAN': 'float(%s < %s)',
                    'GREATER_THAN': 'float(%s > %s)',
                }[op] % (a, b)
        elif kind == 'TEX_NOISE' and socket.name == 'Fac':
            expr = 'heroNoise(%s,%s,%s,%s)' % tuple(self.read(inputs[k]) for k in
                                                    ('Vector','Scale','Detail','Roughness'))
        else:
            raise ValueError((self.material, kind, socket.name))
        if getattr(node, 'use_clamp', False):
            expr = 'clamp(' + expr + ',0.,1.)'
        var = self.cache[socket] = 'h%d' % len(self.cache)
        self.lines.append(('float' if socket.type == 'VALUE' else 'vec3') + ' ' + var + '=' + expr + ';')
        return var

    def material_code(self, material):
        self.material = material.name
        self.cache, self.lines, self.anim = {}, [], {}
        tree = material.node_tree
        a = tree.animation_data
        if a and a.action:
            bag = a.action.layers[0].strips[0].channelbag(a.action_slot)
            self.anim = {(c.data_path, c.array_index): c for c in bag.fcurves}
        target = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL' and n.is_active_output)
        root = target.inputs['Surface'].links[0].from_node
        sources = [x.links[0].from_node for x in root.inputs] if root.type == 'ADD_SHADER' else [root]
        emission = next(n for n in sources if n.type == 'EMISSION')
        color, strength = map(self.read, emission.inputs[:2])
        alpha = '1.'
        if len(sources) == 2:
            trans = next(n for n in sources if n.type == 'BSDF_TRANSPARENT')
            alpha = '1.-(%s).r' % self.read(trans.inputs[0])
        self.lines.append(f'return vec4({color}*{strength},{alpha});')
        return '\n'.join(self.lines)

    def export(self, materials):
        code = [self.material_code(m) for m in materials]
        return dict(code=code, tracks=list(self.tracks), frames=list(self.frames),
                    ramps=base64.b64encode(self.ramps).decode('ascii'))


def extract(pigments, path):
    shell = ['Vellum • withdrawal', 'Moulded jacket • side light', 'Polished top edge',
             'Frost • solid backing', 'Adhesive paper • lit from the rim', 'Fold • kraft']
    shell.extend(['Shutter • exposed front', 'Shutter • grazing highlight',
                  'Vane / reflected', 'Vane / pivot'])
    pressing = bpy.data.objects['Pressing / 1584'].data.materials[0]
    outer = Graph(range(756, 1025, 2)).export([bpy.data.materials[m] for m in shell] + [pressing])
    inner = Graph(range(1025, 1167, 3)).export(sorted(pigments, key=pigments.get))
    assert len(inner['code']) == 55
    dest = path.with_name('visit-hero.json')
    dest.write_text(json.dumps(dict(shell=outer, rotors=inner), separators=(',', ':')), encoding='utf8')
    print('Visit hero:', len(outer['tracks']), len(inner['tracks']), dest.stat().st_size)
