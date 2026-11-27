# PilPod Space — Behaviour parity checklist

> Everything Space does today that later phases must keep. Run it on Windows
> (`npm run tauri dev`, Sky window, Space section) before moving any SPACE task to
> `in_review`. Written 2026-11-24 (SPACE-6) from the code in
> `src/features/sky/sections/space`.
>
> Two behaviours changed on purpose in P0 and are listed as they are now:
> Tab (SPACE-2) and Escape (SPACE-3, owner decision SPACE-51).
>
> When a later phase changes behaviour on purpose, update the line here in the same
> change and say why in the day's `CHANGES_YYYY-MM-DD.md`.

How to use: tick each box on a real run. "Stage" means the 3D map area (the element
labelled "PilPod Space map"). Set-up: at least two connected browsers with several tabs,
one tab playing audio, and at least one saved playlist.

---

## 1. Mouse and touch on empty space

- [ ] **Left-drag** pans across the floor plane; camera height does not drift.
- [ ] A quick left-drag release keeps gliding (inertia), then settles.
- [ ] **Right-drag, middle-drag, Shift+drag or Alt+drag** orbits: horizontal = rotate,
      vertical = tilt. The pivot marker shows while orbiting.
- [ ] **Ctrl+drag (Cmd on macOS)** moves in / out along the ray under the press point
      (drag up = in).
- [ ] The floating gesture orb follows drags and shows the matching icon
      (pan arrow, rotate, tilt, move in, move out).
- [ ] **Click on empty space** (no drag), when a browser is selected or a card focused:
      clears both and stops circling. With nothing selected it does nothing (circling the
      whole space keeps going).
- [ ] **Click near a mini card** (within ~26 px, nearest first) focuses that card; if it
      is in another browser than the selected one, the selection is cleared first.
- [ ] Right-click opens no context menu on the stage.
- [ ] Pressing on HUD controls, inputs, links or panels does not start a drag.
- [ ] Leaving the window (blur) cancels any drag and held keys.

## 2. Wheel and trackpad

- [ ] **Scroll up / down** moves in / out along the cursor ray; small trackpad deltas are
      finer than mouse notches.
- [ ] **Horizontal scroll** (clearly sideways) pans sideways.
- [ ] **Shift+scroll** orbits (rotate and tilt).
- [ ] **Alt+scroll** tilts only, down to floor level.
- [ ] **Ctrl/Cmd+scroll and trackpad pinch** move in / out.
- [ ] **Ctrl+Shift+scroll** rotates.
- [ ] While circling, scrolling moves closer / further and **keeps circling**.
- [ ] Line- and page-mode wheels (deltaMode 1 / 2) move by a sensible amount, not 16x.
- [ ] Scrolling over HUD panels, inputs, dialogs or menus does not move the camera.
- [ ] **Two-finger touch**: pan with the midpoint, pinch to move in / out.
- [ ] The camera never goes below the floor and never produces a blank (non-finite) view.

## 3. Cards

- [ ] Cards float at their saved positions; the default height is y = 190
      (range 120 to 960).
- [ ] **Grip handle drag** moves the card freely in 3D (X, Z and height), snapping to
      20 units across and 10 units in height.
- [ ] **Ctrl+grip drag** slides the card flat at its current height.
- [ ] **Grip + arrow keys** nudge the card 20 units on the floor.
- [ ] **Height handle (↕) drag** up / down changes height in steps of 10; the label shows
      the height and is highlighted when not at the default.
- [ ] **Height handle double-click** resets height to the default.
- [ ] **Height handle + ↑ / ↓** changes height by 20 within the range.
- [ ] **Click a card's open area**: far-away (small) cards fly the camera to the card and
      focus it; near cards just focus it. Dragging from a card's open area pans instead
      and does not trigger the card's click.
- [ ] Clicking a card in another browser than the selected one clears that selection.
- [ ] Card controls inside the TabCard (play, pause, close, etc.) work as in the Live view.
- [ ] Playlist track cards show and play as before; the playing track is marked.
- [ ] Search dims non-matching cards; the focused card stands out.

## 4. Keyboard (stage focused unless noted)

- [ ] **W / A / S / D and arrow keys** fly; **Q / E** rotate; **R / F** tilt;
      **Shift** boosts (about 2x). Movement is smooth and stops on key-up.
