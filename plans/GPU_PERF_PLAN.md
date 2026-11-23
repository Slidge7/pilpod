# PilPod — GPU / rendering cost plan

> Written 2026-11-16 by Claude Fable 5.2 after reading the code. To be executed by Claude Opus 5.5.
> Goal: the WebView2 GPU process should sit near idle unless the user is looking at
> something that is really moving (a video in the player window, a scroll, a hover).
> **Status: phases 1, 2 and 3 applied on 2026-11-16** — see `CHANGES_2026-11-16.md`
> (two deviations: throttle is 200 ms, and wake uses a quiet `get_browsers` read).
> Hard rule: **no feature, layout or behaviour may change** except the tiny visual
> points listed under "Accepted visual differences".

---

## 0. Read this first (executor notes)

- This is a Tauri 2 + React 19 app (`src/` frontend, `src-tauri/` Rust). Windows are:
  `main` (dashboard, 350×600, transparent), `widget` (corner chip, plain DOM, `widget.html`),
  `sky` (1480×920, transparent), `pilpod-player` (two webviews: `player-ui` + `player-stage`), `dev-lab`.
- The working tree already holds **staged, uncommitted work** (widget watchdog, see
  `CHANGES_2026-11-16.md`). Do not revert, reformat or restage it.
- The sandbox is Linux: you cannot run the Windows app or measure GPU. Everything in
  phases 1–3 is therefore chosen to be **safe by construction** and checkable with
  `npx tsc --noEmit`, `npm test`, and `cargo check` / `cargo test`. The user does the
  on-screen check (section 7).
- File deletion is off in the mounted folder, so `git commit` can leave `.lock` files
  behind. **Do not commit.** Leave the changes in the working tree and record them in a
  new `CHANGES_2026-11-17.md` (repo convention: one dated file per day, same style as
  the existing ones).
- Do the phases in order. Each phase must leave the app fully working on its own, so
  the user can keep phase 1 and drop a later one.
- Line numbers below were correct on 2026-11-16; locate by the quoted selector/identifier,
  not by number.

---

## 1. What is burning the GPU (findings, with evidence)

A WebView only costs GPU when it produces frames. PilPod produces frames continuously
for four reasons. They stack exactly the way the user describes (base cost → more with
a playlist → more with Sky).

### F1 — The seek bar runs a layout animation forever while anything plays  *(biggest)*

- `src/features/media-dashboard/components/MediaItemCard.css` → `.pilpod-media-item__seek-fill`
  has `transition: width 0.25s ease`.
- Its width is rewritten on every progress tick: `MediaItemCard.tsx` (`displayProgress`,
  ~line 169/620) and `player-window/components/PlayerTransport.tsx` (`progress`, ~line 53/141).
- Ticks arrive every 100 ms from a browser tab (`PROG_EMIT_THROTTLE` in
  `src-tauri/src/browser_bridge/ws.rs:43`) and every 250 ms in the player window
  (`useInAppMedia.ts`, 250 ms local clock).
- A 250 ms transition restarted every 100–250 ms never finishes. `width` is not a
  compositor property, so this is style + layout + paint + raster + composite at the
  display refresh rate, for as long as media plays. Each of those frames also
  re-composites the masked scroller (`mask-image` on `.pilpod-dashboard-shell__main`),
  the `background-attachment: fixed` glass cards and the live `backdrop-filter` dock
  buttons, on a transparent window.
- The playlist card reuses `MediaItemCard` (`PlaylistPlayerCard.tsx:143`) and the player
  window reuses the same CSS class, so "playlist on" adds two more copies of this.

### F2 — Hidden windows keep rendering

- With the widget on, the dashboard is hidden, not closed (`background::hide_main`,
  `src-tauri/src/background/mod.rs:174`). `Window::hide()` only hides the top-level
  window. Checked in the sources of the pinned versions (wry 0.55.1
  `src/webview2/mod.rs`, tauri-runtime-wry 2.11.1): nothing ever calls
  `ICoreWebView2Controller::SetIsVisible(false)` on hide or minimize. The page keeps
  `visibilityState === "visible"`, and `--disable-background-timer-throttling` is set
  (needed, see guardrails). So F1 keeps running in a window nobody can see.
