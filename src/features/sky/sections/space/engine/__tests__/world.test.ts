import { describe, expect, it } from "vitest";
import { SpaceCamera } from "../../lib/camera";
import { buildSpaceWorld, type Point, type SpaceCard } from "../../lib/layout";
import { scaleFixtureBrowsers } from "../../dev/scaleFixture";
import { FrameProjector, type ScreenXY } from "../world/projector";
import { SpatialGrid } from "../world/spatialGrid";

const world1000 = buildSpaceWorld(scaleFixtureBrowsers(1000), [], []);

/** A spread of cameras: over the world, close to cards, at floor level, from afar. */
function cameras(): SpaceCamera[] {
  const out: SpaceCamera[] = [];
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const b = world1000.bounds;
  for (let i = 0; i < 60; i++) {
    const cam = new SpaceCamera();
    cam.resize(1280, 760);
    cam.current = {
      x: b.minX + rand() * (b.maxX - b.minX),
      y: 140,
      z: b.minZ + rand() * (b.maxZ - b.minZ),
      yaw: rand() * Math.PI * 2,
      pitch: -0.14 + rand() * 1.6,
      distance: 400 + rand() ** 2 * 30000,
    };
    out.push(cam);
  }
  return out;
}

describe("FrameProjector", () => {
  it("projects exactly like SpaceCamera.project", () => {
    const projector = new FrameProjector();
    const out = { x: 0, y: 0, scale: 0, depth: 0, visible: false };
    for (const cam of cameras()) {
      projector.update(cam);
      for (const card of world1000.cards.slice(0, 50)) {
        const expected = cam.project(card);
        projector.projectInto(card, out);
        expect(out.visible).toBe(expected.visible);
        expect(out.x).toBeCloseTo(expected.x, 6);
        expect(out.y).toBeCloseTo(expected.y, 6);
        expect(out.depth).toBeCloseTo(expected.depth, 6);
        expect(out.scale).toBeCloseTo(expected.scale, 9);
      }
    }
  });

  it("clips polygons exactly like SpaceCamera.polygon", () => {
    const projector = new FrameProjector();
    const screen: ScreenXY[] = [];
    for (const cam of cameras()) {
      projector.update(cam);
      const { x, z } = cam.current;
      const quad: Point[] = [
        { x: x - 3000, y: 0, z: z - 3000 },
        { x: x + 3000, y: 0, z: z - 3000 },
        { x: x + 3000, y: 0, z: z + 3000 },
        { x: x - 3000, y: 0, z: z + 3000 },
      ];
      const expected = cam.polygon(quad);
      const n = projector.polygonInto(quad, 4, screen);
      expect(n).toBe(expected.length);
      for (let i = 0; i < n; i++) {
        expect(screen[i].x).toBeCloseTo(expected[i].x, 5);
        expect(screen[i].y).toBeCloseTo(expected[i].y, 5);
      }
    }
  });
});

describe("SpatialGrid", () => {
  it("inserts every card once and moves a card between cells", () => {
    const grid = new SpatialGrid(1000);
    const cards: SpaceCard[] = world1000.cards.slice(0, 3).map((c) => ({ ...c }));
    cards[0].x = 100;
    cards[0].z = 100;
    grid.rebuild(cards);
    const cam = new SpaceCamera();
    cam.resize(1000, 800);
    cam.current = { x: 100, y: 140, z: 100, yaw: 0, pitch: 1.4, distance: 2000 };
    const projector = new FrameProjector().update(cam);
    const out: SpaceCard[] = [];
    expect(grid.queryVisible(projector, 0, out)).toBeGreaterThanOrEqual(1);
    expect(out).toContain(cards[0]);

    cards[0].x = 90000;
    cards[0].z = 90000;
    grid.move(cards[0]);
    grid.queryVisible(projector, 0, out);
    expect(out).not.toContain(cards[0]);
    grid.move(cards[0]);
    expect(out.filter((c) => c.id === cards[0].id).length).toBe(0);
  });

  it("never misses a card the camera can see, and skips most of a big world", () => {
    const grid = new SpatialGrid();
    grid.rebuild(world1000.cards);
    const projector = new FrameProjector();
    const out: SpaceCard[] = [];
    let skipped = 0;
    let views = 0;
    for (const cam of cameras()) {
      projector.update(cam);
      const count = grid.queryVisible(projector, 240, out);
      const found = new Set(out.slice(0, count).map((c) => c.id));
      for (const card of world1000.cards) {
        const p = cam.project(card);
        const margin = 240;
        const inView = p.visible && p.x > -margin && p.x < 1280 + margin && p.y > -margin && p.y < 760 + margin;
        if (inView) expect(found.has(card.id)).toBe(true);
      }
      skipped += world1000.cards.length - count;
      views++;
    }
    // On average, close views leave most cells out.
    expect(skipped / views).toBeGreaterThan(200);
  });
});
