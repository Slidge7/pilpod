# Plan: Drop a Browser (`M1 · Drop a browser`)

**Danva location:** Space `PilPod` → Project `NEXT · PilPod Next Features` → Milestone `M1 · Drop a browser` (knowledge entries `NEXT-K1` & `NEXT-K2`).

## Goal

Allow the user to **drop any detected browser** in PilPod (Chromium or Gecko/unsupported, active or inactive, single- or multi-profile). While a browser is dropped:

1. **PilPod stops reading from it:**
   - Rejects/ignores its WebSocket and HTTP extension bridge connections and frames.
   - Stops scanning its on-disk profile/preferences files (`Local State`, `Preferences`, `Secure Preferences`, `profiles.ini`, `extensions.json`, LevelDB storage) in the background detector loop and in Browser Setup.
   - Excludes it from WASAPI `browser_audio` matching.
   - Stops recording its tabs/media in History (`history::observe`).
   - Stops running `youtube_block` and `playlist_player` tab observation against it (and stops any active browser playlist session on it when dropped).
2. **PilPod hides it from every surface except Browser Setup:**
   - **Main page:** absent from `BrowserSessionsPanel`, `ActiveMediaStrip`, `OtherBrowserProfiles`, tab search tags/results, and slide menu tab count.
   - **Dock:** absent from `BrowserDockBar` (main window) and `SpaceDock` (Space view), even while the browser is running.
   - **Sky page:** absent from `LiveSection` / `BrowserSection`, sidebar stats (`browserStats`), Sky global search, and `useConnectedBrowsers()` playlist target picker.
   - **Space view:** absent from 3D islands/towns, cards, and `SpaceDock`.
   - **Onboarding & badge:** never triggers `OnboardingGate` and never counts toward `attentionCount` / `needsAttention` / `anyActive`.
3. **Visible ONLY in Browser Setup, and reversible at any time:**
   - Still listed in `ExtensionSetupPanel` (both Dashboard → Browser Setup and Sky → Settings → Browsers) in a muted **Dropped** state with a **Restore** button.
   - Hidden from `QuickInstallPicker` ("Add the companion") while dropped.
   - Works on **any** browser in the catalog, including `Unsupported` browsers (Firefox, LibreWolf, Waterfox, Tor) as well as `Active`, `Inactive`, `SetupPending`, `Revoked`, and `Skipped` browsers.

## Architecture Decisions

### 1. Represent Dropped as `ActivationState::Dropped`
- Lives in `src-tauri/src/extension_setup/activation.rs` and persists in `{app_data_dir}/browser_activation.json` (`STORE_VERSION` stays `1`, purely additive `"dropped"` variant).
- **Sticky transition rules:**
  - `(_, ActivationEvent::DropRequested) => ActivationState::Dropped` (applies to *any* state, including `Active` and unsupported browsers).
  - `(ActivationState::Dropped, ActivationEvent::RestoreRequested) => ActivationState::Inactive`.
  - `(ActivationState::Dropped, ActivationEvent::Reset) => ActivationState::Inactive`.
  - `(ActivationState::Dropped, _) => ActivationState::Dropped` — **specifically**, `HandshakeVerified` MUST NOT override `Dropped` (unlike every other state where reality beats bookkeeping).
- **Predicates:**
  - `is_active()` → `false`
  - `needs_attention()` → `false`
  - `is_dropped()` → `true`
- **Single feed filtering:** Because Main page, `BrowserDockBar`, Sky, Space, and `history::observe` all consume `build_browsers_payload` (`browsers://update` + `get_browsers`), filtering dropped browsers in `browser_detector.rs` hides them uniformly across all surfaces with no per-view drift.

### 2. No Browser Extension or `PROTOCOL.md` Changes Required
Verified in `extension/src/bridge/client.js`:
- When PilPod rejects the WS upgrade (`403`) or closes the socket on `hello` without sending `welcome`, the companion keeps `connected = false`.
- `sendFull()` is never called; `sendDelta()` and `sendProgress()` exit immediately (`if (!connected) return;`), so zero tab/media/progress payloads are sent.
- Reconnect backoff climbs exponentially to `MAX_BACKOFF_MS = 30_000` ms.
- When the user clicks **Restore**, the next reconnect completes `hello → welcome → full`, peer-PID verifies the browser, and `HandshakeVerified` transitions it back to `Active` automatically.