- The hidden dashboard also keeps taking the full `browsers://update` payload up to
  10×/s, re-rendering the whole tree (no component in `media-dashboard` is memoized),
  and its wallpaper auto-switch timer (`useWallpaper.ts:137`) keeps decoding multi-MB
  JPEGs and regenerating two blurred full-window PNG textures
  (`useStaticGlassWallpaper.ts`).

### F3 — Sky runs 60 fps animations all the time it is open

On a 1480×920 transparent window, any always-running animation means a frame every 16 ms:

- `.sky-live__dot` (`sky/Sky.css:170`) pulses whenever at least one browser is connected,
  i.e. always.
- `.sky-eq > i` (`sky/ui/ui.css:180`) — three bars per playing card, sidebar entry,
  playlist row, search row.
- `.sky-status--reconnecting .sky-status__dot` (`sky/sections/live/Live.css:148`).
- `.sky-pill` (`sky/ui/ui.css:140`) and `.sky-flag` (`sky/sections/live/components/TabCard.css:141`)
  carry `backdrop-filter: blur(4px)` on **every tab card**. Each is its own render
  surface; the playing pill contains the animating `.sky-eq`, so its blur is redone
  every frame. On the coloured pills the background is opaque, so the blur is invisible.

### F4 — Smaller always-on animations

- `.pilpod-player-controls__live-dot` (`playlist-player/PlaylistPlayer.css:229`): pulses
  for the whole life of a playlist session, including in the hidden dashboard.
- Widget chip, **hologram accent only** (`widget/chip/chip.css:381`): three rotating
  plates under a `filter: drop-shadow` + `clip-path`, 60 fps, always on top. Default
  accent is blue, so this only applies if the user picked hologram.

### Not a problem / leave alone

- The dashboard's static pre-blurred glass (`useStaticGlassWallpaper`) is already the
  right design.
- Sky's React side is already well split and memoized (`sameCardTab` compares to the
  whole second).
- Video decode in `player-stage` is real work the user asked for.
- Transient spinners/skeletons (`xs-*`, `pilpod-spin`, `sky-spin`, `sky-shimmer`,
  `pilpod-stage-spin`, `pilpod-swatch-drift`) only run while loading or while a menu is open.

---

## 2. Guardrails — things this plan must NOT do

1. **Do not change `BROWSER_ARGS`** (`inapp_player/agent.rs`) or `additionalBrowserArgs`
   in `tauri.conf.json`. A test enforces they match; a mismatch kills the player window.
   `--disable-background-timer-throttling` stays: the stage agent needs it.
2. **Do not call `Webview::hide()` / `SetIsVisible(false)` on any window**, and do not
   touch the player window's visibility at all. The injected agent schedules its work
   with `requestAnimationFrame` (`agent/agent.js`, `refresh()`); a hidden page gets no
   animation frames, so track detection and auto-advance would silently stop.
3. Do not make any window opaque, change window flags, or touch `widget/` Rust code.
4. Do not change `PROTOCOL.md`, the extension, or any event/command name or payload shape.
5. Do not remove or restyle the glass look, wallpapers, the chip, or any control.
6. Do not add `React.memo` to dashboard components in this pass (stale-prop risk for no
   GPU gain once F1 is fixed).
7. Keep all logic on exact times. Only the **rendered bar width** is quantized
   (skip ±10 s, seek settle, labels keep using the real `currentTime`).

---

## 3. Phase 1 — stop the perpetual frames (CSS + two small TS edits)

This phase alone should remove most of the cost. No Rust.

### 1.1 Seek bar: repaint only when it would move a pixel

**a. New pure helper** in `src/features/media-dashboard/lib/browserMedia.ts`
(next to `formatDuration`), exported through the feature `index.ts` if
`PlayerTransport` imports from there (follow whichever import path it already uses
for `formatDuration`):

