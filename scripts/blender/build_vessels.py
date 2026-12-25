"""Builds the three vessel models of vela-sim.

    blender -b --factory-startup -P scripts/blender/build_vessels.py -- <out-dir> [vessel ...]

Each hull is lofted from its own lines plan at true scale (1 unit = 1 m, waterline at y = 0, bow at
-Z), then ambient occlusion is baked into the vertex colours. See docs/assets-spec.md, section 3.
"""

import math
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True

from meshkit import (  # noqa: E402
    ALLOY, CARBON, FINISHES, GLASS, RUBBER, STEEL, WHITE, Part, catmull, lerp, smoothstep,
)
from textures import create_materials, nonskid, teak  # noqa: E402

TEAK = (0.50, 0.365, 0.25)

VESSELS = {
    "trainer-7m": dict(
        loa=7.0, beam=1.13, fb=0.78, rise=0.13, sm=0.62, transom=0.86, bow_depth=0.17, depth=0.30,
        chine=0.24, topside=(0.90, 0.92, 0.93), boot=(0.0, 0.225, 0.52), bottom=(0.045, 0.075, 0.10),
        cove=(0.93, 0.27, 0.04), roof=(0.90, 0.91, 0.91), deck_tone=(0.60, 0.665, 0.70), deck="nonskid",
        roof_z=(-2.05, -0.95, 0.05), roof_h=0.25, roof_w=0.62, well_w=0.74, sole=0.33, seat=None,
        coaming=0.05, open_stern=True, helm=None, mast_z=-0.30, mast_top=9.75, mast_r=(0.045, 0.062),
        boom_y=1.52, boom_len=3.0, forestay_z=-3.30, forestay_top=8.75, spreaders=((0.52, 0.62),),
        rudder_z=3.56, rudder_depth=1.08, rudder_chord=0.30, draft=1.45, keel_z=(-0.42, 0.42),
        keel_bulb=0.62, sprit=0.85, accent=(0.93, 0.27, 0.04),
    ),
    "racer-11m": dict(
        loa=11.0, beam=1.74, fb=1.15, rise=0.17, sm=0.64, transom=0.88, bow_depth=0.24, depth=0.46,
        chine=0.34, topside=(0.86, 0.87, 0.875), boot=(0.0, 0.33, 0.47), bottom=(0.018, 0.026, 0.034),
        cove=(0.018, 0.022, 0.028), roof=(0.87, 0.88, 0.88), deck_tone=(1.0, 1.0, 1.0), deck="teak",
        roof_z=(-3.35, -1.5, 0.95), roof_h=0.36, roof_w=0.98, well_w=1.18, sole=0.56, seat=0.98,
        coaming=0.15, open_stern=True, helm=(3.72, 0.72), mast_z=-0.75, mast_top=14.35,
        mast_r=(0.062, 0.098), boom_y=2.36, boom_len=4.85, forestay_z=-5.22, forestay_top=13.75,
        spreaders=((0.36, 1.02), (0.66, 0.74)), rudder_z=4.72, rudder_depth=1.62, rudder_chord=0.42,
        draft=2.35, keel_z=(-0.62, 0.42), keel_bulb=1.15, sprit=0.95, accent=(0.0, 0.42, 0.56),
    ),
    "cruiser-13m": dict(
        loa=13.0, beam=2.07, fb=1.45, rise=0.24, sm=0.60, transom=0.86, bow_depth=0.30, depth=0.62,
        chine=0.46, topside=(0.016, 0.040, 0.088), boot=(0.74, 0.52, 0.20), bottom=(0.10, 0.018, 0.016),
        cove=(0.74, 0.52, 0.20), roof=(0.87, 0.855, 0.82), deck_tone=(1.06, 0.98, 0.90), deck="teak",
        roof_z=(-4.35, -2.4, 1.35), roof_h=0.47, roof_w=1.24, well_w=1.40, sole=0.80, seat=1.24,
        coaming=0.20, open_stern=False, helm=(4.72, 0.86), mast_z=-0.85, mast_top=17.3,
        mast_r=(0.078, 0.118), boom_y=2.98, boom_len=5.25, forestay_z=-6.28, forestay_top=16.35,
        spreaders=((0.36, 1.22), (0.67, 0.92)), rudder_z=5.55, rudder_depth=1.72, rudder_chord=0.56,
        draft=2.25, keel_z=(-0.95, 0.75), keel_bulb=1.7, sprit=0.0, accent=(0.74, 0.52, 0.20),
    ),
}


class Lines:
    """The lines plan: every surface on board asks it where the hull and the deck are."""

    def __init__(self, spec):
        self.__dict__.update(spec)
        self.bow, self.stern = -self.loa / 2, self.loa / 2
        self.coaming_width = 0.15 if self.loa > 8 else 0.09

    def s(self, z):
        return (z - self.bow) / self.loa

    def half_beam(self, s):
        fore = np.clip(1 - s / self.sm, 0, 1)
        aft = np.clip((s - self.sm) / (1 - self.sm), 0, 1)
        return 0.022 + (self.beam - 0.022) * (1 - fore**2.15) * (1 - (1 - self.transom) * aft**2)

    def sheer(self, s):
        return self.fb + self.rise * np.clip(1 - s / 0.72, 0, 1) ** 2

    def breadth(self, s, y):
        """Half breadth at height y: fine V forward, firm bilge amidships, soft chine aft."""
        top, keel, beam = self.sheer(s), -self.keel_line(s), self.half_beam(s)
        full = smoothstep(0.12, 0.55, s)
        wide = lerp(top, 0.42 * top, full)
        e = lerp(1.22, 2.45, smoothstep(0.0, 0.5, s))
        if y >= wide:
            smooth = beam * (1 - 0.035 * full * ((y - wide) / max(top - wide, 1e-6)) ** 2)
        else:
            smooth = beam * max(1 - ((wide - y) / (wide - keel)) ** e, 0) ** (1 / e)
        aft = smoothstep(0.50, 0.86, s)
        if aft <= 0:
            return smooth
        reach = self.chine + 0.42
        if y >= self.chine:
            hard = beam * (0.955 + 0.045 * (y - self.chine) / (top - self.chine))
        else:
            arc = lambda q: max(1 - ((reach - q) / (reach - keel)) ** 2.5, 0) ** (1 / 2.5)
            hard = 0.955 * beam * arc(y) / arc(self.chine)
        return lerp(smooth, hard, aft)

    def keel_line(self, s):
        d = self.__dict__["depth"]
        if s < 0.46:
            return lerp(self.bow_depth, d, 1 - (1 - s / 0.46) ** 2)
        return lerp(d, 0.05, ((s - 0.46) / 0.54) ** 1.55)

    def edge(self, z):
        s = self.s(z)
        return self.breadth(s, self.sheer(s))

    def deck_y(self, x, z):
        s = self.s(z)
        crown = 0.045 * self.beam * (1 - smoothstep(0.9, 1, s))
        return self.sheer(s) + crown * (1 - (x / max(self.edge(z), 1e-3)) ** 2)

    def inner(self, z):
        """Where the side deck ends and the coachroof or the cockpit begins."""
        z0, z1, z2 = self.roof_z
        if z <= z0:
            return 0.0
        nose = math.sqrt(max(1 - max((z1 - z) / (z1 - z0), 0) ** 2.2, 0))
        width = lerp(self.roof_w, self.well_w, smoothstep(z1, z2 + 0.4, z))
        return min(nose * width, max(self.edge(z) - 0.26 * self.beam / 1.7, 0.0))

    def roof_height(self, z):
        z0, _, z2 = self.roof_z
        rise = math.sin(min((z - z0) / (0.62 * (z2 - z0)), 1) * math.pi / 2)
        return self.roof_h * max(rise, 0) ** 0.9

    def roof_point(self, z, phi):
        """Coachroof section: a rounded box whose sides lean inwards; phi runs from deck to centre."""
        w, h = self.inner(z), self.roof_height(z)
        n = 2 / 3.6
        up = math.sin(phi) ** n
        x = w * max(math.cos(phi), 0) ** n * (1 - 0.10 * up)
        crown = 0.10 * h * (1 - (x / max(w, 1e-3)) ** 2)
        return np.array([x, self.deck_y(w, z) + h * up + crown * up, z])

    def roof_y(self, x, z):
        """Height of the roof surface above a point, for seating hatches and hardware."""
        phis = np.linspace(0.02, math.pi / 2, 60)
        pts = [self.roof_point(z, p) for p in phis]
        return float(np.interp(-abs(x), [-p[0] for p in pts], [p[1] for p in pts]))


