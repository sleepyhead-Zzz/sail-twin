import { BufferAttribute, BufferGeometry, DynamicDrawUsage } from "three";
import type { CanonicalTelemetryFrame } from "@/contracts";

/** Longer than one clamped 4x replay step, so only seeks and resets clear the water. */
const SEEK_GAP_SEC = 0.6;
const SEEK_JUMP_M = 6;

/** Vertices across the wake: enough for the arms to bend over the waves. */
export const WAKE_COLUMNS = 17;
const COLUMNS = WAKE_COLUMNS;
const POINT_SPACING_M = 0.35;

function dynamicAttribute(length: number, itemSize: number): BufferAttribute {
  return new BufferAttribute(new Float32Array(length * itemSize), itemSize).setUsage(
    DynamicDrawUsage,
  );
}

/** Foam left astern: rows across the wake, laid down at the transom and widened by the shader. */
export class WakeRibbon {
  readonly geometry = new BufferGeometry();
  /** World x, unused, world z of the wake centre. */
  private readonly centers: BufferAttribute;
  /** Starboard x and z, then the speed over ground in m/s when the row was laid. */
  private readonly sides: BufferAttribute;
  /** Time laid down, then strength in [0, 1]. */
  private readonly births: BufferAttribute;
  private readonly rows: readonly BufferAttribute[];
  private count = 0;
  private lastTimeSec = 0;
  private headX = 0;
  private headZ = 0;

  constructor(private readonly capacity: number) {
    const vertices = capacity * COLUMNS;
    this.centers = dynamicAttribute(vertices, 3);
    this.sides = dynamicAttribute(vertices, 3);
    this.births = dynamicAttribute(vertices, 2);
    this.rows = [this.centers, this.sides, this.births];
    const across = new Float32Array(vertices);
    const indices: number[] = [];
    for (let row = 0; row < capacity; row++) {
      for (let col = 0; col < COLUMNS; col++) {
        const a = row * COLUMNS + col;
        across[a] = (2 * col) / (COLUMNS - 1) - 1;
        if (row < capacity - 1 && col < COLUMNS - 1) {
          indices.push(a, a + 1, a + COLUMNS, a + 1, a + COLUMNS + 1, a + COLUMNS);
        }
      }
    }
    this.geometry.setAttribute("position", this.centers);
    this.geometry.setAttribute("aSide", this.sides);
    this.geometry.setAttribute("aBirth", this.births);
    this.geometry.setAttribute("aAcross", new BufferAttribute(across, 1));
    this.geometry.setIndex(indices);
    this.geometry.setDrawRange(0, 0);
  }

  get rowCount(): number {
    return this.count;
  }

  /** The newest row rides the transom; it is left behind once the boat has moved on a little. */
  update(frame: CanonicalTelemetryFrame, transomZM: number): void {
    const { headingRad, sogMps, timestampSec } = frame;
    const sin = Math.sin(headingRad);
    const cos = Math.cos(headingRad);
    const x = frame.x - sin * transomZM;
    const z = frame.z + cos * transomZM;
    const elapsed = timestampSec - this.lastTimeSec;
    const jumped = Math.hypot(x - this.headX, z - this.headZ) > SEEK_JUMP_M;
    if (elapsed < 0 || elapsed > SEEK_GAP_SEC || jumped) this.count = 0;
    this.lastTimeSec = timestampSec;
    this.headX = x;
    this.headZ = z;

    if (this.count < 2) {
      this.count = 2;
      this.writeRow(0, x, z, cos, sin, sogMps, timestampSec);
    } else {
      const fixed = (this.count - 2) * COLUMNS;
      const moved = Math.hypot(x - this.centers.getX(fixed), z - this.centers.getZ(fixed));
      if (moved >= POINT_SPACING_M) this.appendRow();
    }
    this.writeRow(this.count - 1, x, z, cos, sin, sogMps, timestampSec);
    this.geometry.setDrawRange(0, (this.count - 1) * (COLUMNS - 1) * 6);
    this.centers.needsUpdate = true;
    this.sides.needsUpdate = true;
    this.births.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
  }

  private appendRow(): void {
    if (this.count === this.capacity) {
      // Drop the oldest quarter in one move; those rows have long faded out.
      const dropped = Math.ceil(this.capacity / 4);
      for (let i = 0; i < this.rows.length; i++) {
        const { array, itemSize } = this.rows[i]!;
        array.copyWithin(0, dropped * COLUMNS * itemSize);
      }
      this.count -= dropped;
    }
    this.count++;
  }

  private writeRow(
    row: number,
    x: number,
    z: number,
    cos: number,
    sin: number,
    sogMps: number,
    timeSec: number,
  ): void {
    const strength = 1 - Math.exp(-((sogMps / 3) ** 2));
    for (let i = row * COLUMNS; i < (row + 1) * COLUMNS; i++) {
      this.centers.setXYZ(i, x, 0, z);
      this.sides.setXYZ(i, cos, sin, sogMps);
      this.births.setXY(i, timeSec, strength);
    }
  }
}

const GRAVITY_MPS2 = 9.81;

/** A fixed pool of ballistic droplets. The oldest slot is reused first; nothing is allocated. */
export class SprayPool {
  readonly geometry = new BufferGeometry();
  private readonly positions: BufferAttribute;
  /** Age over lifetime (1 or more is spent), then size in metres. */
  private readonly states: BufferAttribute;
  private readonly velocities: Float32Array;
  private readonly lifetimes: Float32Array;
  private next = 0;

  constructor(readonly capacity: number) {
    this.positions = dynamicAttribute(capacity, 3);
    this.states = dynamicAttribute(capacity, 2);
    this.velocities = new Float32Array(capacity * 3);
    this.lifetimes = new Float32Array(capacity).fill(1);
    this.geometry.setAttribute("position", this.positions);
    this.geometry.setAttribute("aState", this.states);
    this.clear();
  }

  get liveCount(): number {
    let live = 0;
    for (let i = 0; i < this.capacity; i++) if (this.states.getX(i) < 1) live++;
    return live;
  }

  clear(): void {
    for (let i = 0; i < this.capacity; i++) this.states.setX(i, 1);
    this.states.needsUpdate = true;
  }

  advance(dtSec: number): void {
    for (let i = 0; i < this.capacity; i++) {
      const age = this.states.getX(i);
      if (age >= 1) continue;
      this.states.setX(i, age + dtSec / this.lifetimes[i]!);
      const v = i * 3;
      this.velocities[v + 1]! -= GRAVITY_MPS2 * dtSec;
      this.positions.setXYZ(
        i,
        this.positions.getX(i) + this.velocities[v]! * dtSec,
        this.positions.getY(i) + this.velocities[v + 1]! * dtSec,
        this.positions.getZ(i) + this.velocities[v + 2]! * dtSec,
      );
    }
    this.positions.needsUpdate = true;
    this.states.needsUpdate = true;
  }

  emit(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    lifetimeSec: number,
    sizeM: number,
  ): void {
    const i = this.next;
    this.next = (i + 1) % this.capacity;
    this.positions.setXYZ(i, x, y, z);
    this.states.setXY(i, 0, sizeM);
    this.lifetimes[i] = lifetimeSec;
    this.velocities[i * 3] = vx;
    this.velocities[i * 3 + 1] = vy;
    this.velocities[i * 3 + 2] = vz;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}
