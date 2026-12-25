import { createElement } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import { Object3D, type WebGLRenderer } from "three";
import { createNeutralTelemetryFrame } from "@/contracts";
import { normalizeAngle2Pi } from "@/domain";
import {
  createLiveBuffer,
  liveBuffer,
  recordingBuffer,
  telemetryChannel,
  useAppStore,
} from "@/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LIVE_MAX_EXTRAPOLATION_SEC,
  LiveDriver,
  createLiveDriverState,
  stepLiveDriver,
} from "../drivers/LiveDriver";

const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  liveBuffer.clear();
  telemetryChannel.reset();
  recordingBuffer.clear();
});

function createSailingPacket(timeSec: number, radiusM = 60, omega = 0.08) {
  const angle = omega * timeSec;
  const x = radiusM * Math.sin(angle);
  const z = -radiusM * (1 - Math.cos(angle));
  const vx = radiusM * omega * Math.cos(angle);
  const vz = -radiusM * omega * Math.sin(angle);
  const sogMps = Math.hypot(vx, vz);
  const headingRad = normalizeAngle2Pi(Math.atan2(vx, -vz));
  return createNeutralTelemetryFrame({
    timestampSec: timeSec,
    x,
    z,
    vx,
    vz,
    sogMps,
    cogRad: headingRad,
    headingRad,
    trueWindSpeedMps: 7,
    trueWindDirRad: 0.7,
    apparentWindSpeedMps: 8.5,
    apparentWindAngleRad: 0.55,
  });
}