def mirrored(points):
    return np.asarray(points, float) * np.array([-1.0, 1.0, 1.0])


def build_hull(L, part):
    zs = L.bow + L.loa * np.linspace(0, 1, 104) ** 1.25
    water = [0.035, 0.115]
    upper = list(np.linspace(water[1], L.sole, 5)[1:])
    cove = 0.045 * L.fb
    keel_rows = 15
    tops = 7

    def section(z):
        s = L.s(z)
        top, keel = L.sheer(s), -L.keel_line(s)
        # Even steps of angle crowd the rows where the bilge turns.
        ys = [keel + (water[0] - keel) * (1 - math.cos(a)) for a in np.linspace(0, math.pi / 2, keel_rows)]
        ys += [water[1]] + upper
        ys += list(np.linspace(L.sole, top - 3.2 * cove, tops)[1:]) + [top - 2.2 * cove, top]
        return [np.array([L.breadth(s, y) if i else 0.0, y, z]) for i, y in enumerate(ys)]

    rows = np.array([section(z) for z in zs]).transpose(1, 0, 2)
    count = len(rows)

    def color(r):
        if r < keel_rows - 1:
            return L.bottom
        if r == keel_rows - 1:
            return L.boot
        return L.cove if r == count - 3 else L.topside

    for pts, toward in ((rows, (1, 0, 0)), (mirrored(rows), (-1, 0, 0))):
        part.grid(pts, "Gelcoat", color, angle=24, toward=toward)

    # Transom: open above the cockpit sole on the sport boats.
    edge = rows[:, -1]
    # The gate meets the inner face of the coamings, see build_cockpit().
    gate = L.inner(L.stern) - L.coaming_width - 0.03
    for sign in (1, -1):
        strip = []
        for p in edge:
            hollow = L.open_stern and p[1] > L.sole + 1e-6
            strip.append([[sign * (min(gate, p[0]) if hollow else 0.0), p[1], p[2]], [sign * p[0], p[1], p[2]]])
        strip = np.array(strip)
        split = next(i for i, p in enumerate(edge) if p[1] >= L.sole - 1e-6)
        part.grid(strip[: split + 1], "Gelcoat", color, toward=(0, 0, 1))
        rest = strip[split:].copy()
        if L.open_stern:
            rest[0, 0, 0] = sign * gate
        part.grid(rest, "Gelcoat", lambda r: color(r + split), toward=(0, 0, 1))
    return rows


def build_deck(L, part):
    z0, _, z2 = L.roof_z
    zs = np.unique(np.concatenate([
        L.bow + (z0 - L.bow) * np.linspace(0, 1, 26) ** 1.2, z0 + (z2 - z0) * np.linspace(0, 1, 44) ** 1.5,
        np.linspace(z2, L.stern, 34),
    ]))
    margin = 0.05
    for sign in (1, -1):
        planks, covering = [], []
        for z in zs:
            a, b = L.inner(z), L.edge(z)
            row = []
            inset = max(b - margin * 1.6, 0.0)
            lo = min(a, inset)
            for x in np.linspace(lo, inset, 9):
                row.append((sign * x, L.deck_y(x, z), z, (b - x) / 0.6, z / 1.2))
            planks.append(row)
            covering.append([(sign * x, L.deck_y(x, z) + 0.004, z) for x in np.linspace(inset, b, 3)])
        planks = np.array(planks)
        part.grid(planks[..., :3], "Deck", L.deck_tone, uv=planks[..., 3:], toward=(0, 1, 0))
        part.grid(np.array(covering), "Gelcoat", L.roof, toward=(0, 1, 0))
        # Toe rail: a low bright-finished cap that catches the light along the whole sheer.
        cap = []
        for z in L.bow + 0.12 + (L.loa - 0.16) * np.linspace(0, 1, 90) ** 1.2:
            b, y = L.edge(z), L.sheer(L.s(z))
            w = 0.028 if L.loa < 12 else 0.045
            h = 0.032 if L.loa < 12 else 0.055
            cap.append([(sign * (b + 0.008), y - 0.012, z), (sign * (b + 0.008), y + h, z),
                        (sign * (b - w), y + h, z), (sign * (b - w - 0.006), y - 0.004, z)])
        trim = (0.30, 0.165, 0.085) if L.loa > 12 else CARBON
        part.grid(np.array(cap), "Fittings", trim, finish="plastic", toward=(0, 1, 0), angle=30)


def build_roof(L, part):
    z0, _, z2 = L.roof_z
    zs = z0 + (z2 - z0) * np.linspace(0.0004, 1, 60) ** 1.6
    phis = np.linspace(0, math.pi / 2, 22)
    grid = np.array([[L.roof_point(z, p) for p in phis] for z in zs])
    for pts in (grid, mirrored(grid)):
        part.grid(pts, "Gelcoat", L.roof, angle=40, toward=(0, 1, 0))
    # Aft bulkhead, from the roof line down to the cockpit sole.
    rim = grid[-1]
    for sign in (1, -1):
        strip = [[(sign * p[0], p[1], z2), (sign * p[0], L.sole, z2)] for p in rim]
        part.grid(np.array(strip), "Gelcoat", L.roof, toward=(0, 0, 1))

    # Wrap-around tinted glazing, faired into the coachroof side.
    a, b = z0 + 0.20 * (z2 - z0), z2 - 0.10 * (z2 - z0)
    for sign in (1, -1):
        rows = []
        for t in np.linspace(-1, 1, 44):
            z = lerp(a, b, (t + 1) / 2)
            end = max((abs(t) - 0.86) / 0.14, 0)
            half = 0.5 * math.sqrt(max(1 - end * end, 0.0)) * (0.55 + 0.45 * smoothstep(-1, -0.1, t))
            row = []
            for v in np.linspace(-half, half, 7):
                up = np.clip(0.55 + 0.50 * v, 0.05, 0.97)
                p = L.roof_point(z, math.asin(up ** (3.6 / 2)))
                row.append((sign * (p[0] + 0.007), p[1] + 0.003, z))
            rows.append(row)
        part.grid(np.array(rows), "Fittings", GLASS, finish="glass", toward=(sign, 0.2, 0))

    # Companionway: dark opening, washboard frame and sliding hatch.
    top = L.roof_y(0, z2)
    w = 0.30 if L.loa < 8 else 0.36
    low = L.sole + (0.14 if L.loa < 8 else 0.30)
    part.box((0, (low + top - 0.03) / 2, z2 + 0.004), (2 * w, top - 0.03 - low, 0.02), (0.01, 0.011, 0.013), "rubber", 0.004)
    for x in (-w - 0.02, w + 0.02):
        part.box((x, (low + top) / 2 - 0.01, z2 + 0.014), (0.045, top - low + 0.02, 0.03), L.roof, bevel=0.008, mat="Gelcoat")
    part.box((0, low - 0.02, z2 + 0.016), (2 * w + 0.13, 0.045, 0.036), L.roof, bevel=0.008, mat="Gelcoat")
    slide = 0.55 if L.loa < 8 else 0.85
    part.box((0, L.roof_y(0, z2 - slide / 2) + 0.018, z2 - slide / 2 + 0.03), (2 * w + 0.08, 0.034, slide), (0.03, 0.035, 0.04), "glass", 0.012)
    for x in (-w - 0.075, w + 0.075):
        part.box((x, L.roof_y(x, z2 - slide) + 0.012, z2 - slide), (0.03, 0.03, 2 * slide), L.roof, bevel=0.008, mat="Gelcoat")


