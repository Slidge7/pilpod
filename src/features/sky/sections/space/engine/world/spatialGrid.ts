import { CARD_HEIGHT, CARD_WIDTH, MAX_CARD_Y, type SpaceCard } from "../../lib/layout";
import type { FrameProjector } from "./projector";

/**
 * A floor grid over the cards (SPACE-30), so culling and click hit-testing look only
 * at cards in cells that can be on screen instead of every card in the world.
 *
 * Cells are squares on the x/z floor; each holds the cards whose floor position falls
 * in it. A cell is tested as a sphere wide enough to hold any card standing in it at
 * any height, so a visible card is never skipped.
 */

export const GRID_CELL_SIZE = 1600;

type Cell = {
  key: number;
  /** Centre of the cell on the floor. */
  cx: number;
  cz: number;
  cards: SpaceCard[];
};

const OFFSET = 32768;
const cellIndex = (v: number, size: number) => Math.floor(v / size);
const cellKey = (ix: number, iz: number) => (ix + OFFSET) * 65536 + (iz + OFFSET);

export class SpatialGrid {
  private readonly cells = new Map<number, Cell>();
  /** Iteration list of the cells (stable, no per-query allocation). */
  private readonly cellList: Cell[] = [];
  private readonly cardCell = new Map<string, Cell>();
  private readonly radius: number;
  private readonly midY: number;

  constructor(readonly cellSize = GRID_CELL_SIZE) {
    // Half-diagonal of the floor cell, plus half a card either way, plus the height
    // range (cards stand from the floor up to MAX_CARD_Y + their own height).
    const halfFloor = (cellSize / 2) * Math.SQRT2 + CARD_WIDTH / 2;
    const halfHeight = (MAX_CARD_Y + CARD_HEIGHT) / 2;
    this.midY = halfHeight;
    this.radius = Math.hypot(halfFloor, halfHeight);
  }

  get cellCount(): number {
    return this.cellList.length;
  }

  /** Replace the contents with these cards. */
  rebuild(cards: readonly SpaceCard[]): void {
    this.cells.clear();
    this.cellList.length = 0;
    this.cardCell.clear();
    for (const card of cards) this.insert(card);
  }

  /** Put a card in the cell for its current floor position. */
  insert(card: SpaceCard): void {
    const ix = cellIndex(card.x, this.cellSize);
    const iz = cellIndex(card.z, this.cellSize);
    const key = cellKey(ix, iz);
    let cell = this.cells.get(key);
    if (!cell) {
      cell = { key, cx: (ix + 0.5) * this.cellSize, cz: (iz + 0.5) * this.cellSize, cards: [] };
      this.cells.set(key, cell);
      this.cellList.push(cell);
    }
    cell.cards.push(card);
    this.cardCell.set(card.id, cell);
  }

  /** A card's position changed (drag): move it to the right cell if it crossed one. */
  move(card: SpaceCard): void {
    const current = this.cardCell.get(card.id);
    const key = cellKey(cellIndex(card.x, this.cellSize), cellIndex(card.z, this.cellSize));
    if (current?.key === key) {
      // Same cell; a replaced card object (new world) takes the old one's slot.
      const i = current.cards.findIndex((c) => c.id === card.id);
      if (i >= 0) current.cards[i] = card;
      return;
    }
    if (current) {
      const i = current.cards.findIndex((c) => c.id === card.id);
      if (i >= 0) current.cards.splice(i, 1);
    }
    this.insert(card);
  }

  /**
   * Cards in cells that may be on screen (with `margin` px around the view), written
   * into `out` (reused). Returns how many were written.
   */
  queryVisible(projector: FrameProjector, margin: number, out: SpaceCard[]): number {
    let n = 0;
    for (const cell of this.cellList) {
      if (!cell.cards.length) continue;
      if (!projector.sphereInView(cell.cx, this.midY, cell.cz, this.radius, margin)) continue;
      for (const card of cell.cards) out[n++] = card;
    }
    out.length = n;
    return n;
  }
}
