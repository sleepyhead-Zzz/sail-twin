import { StrictMode, createElement, useEffect } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import { Object3D, type WebGLRenderer } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindWebGLContextHandlers } from "../SceneRoot";
import { useDisposable } from "../useDisposable";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function createHeadlessRoot() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  extend({ Object3D });
  const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
  const root = createRoot(canvas as unknown as HTMLCanvasElement);
  await root.configure({
    frameloop: "never",
    size: { width: 1, height: 1, top: 0, left: 0 },
    gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
  });
  return root;
}

interface MockGpuResource {
  readonly id: number;
  readonly tag: string;
  disposed: boolean;
  disposeCount: number;
  dispose(): void;
}

describe("useDisposable under React 19 StrictMode", () => {
  it("keeps the active GPU resource undisposed across StrictMode double-mount and disposes cleanly on true unmount", async () => {
    const root = await createHeadlessRoot();
    const created: MockGpuResource[] = [];
    let activeResource: MockGpuResource | null = null;
    let effectMounts = 0;
    let effectCleanups = 0;

    function createResource(tag: string): MockGpuResource {
      const resource: MockGpuResource = {
        id: created.length + 1,
        tag,
        disposed: false,
        disposeCount: 0,
        dispose() {
          this.disposed = true;
          this.disposeCount += 1;
        },
      };
      created.push(resource);
      return resource;
    }

    function Harness({ tag }: { readonly tag: string }) {
      const resource = useDisposable(() => createResource(tag), [tag]);
      activeResource = resource;
      useEffect(() => {
        effectMounts += 1;
        return () => {
          effectCleanups += 1;
        };
      }, []);
      return null;
    }

    // Establish the StrictMode boundary first, then mount the child so React 19 runs its full
    // StrictEffects double-mount (mount -> cleanup -> remount), matching `<Canvas>` inside `<StrictMode>`.
    await act(async () => {
      root.render(createElement(StrictMode, null, null));
    });
    await act(async () => {
      root.render(createElement(StrictMode, null, createElement(Harness, { tag: "initial" })));
    });
    await flushMicrotasks();

    // Prove React 19 StrictMode actually ran its mount -> cleanup -> remount cycle.
    expect(effectMounts).toBe(2);
    expect(effectCleanups).toBe(1);

    // StrictMode double-render must not leak a discarded resource; only 1 resource created.
    expect(created).toHaveLength(1);
    expect(activeResource).not.toBeNull();
    expect(activeResource!.tag).toBe("initial");
    expect(activeResource!.disposed).toBe(false);
    expect(activeResource!.disposeCount).toBe(0);

    // Changing deps replaces the resource once (no double-alloc leak), disposes old, keeps new live.
    const firstActive = activeResource!;
    await act(async () => {
      root.render(createElement(StrictMode, null, createElement(Harness, { tag: "updated" })));
    });
    await flushMicrotasks();

    expect(created).toHaveLength(2);
    expect(firstActive.disposed).toBe(true);
    expect(firstActive.disposeCount).toBe(1);
    expect(activeResource).not.toBe(firstActive);
    expect(activeResource!.tag).toBe("updated");
    expect(activeResource!.disposed).toBe(false);
    expect(activeResource!.disposeCount).toBe(0);

    // True unmount disposes the remaining resource once; every created resource is accounted for.
    const secondActive = activeResource!;
    await act(async () => {
      root.unmount();
    });
    await flushMicrotasks();

    expect(created).toHaveLength(2);
    expect(secondActive.disposed).toBe(true);
    expect(secondActive.disposeCount).toBe(1);
    expect(created.every((r) => r.disposed && r.disposeCount === 1)).toBe(true);
  });
});

describe("bindWebGLContextHandlers", () => {
  it("prevents default on webglcontextlost, notifies restore, and unsubscribes cleanly", () => {
    const canvas = new EventTarget();
    const onLost = vi.fn();
    const onRestored = vi.fn();

    const cleanup = bindWebGLContextHandlers(canvas, onLost, onRestored);

    const lostEvent = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onRestored).not.toHaveBeenCalled();

    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(onRestored).toHaveBeenCalledTimes(1);

    cleanup();
    const lostAfterCleanup = new Event("webglcontextlost", { cancelable: true });
    canvas.dispatchEvent(lostAfterCleanup);
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(lostAfterCleanup.defaultPrevented).toBe(false);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onRestored).toHaveBeenCalledTimes(1);
  });
});
