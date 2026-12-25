"""Tiling deck textures, painted with numpy so they are reproducible and free of licences."""

import bpy
import numpy as np


def _noise(rng, h, w, fy, fx, octaves=4):
    """Periodic value noise in [0, 1] with fy by fx cells in its first octave."""
    out = np.zeros((h, w))
    amp, total = 1.0, 0.0
    for o in range(octaves):
        cy, cx = max(1, fy << o), max(1, fx << o)
        lattice = rng.random((cy, cx))
        y = np.arange(h) / h * cy
        x = np.arange(w) / w * cx
        y0, x0 = y.astype(int), x.astype(int)
        ty, tx = y - y0, x - x0
        ty, tx = ty * ty * (3 - 2 * ty), tx * tx * (3 - 2 * tx)
        a = lattice[y0 % cy][:, x0 % cx]
        b = lattice[y0 % cy][:, (x0 + 1) % cx]
        c = lattice[(y0 + 1) % cy][:, x0 % cx]
        d = lattice[(y0 + 1) % cy][:, (x0 + 1) % cx]
        out += amp * (
            (a * (1 - tx) + b * tx) * (1 - ty)[:, None] + (c * (1 - tx) + d * tx) * ty[:, None]
        )
        total += amp
        amp *= 0.5
    return out / total


def _normal(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-dx, -dy, np.ones_like(height)])
    return n / np.linalg.norm(n, axis=2, keepdims=True) * 0.5 + 0.5


def _image(name, rgb, srgb):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.name = "sRGB" if srgb else "Non-Color"
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = np.clip(rgb, 0, 1)
    img.pixels.foreach_set(px.ravel())
    img.pack()
    return img


def teak(tone):
    """Twelve 50 mm planks (0.6 m) by 1.2 m of grain, with black caulking between them."""
    rng = np.random.default_rng(7)
    h = w = 1024
    planks = 12
    x = np.arange(w) / w * planks
    plank = x.astype(int)
    across = np.abs((x % 1.0) - 0.5) * 2
    seam = np.clip((across - 0.885) / 0.035, 0, 1)
    grain = _noise(rng, h, w, 5, 150, 3)
    fine = _noise(rng, h, w, 12, 420, 2)
    figure = _noise(rng, h, w, 3, 26, 4)
    shade = rng.normal(0, 1, planks)[plank]
    value = 1.0 + 0.055 * shade + 0.20 * (grain - 0.5) + 0.12 * (fine - 0.5) + 0.16 * (figure - 0.5)
    base = np.array(tone)
    rgb = base * value[..., None]
    rgb[..., 0] += 0.012 * shade
    rgb = rgb * (1 - seam[None, :, None]) + np.array([0.045, 0.042, 0.04]) * seam[None, :, None]
    height = 0.45 * grain + 0.2 * fine - 1.6 * seam[None, :] - 0.3 * across[None, :] ** 6
    rough = 0.80 + 0.14 * (grain - 0.5) - 0.22 * seam[None, :]
    mr = np.dstack([np.zeros((h, w)), rough, np.zeros((h, w))])
    return rgb, _normal(height, 1.1), mr


def nonskid():
    """Moulded diamond grip, 24 bumps to the 0.6 m tile, with light wear."""
    rng = np.random.default_rng(11)
    h = w = 1024
    y, x = np.mgrid[0:h, 0:w] / w
    a = np.abs(((x + y) * 24) % 1 - 0.5) * 2
    b = np.abs(((x - y) * 24) % 1 - 0.5) * 2
    bump = np.clip(np.minimum(a, b) * 2.2, 0, 1)
    wear = _noise(rng, h, w, 4, 4, 5)
    grit = _noise(rng, h, w, 160, 160, 2)
    tone = 0.90 + 0.07 * bump + 0.05 * (wear - 0.5) + 0.03 * (grit - 0.5)
    rgb = np.dstack([tone] * 3)
    rough = 0.74 + 0.14 * (wear - 0.5) + 0.05 * (1 - bump)
    mr = np.dstack([np.zeros((h, w)), rough, np.zeros((h, w))])
    return rgb, _normal(0.9 * bump + 0.12 * grit, 1.0), mr


def _bsdf(name, coat):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = True
    tree = mat.node_tree
    bsdf = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    color = tree.nodes.new("ShaderNodeVertexColor")
    color.layer_name = "Col"
    if coat:
        bsdf.inputs["Coat Weight"].default_value = 1.0
        bsdf.inputs["Coat Roughness"].default_value = 0.05
    return mat, tree, bsdf, color


def _sample(tree, img, nearest=False):
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = img
    if nearest:
        node.interpolation = "Closest"
    return node


def create_materials(deck, finishes):
    """Gelcoat, Deck and Fittings: the only three materials any vessel uses."""
    gel, tree, bsdf, color = _bsdf("Gelcoat", True)
    tree.links.new(color.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.3

    fit, tree, bsdf, color = _bsdf("Fittings", False)
    tree.links.new(color.outputs["Color"], bsdf.inputs["Base Color"])
    strip = np.repeat(
        np.array([[[0.0, rough, metal] for rough, metal in finishes.values()]]), 4, axis=0
    )
    mr = _sample(tree, _image("finish-palette", np.repeat(strip, 4, axis=1), False), True)
    split = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(mr.outputs["Color"], split.inputs["Color"])
    tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])

    dek, tree, bsdf, color = _bsdf("Deck", False)
    rgb, normal, mr = deck
    albedo = _sample(tree, _image("deck-albedo", rgb, True))
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    tree.links.new(color.outputs["Color"], mix.inputs[6])
    tree.links.new(albedo.outputs["Color"], mix.inputs[7])
    tree.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    bump = tree.nodes.new("ShaderNodeNormalMap")
    tree.links.new(_sample(tree, _image("deck-normal", normal, False)).outputs["Color"], bump.inputs["Color"])
    tree.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    split = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(_sample(tree, _image("deck-rough", mr, False)).outputs["Color"], split.inputs["Color"])
    tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    return {"Gelcoat": gel, "Fittings": fit, "Deck": dek}