def build_cockpit(L, part):
    z2 = L.roof_z[2]
    end = L.stern if L.open_stern else L.stern - 0.42
    bench_end = None if L.seat is None else (L.helm[0] - 0.72)
    rim = L.coaming_width
    bench = 0.46

    def profile(z, seated):
        w, d = L.inner(z), L.deck_y(L.inner(z), z)
        fade = 1 - 0.75 * smoothstep(end - 0.9, end, z)
        top = d + L.coaming * fade
        r = 0.018
        pts = [(w, d - 0.02), (w - 0.012, top - r), (w - 0.012 - r, top), (w - rim + r, top), (w - rim, top - r)]
        if seated:
            pts += [(w - rim - 0.05, L.seat), (w - rim - 0.05 - bench, L.seat), (w - rim - 0.05 - bench, L.sole)]
        else:
            pts += [(w - rim - 0.03, L.sole)]
        return pts

    zones = [(z2, end, False)] if bench_end is None else [(z2, bench_end, True), (bench_end, end, False)]
    for a, b, seated in zones:
        rows = [[(x, y, z) for x, y in profile(z, seated)] for z in np.linspace(a, b, 16)]
        rows = np.array(rows)
        for sign in (1, -1):
            pts = rows * np.array([sign, 1, 1])
            part.grid(pts[:, :6], "Gelcoat", L.roof, toward=(-sign * 0.4, 1, 0), angle=35)
            if seated:
                seat = pts[:, 5:7].copy()
                uv = [[((abs(p[0]) - abs(r[0][0])) / 0.6, p[2] / 1.2) for p in r] for r in seat]
                part.grid(seat + np.array([0, 0.002, 0]), "Deck", L.deck_tone, uv=uv, toward=(0, 1, 0))
                part.grid(pts[:, 6:8], "Gelcoat", L.roof, toward=(-sign, 0, 0))
                # Bench end panel, facing the helm.
                x0, x1 = pts[-1, 5, 0], pts[-1, 6, 0]
                part.raw([(x0, L.seat, b), (x1, L.seat, b), (x1, L.sole, b), (x0, L.sole, b)], [(0, 1, 2, 3)], "Gelcoat", L.roof, toward=(0, 0, 1))
        sole, uv = [], []
        for z in np.linspace(a, b, 16):
            w = profile(z, seated)[-1][0]
            xs = np.linspace(-w, w, 9)
            sole.append([(x, L.sole, z) for x in xs])
            uv.append([(x / 0.6, z / 1.2) for x in xs])
        part.grid(np.array(sole), "Deck", L.deck_tone, uv=uv, toward=(0, 1, 0))
        # Coaming ends at an open stern.
        if L.open_stern and b == end:
            for sign in (1, -1):
                # Only what stands above the deck: the transom already closes everything below.
                p = profile(b, False)[:5]
                low = p[0][1]
                ring = [(sign * x, y, b + 0.003) for x, y in [*p, (p[4][0] - 0.004, low)]]
                part.raw(ring, [tuple(range(len(ring)))], "Gelcoat", L.roof, toward=(0, 0, 1))

    if not L.open_stern:
        w = L.inner(end)
        d = L.deck_y(w, end)
        # Aft deck with a stern locker, and the bulkhead that closes the well.
        xs = np.linspace(-w, w, 13)
        zs = np.linspace(end, L.stern, 5)
        grid = [[(x, d + 0.012, z) for x in xs] for z in zs]
        uv = [[(x / 0.6, z / 1.2) for x in xs] for z in zs]
        part.grid(np.array(grid), "Deck", L.deck_tone, uv=uv, toward=(0, 1, 0))
        part.grid(np.array([[(x, L.sole, end) for x in xs], [(x, d + 0.012, end) for x in xs]]), "Gelcoat", L.roof, toward=(0, 0, -1))
        # Fold-down bathing platform.
        hw = 0.62 * L.half_beam(1.0)
        part.box((0, 0.40, L.stern + 0.26), (2 * hw, 0.06, 0.52), L.roof, bevel=0.02, mat="Gelcoat")
        top = [[(x, 0.434, z) for x in np.linspace(-hw + 0.05, hw - 0.05, 9)] for z in (L.stern + 0.03, L.stern + 0.47)]
        part.grid(np.array(top), "Deck", L.deck_tone, uv=[[(p[0] / 0.6, p[2] / 1.2) for p in r] for r in top], toward=(0, 1, 0))
        part.box((0, 0.80, L.stern + 0.006), (2 * hw, 0.68, 0.014), L.topside, bevel=0.005, mat="Gelcoat")


def hull_patch(L, part, z_range, y_at, color, mat="Fittings", finish="glass", cols=26, lift=0.006, rounded=0.0):
    """Lays a panel on the topsides; y_at(t) gives its lower and upper edge along the length."""
    for sign in (1, -1):
        rows = []
        for i in range(cols + 1):
            # Tight steps at both ends, where the corners turn.
            t = (1 - math.cos(math.pi * i / cols)) / 2 if rounded else i / cols
            z = lerp(*z_range, t)
            lo, hi = y_at(t)
            if rounded:
                e = max((abs(2 * t - 1) - (1 - rounded)) / rounded, 0)
                k = math.sqrt(max(1 - e * e, 0.0004))
                mid = (lo + hi) / 2
                lo, hi = mid + (lo - mid) * k, mid + (hi - mid) * k
            rows.append([(sign * (L.breadth(L.s(z), y) + lift), y, z) for y in np.linspace(lo, hi, 6)])
        part.grid(np.array(rows), mat, color, finish=finish, toward=(sign, 0, 0))


