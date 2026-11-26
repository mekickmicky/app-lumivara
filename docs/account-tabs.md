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
| HP | `#mm-val-hp` | Current and maximum HP are converted to a red fill percentage; the tab shows a compact bar without numbers. |
| SP | `#mm-val-sp` | Current and maximum SP are converted to a blue fill percentage; the tab shows a compact bar without numbers. |

## Code ownership

- `desktop/account-tab-data.cjs` owns the game DOM read script, validation, and the split between saved identity data and live stats.
- `desktop/main.cjs` schedules the read for each account every three seconds while its game page is loaded, stores account identity, and sends changed live stats over IPC.
- `desktop/preload.cjs` allows the `accounts:info` event to reach the renderer.
- `desktop/renderer/account-tabs.js` builds and updates the sidebar tabs. `renderer.js` handles account selection and IPC wiring; `style.css` owns layout and colors.

The character name, class, and portrait are saved in the app's `accounts.json` and reappear after a restart. Level, silver, and HP/SP fill percentages stay in memory and refresh from the game page. Missing level or silver values show `—`; missing HP/SP values leave the bars empty. When the profile card is unavailable or the account opens an auth page, live values clear while the tab keeps the last saved identity. The class icon is an app icon chosen from the class name, while the portrait comes from the game.

## Verification

Run `pnpm build` in `app-lumivara` for the renderer bundle and `node --test tests/account-tab-data.test.cjs` for the profile-card extraction and normalization. A live game login is still needed to confirm that the game keeps these IDs and image format in production.
