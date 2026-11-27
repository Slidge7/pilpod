import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { buildSpaceWorld, rectBounds } from "../../lib/layout";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../../store/settings";
import { browser, tab, testWorld } from "../../testing/world";
import { engine, fakeDom } from "./harness";
import { scaleFixtureBrowsers } from "../../dev/scaleFixture";
import { MOUNT_BUDGET } from "../render/cardMounts";
import { devMetrics } from "../../dev/devMetrics";

describe("SpaceEngine selection commands", () => {
  it("selecting a browser circles it; selecting it again unselects and shows everything", () => {
    const { e } = engine();
    e.selectTown("browser:brave");
    expect(e.selection.get()).toMatchObject({ townId: "browser:brave", orbiting: true });
    expect(e.camera.orbitActive).toBe(true);

    e.selectTown("browser:brave");
    expect(e.selection.get()).toMatchObject({ townId: null, orbiting: false });
    expect(e.camera.orbitActive).toBe(false);
  });

  it("hotkeys and districts select without toggling", () => {
    const { e } = engine();
    e.selectHotkey(1);
    e.selectHotkey(1);
    expect(e.selection.get().townId).toBe("browser:chrome");
    e.focusArea("window:brave:2");
    expect(e.selection.get()).toMatchObject({ townId: "browser:brave", areaId: "window:brave:2" });
    const area = e.getWorld().areas.find((a) => a.id === "window:brave:2")!;
    expect(e.activeBounds()).toEqual(rectBounds(area));
  });

  it("Tab steps through the selected browser's cards and flies to each", () => {
    const { e } = engine();
    e.selectTown("browser:chrome");
    expect(e.stepCard(1)).toBe(true);
    const card = e.getWorld().cards.find((c) => c.id === "tab:chrome:10")!;
    expect(e.selection.get().focusedCardId).toBe(card.id);
    expect(e.camera.goal.x).toBeCloseTo(card.x);
    expect(e.camera.goal.z).toBeCloseTo(card.z);
    e.stepCard(1);
    e.stepCard(1);
    expect(e.selection.get().focusedCardId).toBe("tab:chrome:10");
  });

  it("search narrows stepping; Enter flies to the first match", () => {
    const { e } = engine();
    e.setQuery("Tab 11");
    expect(e.navigableCards().map((c) => c.id)).toEqual(["tab:chrome:11"]);
    e.focusFirstMatch();
    expect(e.selection.get().focusedCardId).toBe("tab:chrome:11");
    e.setQuery("nothing matches this");
    expect(e.stepCard(1)).toBe(false);
  });

  it("Escape steps back one level per press", () => {
    const { e } = engine();
    e.selectTown("browser:brave");
    e.stepCard(1);
    e.setQuery("Tab");
    e.camera.resumeOrbit();
    expect(e.stepBack(false)).toBe("clear-search");
    expect(e.selection.get().query).toBe("");
    expect(e.stepBack(false)).toBe("clear-focus");
    expect(e.selection.get()).toMatchObject({ focusedCardId: null, townId: "browser:brave" });
    expect(e.stepBack(false)).toBe("clear-selection");
    expect(e.selection.get().townId).toBeNull();
    e.camera.resumeOrbit();
    expect(e.stepBack(false)).toBe("stop-orbit");
    expect(e.stepBack(false)).toBeNull();
    expect(e.stepBack(true)).toBe("clear-search");
  });

  it("Now Playing flies to the playing tab and selects its browser", () => {
    const { e } = engine();
    e.jumpToNowPlaying();
    expect(e.selection.get()).toMatchObject({ focusedCardId: "tab:brave:2", townId: "browser:brave" });
  });

  it("intents search, select a browser, or open a playlist district", () => {
    const { e } = engine();
    e.applyIntent({ search: "Tab 3" });
    expect(e.selection.get()).toMatchObject({ query: "Tab 3", focusedCardId: "tab:brave:3" });
    e.applyIntent({ playlistId: "mix" });
    expect(e.selection.get()).toMatchObject({ townId: "playlists", areaId: "playlist:mix", focusedCardId: null });
    expect(e.camera.orbitActive).toBe(true);
  });

  it("a browser that disconnects is unselected", () => {
    const { e } = engine();
    e.selectTown("browser:brave");
    e.setWorld(buildSpaceWorld([browser("chrome", [tab(10, 7)])], [], [], {}));
    expect(e.selection.get().townId).toBeNull();
  });

  it("Fit / 0 / Unselect clears selection and search", () => {
    const { e } = engine();
    e.selectTown("browser:brave");
    e.setQuery("x");
    e.selectAll();
    expect(e.selection.get()).toMatchObject({ townId: null, query: "", focusedCardId: null });
  });
});

