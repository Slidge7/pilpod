# PilPod Space — Engine design reference

> Design reference for the Space section of PilPod Sky (`src/features/sky/sections/space`).
> Written 2026-11-24. **Work is tracked in Danva, not here:** space `PilPod`, town (project)
> `pilpod space`, key `SPACE`. Start with task "START HERE" in that project.
> This file explains *how and why*; Danva holds *what, who and status*. Do not add task
> checklists here.
>
> Readable copy with diagrams: https://claude.ai/artifact/6vG86oYj13u6Vgh6C86HuW

---

## 1. Goal and principles

Before Space takes on live webviews, in-space playlist controls and state-driven card
motion, it needs a foundation that can carry them: one engine that owns the 3D world, a
strict power budget, and code that can be tested.

"Ready to scale" means:

- **A new feature is a module, not an edit to `SpaceCanvas`.** Features plug into the
  engine through a small typed plugin contract (section 4).
- **Cost tracks what the user sees.** Hidden = zero frames; idle = zero frames; only
  motion costs full frame rate. 1,000 tabs cost about the same as 100 when the camera
  is still.
- **Interaction logic is tested.** Pointer, keyboard, selection and power state machines
  run in unit tests without a browser.
- **One place for each fact.** One "is playing" rule, one storage layer, one selection store.

Non-negotiables:

1. **No visible downgrade.** Optimisations are invisible: lower resolution only while
   moving, fewer effects only when the window is not focused, never lower quality at rest.
2. **Behaviour parity at every phase.** Each phase ships on its own and keeps today's
   controls, shortcuts and saved layouts. Checked against `plans/SPACE_PARITY_CHECKLIST.md`
   (written in Phase 0).
3. **Saved data survives.** Existing localStorage keys (`pilpod-space-layout:v1`,
   `pilpod-space-camera:v2`, the walls and aerial keys) are migrated, never reset.

## 2. Where it stood on 2026-11-24

33 Space tests pass, `tsc` is clean, no test covers interaction. The section is about
8,600 lines, ~10x any other Sky section.

| Part | Lines | Decision |
| --- | --- | --- |
| `lib/camera.ts`, `layout.ts`, `navigation.ts` | 776 | Keep. Pure, tested. Remove `zoom`, `zoomAt`, unused `_depth`. |
| `lib/renderer.ts` | 872 | Keep the drawing; split into passes the engine schedules. |
| `lib/wallSkybox.ts` | 1,112 | Keep. Add WebGL context-loss recovery and a pause hook. |
| `components/SpaceCanvas.tsx` | 1,617 | Rework. One ~650-line `useEffect` holds loop, pointer, keyboard, wheel, saving, theme. |
| `SpaceSection.tsx` | 738 | Rework. Selection, aerial settings, 4 localStorage keys. |
| `hooks/useSpaceWallpapers.ts` | 679 | Keep logic; move images off base64 IPC. |
| `Space.css` | 1,575 | Split per component. |

What blocked scaling: no real visibility signal (see 5.1); 60 fps loop while a browser is
selected; every card mounted as a React `TabCard`; card drag re-renders everything and
writes localStorage per pointer move; no animated per-card values; Tab focus trap; Escape
handled twice.

## 3. Target architecture

```text
┌──────────────────────── React · UI only ─────────────────────────┐
│ Space shell + HUD (search, dock, aerial bar, walls panel,        │
│   minimap, help) · Card content, virtualised (~240 in view)      │
└───────▲ selection, visible card ids          commands, data ▼────┘
┌──────────── SpaceEngine · plain TypeScript, owns every frame ─────┐
│ Power controller │ Frame scheduler (only rAF) │ Input machines    │
│ Camera (kept)    │ World + card motion        │ Stores            │
└───────────────────────────── each frame ▼─────────────────────────┘
┌──────────────── Outputs · written only by the engine ─────────────┐
│ Canvas scene │ WebGL skybox │ DOM placer │ Webview host           │
└────────────────────────────────────────────────▼ add_child, bounds┘
  Tauri (Rust): sky://visible, window focus, child webviews ──► Power controller
```

React never runs per frame: it sends commands to the engine and re-renders only when
the selection or the set of visible cards changes. The render loop never calls React
`setState`.

