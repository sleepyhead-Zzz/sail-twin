import { Box3, Matrix4, Quaternion, Vector3 } from "three";
import { expect } from "vitest";

interface GltfNode {
  readonly name?: string;
  readonly mesh?: number;
  readonly children?: readonly number[];
  readonly matrix?: number[];
  readonly translation?: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number, number];
  readonly scale?: readonly [number, number, number];
}

interface Gltf {
  readonly extensionsUsed?: readonly string[];
  readonly extensionsRequired?: readonly string[];
  readonly accessors: readonly {
    readonly count: number;
    readonly componentType: number;
    readonly normalized?: boolean;
    readonly min?: readonly number[];
    readonly max?: readonly number[];
  }[];
  readonly nodes: readonly GltfNode[];
  readonly meshes: readonly {
    readonly primitives: readonly {
      readonly attributes: Readonly<Record<string, number>>;
      readonly indices?: number;
    }[];
  }[];
}

export interface GlbNodeInspection {
  readonly parent: string | null;
  readonly hasMesh: boolean;
  /** Pivot in model space, in metres. */
  readonly position: Vector3;
}

export interface GlbInspection {
  readonly byteLength: number;
  readonly extensionsUsed: readonly string[];
  readonly extensionsRequired: readonly string[];
  readonly triangles: number;
  /** True bounds in metres, with quantization undone. */
  readonly bounds: Box3;
  readonly nodes: ReadonlyMap<string, GlbNodeInspection>;
}

/** Divisors of the normalized glTF integer types: BYTE, UNSIGNED_BYTE, SHORT, UNSIGNED_SHORT. */
const NORMALIZED_RANGE: Readonly<Record<number, number>> = {
  5120: 127,
  5121: 255,
  5122: 32767,
  5123: 65535,
};

async function readPublicFile(publicPath: string): Promise<Uint8Array> {
  const fsModuleId = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ fsModuleId)) as {
    readFile(fileUrl: URL): Promise<Uint8Array>;
  };
  return fs.readFile(
    new URL(`../../../../public/${publicPath.replace(/^\/+/, "")}`, import.meta.url),
  );
}

function localMatrix(node: GltfNode): Matrix4 {
  if (node.matrix) return new Matrix4().fromArray(node.matrix);
  return new Matrix4().compose(
    new Vector3(...(node.translation ?? [0, 0, 0])),
    new Quaternion(...(node.rotation ?? [0, 0, 0, 1])),
    new Vector3(...(node.scale ?? [1, 1, 1])),
  );
}

/** Reads the header, node tree and accessor bounds of a shipped .glb, without decoding meshes. */
export async function inspectGlbOnDisk(publicPath: string): Promise<GlbInspection> {
  const bytes = await readPublicFile(publicPath);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // glTF 2.0 binary header: magic "glTF", version 2, total byte length, then the JSON chunk.
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(bytes.byteLength);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a);
  const jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as Gltf;

  const parentOf = new Map<number, number>();
  for (const [index, node] of gltf.nodes.entries()) {
    for (const child of node.children ?? []) parentOf.set(child, index);
  }
  const worldMatrix = (index: number): Matrix4 => {
    const local = localMatrix(gltf.nodes[index]!);
    const parent = parentOf.get(index);
    return parent === undefined ? local : worldMatrix(parent).multiply(local);
  };

  let triangles = 0;
  const bounds = new Box3();
  const nodes = new Map<string, GlbNodeInspection>();
  for (const [index, node] of gltf.nodes.entries()) {
    const world = worldMatrix(index);
    const parent = parentOf.get(index);
    if (node.name) {
      nodes.set(node.name, {
        parent: parent === undefined ? null : (gltf.nodes[parent]!.name ?? null),
        hasMesh: node.mesh !== undefined,
        position: new Vector3().setFromMatrixPosition(world),
      });
    }
    if (node.mesh === undefined) continue;
    for (const { attributes, indices } of gltf.meshes[node.mesh]!.primitives) {
      const position = gltf.accessors[attributes.POSITION!]!;
      triangles += (indices === undefined ? position : gltf.accessors[indices]!).count / 3;
      const range = position.normalized ? NORMALIZED_RANGE[position.componentType]! : 1;
      const corner = (values: readonly number[]) =>
        new Vector3(values[0], values[1], values[2]).divideScalar(range);
      bounds.union(new Box3(corner(position.min!), corner(position.max!)).applyMatrix4(world));
    }
  }
  return {
    byteLength: bytes.byteLength,
    extensionsUsed: gltf.extensionsUsed ?? [],
    extensionsRequired: gltf.extensionsRequired ?? [],
    triangles,
    bounds,
    nodes,
  };
}