def lettering(L, part, text, z_aft, y, size, color):
    """Class name on both quarters, wrapped onto the hull surface."""
    curve = bpy.data.curves.new("lettering", "FONT")
    curve.body = text
    curve.font = bpy.data.fonts.load(
        os.path.join(bpy.utils.system_resource("DATAFILES", path="fonts"), "Inter.woff2")
    )
    curve.offset = 0.012 * size
    curve.shear = 0.18
    curve.size = size
    curve.space_character = 1.12
    curve.resolution_u = 3
    obj = bpy.data.objects.new("lettering", curve)
    bpy.context.collection.objects.link(obj)
    mesh = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    flat = [(v.co.x, v.co.y) for v in mesh.vertices]
    faces = [tuple(p.vertices) for p in mesh.polygons]
    width = max(p[0] for p in flat)
    for sign in (1, -1):
        verts = []
        for u, v in flat:
            # Reads from left to right on either side of the boat.
            z = z_aft - u if sign > 0 else z_aft - width + u
            verts.append((sign * (L.breadth(L.s(z), y + v) + 0.006), y + v, z))
        part.raw(verts, faces, "Fittings", color, None, "plastic", toward=(sign, 0, 0))
    bpy.data.objects.remove(obj)


def winch(part, x, y, z, k=1.0):
    part.revolve([(0.0, 0), (0.088 * k, 0), (0.084 * k, 0.028 * k), (0.060 * k, 0.034 * k)], (x, y, z), CARBON, "carbon", 24)
    part.revolve([(0.060 * k, 0.030 * k), (0.052 * k, 0.065 * k), (0.054 * k, 0.100 * k), (0.066 * k, 0.118 * k)], (x, y, z), STEEL, "steel", 24)
    for h in (0.052, 0.066, 0.080):
        part.revolve([(0.058 * k, (h - 0.007) * k), (0.066 * k, h * k), (0.058 * k, (h + 0.007) * k)], (x, y, z), (0.78, 0.80, 0.80), "rope", 20)
    part.revolve([(0.066 * k, 0.118 * k), (0.074 * k, 0.124 * k), (0.074 * k, 0.138 * k), (0.030 * k, 0.146 * k), (0.0, 0.146 * k)], (x, y, z), CARBON, "carbon", 24)


def hatch(part, L, x, z, w, d):
    y = L.roof_y(x, z) if L.roof_z[0] < z < L.roof_z[2] and abs(x) < L.inner(z) else L.deck_y(x, z)
    ahead = L.roof_y(x, z - d / 2) if L.roof_z[0] < z - d / 2 else L.deck_y(x, z - d / 2)
    tilt = math.atan2(y - ahead, d / 2)
    part.box((x, y + 0.010, z), (w + 0.05, 0.03, d + 0.05), ALLOY, "alloy", 0.012, (tilt, 0, 0))
    part.box((x, y + 0.024, z), (w, 0.016, d), GLASS, "glass", 0.007, (tilt, 0, 0))


def cleat(part, x, y, z):
    part.box((x, y + 0.012, z), (0.035, 0.024, 0.10), STEEL, "steel", 0.006)
    part.tube([(x, y + 0.035, z - 0.11), (x, y + 0.042, z), (x, y + 0.035, z + 0.11)], 0.012, seg=6)


def build_rails(L, part):
    """Pulpit, pushpits, stanchions and lifelines, set just inside the toe rail."""
    post = 0.61 if L.loa > 8 else 0.50
    r = 0.0125
    at = lambda z, h, inset=0.055: np.array([L.edge(z) - inset, L.sheer(L.s(z)) + h, z])
    aft_start = L.stern - (1.15 if L.loa < 12 else 1.55)
    fore_end = L.bow + (0.95 if L.loa < 12 else 1.25)
    for sign in (1, -1):
        m = np.array([sign, 1, 1])
        zs = np.linspace(fore_end, aft_start, 6 if L.loa > 8 else 4)
        for z in zs[1:-1]:
            a, b = at(z, 0), at(z, post)
            part.tube([a * m, b * m], r, seg=8)
            part.revolve([(0.0, 0), (0.030, 0), (0.026, 0.02), (0.014, 0.055), (0.013, 0.06)], a * m, STEEL, "steel", 10)
        for h in (post, 0.5 * post):
            wire = [at(z, h) * m for z in np.linspace(fore_end, aft_start, 26)]
            part.tube(wire, 0.0045, (0.70, 0.72, 0.74), "steel", 5, False)
        # Pushpit quarter.
        zc = L.stern - 0.08
        top = [at(aft_start, post), at(L.stern - 0.5, post + 0.02), at(zc, post + 0.02, 0.10), np.array([L.edge(zc) - 0.55, L.fb + post + 0.02, zc])]
        loop = catmull(top, 7)
        part.tube([p * m for p in loop], r * 1.15, seg=10)
        low = [p - np.array([0, 0.5 * post, 0]) for p in loop]
        part.tube([p * m for p in low], r, seg=8)
        for q in (loop[0], loop[7], loop[-1]):
            foot = np.array([min(q[0], L.edge(q[2]) - 0.05), L.deck_y(q[0], q[2]) - 0.02, q[2]])
            part.tube([foot * m, q * m], r, seg=8)
    # Pulpit: one continuous bend round the bow.
    zt = L.bow + 0.10
    side = [at(fore_end, post), at(fore_end - 0.35, post + 0.03), np.array([0.17, L.sheer(0) + post + 0.05, zt])]
    path = side + [p * np.array([-1, 1, 1]) for p in side[::-1]]
    part.tube(catmull(path, 8), r * 1.15, seg=10)
    lower = [p - np.array([0, 0.5 * post, 0]) for p in side]
    for sign in (1, -1):
        m = np.array([sign, 1, 1])
        part.tube([p * m for p in catmull(lower, 7)], r, seg=8)
        for q in (side[0], np.array([0.165, L.sheer(0) + post + 0.05, zt + 0.05])):
            z = q[2] + (0.0 if q is side[0] else 0.28)
            foot = np.array([max(L.edge(z) - 0.055, 0.02), L.deck_y(L.edge(z), z), z])
            part.tube([foot * m, q * m], r, seg=8)