```ts
/** Width the quantum is derived from: both seek tracks are roughly this wide. */
const SEEK_BAR_NOMINAL_PX = 320;

/**
 * Seek-bar fill, 0–100.
 *
 * Position reports arrive several times a second, and writing each one to the
 * DOM repaints the card every time for a movement of a fraction of a pixel.
 * Unless `exact` (the user is scrubbing or a skip is previewing), the time is
 * snapped to the step that moves the bar about one pixel: 0.25 s for a short
 * clip, up to 5 s for a long video. The bar looks the same and paints far less.
 */
export function seekBarPercent(time: number, duration: number, exact = false): number {
  if (!(duration > 0) || !Number.isFinite(time)) return 0;
  const t = Math.min(Math.max(time, 0), duration);
  if (exact || t >= duration) return (t / duration) * 100;
  const quantum = Math.min(5, Math.max(0.25, duration / SEEK_BAR_NOMINAL_PX));
  return ((Math.floor(t / quantum) * quantum) / duration) * 100;
}
```

**b. `MediaItemCard.tsx`** — replace only the `displayProgress` line:

```ts
const displayProgress = seekBarPercent(
  displayTime,
  duration,
  seekPreview != null || skipPreview != null,
);
```

Leave `displayTime`, `currentTimeLabel`, the skip logic and every handler untouched.
(If the seek-drag state variable has a different name, use the one that is non-null
while dragging; also pass `true` while `isSeeking` if that flag exists separately.)

**c. `PlayerTransport.tsx`** — replace only the `progress` line:

```ts
const progress = seekBarPercent(shown, duration, seekPreview != null || isSeeking);
```

**d. `MediaItemCard.css`** — in `.pilpod-media-item__seek-fill` delete the line
`transition: width 0.25s ease;` and leave a comment saying why (a width transition
restarted by every progress tick is a permanent layout animation; see this plan).
Do not touch `.pilpod-media-item__seek-track`'s `transition: height`.

**e. Tests** — add to `lib/__tests__/browserMedia.test.ts`: zero/NaN/negative duration → 0;
`exact` returns the raw ratio; result never exceeds 100 and equals 100 at `time >= duration`;
for a 200 s track, 10.00 s and 10.30 s give the same value while 10.00 s and 11.00 s differ;
for a 30 s clip the step is 0.25 s; for a 3 h video the step is 5 s; monotonic non-decreasing
over a sweep.

### 1.2 Always-on indicators: step them instead of running at 60 fps

Keep every animation, its duration and its keyframes. Only change the timing function so
the value changes a few times per cycle instead of every frame (the compositor submits no
frame when nothing changed).

| Selector | File | Change |
|---|---|---|
| `.sky-live__dot` | `sky/Sky.css` | `ease-in-out` → `steps(3, jump-none)` |
| `.sky-status--reconnecting .sky-status__dot` | `sky/sections/live/Live.css` | same |
| `.sky-eq > i` | `sky/ui/ui.css` | `ease-in-out` → `steps(3, jump-none)` |
| `.pilpod-player-controls__live-dot` | `playlist-player/PlaylistPlayer.css` | same |
| `.pilpod-chip__holo-plate` | `widget/chip/chip.css` | `linear` → `steps(190)`; plate 1 `steps(310)`; plate 2 `steps(430)` (10 steps/s each; set via `animation-timing-function` in the three `[data-plate]` rules) |

Write the shorthand in full each time, e.g. `animation: sky-pulse 2s steps(3, jump-none) infinite;`.
Keep the existing `prefers-reduced-motion` blocks as they are.

### 1.3 Sky: drop the invisible per-card blurs

- `sky/ui/ui.css` `.sky-pill`: remove `backdrop-filter: blur(4px);` and change
  `background: rgb(0 0 0 / 0.6)` → `rgb(0 0 0 / 0.68)`.
- `sky/sections/live/components/TabCard.css` `.sky-flag`: remove
  `backdrop-filter: blur(4px);` and change `rgb(0 0 0 / 0.55)` → `rgb(0 0 0 / 0.62)`.
- Leave the blurs on `.sky-menu`, `.sky-popover`, the search results panel and
  Settings: they exist only while open.

### 1.4 Check

`npx tsc --noEmit` clean, `npm test` green. Grep to confirm nothing else sets
`transition` on `width` for an element whose width is driven by playback position.

---

## 4. Phase 2 — the hidden dashboard goes dormant (small Rust emit + one TS module)

Purpose: while `main` is hidden (widget/flyout mode), it should do no rendering work
at all. Done in JS, driven by an explicit event, **without touching native visibility**
(guardrail 2). Fail-safe direction: if anything goes wrong the dashboard is simply live,
as today.

