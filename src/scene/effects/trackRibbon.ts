import { BufferAttribute, BufferGeometry, DynamicDrawUsage } from "three";

/** A fixed-capacity flat ribbon in world XZ. Refilling it allocates nothing. */
export class TrackRibbon {
  readonly geometry = new BufferGeometry();
  private readonly positions: BufferAttribute;
  private count = 0;
  private lastX = 0;
  private lastZ = 0;

  constructor(
    private readonly capacity: number,
    private readonly halfWidthM: number,
    private readonly minSpacingM: number,
  ) {
    this.positions = new BufferAttribute(new Float32Array(capacity * 6), 3);
    this.positions.setUsage(DynamicDrawUsage);
    const order = new Float32Array(capacity * 2);
    const indices: number[] = [];
    for (let i = 0; i < capacity; i++) {
      order[i * 2] = i;
      order[i * 2 + 1] = i;
      const a = i * 2;
      if (i < capacity - 1) indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geometry.setAttribute("position", this.positions);
    this.geometry.setAttribute("aOrder", new BufferAttribute(order, 1));
    this.geometry.setIndex(indices);
    this.geometry.setDrawRange(0, 0);
  }

  get pointCount(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  push(x: number, z: number): void {
    if (this.count === this.capacity) return;
    if (this.count === 0) {
      this.writePair(0, x, z, 0, 0);
    } else {
      const dx = x - this.lastX;
      const dz = z - this.lastZ;
      const length = Math.hypot(dx, dz);
      if (length < this.minSpacingM) return;
      const sideX = (-dz / length) * this.halfWidthM;
      const sideZ = (dx / length) * this.halfWidthM;
      // The first point has no direction until a second one arrives.
      if (this.count === 1) this.writePair(0, this.lastX, this.lastZ, sideX, sideZ);
      this.writePair(this.count, x, z, sideX, sideZ);
    }
    this.count++;
    this.lastX = x;
    this.lastZ = z;
  }

  commit(): void {
    this.geometry.setDrawRange(0, Math.max(0, this.count - 1) * 6);
    this.positions.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
  }

  private writePair(i: number, x: number, z: number, sideX: number, sideZ: number): void {
    this.positions.setXYZ(i * 2, x - sideX, 0, z - sideZ);
    this.positions.setXYZ(i * 2 + 1, x + sideX, 0, z + sideZ);
  }
}
