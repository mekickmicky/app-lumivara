# Account tabs

The left sidebar shows one tab per Electron account session. Press `+` at the bottom to add an account; the app assigns an `account-n` fallback name. The `×` button on each tab opens Electron's confirmation dialog before removal. Account IDs and session partitions remain stable when the displayed character changes.

## Data source

The game profile card (`#mm-profile-card`) supplies the tab data. The selectors were checked against the user-provided `account-info-buff.html` sample:

| Tab data | Game selector | Handling |
| --- | --- | --- |
| Portrait | `#mm-avatar[src]` | Accept a PNG, JPEG, or WebP base64 data URL up to 150 KB. |
| Character name | `#mm-player-name` | Replaces `account-n` when available. |
| Current class | `#mm-player-class` | Selects the small class icon over the portrait. |
| Level | `#mm-player-level` | Shown beside the name. |
| Silver | `#mm-player-silver` | Compact value on the tab; the parent `data-tip` provides the exact amount on hover and to assistive technology. |
| HP | `#mm-val-hp`; while the visible `#battery-saver` overlay is active, `.bs-card .bs-hp span` is used when the normal value is unavailable or invalid | Current and maximum HP are shown centered over the red bar, whose fill reflects current HP as a percentage of maximum HP; when shield HP exists, a purple bar overlays the red fill. |
| SP | `#mm-val-sp`; while the visible `#battery-saver` overlay is active, `.bs-card .bs-sp span` is used when the normal value is unavailable or invalid | Current and maximum SP are shown centered over the blue bar, whose fill reflects the current SP percentage. |

## Code ownership

- `desktop/account-tab-data.cjs` owns the game DOM read script, validation, and the split between saved identity data and live stats.
- `desktop/main.cjs` schedules the read for each account every three seconds while its game page is loaded, stores account identity, and sends changed live stats over IPC.
- `desktop/preload.cjs` allows the `accounts:info` event to reach the renderer.
- `desktop/main.cjs` publishes each account's Buff rotation phase and last confirmed page surface in initial diagnostics and through `accounts:buff-overlay` updates. A page reload clears the confirmed selector state; stopping Buff disables the overlay state.
- `desktop/preload.cjs` allows account status, readiness, info, and Buff overlay events to reach the renderer.
- `desktop/renderer/account-tabs.js` builds and updates the sidebar tabs and applies an account-keyed full-button overlay. The overlay appears only for an enabled character rotation with a confirmed visible selector, no game-ready state, and a future countdown deadline. It shows `BUFF` and `CD MM:SS`, updates once per second without additional page reads, keeps the tab clickable, and updates its accessible name. `renderer.js` handles account selection and IPC wiring; `style.css` owns layout and colors.

The character name, class, and portrait are saved in the app's `accounts.json` and reappear after a restart. Level, silver, HP/SP values, and fill percentages stay in memory and refresh from the game page. HP/SP current and maximum values appear centered inside their bars in both the account tab and dashboard; long values stay within the track and expose their full text on hover. Missing level or silver values show `—`; missing HP/SP values leave the bars empty and their numeric labels blank. When the profile card is unavailable, visible Save Mode vital text can still supply HP/SP while the saved identity remains. If neither source provides readable vitals (or the account opens an auth page), live values clear. The class icon is an app icon chosen from the class name, while the portrait comes from the game.

Buff overlay state is volatile runtime data and remains isolated by account ID. Rotation countdowns derive from the controller's `nextRunAt`; the renderer ticks each account's existing timestamp once per second. The selector overlay is shown only after the page bridge confirms the selector and configured character slot. It clears on login readback, Stop, reload, expiry, or account removal. A lost CDP response alone never activates the overlay.

## Verification

Run `pnpm build` in `app-lumivara` for the renderer bundle and `node --test tests/account-tab-data.test.cjs` for the profile-card extraction and normalization. A live game login is still needed to confirm that the game keeps these IDs and image format in production.
