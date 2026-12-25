"""Small mesh toolkit for the vessel generator.

Everything is authored in the glTF frame the app uses (+X starboard, +Y up, -Z forward, metres)
and only turned into Blender's Z-up frame when a part becomes a bpy mesh.
"""

import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

# Texel of the metallic-roughness palette used by the "Fittings" material: (roughness, metalness).
FINISHES = {
    "steel": (0.20, 1.0),
    "alloy": (0.36, 0.85),
    "carbon": (0.34, 0.25),
    "rubber": (0.78, 0.0),
    "glass": (0.05, 0.0),
    "plastic": (0.38, 0.0),
    "rope": (0.92, 0.0),
    "canvas": (0.86, 0.0),
}
FINISH_INDEX = {name: i for i, name in enumerate(FINISHES)}

STEEL = (0.80, 0.82, 0.84)
ALLOY = (0.62, 0.65, 0.68)
CARBON = (0.022, 0.024, 0.028)
RUBBER = (0.02, 0.02, 0.022)
GLASS = (0.012, 0.018, 0.026)
WHITE = (0.86, 0.87, 0.86)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def catmull(points, per_segment=6, closed=False):
    """Rounds a hand-placed polyline into a smooth path through the same points."""
    p = [np.asarray(q, float) for q in points]
    n = len(p)
    out = []
    count = n if closed else n - 1
    for i in range(count):
        p1, p2 = p[i], p[(i + 1) % n]
        p0 = p[i - 1] if closed or i > 0 else 2 * p1 - p2
        p3 = p[(i + 2) % n] if closed or i + 2 < n else 2 * p2 - p1
        for k in range(per_segment):
            t = k / per_segment
            out.append(
                0.5
                * (
                    2 * p1
                    + (p2 - p0) * t
                    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                    + (3 * p1 - p0 - 3 * p2 + p3) * t**3
                )
            )
    if not closed:
        out.append(p[-1])
    return out


