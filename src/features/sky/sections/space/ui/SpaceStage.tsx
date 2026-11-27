import {
  Profiler,
  type ProfilerOnRenderCallback,
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import "./SpaceStage.css";
import { devMetrics } from "../dev/devMetrics";
import type { SpaceEngine } from "../engine/SpaceEngine";
import type { WebviewHost } from "../engine/plugins/webviewHost";
import type { LiveTabCard } from "../lib/livePage";
import { SpaceLiveBar } from "./SpaceLiveBar";
import type { CardMounts } from "../engine/render/cardMounts";
import type { SpaceWallState } from "../hooks/useSpaceWallpapers";
import type { SpaceArea, SpaceCard, SpaceTown, SpaceWorld } from "../lib/layout";
import { SpaceCameraPod } from "./SpaceCameraPod";
import { SpaceCardHandles } from "./SpaceCardHandles";
import { SpaceGestureWidget, type SpaceGestureHandle } from "./SpaceGestureWidget";
import { SpaceHelp } from "./SpaceHelp";
import { SpaceMinimap } from "./SpaceMinimap";
import { SpaceWallsPanel } from "./SpaceWallsPanel";
import { SPACE_DEV_TOOLS } from "../dev/devTools";

type Props = {
  engine: SpaceEngine;
  liveWebview: WebviewHost;
  /** Whether the stage is currently shown (defaults to true in a standalone window). */
  active?: boolean;
  /** Open a web tab's page live in Space; "Open here" on its card. */
  onOpenLive: (card: LiveTabCard) => void;
  /** The playing playlist's controls (SpacePlaylistDeck), placed in the scene by the engine. */
  deck?: ReactNode;
  /** The clock and controls on the faced wall (SpaceWallDeck), placed on the wall by the engine. */
  wallDeck?: ReactNode;
  /** The live page's "Open in browser". */
  onOpenInBrowser: (card: LiveTabCard) => void;
  browserName: (card: LiveTabCard) => string;
  world: SpaceWorld;
  selectedTownId: string | null;
  playingTrackKey: string | null;
  wallState?: SpaceWallState;
  onOpenWallpaperSettings?: () => void;
  renderCard: (card: SpaceCard) => ReactNode;
  renderTown: (town: SpaceTown) => ReactNode;
  renderArea: (area: SpaceArea) => ReactNode;
};

/**
 * The 3D stage: the canvases the engine draws into, the DOM cards and signs it
 * positions every frame, and the overlays around them. It renders the nodes and
 * hands them to the engine while the Space section is on screen; it holds no 3D
 * logic of its own.
 *
 * Only the cards the engine asks for are mounted (about 240 on screen plus a few just
 * outside it, SPACE-29); the rest are drawn on the canvas. A card stays rendered
 * (memoised) while it stays mounted.
 */
export function SpaceStage(props: Props) {
  const { engine, world, wallState } = props;
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const skyboxCanvas = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<SpaceGestureHandle>(null);
  const minimapMarker = useRef<SVGCircleElement>(null);
  const minimapCone = useRef<SVGPathElement>(null);
  const zoomLabel = useRef<HTMLOutputElement>(null);
  const cardNodes = useRef(new Map<string, HTMLElement>());
  const signNodes = useRef(new Map<string, HTMLElement>());
  const active = props.active ?? true;
  const [panel, setPanel] = useState<"walls" | "help" | null>(null);

  useEffect(() => {
    if (!active || !stage.current || !canvas.current) return;
    engine.attach({
      stage: stage.current,
      canvas: canvas.current,
      skyboxCanvas: skyboxCanvas.current,
      cardNodes: cardNodes.current,
      signNodes: signNodes.current,
      minimapMarker,
      minimapCone,
      zoomLabel,
      gesture,
    });
    return () => engine.detach();
  }, [active, engine]);

  // Push wall settings to the skybox only when one of these fields changes.
  const enabled = Boolean(wallState?.enabled);
  const shape = wallState?.shape ?? "dome";
  const fit = wallState?.fit ?? "center";
  const walls = wallState?.walls ?? null;
  const dome = wallState?.dome ?? null;
  const domeYawDeg = wallState?.domeYawDeg ?? 0;
  const domeHorizonDeg = wallState?.domeHorizonDeg ?? 0;
  useEffect(() => {
    engine.setWalls({ enabled, shape, fit, walls, dome, domeYawDeg, domeHorizonDeg });
  }, [engine, enabled, shape, fit, walls, dome, domeYawDeg, domeHorizonDeg]);

  const keep = (map: Map<string, HTMLElement>, key: string) => (node: HTMLElement | null) => {
    if (node) map.set(key, node);
    else map.delete(key);
  };
  const togglePanel = (which: "walls" | "help") => setPanel((open) => (open === which ? null : which));

  return (
    <div
      ref={stage}
      className="sky-space-stage"
      tabIndex={0}
      role="region"
      aria-label="PilPod Space map"
      aria-describedby="space-instructions"
    >
      <canvas
        ref={skyboxCanvas}
        className={`sky-space-skybox${wallState?.active ? " is-visible" : ""}`}
        aria-hidden="true"
      />
      {/* On the wall, so under the scene: islands in front of the wall cover it. */}
      {props.wallDeck}
      <canvas ref={canvas} className="sky-space-canvas" aria-hidden="true" />

      <div className="sky-space-layer">
        <Profiler id="cards" onRender={recordCardsCommit}>
          <SpaceCardLayer
            engine={engine}
            cards={world.cards}
            nodes={cardNodes.current}
            renderCard={props.renderCard}
            onOpenLive={props.onOpenLive}
          />
        </Profiler>
        {world.towns.map((town) => (
          <div key={town.id} ref={keep(signNodes.current, `town:${town.id}`)} className="sky-space-town" hidden>
            {props.renderTown(town)}
          </div>
        ))}
        {world.areas.map((area) => (
          <div key={area.id} ref={keep(signNodes.current, `area:${area.id}`)} className="sky-space-area" hidden>
            {props.renderArea(area)}
          </div>
        ))}
      </div>

      <SpaceGestureWidget
        ref={gesture}
        onOrbit={(dx, dy) => engine.orbitBy(dx, dy)}
        onOrbitStart={() => engine.setPivotVisible(true)}
        onOrbitEnd={() => engine.setPivotVisible(false)}
        onStepMove={(notches) => engine.stepMove(notches)}
        onWheel={(event) => {
          const rect = stage.current?.getBoundingClientRect();
          const x = rect ? event.clientX - rect.left : engine.camera.width / 2;
          const y = rect ? event.clientY - rect.top : engine.camera.height / 2;
          engine.wheelAt(event, x, y);
        }}
      />

      <SpaceCameraPod
        engine={engine}
        zoomLabel={zoomLabel}
        wallState={wallState}
        wallsOpen={panel === "walls"}
        helpOpen={panel === "help"}
        onToggleWalls={() => togglePanel("walls")}
        onToggleHelp={() => togglePanel("help")}
      />

      {wallState ? (
        <SpaceWallsPanel
          wallState={wallState}
          open={panel === "walls"}
          onOpenWallpaperSettings={
            props.onOpenWallpaperSettings
              ? () => {
                  setPanel(null);
                  props.onOpenWallpaperSettings?.();
                }
              : undefined
          }
        />
      ) : null}

      {props.deck}

      <SpaceHelp open={panel === "help"} engine={engine} liveWebview={props.liveWebview} />

      <SpaceLiveBar
        engine={engine}
        liveWebview={props.liveWebview}
        onOpenInBrowser={props.onOpenInBrowser}
        browserName={props.browserName}
      />

      <SpaceMinimap
        world={world}
        selectedTownId={props.selectedTownId}
        playingTrackKey={props.playingTrackKey}
        marker={minimapMarker}
        cone={minimapCone}
        onSelectTown={(town) => engine.selectTown(town.id)}
        onFlyTo={(x, z) => engine.flyTo(x, z)}
      />
    </div>
  );
}

type LayerProps = {
  engine: SpaceEngine;
  cards: readonly SpaceCard[];
  nodes: Map<string, HTMLElement>;
  renderCard: (card: SpaceCard) => ReactNode;
  onOpenLive: (card: LiveTabCard) => void;
};

/**
 * The mounted cards. Its own component so that a change in which cards are mounted
 * (several times a second while the camera moves over many cards) re-renders only this
 * list, not the stage, signs, minimap and panels around it.
 */
const SpaceCardLayer = memo(function SpaceCardLayer({ engine, cards, nodes, renderCard, onOpenLive }: LayerProps) {
  const mounted = useMountedSet(engine.mounts);
  const mountedCards = useMemo(() => cards.filter((card) => mounted.has(card.id)), [cards, mounted]);
  const slot = useSlotElements(engine, nodes, renderCard, onOpenLive);
  // New nodes exist after this commit: let the engine place them. Only when the mounted
  // cards changed: a live update rebuilds the card list (a new array) about once a
  // second, and asking for a frame each time would draw ~1 frame/s at rest.
  const mountedIds = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    const previous = mountedIds.current;
    if (previous.length === mountedCards.length && mountedCards.every((card, i) => card.id === previous[i])) return;
    mountedIds.current = mountedCards.map((card) => card.id);
    engine.cardsMounted();
  }, [engine, mountedCards]);
  return mountedCards.map(slot);
});