def build_fittings(L, part):
    z0, z1, z2 = L.roof_z
    big = L.loa > 8
    # Hatches.
    if big:
        hatch(part, L, 0, lerp(z0, z2, 0.36), 0.50, 0.50)
        hatch(part, L, 0, z0 - 0.55 * L.loa / 11, 0.52, 0.52)
        for x in (-0.44, 0.44):
            hatch(part, L, x * L.roof_w, lerp(z0, z2, 0.63), 0.34, 0.24)
    else:
        hatch(part, L, 0, z0 - 0.30, 0.42, 0.42)
        # Jib lead blocks and a small winch on each side deck.
        for sign in (1, -1):
            part.box((sign * 0.82, L.deck_y(0.82, 0.16) + 0.030, 0.16), (0.045, 0.055, 0.09), CARBON, "carbon", 0.012)
            winch(part, sign * 0.84, L.deck_y(0.84, 0.92), 0.92, 0.72)
    # Halyard clutches, turning blocks and lines led aft over the roof.
    if big:
        for sign in (1, -1):
            x0 = sign * 0.60 * L.roof_w
            for i in range(4):
                x = x0 + sign * (i - 1.5) * 0.045
                z = z2 - 0.62
                y = L.roof_y(x, z)
                part.box((x, y + 0.028, z), (0.036, 0.052, 0.16), CARBON, "carbon", 0.008)
                part.box((x, y + 0.062, z - 0.03), (0.020, 0.012, 0.12), (0.75, 0.10, 0.06) if i % 2 else (0.05, 0.25, 0.55), "plastic", 0.004, (0.18, 0, 0))
                line = [(lerp(sign * 0.10, x, smoothstep(0, 1, t)), L.roof_y(x, lerp(L.mast_z + 0.10, z, t)) + 0.018, lerp(L.mast_z + 0.10, z, t)) for t in np.linspace(0, 1, 9)]
                part.tube(line, 0.006, [(0.80, 0.80, 0.78), (0.65, 0.10, 0.08), (0.08, 0.22, 0.50), (0.78, 0.62, 0.12)][i], "rope", 5, False)
            wx, wz = sign * 0.62 * L.roof_w, z2 - 0.28
            winch(part, wx, L.roof_y(wx, wz), wz, 1.0)
            # Primary winches on the coaming, within reach of the helm.
            pz = L.helm[0] - 0.98
            px = L.inner(pz) - 0.075
            winch(part, sign * px, L.deck_y(px, pz) + L.coaming, pz, 1.25)
            # Genoa track and car.
            tz0, tz1 = lerp(z1, z2, 0.10), z2 + 0.35
            track = [(sign * (L.inner(z) + 0.17), L.deck_y(L.inner(z) + 0.17, z) + 0.014, z) for z in np.linspace(tz0, tz1, 12)]
            part.tube(track, 0.013, CARBON, "alloy", 6)
            c = np.array(track[6])
            part.box(c + (0, 0.03, 0), (0.05, 0.05, 0.13), CARBON, "carbon", 0.012)
            # Handrail on the coachroof.
            hr = [(sign * 0.80 * L.inner(z), L.roof_y(0.80 * L.inner(z), z) + 0.055, z) for z in np.linspace(z1 + 0.1, z2 - 0.8, 10)]
            part.tube(hr, 0.011, seg=8)
            for p in hr[::3]:
                part.tube([(p[0], p[1] - 0.06, p[2]), p], 0.009, seg=6)
    # Mainsheet track: across the sole on the sport boats, on the roof of the cruiser.
    if L.loa < 12:
        tz = 2.35 if big else 1.35
        half = (L.inner(tz) - 0.22) if not big else 0.66
        ty = L.sole + 0.06 if big else L.sole + 0.26
        part.tube([(-half, ty, tz), (half, ty, tz)], 0.022, CARBON, "alloy", 8)
        part.box((0, ty + 0.035, tz), (0.11, 0.05, 0.08), CARBON, "carbon", 0.012)
        for x in (-half, half):
            part.box((x, (ty + L.sole) / 2, tz), (0.05, ty - L.sole, 0.07), CARBON, "carbon", 0.01)
    # Bow: stem fitting, sprit or anchor.
    top = L.sheer(0)
    part.box((0, top - 0.01, L.bow + 0.09), (0.10, 0.07, 0.24), STEEL, "steel", 0.015)
    if L.sprit:
        tip = L.bow - L.sprit
        k = L.loa / 11
        part.tube([(0, top - 0.10 * k, L.bow + 0.9), (0, top - 0.07 * k, L.bow), (0, top - 0.03 * k, tip)], lambda t: lerp(0.060, 0.038, t) * max(k, 0.72), CARBON, "carbon", 14)
        part.revolve([(0.0, -0.02), (0.045 * k, -0.02), (0.048 * k, 0.02), (0.0, 0.03)], (0, top - 0.03 * k, tip), STEEL, "steel", 12, "z")
        part.tube([(0, top - 0.04, tip + 0.04), (0, 0.20, L.bow + 0.012)], 0.006, (0.12, 0.13, 0.14), "rope", 5)
    else:
        ay = top + 0.02
        part.box((0, ay, L.bow - 0.10), (0.13, 0.045, 0.62), STEEL, "steel", 0.012)
        part.revolve([(0.0, -0.05), (0.035, -0.05), (0.028, 0), (0.035, 0.05), (0.0, 0.05)], (0, ay + 0.02, L.bow - 0.36), RUBBER, "rubber", 12, "x")
        part.tube([(0, ay + 0.045, L.bow + 0.35), (0, ay + 0.05, L.bow - 0.30), (0, ay - 0.10, L.bow - 0.46), (0, ay - 0.30, L.bow - 0.44)], 0.018, (0.62, 0.64, 0.66), "alloy", 8)
        for sign in (1, -1):
            blade = [(0, ay - 0.36, L.bow - 0.52), (sign * 0.13, ay - 0.27, L.bow - 0.36), (0, ay - 0.27, L.bow - 0.20), (0, ay - 0.31, L.bow - 0.36)]
            for w in ((0, 1, 3), (1, 2, 3)):
                for toward in ((0, 1, 0), (0, -1, 0)):
                    part.raw([blade[i] for i in w], [(0, 1, 2)], "Fittings", (0.62, 0.64, 0.66), None, "alloy", toward=toward)
        part.box((0, L.deck_y(0, L.bow + 0.95) + 0.07, L.bow + 0.95), (0.22, 0.15, 0.30), STEEL, "steel", 0.03)
    for sign in (1, -1):
        for z in (L.bow + 0.75 * L.loa / 11, *(() if not big else (0.6,)), L.stern - 0.42):
            x = L.edge(z) - 0.13
            cleat(part, sign * x, L.deck_y(x, z), z)
    # Chainplates.
    cz = L.mast_z + 0.32
    for sign in (1, -1):
        x = L.edge(cz) - 0.10
        part.box((sign * x, L.deck_y(x, cz) + 0.05, cz), (0.014, 0.12, 0.07), STEEL, "steel", 0.004)

    if L.helm is None:
        # Toe straps and a grab bar for the crew of the sport boat.
        for sign in (1, -1):
            strap = [(sign * 0.34, L.sole + 0.015, 0.35), (sign * 0.34, L.sole + 0.075, 0.55), (sign * 0.34, L.sole + 0.075, 2.35), (sign * 0.34, L.sole + 0.015, 2.55)]
            part.tube(strap, 0.017, (0.03, 0.10, 0.22), "canvas", 6)
        return

    hz, hx = L.helm
    for sign in (1, -1):
        x = sign * hx
        # Pedestal with a raked binnacle; the wheel itself is animated by the app.
        ped = [(0.0, 0), (0.15, 0), (0.135, 0.03), (0.085, 0.10), (0.070, 0.42), (0.085, 0.70), (0.120, 0.83), (0.125, 0.89), (0.0, 0.89)]
        part.revolve(ped, (x, L.sole, hz - 0.16), L.roof if L.loa > 12 else CARBON, "plastic" if L.loa > 12 else "carbon", 24)
        part.tube(catmull([(x - 0.17, L.sole + 0.80, hz - 0.20), (x - 0.165, L.sole + 1.04, hz - 0.27), (x, L.sole + 1.09, hz - 0.285), (x + 0.165, L.sole + 1.04, hz - 0.27), (x + 0.17, L.sole + 0.80, hz - 0.20)], 6), 0.0125, seg=10)
    part.box((0, L.sole + 0.008, hz + 0.35), (0.62, 0.014, 0.62), (0.05, 0.055, 0.06), "rubber", 0.005)

    if L.loa > 12:
        build_cruiser_extras(L, part)
    else:
        # Bulkhead compasses and repeaters either side of the companionway.
        for sign in (1, -1):
            part.revolve([(0.0, 0.0), (0.075, 0.0), (0.078, 0.02), (0.062, 0.05), (0.030, 0.062), (0.0, 0.064)], (sign * 0.62, L.seat + 0.26, L.roof_z[2] + 0.002), GLASS, "glass", 20, "z")
        for i in range(3):
            y = L.boom_y - 0.62
            part.box(((i - 1) * 0.21, y, L.mast_z + 0.16), (0.185, 0.135, 0.030), (0.015, 0.017, 0.02), "glass", 0.012)


