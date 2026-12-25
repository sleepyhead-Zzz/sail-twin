import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  Color,
  CylinderGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type Object3D,
} from "three";
import { useDisposable } from "../useDisposable";
import type { Point, RigLayout } from "./sailGeometry";
import type { RigFittings } from "./vesselVisuals";

const UP = new Vector3(0, 1, 0);
const JIB_SHEET_SEGMENTS = 4;
const JIB_SHEET_RADIUS_M = 0.0065;
const MAINSHEET_RADIUS_M = 0.006;
/** The lead changes hands while the clew crosses this much of the centreline. */
const TACK_HALF_WIDTH_M = 0.35;

/** Fraction of a sheet that hangs slack: 0 on the working side, 1 on the lazy side. */
export function sheetSlack(clewX: number, side: 1 | -1): number {
  const t = Math.min(1, Math.max(0, 0.5 - (side * clewX) / (2 * TACK_HALF_WIDTH_M)));
  return t * t * (3 - 2 * t);
}

function createSheetAssets(mainsheetParts: number) {
  const count = mainsheetParts + 2 * JIB_SHEET_SEGMENTS;
  const geometry = new CylinderGeometry(1, 1, 1, 6, 1, true);
  const material = new MeshStandardMaterial({ roughness: 0.86, metalness: 0 });
  const mesh = new InstancedMesh(geometry, material, count);
  mesh.name = "RunningSheets";
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  const mainColor = new Color("#e8e6df");
  const jibColors = [new Color("#1f6fb8"), new Color("#c23a2b")] as const;
  for (let i = 0; i < count; i++) {
    const side = i < mainsheetParts + JIB_SHEET_SEGMENTS ? 0 : 1;
    mesh.setColorAt(i, i < mainsheetParts ? mainColor : jibColors[side]!);
  }
  return {
    mesh,
    dispose() {
      geometry.dispose();
      material.dispose();
      mesh.dispose();
    },
  };
}

function createScratch() {
  return {
    matrix: new Matrix4(),
    turn: new Quaternion(),
    direction: new Vector3(),
    middle: new Vector3(),
    size: new Vector3(),
    boomBlock: new Vector3(),
    clew: new Vector3(),
    from: new Vector3(),
    to: new Vector3(),
    around: new Vector3(),
  };
}

type Scratch = ReturnType<typeof createScratch>;

function setPoint(target: Vector3, [x, y, z]: Point): Vector3 {
  return target.set(x, y, z);
}

function stretch(
  mesh: InstancedMesh,
  index: number,
  from: Vector3,
  to: Vector3,
  radiusM: number,
  s: Scratch,
): void {
  const length = Math.max(1e-3, s.direction.subVectors(to, from).length());
  s.turn.setFromUnitVectors(UP, s.direction.multiplyScalar(1 / length));
  s.middle.addVectors(from, to).multiplyScalar(0.5);
  mesh.setMatrixAt(index, s.matrix.compose(s.middle, s.turn, s.size.set(radiusM, length, radiusM)));
}

interface Props {
  readonly layout: RigLayout;
  readonly fittings: RigFittings;
  readonly boatRoot: RefObject<Object3D | null>;
  readonly boomPivot: RefObject<Object3D | null>;
  readonly jib: RefObject<Object3D | null>;
  /** Bound by SheetLines and invoked by ArticulatedRig after posing the rig for this frame. */
  readonly updateRef: RefObject<(() => void) | null>;
}

/** Moves a point from a descendant's space up to BoatRoot space, refreshing every ancestor matrix. */
export function toBoatSpace(point: Vector3, from: Object3D, boatRoot: Object3D): Vector3 {
  for (let node: Object3D | null = from; node && node !== boatRoot; node = node.parent) {
    node.updateMatrix();
    point.applyMatrix4(node.matrix);
  }
  return point;
}

/** Stretches the mainsheet and both jib sheets to match the current rig pose. Allocation-free. */
export function updateSheetLines(
  mesh: InstancedMesh,
  layout: RigLayout,
  fittings: RigFittings,
  root: Object3D,
  boom: Object3D,
  jibGroup: Object3D,
  s: Scratch,
): void {
  const parts = fittings.mainsheetDeck.length;
  toBoatSpace(setPoint(s.boomBlock, fittings.boomBlock), boom, root);
  for (let i = 0; i < parts; i++) {
    stretch(
      mesh,
      i,
      s.boomBlock,
      setPoint(s.to, fittings.mainsheetDeck[i]!),
      MAINSHEET_RADIUS_M,
      s,
    );
  }

  toBoatSpace(setPoint(s.clew, layout.jibSail.clew), jibGroup, root);
  const { leadBlock, winch } = fittings.jibSheet;
  let index = parts;
  for (let side = -1 as 1 | -1, k = 0; k < 2; side = 1, k++) {
    const slack = sheetSlack(s.clew.x, side);
    // The lazy sheet runs round the front of the mast, then sags to its lead.
    s.around.set(side * 0.16, s.clew.y - 0.18, layout.mastGroup[2] - 0.24);
    s.to.set(side * leadBlock[0], leadBlock[1], leadBlock[2]);
    s.from.lerpVectors(s.clew, s.to, 0.4).lerp(s.around, slack);
    stretch(mesh, index++, s.clew, s.from, JIB_SHEET_RADIUS_M, s);
    s.around.lerpVectors(s.from, s.to, 0.55);
    s.around.y -= 0.16 * slack;
    stretch(mesh, index++, s.from, s.around, JIB_SHEET_RADIUS_M, s);
    stretch(mesh, index++, s.around, s.to, JIB_SHEET_RADIUS_M, s);
    s.from.set(side * winch[0], winch[1], winch[2]);
    stretch(mesh, index++, s.to, s.from, JIB_SHEET_RADIUS_M, s);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

/** Mainsheet and both jib sheets, stretched every frame after ArticulatedRig poses the sails. */
export function SheetLines({ layout, fittings, boatRoot, boomPivot, jib, updateRef }: Props) {
  const parts = fittings.mainsheetDeck.length;
  const meshRef = useRef<InstancedMesh>(null);
  const sheets = useDisposable(() => createSheetAssets(parts), [parts]);
  const scratchRef = useRef<Scratch | null>(null);

  useLayoutEffect(() => {
    updateRef.current = () => {
      const root = boatRoot.current;
      const boom = boomPivot.current;
      const jibGroup = jib.current;
      const mesh = meshRef.current;
      if (!mesh || !root || !boom || !jibGroup) return;
      updateSheetLines(
        mesh,
        layout,
        fittings,
        root,
        boom,
        jibGroup,
        (scratchRef.current ??= createScratch()),
      );
    };
    return () => {
      updateRef.current = null;
    };
  }, [layout, fittings, boatRoot, boomPivot, jib, updateRef]);

  return <primitive ref={meshRef} object={sheets.mesh} />;
}
