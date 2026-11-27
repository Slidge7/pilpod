# PilPod Sky — design notes

One large window over everything PilPod sees and keeps: every browser, window
and tab live; history; the vault's bookmarks and playlists; and one search
across all of it. Opened with `open_sky_window` (`src-tauri/src/sky.rs`).
It owns no data — everything comes from the same Rust broadcasts and commands
the dashboard uses.

## Layout (`src/features/sky/`)

```
SkyApp.tsx       providers + shell, Ctrl+1…4
data/                one subscription per live source, one context each
navigation/          route as plain data, intents, the sidebar slot
search/              universal search — pure engine in lib/, UI in components/
sections/<id>/       one folder per section, self-contained (view, sidebar, css, lib + tests)
shell/               header, sidebar, section host, section registry
ui/                  primitives shared by sections (layout, inputs, thumbs, confirm…)
```

## Performance rules

- **Split contexts.** `useLiveBrowsers` ticks several times a second while
  media plays; vault, player and widget have their own providers so a tick
  never re-renders History, Bookmarks or Playlists. Two derived contexts change
  only when their content does: `useBrowserIcons` (history rows) and
  `useConnectedBrowsers` (playlist targets). Prefer these over
  `useLiveBrowsers` anywhere that is not the Live section.
- **Lazy, kept-alive sections.** Sections load lazily and are preloaded on
  idle. Once visited they stay mounted under React `<Activity>`: hidden ones
  keep state (filters, open playlist, scroll) and render at idle priority.
- **Search costs nothing when closed.** The results panel (and every index)
  mounts only while open. Indexes are rebuilt when data changes, never per
  keystroke; the query is deferred; history is debounced and sequence-guarded.
- **Big lists** use `content-visibility: auto` (cards, days, tracks) and
  memoized rows with stable action objects.

## Search

`search/lib` is pure and unit-tested:

- `query.ts` — the query language: words (AND), `"phrases"`, `site:`,
  `in:tabs|bookmarks|playlists|history`, `is:playing|audible|pinned|media`.
- `score.ts` — one scorer for every kind (exact > prefix > word start >
  inside, weighted per field), plus highlight ranges on the original text.
- `providers.ts` — index + search per kind (tabs, bookmarks, playlists and
  tracks, history rows from the backend, commands).
- `rank.ts` — groups ordered by their best hit; per-group limits.

Results are data (`SearchHit.target`); `useHitActions` is the single place a
hit becomes an action (Enter), a reveal in Sky (Ctrl+Enter) or a row
button. Section filter boxes use the same scorer, so a revealed query finds
the same things.

**Add a search provider:** add a `SearchTarget` variant and group id in
`types.ts`, an indexer + searcher in `providers.ts` (with tests), wire it into
`useUniversalSearch`, and handle the target in `useHitActions`.

## Sections

**Add a section:** create `sections/<id>/<Name>Section.tsx` (default export),
add the id to `SECTION_IDS` in `navigation/route.ts` and an entry in
`shell/sectionRegistry.ts`. Inside the section:

- `SectionLayout` for the title row, toolbar and scrolling body;
- `SectionSidebar` to put controls in the shared sidebar;
- `useSectionIntent(id, apply)` to accept navigation intents (search text,
  a playlist to open, …) from search and other sections.

## Space (`sections/space/`)

The 3D view: every browser's tabs and every playlist as islands the camera flies
over. Design and reasons: `plans/SPACE_ENGINE.md`; behaviour that must not change:
`plans/SPACE_PARITY_CHECKLIST.md`.

```
SpaceSection.tsx     wires data hooks to the engine; lays out HUD, stage, dock
engine/
  SpaceEngine.ts     camera, world, selection and every command (select, focus, step, orbit…)
  StageView.ts       exists while attached: canvas, skybox, listeners, the frame loop
  scheduler.ts       the only requestAnimationFrame caller; motion vs capped ambient frames
  power.ts           frozen / background / idle / active from dormancy, focus and motion
  input/             pointer.ts, keyboard.ts, wheel.ts: pure, tested input rules
  render/domPlacer.ts  per-frame positions of cards, signs, minimap camera
  render/cardMounts.ts which cards React mounts (≤ 288: shown in full + just outside)
  world/             projector.ts (camera maths once per frame), spatialGrid.ts (culling, hit-test)
store/
  selection.ts       browser, district, focused card, search, circling (pure changes + store)
  settings.ts        layout, camera, aerial, walls: one key, validated, batched, migrated
lib/                 camera, layout, renderer (SpaceSceneRenderer), wallSkybox, escape, playing, walls
dev/                 dev-build-only test cards (500 / 1,000) and timings, in the help panel
ui/                  SpaceStage, SpaceHud, SpaceDock, SpaceCameraPod, SpaceWallsPanel,
                     SpaceMinimap, SpaceHelp, SpaceSigns, SpaceCardHandles, SpaceTrackCard,
                     SpaceGestureWidget (each with its own CSS)
```