def build_cruiser_extras(L, part):
    z2 = L.roof_z[2]
    canvas = (0.022, 0.045, 0.085)
    # Sprayhood: a canvas shell over two bows with a clear front.
    rows, front = [], []
    w0 = 0.93 * L.roof_w
    for t in np.linspace(0, 1, 12):
        z = lerp(z2 - 0.95, z2 + 0.62, t)
        h = 0.60 * math.sin(lerp(0.16, 1.0, min(t * 1.6, 1)) * math.pi / 2)
        base = L.roof_y(0.8 * L.roof_w, min(z, z2)) - 0.06
        row = []
        for a in np.linspace(0, math.pi, 25):
            c, s = math.cos(a), math.sin(a)
            x = w0 * math.copysign(abs(c) ** 0.62, c)
            row.append((x, base + h * abs(s) ** 0.62 * (1 if t < 1 else 0.995), z))
        rows.append(row)
    rows = np.array(rows)
    part.grid(rows[4:], "Fittings", canvas, finish="canvas", toward=(0, 1, 0), angle=70)
    part.grid(rows[4:] - np.array([0, 0.012, 0]), "Fittings", canvas, finish="canvas", toward=(0, -1, 0), angle=70)
    part.grid(rows[:5, 5:20], "Fittings", (0.10, 0.13, 0.15), finish="glass", toward=(0, 1, -0.3), angle=70)
    for cut in (slice(0, 6), slice(19, 25)):
        part.grid(rows[:5, cut], "Fittings", canvas, finish="canvas", toward=(0, 1, 0), angle=70)
    for i in (4, 11):
        part.tube(rows[i] - np.array([0, 0.014, 0]), 0.0125, seg=8)
    # Cockpit table with folded leaves.
    tz = lerp(z2, L.helm[0], 0.50)
    part.box((0, L.sole + 0.36, tz), (0.16, 0.70, 1.05), L.roof, bevel=0.03, mat="Gelcoat")
    part.box((0, L.sole + 0.72, tz), (0.30, 0.035, 1.12), (0.40, 0.235, 0.125), "plastic", 0.012)
    for x in (-0.165, 0.165):
        part.box((x, L.sole + 0.58, tz), (0.022, 0.26, 1.06), (0.40, 0.235, 0.125), "plastic", 0.008)
    # Bench cushions.
    for sign in (1, -1):
        for a, b in ((z2 + 0.30, tz - 0.03), (tz + 0.03, L.helm[0] - 0.80)):
            x = L.inner((a + b) / 2) - 0.15 - 0.05 - 0.23
            part.box((sign * x, L.seat + 0.035, (a + b) / 2), (0.44, 0.065, b - a), (0.62, 0.60, 0.55), "canvas", 0.028, seg=3)
    # Coachroof liferaft canister and dorade vents.
    lz = lerp(L.roof_z[0], z2, 0.20)
    part.box((0, L.roof_y(0, lz) + 0.10, lz), (0.62, 0.19, 0.40), WHITE, "plastic", 0.05, seg=3)
    for sign in (1, -1):
        vz = L.mast_z + 0.10
        x = sign * 0.62
        y = L.roof_y(x, vz)
        part.revolve([(0.0, 0), (0.06, 0), (0.05, 0.05), (0.045, 0.14)], (x, y, vz), STEEL, "steel", 16)
        part.revolve([(0.045, 0.14), (0.075, 0.17), (0.085, 0.215), (0.06, 0.25), (0.0, 0.262)], (x, y, vz), STEEL, "steel", 16)
    # Fenders stowed on the pushpit.
    for sign in (1, -1):
        x = sign * (L.edge(L.stern - 0.9) - 0.055)
        part.revolve([(0.0, -0.30), (0.05, -0.29), (0.10, -0.22), (0.105, 0.20), (0.05, 0.28), (0.018, 0.30), (0.0, 0.33)], (x, L.fb + 0.36, L.stern - 0.80), (0.80, 0.81, 0.80), "plastic", 16)


def foil(part, stations, color, mat="Gelcoat"):
    """Lofts a symmetric foil; each station is (y, z_leading, chord, thickness)."""
    xs = (1 - np.cos(np.linspace(0, math.pi, 15))) / 2
    half = 5 * (0.2969 * np.sqrt(xs) - 0.1260 * xs - 0.3516 * xs**2 + 0.2843 * xs**3 - 0.1036 * xs**4)
    rings = []
    for y, z, chord, thick in stations:
        side = [(half[i] * thick * chord, y, z + xs[i] * chord) for i in range(len(xs))]
        rings.append(side + [(-p[0], p[1], p[2]) for p in side[-2:0:-1]])
    part.grid(rings, mat, color, finish="plastic", wrap=True, angle=50)
    tip = rings[-1]
    part.raw(tip, [tuple(range(len(tip)))], mat, color, None, "plastic", toward=(0, -1, 0))


def build_keel(L, part):
    a, b = L.keel_z
    root = -0.55 * L.__dict__["depth"]
    tip = -L.draft + 0.16 * L.loa / 11
    fin = [(lerp(root, tip, t), lerp(a, a + 0.24 * (b - a), t), (b - a) * lerp(1.0, 0.62, t), lerp(0.12, 0.13, t)) for t in np.linspace(0, 1, 7)]
    foil(part, fin, L.bottom)
    r = 0.155 * (L.loa / 11) ** 0.9
    length = L.keel_bulb
    mid = a + 0.24 * (b - a) + 0.31 * (b - a)
    ring = []
    for u in (1 - np.cos(np.linspace(0, math.pi, 22))) / 2:
        rr = r * (2.6 * math.sqrt(max(u, 0)) * (1 - u) ** 0.62) / 1.33
        ring.append([(rr * 1.12 * math.cos(q), tip - 0.02 + rr * 0.82 * math.sin(q), mid - 0.45 * length + u * length) for q in np.linspace(0, 2 * math.pi, 20, endpoint=False)])
    part.grid(ring, "Gelcoat", L.bottom, wrap=True, angle=60, toward="keep")