---

## Task Breakdown (Ready to Pick Up)

### Task 1 — State model & persistence: Dropped browser state and drop/restore commands
- **Type:** `feature` · **Priority:** `high` · **Estimate:** 3 h · **Blocked by:** —
- **Key files:**
  - `src-tauri/src/extension_setup/activation.rs`
  - `src-tauri/src/extension_setup/store.rs`
  - `src-tauri/src/extension_setup/verify.rs`
  - `src-tauri/src/extension_setup/service.rs`
  - `src-tauri/src/extension_setup/commands.rs`
  - `src-tauri/src/extension_setup/mod.rs`
  - `src-tauri/src/app/handlers.rs`
  - `src-tauri/src/platform/stub_commands.rs`
- **Checklist:**
  1. Add `ActivationState::Dropped`, `ActivationEvent::DropRequested`, `ActivationEvent::RestoreRequested`, and `ActivationState::is_dropped()` in `activation.rs` (sticky against `HandshakeVerified` and all non-restore/reset events).
  2. Expose `is_dropped(&str) -> bool` on `ActivationStore`, `ActivationSnapshot`, and `extension_setup::is_dropped(app, id)`. Preserve `first_activated_at` across drop/restore in `store.rs`.
  3. Add `drop_browser`, `restore_browser`, `sort_band` band 5 for `Dropped`, and `Dropped` guards on `open_store_listing` / `connect_browser` in `service.rs`. Confirm `build_overview` & `build_gate_state` exclude `Dropped` from `needs_attention`, `attention_count`, and `any_active`.
  4. In `commands.rs`: skip `companion_cached(&d.id)` in `collect_facts` for dropped browsers (pass `companion: None` so opening Browser Setup never reads their disk `Preferences`), exclude dropped browsers from `extension_install_targets`, and guard `extension_install_apply`.
  5. Add `extension_setup_drop` and `extension_setup_restore` Tauri commands, register in `app/handlers.rs`, and add off-Windows stubs in `platform/stub_commands.rs`.
  6. Add unit tests covering the full transition table, JSON round-trip persistence, gate/overview parity, revocation non-interference, and unsupported browsers.
- **Definition of done:**
  - A1. Any detected browser (Chromium or Gecko/unsupported, active or inactive) transitions to `Dropped` and back to `Inactive` via `RestoreRequested`, persisting across restarts in `browser_activation.json`.
  - A2. `HandshakeVerified` and all setup/revocation events are no-ops while `Dropped`.
  - A3. Dropped browsers never count toward `needs_attention`, `attention_count`, `any_active`, or `QuickInstallPicker` targets, and `collect_facts` does not read their profile files on disk.
  - A4. `cd src-tauri && cargo check && cargo test` passes cleanly.

---

### Task 2 — Stop reading from dropped browsers: bridge, detector, profiles, audio & history
- **Type:** `feature` · **Priority:** `high` · **Estimate:** 4 h · **Blocked by:** Task 1
- **Key files:**
  - `src-tauri/src/browser_bridge/ws.rs`
  - `src-tauri/src/browser_bridge/http.rs`
  - `src-tauri/src/browser_bridge/handler.rs`
  - `src-tauri/src/browser_bridge/connections.rs`
  - `src-tauri/src/browser_detector.rs`
  - `src-tauri/src/browser_profiles.rs`
  - `src-tauri/src/browser_commands.rs`
  - `src-tauri/src/extension_setup/commands.rs`
  - `src-tauri/src/playlist_player/`