/**
 * One element per card object, kept while the card object and `renderCard` stay the
 * same. A live update rebuilds the card list about once a second but keeps the object
 * of every card that did not change (lib/reuseCards.ts); handing React the very same
 * element lets it skip that slot without comparing props. Measured on the reference
 * laptop (dev build, 500 test cards): re-rendering the list of ~500 memoised slots
 * took 9–14 ms per live update even when only two cards had changed.
 */
function useSlotElements(
  engine: SpaceEngine,
  nodes: Map<string, HTMLElement>,
  renderCard: (card: SpaceCard) => ReactNode,
  onOpenLive: (card: LiveTabCard) => void,
): (card: SpaceCard) => ReactElement {
  // A new cache whenever what a slot is rendered with changes.
  const cache = useMemo(
    () => ({ engine, nodes, renderCard, onOpenLive, elements: new WeakMap<SpaceCard, ReactElement>() }),
    [engine, nodes, renderCard, onOpenLive],
  );
  return useCallback(
    (card: SpaceCard) => {
      let element = cache.elements.get(card);
      if (!element) {
        element = (
          <SpaceCardSlot
            key={card.id}
            card={card}
            engine={cache.engine}
            nodes={cache.nodes}
            renderCard={cache.renderCard}
            onOpenLive={cache.onOpenLive}
          />
        );
        cache.elements.set(card, element);
      }
      return element;
    },
    [cache],
  );
}

