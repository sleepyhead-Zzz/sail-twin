import { StrictMode, createElement, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindWebGLContextHandlers } from "../SceneRoot";
import { useDisposable } from "../useDisposable";
import { createHeadlessR3fRoot, flushMicrotasks } from "./helpers/headlessR3f";

afterEach(() => {
  vi.unstubAllGlobals();
});

interface MockGpuResource {
  readonly id: number;
  readonly tag: string;
  disposed: boolean;
  disposeCount: number;
  dispose(): void;
}

describe("useDisposable under React 19 StrictMode", () => {
  it("keeps the active GPU resource undisposed across StrictMode double-mount and disposes cleanly on true unmount", async () => {
    const headless = await createHeadlessR3fRoot();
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
    await headless.render(createElement(StrictMode, null, null));
    await headless.render(
      createElement(StrictMode, null, createElement(Harness, { tag: "initial" })),
    );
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
    await headless.render(
      createElement(StrictMode, null, createElement(Harness, { tag: "updated" })),
    );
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
    await headless.unmount();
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