- **Checklist:**
  1. In `browser_bridge/ws.rs`: reject dropped browsers on socket accept once `verified_os_id_for_peer` resolves (403 before upgrade), and on `ClientMsg::Hello` check `effective_os_id` (returning `ControlFlow::Break(())` without `Welcome`, WS registration, or activation). Guard `Full`/`Delta`/`Prog`/`Pong`/`Opened` against concurrent drop. Guard `ws::teardown` so killed sockets of dropped browsers do not add to `reconnecting` or mutate slots.
  2. In `browser_bridge/http.rs` & `handler.rs`: early-return empty `BridgeResult` in `apply_ingest` when `effective_os_id` or `verified_os_id` is dropped (no slot writes, no `ext_store::mark_installed`, no activation, no reconnecting mutation, no UI emit).
  3. Add `browser_profiles::evict(os_browser_id)` and filter dropped `os_id`s out BEFORE calling `browser_profiles::refresh` in `browser_detector.rs::spawn_detector`.
  4. In `browser_detector.rs::merge_detected_and_slots` & `build_browsers_payload`: keep `DetectedBrowsersState` complete (so Browser Setup still sees dropped browsers), but omit dropped browsers from `browsers`, `browser_profiles`, and `browser_audio`. (`history::observe` automatically stops recording them.)
  5. Wire live eviction in `extension_setup_drop`: kill all live WS sessions for `os_browser_id`, remove matching slots from `BrowserSlotsMap`, clear `ReconnectingBrowsersState` and `BrowserCommandsQueue` for those UUIDs, stop any active `playlist_player` browser session targeting a dropped slot, call `browser_profiles::evict`, invalidate disk scan cache, and emit `browsers://update` immediately. On `extension_setup_restore`: invalidate disk scan cache, refresh profiles for that `os_id`, and emit `browsers://update` immediately.
  6. Guard `open_browser_profile` in `browser_commands.rs` against dropped browsers.
  7. Add Rust unit tests for `merge_detected_and_slots` filtering, `browser_profiles::evict`, and dropped ingest rejection.
- **Definition of done:**
  - A1. Dropping a running, connected browser immediately closes its WS connection, clears its slots/profiles/audio, and emits `browsers://update` without it.
  - A2. While dropped, incoming WS/HTTP traffic from that browser is rejected/ignored, no profile files on disk are scanned in the detector loop, no WASAPI audio entry is built, and no history entries are recorded.
  - A3. Restoring immediately re-includes the browser in `browsers://update`, resumes profile scanning, and lets the companion extension reconnect and re-verify to `Active`.
  - A4. `cd src-tauri && cargo check && cargo test` passes cleanly.

---

### Task 3 — Browser Setup UI: Drop & Restore controls for any browser (dashboard + Sky Settings)
- **Type:** `feature` · **Priority:** `high` · **Estimate:** 3 h · **Blocked by:** Task 1
- **Key files:**
  - `src/types/media.ts`
  - `src/features/extension-setup/types.ts`
  - `src/features/extension-setup/lib/status.ts`
  - `src/features/extension-setup/lib/gate.ts`
  - `src/features/extension-setup/hooks/useExtensionSetup.ts`
  - `src/features/extension-setup/components/BrowserSetupCard.tsx`
  - `src/features/extension-setup/components/QuickInstallPicker.tsx`
  - `src/features/extension-setup/ExtensionSetupPanel.tsx`
  - `src/features/extension-setup/ExtensionSetup.css`
  - `src/features/extension-setup/lib/__tests__/status.test.ts`
  - `src/features/extension-setup/lib/__tests__/gate.test.ts`
  - `src/features/sky/sections/settings/pages/BrowsersPage.tsx` (reuses `ExtensionSetupPanel`)
