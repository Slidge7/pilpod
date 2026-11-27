import { clamp, type SpaceCamera } from "../../lib/camera";
import { CARD_HEIGHT, CARD_WIDTH, type SpaceWorld } from "../../lib/layout";
import type { ProjectedCard } from "../../lib/renderer";

/**
 * Writes the per-frame positions of DOM things that float over the 3D scene: tab
 * cards, browser and district signs, the minimap camera marker, and the zoom
 * readout. Direct style writes only; React renders these nodes once and never per
 * frame.
 *
 * Stacking is z-index: nearest on top, with the focused, lifted and dimmed rules in
 * cardOrder. Tried in P3 and dropped: depth as the z of the transform inside a
 * preserve-3d layer, so the compositor sorts. Measured in Chrome with 240 cards it made
 * the main thread repaint and the compositor do about three times the work.
 */

/** Stacking order of a card: higher is nearer the viewer. */
function cardOrder(depth: number, focused: boolean, lifting: boolean, dimmed: boolean): number {
  if (lifting) return 20800;
  if (focused) return 20500;
  const depthZ = 20000 - Math.min(19000, depth);
  return dimmed ? Math.max(1, depthZ - 3000) : depthZ;
}

/** Stacking order of a sign: below near cards, above far ones. */
function signOrder(depth: number, selected: boolean): number {
  return Math.max(1, (selected ? 11500 : 10000) - depth);
}

/**
 * The box a DOM card is placed in: centred on its projected point, CARD_WIDTH x
 * CARD_HEIGHT scaled (stage px). Must match the transform `placeCards` writes; the live
 * webview is laid exactly over it (plugins/webviewHost.ts).
 */
export function cardScreenRect(x: number, y: number, scale: number) {
  const width = CARD_WIDTH * scale;
  const height = CARD_HEIGHT * scale;
  return { x: x - width / 2, y: y - height / 2, width, height };
}

/** A card lifted out of the scene (motion/presentation.ts): its box this frame, `t` of the way there. */
export type PresentedCard = { cardId: string; t: number; box: { x: number; y: number; width: number; height: number } };

export type CardPlacement = {
  focusedCardId: string | null;
  liftingCardId: string | null;
  presented?: PresentedCard | null;
};

/** The box of a presented card this frame: from its scene box towards the presentation box. */
export function presentedRect(x: number, y: number, scale: number, presented: PresentedCard) {
  const from = cardScreenRect(x, y, scale);
  const { box, t } = presented;
  return {
    x: from.x + (box.x - from.x) * t,
    y: from.y + (box.y - from.y) * t,
    width: from.width + (box.width - from.width) * t,
    height: from.height + (box.height - from.height) * t,
  };
}

const PRESENTED_ORDER = 20900;

/** What was last written to a card or sign node, so unchanged values are not written again. */
type Written = {
  opacity: string;
  transform: string;
  zIndex: number;
  width: string;
  overview: boolean;
  selected: boolean;
  hidden: boolean;
  dimmed: boolean;
  lifting: boolean;
  far: boolean;
  focused: boolean;
  presented: boolean;
  glow: number;
};

const written = new WeakMap<HTMLElement, Written>();
const placed = new Set<string>();

const hide = (node: HTMLElement) => {
  const last = written.get(node);
  if (last?.hidden) return;
  node.hidden = true;
  if (last) last.hidden = true;
};
const hideUnplaced = (node: HTMLElement, id: string) => {
  if (!placed.has(id)) hide(node);
};

/**
 * Position, scale, stacking and dimming of every mounted card node for this frame.
 * A mounted node the frame did not place (outside the view, retained for a moment
 * after leaving it) is hidden.
 *
 * Only values that changed are written: rewriting a card's style or classes with the
 * same values still makes the WebView restyle and repaint that card, which costs time
 * and, with hundreds of cards, memory.
 */
export function placeCards(
  nodes: ReadonlyMap<string, HTMLElement>,
  projected: readonly ProjectedCard[],
  state: CardPlacement,
): void {
  placed.clear();
  for (let i = 0; i < projected.length; i++) {
    const { card, p, scale, full, far, matched, dimmed, glow, tilt } = projected[i];
    const node = nodes.get(card.id);
    if (!node) continue;
    placed.add(card.id);

    let last = written.get(node);
    if (!last) {
      // A new node: React rendered it hidden, with no inline style or state classes.
      last = {
        opacity: "",
        transform: "",
        zIndex: NaN,
        width: "",
        overview: false,
        selected: false,
        hidden: true,
        dimmed: false,
        lifting: false,
        far: false,
        focused: false,
        presented: false,
        glow: 0,
      };
      written.set(node, last);
    }

    // A card drawn on the canvas keeps its node hidden; its opacity and classes are
    // written when it is shown again, so hidden nodes cost nothing per frame.
    if (!full) {
      if (!last.hidden) node.hidden = last.hidden = true;
      continue;
    }

    const opacity = !matched ? "0.28" : dimmed ? "0.62" : "1";
    if (opacity !== last.opacity) node.style.opacity = last.opacity = opacity;
    const isDimmed = dimmed || !matched;
    if (isDimmed !== last.dimmed) node.classList.toggle("is-dimmed", (last.dimmed = isDimmed));
    const lifting = state.liftingCardId === card.id;
    if (lifting !== last.lifting) node.classList.toggle("is-lifting", (last.lifting = lifting));
    if (last.hidden) node.hidden = last.hidden = false;

    if (far !== last.far) node.classList.toggle("is-far", (last.far = far));
    const focused = card.id === state.focusedCardId;
    if (focused !== last.focused) node.classList.toggle("is-focused", (last.focused = focused));
    const presented =
      state.presented && state.presented.cardId === card.id && state.presented.t > 0 ? state.presented : null;
    if (Boolean(presented) !== last.presented)
      node.classList.toggle("is-presented", (last.presented = Boolean(presented)));
    let transform: string;
    if (presented) {
      const box = presentedRect(p.x, p.y, scale, presented);
      transform = `translate3d(${box.x}px, ${box.y}px, 0) scale(${box.width / CARD_WIDTH})`;
    } else {
      const lean = tilt ? ` rotate(${tilt}deg)` : "";
      transform = `translate3d(${p.x - (CARD_WIDTH * scale) / 2}px, ${p.y - (CARD_HEIGHT * scale) / 2}px, 0) scale(${scale})${lean}`;
    }
    if (transform !== last.transform) node.style.transform = last.transform = transform;
    // Card motion's glow, for the card's CSS to use (0 at rest: nothing written).
    if (glow !== last.glow) node.style.setProperty("--space-card-glow", String((last.glow = glow)));
    writeZIndex(node, last, presented ? PRESENTED_ORDER : cardOrder(Math.round(p.depth), focused, lifting, dimmed));
  }
  nodes.forEach(hideUnplaced);
}