- [ ] Flight keys do nothing while focus is on a button.
- [ ] **Tab / Shift+Tab with the stage itself focused** fly to the next / previous card
      (among the selected browser's cards, filtered by search). *(Changed in SPACE-2.)*
- [ ] **Tab from any button or card control inside the stage** moves focus normally, so
      the keyboard can reach the HUD and leave Space. With no card to step to, Tab from
      the stage also moves focus. *(Changed in SPACE-2.)*
- [ ] **Space** starts / pauses circling the selected browser or district (or the whole
      space). Does nothing extra when a button has focus (the button gets it).
- [ ] **1 to 9** select browser 1 to 9 and start circling it.
- [ ] **0 or Home** fit the whole space and clear selection, focus and search.
- [ ] **+ / =** move in; **−** moves out (from the view centre).
- [ ] **/** (anywhere in Space, not while typing in a field) jumps to the search box.
- [ ] **Escape** steps back one level per press, the same from the stage, the HUD, the
      search box or nothing focused *(changed in SPACE-3)*:
      1. search typed or search box focused → clears the search and leaves the box;
      2. a card focused → clears the focus and frames the selected browser / district
         (or the whole space);
      3. a browser or district selected → unselects it and frames the whole space
         (this also stops circling);
      4. circling → stops circling.
      Escape also cancels a drag in progress. Escape typed in another field (e.g. the
      Sky search) is left to that field.
- [ ] Ctrl / Alt / Cmd + any of these keys is ignored by Space.

## 5. HUD and panels

Top left:
- [ ] **Sky view** button returns to the Live section.
- [ ] **Telemetry**: "All Space · N browsers · N items", or the selected browser
      ("N tabs · N windows") or district ("N tabs/tracks"), tinted with its hue.
- [ ] **Circling** badge appears while circling; click pauses.
- [ ] **Unselect** button appears with a selection; click shows the whole space.
- [ ] **Now Playing / N Playing** button appears when something plays; click flies to
      the first playing card and focuses it.
- [ ] Playing dots (Now Playing, dock live dots, circling badge) pulse in five steps per
      cycle, not a smooth fade. *(Changed in P1, owner decision: a smooth pulse cost
      ~30 % GPU at idle.)*
- [ ] **Aerial bar** (with a selection or while circling): camera presets Floor, Low,
      Aerial, High, Top, Close, Wide; circling play / pause; speed buttons; reverse ↻ / ↺.

Top right:
- [ ] **Search box** ("Find tab in space… (/)"): filters cards live, shows the hit count,
      clear (×) button; **Enter** flies to the first match.
- [ ] **Stepper** ‹ "i / N" › flies between cards; label shows "N tabs" before a card is
      focused.

Stage:
- [ ] **Camera pod**: Move in, scale readout, Move out, **Fit**, **Top**, **Aerial**,
      **Floor** view buttons.
- [ ] **Walls button** opens the walls panel; it is highlighted when the panel is open
      or walls are on.
- [ ] **Walls panel**: on / off; shape **360° Dome / 360° Ring / 4 Walls**; dome: grid of
      bundled 360° skies, previous / next, custom image from disk, yaw slider and
      horizon slider (double-click each resets); ring / walls: fit **Bottom / Center /
      Top / Repeat / Mirror / Fit / Stretch**, previous / next PilPod wallpaper.
      Opening the walls panel closes help and the other way round.
- [ ] **Help (?)** toggles the controls guide; its lines match sections 1 to 4.
- [ ] **Minimap** (bottom left): shows islands and the view cone; clicking a point flies
      there; clicking / Enter / Space on a browser selects it and circles it.
- [ ] **Gesture orb**: appears on navigation, lingers, can be grabbed to rotate / tilt,
      scrolled to move, has Move in / Move out buttons and a pin; when pinned it stays
      and idles as an orbit handle.
- [ ] **Dock** (bottom): All browsers, one button per browser (icon, count, status),
      Playlists town, circling toggle. Clicking the selected browser unselects it.
- [ ] **Town signs**: click selects the browser and circles it; shows status badge.
- [ ] **District labels**: click selects the window / playlist and circles it; playlist
      districts have a **Play** button.
- [ ] **Welcome panel** when no browser and no playlist: "Connect a browser" opens
      Settings → Browsers.
- [ ] **Error alert** for playback errors with Dismiss.
- [ ] Selecting a browser that then disconnects falls back to the whole space smoothly.
- [ ] Theme changes (light / dark, accent) repaint the scene.

## 6. Saved settings (must survive every phase)

Since P2 everything lives in one record, `pilpod-space-settings:v1`
(`store/settings.ts`). On first run it is built from the 13 older keys, which are
left in place. Check after upgrading from a P1 or older build:

- [ ] Card positions and heights are where they were put (and survive a reload).
- [ ] The camera opens where it was left; an invalid saved camera falls back to a
      fresh fit.
- [ ] Aerial preset, speed and direction are kept.
- [ ] Walls on / off, shape, fit, chosen 360° sky (bundled or custom file), yaw and
      horizon are kept.
- [ ] Changing any of these and reloading Sky keeps the change.

## 7. Arriving from other Sky sections (section intents)

- [ ] **search**: fills the Space search, selects the first match's browser and flies to
      and focuses that card.
- [ ] **browserId**: selects that browser and circles it.
- [ ] **playlistId**: selects that playlist district and circles it.

## 8. Accessibility

- [ ] The stage is focusable, labelled "PilPod Space map", and described by the help text.
- [ ] Every card handle has a label naming its tab or track.
- [ ] With `prefers-reduced-motion`, selecting a browser frames it without circling.
- [ ] Keyboard only: reach the stage, step cards, reach the HUD, leave Space.

## 9. Performance today (reference, not targets)

Baseline numbers live in the day's `CHANGES_YYYY-MM-DD.md` (SPACE-7). Targets are in
`plans/SPACE_ENGINE.md` §7.