class Part:
    """Accumulates faces of one output node, each tagged with a material, colour and UVs."""

    def __init__(self, name):
        self.name = name
        self.chunks = []

    def raw(self, verts, faces, mat, color, uvs=None, finish=None, angle=35.0, toward=None):
        """`uvs` is per vertex; fittings ignore it and point at their palette texel instead.

        Winding is fixed here: faces look `toward` a direction on average, or outwards when the
        chunk is a closed body.
        """
        v = np.asarray(verts, float)
        if isinstance(toward, str):  # "keep": swept bodies already wind outwards
            self.chunks.append((v, faces, mat, color, uvs, finish, angle))
            return
        ref = v.mean(axis=0)
        total = 0.0
        for f in faces:
            a, b, c = v[f[0]], v[f[1]], v[f[2]]
            n = np.cross(b - a, c - a)
            if len(f) > 3:
                n = n + np.cross(c - a, v[f[3]] - a)
            total += np.dot(n, toward if toward is not None else a - ref)
        if total < 0:
            faces = [tuple(reversed(f)) for f in faces]
        self.chunks.append((v, faces, mat, color, uvs, finish, angle))

    def grid(self, points, mat, color, uv=None, finish=None, wrap=False, angle=35.0, toward=None):
        """Quads over points[row][col]; `color` may be a callable of the row index."""
        pts = np.asarray(points, float)
        rows, cols = pts.shape[:2]
        verts = pts.reshape(-1, 3)
        uvs = None if uv is None else np.asarray(uv, float).reshape(-1, 2)
        by_color = {}
        for r in range(rows - 1):
            c = color(r) if callable(color) else color
            for k in range(cols if wrap else cols - 1):
                a, b = r * cols + k, r * cols + (k + 1) % cols
                quad = (a, b, b + cols, a + cols)
                by_color.setdefault(c, []).append(quad)
        # One shared winding for every colour band, so a thin stripe cannot turn inside out.
        for c, faces in by_color.items():
            self.raw(verts, faces, mat, c, uvs, finish, angle, toward)

    def tube(self, path, radius, color=STEEL, finish="steel", seg=8, caps=True):
        """Round bar along a path; the frame is carried along so it never twists."""
        p = [np.asarray(q, float) for q in path]
        radii = radius if callable(radius) else (lambda _t: radius)
        rings = []
        normal = None
        for i, q in enumerate(p):
            tangent = p[min(i + 1, len(p) - 1)] - p[max(i - 1, 0)]
            tangent = tangent / (np.linalg.norm(tangent) + 1e-9)
            if normal is None:
                ref = np.array([0.0, 1.0, 0.0]) if abs(tangent[1]) < 0.9 else np.array([1.0, 0, 0])
                normal = np.cross(tangent, ref)
            normal = normal - tangent * np.dot(normal, tangent)
            normal /= np.linalg.norm(normal) + 1e-9
            other = np.cross(tangent, normal)
            r = radii(i / max(len(p) - 1, 1))
            rings.append(
                [
                    q + r * (math.cos(a) * normal + math.sin(a) * other)
                    for a in np.linspace(0, 2 * math.pi, seg, endpoint=False)
                ]
            )
        self.grid(rings, "Fittings", color, finish=finish, wrap=True, angle=60, toward="keep")
        if caps:
            for ring, end, back in ((rings[0], p[0], p[1]), (rings[-1], p[-1], p[-2])):
                self.raw(ring, [tuple(range(seg))], "Fittings", color, None, finish, toward=end - back)

    def revolve(self, profile, origin, color=STEEL, finish="steel", seg=20, axis="y", angle=40):
        """`profile` lists (radius, height) from bottom to top."""
        o = np.asarray(origin, float)
        rings = []
        for r, h in profile:
            ring = []
            for a in np.linspace(0, 2 * math.pi, seg, endpoint=False):
                c, s = r * math.cos(a), r * math.sin(a)
                ring.append(o + {"y": (c, h, -s), "z": (c, s, h), "x": (h, c, s)}[axis])
            rings.append(ring)
        self.grid(rings, "Fittings", color, finish=finish, wrap=True, angle=angle, toward="keep")

    def box(self, center, size, color, finish="plastic", bevel=0.01, rot=None, mat="Fittings", seg=2):
        """Box with rounded edges; `rot` is (x, y, z) in radians."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
        limit = min(size) * 0.49
        if bevel > 0:
            bmesh.ops.bevel(
                bm, geom=bm.edges[:], offset=min(bevel, limit), segments=seg, profile=0.5,
                affect="EDGES",
            )
        if rot:
            m = Matrix.Rotation(rot[1], 3, "Y") @ Matrix.Rotation(rot[0], 3, "X")
            m = m @ Matrix.Rotation(rot[2], 3, "Z")
            bmesh.ops.rotate(bm, matrix=m, verts=bm.verts)
        bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
        bm.verts.index_update()
        verts = [v.co[:] for v in bm.verts]
        faces = [tuple(v.index for v in f.verts) for f in bm.faces]
        bm.free()
        uv = [(v[0], v[2]) for v in verts]
        self.raw(verts, faces, mat, color, uv, finish, 30)

    def build(self, materials, origin=(0, 0, 0)):
        """Turns the chunks into one bpy object whose geometry is relative to `origin`."""
        o = np.asarray(origin, float)
        objects = []
        for i, (verts, faces, mat, color, uvs, finish, angle) in enumerate(self.chunks):
            mesh = bpy.data.meshes.new(f"{self.name}-{i}")
            local = verts - o
            mesh.from_pydata([(v[0], -v[2], v[1]) for v in local], [], faces)
            mesh.materials.append(materials[mat])
            layer = mesh.uv_layers.new(name="UVMap")
            if mat == "Fittings":
                u = (FINISH_INDEX[finish] + 0.5) / len(FINISHES)
                layer.data.foreach_set("uv", [u, 0.5] * len(mesh.loops))
            elif uvs is not None:
                for loop in mesh.loops:
                    layer.data[loop.index].uv = uvs[loop.vertex_index]
            col = mesh.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
            col.data.foreach_set("color", [*color, 1.0] * len(mesh.loops))
            bm = bmesh.new()
            bm.from_mesh(mesh)
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
            bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-6)
            bm.to_mesh(mesh)
            bm.free()
            mesh.shade_smooth()
            mesh.set_sharp_from_angle(angle=math.radians(angle))
            obj = bpy.data.objects.new(mesh.name, mesh)
            bpy.context.collection.objects.link(obj)
            objects.append(obj)
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.join()
        joined = bpy.context.view_layer.objects.active
        joined.name = self.name
        joined.data.name = self.name
        return joined
