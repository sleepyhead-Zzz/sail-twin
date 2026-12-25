import { type DependencyList, useEffect, useState } from "react";

export interface Disposable {
  dispose(): void;
}

interface Slot<T extends Disposable> {
  readonly resource: T;
  readonly recreate: () => T;
  readonly deps: DependencyList;
  pendingDispose: boolean;
  disposed: boolean;
}

const instanceSlots = new WeakMap<object, Slot<Disposable>>();

function createInstanceToken(): object {
  return Object.freeze({});
}

function depsEqual(a: DependencyList, b: DependencyList): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function createSlot<T extends Disposable>(create: () => T, deps: DependencyList): Slot<T> {
  return {
    resource: create(),
    recreate: create,
    deps: [...deps],
    pendingDispose: false,
    disposed: false,
  };
}

/**
 * Resolves the owned slot for this component instance token.
 * Because React 19 returns the same committed state token across StrictMode double-renders,
 * `create()` executes strictly once per mount or `deps` change with zero discarded GPU leaks.
 */
function resolveSlot<T extends Disposable>(
  token: object,
  create: () => T,
  deps: DependencyList,
): Slot<T> {
  const existing = instanceSlots.get(token) as Slot<T> | undefined;
  if (existing && !existing.disposed && depsEqual(existing.deps, deps)) {
    return existing;
  }
  const next = createSlot(create, deps);
  instanceSlots.set(token, next);
  return next;
}

function claimSlot(slot: Slot<Disposable>): boolean {
  slot.pendingDispose = false;
  return slot.disposed;
}

function scheduleSlotDispose(token: object, slot: Slot<Disposable>): void {
  slot.pendingDispose = true;
  queueMicrotask(() => {
    if (slot.pendingDispose && !slot.disposed) {
      slot.disposed = true;
      slot.resource.dispose();
      if (instanceSlots.get(token) === slot) {
        instanceSlots.delete(token);
      }
    }
  });
}

function replaceDisposedSlot(token: object, slot: Slot<Disposable>): boolean {
  if (instanceSlots.get(token) !== slot && instanceSlots.has(token)) {
    return false;
  }
  instanceSlots.set(token, createSlot(slot.recreate, slot.deps));
  return true;
}

/**
 * Own one GPU resource for the component's lifetime (or while `deps` remain equal).
 *
 * Safe under React 19 `<StrictMode>`:
 * - Double-renders reuse the same per-instance token so `create()` runs once (zero leaked resources).
 * - Cleanup defers `dispose()` to a microtask so an immediate StrictMode simulated remount cancels
 *   disposal and keeps the live GPU resource intact.
 * - If an effect remounts after disposal has already completed (e.g. offscreen/Activity), a fresh
 *   resource is recreated and committed automatically.
 */
export function useDisposable<T extends Disposable>(create: () => T, deps: DependencyList = []): T {
  const [token] = useState(createInstanceToken);
  const [, setRevision] = useState(0);
  const slot = resolveSlot(token, create, deps);

  useEffect(() => {
    const alreadyDisposed = claimSlot(slot);
    if (alreadyDisposed) {
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        if (replaceDisposedSlot(token, slot)) {
          setRevision((n) => n + 1);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    return () => {
      scheduleSlotDispose(token, slot);
    };
  }, [token, slot]);

  return slot.resource;
}