Folder layout under `src/features/sky/sections/space/` (as built in P2, 2026-11-24):

```text
engine/
  SpaceEngine.ts        camera, world, selection and all commands (focusCard, selectTown, orbit...)
  StageView.ts          exists while attached: canvas, skybox, DOM listeners, the frame loop
  scheduler.ts          the one rAF loop, frame requests (motion / capped ambient)
  power.ts              mode controller (Frozen, Background, Idle, Active)
  input/                pointer.ts, keyboard.ts, wheel.ts (pure, tested)
  render/domPlacer.ts   per-frame card, sign and minimap placement
  motion/               cardMotion.ts, rules.ts (P4)
  world/                spatialGrid.ts (P3)
  plugins/              types.ts, webviewHost.ts, playlistControls.ts (P5)
store/
  selection.ts          selection, focus, search, orbit flag (pure changes + store)
  settings.ts           layout, camera, aerial, walls; one key, validation, batched writes, migration
  useSpaceSettings.ts   React read hook
lib/                    camera.ts, layout.ts, renderer.ts, wallSkybox.ts, escape.ts, playing.ts, walls.ts
ui/                     SpaceStage, SpaceHud, SpaceDock, SpaceCameraPod, SpaceWallsPanel, SpaceMinimap,
                        SpaceHelp, SpaceSigns, SpaceCardHandles, SpaceTrackCard, SpaceGestureWidget
                        (+ one CSS file each)
SpaceSection.tsx        wires data hooks to the engine (~170 lines)
```

The engine is created once per section (not per stage mount): `attach(dom)` /
`detach()` follow the section being shown, so selection and camera survive switching
sections. The shared tab card moved to `src/features/sky/ui/tab-card/`.

## 4. Plugin contract

A plugin gets the engine's read-only world and camera, can call `requestFrame()`, and
receives `onFrame(dt)`, `onModeChange(mode)` and `dispose()`. Webview host and playlist
controls are the first two plugins. A feature that needs more than this changes the
contract here first.

As built (SPACE-40, 2026-11-26), `engine/plugins/types.ts` and `plugins/host.ts`:

```ts
engine.addPlugin((ctx) => plugin)   // returns remove(); the engine disposes the rest on dispose()
ctx.world()            // current SpaceWorld, read-only
ctx.camera             // current, goal, width, height, position, project(point); nothing that moves it
ctx.mode()             // "frozen" | "background" | "idle" | "active" ("frozen" while detached)
ctx.requestFrame(kind) // "motion" (default) or "ambient"
ctx.cardRect(cardId)   // the card's DOM box in the last frame (stage px), null if not a DOM card
ctx.stageRect()        // the stage's box in the Sky window (CSS px), null while detached
ctx.presentCard(id)    // lift a card out of the scene into the presentation box (null: put it back)
ctx.presentedCardId()  // the card presented or on its way, else null
ctx.presentBox()       // where a presented card ends up (stage px)
ctx.room()             // the room the walls were drawn with this frame (bounds, wall height, shape), null without walls
plugin.onFrame({ dt, time, cameraMoving, moving })  // after the scene and cards, every drawn frame
plugin.onModeChange(mode)
plugin.dispose()       // exactly once
```

`onFrame` carries `cameraMoving` and `moving` (camera or any card easing), and the context
has `cardRect` / `stageRect` (added in SPACE-42), because the webview host hides the native
webview while anything moves and lays it exactly over the card's DOM box (§6.1). `room()`
(SPACE-103) is the `SpaceRoomBounds` the skybox drew in the same frame (`lib/wallSkybox.ts`:
floor bounds, `floorY`, wall `height`, `shape`), or null when no walls are drawn (walls off,
no wallpaper yet, no WebGL, detached); the wall deck reads it in `onFrame`. A plugin that
throws is removed and disposed; the others and the frame go on. One id per plugin: adding
the same id again replaces it.

## 5. Power and performance model

Space draws a frame only when something visible changes. Every system asks the
scheduler for frames; nothing else calls `requestAnimationFrame`.

