# PilPod desktop — Change Track (2026-12-23, branch `mcp/action-layer`)

## M1: Shared action layer (`MCP-137`)

### Why
- An MCP server must do exactly what the UI does. Until now the logic lived inside the Tauri commands, so a second caller would have had to copy it.
- Controls sent to a disconnected browser went into a queue nobody read and still reported success.

### What changed
- `src-tauri/src/actions/`: the one door for what a user can do.
  - `tabs.rs`: typed target (`Browser` tab or `InApp`), typed action, and `control()`. Returns `Sent` or `Queued`.
  - `error.rs`: `ActionError` with one stable code per reason.
  - `actions::player`: the playlist engine's actions, in `playlist_player/ops.rs`. Each returns the state it published.
- `browser_media_control` and the `player_*` commands are now thin wrappers. Names, arguments and return values are unchanged, so no new off-Windows stubs were needed.
- `browser_bridge/connections.rs`: remembers when a profile lost its socket.
- `enqueue_browser_command` returns whether the command was sent live.

### Behaviour that differs
- A tab control for a disconnected browser now fails with `browser_not_connected`, shown as "This browser is not connected. Open it and check the extension."
- Commands still wait in the queue when the browser can collect them: on the HTTP fallback, or within 5 seconds of a dropped socket (the queue's own lifetime).
- Focusing a tab without a title or browser name now takes them from the last sync.
- `seek`, `setTabVolume` and `muteTab` without a number are refused. No PilPod surface sends that.

## M1: Everything at once (`MCP-138`)
- `actions/bulk.rs` and the new command `browser_media_control_all` (`pause`, `mute`, `resetVolume`) replace the loops in `useBrowserControls.ts`. The command returns how many sources were reached and how many were not.
- PilPod's own player is now included. In Live, the three buttons are also enabled when only that player is active.
- Pause still touches only what is playing, because the protocol has a toggle and a paused tab would start.

## M1: Start at a chosen track (`MCP-139`)
- `player_start` takes an optional `startItemId`. Before, the UI started the playlist and then asked for the track; in a browser that second request was lost while the tab was still opening, so playback began at track 1.
- Next, previous and play-item now answer `player_opening` or `player_not_open` when there is no tab yet, and `browser_not_connected` when the browser is gone. Before, they did nothing and reported success.
- Stopping while the tab is still opening closes that tab once the browser reports it.

## M1: Saving and blocking a tab (`MCP-140`)
- `vault/capture.rs` decides what is stored for a tab. The UI sends the tab through `vault_save_tab` (replaces `vault_save_bookmark_to_collection`) and `vault_add_tab_to_playlist`; `vault/lib/capture.ts` is gone, and its test cases now run in Rust.
- The media rule is no longer looked at when guessing audio or video: the backend never sent one with a tab, so stored results are the same.
- `youtube_block::block_target_of` gives the block target of a tab. The UI keeps its own copy because it needs the answer while drawing the button; both are tested on the same cases.