def build_rudder(L, part):
    c, d = L.rudder_chord, L.rudder_depth
    if L.helm is None:
        # Transom-hung blade in a cassette, with tiller and extension.
        foil(part, [(L.sheer(1) - 0.10, L.rudder_z - 0.10, c * 0.95, 0.12), (0.10, L.rudder_z - 0.10, c, 0.13), (-0.5 * d, L.rudder_z - 0.08, c * 0.92, 0.12), (-d, L.rudder_z - 0.02, c * 0.58, 0.11)], L.topside)
        y = L.sheer(1) + 0.06
        part.box((0, y - 0.10, L.rudder_z + 0.03), (0.075, 0.20, 0.30), CARBON, "carbon", 0.015)
        tiller = catmull([(0, y, L.rudder_z + 0.04), (0, y + 0.05, L.rudder_z - 0.40), (0, y + 0.13, L.rudder_z - 1.12)], 7)
        part.tube(tiller, lambda t: lerp(0.026, 0.017, t), CARBON, "carbon", 12)
        part.tube([(0, y + 0.15, L.rudder_z - 1.08), (0.34, y + 0.21, L.rudder_z - 0.86), (0.62, y + 0.25, L.rudder_z - 0.68)], 0.0105, CARBON, "carbon", 8)
        part.revolve([(0.0, -0.02), (0.021, -0.01), (0.021, 0.08), (0.0, 0.09)], (0.62, y + 0.25, L.rudder_z - 0.68), RUBBER, "rubber", 10, "x")
        for h in (0.18, 0.62):
            part.box((0, h, L.rudder_z - 0.055), (0.06, 0.05, 0.10), STEEL, "steel", 0.008)
        return
    top = -L.keel_line(L.s(L.rudder_z)) + 0.05
    fin = [(lerp(top, -d, t), L.rudder_z - lerp(0.24, 0.16, t) * c, c * lerp(1, 0.60, t**1.4), lerp(0.16, 0.11, t)) for t in np.linspace(0, 1, 7)]
    foil(part, fin, L.bottom)
    part.tube([(0, top - 0.1, L.rudder_z), (0, top + 0.18, L.rudder_z)], 0.045, STEEL, "steel", 12)


def build_mast(L, part):
    foot = L.roof_y(0, L.mast_z) if L.roof_z[0] < L.mast_z < L.roof_z[2] else L.deck_y(0, L.mast_z)
    rx, rz = L.mast_r
    carbon = L.loa < 12
    tone, finish = (CARBON, "carbon") if carbon else ((0.80, 0.81, 0.82), "alloy")
    rings = []
    for t in np.linspace(0, 1, 16):
        k = 1 if t < 0.62 else lerp(1, 0.62, ((t - 0.62) / 0.38) ** 1.2)
        y = lerp(foot - 0.02, L.mast_top, t)
        rings.append([(k * rx * math.cos(a), y, L.mast_z + k * rz * math.sin(a)) for a in np.linspace(2 * math.pi, 0, 20, endpoint=False)])
    part.grid(rings, "Fittings", tone, finish=finish, wrap=True, angle=60, toward="keep")
    part.revolve([(0.0, 0.03), (1.9 * rz, 0.0), (1.8 * rz, 0.03), (1.15 * rz, 0.055)], (0, foot - 0.012, L.mast_z), STEEL, "steel", 20)
    # Luff track, masthead crane and gooseneck.
    part.box((0, (L.boom_y + L.mast_top) / 2, L.mast_z + 0.93 * rz), (0.022, L.mast_top - L.boom_y - 0.25, 0.028), CARBON, "alloy", 0.004)
    part.box((0, L.mast_top + 0.012, L.mast_z + 0.06), (0.07, 0.05, 0.40 * L.loa / 11), tone, finish, 0.012)
    part.box((0, L.boom_y, L.mast_z + rz + 0.03), (0.055, 0.13, 0.08), STEEL, "steel", 0.012)
    span = L.mast_top - foot
    wire = (0.52, 0.55, 0.58)
    cz = L.mast_z + 0.32
    chain = L.edge(cz) - 0.10
    chain_y = L.deck_y(chain, cz) + 0.09
    crown = np.array([0, L.forestay_top - 0.02, L.mast_z + 0.03])
    for sign in (1, -1):
        m = np.array([sign, 1, 1])
        tips = []
        for frac, half in L.spreaders:
            y = foot + frac * span
            tip = np.array([half, y + 0.03, L.mast_z + 0.17 + 0.10 * half])
            tips.append(tip)
            blade = []
            for t in np.linspace(0, 1, 6):
                c = lerp(np.array([0.6 * rx, y, L.mast_z + 0.02]), tip, t)
                w, h = lerp(0.055, 0.028, t), lerp(0.014, 0.010, t)
                blade.append([c + (0, h * math.sin(a), w * math.cos(a)) for a in np.linspace(0, 2 * math.pi, 10, endpoint=False)])
            part.grid([[p * m for p in r] for r in blade], "Fittings", tone, finish=finish, wrap=True, angle=60)
        base = np.array([chain, chain_y, cz])
        cap = [base] + tips + [crown]
        for a, b in zip(cap, cap[1:]):
            part.tube([a * m, b * m], 0.0052, wire, "steel", 5, False)
        low = np.array([0.6 * rx, tips[0][1] - 0.06, L.mast_z])
        part.tube([(base + (-0.03, 0, 0.05)) * m, low * m], 0.0045, wire, "steel", 5, False)
        for q in range(len(tips)):
            up = crown if q == len(tips) - 1 else np.array([0.6 * rx, tips[q + 1][1] - 0.06, L.mast_z])
            part.tube([tips[q] * m, up * m], 0.0038, wire, "steel", 5, False)
        part.tube([base * m, (base + (tips[0] - base) * 0.055) * m], 0.011, STEEL, "steel", 8)
        # Split backstay, clear of the helm.
        bx = L.edge(L.stern - 0.12) - 0.16
        split = np.array([0, L.fb + 0.40 * span, lerp(L.stern, L.mast_z, 0.36)])
        part.tube([np.array([bx, L.fb + 0.04, L.stern - 0.12]) * m, split], 0.0045, wire, "steel", 5, False)
    part.tube([split, (0, L.mast_top, L.mast_z + 0.20 * L.loa / 11)], 0.0045, wire, "steel", 5, False)
    # Forestay foil with its furling drum.
    tack = np.array([0, L.sheer(0) + 0.05, L.forestay_z])
    head = np.array([0, L.forestay_top, L.mast_z + 0.09])
    part.tube([tack, head], 0.013, (0.50, 0.52, 0.55), "alloy", 6, False)
    d = (head - tack) / np.linalg.norm(head - tack)
    part.tube([tack + d * 0.16, tack + d * 0.17, tack + d * 0.25, tack + d * 0.26], lambda t: 0.075 if t in (0, 1) else 0.050, CARBON, "carbon", 16)
    # Radar and steaming light on the cruiser.
    if not carbon:
        ry = foot + 0.42 * span
        part.box((0, ry - 0.05, L.mast_z - rz - 0.16), (0.12, 0.03, 0.30), STEEL, "steel", 0.01)
        part.revolve([(0.0, 0), (0.24, 0.01), (0.26, 0.06), (0.25, 0.15), (0.20, 0.19), (0.0, 0.205)], (0, ry - 0.03, L.mast_z - rz - 0.26), WHITE, "plastic", 28)
    return foot