| Mode | When | Frames | What still runs |
| --- | --- | --- | --- |
| Frozen | Sky hidden/minimised, or another Sky section open | 0 | Nothing. Data queued, applied on wake. Skybox and webview paused. |
| Background | Sky visible, not focused | 0 at rest; ≤ 20 fps for playing indicators | Playing pulse and progress only (pending owner answer SPACE-47). |
| Idle | Focused, nothing moving | 1, then stop | Nothing until input or data. Hover stays CSS. |
| Active | Focused, camera or card moving | display rate | Everything, adaptive resolution while moving. |

### 5.1 How the mode is known

WebView2 keeps `visibilityState === "visible"` when Sky is minimised, and
`--disable-background-timer-throttling` is on app-wide (`plans/GPU_PERF_PLAN.md`, F2).
So Rust announces it: `sky://visible` from `src-tauri/src/sky.rs` / `aux_window.rs`, same
pattern as `dashboard://visible` in `src-tauri/src/background/mod.rs`. Never call
`SetIsVisible(false)` or `Webview::hide()` (GPU_PERF_PLAN guardrail). Reuse
`src/shared/dormant.ts`. Failsafe: any pointer or key event, or window focus, wakes Space.

### 5.2 Frame budget rules

- No continuous loop for state. Selection costs zero frames; circling is motion.
- Adaptive pixel ratio (~0.75x) only while moving; full resolution within 150 ms of settling.
- Effects (starfield drift, sonar, warp) in Active only.
- Zero per-frame allocation; sort only when the camera moved; cache gradients per hue;
  read `prefers-reduced-motion` once and on change.

### 5.3 Scaling

- Mount React cards only for the visible priority set (~240); the rest are canvas minis.
- Spatial grid for culling and hit-testing.
- Drag lives in the engine; one store write on pointer-up; debounced persistence.
- Images via `convertFileSrc` / asset protocol, decoded with `createImageBitmap`.
- `webglcontextlost` / `webglcontextrestored` handled in `wallSkybox.ts`.

Status (2026-11-25, P3): all five are in. Up to 240 cards are shown in full; cards near
the view are mounted ahead (480 px band) and stay mounted, hidden, once seen (budget
1,200, 10 min), so circling causes no React mounts after the first pass. Unchanged cards
and signs skip React re-renders on live updates. Grid cells are 1,600 units. Details and
numbers: `CHANGES_2026-11-25.md`.

## 6. Feature designs

### 6.1 Live webviews in Space

A native webview cannot be drawn in perspective or behind other cards, so Space uses a
handoff. Tauri `unstable` is already on and `src-tauri/src/inapp_player/window.rs` shows
`WebviewBuilder` + `add_child`.

1. Far: card shows a snapshot in 3D.
2. Open: camera flies to the card and squares it to the screen.
3. Live: one child webview of the `sky` window sits exactly over the card's screen rect;
   the DOM card under it shows the same snapshot, so no flash.
4. Leave: capture a snapshot, hide the webview, animate the card back.

At most one live webview (owner decision SPACE-46). Hidden in Frozen mode and during
camera motion. Rect owned by the engine.

Native side (SPACE-41, 2026-11-26): `src-tauri/src/space_webview.rs`, label `space-live`,
child of the `sky` window, commands `space_webview_open(url, rect)`,
`space_webview_set_bounds(rect)`, `space_webview_hide()`, `space_webview_close()`; TS
wrappers in `engine/plugins/nativeWebview.ts`. Rects are logical px = Sky page CSS px.
Only http(s), navigation away from http(s) refused, no capability for the label (remote
origin, no Tauri commands). "Hide" parks the webview outside the window (guardrail: never
`Webview::hide()` / `SetIsVisible(false)`), so a parked page keeps running; stopping its
media when parked is left to the webview host / power work (postponed).

Host (SPACE-42, 2026-11-26): `engine/plugins/webviewHost.ts`, added by `SpaceSection`.
`open(cardId, url)` / `close()`. Shown only when nothing moves, Space is not frozen, the
card is a DOM card and the whole card is inside the stage; otherwise parked. Hidden on the
first moving frame, placed on the frame that settles (so it never trails the camera,
SPACE-53). The box is `cardScreenRect` in `render/domPlacer.ts`, the same box `placeCards`
writes. Closes itself when its tab disappears. Native calls are serialised; a failed open
is retried at the next rest. Not handled yet: the HUD (dock, camera pod, panels) is DOM
under the native webview, so the webview covers any of it it overlaps; card tilt is
ignored (0 today); keyboard focus moves into the page when it is clicked.

