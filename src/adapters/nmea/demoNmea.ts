import { DEG_TO_RAD, MPS_TO_KMH, MPS_TO_KNOTS, RAD_TO_DEG } from "@/contracts";
import {
  createGeoProjector,
  createWindModel,
  headingToForwardXZ,
  normalizeAngle2Pi,
} from "@/domain";
import { formatNmeaSentence } from "./sentences";

function toNmeaLat(latDeg: number): [string, string] {
  const hemi = latDeg < 0 ? "S" : "N";
  const abs = Math.abs(latDeg);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  return [`${String(deg).padStart(2, "0")}${min.toFixed(5).padStart(8, "0")}`, hemi];
}

function toNmeaLon(lonDeg: number): [string, string] {
  const hemi = lonDeg < 0 ? "W" : "E";
  const abs = Math.abs(lonDeg);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  return [`${String(deg).padStart(3, "0")}${min.toFixed(5).padStart(8, "0")}`, hemi];
}

function toNmeaUtcTime(date: Date): string {
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  const cs = String(Math.floor(date.getUTCMilliseconds() / 10)).padStart(2, "0");
  return `${hh}${mm}${ss}.${cs}`;
}

function toNmeaUtcDate(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mo = String(date.getUTCMonth() + 1).padStart(2, "0");
  const yy = String(date.getUTCFullYear() % 100).padStart(2, "0");
  return `${dd}${mo}${yy}`;
}

/**
 * Generates a realistic 45-second NMEA 0183 log (RMC, VTG, HDT, MWV T/R, XDR heel/pitch/rudder)
 * with valid `*HH` checksums for instant offline client demonstrations.
 */
export function createSampleNmea(): string {
  const startGeo = { latDeg: 36.054, lonDeg: 120.412 };
  const startEpochMs = Date.UTC(2026, 5, 18, 10, 0, 0);
  const projector = createGeoProjector();
  const windModel = createWindModel();
  const origin = {
    originGeo: startGeo,
    cosLat0: Math.cos(startGeo.latDeg * DEG_TO_RAD),
  };

  const lines: string[] = [];
  let x = 0;
  let z = 0;
  const stepSec = 0.5;
  const steps = 91;

  for (let i = 0; i < steps; i++) {
    const t = i * stepSec;
    const date = new Date(startEpochMs + Math.round(t * 1000));
    const tackBlend = (1 + Math.tanh((t - 20) / 4)) / 2;
    const twdDeg = 45 + 2 * Math.sin(0.2 * t);
    const twsMps = 6.8 + 0.5 * Math.sin(0.35 * t);
    const headingDeg = (90 - 95 * tackBlend + 360) % 360;
    const leewayDeg = tackBlend < 0.5 ? 4 : -4;
    const cogDeg = (headingDeg + leewayDeg + 360) % 360;
    const sogMps = 3.4 - 0.8 * Math.exp(-(((t - 20) / 4) ** 2)) + 0.3 * tackBlend;

    const headingRad = normalizeAngle2Pi(headingDeg * DEG_TO_RAD);
    const cogRad = normalizeAngle2Pi(cogDeg * DEG_TO_RAD);
    const twdRad = normalizeAngle2Pi(twdDeg * DEG_TO_RAD);
    const forwardCog = headingToForwardXZ(cogRad);
    const vx = sogMps * forwardCog.x;
    const vz = sogMps * forwardCog.z;

    const apparent = windModel.computeApparentWind(
      { trueWindSpeedMps: twsMps, trueWindDirRad: twdRad },
      { x: vx, y: 0, z: vz },
      headingRad,
    );
    const twaDeg = (twdDeg - headingDeg + 360) % 360;
    const awaDeg = (apparent.apparentWindAngleRad * RAD_TO_DEG + 360) % 360;
    const rollDeg =
      -Math.sin(apparent.apparentWindAngleRad) * 18 * (apparent.apparentWindSpeedMps / 8);
    const pitchDeg = 1.5 * Math.sin(0.9 * t);
    const rudderDeg = -14 * Math.exp(-(((t - 20) / 3.5) ** 2));

    const { latDeg, lonDeg } = projector.localToGeo({ x, y: 0, z }, origin);
    const [latStr, latHemi] = toNmeaLat(latDeg);
    const [lonStr, lonHemi] = toNmeaLon(lonDeg);
    const sogKn = sogMps * MPS_TO_KNOTS;

    lines.push(
      formatNmeaSentence(
        `GPRMC,${toNmeaUtcTime(date)},A,${latStr},${latHemi},${lonStr},${lonHemi},${sogKn.toFixed(2)},${cogDeg.toFixed(1)},${toNmeaUtcDate(date)},5.2,W,A`,
      ),
    );
    lines.push(
      formatNmeaSentence(
        `GPVTG,${cogDeg.toFixed(1)},T,,M,${sogKn.toFixed(2)},N,${(sogMps * MPS_TO_KMH).toFixed(2)},K,A`,
      ),
    );
    lines.push(formatNmeaSentence(`HEHDT,${headingDeg.toFixed(1)},T`));
    lines.push(
      formatNmeaSentence(
        `WIMWV,${awaDeg.toFixed(1)},R,${(apparent.apparentWindSpeedMps * MPS_TO_KNOTS).toFixed(2)},N,A`,
      ),
    );
    lines.push(
      formatNmeaSentence(`WIMWV,${twaDeg.toFixed(1)},T,${(twsMps * MPS_TO_KNOTS).toFixed(2)},N,A`),
    );
    lines.push(
      formatNmeaSentence(
        `IIXDR,A,${rollDeg.toFixed(2)},D,ROLL,A,${pitchDeg.toFixed(2)},D,PITCH,A,${rudderDeg.toFixed(2)},D,RUDDER`,
      ),
    );

    x += vx * stepSec;
    z += vz * stepSec;
  }

  return `${lines.join("\r\n")}\r\n`;
}
