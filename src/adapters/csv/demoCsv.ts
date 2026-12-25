import { DEG_TO_RAD, KNOTS_TO_MPS } from "@/contracts";
import { createGeoProjector, headingToForwardXZ } from "@/domain";

const SAMPLE_START = { latDeg: 36.0525, lonDeg: 120.4085 };
const SAMPLE_EPOCH_MS = Date.UTC(2026, 5, 18, 9, 30);
const SAMPLE_STEP_SEC = 0.5;
const SAMPLE_ROWS = 91;

/**
 * A 45 s voyage as an unprepared logger would export it: geographic fixes, ISO stamps, knots and
 * degrees, no attitude, sail, rudder or wave columns, one clock glitch and one lost fix.
 */
export function createSampleDirtyCsv(): string {
  const projector = createGeoProjector();
  const origin = {
    originGeo: SAMPLE_START,
    cosLat0: Math.cos(SAMPLE_START.latDeg * DEG_TO_RAD),
  };
  const lines = [
    "UTC Time,Latitude,Longitude,SOG (kn),COG (deg),HDG (deg),TWS (kn),TWD (deg),Remarks",
  ];
  const stamp = (sec: number) => new Date(SAMPLE_EPOCH_MS + sec * 1000).toISOString();
  let x = 0;
  let z = 0;
  for (let i = 0; i < SAMPLE_ROWS; i++) {
    const t = i * SAMPLE_STEP_SEC;
    // Reach, bear away around t = 22 s, and settle on a broad reach.
    const turn = (1 + Math.tanh((t - 22) / 5)) / 2;
    const courseDeg = 100 + 75 * turn;
    const speedKn = 5.8 + 1.4 * turn + 0.25 * Math.sin(0.6 * t);
    const { latDeg, lonDeg } = projector.localToGeo({ x, y: 0, z }, origin);
    const lat = latDeg.toFixed(7);
    const lon = lonDeg.toFixed(7);
    const readings = [
      speedKn.toFixed(2),
      courseDeg.toFixed(1),
      (courseDeg - 2).toFixed(1),
      (12.5 + 0.8 * Math.sin(0.3 * t)).toFixed(1),
      (45 + 3 * Math.sin(0.2 * t)).toFixed(1),
    ].join(",");
    lines.push(
      `${stamp(t)},${lat},${lon},${readings},${i === 40 ? '"Bear away, ease sheets"' : ""}`,
    );
    if (i === 30) lines.push(`${stamp(t - 6)},${lat},${lon},${readings},Clock glitch`);
    if (i === 60) lines.push(`${stamp(t + 0.25)},,,${readings},GPS fix lost`);
    const forward = headingToForwardXZ(courseDeg * DEG_TO_RAD);
    x += speedKn * KNOTS_TO_MPS * SAMPLE_STEP_SEC * forward.x;
    z += speedKn * KNOTS_TO_MPS * SAMPLE_STEP_SEC * forward.z;
  }
  return `${lines.join("\r\n")}\r\n`;
}