### 2.1 Rust — tell the dashboard when it leaves and returns

`src-tauri/src/background/mod.rs`:

```rust
/// `bool` payload: is the dashboard on screen. Sent to `main` only.
pub const EVT_DASHBOARD_VISIBLE: &str = "dashboard://visible";

fn announce_visibility(app: &AppHandle, visible: bool) {
    use tauri::Emitter;
    if let Err(e) = app.emit_to(MAIN_LABEL, EVT_DASHBOARD_VISIBLE, visible) {
        log::warn!("[background] visibility announce failed: {e}");
    }
}
```

- In `open_main`: call `announce_visibility(app, true)` **before** `main.show()` (right
  after the `main` lookup), so the page starts catching up before its first frame.
- In `hide_main`: call `announce_visibility(app, false)` **after** `main.hide()` succeeded.
- Nothing else. All hide paths already funnel through `hide_main` (flyout click-away,
  close button, `widget_hide_main`). Do not reorder the existing show/focus/sync steps:
  their order is load-bearing (see the doc comment on `open_main`).

### 2.2 Frontend — a tiny dormancy store

New file `src/shared/dormant.ts` (no React import, so it stays cheap):

- Module state `dormant = false`; `isDormant()`; `onWake(cb): () => void`.
- `initDormancy()` (idempotent), called once from `src/main.tsx` **only when**
  `getCurrentWebview().label === "main"`:
  - `listen<boolean>("dashboard://visible", e => set(!e.payload))`.
  - `set(next)`: no-op if unchanged; toggle `document.documentElement.dataset.pilpodDormant`
    (`"1"` / delete); when leaving dormancy, run the wake callbacks.
  - Failsafe wake: `window.addEventListener("focus", wake)`, and capture-phase
    `pointerdown` + `keydown` on `document` → `wake`. A user who can click the
    dashboard is by definition looking at it, so a missed event can never leave it frozen.
- Unit-test the store logic (set/unset, callbacks fire once per wake, idempotent init)
  with the listener injected, so the test needs no Tauri.

### 2.3 Use it in exactly three places

1. `src/features/media-dashboard/hooks/useBrowsers.ts` — in the `listen` callback:
   if `isDormant()`, store the payload in a ref (`pendingRef.current = ev.payload`) and
   return. Register `onWake(() => { const p = pendingRef.current; pendingRef.current = null; if (p) applyPayload(p, …); else void refresh(); })`.
   Unregister in the effect cleanup. In Sky and the other windows `isDormant()` is
   always false, so their behaviour is byte-for-byte unchanged.
2. `src/features/media-dashboard/hooks/useWallpaper.ts` — auto-switch timer:
   `window.setInterval(() => { if (!isDormant()) advanceRef.current(); }, ms)`.
3. `src/index.css` — one rule:

   ```css
   /* Dashboard hidden behind the widget chip: nothing may animate. */
   html[data-pilpod-dormant] *,
   html[data-pilpod-dormant] *::before,
   html[data-pilpod-dormant] *::after {
     animation-play-state: paused !important;
   }
   ```

### 2.4 Before wiring 2.3(1), verify one assumption

Grep the dashboard tree for effects that depend on `browsers` and call `invoke(...)`
(or otherwise *act*, not just render). Sequencing, track-end detection, history and
YouTube blocking all live in Rust and are unaffected. If you find a frontend effect
that must keep running while the dashboard is hidden, **do not gate the feed**: keep
2.3(2) and 2.3(3) only, and record the finding in the change log.

### 2.5 Check

`cargo check` (and `cargo test background` if tests exist; on Linux `browser_tabs` has
pre-existing errors — handle exactly as `CHANGES_2026-11-16.md` describes, locally only).
`npx tsc --noEmit`, `npm test`.

---

## 5. Phase 3 (optional, CPU not GPU) — calm the progress feed

Only do this if the user asks for it after trying phases 1–2. It lowers CPU in every
window (payload build incl. a WASAPI session enumeration, JSON per window, React
re-render), not GPU.

- `src-tauri/src/browser_bridge/ws.rs`: `PROG_EMIT_THROTTLE` 100 ms → 250 ms. This is
  the budget the in-app path already uses (`inapp_player/mod.rs:56`) through the same UI.
