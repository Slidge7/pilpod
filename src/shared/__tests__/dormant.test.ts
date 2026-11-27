import { describe, expect, it, vi } from "vitest";

// The module wires itself to Tauri's event API at import time only through
// `initDormancy`, which these tests never call; the stub keeps the import
// itself runtime-free.
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { createDormancyStore } from "../dormant";

describe("createDormancyStore", () => {
  it("starts awake", () => {
    expect(createDormancyStore().isDormant()).toBe(false);
  });

  it("reports each real change once, and ignores repeats", () => {
    const onChange = vi.fn();
    const store = createDormancyStore(onChange);

    store.set(false);
    expect(onChange).not.toHaveBeenCalled();

    store.set(true);
    store.set(true);
    expect(store.isDormant()).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(true);

    store.set(false);
    store.set(false);
    expect(store.isDormant()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it("runs wake listeners when dormancy ends, and only then", () => {
    const store = createDormancyStore();
    const woke = vi.fn();
    store.onWake(woke);

    store.set(true);
    expect(woke).not.toHaveBeenCalled();
    store.set(false);
    expect(woke).toHaveBeenCalledTimes(1);
    store.set(false);
    expect(woke).toHaveBeenCalledTimes(1);

    store.set(true);
    store.set(false);
    expect(woke).toHaveBeenCalledTimes(2);
  });

  it("is already awake by the time a wake listener runs", () => {
    const store = createDormancyStore();
    let seen: boolean | null = null;
    store.onWake(() => {
      seen = store.isDormant();
    });
    store.set(true);
    store.set(false);
    expect(seen).toBe(false);
  });

  it("stops calling a listener once it unsubscribes", () => {
    const store = createDormancyStore();
    const woke = vi.fn();
    const off = store.onWake(woke);
    off();
    store.set(true);
    store.set(false);
    expect(woke).not.toHaveBeenCalled();
  });

  it("wakes the remaining listeners when one throws", () => {
    const store = createDormancyStore();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const second = vi.fn();
    store.onWake(() => {
      throw new Error("boom");
    });
    store.onWake(second);
    store.set(true);
    store.set(false);
    expect(second).toHaveBeenCalledTimes(1);
    expect(store.isDormant()).toBe(false);
    quiet.mockRestore();
  });

  it("tolerates a listener unsubscribing itself mid-wake", () => {
    const store = createDormancyStore();
    const second = vi.fn();
    const off = store.onWake(() => off());
    store.onWake(second);
    store.set(true);
    store.set(false);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("tells subscribers about every change, going dormant and waking", () => {
    const store = createDormancyStore();
    const seen: boolean[] = [];
    const stop = store.subscribe((dormant) => seen.push(dormant));

    store.set(true);
    store.set(true);
    store.set(false);
    stop();
    store.set(true);
    expect(seen).toEqual([true, false]);
  });

  it("keeps waking the other listeners when one throws", () => {
    const store = createDormancyStore();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const woke = vi.fn();
    store.subscribe(() => {
      throw new Error("broken");
    });
    store.onWake(woke);
    store.set(true);
    store.set(false);
    expect(woke).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });
});