describe("SpaceEngine settings", () => {
  it("moving a card saves its position, keeping a saved height", () => {
    const { e, settings } = engine();
    const card = e.getWorld().cards[0];
    e.moveCard(card, 40, 60, 300);
    e.moveCard(card, 80, 60);
    expect(settings.get().layout[card.id]).toEqual({ x: 80, y: 300, z: 60 });
  });

  it("a card drag moves the card in memory and saves once, on release", () => {
    const { e, settings } = engine();
    let writes = 0;
    settings.subscribe(() => writes++);
    e.camera.current = { ...e.camera.current, x: 600, z: 600, yaw: 0, pitch: 1.2, distance: 2400 };
    const card = e.getWorld().cards[0];
    const area = e.getWorld().areas.find((a) => a.id === card.areaId)!;
    const start = e.camera.project(card);
    expect(e.beginCardDrag(card.id, "card", start)).toBe(true);
    for (let i = 1; i <= 10; i++) e.dragCardTo({ x: start.x + i * 8, y: start.y + i * 3 }, start, true);
    expect(writes).toBe(0);
    expect(settings.get().layout[card.id]).toBeUndefined();
    const moved = { x: card.x - area.x, z: card.z - area.z, y: card.y };
    expect(moved.x).not.toBe(220);

    e.endCardDrag();
    expect(writes).toBe(1);
    expect(settings.get().layout[card.id]).toEqual(moved);
    // The world React builds from the saved layout puts the card exactly where the drag left it.
    const rebuilt = buildSpaceWorld(
      [browser("brave", [tab(1, 1), tab(2, 1, true), tab(3, 2)]), browser("chrome", [tab(10, 7), tab(11, 7)])],
      [],
      [],
      settings.get().layout,
    ).cards.find((c) => c.id === card.id)!;
    expect({ x: rebuilt.x, y: rebuilt.y, z: rebuilt.z }).toEqual({ x: card.x, y: card.y, z: card.z });
  });

  it("a drag keeps going when the world is rebuilt mid-drag", () => {
    const { e, settings } = engine();
    e.camera.current = { ...e.camera.current, x: 600, z: 600, yaw: 0, pitch: 1.2, distance: 2400 };
    const card = e.getWorld().cards[0];
    const start = e.camera.project(card);
    e.beginCardDrag(card.id, "lift", start);
    e.dragCardTo({ x: start.x, y: start.y - 120 }, start, false);
    const liftedY = card.y;
    expect(liftedY).toBeGreaterThan(190);
    e.setWorld(testWorld());
    const fresh = e.getWorld().cards.find((c) => c.id === card.id)!;
    expect(fresh.y).toBe(liftedY);
    e.endCardDrag();
    expect(settings.get().layout[card.id]?.y).toBe(liftedY);
  });

  it("a stage click finds the nearest card dot through the grid", () => {
    const { e } = engine();
    e.camera.current = { ...e.camera.current, x: 600, z: 600, yaw: 0, pitch: 1.2, distance: 2400 };
    const card = e.getWorld().cards[2];
    const p = e.camera.project(card);
    expect(e.cardAt({ x: p.x + 5, y: p.y - 5 })?.id).toBe(card.id);
    expect(e.cardAt({ x: -500, y: -500 })).toBeNull();
  });

  it("aerial choices are saved and used for the next circle", () => {
    const { e, settings } = engine();
    e.selectTown("browser:brave");
    e.chooseAerialSpeed("fast");
    e.toggleAerialReverse();
    e.chooseAerialPreset("top");
    expect(settings.get().aerial).toEqual({ preset: "top", speed: "fast", reverse: true });
    expect(e.aerialOptions().speed).toBeLessThan(0);
  });

  it("restores the saved camera on the first frame", () => {
    const saved = { ...DEFAULT_SETTINGS, camera: { x: 321, y: 140, z: -50, yaw: 0.3, pitch: 0.9, distance: 3000 } };
    const { e, fake } = engine({ [SETTINGS_KEY]: JSON.stringify(saved) });
    const { dom } = fakeDom([]);
    e.attach(dom);
    fake.tick();
    expect(e.camera.goal.x).toBe(321);
    expect(e.camera.goal.distance).toBe(3000);
    e.dispose();
  });
});