function writeZIndex(node: HTMLElement, last: Written, order: number): void {
  if (order === last.zIndex) return;
  last.zIndex = order;
  node.style.zIndex = String(order);
}

function signWritten(node: HTMLElement): Written {
  let last = written.get(node);
  if (!last) {
    // React rendered it hidden, with no inline style or state classes.
    last = {
      opacity: "",
      transform: "",
      zIndex: NaN,
      width: "",
      overview: false,
      selected: false,
      hidden: true,
      dimmed: false,
      lifting: false,
      far: false,
      focused: false,
      presented: false,
      glow: 0,
    };
    written.set(node, last);
  }
  return last;
}

function placeSign(
  node: HTMLElement | undefined,
  cam: SpaceCamera,
  kind: "town" | "area",
  point: { x: number; y: number; z: number },
  width: number,
  opacity: number,
  dimmed: boolean,
  selected: boolean,
): void {
  if (!node) return;
  const last = signWritten(node);
  const p = cam.project(point);
  const overview = p.scale < 0.17;
  if (overview !== last.overview) node.classList.toggle("is-overview", (last.overview = overview));
  if (selected !== last.selected) node.classList.toggle("is-selected", (last.selected = selected));
  if (kind === "area" && overview) {
    if (!last.hidden) node.hidden = last.hidden = true;
    return;
  }
  if (kind === "town" && overview) width = 176;
  const hidden = !p.visible || p.x < -width || p.x > cam.width + width || p.y < -100 || p.y > cam.height + 100;
  if (hidden !== last.hidden) node.hidden = last.hidden = hidden;
  if (hidden) return;
  const transform = `translate3d(${p.x - width / 2}px, ${p.y - 28}px, 0)`;
  if (transform !== last.transform) node.style.transform = last.transform = transform;
  writeZIndex(node, last, signOrder(Math.round(p.depth), selected));
  const widthText = `${width}px`;
  if (widthText !== last.width) node.style.width = last.width = widthText;
  const opacityText = String(dimmed ? opacity * 0.62 : opacity);
  if (opacityText !== last.opacity) node.style.opacity = last.opacity = opacityText;
}

/** Browser (town) and district (area) signs. Keys are `town:<id>` and `area:<id>`. */
export function placeSigns(
  nodes: ReadonlyMap<string, HTMLElement>,
  cam: SpaceCamera,
  world: SpaceWorld,
  selectedTownId: string | null,
): void {
  for (const town of world.towns) {
    const selected = selectedTownId === town.id;
    const dimmed = Boolean(selectedTownId) && !selected;
    const point = { x: town.x + town.w / 2, y: 74, z: town.z + 60 };
    placeSign(nodes.get(`town:${town.id}`), cam, "town", point, 246, 1, dimmed, selected);
  }
  for (const area of world.areas) {
    const dimmed = Boolean(selectedTownId) && area.townId !== selectedTownId;
    const point = { x: area.x + area.w / 2, y: 20, z: area.z + 74 };
    const opacity = cam.goal.distance > 14000 ? 0.65 : 1;
    placeSign(nodes.get(`area:${area.id}`), cam, "area", point, 216, opacity, dimmed, false);
  }
}

/** The minimap's camera dot and its field-of-view cone. */
export function placeMinimapCamera(
  marker: SVGCircleElement | null,
  cone: SVGPathElement | null,
  cam: SpaceCamera,
): void {
  if (marker) {
    marker.setAttribute("cx", String(cam.current.x));
    marker.setAttribute("cy", String(cam.current.z));
  }
  if (!cone) return;
  const pos = cam.position;
  const dirX = cam.current.x - pos.x;
  const dirZ = cam.current.z - pos.z;
  const len = Math.max(1, Math.hypot(dirX, dirZ));
  const ux = dirX / len;
  const uz = dirZ / len;
  const coneLen = clamp(cam.current.distance * 0.72, 420, 3200);
  const cos = Math.cos(0.44);
  const sin = Math.sin(0.44);
  const lx = pos.x + (ux * cos - uz * sin) * coneLen;
  const lz = pos.z + (ux * sin + uz * cos) * coneLen;
  const rx = pos.x + (ux * cos + uz * sin) * coneLen;
  const rz = pos.z + (-ux * sin + uz * cos) * coneLen;
  cone.setAttribute("d", `M ${pos.x} ${pos.z} L ${lx} ${lz} L ${rx} ${rz} Z`);
}

/** The camera pod's "100%" readout. */
export function zoomPercent(cam: SpaceCamera): string {
  return `${Math.round((cam.focal / cam.current.distance) * 100)}%`;
}