/**
 * The set of cards React mounts, following the engine's CardMounts.
 *
 * Most changes while the camera moves only mount cards just outside the view (hidden
 * until they come in). Those render as a transition: React renders them in slices and
 * lets animation frames through, instead of one long render that stalls the camera
 * (P3: 40–90 ms per change with 1,000 test cards, ~8 changes a second while circling).
 * One transition at a time; changes that arrive meanwhile follow when it commits, so a
 * steady stream of changes cannot keep restarting it.
 *
 * An urgent change (a card shown in full with no node yet, drawn as a canvas mini card
 * until then) renders at once, as before.
 */
function useMountedSet(mounts: CardMounts): ReadonlySet<string> {
  const [mounted, setMounted] = useState(mounts.get);
  // The last set handed to React (it may not have committed yet).
  const requested = useRef(mounted);
  const inFlight = useRef(false);
  const waiting = useRef(false);

  useEffect(() => {
    const publish = () => {
      const next = mounts.get();
      if (next === requested.current) return;
      if (mounts.urgent()) {
        requested.current = next;
        setMounted(next);
        return;
      }
      if (inFlight.current) {
        waiting.current = true;
        return;
      }
      inFlight.current = true;
      requested.current = next;
      startTransition(() => setMounted(next));
    };
    publish();
    return mounts.subscribe(publish);
  }, [mounts]);

  // A change committed: start the next one if more arrived while it rendered.
  useEffect(() => {
    inFlight.current = false;
    if (!waiting.current) return;
    waiting.current = false;
    const next = mounts.get();
    if (next === requested.current) return;
    inFlight.current = true;
    requested.current = next;
    startTransition(() => setMounted(next));
  }, [mounts, mounted]);

  return mounted;
}

type SlotProps = {
  card: SpaceCard;
  engine: SpaceEngine;
  nodes: Map<string, HTMLElement>;
  renderCard: (card: SpaceCard) => ReactNode;
  onOpenLive: (card: LiveTabCard) => void;
};

/**
 * One mounted card: the wrapper the engine positions, its handles and its content.
 * Re-renders only when its card object or `renderCard` changes (unchanged cards keep
 * their object across world rebuilds, see lib/reuseCards.ts).
 */
const SpaceCardSlot = memo(function SpaceCardSlot({ card, engine, nodes, renderCard, onOpenLive }: SlotProps) {
  if (SPACE_DEV_TOOLS) devMetrics.recordSlotRender();
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) nodes.set(card.id, node);
      else nodes.delete(card.id);
    },
    [nodes, card.id],
  );
  return (
    <div ref={ref} className="sky-space-card" data-space-card={card.id} hidden>
      <SpaceCardHandles card={card} engine={engine} onOpenLive={onOpenLive} />
      {renderCard(card)}
    </div>
  );
});

/** Dev tools: render time of the mounted cards list, for the help panel's meter. */
const recordCardsCommit: ProfilerOnRenderCallback = (id, _phase, actualMs) => devMetrics.recordTiming(id, actualMs);
