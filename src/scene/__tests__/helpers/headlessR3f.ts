import type { ReactNode } from "react";
import { act, createRoot, extend, type ReconcilerRoot, type RootState } from "@react-three/fiber";
import { Object3D, type WebGLRenderer } from "three";
import { vi } from "vitest";

export type HeadlessR3fStore = ReturnType<ReconcilerRoot<HTMLCanvasElement>["render"]>;
export type ThreeCatalogue = Parameters<typeof extend>[0];

export interface HeadlessR3fRoot {
  readonly root: ReconcilerRoot<HTMLCanvasElement>;
  render(element: ReactNode): Promise<HeadlessR3fStore>;
  unmount(): Promise<void>;
}

export interface MountedHeadlessR3f extends HeadlessR3fRoot {
  readonly store: HeadlessR3fStore;
  readonly scene: RootState["scene"];
  advance(timeSec: number): Promise<void>;
}

/** Flushes queued microtasks deterministically without real-time timers. */
export async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

/** Creates an inert headless R3F root with a no-op WebGLRenderer for unit/integration tests. */
export async function createHeadlessR3fRoot(
  catalogue: ThreeCatalogue = {},
): Promise<HeadlessR3fRoot> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  extend({ Object3D, ...catalogue });
  const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
  const root = createRoot(canvas as unknown as HTMLCanvasElement);
  await root.configure({
    frameloop: "never",
    size: { width: 1, height: 1, top: 0, left: 0 },
    gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
  });
  return {
    root,
    render: (element) => act(async () => root.render(element)),
    unmount: () => act(async () => root.unmount()),
  };
}

/** Creates a headless R3F root and immediately renders `element` inside `act(...)`. */
export async function mountHeadlessR3f(
  element: ReactNode,
  catalogue: ThreeCatalogue = {},
): Promise<MountedHeadlessR3f> {
  const headless = await createHeadlessR3fRoot(catalogue);
  const store = await headless.render(element);
  return {
    ...headless,
    store,
    get scene() {
      return store.getState().scene;
    },
    advance: (timeSec) => act(async () => store.getState().advance(timeSec)),
  };
}