- **React never runs per frame.** `SpaceSection` creates one `SpaceEngine`; the
  stage attaches it while the section is visible and detaches it when hidden. The
  HUD reads the selection with `useSyncExternalStore(engine.selection…)` and calls
  engine commands. The render loop writes styles directly and never calls setState.
- **Frames only when something changes.** Input, data and commands request a
  "motion" frame; the playing ripples request "ambient" frames capped at 30 fps
  (20 fps when Sky is not focused). Minimised (`sky://visible`, see
  `shared/dormant.ts`) or another section shown: no frames at all.
- **Scale.** Only grid cells near the view are projected; React mounts only the
  cards the engine asks for (the rest are canvas mini cards); a card drag stays in
  the engine and is saved once on release; the scene reuses its buffers and skips
  projection and sorting when nothing moved. Wallpapers and 360° images load through
  the asset protocol (`space_image_path`), not as base64 over IPC.
- **Settings** live under `pilpod-space-settings:v1`. The 13 older
  `pilpod-space-*` keys are read once by the migration and left in place.
- **Plugins** (`SPACE_ENGINE.md` §4, `engine/plugins/`): features plug into the
  engine instead of editing the stage. The first is the live webview host.
- **Live webview** (`SPACE_ENGINE.md` §6.1; Rust `src-tauri/src/space_webview.rs`):
  one native child webview of the Sky window. A card is lifted out of the scene
  into a centred box, the page loads out of sight, and the webview is laid on the
  card once it has loaded and nothing moves. Esc, another card or a camera move
  puts it back.

### P5 decision: live webviews in Space — GO (owner, 2026-11-26)

The handoff design works on Windows and features are built on it.

- Checked by the owner on the laptop: one child webview over the transparent Sky
  window opens, moves, hides and closes with no artefacts (SPACE-41); it is never
  visible while the camera moves and sits exactly on its card at rest (SPACE-42);
  open and leave show no blank page or flash (SPACE-43).
- Kept as designed: no live page drawn in perspective, no embedded pages, no
  streamed pictures in 3D. In 3D a card shows a picture; only a card facing the
  user is live (owner, 2026-11-26).
- Not part of the gate: the 300 ms handoff target (now SPACE-101, the very last
  task) and stopping a parked page's media (postponed with all optimisation work).
- Known limits carried into the features (SPACE-57/58): the webview covers any
  HUD it overlaps; the presented card keeps the card's near-square shape; the
  picture on leave is the tab's thumbnail, not a capture of the page; clicking
  into the page takes the keyboard from Space.

## Settings

`sections/settings/` holds every PilPod preference: Appearance, Wallpaper,
Idle mode, Floating widget, Browsers (the dashboard's own setup panel) and
Data & privacy. Pages are listed in `sections/settings/pages.ts`; add one
there and its id in `SETTINGS_PAGE_IDS`.

Settings live where they always did (localStorage, or Rust for the widget and
history) and use the dashboard's own hooks. Those hooks now re-read their keys
on `storage` events (`src/shared/useStorageSync.ts`), so a change made in one
window shows in every other at once.

The wallpaper is **configured** here but never shown in Sky:
`useWallpaperSettings` is the preferences alone; the dashboard's
`useWallpaper` adds the image loader and the auto-switch timer, so only the
dashboard loads the image or advances the rotation. The gallery uses small
cached previews (`lib/wallpaperThumbs.ts`, two decodes at a time).

## Saving and controlling

`tabs/` holds what Sky can do to a live tab, used by Live (and search):

- `SaveTargetsPanel` — bookmark into collections / add media to playlists,
  on the dashboard's own rules (`useSaveTargets` in the vault feature).
- `TabControlPanel` — seek, ±10 s, previous/next, play, picture-in-picture,
  volume to 150% (the shared `volumeScale`), mute, reload, wake, copy, close.
  It reads the tab live, so it is only subscribed while open.
- `SaveWindowButton` — a window's pages as a new, dated collection.
- `MixerVolume` — a browser's Windows mixer volume.

Popovers render into a layer inside the shell (`ui/Popover.tsx`) so they keep
Sky's tokens, and are placed by the vault's `useAnchoredMenu`. Track
reordering reuses the player window's pointer-driven `useTrackDrag` (HTML5
drag and drop is unreliable in WebView2 with Tauri's file-drop handler on).

## Possible next steps

- History search is a backend `LIKE` over the whole phrase; the planned FTS5
  index would give it the same every-word matching as the rest of search.
- Rename / reorder playlists and edit bookmark tags from Sky (the vault
  commands exist; the dashboard has the UI).
- Virtualize the Live grid if profiles with thousands of tabs show up.