describe("SpaceEngine with a fake canvas", () => {
  it("draws a frame on attach and places cards, then nothing more at rest", () => {
    const { e, fake } = engine();
    const ids = e.getWorld().cards.map((c) => c.id);
    const { dom, cardNodes, zoomLabel, stage } = fakeDom(ids);
    e.selectTown("browser:chrome");
    e.stopOrbit();
    e.attach(dom);
    expect(stage.addEventListener).toHaveBeenCalled();

    fake.advance(3000);
    expect(zoomLabel.current.textContent).toMatch(/%$/);
    expect([...cardNodes.values()].some((node) => node.style.transform?.startsWith("translate3d"))).toBe(true);

    // Settled, nothing playing in view (brave's playing tab is dimmed): no more frames.
    zoomLabel.current.textContent = "untouched";
    fake.advance(2000);
    expect(zoomLabel.current.textContent).toBe("untouched");

    e.detach();
    expect(stage.removeEventListener).toHaveBeenCalled();
    e.selectTown("browser:brave");
    fake.advance(1000);
    expect(zoomLabel.current.textContent).toBe("untouched");
  });

  it("with 1,000 cards mounts at most the budget, then draws nothing at rest", () => {
    const { e, fake } = engine();
    e.setWorld(buildSpaceWorld(scaleFixtureBrowsers(1000), [], []));
    const { dom, zoomLabel } = fakeDom([]);
    let published = 0;
    e.mounts.subscribe(() => published++);
    e.attach(dom);
    fake.advance(3000);
    // Zoomed out over everything, every card is a canvas mini card.
    expect(e.mounts.get().size).toBe(0);
    e.focusCard(e.getWorld().cards[0]);
    fake.advance(3000);
    const mounted = e.mounts.get();
    expect(mounted.size).toBeGreaterThan(0);
    expect(mounted.size).toBeLessThanOrEqual(MOUNT_BUDGET);
    expect(published).toBeGreaterThan(0);

    zoomLabel.current.textContent = "untouched";
    fake.advance(2000);
    expect(zoomLabel.current.textContent).toBe("untouched");
    e.dispose();
  });

  it("a live update that changes nothing drawn costs no frame; one that moves a card does", () => {
    const { e, fake } = engine();
    const browsers = scaleFixtureBrowsers(1000);
    e.setWorld(buildSpaceWorld(browsers, [], []));
    const { dom, zoomLabel } = fakeDom([]);
    e.attach(dom);
    e.focusCard(e.getWorld().cards[0]);
    fake.advance(3000);

    // Same tabs, new objects and a new title: what live data does about once a second.
    zoomLabel.current.textContent = "untouched";
    const retitled = browsers.map((b) => ({ ...b, tabs: b.tabs.map((t) => ({ ...t, title: `${t.title} ·` })) }));
    e.setWorld(buildSpaceWorld(retitled, [], []));
    fake.advance(500);
    expect(zoomLabel.current.textContent).toBe("untouched");

    // A tab closed: the cards after it move, so the scene draws.
    const fewer = retitled.map((b, i) => (i === 0 ? { ...b, tabs: b.tabs.slice(1) } : b));
    e.setWorld(buildSpaceWorld(fewer, [], []));
    fake.advance(500);
    expect(zoomLabel.current.textContent).not.toBe("untouched");
    e.dispose();
  });

  it("card motion draws frames while a card eases and none once it settled", () => {
    const { e, fake } = engine();
    // Test cards: nothing plays, so the scene goes idle.
    e.setWorld(buildSpaceWorld(scaleFixtureBrowsers(100), [], []));
    const ids = e.getWorld().cards.map((c) => c.id);
    const { dom, cardNodes, zoomLabel } = fakeDom(ids);
    e.attach(dom);
    fake.advance(3000);
    // Settled scene: no frames.
    zoomLabel.current.textContent = "untouched";
    fake.advance(500);
    expect(zoomLabel.current.textContent).toBe("untouched");

    // Lift a card that is shown in full: it moves up over several frames.
    const id = ids.find((cardId) => !cardNodes.get(cardId)!.hidden)!;
    const node = cardNodes.get(id)!;
    const before = node.style.transform;
    e.setCardMotion(id, { lift: 80, scale: 1, glow: 0, tilt: 0 });
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      fake.tick();
      seen.add(node.style.transform);
    }
    expect(seen.size).toBeGreaterThan(3);
    expect(node.style.transform).not.toBe(before);

    // After it settles, no more frames.
    fake.advance(3000);
    zoomLabel.current.textContent = "untouched";
    fake.advance(500);
    expect(zoomLabel.current.textContent).toBe("untouched");
    expect(e.motion.moving).toBe(false);
    e.dispose();
  });

  it("motion rules: selecting a browser lowers the others' cards; focus lifts a card; then idle", () => {
    const { e, fake } = engine();
    const { dom } = fakeDom(e.getWorld().cards.map((c) => c.id));
    e.attach(dom);
    const cards = e.getWorld().cards;
    const chrome = cards.find((c) => c.townId === "browser:chrome")!;
    const brave = cards.find((c) => c.townId === "browser:brave" && c.kind === "tab" && !c.tab.media)!;
    e.selectTown("browser:brave");
    e.focusCard(brave);
    fake.advance(3000);
    expect(e.motion.get(chrome.id)?.lift).toBe(-30);
    expect(e.motion.get(brave.id)?.lift).toBe(120);
    expect(e.motion.moving).toBe(false);
    // Unselect: everything goes back to rest and drops out of the motion table.
    e.selectAll();
    fake.advance(3000);
    expect(e.motion.get(chrome.id)).toBeNull();
    expect(e.motion.get(brave.id)).toBeNull();
    e.dispose();
  });

  it("height handle: the same drag gives the same saved height with motion lifting the card", () => {
    const heightAfterDrag = (focus: boolean) => {
      const { e, fake, settings } = engine();
      const { dom } = fakeDom(e.getWorld().cards.map((c) => c.id));
      e.attach(dom);
      const card = e.getWorld().cards.find((c) => c.kind === "tab" && !c.tab.media)!;
      if (focus) e.focusCard(card);
      fake.advance(3000);
      if (focus) expect(e.motion.get(card.id)?.lift).toBe(120);
      const start = { x: 600, y: 400 };
      e.beginCardDrag(card.id, "lift", start);
      e.dragCardTo({ x: 600, y: 340 }, start, false);
      e.endCardDrag();
      fake.advance(100);
      const saved = settings.get().layout[card.id]?.y;
      e.dispose();
      return saved;
    };
    const plain = heightAfterDrag(false);
    expect(plain).toBeGreaterThan(190);
    expect(heightAfterDrag(true)).toBe(plain);
  });

  it("dev switch 'DOM cards off' hides every DOM card and redraws, and back", () => {
    const { e, fake } = engine();
    const { dom, cardNodes } = fakeDom(e.getWorld().cards.map((c) => c.id));
    e.attach(dom);
    fake.advance(3000);
    const shown = () => [...cardNodes.values()].filter((node) => !node.hidden).length;
    expect(shown()).toBeGreaterThan(0);
    devMetrics.toggleDomCardsOff();
    fake.advance(100);
    expect(shown()).toBe(0);
    devMetrics.toggleDomCardsOff();
    fake.advance(100);
    expect(shown()).toBeGreaterThan(0);
    e.dispose();
  });

  it("keeps drawing (capped) while a playing card is in view", () => {
    const { e, fake } = engine();
    const { dom, zoomLabel } = fakeDom(e.getWorld().cards.map((c) => c.id));
    e.attach(dom);
    fake.advance(3000);
    zoomLabel.current.textContent = "untouched";
    fake.advance(500);
    expect(zoomLabel.current.textContent).not.toBe("untouched");
    e.dispose();
  });
});