- **UX defaults (confirm with owner if desired):**
  - Inline confirm (`Drop` → `Confirm drop` / `Cancel`, matching `BrowserInstallCard`'s `confirmStop`) for currently `active` browsers; 1-click `Drop` for inactive/skipped/unsupported browsers.
  - Dropped browsers grouped at the bottom of `ExtensionSetupPanel` under a subtle "Dropped browsers" heading, muted card styling, `"Dropped"` badge, short explanation hint, and a `"Restore"` button.
- **Checklist:**
  1. Add `"dropped"` to `ActivationState` in `src/types/media.ts` and `drop` / `restore` commands to `SETUP_COMMANDS` in `extension-setup/types.ts`.
  2. Update `extension-setup/lib/status.ts`: `statusBadge` checks `activationState === "dropped"` **first** (before `storeSupport === "unsupported"`) → `{ label: "Dropped", tone: "muted" }`; `primaryActionLabel` returns `"Restore"` when dropped (even for unsupported browsers); add `canDrop(browser)` returning `browser.activationState !== "dropped"`; `canSkip` returns `false` when dropped; `diagnose` / `diagnosisHint` handle `"dropped"` before `"unsupported"`; `browsersNeedingAttention` excludes `"dropped"`.
  3. Expose `drop(browserId)` and `restore(browserId)` in `useExtensionSetup.ts` via `run(...)` so overview and `useExtensionGate` / badge update immediately.
  4. Update `BrowserSetupCard.tsx`, `ExtensionSetupPanel.tsx`, and `ExtensionSetup.css` for Drop (with inline confirm on active browsers), Restore, muted dropped styling, and immediate `QuickInstallPicker` reload on drop/restore.
  5. Add/update unit tests in `status.test.ts` and `gate.test.ts`.
- **Definition of done:**
  - A1. Every non-dropped browser in Browser Setup (including active Chromium browsers and unsupported Gecko browsers like Firefox) offers a Drop action.
  - A2. Dropped browsers remain listed only in Browser Setup (Dashboard, OnboardingGate, and Sky → Settings → Browsers) with a `Dropped` badge, clear hint, and working `Restore` button, and do not appear in `QuickInstallPicker`.
  - A3. Dropping a browser never triggers `OnboardingGate` or increments the Browser Setup menu badge.
  - A4. `npx vitest run src/features/extension-setup && npx tsc --noEmit` passes cleanly.

---

### Task 4 — Verify surface hiding & edge cases across Main page, Dock, Sky, Space & Windows QA
- **Type:** `task` · **Priority:** `medium` · **Estimate:** 2 h · **Blocked by:** Tasks 2 & 3
- **Key files:**
  - `src/features/media-dashboard/MediaDashboard.tsx`
  - `src/features/media-dashboard/components/BrowserSessionsPanel.tsx`
  - `src/features/media-dashboard/components/BrowserDockBar.tsx`
  - `src/features/media-dashboard/components/OtherBrowserProfiles.tsx`
  - `src/features/sky/data/SkyData.tsx`
  - `src/features/sky/sections/live/components/BrowserSection.tsx`
  - `src/features/sky/sections/space/SpaceSection.tsx`
  - `src/features/sky/sections/space/ui/SpaceDock.tsx`
  - `src/features/sky/sections/space/engine/SpaceEngine.ts`
- **Checklist:**
  1. Audit Main page (`BrowserSessionsPanel`, `ActiveMediaStrip`, `OtherBrowserProfiles`, tab search `selectedBrowsers`, `activeDockBrowserId`, menu tab count) and clear stale selected/filter IDs when a browser disappears.
  2. Audit Main Dock (`BrowserDockBar`) and Space Dock (`SpaceDock`) to confirm dropped running browsers vanish immediately.
  3. Audit Sky (`SkyData`, `LiveSection`, global search, `browserStats`, `ConnectedBrowsers` playlist target picker) and Space (`SpaceSection`, `buildSpaceWorld`, `SpaceEngine` selection reset when a selected browser town is dropped).
  4. Add/update any frontend tests covering dropped-browser absence or selection reset.
  5. Run full suite (`npm test`, `npx tsc --noEmit`, `cd src-tauri && cargo test`), log changes in `CHANGES_YYYY-MM-DD.md`, and complete Windows QA with the owner (drop active/inactive/multi-profile/unsupported, restart persistence, restore).
- **Definition of done:**
  - A1. A dropped browser never appears in Main page, `BrowserDockBar`, Sky (Live/Search/Playlists/Stats), or Space (islands/cards/`SpaceDock`) — only in Browser Setup.
  - A2. Dropping a currently selected/active browser (dashboard dock, search filter, Space town selection, or playlist player) produces zero console errors or stuck states.
  - A3. Full suite (`npm test`, `npx tsc --noEmit`, `cargo test`) passes and owner confirms end-to-end behaviour on Windows.