Open and leave (SPACE-43, 2026-11-26), as built:

- Open: `host.open(cardId, url)` presents the card (`engine/motion/presentation.ts`): its DOM
  box grows in 0.45 s from where the scene puts it to the presentation box (centred, card
  proportions, clear of the HUD: 84 px top, 104 bottom, 96 sides), above every card, its
  picture filling it (`.is-presented` in `SpaceStage.css`). The caller focuses the card
  first, so the camera flies to it at the same time. Meanwhile the page loads in the
  webview, parked out of sight at the box's size.
- Live: when nothing moves and the page has loaded (`space://live-loaded` from Rust, or
  5 s), the webview is moved onto the box. Keyboard focus stays on the Sky page (Rust
  refocuses it), so Esc and the keys still work until the user clicks into the page.
- Leave: the engine puts the card back when the focus leaves it (Esc, another card), when
  the camera moves after the card arrived, or when the card disappears; `host.close()` does
  the same. The webview closes first, then the card sinks back showing its picture.
- Snapshots: the picture is the tab's existing thumbnail (`ui/tab-card/TabThumbnail`).
  Capturing the live page as the picture on leave is not done (later).
- Timings (dev panel): "opened in" = `open()` to page on screen (flight + rise + load);
  "switch" = card settled with page ready to page on screen (the handoff itself).

In use (SPACE-57, 2026-11-26): every web tab card (`lib/livePage.ts` `canOpenLive`: a tab
already open in a connected browser, http(s) only, SPACE-48) has an "Open here" tab at its
top-right corner (`ui/SpaceCardHandles.tsx`). It focuses the card (the camera flies to it)
and opens its page live. While live, `ui/SpaceLiveBar.tsx` sits just above the box,
outside the webview: Back (same as Esc, and the way out once the user has clicked into
the page), the page's title and site, "Loading…" or an error, a warning for
DRM-protected sites (`livePageLimit`: Netflix, Prime Video, Disney+, Spotify… do not play
in WebView2), and "Open in <browser>", which shows the real tab and closes the live page.
The page runs in PilPod's own WebView2: the browser's sign-ins do not carry over.

P5 gate (SPACE-44): GO, owner, 2026-11-26. Decision and reasons in `plans/SKY.md`.
Learned in the spike: the child webview composites cleanly over the transparent Sky window;
`focused(false)` plus giving focus back to the Sky page keeps Esc working; waiting for
the page-loaded event before showing is what removes the white flash; hiding on the first
moving frame is enough to avoid any visible lag. DRM and embed limits follow the in-app player's
`stage_plan` (`plans/INAPP_PLAYER_PLAN.md`) and are shown to the user.

### 6.2 Playlist controls in 3D

Engine-placed DOM controls in playlist districts (transport ring, queue lane, scrub arc).
Playback through `usePlaylistActions` and the in-app player; Space adds no second player.

