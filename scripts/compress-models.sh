#!/usr/bin/env bash
# Packs raw .glb exports into public/models with visually lossless Meshopt compression.
#   scripts/compress-models.sh <raw-dir>
# 16-bit positions, UVs and colours, 12-bit normals, no simplification, textures untouched.
set -euo pipefail
cd "$(dirname "$0")/.."
for raw in "$1"/*.glb; do
  pnpm exec gltf-transform meshopt "$raw" "public/models/$(basename "$raw")" --level high \
    --quantize-position 16 --quantize-texcoord 16 --quantize-normal 12 --quantize-color 16
done