describe("stepLiveDriver", () => {
  it("drives smooth 60fps interpolated poses from a 1 Hz packet feed with max jump < 0.15m", () => {
    const buffer = createLiveBuffer();
    const driver = createLiveDriverState();
    const out = createNeutralTelemetryFrame();
    const dt = 1 / 60;

    let maxStepJumpM = 0;
    let publishedCount = 0;
    let prevX = 0;
    let prevZ = 0;
    let hasPrev = false;

    for (let sec = 0; sec < 10; sec++) {
      buffer.push(createSailingPacket(sec), sec);
      for (let f = 0; f < 60; f++) {
        const ok = stepLiveDriver(driver, buffer, dt, out);
        expect(ok).toBe(true);
        expect(driver.shouldPublish).toBe(true);
        publishedCount++;
        if (hasPrev) {
          const jumpM = Math.hypot(out.x - prevX, out.z - prevZ);
          if (jumpM > maxStepJumpM) maxStepJumpM = jumpM;
        }
        prevX = out.x;
        prevZ = out.z;
        hasPrev = true;
      }
    }

    // 10 seconds at 60fps must continuously interpolate (never stair-step 10 times).
    expect(publishedCount).toBe(600);
    expect(maxStepJumpM).toBeGreaterThan(0.02);
    expect(maxStepJumpM).toBeLessThan(0.15);
    // Boat sailed ~48m along the arc and kept advancing smoothly.
    expect(Math.hypot(out.x, out.z)).toBeGreaterThan(30);
  });

  it("interpolates heading across the 0/2π boundary via shortest arc", () => {
    const buffer = createLiveBuffer();
    const driver = createLiveDriverState();
    const out = createNeutralTelemetryFrame();

    const deg = Math.PI / 180;
    buffer.push(
      createNeutralTelemetryFrame({ timestampSec: 1, x: 0, z: 0, headingRad: 350 * deg }),
      1,
    );
    buffer.push(
      createNeutralTelemetryFrame({ timestampSec: 2, x: 0, z: -4, headingRad: 10 * deg }),
      2,
    );

    // Pre-buffered pair initializes near midpoint; step through the interval.
    const headings: number[] = [];
    for (let i = 0; i < 60; i++) {
      if (stepLiveDriver(driver, buffer, 1 / 60, out)) {
        headings.push(out.headingRad);
      }
    }
    expect(headings.length).toBeGreaterThan(10);
    // Never swings around south (π rad): every heading stays within ±25° of north.
    for (const h of headings) {
      const distFromNorth = Math.min(h, Math.PI * 2 - h);
      expect(distFromNorth).toBeLessThan(25 * deg);
    }
  });

  it("caps dead-reckoning extrapolation at 1.5s during packet dropout and resumes cleanly", () => {
    const buffer = createLiveBuffer();
    const driver = createLiveDriverState();
    const out = createNeutralTelemetryFrame();

    buffer.push(createNeutralTelemetryFrame({ timestampSec: 10, x: 0, z: 0, vx: 4, vz: 0 }), 10);
    buffer.push(createNeutralTelemetryFrame({ timestampSec: 11, x: 4, z: 0, vx: 4, vz: 0 }), 11);

    let lastPublishedX = 0;
    let stoppedPublishing = false;
    // Advance 5 seconds with no new packets arriving.
    for (let i = 0; i < 300; i++) {
      const published = stepLiveDriver(driver, buffer, 1 / 60, out);
      if (published) {
        lastPublishedX = out.x;
      } else {
        stoppedPublishing = true;
      }
    }

    expect(stoppedPublishing).toBe(true);
    // Latest packet was at x=4 with vx=4; bounded 1.5s extrapolation cannot exceed x = 4 + 4 * 1.5 = 10m.
    expect(lastPublishedX).toBeGreaterThan(4.5);
    expect(lastPublishedX).toBeLessThanOrEqual(4 + 4 * LIVE_MAX_EXTRAPOLATION_SEC + 1e-6);

    // Stream recovers with a new packet -> resumes publishing smoothly.
    buffer.push(
      createNeutralTelemetryFrame({ timestampSec: 13.5, x: 14, z: 0, vx: 4, vz: 0 }),
      13.5,
    );
    expect(stepLiveDriver(driver, buffer, 1 / 60, out)).toBe(true);
    expect(driver.shouldPublish).toBe(true);
  });

  it("resets trail cleanly on large teleport jumps or reconnect lag", () => {
    const buffer = createLiveBuffer();
    const driver = createLiveDriverState();
    const out = createNeutralTelemetryFrame();

    buffer.push(createNeutralTelemetryFrame({ timestampSec: 0, x: 0, z: 0, vx: 2 }), 0);
    stepLiveDriver(driver, buffer, 1 / 60, out);
    expect(driver.shouldResetTrail).toBe(true);

    buffer.push(createNeutralTelemetryFrame({ timestampSec: 0.2, x: 0.4, z: 0, vx: 2 }), 0.2);
    stepLiveDriver(driver, buffer, 1 / 60, out);
    expect(driver.shouldResetTrail).toBe(false);

    // Jump 80m away (e.g. switched vessel / GPS relock).
    buffer.push(createNeutralTelemetryFrame({ timestampSec: 0.4, x: 80, z: 0, vx: 2 }), 0.4);
    let sawReset = false;
    for (let i = 0; i < 20; i++) {
      stepLiveDriver(driver, buffer, 1 / 60, out);
      if (driver.shouldResetTrail) sawReset = true;
    }
    expect(sawReset).toBe(true);
  });

  it("tracks 30fps (dt=1/30, 5 m/s) and fast 60fps (11 m/s) streams with zero unbounded lag", () => {
    // Case 1: 30fps at 5 m/s (0.167 m/frame > old 0.135 m cap).
    {
      const buffer = createLiveBuffer();
      const driver = createLiveDriverState();
      const out = createNeutralTelemetryFrame();
      const speedMps = 5;
      const dt = 1 / 30;
      for (let sec = 0; sec < 10; sec++) {
        for (let sub = 0; sub < 5; sub++) {
          const t = sec + sub * 0.2;
          buffer.push(
            createNeutralTelemetryFrame({
              timestampSec: t,
              x: speedMps * t,
              z: 0,
              vx: speedMps,
              vz: 0,
              sogMps: speedMps,
            }),
            t,
          );
          for (let f = 0; f < 6; f++) {
            expect(stepLiveDriver(driver, buffer, dt, out)).toBe(true);
          }
        }
      }
      // At t = 9.8s, true x = 49m; with ~0.21s jitter buffer delay, tracked x should be ~48m (zero runaway lag).
      const latestX = buffer.getLatest()!.frame.x;
      expect(latestX - out.x).toBeLessThan(speedMps * 0.6);
      expect(Math.hypot(driver.corrX, driver.corrZ)).toBeLessThan(0.05);
    }

    // Case 2: 60fps at 11 m/s (~21 kt fast boat, 0.183 m/frame > old 0.135 m cap).
    {
      const buffer = createLiveBuffer();
      const driver = createLiveDriverState();
      const out = createNeutralTelemetryFrame();
      const speedMps = 11;
      const dt = 1 / 60;
      for (let sec = 0; sec < 10; sec++) {
        for (let sub = 0; sub < 5; sub++) {
          const t = sec + sub * 0.2;
          buffer.push(
            createNeutralTelemetryFrame({
              timestampSec: t,
              x: speedMps * t,
              z: 0,
              vx: speedMps,
              vz: 0,
              sogMps: speedMps,
            }),
            t,
          );
          for (let f = 0; f < 12; f++) {
            expect(stepLiveDriver(driver, buffer, dt, out)).toBe(true);
          }
        }
      }
      const latestX = buffer.getLatest()!.frame.x;
      expect(latestX - out.x).toBeLessThan(speedMps * 0.6);
      expect(Math.hypot(driver.corrX, driver.corrZ)).toBeLessThan(0.05);
    }
  });
});

describe("LiveDriver component", () => {
  async function mountLiveDriver() {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ Object3D });
    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });
    const store = await act(async () => root.render(createElement(LiveDriver)));
    return {
      advance: (timeSec: number) => act(async () => store.getState().advance(timeSec)),
      unmount: () => act(async () => root.unmount()),
    };
  }

  it("publishes to telemetryChannel, feeds recordingBuffer, and never calls setState in useFrame", async () => {
    const mounted = await mountLiveDriver();

    // Outside live mode, liveBuffer packets are ignored.
    useAppStore.getState().setMode("replay");
    liveBuffer.push(createSailingPacket(0), 0);
    await mounted.advance(0.02);
    expect(telemetryChannel.size).toBe(0);

    // Switch to live mode and start recording.
    useAppStore.getState().setMode("live");
    recordingBuffer.start();
    useAppStore.getState().setRecording(true);

    const setStateSpy = vi.spyOn(useAppStore, "setState");
    const versionBefore = telemetryChannel.version;

    liveBuffer.push(createSailingPacket(0.2), 0.2);
    for (let i = 1; i <= 15; i++) {
      await mounted.advance(0.02 + i / 60);
    }

    expect(telemetryChannel.version).toBeGreaterThan(versionBefore + 5);
    expect(recordingBuffer.getCount()).toBeGreaterThan(1);
    expect(setStateSpy).not.toHaveBeenCalled();

    await mounted.unmount();
  });
});