- In the `ClientMsg::Prog` arm, compute `state_flipped` (old `playback_state` ≠ new)
  before overwriting, and emit when `state_flipped || elapsed >= PROG_EMIT_THROTTLE`,
  so play/pause never waits for the throttle.
- **Guardrail:** `playlist_player::observe_tabs` is called from `ingest_and_push` and
  does browser-tab track-end detection. Keep it at its current cadence: give it its own
  100 ms timestamp on `Session` and call it from the `Prog` arm independently of the UI
  emit. Do not go above 250 ms: the ±10 s skip buttons compute their target from the
  last reported position.

---

## 6. Considered and rejected (do not implement)

| Idea | Why not |
|---|---|
| Native `SetIsVisible(false)` on hide/minimize | Hidden pages get no `requestAnimationFrame`; the stage agent depends on it. Also untestable from the sandbox, and a failed "show" means a blank window. Phase 2 gets the same saving without that failure mode. |
| Make Sky / dashboard windows opaque | Square corners on Windows 10, changes the look. |
| Remove dashboard dock/header `backdrop-filter` | Visible change; cheap once nothing underneath animates. |
| Compositor `transform: scaleX` seek bar with a 1 s linear transition | Still a frame every 16 ms forever. Pixel-quantized width paints a few times a second at most. |
| Memoize the dashboard tree | Risk of stale rows; no GPU benefit after F1. |

---

## 7. What the user checks on Windows

### Accepted visual differences (the only ones)

- Seek bars advance in ~1 px steps instead of easing (same positions; clicking or
  dragging the bar jumps instantly instead of sliding for 0.25 s).
- Live dots and the little equalizer bars move in a few discrete steps per cycle.
- Sky status pills / corner flags: no blur behind them, slightly darker tint.
- Hologram chip: rotation advances 10 times a second.

If any of these is disliked, each is a one-line revert without affecting the rest
(for the dots/eq, the alternative is `animation: none`, a static indicator).

### Functional checklist

- [ ] Dashboard: play a tab → time label and bar advance; drag the seek bar, click it,
      use ±10 s on the thumbnail → target is correct, bar follows the pointer exactly.
- [ ] Pause/play from the card and from the browser → state flips immediately.
- [ ] Playlist in a browser tab and in the PilPod player window: plays, auto-advances
      to the next track at the end, next/prev/stop work, transport bar scrubs.
- [ ] Widget on: click away (dashboard hides, chip shows) → wait a minute with music
      playing → click the chip: dashboard shows the *current* position and tab list
      at once. Repeat via the tray icon and via the close button.
- [ ] While hidden for longer than the wallpaper interval: on return the wallpaper is
      the one that was showing; auto-switch resumes afterwards.
- [ ] Widget off: minimize / restore the dashboard → live as before.
- [ ] Sky: Live, History, Bookmarks, Playlists, Settings, search all behave as before;
      playing cards show the equalizer and progress.
- [ ] Player window: video plays, minimize and restore, close ends the session.

### Before / after number

Run in PowerShell with the app in the same state each time (30 s average of all PilPod
WebView2 processes):

```powershell
$ids = (Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
        Where-Object { $_.CommandLine -match 'com\.t14\.pilpod' }).ProcessId
$vals = 1..30 | ForEach-Object {
  $s = (Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples |
       Where-Object { $n = $_.InstanceName; $ids | Where-Object { $n -like "pid_$($_)_*" } }
  ($s | Measure-Object CookedValue -Sum).Sum
}
"{0:N1} % GPU (avg of 30 s)" -f ($vals | Measure-Object -Average).Average
```

States to compare: (A) dashboard visible, a YouTube tab playing; (B) same, dashboard
hidden behind the chip; (C) playlist playing in the player window; (D) = C + Sky open
on Live. Expectation after phases 1–2: A and B close to idle, B lowest; C dominated by
the video itself; D only slightly above C.

---

## 8. Deliverables

- Code changes for phases 1 and 2 (phase 3 only on request), uncommitted.
- `CHANGES_2026-11-17.md`: before / why / after / files / verification / manual check,
  in the style of `CHANGES_2026-11-16.md`, including anything you found that differs
  from this plan.
- A short final report: what was changed, what could not be verified in the sandbox,
  and the checklist from section 7 for the user.
