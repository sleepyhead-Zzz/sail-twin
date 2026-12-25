"""Seamless sea-foam field for the wake, bow wave, hull collar and whitecaps.

    blender -b --factory-startup -P scripts/blender/foam_texture.py -- <out.png>

Every channel is histogram-equalised, so `value > 1 - cover` paints exactly `cover` of the water:
  R  dissolve order of the foam: thin lace first, then clots, then a sheet with dark holes
  G  broad patches, tens of times larger than the lace
  B  fine bubbles
"""
import sys

import bpy
import numpy as np

SIZE = 1024
rng = np.random.default_rng(20)
axis = (np.arange(SIZE) + 0.5) / SIZE
X, Y = np.meshgrid(axis, axis)


def fbm(freq, octaves, gain=0.5, seed=0):
    """Tileable gradient noise."""
    r = np.random.default_rng(seed)
    total, amp = np.zeros((SIZE, SIZE)), 1.0
    for _ in range(octaves):
        angle = r.random((freq, freq)) * 2 * np.pi
        gx, gy = np.cos(angle), np.sin(angle)
        px, py = X * freq, Y * freq
        ix, iy = np.floor(px).astype(int), np.floor(py).astype(int)
        fx, fy = px - ix, py - iy
        u, v = (t * t * t * (t * (t * 6 - 15) + 10) for t in (fx, fy))

        def corner(dx, dy):
            a, b = (iy + dy) % freq, (ix + dx) % freq
            return gx[a, b] * (fx - dx) + gy[a, b] * (fy - dy)

        top = corner(0, 0) * (1 - u) + corner(1, 0) * u
        low = corner(0, 1) * (1 - u) + corner(1, 1) * u
        total += amp * (top * (1 - v) + low * v)
        amp *= gain
        freq *= 2
    return total


def cells(count, warp, seed):
    """Distance to the nearest cell wall (F2 - F1) of a jittered, warped, tileable Voronoi."""
    r = np.random.default_rng(seed)
    jx, jy = r.random((count, count)), r.random((count, count))
    px, py = (X + warp[0]) * count, (Y + warp[1]) * count
    ix, iy = np.floor(px).astype(int), np.floor(py).astype(int)
    f1 = np.full((SIZE, SIZE), 9.0)
    f2 = np.full((SIZE, SIZE), 9.0)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            cx, cy = ix + dx, iy + dy
            d = np.hypot(cx + jx[cy % count, cx % count] - px, cy + jy[cy % count, cx % count] - py)
            f2 = np.where(d < f1, f1, np.minimum(f2, d))
            f1 = np.minimum(f1, d)
    return f2 - f1


def equalise(field):
    order = np.argsort(field, axis=None)
    ranks = np.empty(order.size)
    ranks[order] = np.linspace(0, 1, order.size)
    return ranks.reshape(field.shape)


def warp(amount, seed):
    return amount * fbm(5, 5, 0.55, seed), amount * fbm(5, 5, 0.55, seed + 1)


patches = equalise(fbm(3, 6, 0.55, 3))
lace = np.zeros((SIZE, SIZE))
for count, weight, amount, seed in ((9, 1.0, 0.085, 11), (19, 0.75, 0.05, 21), (43, 0.45, 0.022, 31)):
    wall = cells(count, warp(amount, seed), seed)
    lace += weight * np.exp(-wall / 0.16)
# Walls tear where the patches thin out, so no closed honeycomb survives.
torn = lace * (0.35 + 1.0 * equalise(fbm(9, 5, 0.6, 41))) + 0.95 * patches + 0.22 * fbm(64, 3, 0.6, 51)
bubbles = equalise(np.exp(-cells(96, warp(0.008, 61), 61) / 0.2) + 0.5 * fbm(80, 3, 0.6, 71))

out = sys.argv[sys.argv.index("--") + 1]
image = bpy.data.images.new("foam", SIZE, SIZE, alpha=False)
image.colorspace_settings.name = "Non-Color"
pixels = np.ones((SIZE, SIZE, 4), np.float32)
pixels[..., 0], pixels[..., 1], pixels[..., 2] = equalise(torn), patches, bubbles
image.pixels.foreach_set(pixels.ravel())
image.filepath_raw, image.file_format = out, "PNG"
image.save()
