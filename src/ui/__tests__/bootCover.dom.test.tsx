// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/store";
import indexHtml from "/index.html?raw";
import manifest from "/public/site.webmanifest?raw";
import {
  BOOT_COVER_FADE_MS,
  BOOT_COVER_ID,
  BOOT_COVER_LIMIT_MS,
  useBootCover,
} from "../hooks/useBootCover";

const cover = () => document.getElementById(BOOT_COVER_ID);

describe("boot cover", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame"] });
    useAppStore.setState({ sceneReady: false });
    document.body.innerHTML = `<div id="${BOOT_COVER_ID}"></div>`;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAppStore.setState(useAppStore.getInitialState(), true);
    document.body.innerHTML = "";
  });

  it("stays until the first picture of the scene is up, then fades and leaves the page", () => {
    renderHook(() => useBootCover());
    act(() => vi.advanceTimersByTime(BOOT_COVER_LIMIT_MS / 2));
    expect(cover()!.dataset.lifted).toBeUndefined();

    act(() => useAppStore.setState({ sceneReady: true }));
    expect(cover()!.dataset.lifted).toBeUndefined();
    act(() => vi.advanceTimersByTime(50));
    expect(cover()!.dataset.lifted).toBe("true");
    act(() => vi.advanceTimersByTime(BOOT_COVER_FADE_MS));
    expect(cover()).toBeNull();
  });

  it("never locks the workbench away behind a slow download", () => {
    renderHook(() => useBootCover());
    act(() => vi.advanceTimersByTime(BOOT_COVER_LIMIT_MS + BOOT_COVER_FADE_MS));
    expect(cover()).toBeNull();
    // The scene arriving afterwards finds nothing left to lift.
    act(() => useAppStore.setState({ sceneReady: true }));
    act(() => vi.advanceTimersByTime(1000));
    expect(cover()).toBeNull();
  });
});

describe("entry page", () => {
  it("ships the cover that the hook lifts, and links only to files that exist", () => {
    expect(indexHtml).toContain(`id="${BOOT_COVER_ID}"`);
    const files = Object.keys(import.meta.glob("/public/**/*")).map((f) => f.slice(7));
    const site = "https://sail.sleepyhead.top";
    const linked = [
      ...[...indexHtml.matchAll(/(?:href|content)="([^"]+\.\w+)"/g)].map((m) => m[1]!),
      ...[...manifest.matchAll(/"src": "([^"]+)"/g)].map((m) => m[1]!),
    ].map((url) => url.replace(site, ""));
    expect(linked.length).toBeGreaterThan(8);
    for (const url of linked) expect(files, url).toContain(url);
  });
});
