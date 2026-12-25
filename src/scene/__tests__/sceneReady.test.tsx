// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { BoxGeometry, Mesh, MeshStandardMaterial, Object3D } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOAT_NODE_NAMES } from "@/contracts";
import { useAppStore } from "@/store";

let gltfMockMode: "throw" | "resolve" = "throw";
let ghostImportAttempts = 0;

function makeAnchor(name: string, x: number, y: number, z: number): Object3D {
  const node = new Object3D();
  node.name = name;
  node.position.set(x, y, z);
  return node;
}

function makePartMesh(name: string): Mesh {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: "#ffffff" }));
  mesh.name = name;
  return mesh;
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@react-three/drei", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@react-three/drei")>();
  return {
    ...actual,
    useGLTF: () => {
      if (gltfMockMode === "throw") {
        throw new Error("simulated missing sailboat.glb");
      }
      return {
        nodes: {
          [BOAT_NODE_NAMES.RudderPivot]: makeAnchor(BOAT_NODE_NAMES.RudderPivot, 0, 0, 4.5),
          [BOAT_NODE_NAMES.MastGroup]: makeAnchor(BOAT_NODE_NAMES.MastGroup, 0, 1.2, -0.5),
          [BOAT_NODE_NAMES.BoomPivot]: makeAnchor(BOAT_NODE_NAMES.BoomPivot, 0, 2.2, -0.4),
          [BOAT_NODE_NAMES.ForestayPivot]: makeAnchor(BOAT_NODE_NAMES.ForestayPivot, 0, 1.3, -5.0),
          [BOAT_NODE_NAMES.HullMesh]: makePartMesh(BOAT_NODE_NAMES.HullMesh),
          [BOAT_NODE_NAMES.KeelMesh]: makePartMesh(BOAT_NODE_NAMES.KeelMesh),
          [BOAT_NODE_NAMES.RudderBladeMesh]: makePartMesh(BOAT_NODE_NAMES.RudderBladeMesh),
          [BOAT_NODE_NAMES.MastMesh]: makePartMesh(BOAT_NODE_NAMES.MastMesh),
          [BOAT_NODE_NAMES.BoomMesh]: makePartMesh(BOAT_NODE_NAMES.BoomMesh),
        },
      };
    },
  };
});

vi.mock("@react-three/fiber", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@react-three/fiber")>();
  return {
    ...actual,
    useFrame: () => {},
    useThree: () => ({}),
    Canvas: () => {
      throw new Error("simulated WebGL2 unavailable");
    },
  };
});

vi.mock("../boat/GhostSailboat", () => {
  ghostImportAttempts += 1;
  throw new Error("simulated GhostSailboat chunk load failure");
});

import { ErrorBoundary } from "../ErrorBoundary";
import { GhostFleetGate, SceneRoot, SceneUnavailable } from "../SceneRoot";
import { SailboatRig } from "../boat/SailboatRig";

describe("Scene readiness reporting (GLB happy path, SailboatRig fallback, and SceneUnavailable)", () => {
  beforeEach(() => {
    gltfMockMode = "throw";
    useAppStore.setState(useAppStore.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("reports sceneReady=true via useEffect on the GlbSailboatModel happy path inside Suspense", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    gltfMockMode = "resolve";
    expect(useAppStore.getState().sceneReady).toBe(false);

    const { container } = render(<SailboatRig />);

    expect(useAppStore.getState().sceneReady).toBe(true);
    // Confirms GlbSailboatModel (not ProceduralSailboatModel fallback) mounted inside Suspense
    expect(container.querySelector('[name="GlbStandingRigging"]')).not.toBeNull();
    expect(container.querySelector(`[name="${BOAT_NODE_NAMES.DeckAndFittings}"]`)).toBeNull();
    errorSpy.mockRestore();
  });

  it("reports sceneReady=true via useEffect when SailboatRig falls back to ProceduralSailboatModel", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    gltfMockMode = "throw";
    expect(useAppStore.getState().sceneReady).toBe(false);

    const { container } = render(<SailboatRig />);

    await waitFor(() => {
      expect(useAppStore.getState().sceneReady).toBe(true);
      expect(container.querySelector(`[name="${BOAT_NODE_NAMES.DeckAndFittings}"]`)).not.toBeNull();
    });
    expect(container.querySelector('[name="GlbStandingRigging"]')).toBeNull();
    errorSpy.mockRestore();
  });

  it("clears scene-loading-pill by reporting sceneReady=true when SceneUnavailable mounts directly or via SceneRoot ErrorBoundary", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(useAppStore.getState().sceneReady).toBe(false);

    render(<SceneUnavailable />);
    expect(screen.getByTestId("scene-unavailable")).toBeTruthy();
    expect(useAppStore.getState().sceneReady).toBe(true);
    cleanup();

    useAppStore.getState().setSceneReady(false);
    render(<SceneRoot />);
    expect(screen.getByTestId("scene-unavailable")).toBeTruthy();
    expect(useAppStore.getState().sceneReady).toBe(true);
    errorSpy.mockRestore();
  });

  it("degrades a rejecting LazyGhostSailboat import inside GhostFleetGate to null without triggering SceneUnavailable", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    ghostImportAttempts = 0;
    useAppStore.getState().setGhostDatasetId("coach-ghost");

    render(
      <ErrorBoundary fallback={<SceneUnavailable />}>
        <div data-testid="canvas-survivor">
          <GhostFleetGate />
        </div>
      </ErrorBoundary>,
    );

    await waitFor(() => {
      expect(ghostImportAttempts).toBeGreaterThan(0);
      expect(errorSpy).toHaveBeenCalled();
    });

    const survivor = screen.getByTestId("canvas-survivor");
    expect(survivor.childElementCount).toBe(0);
    expect(screen.queryByTestId("scene-unavailable")).toBeNull();
    errorSpy.mockRestore();
  });
});