def build_boom(L, part):
    """Boom, vang and sheet blocks. The pivot is the gooseneck, on the axis of the mast's aft face."""
    z0 = L.mast_z + L.mast_r[1] + 0.05
    k = L.loa / 11
    carbon = L.loa < 12
    tone, finish = (CARBON, "carbon") if carbon else ((0.80, 0.81, 0.82), "alloy")
    rings = []
    for t in np.linspace(0, 1, 14):
        w, h = 0.060 * k * lerp(1, 0.80, t), 0.105 * k * lerp(1, 0.74, t)
        c = np.array([0, L.boom_y - 0.02 * k + 0.02 * k * t, z0 + 0.02 + t * L.boom_len])
        rings.append([c + (w * math.copysign(abs(math.cos(a)) ** 0.7, math.cos(a)), h * math.copysign(abs(math.sin(a)) ** 0.8, math.sin(a)), 0) for a in np.linspace(0, 2 * math.pi, 24, endpoint=False)])
    part.grid(rings, "Fittings", tone, finish=finish, wrap=True, angle=60, toward="keep")
    for ring, toward in ((rings[0], (0, 0, -1)), (rings[-1], (0, 0, 1))):
        part.raw(ring, [tuple(range(24))], "Fittings", ALLOY, None, "alloy", toward=toward)
    # Vang.
    foot = L.roof_y(0, L.mast_z) if L.roof_z[0] < L.mast_z < L.roof_z[2] else L.deck_y(0, L.mast_z)
    a = np.array([0, foot + 0.16, z0 + 0.01])
    b = np.array([0, L.boom_y - 0.09 * k, z0 + 0.30 * L.boom_len])
    part.tube([a, lerp(a, b, 0.55)], 0.026 * k, CARBON, "carbon", 12)
    part.tube([lerp(a, b, 0.5), b], 0.017 * k, STEEL, "steel", 12)
    # Outhaul and mainsheet blocks.
    sheet = 0.62 if L.loa < 12 else 0.52
    for t in (sheet, sheet + 0.05):
        c = (0, L.boom_y - 0.118 * k, z0 + t * L.boom_len)
        part.revolve([(0.0, -0.014), (0.036, -0.014), (0.028, 0), (0.036, 0.014), (0.0, 0.014)], c, CARBON, "carbon", 14, "x")
    return (0, L.boom_y, z0)


def bake_occlusion(objects):
    """Bakes ambient occlusion per corner and folds it into the colours."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 48
    scene.cycles.device = "CPU"
    scene.render.bake.target = "VERTEX_COLORS"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    scene.world.light_settings.distance = 0.9
    for obj in objects:
        layer = obj.data.color_attributes.new("AO", "FLOAT_COLOR", "CORNER")
        obj.data.color_attributes.active_color = layer
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type="AO")
        n = len(obj.data.loops)
        ao, col = np.empty(n * 4, np.float32), np.empty(n * 4, np.float32)
        obj.data.color_attributes["AO"].data.foreach_get("color", ao)
        obj.data.color_attributes["Col"].data.foreach_get("color", col)
        ao, col = ao.reshape(-1, 4), col.reshape(-1, 4)
        # Soften the bake per vertex, which hides noise on the big smooth panels.
        verts = np.empty(n, np.int32)
        obj.data.loops.foreach_get("vertex_index", verts)
        total = np.bincount(verts, ao[:, 0], len(obj.data.vertices))
        count = np.maximum(np.bincount(verts, minlength=len(obj.data.vertices)), 1)
        shade = 0.5 * ao[:, 0] + 0.5 * (total / count)[verts]
        col[:, :3] *= (0.30 + 0.70 * np.clip(shade * 1.08, 0, 1))[:, None]
        obj.data.color_attributes["Col"].data.foreach_set("color", col.ravel())
        obj.data.color_attributes.remove(obj.data.color_attributes["AO"])
        obj.data.color_attributes.active_color = obj.data.color_attributes["Col"]


def empty(name, location, parent):
    node = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(node)
    node.parent = parent
    node.location = (location[0], -location[2], location[1])
    return node


def build(vessel, out_dir):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    spec = VESSELS[vessel]
    L = Lines(spec)
    materials = create_materials(teak(TEAK) if L.deck == "teak" else nonskid(), FINISHES)

    hull = Part("HullMesh")
    build_hull(L, hull)
    build_deck(L, hull)
    build_roof(L, hull)
    build_cockpit(L, hull)
    build_rails(L, hull)
    build_fittings(L, hull)
    # Decals sit millimetres off the hull, so they would only bake dirt onto it and onto themselves.
    decals = Part("Decals")
    if vessel == "racer-11m":
        # A dark flash sweeping up the bow, and a slim cyan one riding on it.
        hull_patch(L, decals, (-5.36, -1.2), lambda t: (lerp(0.30, 0.86, t**0.8), lerp(0.92, 0.90, t)), CARBON, finish="plastic", lift=0.005, cols=40)
        hull_patch(L, decals, (-5.34, 0.4), lambda t: (lerp(0.22, 0.86, t**0.72), lerp(0.285, 0.875, t**0.72)), (0.0, 0.42, 0.56), finish="plastic", lift=0.008, cols=44)
        lettering(L, decals, "VELA 11", 4.55, 0.60, 0.36, CARBON)
    elif vessel == "trainer-7m":
        hull_patch(L, decals, (-3.30, 3.1), lambda t: (lerp(0.34, 0.27, t), lerp(0.36, 0.40, t)), (0.0, 0.225, 0.52), finish="plastic", lift=0.005, cols=40)
        lettering(L, decals, "VELA 7", 2.60, 0.46, 0.22, (0.0, 0.225, 0.52))
    else:
        hull_patch(L, decals, (-2.5, -0.6), lambda _t: (0.80, 1.00), GLASS, cols=48, rounded=0.10)
        hull_patch(L, decals, (0.3, 2.2), lambda _t: (0.80, 1.00), GLASS, cols=48, rounded=0.10)
        lettering(L, decals, "VELA 13", 5.75, 0.80, 0.26, (0.78, 0.60, 0.30))

    keel, rudder, mast, boom = Part("KeelMesh"), Part("RudderBladeMesh"), Part("MastMesh"), Part("BoomMesh")
    build_keel(L, keel)
    build_rudder(L, rudder)
    foot = build_mast(L, mast)
    pivot = build_boom(L, boom)

    rudder_at = (0, 0, L.rudder_z)
    mast_at = (0, foot, L.mast_z)
    built = {
        "hull": hull.build(materials),
        "keel": keel.build(materials),
        "rudder": rudder.build(materials, rudder_at),
        "mast": mast.build(materials, mast_at),
        "boom": boom.build(materials, pivot),
    }
    root = empty("BoatRoot", (0, 0, 0), None)
    rudder_pivot = empty("RudderPivot", rudder_at, root)
    mast_group = empty("MastGroup", mast_at, root)
    boom_pivot = empty("BoomPivot", np.subtract(pivot, mast_at), mast_group)
    stay = (0, L.sheer(0) + 0.05, L.forestay_z)
    empty("ForestayPivot", np.subtract(stay, mast_at), mast_group)
    for key, parent in (("hull", root), ("keel", root), ("rudder", rudder_pivot), ("mast", mast_group), ("boom", boom_pivot)):
        built[key].parent = parent
    bpy.context.view_layer.update()
    bake_occlusion(list(built.values()))
    bpy.ops.object.select_all(action="DESELECT")
    decals.build(materials).select_set(True)
    built["hull"].select_set(True)
    bpy.context.view_layer.objects.active = built["hull"]
    bpy.ops.object.join()

    path = os.path.join(out_dir, f"{vessel}.glb")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_yup=True, export_apply=False, export_animations=False,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False, export_image_format="WEBP",
        export_image_quality=92, export_cameras=False, export_lights=False, export_tangents=False,
    )
    tris = {k: sum(len(p.vertices) - 2 for p in o.data.polygons) for k, o in built.items()}
    print(f"[vessel] {vessel} {os.path.getsize(path)} bytes, triangles {tris}, total {sum(tris.values())}")


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1 :]
    for name in args[1:] or VESSELS:
        build(name, args[0])