As built (SPACE-58, 2026-11-26). Owner decision: the video stays in the same player
(PilPod's player window or the browser tab); Space gets controls, not a player.

- `engine/plugins/playlistDeck.ts`, the second engine plugin: while a playlist plays and is
  a district in Space, its deck lies on the floor (owner, 2026-11-26: "in the floor,
  following the floor style"), like a mat inside the district along its edge nearest the
  camera (`floorQuad`, text reading left to right with its top towards the district's
  middle). The mat never crosses the district's edges (SPACE-102): it sits `DECK_MARGIN`
  (24 world units) in from every edge, centred on the near edge, as wide as the edge allows
  up to 720 x 240 and always 3:1 like the node, so a short edge or a shallow district gets a
  smaller mat. Below `DECK_MIN_WIDTH` (360) it is not drawn at all; the layout's smallest
  district (760 x 620) still gets a 572-wide mat on its short side. The DOM box (360 x 120 px) is mapped onto the mat's four projected
  corners with a CSS `matrix3d` homography (`quadMatrix`): exact perspective, and the
  buttons stay clickable where they are drawn. Hidden when a corner is behind the camera,
  when the mat is edge-on or off screen, or when frozen. Placed on frames the engine draws
  anyway; it asks for one frame when the playlist or its node changes, never more.
- `ui/SpacePlaylistDeck.tsx` (+ CSS, painted like the district pad: faint fill and thin
  outline in the district's hue, under every card): playlist name, where it plays, the track title,
  previous / play-pause / next / stop, "Track n of m", a progress bar (click to jump when
  the site allows seeking), and "Up next" (unknown under shuffle) or the player's status.
- `lib/deckView.ts`: what the deck shows, from the player state and the playing tab's media.
- Commands: play/pause and seek go to the player's tab (`togglePlay`, `seekTab`), previous /
  next / stop to the playlist player (`player_prev`, `player_next`, `player_stop`).
- Progress moves with the playback data React already receives (no frames, no timers): the
  Background-mode budget is untouched.
- The camera position was added to the plugin camera (`ctx.camera.position`, §4).

Wall deck (SPACE-103, 2026-11-26). Owner decisions: the wall the camera faces most
directly; the clock always there in the 4-walls room, HH:MM local time in 24 h, updated
once a minute; the panel "large near floor" (half the wall's width, centred, just above the
floor).

- `engine/plugins/wallDeck.ts`, the third engine plugin: while the room has four walls
  (`ctx.room()` with shape `box`), it picks the wall the camera looks at from its yaw
  (`facedWall`, with a small margin so it does not flicker at 45°), builds the panel's four
  corners on that wall's plane (`wallQuad`: centred, bottom 4 % of the wall's height above
  the floor, the full panel half the wall's width; the clock alone keeps the same scale) and
  maps the DOM box onto them with the floor deck's `quadMatrix`. Text reads left to right
  seen from inside the room. Hidden without walls, in the cylinder and dome shapes, when
  frozen, when a corner is behind the camera, edge-on, off screen, or seen from outside the
  room. Placed only on frames the engine draws; asks for one frame when its node or size
  changes.
- `ui/SpaceWallDeck.tsx` (+ CSS): the clock (`lib/clock.ts`, `hooks/useMinuteClock.ts`: one
  timer to the start of the next minute, measured again each time, so no drift and no
  frames) and, while a playlist plays (in a district or not), the deck's content
  (`ui/SpaceDeckBody.tsx`, shared with the floor deck) with the same commands. A translucent
  dark panel in the playlist's hue, readable over any wallpaper. 280 x 120 px with the clock
  alone, 760 x 200 px with the controls (`WALL_CLOCK_PX`, `WALL_DECK_PX`).
- Layering: the panel sits between the wall canvas and the scene canvas (`SpaceStage`), so
  islands in front of the wall cover it as they cover the wallpaper. The scene canvas now
  lets the pointer through (`pointer-events: none`; the stage handles input), and only the
  panel's buttons and progress bar take the pointer, so drags and the wheel over the panel
  still move the camera.
- Rendered by `SpaceSection` only while the walls are on with shape `box`, so the minute
  timer exists only then.

### 6.3 State-driven card heights

Per-card animated `height`, `scale`, `glow`, `tilt`, eased toward targets from a data
rule table: Focused > Playing > Paused with progress > Active tab > Idle > Dimmed
(exact values pending SPACE-50). The user's saved manual height is the base; rules add
offsets.

## 7. Testing and targets

Tests: pointer / keyboard / wheel machines, selection store, power controller,
scheduler (no frame at rest), card motion rules, storage migration, webview rect maths.

| Scenario (measure on Windows, snippet in GPU_PERF_PLAN.md) | Target |
| --- | --- |
| Sky minimised, Space was open | 0 frames, GPU near 0% |
| Focused, idle, browser selected | 0 frames after settle |
| Visible, unfocused, one tab playing | ≤ 20 fps |
| Pan/orbit, 500 cards | display rate, no frame over 16 ms |
| Card drag, 500 cards | no React render per pointer move |
| Open a live webview | handoff < 300 ms, no flash |

Record numbers in the day's `CHANGES_YYYY-MM-DD.md`. Gate numbers come from a
measurement build (`scripts/build-measure.cmd`: release build with Space's dev tools and
React's profiling build); the dev build's React (StrictMode, development checks) makes
React costs look several times larger.
